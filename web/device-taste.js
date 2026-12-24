// web/device-taste.js — the taste history of what plays on the TV, the phones and in browsers.
//
// The desktop app watches its own player (js/player/taste-tracker.js). The other clients only tell this server where
// they are, every 10 to 30 s (watch-history:set-progress), and save their settings (ratings, watchlist). That is enough:
// this module turns those calls into the same template v1 rows (src/taste-history.js), so no client has to change.
//
// Each device keeps its own taste database, beside its own history and settings (decision of Tue, 22 Dec 2026: taste is
// per device). A browser on this PC shares the PC's.

const crypto = require('crypto');

const IDLE_MS = 10 * 60 * 1000;      // no report for this long: that playback is over
const STEP_S = 120;                  // two reports further apart than this were not one stretch of playing
const REPLAY_S = 5;

const itemOf = (d) => {
    if (!d || !/^\d+$/.test(String(d.tmdbId))) return null;     // without an id nothing can be said about the title
    const tv = d.mediaType === 'tv';
    if (tv && (d.season == null || d.episode == null)) return null;
    return {
        item_id: tv ? `tv:${d.tmdbId}:${d.season}:${d.episode}` : `movie:${d.tmdbId}`,
        kind: tv ? 'episode' : 'movie', title: d.title || null, duration_s: Number(d.durationSec) || null,
        ext_ids: { tmdb: Number(d.tmdbId) },
        attrs: { series: tv ? `tv:${d.tmdbId}` : null, season: tv ? Number(d.season) : null, episode: tv ? Number(d.episode) : null,
            year: d.year || null },
    };
};

