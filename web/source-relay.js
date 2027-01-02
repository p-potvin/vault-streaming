// web/source-relay.js — what every start of ffmpeg reads again, kept in memory.
//
// A jump starts ffmpeg at another place of the film. Before it reads any of that place, it asks the provider for the
// head of the file, its very end, its index and its first frames, one after the other, each on a new connection: 5 to
// 6 s of the 10 s a viewer waited, for about 2 MB that are the same every time. ffmpeg now reads through this relay on
// 127.0.0.1: the head and the tail of a file are kept as they pass, so only the place itself is asked of the provider.
//
//   reader(src)             readRange(start, end) for web/mkv-cues.js: the index it reads is kept for ffmpeg too
//   addressOf(src, link)    the address ffmpeg reads `src` at (taken from `link`), or null before listen()
//
// Nothing is guessed: bytes the provider has not sent are asked for, its refusals are passed on with their status, and a
// connection that breaks off breaks off here too, so web/hls-route.js sees a bad source as before. A file whose size is
// another one than before is another file: what was kept of it is dropped.

const crypto = require('crypto');
const http = require('http');
const { Readable } = require('stream');

const HEAD = 4 * 1024 * 1024;        // kept of the start of a file
const TAIL = 8 * 1024 * 1024;        // and of its end (an MKV's index and tags)
const FILES_MAX = 8;

const files = new Map();             // source -> { id, src, link, size, parts: [{ at, data }] sorted }
let server = null;
let port = 0;

/** What is kept of a source (the one used longest ago goes first). */
function fileOf(src) {
    const f = files.get(src) || { id: crypto.randomBytes(16).toString('hex'), src, link: src, size: null, parts: [] };
    files.delete(src);
    files.set(src, f);
    while (files.size > FILES_MAX) files.delete(files.keys().next().value);
    return f;
}

/** Keep the bytes at `at` when they belong to the head or the tail; joined with the part they touch. */
function keep(f, at, data) {
    if (f.size === null || !data.length) return;
    const tail = Math.max(HEAD, f.size - TAIL);
    if (at < HEAD && at + data.length > HEAD) data = data.subarray(0, HEAD - at);
    else if (at >= HEAD && at < tail) { if (at + data.length <= tail) return; data = data.subarray(tail - at); at = tail; }
    const held = partAt(f, at);
    if (held) {
        const from = held.at + held.data.length;
        if (at + data.length <= from) return;                          // known already
        data = data.subarray(from - at);
        at = from;
    }
    const before = f.parts.find(p => p.at + p.length === at);
    if (before) { before.chunks.push(Buffer.from(data)); before.length += data.length; } else f.parts.push({ at, chunks: [Buffer.from(data)], length: data.length, get data() { if (this.chunks.length > 1) this.chunks = [Buffer.concat(this.chunks)]; return this.chunks[0]; } });
}

/** The kept part holding byte `at` (the one reaching furthest), or null. */
function partAt(f, at) {
    let best = null;
    for (const p of f.parts) if (p.at <= at && at < p.at + p.length && (!best || p.at + p.length > best.at + best.length)) best = p;
    return best;
}

/** Bytes [at, end] as far as they are kept from `at` on, or null. */
function kept(f, at, end) {
    const p = partAt(f, at);
    return p ? p.data.subarray(at - p.at, Math.min(p.length, end - p.at + 1)) : null;
}

/** Ask the provider from `at` on (to `end`, or to the end of the file). Another size than before: the file is another one. */
async function ask(f, at, end, signal) {
    const res = await fetch(f.link, { headers: { Range: `bytes=${at}-${end === null ? '' : end}` }, redirect: 'follow', signal });
    const size = Number((/\/(\d+)$/.exec(res.headers.get('content-range') || '') || [])[1]) || null;
    if (res.status === 206 && size) {
        const changed = f.size !== null && f.size !== size;
        if (changed) f.parts = [];
        f.size = size;
        return { res, changed };
    }
    return { res, changed: false };
}

