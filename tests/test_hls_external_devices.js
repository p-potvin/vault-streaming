// tests/test_hls_external_devices.js — what made every device but the PC hang (Fri, 01 Jan 2027).
//
//   node tests/test_hls_external_devices.js
//
// A phone's or tablet's player asks web/hls-route.js for one segment after the other. Four ways that went wrong, each
// played here from start to end against a made-up film: frames shown much later than they are decoded (B-frames), a
// source that breaks off, a source that goes silent, and a reload that names the audio track. And two on the iPhone the
// same evening: chapters in the init segment, and a source the gateway refuses.

process.env.VW_HLS_ROOT = require('path').join(require('os').tmpdir(), `vw-hls-devices-${process.pid}`);

const assert = require('assert');
const child_process = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const express = require(path.join(ROOT, 'node_modules', 'express'));
const utils = require(path.join(ROOT, 'src', 'utils.js'));
// another copy of the route can be given, to see these tests fail on it
const hls = require(process.env.HLS_ROUTE || path.join(ROOT, 'web', 'hls-route.js'));

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vw-hls-dev-'));
const said = [];
const print = console.log;
for (const k of ['log', 'warn']) console[k] = (...a) => said.push(a.join(' '));

/** 60 s of HEVC, a keyframe every 5 s; 6 frames a second, so that the reorder delay is as long as in a real film (0.33 s). */
function film() {
    const file = path.join(dir, 'film.mkv');
    const chapters = path.join(dir, 'chapters.txt');
    fs.writeFileSync(chapters, ';FFMETADATA1\n' + [0, 20, 40].map(t => `[CHAPTER]\nTIMEBASE=1/1\nSTART=${t}\nEND=${t + 20}\ntitle=Part ${t}\n`).join(''));
    child_process.execFileSync(utils.getFFmpegPath(), ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=6',
        '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-i', chapters, '-map', '0:v', '-map', '1:a', '-map_chapters', '2', '-t', '60', '-c:v', 'libx265', '-preset', 'ultrafast', '-b:v', '400k',
        '-x265-params', 'keyint=30:min-keyint=30:scenecut=0:open-gop=1:bframes=4:b-adapt=0:b-pyramid=1:log-level=error', '-c:a', 'ac3', file], { windowsHide: true });
    return file;
}

