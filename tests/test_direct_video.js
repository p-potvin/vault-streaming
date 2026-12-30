// tests/test_direct_video.js — the iOS app's video straight from this PC (Wed, 30 Dec 2026).
//
//   node tests/test_direct_video.js
//
// The front door is stood in for by requests from loopback with X-Real-IP, as greencloud's nginx sends them.

const assert = require('assert');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const express = require(path.join(ROOT, 'node_modules', 'express'));
const { createDirectVideo, ownBaseUrl, ANSWER_MS, RELAY_MS, TICKET_TTL_MS } = require(path.join(ROOT, 'web', 'direct-video.js'));

const PC = 'http://100.64.0.10:8722';
const APP = { 'user-agent': 'VaultStreaming-iOS/2.13.0 (VaultWares; Tailnet-First)', 'x-vw-token': 'secret' };
const IPAD = { ...APP, 'x-real-ip': '100.64.0.20' };
const FILM = `/api/hls/index.m3u8?src=${encodeURIComponent('http://x/a%2Fb.mkv?b=1&c=+')}&copy=1`;

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

async function withServer(fn, baseUrl = PC) {
    const clock = { t: 1_000_000 };
    const direct = createDirectVideo({ baseUrl, now: () => clock.t, log: () => {} });
    const app = express();
    app.use(direct.open);
    app.use((req, res, next) => (req.vwCast || req.get('x-vw-token') === 'secret' ? next() : res.status(401).end()));
    app.use(direct.playlist);
    app.get('/api/hls/index.m3u8', (req, res) => {
        if (req.query.src === 'broken') return res.status(502).type('text/plain').send('Could not read the source');
        res.type('application/vnd.apple.mpegurl').send(req.query.copy
            ? '#EXTM3U\n#EXT-X-MAP:URI="init/k1.mp4"\n#EXTINF:6.000,\ncseg/k1/0.m4s\n#EXTINF:6.000,\ncseg/k1/1.m4s\n#EXT-X-ENDLIST\n'
            : '#EXTM3U\n#EXTINF:6.000,\nseg/k1/0.ts\n#EXT-X-ENDLIST\n');
    });
    app.get(['/api/hls/cseg/:key/:n.m4s', '/api/hls/init/:key.mp4', '/api/hls/seg/:key/:n.ts'], (req, res) => res.send(`segment ${req.path}`));
    app.get('/trailers/:name', (req, res) => res.send(`trailer ${req.params.name}`));
    app.get('/api/other', (_req, res) => res.send('other'));
    app.post('/api/invoke', (_req, res) => res.json({ ok: true }));
    const server = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
    const base = `http://127.0.0.1:${server.address().port}`;
    const get = (url, headers = IPAD, opts = {}) => fetch(base + url, { headers, redirect: 'manual', ...opts });
    // the device follows to this PC: the same server here, the address its own
    const follow = (location, headers = { 'x-real-ip': '100.64.0.20' }) => get(location.replace(PC, ''), headers);
    try { await fn({ get, follow, clock, direct }); } finally { server.close(); }
}

const addresses = (text) => text.split('\n').map((l) => /URI="([^"]+)"/.exec(l)?.[1] || (l && !l.startsWith('#') ? l : '')).filter(Boolean);
const film = async (get, headers = IPAD, url = FILM) => { const r = await get(url, headers); assert.strictEqual(r.status, 200); return addresses(await r.text()); };
const ON_PC = /^http:\/\/100\.64\.0\.10:8722\/direct\/[0-9a-f]{32}\/api\/hls\//;

test('the playlist from the front door names every segment on this PC, and they answer without a token', () => withServer(async ({ get, follow }) => {
    const list = await film(get);
    assert.strictEqual(list.length, 3, 'the init segment and two others');
    for (const a of list) {
        assert.match(a, ON_PC);
        assert.ok(!/token|secret/.test(a));
        const seg = await follow(a);
        assert.strictEqual(await seg.text(), `segment ${a.replace(/^.*(?=\/api\/hls)/, '')}`);
    }
    const encoded = await film(get, IPAD, FILM.replace('&copy=1', ''));
    assert.match(encoded[0], ON_PC, 'an encoded film too');
}));