function reader(src, { timeoutMs = 20000 } = {}) {
    const f = fileOf(src);
    return async (start, end) => {
        const have = f.size !== null && kept(f, start, Math.min(end, f.size - 1));
        if (have && have.length === Math.min(end, f.size - 1) - start + 1) return have;
        const { res } = await ask(f, start, end, AbortSignal.timeout(timeoutMs));
        if (res.status !== 206) {
            try { res.body && res.body.cancel(); } catch (_) { /* nothing to cancel */ }
            throw new Error(`range ${start}-${end}: HTTP ${res.status}`);
        }
        const data = Buffer.from(await res.arrayBuffer());
        keep(f, start, data);
        return data;
    };
}

async function serve(req, res) {
    const f = [...files.values()].find(x => `/${x.id}` === req.url);
    if (!f) return res.writeHead(404).end();
    const m = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || 'bytes=0-');
    if (!m) return res.writeHead(416).end();
    const gone = new AbortController();
    res.on('close', () => gone.abort());
    const from = Number(m[1]);
    const to = m[2] ? Number(m[2]) : null;
    const last = () => (to === null ? f.size - 1 : Math.min(to, f.size - 1));
    const head = () => res.writeHead(206, { 'Content-Type': 'application/octet-stream', 'Accept-Ranges': 'bytes',
        'Content-Length': last() - from + 1, 'Content-Range': `bytes ${from}-${last()}/${f.size}` });
    let at = from;
    try {
        if (f.size !== null) {
            if (from >= f.size) return res.writeHead(416, { 'Content-Range': `bytes */${f.size}` }).end();
            for (let data = kept(f, at, last()); data && data.length; data = at <= last() ? kept(f, at, last()) : null) {
                if (!res.headersSent) head();
                at += data.length;
                // the rest is asked for only once this was taken: ffmpeg often wants no more than what is kept
                await new Promise((done) => { res.write(data, done); res.once('close', done); });
                if (gone.signal.aborted) return;
            }
            if (at > last()) return res.end();
        }
        const { res: got, changed } = await ask(f, at, to, gone.signal);
        if (res.headersSent && (got.status !== 206 || changed)) { gone.abort(); return res.destroy(); }
        if (got.status !== 206) {
            // refused, or a provider that does not do ranges: passed on as it is
            const pass = { 'Content-Type': got.headers.get('content-type') || 'application/octet-stream' };
            if (got.headers.get('content-length')) pass['Content-Length'] = got.headers.get('content-length');
            res.writeHead(got.status === 200 && from > 0 ? 416 : got.status, pass);
            if (!got.body || (got.status === 200 && from > 0)) { gone.abort(); return res.end(); }
        } else if (!res.headersSent) head();
        const body = Readable.fromWeb(got.body);
        body.on('data', (d) => {
            if (got.status === 206) keep(f, at, d);
            at += d.length;
            if (!res.write(d)) { body.pause(); res.once('drain', () => body.resume()); }
        });
        body.on('end', () => res.end());
        body.on('error', () => res.destroy());          // it broke off: here too
    } catch (_) {
        if (gone.signal.aborted) return;
        if (res.headersSent) res.destroy(); else res.writeHead(502).end();
    }
}

/** Started once; until it listens, and if it cannot, addressOf answers null and ffmpeg reads the source itself. */
function listen() {
    if (server) return;
    server = http.createServer((req, res) => { serve(req, res).catch(() => res.destroy()); });
    server.on('error', (e) => { console.warn(`[web:relay] not started: ${e.message}`); port = 0; });
    server.listen(0, '127.0.0.1', () => { port = server.address().port; });
    server.unref();
}

function addressOf(src, link = src) {
    if (!port || !/^https?:\/\//i.test(src)) return null;
    const f = fileOf(src);
    f.link = link;
    return `http://127.0.0.1:${port}/${f.id}`;
}

module.exports = { reader, addressOf, listen, _files: files, _keep: keep, _kept: kept };
