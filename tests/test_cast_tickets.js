// tests/test_cast_tickets.js — playback from a Google Cast device (Sun, 20 Dec 2026).
//
//   node tests/test_cast_tickets.js
//
// A TV's media receiver cannot send the app's token header: the app gets a ticket and the TV reads
// /cast/<ticket>/api/hls/... A ticket opens the HLS routes only, with CORS; anything else still needs the token.

const assert = require('assert');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const express = require(path.join(ROOT, 'node_modules', 'express'));
const cast = require(path.join(ROOT, 'web', 'cast-tickets.js'));

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

function makeApp() {
    const app = express();
    app.use(cast.middleware);
    app.use((req, res, next) => (req.vwCast || req.get('x-vw-token') === 'secret' ? next() : res.status(401).end()));
    app.get('/api/hls/index.m3u8', (req, res) => res.type('text/plain').send(`playlist ${req.query.src}`));
    app.get('/api/hls/seg/:key/:n.ts', (req, res) => res.send(`seg ${req.params.n}`));
    app.post('/api/invoke', (req, res) => res.json({ ok: true }));
    app.get('/api/other', (req, res) => res.send('other'));
    return app;
}

async function withServer(fn) {
    const server = await new Promise(r => { const s = makeApp().listen(0, '127.0.0.1', () => r(s)); });
    try { await fn(`http://127.0.0.1:${server.address().port}`); } finally { server.close(); }
}

test('a ticket opens the playlist and its relative segments, with CORS', () => withServer(async (base) => {
    const { ticket } = cast.issue();
    const pl = await fetch(`${base}/cast/${ticket}/api/hls/index.m3u8?src=${encodeURIComponent('http://x/a.mkv?b=1')}`);
    assert.strictEqual(pl.status, 200);
    assert.strictEqual(await pl.text(), 'playlist http://x/a.mkv?b=1', 'the query reaches the route');
    assert.strictEqual(pl.headers.get('access-control-allow-origin'), '*');
    const seg = await fetch(new URL('seg/k/3.ts', `${base}/cast/${ticket}/api/hls/index.m3u8`));
    assert.strictEqual(seg.status, 200, 'a relative segment address keeps the ticket');
    const pre = await fetch(`${base}/cast/${ticket}/api/hls/index.m3u8`, { method: 'OPTIONS' });
    assert.strictEqual(pre.status, 204);
}));

test('no ticket, a wrong one, an expired one, or another route: refused', () => withServer(async (base) => {
    const { ticket } = cast.issue();
    assert.strictEqual((await fetch(`${base}/cast/${'0'.repeat(32)}/api/hls/index.m3u8`)).status, 403);
    assert.strictEqual((await fetch(`${base}/cast/${ticket}/api/other`)).status, 403, 'HLS routes only');
    assert.strictEqual((await fetch(`${base}/cast/${ticket}/api/invoke`, { method: 'POST' })).status, 403);
    assert.strictEqual((await fetch(`${base}/cast/${ticket}/api/hls/../other`)).status !== 200, true);
    assert.strictEqual((await fetch(`${base}/api/hls/index.m3u8`)).status, 401, 'the plain route still needs the token');
    cast._tickets.set(ticket, Date.now() - 1);
    assert.strictEqual((await fetch(`${base}/cast/${ticket}/api/hls/index.m3u8`)).status, 403, 'expired');
}));

test('through greencloud\'s nginx (it adds CORS itself) the origin header is not sent a second time', () => withServer(async (base) => {
    const { ticket } = cast.issue();
    const pl = await fetch(`${base}/cast/${ticket}/api/hls/index.m3u8?src=x`, { headers: { 'x-real-ip': '100.93.218.48' } });
    assert.strictEqual(pl.status, 200);
    assert.strictEqual(pl.headers.get('access-control-allow-origin'), null, 'nginx adds it; twice is refused by browsers');
}));

const VTT = 'WEBVTT\n\n00:00:01.000 --> 00:00:02.500\nDéjà vu\n';

test('subtitles sent for a ticket: WebVTT with CORS, no token, only on that ticket', () => withServer(async (base) => {
    const { ticket } = cast.issue();
    const { path: p } = cast.addSubtitles(ticket, VTT);
    const r = await fetch(base + p);
    assert.strictEqual(r.status, 200);
    assert.match(r.headers.get('content-type'), /^text\/vtt; charset=utf-8$/i);
    assert.strictEqual(r.headers.get('access-control-allow-origin'), '*');
    assert.strictEqual(await r.text(), VTT);
    assert.strictEqual((await fetch(base + p, { method: 'OPTIONS' })).status, 204);
    const proxied = await fetch(base + p, { headers: { 'x-real-ip': '100.93.218.48' } });
    assert.strictEqual(proxied.headers.get('access-control-allow-origin'), null, 'nginx adds it');
    const other = cast.issue().ticket;
    assert.strictEqual((await fetch(base + p.replace(ticket, other))).status, 404);
    cast._tickets.set(ticket, Date.now() - 1);
    assert.strictEqual((await fetch(base + p)).status, 403, 'expired with the ticket');
}));

test('subtitles: a dead ticket or something else than WebVTT is refused; only the last few are kept', () => withServer(async (base) => {
    const { ticket } = cast.issue();
    assert.throws(() => cast.addSubtitles('0'.repeat(32), VTT), /ticket/);
    assert.throws(() => cast.addSubtitles(ticket, '1\n00:00:01,000 --> 00:00:02,000\nsrt'), /WebVTT/);
    assert.throws(() => cast.addSubtitles(ticket, undefined), /WebVTT/);
    assert.throws(() => cast.addSubtitles(ticket, 'WEBVTT\n' + 'x'.repeat(4 * 1024 * 1024)), /large/);
    const paths = Array.from({ length: 5 }, () => cast.addSubtitles(ticket, VTT).path);
    assert.strictEqual((await fetch(base + paths[0])).status, 404);
    assert.strictEqual((await fetch(base + paths[4])).status, 200);
}));

(async () => {
    let failed = 0;
    for (const [name, fn] of tests) {
        try { await fn(); console.log(`ok   ${name}`); }
        catch (e) { failed++; console.log(`FAIL ${name}\n     ${e.stack.split('\n').slice(0, 3).join('\n     ')}`); }
    }
    console.log(`${tests.length - failed}/${tests.length} passed`);
    process.exit(failed ? 1 : 0);
})();
