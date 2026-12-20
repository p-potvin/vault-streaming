// tests/test_web_full_length.js — the web client plays the whole title and a reload resumes it (Tue 15 Dec 2026).
//
//   node tests/test_web_full_length.js
//
// What went wrong, as michael saw it: in a browser, a stream played about 10.5 s and stopped; play repeated those
// seconds; the first source was then taken for a provider error clip. And the automatic reload mid-stream ("Reloading
// the stream…") left the video stopped at the start.

// never the live server's segment folder (web/hls-route.js empties its root on start)
process.env.VW_HLS_ROOT = process.env.VW_HLS_ROOT || require('path').join(require('os').tmpdir(), `vw-hls-test-${process.pid}`);

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const child_process = require('child_process');

const tests = [];
const test = (name, fn) => tests.push([name, fn]);
const ROOT = path.join(__dirname, '..');

// ── The cause: the piped MP4's header describes its first fragment only ─────

/** The movie header's duration in seconds (mvhd), or null. */
function mvhdSeconds(buf) {
    let off = 0;
    while (off + 8 <= buf.length) {
        const size = buf.readUInt32BE(off);
        const type = buf.toString('latin1', off + 4, off + 8);
        if (type === 'moov') {
            const m = buf.indexOf('mvhd', off, 'latin1');
            if (m < 0) return null;
            const v = buf[m + 4];
            const ts = v === 0 ? buf.readUInt32BE(m + 16) : buf.readUInt32BE(m + 24);
            const dur = v === 0 ? buf.readUInt32BE(m + 20) : Number(buf.readBigUInt64BE(m + 28));
            return dur / ts;
        }
        if (size < 8) return null;
        off += size;
    }
    return null;
}

test('cause: the piped (progressive) MP4 tells a browser its length is the first fragment', () => {
    const ffmpeg = (() => { try { return require('../src/utils').getFFmpegPath(); } catch (_) { return 'ffmpeg'; } })();
    const probe = child_process.spawnSync(ffmpeg, ['-version']);
    if (probe.status !== 0) { console.log('     (no ffmpeg here: skipped)'); return; }
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vw-full-length-'));
    try {
        const src = path.join(dir, 'src.mkv');
        // 40 s at 23.976 fps; libx264, like NVENC, puts a keyframe every 250 frames (10.43 s)
        const mk = child_process.spawnSync(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=24000/1001',
            '-f', 'lavfi', '-i', 'sine=frequency=500:sample_rate=48000', '-t', '40', '-c:v', 'libx264', '-preset', 'ultrafast',
            '-c:a', 'aac', src]);
        assert.strictEqual(mk.status, 0, String(mk.stderr));
        const { buildArgs } = require('../src/ipc/transcode.ipc');
        const run = (emptyMoov) => {
            const args = buildArgs({ url: src, startTime: 0, targetHeight: 180, encoder: 'libx264', emptyMoov })
                .filter((a, i, all) => !(a === '-reconnect' || a === '-reconnect_streamed' || a === '-reconnect_delay_max'
                    || ['-reconnect', '-reconnect_streamed', '-reconnect_delay_max'].includes(all[i - 1])));
            const r = child_process.spawnSync(ffmpeg, ['-v', 'error', ...args], { maxBuffer: 1 << 28 });
            assert.strictEqual(r.status, 0, String(r.stderr));
            return r.stdout;
        };
        const piped = mvhdSeconds(run(false));
        assert.ok(piped > 9 && piped < 12, `the piped form's header says ${piped} s for a 40 s title`);
        // what MediaSource gets: an empty moov (duration 0), the player sets the real runtime itself
        assert.strictEqual(mvhdSeconds(run(true)), 0);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

// ── Which browsers play through MediaSource ─────────────────────────────────

function loadOverrides(ua, { maxTouchPoints = 0, hls = false } = {}) {
    const proto = {};
    Object.defineProperty(proto, 'src', { configurable: true, enumerable: true, get() { return this._s || ''; },
                                         set(v) { this._s = String(v); } });
    const window = { location: { href: 'https://web.example/', origin: 'https://web.example' } };
    const ctx = {
        window, navigator: { userAgent: ua, maxTouchPoints }, location: window.location, URL,
        HTMLMediaElement: { prototype: proto }, Element: { prototype: { requestFullscreen() {} } },
        console: { info() {}, log() {}, warn() {} },
        document: {
            createElement: () => ({ canPlayType: (t) => (hls && /mpegurl/.test(t) ? 'maybe' : '') }),
            getElementById: () => null, addEventListener() {}, documentElement: { classList: { add() {} } },
        },
    };
    window.addEventListener = () => {};
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'web/public/web-overrides.js'), 'utf8'), ctx);
    return { window, proto };
}

