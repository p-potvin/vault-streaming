// tests/test_transcode_backpressure.js — src/ipc/transcode.ipc.js against a real ffmpeg (skipped without one):
//   - transcode-stream-pause stops the chunks and -resume brings them back; a pause for an older session is ignored
//   - buildArgs({ emptyMoov }) : the default empty moov (MediaSource init segment) and the progressive form
//   - a missing audio index (`-map 0:a:N?`) no longer fails the start
// The source is a short clip made with ffmpeg's test pattern and served from 127.0.0.1, never a real stream.
// Run: node tests/test_transcode_backpressure.js

const assert = require('assert');
const child_process = require('child_process');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

function hasFfmpeg() {
    try { child_process.execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return true; } catch (_) { return false; }
}
if (!hasFfmpeg()) { console.log('SKIPPED test_transcode_backpressure: no ffmpeg on PATH'); process.exit(0); }

// The test machine may list h264_nvenc without a GPU behind it: make the encoder probe answer libx264.
const realExecFileSync = child_process.execFileSync;
child_process.execFileSync = (cmd, args, opts) => (Array.isArray(args) && args.includes('-encoders'))
    ? ' V....D libx264  H.264\n' : realExecFileSync(cmd, args, opts);

const { registerTranscodeIpc, buildArgs } = require('../src/ipc/transcode.ipc');
const utils = require('../src/utils');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vw-transcode-test-'));
const SRC = path.join(dir, 'src.mp4');
child_process.execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=24',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-t', '20', '-c:v', 'libx264', '-preset', 'ultrafast',
    '-c:a', 'aac', '-movflags', '+faststart', '-y', SRC]);

const server = http.createServer((req, res) => {
    const size = fs.statSync(SRC).size;
    const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
    if (m) {
        const start = Number(m[1]); const end = m[2] ? Number(m[2]) : size - 1;
        res.writeHead(206, { 'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1,
                             'Content-Range': `bytes ${start}-${end}/${size}` });
        fs.createReadStream(SRC, { start, end }).pipe(res);
    } else {
        res.writeHead(200, { 'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes', 'Content-Length': size });
        fs.createReadStream(SRC).pipe(res);
    }
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Run buildArgs' command to the end and return its output. */
function runArgs(args) {
    return new Promise((resolve, reject) => {
        const p = child_process.spawn(utils.getFFmpegPath(), args);
        const out = []; let err = '';
        p.stdout.on('data', (d) => out.push(d));
        p.stderr.on('data', (d) => { err += d; });
        p.on('close', (code) => code === 0 ? resolve(Buffer.concat(out)) : reject(new Error(`ffmpeg ${code}: ${err.slice(-400)}`)));
    });
}

/** The top-level boxes of an MP4: [{ type, start, size }]. */
function boxes(buf) {
    const list = [];
    for (let i = 0; i + 8 <= buf.length;) {
        const size = buf.readUInt32BE(i); const type = buf.toString('latin1', i + 4, i + 8);
        if (size < 8) break;
        list.push({ type, start: i, size });
        i += size;
    }
    return list;
}
/** The sample count of the first stsz box inside `buf` (the first track's). */
function firstStszCount(buf) {
    const i = buf.indexOf('stsz', 0, 'latin1');
    return i < 0 ? null : buf.readUInt32BE(i + 12);
}

async function main() {
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${server.address().port}/src.mp4`;
    const base = { url, startTime: 0, targetHeight: 240, encoder: 'libx264' };

    // ── buildArgs: the two MP4 forms ──
    const msOut = await runArgs(buildArgs({ ...base }));
    const msBoxes = boxes(msOut).map((b) => b.type);
    assert.deepStrictEqual(msBoxes.slice(0, 3), ['ftyp', 'moov', 'moof'], 'empty moov: init segment, then fragments');
    const msMoov = boxes(msOut).find((b) => b.type === 'moov');
    assert.strictEqual(firstStszCount(msOut.subarray(msMoov.start, msMoov.start + msMoov.size)), 0,
        'the MediaSource form carries no samples in its moov');

    const pOut = await runArgs(buildArgs({ ...base, emptyMoov: false }));
    const pBoxes = boxes(pOut);
    assert.strictEqual(pBoxes[1].type, 'moov', 'progressive form: moov right after ftyp');
    assert.ok(firstStszCount(pOut.subarray(pBoxes[1].start, pBoxes[1].start + pBoxes[1].size)) > 0,
        'the progressive form describes its first fragment in the moov');
    assert.ok(pBoxes.some((b) => b.type === 'moof'), 'and is still fragmented after it');
    const pFile = path.join(dir, 'progressive.mp4');
    fs.writeFileSync(pFile, pOut);
    const dur = parseFloat(child_process.execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration',
        '-of', 'csv=p=0', pFile], { encoding: 'utf8' }));
    assert.ok(Math.abs(dur - 20) < 1, `progressive output plays the whole clip (${dur} s)`);
    console.log('ok 1 empty moov and progressive forms');

    // ── a missing audio stream no longer fails the start ──
    const noAudio = await runArgs(buildArgs({ ...base, audioIndex: 5 }));
    assert.ok(noAudio.length > 1000, 'audio index 5 of a 1-track source: ffmpeg still produces the video');
    console.log('ok 2 optional stream maps');

    // ── pause / resume through the IPC handlers ──
    const handlers = new Map();
    registerTranscodeIpc({ handle: (ch, fn) => handlers.set(ch, fn) });
    let chunks = 0; let done = false; let errored = null;
    const event = { sender: { isDestroyed: () => false, send: (ch, data) => {
        if (ch === 'transcode-chunk') chunks++;
        if (ch === 'transcode-status' && data.type === 'done') done = true;
        if (ch === 'transcode-status' && data.type === 'error') errored = data.error;
    } } };
    const res = await handlers.get('transcode-stream-start')(event, { url, targetHeight: 240 });
    assert.ok(res.success, 'started');
    for (let i = 0; i < 100 && chunks === 0; i++) await sleep(50);
    assert.ok(chunks > 0, 'chunks arrive');

    const stale = await handlers.get('transcode-stream-pause')(null, { session: res.session - 1 });
    assert.strictEqual(stale.changed, false, 'a pause for an older session is ignored');

    const paused = await handlers.get('transcode-stream-pause')(null, { session: res.session });
    assert.strictEqual(paused.changed, true, 'pause takes effect');
    const atPause = chunks;
    await sleep(1500);
    assert.strictEqual(chunks, atPause, 'no chunk while paused');
    assert.strictEqual(done, false, 'ffmpeg waits instead of finishing');

    const resumed = await handlers.get('transcode-stream-resume')(null, { session: res.session });
    assert.strictEqual(resumed.changed, true, 'resume takes effect');
    for (let i = 0; i < 300 && !done && !errored; i++) await sleep(50);
    assert.strictEqual(errored, null, 'no ffmpeg error');
    assert.ok(done, 'the transcode runs to the end after resume');
    assert.ok(chunks > atPause, 'chunks came again after resume');
    await handlers.get('transcode-stream-stop')();
    console.log('ok 3 pause and resume');

    console.log('ALL TRANSCODE BACKPRESSURE TESTS PASSED');
}

main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
});