test('browsers, direct requests, trailers, errors and requests without the token are left as they were', () => withServer(async ({ get }) => {
    const plain = ['init/k1.mp4', 'cseg/k1/0.m4s', 'cseg/k1/1.m4s'];
    assert.deepStrictEqual(await film(get, { ...IPAD, 'user-agent': 'Mozilla/5.0 (iPad)' }), plain);
    assert.deepStrictEqual(await film(get, APP), plain, 'not through the front door');
    assert.strictEqual(await (await get('/trailers/NyPx64LjdJM.mp4')).text(), 'trailer NyPx64LjdJM.mp4');
    assert.strictEqual((await get('/api/other')).status, 200);
    assert.strictEqual((await get('/api/hls/index.m3u8?src=broken')).status, 502);
    assert.strictEqual((await get(FILM, { ...IPAD, 'x-vw-token': '' })).status, 401);
}));

test('a ticket opens video only, for its own device, for a while', () => withServer(async ({ get, follow, clock }) => {
    const seg = (await film(get))[1];
    const root = seg.slice(0, seg.indexOf('/api/hls'));
    assert.strictEqual((await follow(`${root}/api/other`)).status, 403);
    assert.strictEqual((await follow(`${root}/api/hls/../other`)).status, 403);
    assert.strictEqual((await get(`${root.replace(PC, '')}/api/invoke`, { 'x-real-ip': '100.64.0.20' }, { method: 'POST' })).status, 403);
    assert.strictEqual((await follow(seg, { 'x-real-ip': '100.64.0.99' })).status, 403, 'another device');
    assert.strictEqual((await follow(seg.replace(/[0-9a-f]{32}/, '0'.repeat(32)))).status, 403);
    clock.t += TICKET_TTL_MS;
    assert.strictEqual((await follow(seg)).status, 403, 'expired');
}));

test('one ticket serves a device until half its time is gone', () => withServer(async ({ get, follow, clock }) => {
    const first = (await film(get))[1];
    await follow(first);
    assert.strictEqual((await film(get))[1], first);
    clock.t += TICKET_TTL_MS / 2;
    assert.notStrictEqual((await film(get))[1], first);
    assert.strictEqual((await follow(first)).status, 200, 'the film that is playing goes on');
}));

test('a device that cannot reach this PC gets its video through the front door, and is tried again later', () => withServer(async ({ get, clock }) => {
    const again = `${FILM}&reload=1`;   // what the app asks for after a film that did not start
    assert.match((await film(get))[1], ON_PC);
    clock.t += ANSWER_MS / 2;
    assert.match((await film(get, IPAD, again))[1], ON_PC, 'it may still be on its way');
    clock.t += ANSWER_MS;
    assert.match((await film(get))[1], ON_PC, 'a playlist fetched ahead and never played says nothing');
    assert.strictEqual((await film(get, IPAD, again))[1], 'cseg/k1/0.m4s');
    clock.t += RELAY_MS / 2;
    assert.strictEqual((await film(get))[1], 'cseg/k1/0.m4s');
    assert.match((await film(get, { ...IPAD, 'x-real-ip': '100.64.0.21' }))[1], ON_PC, 'other devices are not concerned');
    clock.t += RELAY_MS;
    assert.match((await film(get))[1], ON_PC);
}));

test('switched off, or not reachable from the tailnet: every address stays as it was', async () => {
    await withServer(async ({ get }) => assert.strictEqual((await film(get))[1], 'cseg/k1/0.m4s'), '');
    assert.strictEqual(ownBaseUrl('0.0.0.0', 8722, { VW_WEB_DIRECT: 'off' }), '');
    assert.strictEqual(ownBaseUrl('127.0.0.1', 8722, {}), '');
});

(async () => {
    let failed = 0;
    for (const [name, fn] of tests) {
        try { await fn(); console.log(`ok   ${name}`); } catch (e) { failed++; console.log(`FAIL ${name}\n     ${e.stack.split('\n').slice(0, 4).join('\n     ')}`); }
    }
    console.log(failed ? `${failed} failed` : `${tests.length} passed`);
    process.exit(failed ? 1 : 0);
})();
