// tests/test_web_playback_devices.js — web playback on another device (Mon, 14 Dec 2026): Moments stays off there
// (web/moments-guard.js), the web client ranks 1080p sources first (js/streaming/ranking.js), and the HLS route
// resumes a stopped ffmpeg before the viewer runs out of segments (web/hls-route.js).
//
//   node tests/test_web_playback_devices.js

// never the live server's segment folder (web/hls-route.js empties its root on start)
process.env.VW_HLS_ROOT = process.env.VW_HLS_ROOT || require('path').join(require('os').tmpdir(), `vw-hls-test-${process.pid}`);

const assert = require('assert');
const { EventEmitter } = require('events');
const child_process = require('child_process');

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

// ── Moments guard ───────────────────────────────────────────────────────────
const { createMomentsGuard, ACTIVE_MS } = require('../web/moments-guard');

function guardWith({ running = [] } = {}) {
    let clock = 1_000_000;
    const calls = [];
    const raggae = {
        pauseStreams: async () => { calls.push('pause'); const p = running.splice(0); return { running: p, paused: p }; },
        resumeStreams: async () => { calls.push('resume'); return { resumed: ['stream:imdb:tt1'] }; },
    };
    const deviceOfReq = (req) => req.device || '';
    const guard = createMomentsGuard({ raggae, now: () => clock, deviceOfReq });
    return { guard, calls, advance: (ms) => { clock += ms; } };
}
const flush = () => new Promise(r => setImmediate(r));

test('a play on another device is not handed to Moments; one on this PC is', () => {
    const { guard } = guardWith();
    const skip = guard.skipIndexing({ device: '100.101.5.7' }, 'moments:index-playback');
    assert.ok(skip && skip.success === false && /another device/.test(skip.skipped));
    assert.strictEqual(guard.skipIndexing({ device: '' }, 'moments:index-playback'), null);
    assert.strictEqual(guard.skipIndexing({ device: '100.101.5.7' }, 'search-torrents'), null);
    assert.strictEqual(guard.isRemote({ device: '100.101.5.7' }), true);
    assert.strictEqual(guard.isRemote({ device: '' }), false);
});

test('another device playing pauses running Moments reads, once a minute at most, and resumes them after', async () => {
    const { guard, calls, advance } = guardWith({ running: ['stream:imdb:tt1'] });
    guard.notePlayback({ device: '100.101.5.7' });
    await flush();
    guard.notePlayback({ device: '100.101.5.7' });   // the next segment: no second pause
    await flush();
    assert.deepStrictEqual(calls, ['pause']);
    advance(ACTIVE_MS - 1000);
    await guard.tick();
    assert.deepStrictEqual(calls, ['pause'], 'still watching: nothing resumed');
    advance(2000);
    await guard.tick();
    assert.deepStrictEqual(calls, ['pause', 'resume']);
    await guard.tick();
    assert.deepStrictEqual(calls, ['pause', 'resume'], 'resumed once');
});

test('nothing resumed when this server paused nothing (the desktop app paused its own on close)', async () => {
    const { guard, calls, advance } = guardWith({ running: [] });
    guard.notePlayback({ device: '100.101.5.7' });
    await flush();
    advance(ACTIVE_MS + 1000);
    await guard.tick();
    assert.deepStrictEqual(calls, ['pause']);
});

test('a play on this PC pauses nothing', async () => {
    const { guard, calls } = guardWith({ running: ['stream:imdb:tt1'] });
    guard.notePlayback({ device: '' });
    await flush();
    assert.deepStrictEqual(calls, []);
});

// ── Ranking on the web client ───────────────────────────────────────────────
global.window = { appSettings: { streamLang: 'en' } };
global.el = () => null;
const { rankTorrents } = require('../js/streaming/ranking');
const uhdRemux = { desc: 'Movie.2019.2160p.UHD.BluRay.REMUX.HDR.HEVC.TrueHD.Atmos-GRP', quality: '2160p', size: '58 GB', isDebridCached: true };
const fhdRemux = { desc: 'Movie.2019.1080p.BluRay.REMUX.AVC.DTS-HD-GRP', quality: '1080p', size: '28 GB', isDebridCached: true };
const fhdWeb = { desc: 'Movie.2019.1080p.WEB-DL.DDP5.1.H.264-GRP', quality: '1080p', size: '6 GB', isDebridCached: true };
const uncached1080 = { desc: 'Movie.2019.1080p.BluRay.x264-GRP', quality: '1080p', size: '9 GB' };
const hd720 = { desc: 'Movie.2019.720p.WEB-DL.x264-GRP', quality: '720p', size: '3 GB', isDebridCached: true };

