// tests/test_trailers_from_pc.js — another tailnet device copies a trailer from Clopeux-Desktop's vault-raggae
// (/v1/trailers/<id>.mp4) once, then serves it from its own cache; on the PC itself (loopback RAGGAE_URL) nothing is
// fetched. (operator, Fri 04 Dec 2026)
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
    const BODY = Buffer.alloc(4096, 7);
    const asked = [];
    const pc = http.createServer((req, res) => {
        asked.push(req.url);
        if (req.url === '/v1/trailers/abcDEF12345.mp4') { res.setHeader('Content-Type', 'video/mp4'); return res.end(BODY); }
        res.statusCode = 404;
        res.end('{"detail":"trailer not cached"}');
    });
    await new Promise(r => pc.listen(0, '127.0.0.1', r));
    const trailers = require('../src/trailers');

    process.env.RAGGAE_URL = 'http://127.0.0.1:8750';
    assert.strictEqual(trailers._pcTrailers(), null, 'on the PC: no copy from itself');
    process.env.RAGGAE_URL = 'http://100.71.101.21:8750/';
    assert.strictEqual(trailers._pcTrailers(), 'http://100.71.101.21:8750/v1/trailers');

    // the fake PC is on 127.0.0.1, so point fetchFromPc at it through a fetch that rewrites the host
    const port = pc.address().port;
    const viaFake = (url, opts) => fetch(url.replace('http://100.71.101.21:8750', `http://127.0.0.1:${port}`), opts);
    assert.strictEqual(await trailers._fetchFromPc('abcDEF12345', { fetchImpl: viaFake }), true);
    assert.ok(fs.readFileSync(path.join(tmp, 'abcDEF12345.mp4')).equals(BODY), 'copied into the local cache');
    assert.strictEqual(await trailers._fetchFromPc('notOnThePC1', { fetchImpl: viaFake }), false, 'PC 404: download here');
    assert.ok(!fs.existsSync(path.join(tmp, 'notOnThePC1.mp4')));
    assert.strictEqual(await trailers._fetchFromPc('abcDEF12345', { fetchImpl: async () => { throw new Error('ECONNREFUSED'); } }), false);
    assert.deepStrictEqual(asked, ['/v1/trailers/abcDEF12345.mp4', '/v1/trailers/notOnThePC1.mp4']);

    // once copied, ensureFile serves the local file without asking anyone
    const r = await trailers.ensureFile('abcDEF12345');
    assert.ok(r.success && r.cached && r.httpPath === '/trailers/abcDEF12345.mp4');
    assert.strictEqual(asked.length, 2);

    pc.close();
    fs.rmSync(tmp, { recursive: true, force: true });
    console.log('✓ trailers: copied once from Clopeux-Desktop, local after; nothing fetched on the PC itself');
})().catch(e => { console.error(e); process.exit(1); });
