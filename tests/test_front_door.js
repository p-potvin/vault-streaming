// tests/test_front_door.js — this PC's own https front door (web/service/front-door.js).
//
//   node tests/test_front_door.js      (needs openssl for a throwaway certificate; skipped without it)

const assert = require('assert');
const { execFileSync } = require('child_process');
const fs = require('fs');
const http = require('http');
const http2 = require('http2');
const https = require('https');
const os = require('os');
const path = require('path');
const { createFrontDoor, createPlainDoor, readPem, readSites, allowed } = require('../web/service/front-door');

const NAME = 'app.example.test';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vw-front-door-'));
const openssl = ['openssl', 'C:\\Program Files\\Git\\usr\\bin\\openssl.exe'].find((x) => { try { execFileSync(x, ['version'], { stdio: 'ignore' }); return true; } catch (_) { return false; } });
if (!openssl) { console.log('skipped: no openssl here'); process.exit(0); }
const make = (cn) => {
    const [k, c] = [path.join(dir, `${cn}.key`), path.join(dir, `${cn}.crt`)];
    execFileSync(openssl, ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', k, '-out', c, '-days', '2', '-subj', `/CN=${cn}`, '-addext', `subjectAltName=DNS:${cn}`],
        { stdio: 'ignore', env: { ...process.env, MSYS_NO_PATHCONV: '1' } });
    return fs.readFileSync(c, 'utf8') + fs.readFileSync(k, 'utf8');
};
const pem = make(NAME);

const tests = [];
const test = (name, fn) => tests.push([name, fn]);
const listen = (s) => new Promise((r) => s.listen(0, '127.0.0.1', () => r(s.address().port)));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

let seen, gone, port, appPort;
const app = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
        seen = { method: req.method, url: req.url, headers: req.headers, body, at: req.socket.localAddress };
        if (req.url === '/events') { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write('data: one\n\n'); res.on('close', () => { gone = true; }); return; }
        if (req.url === '/play') { res.writeHead(302, { location: 'https://files.example.test/a%20b?c=1' }); return res.end(); }
        if (req.url === '/film') { res.writeHead(206, { 'content-range': 'bytes 0-3/4', 'content-length': '4' }); return res.end('film'); }
        if (req.url === '/big') { res.writeHead(200); const chunk = Buffer.alloc(1 << 20); let n = 0; app.sent = 0; res.on('close', () => { gone = true; });
            const go = () => { while (n < 400 && !res.destroyed) { n++; app.sent = n; if (!res.write(chunk)) return res.once('drain', go); } res.end(); }; return go(); }
        res.setHeader('set-cookie', ['a=1', 'b=2']);
        res.end('hello');
    });
});
const h1 = (url, opts = {}) => new Promise((resolve, reject) => {
    const r = https.request({ host: '127.0.0.1', port, path: url, servername: NAME, rejectUnauthorized: false, agent: false, ...opts, headers: { host: NAME, ...opts.headers } }, (res) => {
        let b = ''; res.on('data', (d) => { b += d; }); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: b }));
    });
    r.on('error', reject); r.end(opts.body);
});

test('a request reaches the app with its token and the viewer\'s address; what the viewer claims is dropped', async () => {
    const r = await h1('/x?y=1', { method: 'POST', body: '{"a":1}', headers: { 'x-vw-token': 'mine', 'x-real-ip': '100.64.0.1', 'x-forwarded-for': '1.2.3.4', 'x-vw-device': 'dev-123' } });
    assert.strictEqual(r.body, 'hello');
    assert.deepStrictEqual(r.headers['set-cookie'], ['a=1', 'b=2']);
    assert.strictEqual(seen.url, '/x?y=1');
    assert.strictEqual(seen.body, '{"a":1}');
    assert.strictEqual(seen.headers['x-vw-token'], 'secret');
    assert.strictEqual(seen.headers['x-real-ip'], '127.0.0.1');
    assert.strictEqual(seen.headers['x-forwarded-for'], '127.0.0.1');
    assert.strictEqual(seen.headers['x-vw-device'], 'dev-123');
    assert.strictEqual(seen.headers.host, NAME);
});

