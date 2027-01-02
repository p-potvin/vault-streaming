// One ffprobe per source link, shared by the audio probe (probe-audio-tracks) and the HLS route (web/hls-route.js),
// and the MKV keyframe index (web/mkv-cues.js) read once per link.
//
// Opening a stream on the iPad ran ffprobe on the same debrid link twice (audio probe 5.6 s, HLS route 6.4 s) and
// read the index after the HLS probe (4.8 s); opening again with the chosen audio track redid all of it. Measured
// Sun, 20 Dec 2026 (operator: "Preparing stream" very slow). A link's answers are kept for CACHE_MS; a failure is
// not kept.

const { execFile } = require('child_process');
const utils = require('./utils');
const { redact } = require('./app-log');

const CACHE_MS = 15 * 60 * 1000;
const MAX_ENTRIES = 40;

// what both callers need: tracks (language, title, channels), the video's codec / pixel format / height / Dolby
// Vision profile, the container and the duration
const ENTRIES = 'stream=index,codec_type,codec_name,profile,level,channels,pix_fmt,color_transfer,height,disposition'
    + ':stream_tags=language,title:stream_side_data=side_data_type,dv_profile:format=duration,format_name';

function probeArgs(url) {
    const args = ['-v', 'error'];
    if (/^https?:\/\//i.test(url)) {
        // only the header is needed; same hardening the ASR path uses
        args.push('-user_agent', 'Mozilla/5.0', '-reconnect', '1', '-reconnect_streamed', '1',
                  '-reconnect_delay_max', '10', '-probesize', '5M', '-analyzeduration', '5M');
    }
    args.push('-show_entries', ENTRIES, '-of', 'json', url);
    return args;
}

/** ffprobe's JSON text for `url`; rejects with a redacted stderr tail. */
function runProbe(url, { timeoutMs = 30000, env = process.env } = {}) {
    return new Promise((resolve, reject) => {
        const child = execFile(utils.getFFprobePath(), probeArgs(url), {
            windowsHide: true, timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: 4 * 1024 * 1024, env,
        }, (err, stdout, stderr) => {
            // redacted before the cut: a tail can start inside the stream resolver config
            if (err && !stdout) return reject(new Error(redact(stderr || err.message || '').slice(-300)));
            resolve(String(stdout || ''));
        });
        child.on('error', reject);
    });
}

function cached(map, key, make) {
    const now = Date.now();
    const hit = map.get(key);
    if (hit && now - hit.at < CACHE_MS) return hit.promise;
    const promise = make();
    map.set(key, { at: now, promise });
    promise.catch(() => { if (map.get(key) && map.get(key).promise === promise) map.delete(key); });
    for (const [k, v] of map) {
        if (map.size <= MAX_ENTRIES && now - v.at < CACHE_MS) break;
        map.delete(k);   // oldest first (insertion order)
    }
    return promise;
}

const probes = new Map();
const indexes = new Map();

/**
 * ffprobe's JSON text for `url`, shared while it runs and kept for CACHE_MS. A probe through a proxy is not shared
 * (another route to the file). `run` is for tests.
 */
function probeSource(url, { timeoutMs, proxyEnv = null, run = runProbe } = {}) {
    if (proxyEnv && Object.keys(proxyEnv).length) return run(url, { timeoutMs, env: { ...process.env, ...proxyEnv } });
    return cached(probes, url, () => run(url, { timeoutMs }));
}

/** The MKV keyframe index of a remote `url` (web/mkv-cues.js readCues: { keyframes, duration } or null). */
function sourceIndex(url, { read = null } = {}) {
    return cached(indexes, url, () => {
        const { readCues } = require('../web/mkv-cues');
        return readCues(read || require('../web/source-relay').reader(url));
    });
}

/** Starts reading the index of a remote link in the background (an MKV about to be opened as HLS copy). */
function prefetchIndex(url) {
    if (!/^https?:\/\//i.test(String(url || ''))) return;
    try { sourceIndex(url).catch(() => { /* the HLS route reads it again and says why */ }); } catch (_) { /* no web/ */ }
}

module.exports = { probeSource, sourceIndex, prefetchIndex, probeArgs, _probes: probes, _indexes: indexes };
