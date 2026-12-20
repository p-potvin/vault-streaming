// web/hls-route.js — HLS for Safari on iPhone / iPad (Sat, 21 Nov 2026).
//
// Why: /api/transcode pipes a fragmented MP4 with no length and no byte ranges. Desktop browsers play that, but
// Safari on iOS only plays progressive video from a server that answers range requests ("cannot play this format"
// on the iPhone), and on the iPad it learned no duration: the stream looked like a clip of a few seconds, which the
// player's provider-error-clip guard paused. HLS is what Safari plays natively, with the whole duration, seeking
// and its own controls.
//
//   GET /api/hls/index.m3u8?src=<comet url>[&audio=N][&h=1080]
//        a VOD playlist of the whole film: its duration probed once (ffprobe), segments of SEG_S seconds
//   GET /api/hls/seg/<key>/<n>.ts
//        segment n, made by ffmpeg as Safari asks for it. ffmpeg runs from the segment asked for and keeps going;
//        a request far from what it is making (a seek) restarts it there. MPEG-TS segments carry their own
//        timestamps (-output_ts_offset), so segments from different runs line up on one timeline.
//
// Bounded: one ffmpeg per playback (key = source + audio + height); it stops when it is AHEAD_MAX segments ahead of
// the last one asked for, or when nothing was asked for IDLE_MS; a session unused for SESSION_TTL_MS is removed with
// its files. Never pulls more from the debrid provider than the viewer is about to watch.
//
// Resumed ahead of need (Mon, 14 Dec 2026): a stopped ffmpeg used to start again only when Safari asked for a segment
// it had not made, so every stop cost the viewer a stall as long as a restart (reopening the source through Comet's
// VPN, seeking, probing, the encoder's start-up). Now it starts again as soon as the viewer is within RESUME_AHEAD
// segments of the end of what is made, while those segments still play. The log says how fast ffmpeg runs (once a
// minute) and when a segment kept Safari waiting: under 1x real time, the source or the encode is too slow.
//
// Copy mode (Wed, 16 Dec 2026; operator: "there's just no good reason to be remuxing ... it'd be better to pick
// another stream rather than transcode a whole file"): `&copy=1` (the iOS app) asks for the video as it is, H.264 or
// HEVC, up to 4K, decoded by the device's own hardware. Only the audio is encoded (AAC, up to 5.1: cheap, and DTS /
// TrueHD / E-AC3 cannot be carried as they are). A copied video can only be cut on its own keyframes, so:
//   - the playlist is built from the source's keyframe index (web/mkv-cues.js: an MKV's Cues, read with a few byte
//     ranges), keyframes grouped into segments of at least SEG_S seconds;
//   - ffmpeg writes fragmented MP4 (HEVC is only played from fMP4 by Apple) and cuts at every keyframe
//     (-hls_time 0.1), with the source's own timestamps (-copyts, frag_discont) shifted by TS_OFFSET (so no run
//     starts with a negative decode time: every run then writes the same init segment and the same timeline);
//   - a playlist segment is the run files whose start times (their tfdt, web/fmp4.js) fall in it, sent one after
//     the other. Placing by time, not by number, holds when a seek lands one keyframe early.
//   GET /api/hls/init/<key>.mp4          the init segment (EXT-X-MAP)
//   GET /api/hls/cseg/<key>/<n>.m4s      segment n
// A source that is not MKV with an index, or whose video the device cannot decode (AV1, VP9, 10-bit H.264, Dolby
// Vision profile 7), gets the encoded playlist as before; the app's picker ranks such sources lower.

const child_process = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pickH264Encoder, fitScale } = require('../src/ipc/transcode.ipc');
const utils = require('../src/utils');
const { readCues, httpRangeReader } = require('./mkv-cues');
const fmp4 = require('./fmp4');

