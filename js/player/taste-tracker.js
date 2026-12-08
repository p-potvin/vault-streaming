// taste-tracker.js: watches the player's <video> and records everything it sees for the taste history
// (src/taste-history.js; VaultWares Taste Profile template v1). It only listens: playback code is untouched.
//
//   window.tasteTracker.init({ video: 'video-player', describe: () => ({ item_id, kind, title, path, duration_s,
//                              ext_ids, attrs, context }) | null })
//   window.tasteTracker.mark(kind, { target, value, item_id, extra })   // favorite, like, not_for_me, removed…
//
// Per playback (one play_id): open, play_start, progress every 15 s (played seconds since the last one), pause /
// resume, seek (from -> to: a jump back is a replay), rate, volume / mute, fullscreen, pip, end, close (reason),
// error. The playback's rollup (segments seen, coverage, seeks, pauses…) goes with every flush.
(function () {
    const FLUSH_MS = 15000;
    const PROGRESS_MS = 15000;
    const REPLAY_MIN_S = 5;
    let vp = null;
    let describe = () => null;
    let queue = [];
    let cur = null;          // the playback being tracked
    let pendingReason = null;
    let lastProgress = 0;

    const now = () => new Date().toISOString();
    const send = (batch) => {
        try { return window.electronAPI.tasteEvents(batch).catch(() => { }); } catch { return Promise.resolve(); }
    };
    const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2));
    const state = () => ({
        pos_s: vp.currentTime, length_s: isFinite(vp.duration) ? vp.duration : null, rate: vp.playbackRate,
        volume: vp.volume, muted: vp.muted, fullscreen: !!document.fullscreenElement,
        pip: document.pictureInPictureElement === vp,
    });

    function push(kind, fields = {}) {
        if (!cur) return;
        queue.push({ at: now(), play_id: cur.play_id, item_id: cur.item.item_id, context: cur.context, kind, ...state(), ...fields });
    }

    function rollup(ended) {
        const segs = cur.segments.slice().sort((a, b) => a[0] - b[0]);
        const merged = [];
        for (const s of segs) {
            const last = merged[merged.length - 1];
            if (last && s[0] <= last[1] + 1) last[1] = Math.max(last[1], s[1]);
            else merged.push([s[0], s[1]]);
        }
        const seen = merged.reduce((n, s) => n + (s[1] - s[0]), 0);
        const len = cur.len || cur.item.duration_s || null;
        return {
            play_id: cur.play_id, item_id: cur.item.item_id, context: cur.context, started_at: cur.started_at,
            ended_at: ended ? now() : null, start_pos_s: cur.start_pos, end_pos_s: cur.lastPos, max_pos_s: cur.maxPos,
            length_s: len, played_s: Math.round(cur.played * 10) / 10, coverage: len ? Math.min(1, seen / len) : null,
            segments: merged.map((s) => [Math.round(s[0]), Math.round(s[1])]), seeks: cur.seeks,
            seek_back_s: Math.round(cur.seekBack), seek_fwd_s: Math.round(cur.seekFwd), pauses: cur.pauses,
            rate_max: cur.rateMax, muted_s: Math.round(cur.mutedS), fullscreen: cur.fullscreen, replays: cur.replays,
            end_reason: ended ? cur.reason || 'closed' : null,
        };
    }

    function flush(ended = false) {
        if (!cur && !queue.length) return;
        const batch = { events: queue, play: cur && cur.started ? rollup(ended) : null, item: cur ? cur.item : null };
        queue = [];
        send(batch);
    }

    function start() {
        const item = describe();
        if (!item || !item.item_id) return;
        if (cur && cur.item.item_id === item.item_id && !cur.closed) { cur.reloads += 1; return; }  // same item, new source
        if (cur) finish(pendingReason || 'replaced');
        cur = {
            play_id: uuid(), item, context: item.context || 'other', started_at: now(), started: false, closed: false,
            segments: [], segStart: null, lastPos: vp.currentTime || 0, maxPos: 0, start_pos: null, played: 0,
            seeks: 0, seekBack: 0, seekFwd: 0, replays: 0, pauses: 0, rateMax: vp.playbackRate || 1, mutedS: 0,
            fullscreen: !!document.fullscreenElement, reason: null, reloads: 0, seeking: false, len: null,
            playedReported: 0,
        };
        delete item.context;
        pendingReason = null;
        push('open');
    }

    function closeSegment() {
        if (cur && cur.segStart !== null) {
            if (cur.lastPos > cur.segStart) cur.segments.push([cur.segStart, cur.lastPos]);
            cur.segStart = null;
        }
    }

    function finish(reason) {
        if (!cur || cur.closed) return;
        closeSegment();
        cur.reason = reason;
        cur.closed = true;
        if (cur.started) {
            progress();
            push(reason === 'ended' ? 'end' : 'close', { extra: { reason, reloads: cur.reloads } });
        }
        flush(true);
        cur = null;
    }

    function onTime() {
        if (!cur || !cur.started || cur.seeking) return;
        if (isFinite(vp.duration) && vp.duration > 0) cur.len = vp.duration;
        const t = vp.currentTime;
        const dt = t - cur.lastPos;
        if (!vp.paused && dt > 0 && dt < 3 * Math.max(1, vp.playbackRate)) {
            const wall = dt / Math.max(0.1, vp.playbackRate);
            cur.played += wall;
            if (vp.muted || vp.volume === 0) cur.mutedS += wall;
            if (cur.segStart === null) cur.segStart = cur.lastPos;
        }
        cur.lastPos = t;
        cur.maxPos = Math.max(cur.maxPos, t);
        const n = Date.now();
        if (n - lastProgress >= PROGRESS_MS) {
            lastProgress = n;
            progress();
        }
    }

    // played_s: the seconds played since the previous progress event (template "Events")
    function progress() {
        const since = cur.played - cur.playedReported;
        if (since <= 0) return;
        cur.playedReported = cur.played;
        push('progress', { played_s: Math.round(since * 10) / 10 });
    }

    function init(opts = {}) {
        vp = typeof opts.video === 'string' ? document.getElementById(opts.video) : opts.video;
        if (!vp || vp.dataset.tasteTracked) return;
        vp.dataset.tasteTracked = '1';
        if (typeof opts.describe === 'function') describe = opts.describe;

        vp.addEventListener('loadstart', () => { if (vp.currentSrc || vp.getAttribute('src')) start(); });
        vp.addEventListener('emptied', () => { if (!vp.getAttribute('src')) finish(pendingReason || 'closed'); });
        vp.addEventListener('playing', () => {
            if (!cur) start();
            if (!cur) return;
            if (!cur.started) {
                cur.started = true;
                cur.start_pos = vp.currentTime;
                cur.lastPos = vp.currentTime;
                push('play_start');
            } else if (cur.wasPaused) {
                cur.wasPaused = false;
                push('resume');
            }
        });
        vp.addEventListener('pause', () => {
            if (!cur || !cur.started || vp.ended) return;
            closeSegment();
            cur.pauses += 1;
            cur.wasPaused = true;
            push('pause');
        });
        vp.addEventListener('seeking', () => {
            if (!cur || !cur.started) return;   // the resume seek before playback starts is not the viewer's
            if (!cur.seeking) { closeSegment(); cur.seekFrom = cur.lastPos; }
            cur.seeking = true;
        });
        vp.addEventListener('seeked', () => {
            if (!cur || !cur.started || !cur.seeking) return;
            cur.seeking = false;
            const from = cur.seekFrom, to = vp.currentTime;
            if (Math.abs(to - from) < 1) return;
            cur.seeks += 1;
            if (to < from) { cur.seekBack += from - to; if (from - to >= REPLAY_MIN_S) cur.replays += 1; }
            else cur.seekFwd += to - from;
            cur.lastPos = to;
            push('seek', { from_s: from, to_s: to });
        });
        vp.addEventListener('timeupdate', onTime);
        vp.addEventListener('ratechange', () => {
            if (!cur || !cur.started) return;
            cur.rateMax = Math.max(cur.rateMax, vp.playbackRate);
            push('rate', { value: String(vp.playbackRate) });
        });
        let volTimer = null;
        let lastMuted = vp.muted;
        vp.addEventListener('volumechange', () => {
            if (!cur || !cur.started) return;
            if (vp.muted !== lastMuted) { lastMuted = vp.muted; push('mute', { value: vp.muted ? '1' : '0' }); return; }
            clearTimeout(volTimer);
            volTimer = setTimeout(() => push('volume', { value: vp.volume.toFixed(2) }), 800);
        });
        vp.addEventListener('ended', () => finish('ended'));
        vp.addEventListener('error', () => { if (cur && vp.getAttribute('src')) push('error', { extra: { code: vp.error && vp.error.code } }); });
        vp.addEventListener('enterpictureinpicture', () => push('pip', { value: '1' }));
        vp.addEventListener('leavepictureinpicture', () => push('pip', { value: '0' }));
        document.addEventListener('fullscreenchange', () => {
            if (!cur || !cur.started) return;
            if (document.fullscreenElement) cur.fullscreen = true;
            push('fullscreen', { value: document.fullscreenElement ? '1' : '0' });
        });
        setInterval(() => { if (queue.length) flush(false); }, FLUSH_MS);
        window.addEventListener('beforeunload', () => finish('closed'));
    }

    // An explicit signal; with no item_id it applies to the playing item (target 'item').
    function mark(kind, { target = 'item', value = null, item_id = null, item = null, extra = null } = {}) {
        const id = item_id || (item && item.item_id) || (cur && cur.item.item_id) || null;
        const ev = { at: now(), kind, target, value: value || id, item_id: id, extra,
            play_id: cur && cur.item.item_id === id ? cur.play_id : null };
        send({ events: [ev], item: item || null });
    }

    // Lets the app say why the current playback is about to end (next, previous) before it swaps the source.
    function reason(r) { pendingReason = r; }

    window.tasteTracker = { init, mark, reason, flush: () => flush(false) };
})();
