// web/cast-tickets.js — playback from a Google Cast device (Sun, 20 Dec 2026).
//
// The iOS app casts to a Google TV / Chromecast: the TV's media receiver fetches the HLS playlist and its segments
// itself, and it cannot send the app's x-vw-token header. So the app asks for a ticket (invoke `cast:ticket`, which
// needs the token like every invoke) and gives the TV
//     /cast/<ticket>/api/hls/index.m3u8?src=...
// The playlist's segment addresses are relative, so they carry the ticket too. A ticket opens /api/hls/* only, for
// TICKET_TTL_MS; it never sets the token cookie and never reaches /api/invoke. The receiver is a web page on another
// origin: these answers carry CORS headers.
//
// Subtitles (Tue, 22 Dec 2026): the TV does not see the captions the app draws over its own player. The app sends the
// ones it shows (invoke `cast:subtitles` with the ticket and the WebVTT text, its delay already applied) and gives the
// TV the address it gets back, /cast/<ticket>/subs/<id>.vtt. They live in memory, with the ticket.

const crypto = require('crypto');

const TICKET_TTL_MS = 12 * 60 * 60 * 1000;
const MAX_TICKETS = 200;
const MAX_VTT_BYTES = 4 * 1024 * 1024;
const MAX_SUBS_PER_TICKET = 4;   // each change of track or delay sends a new file; the TV reads the last one
const tickets = new Map();   // ticket -> expiry (ms)
const subtitles = new Map(); // ticket -> Map(id -> WebVTT text)

function drop(ticket) {
    tickets.delete(ticket);
    subtitles.delete(ticket);
}

function prune(now = Date.now()) {
    for (const [t, exp] of tickets) if (exp <= now) drop(t);
    while (tickets.size > MAX_TICKETS) drop(tickets.keys().next().value);
}

/** A new ticket: { ticket, expiresAt } (ms). */
function issue(now = Date.now()) {
    prune(now);
    const ticket = crypto.randomBytes(16).toString('hex');
    const expiresAt = now + TICKET_TTL_MS;
    tickets.set(ticket, expiresAt);
    return { ticket, expiresAt };
}

function valid(ticket, now = Date.now()) {
    const exp = tickets.get(ticket);
    return exp !== undefined && exp > now;
}

/** Keeps WebVTT text for a ticket's TV: { path } to give it. Throws on a dead ticket or text that is not WebVTT. */
function addSubtitles(ticket, vtt, now = Date.now()) {
    if (!valid(ticket, now)) throw new Error('Cast ticket missing or expired');
    if (typeof vtt !== 'string' || !/^\uFEFF?WEBVTT(?:[ \t\r\n]|$)/.test(vtt)) throw new Error('Not a WebVTT file');
    if (Buffer.byteLength(vtt, 'utf8') > MAX_VTT_BYTES) throw new Error('Subtitle file too large');
    if (!subtitles.has(ticket)) subtitles.set(ticket, new Map());
    const subs = subtitles.get(ticket);
    const id = crypto.randomBytes(8).toString('hex');
    subs.set(id, vtt);
    while (subs.size > MAX_SUBS_PER_TICKET) subs.delete(subs.keys().next().value);
    return { path: `/cast/${ticket}/subs/${id}.vtt` };
}

/** Express middleware, before the token gate: a /cast/<ticket>/api/hls/... request is let through as /api/hls/...
 *  (req.vwCast = true), with CORS; /cast/<ticket>/subs/<id>.vtt is answered here; a /cast/ address without a valid
 *  ticket is refused. */
const { viaProxy } = require('./devices');

function middleware(req, res, next) {
    if (!req.url.startsWith('/cast/')) return next();
    const m = /^\/cast\/([0-9a-f]{32})(\/api\/hls\/.*|\/subs\/[0-9a-f]{16}\.vtt(?:\?.*)?)$/.exec(req.url);
    if (!m || !valid(m[1])) return res.status(403).type('text/plain').send('Cast ticket missing or expired');
    // through greencloud's nginx (streaming.vaultwares.ca) the header is added there already: sent twice ("*, *"),
    // the TV's receiver refused every playlist and never asked for a segment (Sun, 20 Dec 2026)
    if (!viaProxy(req)) res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'Range, Content-Type');
    res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Range');
    if (req.method === 'OPTIONS') return res.status(204).end();
    if (req.method !== 'GET' && req.method !== 'HEAD') return res.status(405).end();
    const sub = /^\/subs\/([0-9a-f]{16})\.vtt/.exec(m[2]);
    if (sub) {
        const vtt = subtitles.get(m[1])?.get(sub[1]);
        if (vtt === undefined) return res.status(404).type('text/plain').send('Subtitles not found');
        res.setHeader('Cache-Control', 'no-store');
        return res.type('text/vtt').send(vtt);
    }
    req.url = m[2];
    req.vwCast = true;
    next();
}

module.exports = { issue, valid, addSubtitles, middleware, TICKET_TTL_MS, _tickets: tickets };
