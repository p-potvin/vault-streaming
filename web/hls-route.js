// web/hls-route.js — HLS for Safari on iPhone / iPad (Sat, 21 Nov 2026).
//
// Why: /api/transcode pipes a fragmented MP4 with no length and no byte ranges. Desktop browsers play that, but
// Safari on iOS only plays progressive video from a server that answers range requests ("cannot play this format"
// on the iPhone), and on the iPad it learned no duration: the stream looked like a clip of a few seconds, which the
// player's provider-error-clip guard paused. HLS is what Safari plays natively, with the whole duration, seeking
// and its own controls.
//
//   GET /api/hls/index.m3u8?src=<resolver url>[&audio=N][&h=1080]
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
// it had not made, so every stop cost the viewer a stall as long as a restart (reopening the source through the stream resolver's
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
//   - ffmpeg writes one fragmented MP4 a run (HEVC is only played from fMP4 by Apple), a fragment at every keyframe,
//     with the source's own timestamps (-copyts, frag_discont) shifted by TS_OFFSET (so no run starts with a negative
//     decode time: every run then writes the same init segment and the same timeline). This file is read as it grows.
//     Without the film's chapters: they would become a text track in the init segment, and Apple's player refuses the
//     whole film for it ("Cannot Complete Action"; ffmpeg's hls muxer left them out by itself);
//   - a playlist segment is the fragments of one run whose first frame is shown in it (web/fmp4.js fragmentShownAt),
//     sent one after the other. Placing by time, not by number, holds when a seek lands one keyframe early.
//     Not with ffmpeg's hls muxer (Fri, 01 Jan 2027): its fMP4 files give the first frame after a cut a wrong time when
//     the film has open GOPs, as most x265 releases do (844.343 for 844.594), and the decode time it was placed by is
//     off too. Past TIME_TOL a segment never counted as made: ffmpeg had it, the viewer waited WAIT_MS, the app
//     reloaded, and only jumping ahead got past. Under it, one frame went backwards at every cut. The desktop app plays
//     the file itself and never saw either.
//   - the last fragment of a run that ended before the film did is cut short: it is made again, never sent.
//
// A source that gives nothing (Fri, 01 Jan 2027): ffmpeg gives up a silent connection after READ_TIMEOUT_US and opens it
// again; one that still gets nowhere for STALL_MS, or that ended early, is started again on a fresh link. When ffmpeg got
// nothing at all, the debrid gateway is asked why: a source it refuses twice is given up (410), so that the viewer's app
// goes on to its next source in seconds instead of waiting WAIT_MS for every segment of a dead one.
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
const { redact } = require('../src/app-log');
const { readCues } = require('./mkv-cues');
const sourceProbe = require('../src/source-probe');
const fmp4 = require('./fmp4');
const relay = require('./source-relay');
const { fetchWithTimeout } = require('../src/debrid/client');

const SEG_S = 6;
const AHEAD_MAX = 40;            // segments made ahead of the viewer before ffmpeg is stopped (4 min)
const RESUME_AHEAD = 15;         // a stopped ffmpeg starts again when the viewer is this close to its last segment (90 s)
const RESUME_BACKOFF_MS = 10000; // and not sooner than this after its last start (a source that fails at once)
const SPEED_LOG_MS = 60000;
const RESTART_GAP = 4;           // a request this many segments past what ffmpeg has made restarts it there
const WAIT_MS = 45000;           // how long a segment request waits for ffmpeg to make it
const READ_TIMEOUT_US = 15 * 1000 * 1000;   // ffmpeg: a connection silent this long is opened again (the gateway may take 12 s to find a link)
const STALL_MS = 20000;          // ffmpeg alive but no further than this long ago: started again on a fresh link
const REFUSALS_MAX = 2;          // the gateway refuses a source this many times in a row: it is given up
const REFUSED = new Set(['dead', 'blocked', 'no-episode', 'not-ready', 'not-found', 'unsupported']);   // about the source itself, not the service
const RETRY_MAX = 4;             // starts on the same segment before what there is of it is sent as it is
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