test('desktop app: the UHD remux leads unless a cached copy over 5x lighter exists (size ratio, 16 Dec 2026)', () => {
    delete window.__vwSourceCeiling;
    assert.strictEqual(rankTorrents([fhdRemux, uhdRemux])[0], uhdRemux, 'no copy 5x lighter: the remux, as before');
    const order = rankTorrents([fhdWeb, fhdRemux, uhdRemux]);
    assert.strictEqual(order[0], fhdWeb, 'the 6 GB encode before the remuxes');
    assert.strictEqual(order[1], uhdRemux, 'then the ranked order');
});

test('web client: a 1080p encode first, a 1080p remux before the 4K one, cached before uncached', () => {
    window.__vwSourceCeiling = 1080;
    const order = rankTorrents([uhdRemux, uncached1080, hd720, fhdRemux, fhdWeb]);
    assert.strictEqual(order[0], fhdWeb);
    assert.ok(order.indexOf(fhdRemux) < order.indexOf(uhdRemux), 'a 1080p remux before a 4K one');
    assert.strictEqual(order[order.length - 1], uncached1080);
    delete window.__vwSourceCeiling;
});

// ── HLS: resumed ahead of need ──────────────────────────────────────────────
const spawned = [];
child_process.spawn = (cmd, args) => {
    const p = new EventEmitter();
    p.stderr = new EventEmitter();
    p.exitCode = null;
    p.killed = false;
    p.kill = () => { p.killed = true; };
    p.args = args;
    spawned.push(p);
    return p;
};
const hls = require('../web/hls-route');

function session(over = {}) {
    return { key: 'k'.repeat(40), src: 'https://x/playback/a', audio: null, height: 1080, dir: require('os').tmpdir(),
             duration: 6000, segments: 1000, proc: null, tries: new Map(), done: new Set(), made: -1, runStart: 0, runPlaylist: null,
             lastAsked: 0, lastSeen: Date.now(), startedAt: 0, speed: null, speedLoggedAt: 0, ...over };
}
const range = (a, b) => new Set(Array.from({ length: b - a + 1 }, (_, i) => a + i));

test('the first segment not made after the viewer', () => {
    assert.strictEqual(hls._nextMissing(session({ lastAsked: 10, done: range(0, 30) })), 31);
    assert.strictEqual(hls._nextMissing(session({ lastAsked: 10, done: range(0, 10) })), 11);
    assert.strictEqual(hls._nextMissing(session({ lastAsked: 998, done: range(0, 999) })), null);
});

test('a stopped ffmpeg starts again when the viewer is within 90 s of what is made, not sooner', () => {
    const far = session({ lastAsked: 10, done: range(0, 40), made: 40 });
    assert.strictEqual(hls._resumeIfNeeded(far), false);
    assert.strictEqual(spawned.length, 0);
    const near = session({ lastAsked: 30, done: range(0, 40), made: 40 });
    assert.strictEqual(hls._resumeIfNeeded(near), true);
    assert.strictEqual(spawned.length, 1);
    const ss = spawned[0].args[spawned[0].args.indexOf('-ss') + 1];
    assert.strictEqual(ss, String(41 * hls.SEG_S), 'from the first segment not made');
});

test('no resume for a viewer gone idle, nor right after a start', () => {
    const idle = session({ lastAsked: 30, done: range(0, 40), lastSeen: Date.now() - 3 * 60 * 1000 });
    assert.strictEqual(hls._resumeIfNeeded(idle), false);
    const fresh = session({ lastAsked: 30, done: range(0, 40), startedAt: Date.now() - 2000 });
    assert.strictEqual(hls._resumeIfNeeded(fresh), false);
});

(async () => {
    let failed = 0;
    for (const [name, fn] of tests) {
        try { await fn(); console.log(`ok   ${name}`); } catch (e) { failed++; console.log(`FAIL ${name}\n     ${e.message}`); }
    }
    console.log(failed ? `${failed} failed` : 'all passed');
    process.exit(failed ? 1 : 0);
})();