/** One device's reports as playbacks. `record` takes a taste batch; `now` and the ids are injectable for tests. */
function createTracker({ record, now = Date.now, watchedAt = 0.95 }) {
    let cur = null;
    const iso = (t) => new Date(t).toISOString();

    function rollup(reason, at) {
        const seen = cur.segments.reduce((n, s) => n + (s[1] - s[0]), 0);
        return {
            play_id: cur.id, item_id: cur.item.item_id, context: 'device', started_at: iso(cur.startedAt), ended_at: reason ? iso(at) : null,
            start_pos_s: cur.startPos, end_pos_s: cur.pos, max_pos_s: cur.maxPos, length_s: cur.length, played_s: Math.round(cur.played),
            coverage: cur.length ? Math.min(1, seen / cur.length) : null, segments: cur.segments.map((s) => s.map(Math.round)),
            seeks: cur.seeks, seek_back_s: cur.back, seek_fwd_s: cur.forward, replays: cur.replays, end_reason: reason || null,
        };
    }

    const event = (kind, at, more) => ({ kind, at: iso(at), play_id: cur.id, item_id: cur.item.item_id, context: 'device',
        pos_s: cur.pos, length_s: cur.length, ...more });

    function see(from, to) {
        const last = cur.segments.find((s) => from <= s[1] + 1 && to >= s[0] - 1);
        if (!last) { cur.segments.push([from, to]); return; }
        last[0] = Math.min(last[0], from); last[1] = Math.max(last[1], to);
        // two stretches that now touch are one
        cur.segments = cur.segments.sort((a, b) => a[0] - b[0]).reduce((out, s) => {
            const p = out[out.length - 1];
            if (p && s[0] <= p[1] + 1) p[1] = Math.max(p[1], s[1]); else out.push(s);
            return out;
        }, []);
    }

    function finish(reason) {
        if (!cur) return;
        clearTimeout(cur.timer);
        const ended = cur.length > 0 && cur.pos / cur.length >= watchedAt;
        const why = ended ? 'ended' : reason;
        // the playback stopped when it last reported, not when that was noticed
        record({ events: [event(ended ? 'end' : 'close', cur.at, { extra: { reason: why } })], play: rollup(why, cur.at) });
        cur = null;
    }

    function progress(data) {
        const item = itemOf(data);
        const pos = Number(data && data.positionSec);
        if (!item || !Number.isFinite(pos) || pos < 0) return;
        const t = now();
        if (cur && (cur.item.item_id !== item.item_id || t - cur.at > IDLE_MS)) finish(cur.item.item_id !== item.item_id && t - cur.at <= IDLE_MS ? 'replaced' : 'closed');
        const events = [];
        if (!cur) {
            // the first report comes after some seconds of playing: near the start, it played from the start
            const from = pos <= 60 ? 0 : pos;
            cur = { id: crypto.randomUUID(), item, startedAt: t - (pos - from) * 1000, at: t, startPos: from, pos, maxPos: pos, length: null,
                played: pos - from, segments: pos > from ? [[from, pos]] : [], seeks: 0, back: 0, forward: 0, replays: 0, timer: null };
            cur.length = Number(data.durationSec) || null;
            events.push(event('play_start', cur.startedAt, { pos_s: from }));
            if (cur.played) events.push(event('progress', t, { played_s: cur.played }));
        } else {
            cur.length = Number(data.durationSec) || cur.length;
            const wall = (t - cur.at) / 1000;
            const moved = pos - cur.pos;
            const from = cur.pos;
            cur.pos = pos;
            if (moved > 0 && moved <= Math.min(STEP_S, wall * 2 + 5)) {      // up to double speed
                const played = Math.min(moved, wall || moved);
                cur.played += played;
                see(from, pos);
                events.push(event('progress', t, { played_s: Math.round(played * 10) / 10 }));
            } else if (Math.abs(moved) >= REPLAY_S) {
                cur.seeks++;
                if (moved < 0) { cur.back -= moved; cur.replays++; } else cur.forward += moved;
                events.push(event('seek', t, { from_s: from, to_s: pos }));
            }
            cur.at = t;
            cur.maxPos = Math.max(cur.maxPos, pos);
        }
        record({ item, events, play: rollup(null) });
        clearTimeout(cur.timer);
        cur.timer = setTimeout(() => finish('closed'), IDLE_MS);
        if (cur.timer.unref) cur.timer.unref();
    }

    /** "Mark as watched": seen, wherever that was. Of the title playing now, it is how the client says it ended. */
    function watched(data) {
        const item = itemOf(data);
        if (!item) return;
        if (cur && cur.item.item_id === item.item_id) { if (cur.length) cur.pos = Math.max(cur.pos, cur.length * watchedAt); finish('closed'); return; }
        const at = iso(now());
        record({ item, events: [{ kind: 'marked_watched', at, item_id: item.item_id, context: 'device' }],
            play: { play_id: `marked:${item.item_id}`, item_id: item.item_id, context: 'marked', started_at: at, ended_at: at, played_s: 0,
                end_reason: 'ended' } });
    }

    return { progress, watched, finish };
}

/**
 * Listens to a bridge's history and settings calls. The handler answers first, as before; the taste is written after,
 * and a failure there is a line in the log. `store`: a src/taste-history.js that is open. Returns the closing function.
 */
function attachTaste(bridge, store) {
    const tracker = createTracker({ record: store.record });
    const after = (channel, fn) => {
        const handler = bridge.handlers.get(channel);
        if (!handler) return;
        bridge.handlers.set(channel, async (event, data, ...rest) => {
            const result = await handler(event, data, ...rest);
            try { fn(data, result); } catch (e) { console.warn(`[taste] ${channel}: ${e.message}`); }
            return result;
        });
    };
    after('watch-history:set-progress', (d) => tracker.progress(d));
    after('watch-history:mark-watched', (d) => tracker.watched(d));
    after('save-settings', (s, ok) => { if (ok && s) store.syncMarks({ ratings: s.myRatings, library: s.library, episodeRatings: s.myEpisodeRatings }); });
    return () => tracker.finish('closed');
}

module.exports = { attachTaste, createTracker };