/** The source's duration from the shared probe (src/source-probe.js), or null. */
function probeDuration(src) {
    return probeStreams(src).then((info) => {
        const d = parseFloat(info && info.format && info.format.duration);
        return Number.isFinite(d) && d > 0 ? d : null;
    });
}

function h264Level(h) { return h > 1088 ? '5.1' : '4.1'; }

// ── copy mode ──────────────────────────────────────────────────────────────────────────────────────────────────

/** The source's streams and container (ffprobe JSON), or null. One ffprobe per link, shared with the audio probe
 *  (src/source-probe.js). */
function probeStreams(src) {
    return sourceProbe.probeSource(src, { timeoutMs: 30000 })
        .then((text) => JSON.parse(text), () => null)
        .catch(() => null);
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
    // the index is read beside the probe, not after it (4.8 s saved on a debrid link), and kept per link: opening the
    // same file again with another audio track probes and reads nothing (src/source-probe.js)
    const cuesP = read ? readCues(read) : sourceProbe.sourceIndex(src);
    cuesP.catch(() => { /* said below, or not needed (refused) */ });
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
    try { cues = await cuesP; } catch (e) { return { refused: `index not read (${e.message})` }; }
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

/** How ffmpeg reads the source: through web/source-relay.js, which keeps what every start reads again; a connection that breaks, or says nothing, is opened again. */
function inputArgs(s) {
    return ['-rw_timeout', String(READ_TIMEOUT_US), '-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', '5',
            '-i', relay.addressOf(baseSource(s.src), s.link || s.src) || s.link || s.src];
}

/** The same source, asked for a link that is not the one that failed (vault-debrid's `watch` addresses take `reload`). */
function freshLink(src, now = Date.now()) {
    if (!/^https?:\/\/[^/]+\/v1\/watch\//.test(src)) return src;
    try { const u = new URL(src); u.searchParams.set('reload', String(now)); return u.toString(); } catch (_) { return src; }
}

/** Why the gateway does not play this source (a reason in REFUSED), or null: it does, or it cannot say. */
async function askRefusal(s) {
    const link = freshLink(baseSource(s.src));
    if (link === s.src || !/[?&]reload=/.test(link)) return null;       // not one of the gateway's addresses
    try {
        const res = await fetchWithTimeout(link, { headers: { accept: 'application/json' } }, 15000);
        const r = await res.json();
        return r.state !== 'ready' && REFUSED.has(r.reason) ? r.reason : null;
    } catch (_) { return null; }
}

/** ffmpeg got nothing from the source: is it worth trying again? */
function checkSource(s) {
    if (s.asking) return s.asking;
    s.asking = askRefusal(s).then((reason) => {
        s.refusals = reason ? (s.refusals || 0) + 1 : 0;
        if (s.refusals < REFUSALS_MAX) s.refusal = null;
        else {
            if (!s.refusal) console.warn(`[web:hls] ${nameOf(s)} given up: the gateway refuses this source (${reason})`);
            s.refusal = reason;
        }
    }).finally(() => { s.asking = null; });
    return s.asking;
}

/** A session in the log: its key and what it plays. */
function nameOf(s) {
    let file = '';
    try { file = decodeURIComponent(new URL(s.src).pathname.split('/').pop()).slice(0, 60); } catch (_) { /* the key is enough */ }
    return `${s.key.slice(0, 8)}${file ? ` "${file}"` : ''}`;
}

function copyArgs(s, startSeg) {
    const p = s.plan;
    const t = copySeekTime(p, startSeg);
    const args = [];
    // -noaccurate_seek: the audio starts at the keyframe the video starts at, not at the time asked (a 0.3 s hole
    // between this run's audio and the previous run's)
    if (t > 0) args.push('-ss', t.toFixed(3), '-noaccurate_seek');
    args.push('-copyts', ...inputArgs(s));
    args.push('-map', '0:v:0');
    if (p.channels) args.push('-map', s.audio !== null ? `0:a:${s.audio}` : '0:a:0');
    args.push('-map_chapters', '-1', '-c:v', 'copy');
    if (p.codec === 'hevc') args.push('-tag:v', 'hvc1');      // Apple plays HEVC only tagged hvc1
    if (p.channels) {
        args.push('-c:a', 'aac', '-ac', String(p.channels > 2 ? 6 : 2), '-b:a', p.channels > 2 ? '384k' : '192k');
    }
    args.push(
        '-output_ts_offset', String(TS_OFFSET),
        // delay_moov: the init segment is written with the first fragment, when the B-frame delay is known
        '-f', 'mp4', '-movflags', 'frag_keyframe+delay_moov+default_base_moof+frag_discont', '-flush_packets', '1',
        // each run its own file: a later run at the same place must not write over what is being sent
        path.join(s.dir, `run-${s.runNo || 0}.mp4`),
    );
    return args;
}

/** The files making segment n, in order, when one run has it whole; null when a part is missing. */
function copyChain(s, n) {
    const runs = new Map();
    for (const f of s.files.values()) {
        if (!runs.has(f.run)) runs.set(f.run, []);
        runs.get(f.run).push(f);
    }
    // the latest run first: an earlier one may have been cut off
    for (const files of [...runs.values()].reverse()) {
        const chain = runChain(s, n, files.sort((a, b) => a.t - b.t));
        if (chain) return chain;
    }
    return null;
}

function readFragment(f) {
    const b = Buffer.alloc(f.size);
    const fd = fs.openSync(f.path, 'r');
    try { if (fs.readSync(fd, b, 0, f.size, f.at) !== f.size) throw new Error('cut short'); } finally { fs.closeSync(fd); }
    return b;
}

function runChain(s, n, all) {
    const p = s.plan;
    const isLast = n + 1 >= p.starts.length;
    const from = p.starts[n];
    const to = isLast ? Infinity : p.starts[n + 1];
    const tired = ((s.tries && s.tries.get(n)) || 0) >= RETRY_MAX;     // made again and again: what there is of it
    const files = all.filter(f => f.t >= from - TIME_TOL && f.t < to - TIME_TOL);
    const next = all.find(f => f.t >= to - TIME_TOL);
    if (!files.length || (n > 0 ? files[0].t > from + TIME_TOL : files[0].t > p.keyframes[0] + TIME_TOL)) {
        // no keyframe where the index has one: what the run shows there, so that the film goes on
        const before = [...all].reverse().find(f => f.t < from - TIME_TOL);
        if (!next || (!before && !tired)) return null;
        if (!files.length) return before ? [before] : null;
        return files;
    }
    for (let i = 1; i < files.length; i++) {
        const joined = files[i].i !== undefined ? files[i].i === files[i - 1].i + 1
            : Math.abs(files[i - 1].t + files[i - 1].dur - files[i].t) <= TIME_TOL;
        if (!joined) return null;
    }
    if (next) return files;
    const last = files[files.length - 1];
    const end = last.t + last.dur;
    if (last.final) return tired || (isLast && end >= p.duration - 3) ? files : null;     // the run ended there: cut short?
    return end >= (isLast ? p.duration - 1 : to - TIME_TOL) ? files : null;
}

/** Copy mode: the fragments the current run has written whole since the last look (moof + mdat, read from its file). */
function refreshCopy(s) {
    if (!s.runFile) return;
    let fd;
    try { fd = fs.openSync(s.runFile, 'r'); } catch (_) { return; }      // nothing written yet
    const scan = s.scan;
    try {
        const size = fs.fstatSync(fd).size;
        const read = (at, len) => { const b = Buffer.alloc(len); return b.subarray(0, fs.readSync(fd, b, 0, len, at)); };
        while (scan.pos + 8 <= size) {
            const head = read(scan.pos, 16);
            let len = head.readUInt32BE(0);
            const type = head.toString('latin1', 4, 8);
            if (len === 1 && head.length === 16) len = Number(head.readBigUInt64BE(8));
            if (len < 8 || scan.pos + len > size) break;                 // still being written
            if (type === 'moov') {
                const init = read(0, scan.pos + len);
                scan.track = fmp4.videoTrack(init);
                if (!s.init && scan.track) s.init = init;
                else if (s.init && !s.init.equals(init)) console.warn(`[web:hls] ${nameOf(s)} run ${s.runNo} has another init segment than the one sent`);
            } else if (type === 'moof' && scan.track) {
                const moof = read(scan.pos, len);
                const t = fmp4.fragmentShownAt(moof, scan.track);
                if (scan.from === null) scan.from = scan.pos;
                if (t !== null) scan.next = { t: t - TS_OFFSET, dur: fmp4.fragmentDuration(moof, scan.track) || 0 };
            } else if (type === 'mdat' && scan.next) {
                // (sound alone before the first keyframe goes with the fragment after it)
                const f = { ...scan.next, path: s.runFile, at: scan.from, size: scan.pos + len - scan.from, run: s.runNo, i: scan.count++, final: false };
                s.files.set(`${s.runNo}:${f.i}`, f);
                scan.last = f;
                scan.next = null;
                scan.from = null;
            }
            scan.pos += len;
        }
    } catch (e) {
        console.warn(`[web:hls] ${nameOf(s)} the file of run ${s.runNo} was not read: ${e.message}`);
    } finally {
        fs.closeSync(fd);
    }
    const lastFile = scan.last;
    if (s.runEnded && lastFile) lastFile.final = true;
    const reached = lastFile ? lastFile.t + lastFile.dur : -1;
    // which segments are whole now: around where this run works
    const lo = Math.max(0, s.runStart - 1);
    for (let n = lo; n < s.plan.starts.length && s.plan.starts[n] <= reached + 1; n++) {
        if (s.done.has(n)) continue;
        if (copyChain(s, n)) {
            s.done.add(n);
            if (n > s.made) s.made = n;
        } else if (n >= s.runStart && n + 2 < s.plan.starts.length && reached > s.plan.starts[n + 2] && !s.odd.has(n)) {
            s.odd.add(n);      // the fault of Fri, 01 Jan 2027 would show here
            console.warn(`[web:hls] ${nameOf(s)} segment ${n} (${s.plan.starts[n].toFixed(1)} s) is not whole although ffmpeg is at ${reached.toFixed(1)} s`);
        }
    }
}

function ffmpegArgs(s, startSeg) {
    const t = startSeg * SEG_S;
    const encoder = pickH264Encoder();
    const args = [];
    if (t > 0) args.push('-ss', String(t));
    if (encoder === 'h264_nvenc') args.push('-hwaccel', 'cuda');
    args.push(...inputArgs(s));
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
    const listed = [...text.matchAll(/^(\d{5})\.ts$/gm)].map(m => Number(m[1]));
    // a run that ended before the film did: its last segment is cut short
    if (/#EXT-X-ENDLIST/.test(text) && listed.length && listed[listed.length - 1] < s.segments - 1
        && (s.tries.get(listed[listed.length - 1]) || 0) < RETRY_MAX) listed.pop();
    for (const n of listed) {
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
    s.tries = new Map();
    s.init = null;
}

function start(s, seg) {
    stop(s, 'restart');
    ensureDir(s);
    s.runStart = seg;
    s.runNo = (s.runNo || 0) + 1;
    s.made = seg - 1;
    s.tries.set(seg, (s.tries.get(seg) || 0) + 1);
    s.runEnded = false;
    s.runFile = path.join(s.dir, `run-${s.runNo}.mp4`);                 // copy mode
    s.scan = { pos: 0, from: null, next: null, last: null, count: 0, track: null };
    s.runPlaylist = path.join(s.dir, `run-${seg}.m3u8`);                // encoding
    const proc = child_process.spawn(utils.getFFmpegPath(), s.plan ? copyArgs(s, seg) : ffmpegArgs(s, seg), { windowsHide: true, cwd: s.dir });
    s.proc = proc;
    s.startedAt = Date.now();
    s.movedAt = Date.now();
    s.speed = null;
    let at = '';
    let tail = '';
    proc.stderr.on('data', (d) => {
        tail = (tail + d.toString()).slice(-3000);
        const all = [...tail.matchAll(/speed=\s*([\d.]+)x/g)];   // ffmpeg's progress line, the latest one
        if (all.length) s.speed = parseFloat(all[all.length - 1][1]);
        const times = tail.match(/time=\s*[\d:.]+/g);          // how far it is: unchanged means nothing comes in
        if (times && times[times.length - 1] !== at && s.proc === proc) { at = times[times.length - 1]; s.movedAt = Date.now(); }
    });
    proc.on('error', (e) => { tail += `\n${e.message}`; });
    proc.on('close', (code) => {
        if (s.proc !== proc) return;         // stopped here on purpose
        s.runEnded = true;
        refreshDone(s);
        s.proc = null;
        // ffmpeg ends with 0 when its source breaks off, so the code alone says nothing
        const whole = s.segments && s.done.has(s.segments - 1);
        const took = ((Date.now() - s.startedAt) / 1000).toFixed(1);
        if (whole && !code) console.log(`[web:hls] ${nameOf(s)} made to the end (${took} s)`);
        else {
            s.broke = (s.broke || 0) + 1;
            s.link = freshLink(baseSource(s.src));
            s.empty = s.made < s.runStart && !(s.plan && s.scan.last) ? (s.empty || 0) + 1 : 0;
            if (s.empty) checkSource(s);
            console.warn(`[web:hls] ${nameOf(s)} ffmpeg ended early (code ${code}) after ${took} s at segment ${s.made} of ${s.segments - 1}: ` +
                redact(tail.trim()).slice(-300).replace(/\s+/g, ' '));
        }
    });
    const from = s.plan ? s.plan.starts[seg] : seg * SEG_S;
    console.log(`[web:hls] ${s.key.slice(0, 8)} ffmpeg${s.plan ? ' (copy)' : ''} from segment ${seg} (${from.toFixed(1)} s)`);
}

/** The source address without the player's reload marker (js/player/player.js reloadStream adds `reload=<time>` to
 *  get a fresh debrid link from the stream resolver): a reload is the same title, so it keeps its session, its probed duration and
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
    // no track asked is the first one: the app names it when it reloads, and that must find the segments already made
    const key = crypto.createHash('sha1').update(`${baseSource(src)}|${audio || 0}|${height}`).digest('hex');
    let s = sessions.get(key);
    if (s && s.src !== src) {
        // a reload: the player asks for a fresh link because the old one failed. The running ffmpeg reads the old
        // link, so it stops; the next segment asked for starts one on the new link.
        console.log(`[web:hls] ${key.slice(0, 8)} new source link (reload): ffmpeg restarts on it`);
        s.src = src;
        s.link = null;
        stop(s, 'new link');
    }
    if (!s) {
        s = { key, src, audio, height, dir: path.join(ROOT, key), duration: null, segments: 0, proc: null,
              done: new Set(), made: -1, runStart: 0, runPlaylist: null, lastAsked: 0, lastSeen: Date.now(),
              startedAt: 0, movedAt: 0, speed: null, speedLoggedAt: 0, runNo: 0, link: null, tries: new Map(), odd: new Set(),
              // for the line in the log when it is over
              openedAt: Date.now(), sent: 0, waits: 0, waitedMs: 0, longestMs: 0, broke: 0, stalls: 0, reloads: 0, failed: 0,
              // copy mode (height === 'copy'): the plan, the init segment, the fragments made (by film time)
              plan: null, planTried: false, planPromise: null, init: null, files: new Map(), runFile: null, scan: null, runEnded: false };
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

/** ffmpeg runs but gets nowhere: it is stopped, and the next start asks for a fresh link. True when it was. */
function stopIfStalled(s, now = Date.now()) {
    if (!s.proc || now - Math.max(s.movedAt || 0, s.startedAt || 0) < STALL_MS) return false;
    s.stalls = (s.stalls || 0) + 1;
    console.warn(`[web:hls] ${nameOf(s)} the source gave nothing for ${Math.round(STALL_MS / 1000)} s: asking for a fresh link`);
    stop(s, 'source stalled');
    s.link = freshLink(baseSource(s.src), now);
    return true;
}

/** How long after its last start ffmpeg may be started again: 2 s, up to 8 s for a source that keeps giving nothing. */
const retryGap = (s) => 2000 * Math.min(4, Math.max(1, s.empty || 0));

/** How a playback went, in one line, when its session is over. */
function summary(s) {
    const min = ((s.lastSeen - s.openedAt) / 60000).toFixed(0);
    return `[web:hls] ${nameOf(s)} over${s.device ? ` (${s.device})` : ''}: ${min} min, ${s.sent} segments sent, ${s.waits} waits over 1 s (longest ` +
        `${(s.longestMs / 1000).toFixed(1)} s, ${(s.waitedMs / 1000).toFixed(1)} s in all), ${s.failed} not sent, ${s.reloads} reloads, ` +
        `source broke off ${s.broke} and stalled ${s.stalls} times`;
}

/** Start a stopped ffmpeg again before the viewer reaches the end of what is made (see the header). */
function resumeIfNeeded(s, now = Date.now()) {
    if (s.proc || s.refusal || s.asking || !s.segments || now - s.lastSeen > IDLE_MS || now - (s.startedAt || 0) < RESUME_BACKOFF_MS) return false;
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
        stopIfStalled(s, now);
        if (!s.proc) resumeIfNeeded(s, now);
        if (s.proc && s.speed !== null && now - s.speedLoggedAt > SPEED_LOG_MS) {
            s.speedLoggedAt = now;
            console.log(`[web:hls] ${s.key.slice(0, 8)} ffmpeg at ${s.speed}x real time, ${Math.max(0, s.made - s.lastAsked)}` +
                ` segments ahead of the viewer${s.speed < 1 ? ' (slower than playback: the viewer will stall)' : ''}`);
        }
        if (now - s.lastSeen > SESSION_TTL_MS) {
            stop(s, 'expired');
            if (s.sent) console.log(summary(s));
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

function registerHlsRoute(app, { onPlayback = () => { }, deviceName = () => '' } = {}) {
    fs.rmSync(ROOT, { recursive: true, force: true });   // segments of a previous server run
    fs.mkdirSync(ROOT, { recursive: true });
    relay.listen();

    /** Opened again after it was given up: the gateway is asked once more, it may play by now. */
    async function givenUp(s) {
        if (s.refusal) await checkSource(s);
        return !!s.refusal;
    }

    const notReady = (res, s) => res.status(s.refusal ? 410 : 503).type('text/plain').send(s.refusal ? 'This source does not play' : 'Not ready');

    app.get('/api/hls/index.m3u8', async (req, res) => {
        const src = req.query.src;
        if (!src || !/^https?:\/\//i.test(src)) return res.status(400).type('text/plain').send('Missing or invalid src');
        const audio = req.query.audio !== undefined && req.query.audio !== '' ? parseInt(req.query.audio, 10) : null;
        const height = parseInt(req.query.h || '1080', 10) || 1080;
        const aud = Number.isInteger(audio) ? audio : null;
        const opened = (s) => {
            const who = deviceName(req);
            if (who && s.device !== who) { s.device = who; console.log(`[web:hls] ${nameOf(s)} opened by ${who}`); }
            if (!req.query.reload) return;
            s.reloads++;
            console.log(`[web:hls] ${nameOf(s)} reloaded by the viewer's app at segment ${s.lastAsked} (made to ${s.made})`);
            if (!s.done.has(s.lastAsked)) { stop(s, 'reload'); s.link = freshLink(baseSource(s.src)); s.startedAt = 0; }
        };
        if (req.query.copy === '1') {
            const c = sessionFor(src, aud, 'copy');
            opened(c);
            if (await givenUp(c)) return res.status(410).type('text/plain').send('This source does not play');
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
        if (req.query.copy !== '1') opened(s);
        if (await givenUp(s)) return res.status(410).type('text/plain').send('This source does not play');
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
        if (!s.init && !s.proc && !s.refusal && !s.asking) start(s, s.lastAsked || 0);
        const t0 = Date.now();
        while (!s.init) {
            if (s.refusal || Date.now() - t0 > WAIT_MS) return notReady(res, s);
            if (!s.proc && !s.asking && Date.now() - s.startedAt > retryGap(s)) start(s, s.lastAsked || 0);
            await new Promise(r => setTimeout(r, 200));
            refreshDone(s);
        }
        res.setHeader('Content-Type', 'video/mp4');
        res.setHeader('Cache-Control', 'no-store');
        res.send(s.init);
    });

    app.get('/api/hls/cseg/:key/:n.m4s', async (req, res) => {
        const s = sessions.get(req.params.key);
        const n = parseInt(req.params.n, 10);
        if (!s || !s.plan || !Number.isInteger(n) || n < 0 || n >= s.segments) return res.status(404).end();
        const files = await waitForSegment(s, n, req);
        if (!files) return notReady(res, s);
        const chain = copyChain(s, n);
        if (!chain) return res.status(503).type('text/plain').send('Segment not ready');
        let body;
        try { body = Buffer.concat(chain.map(readFragment)); } catch (_) { return res.status(503).end(); }
        timeSending(s, n, body.length, res);
        res.setHeader('Content-Type', 'video/mp4');
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Content-Length', String(body.length));
        res.end(body);
    });

    /** A segment that reaches the device slower than it plays: its network, not the source. */
    function timeSending(s, n, bytes, res) {
        const t0 = Date.now();
        const from = s.plan.starts[n];
        const plays = (n + 1 < s.plan.starts.length ? s.plan.starts[n + 1] : s.plan.duration) - from;
        res.once('finish', () => {
            s.sent++;
            const took = (Date.now() - t0) / 1000;
            if (took > Math.max(3, plays * 0.8)) console.warn(`[web:hls] ${nameOf(s)} segment ${n} took ${took.toFixed(1)} s to send ` +
                `(${(bytes / 1e6).toFixed(1)} MB, plays ${plays.toFixed(1)} s): the device's connection is too slow`);
        });
    }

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
        if (!s.done.has(n) && !s.refusal && !s.asking && (!running || n < s.runStart || n > s.made + RESTART_GAP)) start(s, n);
        else if (!running) resumeIfNeeded(s);
        const t0 = Date.now();
        while (!s.done.has(n)) {
            if (s.refusal) { s.failed++; return null; }
            if (Date.now() - t0 > WAIT_MS) {
                s.failed++;
                console.warn(`[web:hls] ${nameOf(s)} segment ${n} not made in ${WAIT_MS / 1000} s (ffmpeg ${s.proc ? 'running' : 'stopped'}, made to ${s.made})`);
                return null;
            }
            // the viewer went elsewhere meanwhile: that request has ffmpeg now
            if (s.lastAsked !== n && Date.now() - t0 > 2000 && (!s.proc || n < s.runStart)) return null;
            stopIfStalled(s);
            // ended, or stopped, without this segment: again, further apart each time the source gave nothing
            if (!s.proc && !s.asking && s.lastAsked === n && Date.now() - s.startedAt > retryGap(s)) start(s, n);
            await new Promise(r => setTimeout(r, 250));
            refreshDone(s);
        }
        const waited = Date.now() - t0;
        if (waited > 1000) { s.waits++; s.waitedMs += waited; s.longestMs = Math.max(s.longestMs, waited); }
        if (waited > 1000) console.log(`[web:hls] ${s.key.slice(0, 8)} segment ${n} kept the viewer waiting ${(waited / 1000).toFixed(1)} s`);
        return true;
    }

    app.get('/api/hls/seg/:key/:n.ts', async (req, res) => {
        const s = sessions.get(req.params.key);
        const n = parseInt(req.params.n, 10);
        if (!s || s.plan || !Number.isInteger(n) || n < 0 || (s.segments && n >= s.segments)) return res.status(404).end();
        if (!await waitForSegment(s, n, req)) return notReady(res, s);
        res.setHeader('Content-Type', 'video/mp2t');
        res.setHeader('Cache-Control', 'no-store');
        res.sendFile(path.join(s.dir, `${String(n).padStart(5, '0')}.ts`));
    });

    console.log('[web:hls] route registered (GET /api/hls/index.m3u8, /api/hls/seg/..., copy: /api/hls/init/..., /api/hls/cseg/...)');
}

module.exports = { registerHlsRoute, SEG_S, _copyPlan: copyPlan, _groupKeyframes: groupKeyframes, _videoRefusal: videoRefusal, _copyChain: copyChain, _copySeekTime: copySeekTime, _ensureDir: ensureDir, _baseSource: baseSource, _sessionFor: sessionFor, _nextMissing: nextMissing, _resumeIfNeeded: resumeIfNeeded, _sessions: sessions,
    _refreshCopy: refreshCopy, _copyArgs: copyArgs, _freshLink: freshLink, _stopIfStalled: stopIfStalled, _summary: summary };
