// tests/test_trailers_from_pc.js — on another tailnet device Clopeux-Desktop downloads the trailer (vault-raggae
// POST /v1/trailers/<id>/download) and the device plays it from the PC (/v1/trailers/<id>.mp4); nothing is kept
// locally. On the PC itself (loopback RAGGAE_URL) the local cache is used as before. (operator, Fri 04 Dec 2026)
//
//   node tests/test_trailers_from_pc.js

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

(async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vs-trailers-'));
    process.env.TRAILER_CACHE_DIR = tmp;
    const asked = [];
    let downloads = 0;
    const onPc = new Set(['onThePC1234']);
    const pc = http.createServer((req, res) => {
        asked.push(`${req.method} ${req.url}`);
        res.setHeader('Content-Type', 'application/json');
        const m = /^\/v1\/trailers\/([A-Za-z0-9_-]+)\/download$/.exec(req.url);
        if (req.method !== 'POST' || !m) { res.statusCode = 404; return res.end('{}'); }
        if (m[1] === 'goneFromYT1') { res.statusCode = 502; return res.end('{"detail":"Video unavailable"}'); }
        const downloaded = !onPc.has(m[1]);
        if (downloaded) { onPc.add(m[1]); downloads++; }
        setTimeout(() => res.end(JSON.stringify({ ready: true, bytes: 2097152, downloaded, seconds: 0.1, url: `/v1/trailers/${m[1]}.mp4` })), 50);
    });
    await new Promise(r => pc.listen(0, '127.0.0.1', r));
    const trailers = require('../src/trailers');

    process.env.RAGGAE_URL = 'http://127.0.0.1:8750';
    assert.strictEqual(trailers._pcTrailers(), null, 'on the PC: its own cache');

    // another device: RAGGAE_URL is the PC (here the fake one; "localhost" would count as this machine)
    process.env.RAGGAE_URL = `http://127.0.0.2:${pc.address().port}`;
    await new Promise((resolve, reject) => {         // listen on 127.0.0.2 too (Windows routes all of 127/8 to loopback)
        const s2 = http.createServer(pc.listeners('request')[0]).listen(pc.address().port, '127.0.0.2', resolve).on('error', reject);
        pc.s2 = s2;
    });
    const base = `${process.env.RAGGAE_URL}/v1/trailers`;
    assert.strictEqual(trailers._pcTrailers(), base);

    const [a, b] = await Promise.all([trailers.ensureFile('newTrailer1'), trailers.ensureFile('newTrailer1')]);
    assert.ok(a.success && a.from === 'pc' && a.cached === false);
    assert.strictEqual(a.fileUrl, `${base}/newTrailer1.mp4`);
    assert.strictEqual(a.httpPath, a.fileUrl, 'the web client plays it from the PC too');
    assert.deepStrictEqual(b, a, 'two callers, one request');
    assert.strictEqual(downloads, 1);
    const c = await trailers.ensureFile('onThePC1234');
    assert.ok(c.success && c.cached, 'already on the PC: no download');
    const d = await trailers.ensureFile('goneFromYT1');
    assert.ok(!d.success && /Video unavailable/.test(d.error));
    assert.deepStrictEqual(fs.readdirSync(tmp), [], 'nothing is kept on this device');
    assert.deepStrictEqual(asked.filter(x => !x.startsWith('POST ')), []);

    pc.s2.close();
    pc.close();
    fs.rmSync(tmp, { recursive: true, force: true });
    console.log('✓ trailers: downloaded by Clopeux-Desktop, played from its disk; one request per id; nothing kept here');
})().catch(e => { console.error(e); process.exit(1); });