test('HTTP/2, a part of a film, and events that stay open until the viewer leaves', async () => {
    const c = http2.connect(`https://127.0.0.1:${port}`, { servername: NAME, rejectUnauthorized: false });
    const ask = (p, h = {}) => new Promise((resolve, reject) => {
        const s = c.request({ ':path': p, ':authority': NAME, ...h }); const o = { stream: s, body: '' };
        s.on('response', (x) => { o.headers = x; if (p === '/events') s.once('data', (d) => { o.body = String(d); resolve(o); }); else { s.on('data', (d) => { o.body += d; }); s.on('end', () => resolve(o)); } }); s.on('error', reject); s.end();
    });
    const film = await ask('/film', { range: 'bytes=0-3' });
    assert.strictEqual(film.headers[':status'], 206);
    assert.strictEqual(film.headers['content-range'], 'bytes 0-3/4');
    assert.strictEqual(film.body, 'film');
    assert.strictEqual(seen.headers.range, 'bytes=0-3');
    gone = false;
    const ev = await ask('/events');
    assert.strictEqual(ev.body, 'data: one\n\n');
    await wait(100);
    assert.strictEqual(gone, false);
    ev.stream.close(http2.constants.NGHTTP2_CANCEL);
    await wait(200);
    assert.strictEqual(gone, true, 'the app hears that the viewer left');
    c.close();
});

test('a viewer who does not read does not make the app send on, and leaving ends it', async () => {
    gone = false;
    const res = await new Promise((resolve) => https.get({ host: '127.0.0.1', port, path: '/big', servername: NAME, rejectUnauthorized: false, agent: false, headers: { host: NAME } }, resolve));
    res.pause();
    await wait(500);
    assert.ok(app.sent < 100, `${app.sent} MB of 400 sent to a viewer who reads nothing`);
    res.destroy();
    await wait(200);
    assert.strictEqual(gone, true);
});

test('websites may read what a Cast receiver needs, nothing else', async () => {
    assert.strictEqual((await h1('/cast/abc/api/hls/index.m3u8')).headers['access-control-allow-origin'], '*');
    assert.strictEqual((await h1('/api/invoke')).headers['access-control-allow-origin'], undefined);
});

test('another name is refused, an app that is down is said to be, only the tailnet may come', async () => {
    assert.strictEqual((await h1('/', { headers: { host: 'other.example.test' } })).status, 421);
    await assert.rejects(h1('/', { servername: 'other.example.test' }));
    assert.strictEqual((await h1('/', { headers: { host: 'down.example.test' } })).status, 502);
    for (const ip of ['100.64.0.1', '100.127.255.254', '127.0.0.1']) assert.ok(allowed(ip), ip);
    for (const ip of ['192.168.1.5', '100.63.0.1', '100.128.0.1', '8.8.8.8', '']) assert.ok(!allowed(ip), ip);
});

test('Comet over plain http: a redirect and a part of a film come through as they are, without the token', async () => {
    const plain = createPlainDoor({ port: appPort, name: 'comet', log: () => { } });
    const p = await listen(plain);
    const r = await fetch(`http://127.0.0.1:${p}/play`, { redirect: 'manual', headers: { 'x-vw-token': 'mine' } });
    assert.strictEqual(r.status, 302);
    assert.strictEqual(r.headers.get('location'), 'https://files.example.test/a%20b?c=1');
    assert.strictEqual(seen.headers['x-vw-token'], undefined);
    assert.strictEqual(seen.headers.host, `127.0.0.1:${p}`);
    const film = await fetch(`http://127.0.0.1:${p}/film`, { headers: { range: 'bytes=0-3' } });
    assert.strictEqual(film.status, 206);
    assert.strictEqual(await film.text(), 'film');
    plain.closeAllConnections(); plain.close();
});

