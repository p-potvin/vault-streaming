// tests/test_source_relay.js — what ffmpeg reads through web/source-relay.js is what the provider has, asked for once.
//
//   node tests/test_source_relay.js

const assert = require('assert');
const crypto = require('crypto');
const http = require('http');
const path = require('path');
const relay = require(path.join(__dirname, '..', 'web', 'source-relay.js'));

const MB = 1024 * 1024;
let film = crypto.randomBytes(20 * MB);
let asked = [];
let mode = 'good';                   // good | refuse | cut (breaks off after 1 MB)

const provider = http.createServer((q, r) => {
    if (q.url.startsWith('/watch')) return r.writeHead(302, { Location: '/film' }).end();
    asked.push(q.headers.range);
    if (mode === 'refuse') return r.writeHead(410).end('gone');
    const [, a, b] = /bytes=(\d+)-(\d*)/.exec(q.headers.range);
    const end = Math.min(b ? Number(b) : Infinity, film.length - 1);
    r.writeHead(206, { 'Content-Range': `bytes ${a}-${end}/${film.length}`, 'Content-Length': end - a + 1 });
    if (mode !== 'cut') return r.end(film.subarray(Number(a), end + 1));
    r.write(film.subarray(Number(a), Number(a) + MB), () => setTimeout(() => r.destroy(), 50));
});

(async () => {
    await new Promise(ok => provider.listen(0, '127.0.0.1', ok));
    const base = `http://127.0.0.1:${provider.address().port}`;
    relay.listen();
    while (!relay.addressOf(`${base}/watch/a`)) await new Promise(ok => setTimeout(ok, 10));
    const get = async (src, range) => {
        const res = await fetch(relay.addressOf(src), { headers: { Range: range } });
        return { res, data: Buffer.from(await res.arrayBuffer()) };
    };
    let failed = 0;
    const test = async (name, fn) => {
        asked = []; mode = 'good';
        try { await fn(); console.log(`ok   ${name}`); } catch (e) { failed++; console.log(`FAIL ${name}\n     ${e.message}`); }
    };

    await test('every range gives the bytes of the file, whatever is kept by then', async () => {
        const src = `${base}/watch/bytes`;
        const edges = [0, 1, 4 * MB - 1, 4 * MB, 4 * MB + 1, 12 * MB - 1, 12 * MB, 12 * MB + 1, 20 * MB - 1];
        for (let i = 0; i < 120; i++) {
            const from = i < edges.length * 2 ? edges[i % edges.length] : crypto.randomInt(film.length);
            const to = i % 3 === 0 ? film.length - 1 : Math.min(film.length - 1, from + crypto.randomInt(3 * MB));
            const { res, data } = await get(src, i % 3 === 0 ? `bytes=${from}-` : `bytes=${from}-${to}`);
            assert.strictEqual(res.status, 206);
            assert.strictEqual(res.headers.get('content-range'), `bytes ${from}-${to}/${film.length}`);
            assert.ok(data.equals(film.subarray(from, to + 1)), `bytes ${from}-${to}`);
        }
    });
    await test('head and tail are asked for once; the middle each time', async () => {
        const src = `${base}/watch/once`;
        const index = await relay.reader(src)(19 * MB, 20 * MB - 1);       // as web/mkv-cues.js reads the index
        assert.ok(index.equals(film.subarray(19 * MB)));
        await get(src, `bytes=0-${2 * MB}`);
        asked = [];
        await get(src, `bytes=0-${MB}`);
        await get(src, `bytes=${19 * MB + 5}-`);
        assert.deepStrictEqual(asked, []);
        await get(src, `bytes=${8 * MB}-${9 * MB}`);
        await get(src, `bytes=${8 * MB}-${9 * MB}`);
        assert.strictEqual(asked.length, 2);
    });
    await test('a refusal is passed on with its status', async () => {
        mode = 'refuse';
        assert.strictEqual((await get(`${base}/watch/refused`, 'bytes=0-')).res.status, 410);
    });
    await test('a connection that breaks off breaks off here too', async () => {
        mode = 'cut';
        await assert.rejects(get(`${base}/watch/cut`, 'bytes=0-'));
        mode = 'good';
        const { data } = await get(`${base}/watch/cut`, 'bytes=0-');
        assert.ok(data.equals(film), 'whole the next time');
    });
    await test('another file behind the same address: nothing of the first is mixed in', async () => {
        const src = `${base}/watch/other`;
        await get(src, `bytes=0-${MB}`);
        film = crypto.randomBytes(21 * MB);
        await assert.rejects(get(src, `bytes=0-${2 * MB}`));               // half kept, half new: broken off
        const { data } = await get(src, `bytes=0-${2 * MB}`);
        assert.ok(data.equals(film.subarray(0, 2 * MB + 1)));
    });
    await test('only known addresses are answered', async () => {
        const at = new URL(relay.addressOf(`${base}/watch/a`));
        assert.strictEqual((await fetch(`${at.origin}/nothing`)).status, 404);
        assert.strictEqual(relay.addressOf('C:\\film.mkv'), null);
    });
    process.exit(failed ? 1 : 0);
})().catch((e) => { console.log(e.stack); process.exit(1); });
