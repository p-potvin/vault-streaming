// web/direct-video.js — the iOS app's video straight from this PC (Wed, 30 Dec 2026).
//
// The app talks to https://streaming.vaultwares.ca, greencloud's front door, so every film went PC -> greencloud ->
// device: twice its size on greencloud's monthly allowance, although the device reaches this PC over the tailnet.
// Its requests for a playlist or a trailer that come through the front door are answered with a redirect to
//     http://<this PC's tailnet address>:<port>/direct/<ticket>/api/hls/index.m3u8?src=...
// The player follows it, and the playlist's segment addresses are relative, so the whole film comes from here.
// Everything else (invoke, pictures, events) stays on the front door, and so do browsers: a page served over https may
// not load video over http.
//
// A ticket stands in for the token, which must not appear in an address. Only a request that passed the token gate gets
// one; it opens /api/hls/* and the trailers only, for TICKET_TTL_MS, and only from the address it was made for.
//
// A device that does not come for what it was sent to within ANSWER_MS cannot reach this PC directly: it is served
// through the front door for RELAY_MS, then tried again.

const crypto = require('crypto');
const { addressOf, viaProxy, localTailnetIps } = require('./devices');

const TICKET_TTL_MS = 12 * 60 * 60 * 1000;
const RENEW_MS = 6 * 60 * 60 * 1000;   // a ticket with less than this left is replaced, so a film never outlives it
const ANSWER_MS = 8 * 1000;
const RELAY_MS = 60 * 60 * 1000;
const APP = /^VaultStreaming-iOS\//;
const TRAILER = '\\/trailers\\/[A-Za-z0-9_-]{6,20}(?:\\.h264)?\\.mp4(?:\\?.*)?';
const REDIRECTED = new RegExp(`^(?:\\/api\\/hls\\/index\\.m3u8(?:\\?.*)?|${TRAILER})$`);
const OPENED = new RegExp(`^\\/direct\\/([0-9a-f]{32})(\\/api\\/hls\\/.*|${TRAILER})$`);

/** `baseUrl`: this server's address for tailnet devices; '' sends nobody (every request stays on the front door). */
function createDirectVideo({ baseUrl, now = Date.now, log = console.log } = {}) {
    const tickets = new Map();   // ticket -> { address, expiresAt }
    const devices = new Map();   // address -> { ticket, waitingSince, relayUntil }

    function ticketFor(address, device) {
        const known = tickets.get(device.ticket);
        if (known && known.expiresAt - now() > RENEW_MS) return device.ticket;
        for (const [t, k] of tickets) if (k.expiresAt <= now()) tickets.delete(t);
        device.ticket = crypto.randomBytes(16).toString('hex');
        tickets.set(device.ticket, { address, expiresAt: now() + TICKET_TTL_MS });
        return device.ticket;
    }

    /** Before the token gate: /direct/<ticket>/... goes on as the route it names (req.vwCast = true). */
    function open(req, res, next) {
        if (!req.url.startsWith('/direct/')) return next();
        const m = OPENED.exec(req.url);
        const known = m && tickets.get(m[1]);
        const address = addressOf(req);
        if (!known || known.expiresAt <= now() || known.address !== address) {
            return res.status(403).type('text/plain').send('Ticket missing or expired');
        }
        if (req.method !== 'GET' && req.method !== 'HEAD') return res.status(405).end();
        const device = devices.get(address);
        if (device) device.waitingSince = 0;
        req.url = m[2];
        req.vwCast = true;
        next();
    }

    /** After the token gate: the app's video requests through the front door are sent to this PC. */
    function redirect(req, res, next) {
        if (!baseUrl || (req.method !== 'GET' && req.method !== 'HEAD')) return next();
        if (!REDIRECTED.test(req.url) || !viaProxy(req) || !APP.test(req.get('user-agent') || '')) return next();
        const address = addressOf(req);
        if (!address) return next();
        if (!devices.has(address)) devices.set(address, { ticket: '', waitingSince: 0, relayUntil: 0 });
        const device = devices.get(address);
        if (device.relayUntil > now()) return next();
        if (device.waitingSince && now() - device.waitingSince > ANSWER_MS) {
            device.waitingSince = 0;
            device.relayUntil = now() + RELAY_MS;
            log(`[web:direct] ${address} does not reach this PC directly: through the front door for an hour`);
            return next();
        }
        if (!device.waitingSince) device.waitingSince = now();
        const url = new URL(req.url, 'http://x');
        url.searchParams.delete('token');
        res.setHeader('Cache-Control', 'no-store');
        res.redirect(307, `${baseUrl}/direct/${ticketFor(address, device)}${url.pathname}${url.search}`);
    }

    return { open, redirect, _tickets: tickets };
}

/** This server's own address on the tailnet, or '' (not on it, bound to loopback, or VW_WEB_DIRECT=off). */
function ownBaseUrl(host, port, env = process.env) {
    if (/^(off|0|false)$/i.test(env.VW_WEB_DIRECT || '')) return '';
    const mine = [...localTailnetIps()][0];
    return mine && (host === '0.0.0.0' || host === mine) ? `http://${mine}:${port}` : '';
}

module.exports = { createDirectVideo, ownBaseUrl, ANSWER_MS, RELAY_MS, TICKET_TTL_MS };
