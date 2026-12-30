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
    app.use(direct.redirect);
    app.get('/api/hls/index.m3u8', (req, res) => res.type('text/plain').send(`playlist ${req.query.src}`));
    app.get('/api/hls/cseg/:key/:n.m4s', (req, res) => res.send(`seg ${req.params.n}`));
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

test('a film asked for through the front door comes from this PC, its segments too', () => withServer(async ({ get, follow }) => {
    const sent = await get(FILM);
    assert.strictEqual(sent.status, 307);
    const to = sent.headers.get('location');
    assert.match(to, /^http:\/\/100\.64\.0\.10:8722\/direct\/[0-9a-f]{32}\/api\/hls\/index\.m3u8\?src=/);
    const asked = await get(FILM, { ...APP, 'user-agent': 'x', 'x-real-ip': '100.64.0.20' });
    const playlist = await follow(to);
    assert.strictEqual(playlist.status, 200, 'no token needed with the ticket');
    assert.strictEqual(await playlist.text(), await asked.text(), 'the same source address arrives');
    const seg = await follow(new URL('cseg/k/3.m4s', to).href);
    assert.strictEqual(await seg.text(), 'seg 3', 'a relative segment address keeps the ticket');
}));

test('trailers too; the token never appears in the address', () => withServer(async ({ get, follow }) => {
    const sent = await get('/trailers/NyPx64LjdJM.h264.mp4?token=secret');
    assert.strictEqual(sent.status, 307);
    assert.ok(!/token|secret/.test(sent.headers.get('location')));
    assert.strictEqual(await (await follow(sent.headers.get('location'))).text(), 'trailer NyPx64LjdJM.h264.mp4');
}));

test('browsers, direct requests, other routes and requests without the token are left as they were', () => withServer(async ({ get }) => {
    assert.strictEqual((await get(FILM, { ...IPAD, 'user-agent': 'Mozilla/5.0 (iPad)' })).status, 200);
    assert.strictEqual((await get(FILM, APP)).status, 200, 'not through the front door');
    assert.strictEqual((await get('/api/other')).status, 200);
    assert.strictEqual((await get('/api/invoke', IPAD, { method: 'POST' })).status, 200);
    assert.strictEqual((await get(FILM, { ...IPAD, 'x-vw-token': '' })).status, 401);
}));

test('a ticket opens video only, for its own device, for a while', () => withServer(async ({ get, follow, clock }) => {
    const to = (await get(FILM)).headers.get('location');
    const root = to.slice(0, to.indexOf('/api/hls'));
    assert.strictEqual((await follow(`${root}/api/other`)).status, 403);
    assert.strictEqual((await follow(`${root}/api/hls/../other`)).status, 403);
    assert.strictEqual((await get(`${root.replace(PC, '')}/api/invoke`, { 'x-real-ip': '100.64.0.20' }, { method: 'POST' })).status, 403);
    assert.strictEqual((await follow(to, { 'x-real-ip': '100.64.0.99' })).status, 403, 'another device');
    assert.strictEqual((await follow(to.replace(/[0-9a-f]{32}/, '0'.repeat(32)))).status, 403);
    clock.t += TICKET_TTL_MS;
    assert.strictEqual((await follow(to)).status, 403, 'expired');
}));

test('one ticket serves a device until half its time is gone', () => withServer(async ({ get, follow, clock }) => {
    const first = (await get(FILM)).headers.get('location');
    await follow(first);
    assert.strictEqual((await get(FILM)).headers.get('location'), first);
    await follow(first);
    clock.t += TICKET_TTL_MS / 2;
    const later = (await get(FILM)).headers.get('location');
    assert.notStrictEqual(later, first);
    assert.strictEqual((await follow(first)).status, 200, 'the film that is playing goes on');
}));

test('a device that never arrives gets its video through the front door, and is tried again later', () => withServer(async ({ get, clock }) => {
    assert.strictEqual((await get(FILM)).status, 307);
    clock.t += ANSWER_MS / 2;
    assert.strictEqual((await get(FILM)).status, 307, 'it may still be on its way');
    clock.t += ANSWER_MS;
    assert.strictEqual((await get(FILM)).status, 200);
    clock.t += RELAY_MS / 2;
    assert.strictEqual((await get(FILM)).status, 200);
    assert.strictEqual((await get(FILM, { ...IPAD, 'x-real-ip': '100.64.0.21' })).status, 307, 'other devices are not concerned');
    clock.t += RELAY_MS;
    assert.strictEqual((await get(FILM)).status, 307);
}));

test('switched off, or not reachable from the tailnet: nothing is sent away', async () => {
    await withServer(async ({ get }) => assert.strictEqual((await get(FILM)).status, 200), '');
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