const SEG_S = 6;
const AHEAD_MAX = 40;            // segments made ahead of the viewer before ffmpeg is stopped (4 min)
const RESUME_AHEAD = 15;         // a stopped ffmpeg starts again when the viewer is this close to its last segment (90 s)
const RESUME_BACKOFF_MS = 10000; // and not sooner than this after its last start (a source that fails at once)
const SPEED_LOG_MS = 60000;
const RESTART_GAP = 4;           // a request this many segments past what ffmpeg has made restarts it there
const WAIT_MS = 45000;           // how long a segment request waits for ffmpeg to make it
const IDLE_MS = 2 * 60 * 1000;
const SESSION_TTL_MS = 30 * 60 * 1000;
// one folder per server (port): a second instance (a dev copy) must not empty the live one's segments on start
// VW_HLS_ROOT: the tests' own folder. They used to share the live server's (port 8722 by default) and empty it on
// start: a film playing on the iPad lost its segments and ffmpeg could not start in the missing folder (Sun, 20 Dec
// 2026, a stall of about 5 minutes until the app reloaded)
const ROOT = process.env.VW_HLS_ROOT || path.join(os.tmpdir(), `vault-streaming-hls-${process.env.VW_WEB_PORT || '8722'}`);

const TS_OFFSET = 10;            // copy mode: seconds added to every timestamp (see the header)
const TIME_TOL = 0.25;           // copy mode: how far a fragment's start may be from the keyframe it stands for

const sessions = new Map();      // key -> session

function ffprobePath() {
    return utils.getFFmpegPath().replace('ffmpeg.exe', 'ffprobe.exe').replace(/ffmpeg$/, 'ffprobe');
}

function probeDuration(src) {
    return new Promise((resolve) => {
        const args = ['-v', 'error', '-reconnect', '1', '-reconnect_streamed', '1', '-show_entries', 'format=duration',
                      '-of', 'csv=p=0', src];
        child_process.execFile(ffprobePath(), args, { windowsHide: true, timeout: 30000 }, (err, stdout) => {
            const d = parseFloat(String(stdout || '').trim());
            resolve(Number.isFinite(d) && d > 0 ? d : null);
        });
    });
}

function h264Level(h) { return h > 1088 ? '5.1' : '4.1'; }

// ── copy mode ──────────────────────────────────────────────────────────────────────────────────────────────────

function probeStreams(src) {
    return new Promise((resolve) => {
        const args = ['-v', 'error', '-reconnect', '1', '-reconnect_streamed', '1',
                      '-show_entries', 'format=duration,format_name:stream=index,codec_type,codec_name,profile,pix_fmt,channels,height:stream_disposition=attached_pic:stream_side_data=dv_profile',
                      '-of', 'json', src];
        child_process.execFile(ffprobePath(), args, { windowsHide: true, timeout: 30000, maxBuffer: 4 << 20 }, (err, stdout) => {
            try { resolve(JSON.parse(String(stdout || ''))); } catch (_) { resolve(null); }
        });
    });
}

/** Why the device cannot take this video as it is, or null when it can (H.264 8-bit, HEVC 8 / 10-bit, not DV 7). */
function videoRefusal(v) {
    if (!v) return 'no video stream';
    const pix = v.pix_fmt || '';
    const dv = (v.side_data_list || []).find(d => d.dv_profile !== undefined);
    if (v.codec_name === 'h264') return /^yuvj?420p$/.test(pix) ? null : `H.264 ${pix || 'unknown pixel format'}`;
    if (v.codec_name === 'hevc') {
        if (!/^yuv420p(10le)?$/.test(pix)) return `HEVC ${pix || 'unknown pixel format'}`;
        if (dv && Number(dv.dv_profile) === 7) return 'Dolby Vision profile 7';
        return null;
    }
    return `${v.codec_name || 'unknown'} video`;
}

/** Keyframes grouped into segment starts: each segment at least `seg` seconds (the last one may be shorter). */
function groupKeyframes(keyframes, duration, seg = SEG_S) {
    const starts = [0];
    let last = 0;
    for (const k of keyframes) {
        if (k - last >= seg && duration - k >= 1) { starts.push(k); last = k; }
    }
    return starts;
}

