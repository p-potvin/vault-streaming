// tests/test_hls_copy.js — HLS copy mode for the iOS app (Wed 16 Dec 2026).
//
//   node tests/test_hls_copy.js
//
// The operator's ask: no re-encoding for the iOS app ("there's just no good reason to be remuxing"). The video goes
// out as it is, cut on its own keyframes (read from the MKV's Cues), and only the audio is encoded. Offline: a 30 s
// MKV is made with ffmpeg (H.264, a keyframe every 2 s, AC-3 audio), served over HTTP with byte ranges, and played
// through web/hls-route.js: playlist, init segment, the first segment, a seek far ahead, the last segment.

// never the live server's segment folder (web/hls-route.js empties its root on start)
process.env.VW_HLS_ROOT = process.env.VW_HLS_ROOT || require('path').join(require('os').tmpdir(), `vw-hls-test-${process.pid}`);

const assert = require('assert');
const child_process = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const tests = [];
const test = (name, fn) => tests.push([name, fn]);

const hls = require(path.join(ROOT, 'web', 'hls-route.js'));
const { readCues, fileRangeReader } = require(path.join(ROOT, 'web', 'mkv-cues.js'));
const fmp4 = require(path.join(ROOT, 'web', 'fmp4.js'));
const utils = require(path.join(ROOT, 'src', 'utils.js'));

// ── pure parts ───────────────────────────────────────────────────────────────

test('keyframes are grouped into segments of at least 6 s', () => {
    const kf = [0, 2, 4, 6, 8, 10.5, 12, 14, 19, 20, 29.5];
    assert.deepStrictEqual(hls._groupKeyframes(kf, 30), [0, 6, 12, 19]);   // 29.5: under 1 s from the end, no segment
});

test('videos the device decodes are copied; the others are encoded', () => {
    const r = hls._videoRefusal;
    assert.strictEqual(r({ codec_name: 'h264', pix_fmt: 'yuv420p' }), null);
    assert.strictEqual(r({ codec_name: 'hevc', pix_fmt: 'yuv420p10le' }), null);
    assert.match(r({ codec_name: 'h264', pix_fmt: 'yuv420p10le' }), /H\.264/);              // Hi10P
    assert.match(r({ codec_name: 'av1', pix_fmt: 'yuv420p10le' }), /av1/);
    assert.match(r({ codec_name: 'hevc', pix_fmt: 'yuv420p10le', side_data_list: [{ dv_profile: 7 }] }), /profile 7/);
    assert.strictEqual(r({ codec_name: 'hevc', pix_fmt: 'yuv420p10le', side_data_list: [{ dv_profile: 8 }] }), null);
});

test('a run seeks a little past the segment keyframe, never past the next one', () => {
    const plan = { starts: [0, 6, 12], keyframes: [0, 2, 4, 6, 6.2, 8, 12, 14] };
    assert.strictEqual(hls._copySeekTime(plan, 0), 0);
    assert.ok(Math.abs(hls._copySeekTime(plan, 1) - 6.1) < 1e-9);   // next keyframe 0.2 s later: halfway
    assert.ok(Math.abs(hls._copySeekTime(plan, 2) - 12.3) < 1e-9);
});

test('a segment is whole only when its fragments join from its keyframe to the next segment', () => {
    const plan = { starts: [0, 6, 12], keyframes: [0, 2, 4, 6, 8, 10, 12, 14], duration: 16 };
    const f = (t, dur) => [Math.round(t * 1000), { t, dur, path: `f${t}` }];
    const s = { plan, files: new Map([f(0, 2), f(2, 2), f(4, 2), f(6, 2), f(10, 2), f(12, 2), f(14, 2)]) };
    assert.deepStrictEqual(hls._copyChain(s, 0).map(x => x.path), ['f0', 'f2', 'f4']);
    assert.strictEqual(hls._copyChain(s, 1), null, '8-10 is missing');
    s.files.set(8000, { t: 8, dur: 2, path: 'f8' });
    assert.deepStrictEqual(hls._copyChain(s, 1).map(x => x.path), ['f6', 'f8', 'f10']);
    assert.deepStrictEqual(hls._copyChain(s, 2).map(x => x.path), ['f12', 'f14']);
});

// ── end to end, on a made-up MKV ─────────────────────────────────────────────

function makeSample(dir) {
    const file = path.join(dir, 'sample.mkv');
    child_process.execFileSync(utils.getFFmpegPath(), ['-v', 'error', '-y',
        '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=24', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000',
        '-t', '30', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '48', '-keyint_min', '48', '-sc_threshold', '0',
        '-c:a', 'ac3', '-ac', '2', file], { windowsHide: true });
    return file;
}

function videoPackets(buf, dir, name) {
    const f = path.join(dir, name);
    fs.writeFileSync(f, buf);
    const fp = utils.getFFmpegPath().replace('ffmpeg.exe', 'ffprobe.exe').replace(/ffmpeg$/, 'ffprobe');
    const out = child_process.execFileSync(fp, ['-v', 'error', '-select_streams', 'v', '-show_entries', 'packet=pts_time,flags',
        '-of', 'csv=p=0', f], { windowsHide: true }).toString().trim().split(/\r?\n/);
    return out.map(l => ({ t: parseFloat(l), key: /K/.test(l) }));
}