(async () => {
    const file = film();
    const size = fs.statSync(file).size;
    const reads = {};
    // /cut: ffmpeg's first read breaks off half-way and its link is refused for 3 s (an expired one). /mute: it goes silent half-way
    const src = express();
    // the gateway's own address: once `gone` is set it refuses the source, as the real one does
    const gate = { gone: null, asked: 0, opened: 0 };
    src.get('/v1/watch/a.b/film.mkv', (q, r) => {
        const json = /json/.test(q.get('accept') || '');
        gate[json ? 'asked' : 'opened']++;
        if (gate.gone) return json ? r.json({ state: 'failed', reason: gate.gone }) : r.status(410).json({ reason: gate.gone });
        return json ? r.json({ state: 'ready' }) : r.redirect('/good/film.mkv');
    });
    src.get('/:how/film.mkv', (q, r) => {
        const from = Number((/bytes=(\d+)-(\d*)/.exec(q.get('range') || '') || [])[1] || 0);
        const to = Number((/bytes=\d+-(\d+)/.exec(q.get('range') || '') || [])[1] || size - 1);
        const how = q.params.how;
        if (Date.now() < (reads.refuseUntil || 0)) return r.status(403).end();
        r.status(q.get('range') ? 206 : 200).set({ 'Accept-Ranges': 'bytes', 'Content-Length': to - from + 1, 'Content-Range': `bytes ${from}-${to}/${size}` });
        const half = Math.floor(size / 2);
        const long = how !== 'good' && reads.on && from < half && to > half;
        const bad = long && (reads[how] = (reads[how] || 0) + 1) <= 1;
        if (!bad) return fs.createReadStream(file, { start: from, end: to }).pipe(r);
        fs.createReadStream(file, { start: from, end: half }).on('end', () => { if (how === 'cut') setTimeout(() => { reads.refuseUntil = Date.now() + 3000; r.destroy(); }, 200); }).pipe(r, { end: false });
    });
    const app = express();
    hls.registerHlsRoute(app);
    const listen = a => new Promise(r => { const s = a.listen(0, '127.0.0.1', () => r(s)); });
    const s1 = await listen(src);
    const s2 = await listen(app);
    const base = `http://127.0.0.1:${s2.address().port}/api/hls/`;
    const open = async (how, more = '') => (await (await fetch(`${base}index.m3u8?copy=1&src=${encodeURIComponent(`http://127.0.0.1:${s1.address().port}/${how}/film.mkv`)}${more}`)).text()).split('\n');

    /** Every segment in order, as a player asks for them; the frames shown, and the longest wait. */
    async function play(how) {
        const lines = await open(how);
        reads.on = true;
        const init = Buffer.from(await (await fetch(base + /URI="(.+)"/.exec(lines.join('\n'))[1])).arrayBuffer());
        const parts = [init];
        let longest = 0;
        for (const seg of lines.filter(l => l.startsWith('cseg/'))) {
            const t = Date.now();
            const res = await fetch(base + seg);
            assert.strictEqual(res.status, 200, `${how}: ${seg.split('/').pop()} sent (${said.slice(-3).join(' | ')})`);
            parts.push(Buffer.from(await res.arrayBuffer()));
            longest = Math.max(longest, Date.now() - t);
        }
        reads.on = false;
        const out = path.join(dir, `${how.replace(/\W/g, '_')}.mp4`);
        fs.writeFileSync(out, Buffer.concat(parts));
        const shown = child_process.execFileSync(utils.getFFprobePath(), ['-v', 'error', '-select_streams', 'v', '-show_entries', 'packet=pts_time', '-of', 'csv=p=0', out],
            { windowsHide: true }).toString().trim().split(/\r?\n/).map(parseFloat).sort((a, b) => a - b);
        return { shown, longest, init };
    }
    const whole = ({ shown }, how, seams = 0) => {
        assert.strictEqual(shown.length, 360, `${how}: every frame once`);
        // where a second run takes over, ffmpeg puts the first two frames a place or two off (0.08 s in a real film), never a hole
        const uneven = shown.slice(1).map((t, i) => t - shown[i]).filter(d => Math.abs(d - 1 / 6) > 0.01);
        assert.ok(uneven.length <= seams * 4 && uneven.every(d => d < 0.6), `${how}: uneven steps ${uneven.map(d => d.toFixed(3))}`);
    };

    let failed = 0;
    const test = async (name, fn) => {
        const t = Date.now();
        try { await fn(); print(`ok   ${name} (${((Date.now() - t) / 1000).toFixed(1)} s)`); } catch (e) { failed++; print(`FAIL ${name}\n     ${e.message}`); }
    };
    const only = process.env.ONLY ? process.env.ONLY.split(',') : null;
    const tests = {
        frames: ['frames shown later than decoded: every segment, no wait, one run of ffmpeg', async () => {
            const r = await play('good');
            whole(r, 'good');
            assert.ok(r.longest < 5000, `longest wait ${r.longest} ms`);
            assert.strictEqual(said.filter(l => /ffmpeg \(copy\) from/.test(l)).length, 1);
        }],
        chapters: ['the film has chapters: the init segment holds picture and sound, nothing else', async () => {
            assert.match(child_process.execFileSync(utils.getFFprobePath(), ['-v', 'error', '-show_chapters', file], { windowsHide: true }).toString(), /Part 20/);
            const { init } = await play('good');
            assert.strictEqual(init.toString('latin1').split('trak').length - 1, 2, 'two tracks');
            for (const box of ['chpl', 'chap', 'tx3g', 'text']) assert.ok(!init.includes(box), `no ${box}`);
        }],
        refused: ['a source the gateway refuses is given up in seconds, without being hammered, and plays once it is back', async () => {
            for (const more of ['', '&h=720']) {                      // copied, and encoded
                const how = 'v1/watch/a.b';
                const q = (x = '') => fetch(`${base}index.m3u8?${more ? '' : 'copy=1&'}src=${encodeURIComponent(`http://127.0.0.1:${s1.address().port}/${how}/film.mkv`)}${more}${x}`);
                gate.gone = null;
                const seg = (await (await q()).text()).split('\n').find(l => /^c?seg\//.test(l));
                Object.assign(gate, { gone: 'dead', asked: 0, opened: 0 });
                require(path.join(ROOT, 'web', 'source-relay.js'))._files.clear();      // this film is so small that all of it is kept
                const t = Date.now();
                assert.strictEqual((await fetch(base + seg)).status, 410);
                assert.ok(Date.now() - t < 12000, `given up after ${Date.now() - t} ms`);
                assert.ok(gate.asked <= 3 && gate.opened <= 4, `asked ${gate.asked}, opened ${gate.opened}`);
                const t2 = Date.now();
                assert.strictEqual((await fetch(base + seg.replace('/0.', '/1.'))).status, 410);
                assert.strictEqual((await q('&reload=1')).status, 410);
                assert.ok(Date.now() - t2 < 1000, 'the next ones at once');
                gate.gone = null;
                assert.strictEqual((await q('&reload=2')).status, 200);
                assert.strictEqual((await fetch(base + seg)).status, 200, 'plays again');
            }
        }],
        reload: ['a reload that names the first track keeps the session and what is made', async () => {
            const key = l => /cseg\/(\w+)\//.exec(l.join('\n'))[1];
            assert.strictEqual(key(await open('good', '&audio=0&reload=1')), key(await open('good')));
        }],
        cut: ['a source that breaks off: the cut piece is made again, and the log says so', async () => {
            whole(await play('cut'), 'cut', 1);
            assert.ok(reads.cut >= 1 && said.some(l => /ended early/.test(l)), 'it did break off, and the log says so');
        }],
        mute: ['a source that goes silent is opened again well before the player gives up', async () => {
            const r = await play('mute');
            whole(r, 'mute');
            assert.ok(reads.mute >= 1 && r.longest < 30000, `longest wait ${r.longest} ms`);
        }],
    };
    for (const [id, [name, fn]] of Object.entries(tests)) if (!only || only.includes(id)) await test(name, fn);
    if (process.env.SHOW) print(said.join('\n'));
    s1.closeAllConnections(); s2.closeAllConnections();
    for (const s of hls._sessions.values()) if (s.proc) s.proc.kill();
    setTimeout(() => {
        for (const d of [dir, process.env.VW_HLS_ROOT]) try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) { /* still open */ }
        process.exit(failed ? 1 : 0);
    }, 500);
})().catch((e) => { print(e.stack); process.exit(1); });