/** What a copy session needs, or { refused } with the reason (the caller falls back to encoding). */
async function copyPlan(src, audio, { probe = probeStreams, read = null } = {}) {
    const info = await probe(src);
    if (!info || !info.format) return { refused: 'the source could not be probed' };
    if (!/matroska/.test(info.format.format_name || '')) return { refused: `container ${info.format.format_name || 'unknown'} (copy needs MKV's index)` };
    const streams = info.streams || [];
    const v = streams.find(x => x.codec_type === 'video' && !(x.disposition && x.disposition.attached_pic));
    const why = videoRefusal(v);
    if (why) return { refused: why };
    const audios = streams.filter(x => x.codec_type === 'audio');
    const a = audios[audio !== null && audio < audios.length ? audio : 0] || null;
    let cues = null;
    try { cues = await readCues(read || httpRangeReader(src)); } catch (e) { return { refused: `index not read (${e.message})` }; }
    if (!cues) return { refused: 'no keyframe index (Cues) in the MKV' };
    const duration = parseFloat(info.format.duration) || cues.duration;
    if (!(duration > 0)) return { refused: 'no duration' };
    const starts = groupKeyframes(cues.keyframes, duration);
    return { duration, starts, keyframes: cues.keyframes, codec: v.codec_name, height: v.height || null,
             channels: a ? Math.min(6, a.channels || 2) : 0 };
}

/** Where a copy run for segment n seeks to: a little past its first keyframe (ffmpeg goes to the keyframe at or
 *  before the time asked, and an exact time can land one keyframe early), never past the next keyframe. */
function copySeekTime(plan, n) {
    const t = plan.starts[n];
    if (t <= 0) return 0;
    const next = plan.keyframes.find(k => k > t + 1e-3);
    return t + Math.min(0.3, next !== undefined ? (next - t) / 2 : 0.3);
}

function copyArgs(s, startSeg) {
    const p = s.plan;
    const t = copySeekTime(p, startSeg);
    const args = [];
    // -noaccurate_seek: the audio starts at the keyframe the video starts at, not at the time asked (a 0.3 s hole
    // between this run's audio and the previous run's)
    if (t > 0) args.push('-ss', t.toFixed(3), '-noaccurate_seek');
    args.push('-copyts', '-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', '5', '-i', s.src);
    args.push('-map', '0:v:0');
    if (p.channels) args.push('-map', s.audio !== null ? `0:a:${s.audio}` : '0:a:0');
    args.push('-c:v', 'copy');
    if (p.codec === 'hevc') args.push('-tag:v', 'hvc1');      // Apple plays HEVC only tagged hvc1
    if (p.channels) {
        args.push('-c:a', 'aac', '-ac', String(p.channels > 2 ? 6 : 2), '-b:a', p.channels > 2 ? '384k' : '192k');
    }
    args.push(
        '-output_ts_offset', String(TS_OFFSET),
        '-f', 'hls', '-hls_time', '0.1', '-hls_list_size', '0', '-hls_segment_type', 'fmp4',
        '-hls_segment_options', 'movflags=+frag_discont',
        '-hls_fmp4_init_filename', `init-${startSeg}.mp4`,
        '-start_number', '0', '-hls_segment_filename', path.join(s.dir, `r${startSeg}-%05d.m4s`),
        path.join(s.dir, `run-${startSeg}.m3u8`),
    );
    return args;
}

/** The files making segment n, in order, when it is whole; null when a part is missing. */
function copyChain(s, n) {
    const p = s.plan;
    const from = p.starts[n];
    const to = n + 1 < p.starts.length ? p.starts[n + 1] : p.duration;
    const files = [...s.files.values()].filter(f => f.t >= from - TIME_TOL && f.t < to - TIME_TOL).sort((a, b) => a.t - b.t);
    if (!files.length) return null;
    // the first keyframe of the segment (segment 0: the film's first, wherever it is)
    if (n > 0 ? Math.abs(files[0].t - from) > TIME_TOL : files[0].t > p.keyframes[0] + TIME_TOL) return null;
    for (let i = 1; i < files.length; i++) if (Math.abs(files[i - 1].t + files[i - 1].dur - files[i].t) > TIME_TOL) return null;
    const last = files[files.length - 1];
    const end = last.t + last.dur;
    if (n + 1 < p.starts.length ? end < to - TIME_TOL : !last.final && end < to - 1) return null;
    return files;
}