test('a certificate for another name, without its key or with another one is not taken', () => {
    assert.ok(readPem(pem, NAME).until > new Date());
    assert.throws(() => readPem(pem, 'other.example.test'), /not for/);
    assert.throws(() => readPem(pem.replace(/-----BEGIN [A-Z ]*PRIVATE KEY[\s\S]*/, ''), NAME), /no certificate and key/);
    const other = make('two.example.test');
    assert.throws(() => readPem(pem.replace(/-----BEGIN [A-Z ]*PRIVATE KEY[\s\S]*/, '') + other.slice(other.search(/-----BEGIN [A-Z ]*PRIVATE KEY/)), NAME), /does not belong/);
});

test('another program of this PC: at its own address, without the first one\'s token; pictures and parts of a clip come through', async () => {
    const r = await h1('/film', { servername: 'two.example.test', headers: { host: 'two.example.test', range: 'bytes=0-3', 'x-vw-token': 'mine' } });
    assert.strictEqual(r.status, 206);
    assert.strictEqual(r.headers['content-range'], 'bytes 0-3/4');
    assert.strictEqual(seen.headers.host, 'two.example.test');
    assert.strictEqual(seen.headers['x-vw-token'], undefined);
    assert.strictEqual(seen.at, '127.0.0.2');
});

test('a name that has no certificate yet is refused and leaves the others alone', async () => {
    assert.strictEqual(door.hasCert('late.example.test'), false);
    await assert.rejects(h1('/', { servername: 'late.example.test', headers: { host: 'late.example.test' } }));
    assert.strictEqual((await h1('/')).status, 200);
    door.setCert('late.example.test', readPem(make('late.example.test'), 'late.example.test'));
    assert.strictEqual((await h1('/', { servername: 'late.example.test', headers: { host: 'late.example.test' } })).status, 200);
});

test('VW_FRONT_SITES: ports and tailnet addresses of this PC, nothing else', () => {
    assert.deepStrictEqual(readSites(''), {});
    assert.deepStrictEqual(readSites(' One.example.test=8001 , two.example.test=100.64.0.9:8002,'), {
        'one.example.test': { to: '127.0.0.1', port: 8001, headers: {} },
        'two.example.test': { to: '100.64.0.9', port: 8002, headers: {} },
    });
    for (const bad of ['one.example.test', 'one.example.test=0', 'one.example.test=70000', 'one=80', 'one.example.test=8.8.8.8:80', 'one.example.test=host:80']) assert.throws(() => readSites(bad), /VW_FRONT_SITES/, bad);
});

let door;
(async () => {
    appPort = await listen(app);
    const twoPort = await new Promise((r) => { const s = http.createServer((req, res) => app.emit('request', req, res)); s.listen(0, '127.0.0.2', () => r(s.address().port)); });
    door = createFrontDoor({ sites: { 'two.example.test': { to: '127.0.0.2', port: twoPort }, 'late.example.test': { port: appPort }, [NAME]: { port: appPort, headers: { 'x-vw-token': 'secret' } }, 'down.example.test': { port: 1, headers: {} } }, certs: { [NAME]: readPem(pem, NAME), 'two.example.test': readPem(make('two.example.test'), 'two.example.test') }, log: () => { } });
    port = await listen(door.server);
    let failed = 0;
    for (const [name, fn] of tests) {
        try { await fn(); console.log(`ok   ${name}`); } catch (e) { failed++; console.log(`FAIL ${name}\n     ${e.stack.split('\n').slice(0, 5).join('\n     ')}`); }
    }
    fs.rmSync(dir, { recursive: true, force: true });
    console.log(failed ? `${failed} failed` : `${tests.length} passed`);
    process.exit(failed ? 1 : 0);
})();