test('copy mode plays a whole MKV: playlist on its keyframes, init, segments in place after a seek', async () => {
    const express = require(path.join(ROOT, 'node_modules', 'express'));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vw-hls-copy-'));
    const servers = [];
    try {
        const file = makeSample(dir);
        const cues = await readCues(fileRangeReader(file));
        assert.ok(cues && cues.keyframes.length >= 14, 'keyframe index read');
        assert.deepStrictEqual(cues.keyframes.slice(0, 3), [0, 2, 4]);

        const src = express();
        src.get('/sample.mkv', (q, r) => r.sendFile(file));
        const app = express();
        const log = console.log;
        console.log = () => {};
        hls.registerHlsRoute(app);
        console.log = log;
        const listen = (a) => new Promise(r => { const s = a.listen(0, '127.0.0.1', () => r(s)); servers.push(s); });
        const s1 = await listen(src);
        const s2 = await listen(app);
        const srcUrl = `http://127.0.0.1:${s1.address().port}/sample.mkv`;
        const base = `http://127.0.0.1:${s2.address().port}/api/hls/`;
        const get = async (u) => { const r = await fetch(base + u); return { status: r.status, text: r.headers.get('content-type'), buf: Buffer.from(await r.arrayBuffer()) }; };

        console.log = () => {};
        const pl = await get(`index.m3u8?copy=1&src=${encodeURIComponent(srcUrl)}`);
        const lines = pl.buf.toString().split('\n');
        const segs = lines.filter(l => l.startsWith('cseg/'));
        const init = /URI="(.+)"/.exec(lines.find(l => l.startsWith('#EXT-X-MAP')))[1];
        const i = await get(init);
        const first = await get(segs[0]);
        const mid = await get(segs[3]);       // far from what is made: a new run, seeking
        const last = await get(segs[segs.length - 1]);
        console.log = log;

        assert.strictEqual(pl.status, 200);
        assert.ok(lines.includes('#EXT-X-VERSION:7') && lines.includes('#EXT-X-ENDLIST'));
        assert.strictEqual(segs.length, 5, 'segments of 6 s on 2 s keyframes: 0, 6, 12, 18, 24');
        assert.strictEqual(lines.filter(l => /^#EXTINF:6\.00/.test(l)).length, 5, 'the last one may carry the audio frame past 30 s');
        assert.strictEqual(i.status, 200);
        assert.ok(fmp4.videoTrack(i.buf), 'init segment has the video track');
        for (const [name, seg, from] of [['first', first, 0], ['mid', mid, 18], ['last', last, 24]]) {
            assert.strictEqual(seg.status, 200, `${name} segment served`);
            const pk = videoPackets(Buffer.concat([i.buf, seg.buf]), dir, `${name}.mp4`);
            const keys = pk.filter(p => p.key).map(p => p.t);
            // timestamps are the film's own plus the 10 s offset, so every run lines up on one timeline
            assert.ok(Math.abs(keys[0] - (from + 10)) < 0.1, `${name}: starts on its keyframe (${keys[0]})`);
            assert.ok(Math.max(...pk.map(p => p.t)) < from + 10 + 6.1, `${name}: stays in its 6 s`);
            assert.strictEqual(keys.length, 3, `${name}: its three 2 s GOPs`);
        }
    } finally {
        servers.forEach(s => s.close());
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('two playlist requests at once share one probe; the session they name stays (Sun, 20 Dec 2026)', async () => {
    const express = require(path.join(ROOT, 'node_modules', 'express'));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vw-hls-race-'));
    const servers = [];
    const log = console.log;
    try {
        const file = makeSample(dir);
        const src = express();
        src.get('/race.mkv', (q, r) => r.sendFile(file));
        const app = express();
        console.log = () => {};
        hls.registerHlsRoute(app);
        const listen = (a) => new Promise(r => { const s = a.listen(0, '127.0.0.1', () => r(s)); servers.push(s); });
        const s1 = await listen(src);
        const s2 = await listen(app);
        const base = `http://127.0.0.1:${s2.address().port}/api/hls/`;
        const u = `index.m3u8?copy=1&src=${encodeURIComponent(`http://127.0.0.1:${s1.address().port}/race.mkv`)}`;
        const [a, b] = await Promise.all([fetch(base + u).then(r => r.text()), fetch(base + u).then(r => r.text())]);
        const init = /URI="(.+)"/.exec(a);
        assert.ok(init && /URI="/.test(b), 'both got the copy playlist');
        const i = await fetch(base + init[1]);
        assert.strictEqual(i.status, 200, 'the init segment of the session they name is served');
    } finally {
        console.log = log;
        servers.forEach(s => s.close());
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('a session whose folder was removed makes it again and forgets its segments (Sun, 20 Dec 2026)', () => {
    // the live server lost its folder to a test run: ffmpeg could not start there (ENOENT) and the segments it had
    // listed were waited for in vain, about 5 minutes until the app reloaded
    const dir = path.join(os.tmpdir(), `vw-hls-gone-${process.pid}`, 'session');
    fs.rmSync(path.dirname(dir), { recursive: true, force: true });
    const s = { key: 'abcdef12', dir, done: new Set([0, 1, 2]), made: 2, files: new Map([[0, {}]]), seen: new Set(['x']),
                initPath: 'init-0.mp4', track: { trackId: 1 } };
    const warn = console.warn;
    console.warn = () => {};
    try { hls._ensureDir(s); } finally { console.warn = warn; }
    assert.ok(fs.existsSync(dir), 'folder made again');
    assert.strictEqual(s.done.size, 0);
    assert.strictEqual(s.made, -1);
    assert.strictEqual(s.files.size, 0);
    assert.strictEqual(s.initPath, null);
    s.done.add(5);
    hls._ensureDir(s);
    assert.ok(s.done.has(5), 'a folder that is there: nothing forgotten');
    fs.rmSync(path.dirname(dir), { recursive: true, force: true });
});

test('fragment lengths come from their samples: HEVC with B-frames chains without gaps (Sun, 20 Dec 2026)', () => {
    // ffmpeg's EXTINF said 10.427 s for HEVC GOPs of 10.26 s: segment 2 of every such film never became whole and
    // the iOS app waited until "resource unavailable". The trun durations join each fragment to the next exactly.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vw-hls-dur-'));
    try {
        const ff = utils.getFFmpegPath();
        const src = path.join(dir, 'hevc.mkv');
        child_process.execFileSync(ff, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=24000/1001',
            '-t', '20', '-c:v', 'libx265', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p10le',
            '-x265-params', 'keyint=250:min-keyint=1:bframes=4:b-pyramid=1:log-level=error',
            '-force_key_frames', '0,2.3,4.9,6.75,10.26,14.1', src], { windowsHide: true });
        child_process.execFileSync(ff, ['-v', 'error', '-y', '-copyts', '-i', src, '-c:v', 'copy', '-tag:v', 'hvc1',
            '-output_ts_offset', '10', '-f', 'hls', '-hls_time', '0.1', '-hls_list_size', '0', '-hls_segment_type', 'fmp4',
            '-hls_segment_options', 'movflags=+frag_discont', '-hls_fmp4_init_filename', 'init.mp4',
            '-hls_segment_filename', path.join(dir, 'f-%03d.m4s'), path.join(dir, 'run.m3u8')], { windowsHide: true, cwd: dir });
        const track = fmp4.videoTrack(fs.readFileSync(path.join(dir, 'init.mp4')));
        const frags = fs.readdirSync(dir).filter(f => /^f-\d+\.m4s$/.test(f)).sort()
            .map(f => { const b = fs.readFileSync(path.join(dir, f)); return { t: fmp4.fragmentTime(b, track), d: fmp4.fragmentDuration(b, track) }; });
        assert.ok(frags.length >= 6, `fragments made (${frags.length})`);
        for (let i = 1; i < frags.length; i++) {
            assert.ok(frags[i - 1].d > 0, 'a duration read');
            assert.ok(Math.abs(frags[i - 1].t + frags[i - 1].d - frags[i].t) < 1e-6, `fragment ${i} starts where ${i - 1} ends`);
        }
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('an encode fits a 16:9 box of the ceiling and never enlarges (wide 720p broke NVENC at level 4.1)', () => {
    const { fitScale } = require(path.join(ROOT, 'src', 'ipc', 'transcode.ipc.js'));
    const ff = utils.getFFmpegPath();
    const size = (w, h, ceil) => {
        const out = child_process.spawnSync(ff, ['-hide_banner', '-f', 'lavfi', '-i', `color=size=${w}x${h}:rate=1`, '-frames:v', '1',
            '-vf', `${fitScale(ceil)},showinfo`, '-f', 'null', '-'], { windowsHide: true, encoding: 'utf8' });
        const m = /s:(\d+)x(\d+)/.exec(out.stderr || '');
        return m ? `${m[1]}x${m[2]}` : out.stderr;
    };
    assert.strictEqual(size(1280, 534, 1080), '1280x534', 'a wide 720p stays as it is (was 2590x1080)');
    assert.strictEqual(size(3840, 1600, 1080), '1920x800', 'a wide 4K fits 1920 wide');
    assert.strictEqual(size(3840, 2160, 1080), '1920x1080');
    assert.strictEqual(size(1440, 1080, 720), '960x720', '4:3 limited by height');
});

(async () => {
    let failed = 0;
    for (const [name, fn] of tests) {
        try { await fn(); console.log(`ok   ${name}`); }
        catch (e) { failed++; console.log(`FAIL ${name}\n     ${e.stack.split('\n').slice(0, 3).join('\n     ')}`); }
    }
    console.log(`${tests.length - failed}/${tests.length} passed`);
    process.exit(failed ? 1 : 0);
})();