/** Copy mode: read what the current run has finished (its playlist lists only whole files). */
function refreshCopy(s) {
    if (!s.runPlaylist) return;
    let text = '';
    try { text = fs.readFileSync(s.runPlaylist, 'utf8'); } catch (_) { return; }
    if (!s.initPath) {
        const init = path.join(s.dir, `init-${s.runStart}.mp4`);
        if (/#EXT-X-MAP/.test(text) && fs.existsSync(init)) {
            try { s.track = fmp4.videoTrack(fs.readFileSync(init)); } catch (_) { s.track = null; }
            if (s.track) s.initPath = init;
        }
    }
    if (!s.track) return;
    const ended = /#EXT-X-ENDLIST/.test(text);
    let dur = null;
    const listed = [];
    for (const line of text.split(/\r?\n/)) {
        const m = /^#EXTINF:([\d.]+)/.exec(line);
        if (m) { dur = parseFloat(m[1]); continue; }
        if (/^r\d+-\d{5}\.m4s$/.test(line.trim())) { listed.push({ name: line.trim(), dur }); dur = null; }
    }
    for (const [i, f] of listed.entries()) {
        const file = path.join(s.dir, f.name);
        if (s.seen.has(file)) continue;
        let t = null;
        let dur = null;
        try {
            const fd = fs.openSync(file, 'r');
            const head = Buffer.alloc(65536);
            const got = fs.readSync(fd, head, 0, head.length, 0);
            fs.closeSync(fd);
            t = fmp4.fragmentTime(head.subarray(0, got), s.track);
            // the samples' own durations, not the EXTINF (see fmp4.fragmentDuration); a moof past the first 64 KB
            // (several in one file) only when the first ones did not say
            dur = fmp4.fragmentDuration(head.subarray(0, got), s.track);
        } catch (_) { t = null; }
        if (t === null) continue;
        s.seen.add(file);
        const film = t - TS_OFFSET;
        const key = Math.round(film * 1000);
        if (!s.files.has(key)) s.files.set(key, { t: film, dur: dur || f.dur || 0, path: file, final: ended && i === listed.length - 1 });
    }
    // which segments are whole now: around where this run works
    const lo = Math.max(0, s.runStart - 1);
    for (let n = lo; n < s.plan.starts.length; n++) {
        if (s.done.has(n)) continue;
        if (copyChain(s, n)) {
            s.done.add(n);
            if (n > s.made) s.made = n;
        } else if (n > s.runStart) {
            break;
        }
    }
}

function ffmpegArgs(s, startSeg) {
    const t = startSeg * SEG_S;
    const encoder = pickH264Encoder();
    const args = [];
    if (t > 0) args.push('-ss', String(t));
    if (encoder === 'h264_nvenc') args.push('-hwaccel', 'cuda');
    args.push('-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', '5', '-i', s.src);
    if (s.audio !== null) args.push('-map', '0:v:0', '-map', `0:a:${s.audio}`);
    else args.push('-map', '0:v:0', '-map', '0:a:0?');
    args.push(
        '-vf', fitScale(s.height), '-c:v', encoder, '-preset', 'fast', '-profile:v', 'high', '-level', h264Level(s.height),
        '-pix_fmt', 'yuv420p',
        // a keyframe at every segment boundary: segments cut exactly where the playlist says they start (NVENC
        // honours forced keyframes only as IDR frames: without -forced-idr the segments came out ~10.4 s long)
        '-force_key_frames', `expr:gte(t,n_forced*${SEG_S})`,
        ...(encoder === 'h264_nvenc' ? ['-forced-idr', '1'] : []),
        '-c:a', 'aac', '-b:a', '160k', '-ac', '2',
        // timestamps from the film's own time (no muxer start delay), so each run's segments sit where they belong
        '-muxdelay', '0', '-muxpreload', '0', '-output_ts_offset', String(t),
        '-f', 'hls', '-hls_time', String(SEG_S), '-hls_list_size', '0', '-hls_segment_type', 'mpegts',
        '-start_number', String(startSeg), '-hls_segment_filename', path.join(s.dir, '%05d.ts'),
        path.join(s.dir, `run-${startSeg}.m3u8`),
    );
    return args;
}

