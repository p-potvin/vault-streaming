// web/cast-tickets.js — playback from a Google Cast device (Sun, 20 Dec 2026).
//
// The iOS app casts to a Google TV / Chromecast: the TV's media receiver fetches the HLS playlist and its segments
// itself, and it cannot send the app's x-vw-token header. So the app asks for a ticket (invoke `cast:ticket`, which
// needs the token like every invoke) and gives the TV
//     /cast/<ticket>/api/hls/index.m3u8?src=...
// The playlist's segment addresses are relative, so they carry the ticket too. A ticket opens /api/hls/* only, for
// TICKET_TTL_MS; it never sets the token cookie and never reaches /api/invoke. The receiver is a web page on another
// origin: these answers carry CORS headers.

const crypto = require('crypto');

const TICKET_TTL_MS = 12 * 60 * 60 * 1000;
const MAX_TICKETS = 200;
const tickets = new Map();   // ticket -> expiry (ms)

function prune(now = Date.now()) {
    for (const [t, exp] of tickets) if (exp <= now) tickets.delete(t);
    while (tickets.size > MAX_TICKETS) tickets.delete(tickets.keys().next().value);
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

/** Express middleware, before the token gate: a /cast/<ticket>/api/hls/... request is let through as /api/hls/...
 *  (req.vwCast = true), with CORS; a /cast/ address without a valid ticket is refused. */
const { viaProxy } = require('./devices');

function middleware(req, res, next) {
    if (!req.url.startsWith('/cast/')) return next();
    const m = /^\/cast\/([0-9a-f]{32})(\/api\/hls\/.*)$/.exec(req.url);
    if (!m || !valid(m[1])) return res.status(403).type('text/plain').send('Cast ticket missing or expired');
    // through greencloud's nginx (streaming.vaultwares.ca) the header is added there already: sent twice ("*, *"),
    // the TV's receiver refused every playlist and never asked for a segment (Sun, 20 Dec 2026)
    if (!viaProxy(req)) res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'Range, Content-Type');
    res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Range');
    if (req.method === 'OPTIONS') return res.status(204).end();
    if (req.method !== 'GET' && req.method !== 'HEAD') return res.status(405).end();
    req.url = m[2];
    req.vwCast = true;
    next();
}

module.exports = { issue, valid, middleware, TICKET_TTL_MS, _tickets: tickets };