test('desktop Chrome / Firefox and Android: MediaSource transcode; Safari: HLS', () => {
    const chrome = loadOverrides('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36');
    assert.strictEqual(chrome.window.__vwServerTranscode, true);
    assert.strictEqual(chrome.window.__vwUsesHls, false);
    const firefox = loadOverrides('Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0');
    assert.strictEqual(firefox.window.__vwServerTranscode, true);
    const ipad = loadOverrides('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.1 Safari/605.1.15',
        { maxTouchPoints: 5, hls: true });
    assert.strictEqual(ipad.window.__vwUsesHls, true);
    assert.strictEqual(ipad.window.__vwServerTranscode, false);
});

test('the address as set is kept beside the rewritten one (what the reload compares)', () => {
    const { proto } = loadOverrides('Mozilla/5.0 (iPad) AppleWebKit/605.1.15 Version/18.1 Safari/605.1.15',
        { maxTouchPoints: 5, hls: true });
    const vp = Object.create(proto);
    const fresh = 'https://comet.example/c/playback/abc/0/0/n/n?torrent_name=X.mkv&reload=123';
    vp.src = fresh;
    assert.ok(vp.src.startsWith('/api/hls/index.m3u8?src='), vp.src);
    assert.strictEqual(vp._vwSourceUrl, fresh);
});

test('player: the reload compares the address as set, not the rewritten route', () => {
    const src = fs.readFileSync(path.join(ROOT, 'js/player/player.js'), 'utf8');
    assert.ok(/if \(playingSrc\(\) !== fresh \|\| window\.activeStreamingMedia !== media\) return;/.test(src));
    assert.ok(!/if \(vp\.src !== fresh/.test(src), 'no comparison of the rewritten vp.src left');
    assert.ok(/return \(vp && vp\._vwSourceUrl\) \|\| \(vp \? vp\.src : ''\);/.test(src));
});

test('player: a status clip is recognised from the source runtime the probe read, not the transcode length', () => {
    const src = fs.readFileSync(path.join(ROOT, 'js/player/player.js'), 'utf8');
    assert.ok(/if \(media && isRemote && !viaMse\) \{\s*vp\.addEventListener\('loadedmetadata', function statusVideoGuard/.test(src));
    assert.ok(/srcSecs > 0 && srcSecs < 60[\s\S]{0,80}statusVideoFound\(media, srcSecs\)/.test(src));
    assert.ok(/if \(!tHeight && viaMse\)/.test(src), 'web without HLS always transcodes through MediaSource');
});

// ── HLS: a reload keeps its session ─────────────────────────────────────────

test('HLS: a reload (fresh link) keeps the session, its duration and its segments; ffmpeg moves to the new link', () => {
    const hls = require('../web/hls-route');
    const base = 'https://comet.example/c/playback/abc/0/0/n/n?torrent_name=X.mkv';
    assert.strictEqual(hls._baseSource(`${base}&reload=1734300000000`), base);
    assert.strictEqual(hls._baseSource(base), base);
    assert.strictEqual(hls._baseSource('not a url'), 'not a url');

    const a = hls._sessionFor(base, null, 1080);
    a.duration = 6000; a.segments = 1000; a.done.add(0); a.done.add(1);
    let killed = false;
    a.proc = { exitCode: null, killed: false, kill() { killed = true; } };
    const reload = `${base}&reload=1734300000000`;
    const b = hls._sessionFor(reload, null, 1080);
    assert.strictEqual(b, a, 'same session');
    assert.strictEqual(b.src, reload, 'the next ffmpeg reads the fresh link');
    assert.strictEqual(b.duration, 6000);
    assert.ok(b.done.has(1));
    assert.ok(killed, 'the ffmpeg on the old link stopped');
    assert.strictEqual(b.proc, null);
    hls._sessions.delete(a.key);
    fs.rmSync(a.dir, { recursive: true, force: true });
});

(async () => {
    let failed = 0;
    for (const [name, fn] of tests) {
        try { await fn(); console.log(`ok   ${name}`); } catch (e) { failed++; console.log(`FAIL ${name}\n     ${e.message}`); }
    }
    console.log(`${tests.length - failed}/${tests.length} passed`);
    process.exit(failed ? 1 : 0);
})();