function stop(s, why) {
    if (s.proc && s.proc.exitCode === null && !s.proc.killed) {
        console.log(`[web:hls] ${s.key.slice(0, 8)} ffmpeg stopped (${why}) at segment ${s.made}`);
        try { s.proc.kill('SIGKILL'); } catch (_) { try { s.proc.kill(); } catch (__) { } }
    }
    s.proc = null;
}

/** Segments ffmpeg has finished in the current run: those its own playlist lists. */
function refreshDone(s) {
    if (s.plan) return refreshCopy(s);
    if (!s.runPlaylist) return;
    let text = '';
    try { text = fs.readFileSync(s.runPlaylist, 'utf8'); } catch (_) { return; }
    for (const m of text.matchAll(/^(\d{5})\.ts$/gm)) {
        const n = Number(m[1]);
        s.done.add(n);
        if (n > s.made) s.made = n;
    }
}

/** The session folder went away under a live session (another process emptied the root): make it again and forget
 *  the segments that were in it, so they are made again instead of waited for. */
function ensureDir(s) {
    if (fs.existsSync(s.dir)) return;
    console.warn(`[web:hls] ${s.key.slice(0, 8)} session folder was removed: segments will be made again`);
    fs.mkdirSync(s.dir, { recursive: true });
    s.done = new Set();
    s.made = -1;
    s.files = new Map();
    s.seen = new Set();
    s.initPath = null;
    s.track = null;
}

function start(s, seg) {
    stop(s, 'restart');
    ensureDir(s);
    s.runStart = seg;
    s.made = seg - 1;
    s.runPlaylist = path.join(s.dir, `run-${seg}.m3u8`);
    // cwd: the hls muxer writes the fMP4 init segment (-hls_fmp4_init_filename) in the working folder
    const proc = child_process.spawn(utils.getFFmpegPath(), s.plan ? copyArgs(s, seg) : ffmpegArgs(s, seg), { windowsHide: true, cwd: s.dir });
    s.proc = proc;
    s.startedAt = Date.now();
    s.speed = null;
    let tail = '';
    proc.stderr.on('data', (d) => {
        tail = (tail + d.toString()).slice(-3000);
        const all = [...tail.matchAll(/speed=\s*([\d.]+)x/g)];   // ffmpeg's progress line, the latest one
        if (all.length) s.speed = parseFloat(all[all.length - 1][1]);
    });
    proc.on('error', (e) => { tail += `\n${e.message}`; });
    proc.on('close', (code) => {
        refreshDone(s);
        if (code && code !== 255 && s.proc === proc) console.warn(`[web:hls] ffmpeg exited ${code}: ${tail.trim().slice(-400)}`);
        if (s.proc === proc) s.proc = null;
    });
    const at = s.plan ? s.plan.starts[seg] : seg * SEG_S;
    console.log(`[web:hls] ${s.key.slice(0, 8)} ffmpeg${s.plan ? ' (copy)' : ''} from segment ${seg} (${at.toFixed(1)} s)`);
}

/** The source address without the player's reload marker (js/player/player.js reloadStream adds `reload=<time>` to
 *  get a fresh debrid link from Comet): a reload is the same title, so it keeps its session, its probed duration and
 *  the segments already made. */
function baseSource(src) {
    try {
        const u = new URL(src);
        if (!u.searchParams.has('reload')) return src;
        u.searchParams.delete('reload');
        return u.toString();
    } catch (_) {
        return src;
    }
}

function sessionFor(src, audio, height) {
    const key = crypto.createHash('sha1').update(`${baseSource(src)}|${audio}|${height}`).digest('hex');
    let s = sessions.get(key);
    if (s && s.src !== src) {
        // a reload: the player asks for a fresh link because the old one failed. The running ffmpeg reads the old
        // link, so it stops; the next segment asked for starts one on the new link.
        console.log(`[web:hls] ${key.slice(0, 8)} new source link (reload): ffmpeg restarts on it`);
        s.src = src;
        stop(s, 'new link');
    }
    if (!s) {
        s = { key, src, audio, height, dir: path.join(ROOT, key), duration: null, segments: 0, proc: null,
              done: new Set(), made: -1, runStart: 0, runPlaylist: null, lastAsked: 0, lastSeen: Date.now(),
              startedAt: 0, speed: null, speedLoggedAt: 0,
              // copy mode (height === 'copy'): the plan, the init segment, the fragments made (by film time)
              plan: null, planTried: false, planPromise: null, initPath: null, track: null, files: new Map(), seen: new Set() };
        fs.mkdirSync(s.dir, { recursive: true });
        sessions.set(key, s);
    }
    s.lastSeen = Date.now();
    return s;
}

/** The first segment after the viewer's position that is not made yet, or null when the rest is made. */
function nextMissing(s) {
    let n = s.lastAsked + 1;
    while (s.done.has(n)) n++;
    return s.segments && n >= s.segments ? null : n;
}

/** Start a stopped ffmpeg again before the viewer reaches the end of what is made (see the header). */
function resumeIfNeeded(s, now = Date.now()) {
    if (s.proc || !s.segments || now - s.lastSeen > IDLE_MS || now - (s.startedAt || 0) < RESUME_BACKOFF_MS) return false;
    const n = nextMissing(s);
    if (n === null || n - s.lastAsked > RESUME_AHEAD) return false;
    console.log(`[web:hls] ${s.key.slice(0, 8)} viewer ${n - s.lastAsked - 1} segments from the end of what is made: resuming`);
    start(s, n);
    return true;
}

// housekeeping: stop ffmpeg far ahead of the viewer or when nobody watches, resume it ahead of need; drop old sessions
setInterval(() => {
    const now = Date.now();
    for (const [key, s] of sessions) {
        refreshDone(s);
        if (s.proc && s.made - s.lastAsked > AHEAD_MAX) stop(s, 'far enough ahead');
        if (s.proc && now - s.lastSeen > IDLE_MS) stop(s, 'idle');
        if (!s.proc) resumeIfNeeded(s, now);
        if (s.proc && s.speed !== null && now - s.speedLoggedAt > SPEED_LOG_MS) {
            s.speedLoggedAt = now;
            console.log(`[web:hls] ${s.key.slice(0, 8)} ffmpeg at ${s.speed}x real time, ${Math.max(0, s.made - s.lastAsked)}` +
                ` segments ahead of the viewer${s.speed < 1 ? ' (slower than playback: the viewer will stall)' : ''}`);
        }
        if (now - s.lastSeen > SESSION_TTL_MS) {
            stop(s, 'expired');
            sessions.delete(key);
            fs.rm(s.dir, { recursive: true, force: true }, () => { });
        }
    }
}, 5000).unref();

function sendCopyPlaylist(res, s) {
    const p = s.plan;
    const lens = p.starts.map((t, i) => (i + 1 < p.starts.length ? p.starts[i + 1] : p.duration) - t);
    const lines = ['#EXTM3U', '#EXT-X-VERSION:7', `#EXT-X-TARGETDURATION:${Math.ceil(Math.max(...lens))}`,
                   '#EXT-X-MEDIA-SEQUENCE:0', '#EXT-X-PLAYLIST-TYPE:VOD', '#EXT-X-INDEPENDENT-SEGMENTS',
                   `#EXT-X-MAP:URI="init/${s.key}.mp4"`];
    lens.forEach((len, n) => lines.push(`#EXTINF:${len.toFixed(3)},`, `cseg/${s.key}/${n}.m4s`));
    lines.push('#EXT-X-ENDLIST', '');
    res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
    res.setHeader('Cache-Control', 'no-store');
    res.send(lines.join('\n'));
}

function registerHlsRoute(app, { onPlayback = () => { } } = {}) {
    fs.rmSync(ROOT, { recursive: true, force: true });   // segments of a previous server run
    fs.mkdirSync(ROOT, { recursive: true });

    app.get('/api/hls/index.m3u8', async (req, res) => {
        const src = req.query.src;
        if (!src || !/^https?:\/\//i.test(src)) return res.status(400).type('text/plain').send('Missing or invalid src');
        const audio = req.query.audio !== undefined && req.query.audio !== '' ? parseInt(req.query.audio, 10) : null;
        const height = parseInt(req.query.h || '1080', 10) || 1080;
        const aud = Number.isInteger(audio) ? audio : null;
        if (req.query.copy === '1') {
            const c = sessionFor(src, aud, 'copy');
            // one probe per session, shared by requests that arrive while it runs. A second request used to see
            // planTried with no plan yet, take it for a refusal and delete the session, so the first request's
            // playlist pointed at a session that no longer existed: init 404, the player failed at once (Sun, 20
            // Dec 2026)
            if (!c.planPromise) {
                c.planTried = true;
                c.planPromise = copyPlan(src, aud).then((plan) => {
                    if (plan.refused) {
                        console.log(`[web:hls] ${c.key.slice(0, 8)} copy refused: ${plan.refused}; encoding instead`);
                        c.refused = plan.refused;
                        if (sessions.get(c.key) === c) sessions.delete(c.key);   // refused: nothing kept
                    } else {
                        c.plan = plan;
                        c.duration = plan.duration;
                        c.segments = plan.starts.length;
                        console.log(`[web:hls] ${c.key.slice(0, 8)} copy: ${plan.codec} ${plan.height || '?'}p, ` +
                            `${plan.keyframes.length} keyframes in ${plan.starts.length} segments, audio ${plan.channels} ch`);
                    }
                    return plan;
                }, (e) => ({ refused: `probe failed (${e && e.message})` }));
            }
            await c.planPromise;
            if (c.plan) {
                if (sessions.get(c.key) !== c) sessions.set(c.key, c);   // expired while probing: keep the one we send
                return sendCopyPlaylist(res, c);
            }
            if (sessions.get(c.key) === c) sessions.delete(c.key);   // refused: the encoded session below takes over
        }
        const s = sessionFor(src, aud, height);
        if (!s.duration) {
            s.duration = await probeDuration(src);
            if (!s.duration) return res.status(502).type('text/plain').send('Could not read the source');
            s.segments = Math.ceil(s.duration / SEG_S);
        }
        const lines = ['#EXTM3U', '#EXT-X-VERSION:3', `#EXT-X-TARGETDURATION:${SEG_S}`, '#EXT-X-MEDIA-SEQUENCE:0',
                       '#EXT-X-PLAYLIST-TYPE:VOD'];
        for (let n = 0; n < s.segments; n++) {
            const len = Math.min(SEG_S, s.duration - n * SEG_S);
            lines.push(`#EXTINF:${len.toFixed(3)},`, `seg/${s.key}/${n}.ts`);
        }
        lines.push('#EXT-X-ENDLIST', '');
        res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
        res.setHeader('Cache-Control', 'no-store');
        res.send(lines.join('\n'));
    });

    app.get('/api/hls/init/:key.mp4', async (req, res) => {
        const s = sessions.get(req.params.key);
        if (!s || !s.plan) return res.status(404).end();
        s.lastSeen = Date.now();
        refreshDone(s);
        if (!s.initPath && !s.proc) start(s, s.lastAsked || 0);
        const t0 = Date.now();
        while (!s.initPath) {
            if (Date.now() - t0 > WAIT_MS || (!s.proc && Date.now() - t0 > 2000)) return res.status(503).type('text/plain').send('Not ready');
            await new Promise(r => setTimeout(r, 200));
            refreshDone(s);
        }
        res.setHeader('Content-Type', 'video/mp4');
        res.setHeader('Cache-Control', 'no-store');
        res.sendFile(s.initPath);
    });

    app.get('/api/hls/cseg/:key/:n.m4s', async (req, res) => {
        const s = sessions.get(req.params.key);
        const n = parseInt(req.params.n, 10);
        if (!s || !s.plan || !Number.isInteger(n) || n < 0 || n >= s.segments) return res.status(404).end();
        const files = await waitForSegment(s, n, req);
        if (!files) return res.status(503).type('text/plain').send('Segment not ready');
        const chain = copyChain(s, n);
        if (!chain) return res.status(503).type('text/plain').send('Segment not ready');
        let body;
        try { body = Buffer.concat(chain.map(f => fs.readFileSync(f.path))); } catch (_) { return res.status(503).end(); }
        res.setHeader('Content-Type', 'video/mp4');
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Content-Length', String(body.length));
        res.end(body);
    });

    /** Wait until segment n of session s is made, starting or moving ffmpeg as needed; true, or null on time-out. */
    async function waitForSegment(s, n, req) {
        s.lastSeen = Date.now();
        s.lastAsked = n;
        if (!fs.existsSync(s.dir)) { stop(s, 'folder removed'); ensureDir(s); }
        // another device watching: Moments reads running here pause (web/moments-guard.js)
        try { onPlayback(req); } catch (_) { /* never blocks a play */ }
        refreshDone(s);
        const running = !!s.proc;
        // not made and not about to be: (re)start ffmpeg at this segment
        if (!s.done.has(n) && (!running || n < s.runStart || n > s.made + RESTART_GAP)) start(s, n);
        else if (!running) resumeIfNeeded(s);
        const t0 = Date.now();
        while (!s.done.has(n)) {
            if (Date.now() - t0 > WAIT_MS || (!s.proc && !s.done.has(n) && Date.now() - t0 > 2000)) return null;
            await new Promise(r => setTimeout(r, 250));
            refreshDone(s);
        }
        const waited = Date.now() - t0;
        if (waited > 1000) console.log(`[web:hls] ${s.key.slice(0, 8)} segment ${n} kept the viewer waiting ${(waited / 1000).toFixed(1)} s`);
        return true;
    }

    app.get('/api/hls/seg/:key/:n.ts', async (req, res) => {
        const s = sessions.get(req.params.key);
        const n = parseInt(req.params.n, 10);
        if (!s || s.plan || !Number.isInteger(n) || n < 0 || (s.segments && n >= s.segments)) return res.status(404).end();
        if (!await waitForSegment(s, n, req)) return res.status(503).type('text/plain').send('Segment not ready');
        res.setHeader('Content-Type', 'video/mp2t');
        res.setHeader('Cache-Control', 'no-store');
        res.sendFile(path.join(s.dir, `${String(n).padStart(5, '0')}.ts`));
    });

    console.log('[web:hls] route registered (GET /api/hls/index.m3u8, /api/hls/seg/..., copy: /api/hls/init/..., /api/hls/cseg/...)');
}

module.exports = { registerHlsRoute, SEG_S, _copyPlan: copyPlan, _groupKeyframes: groupKeyframes, _videoRefusal: videoRefusal, _copyChain: copyChain, _copySeekTime: copySeekTime, _ensureDir: ensureDir, _baseSource: baseSource, _sessionFor: sessionFor, _nextMissing: nextMissing, _resumeIfNeeded: resumeIfNeeded, _sessions: sessions };
