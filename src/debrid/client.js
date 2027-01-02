// src/debrid/client.js — the debrid gateway (vault-debrid, port 8801 on the PC): one service finds the releases, asks the
// debrid services and answers one link that plays. This app never calls an indexer or a debrid service itself.
//
// Every release comes with a `watch` address that keeps working: it is what the lists carry, what plays and what the
// watch history keeps. The gateway sends the player to a fresh link each time it is opened.

const fs = require('fs');
const path = require('path');

/** fetch, given up after `timeoutMs` (until the answer starts). */
async function fetchWithTimeout(url, options = {}, timeoutMs = 15000) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
    try {
        return await fetch(url, { ...options, signal: controller.signal });
    } finally {
        clearTimeout(timeoutId);
    }
}

// Load environment variables from .env if process.env doesn't have it
try {
    const envPath = [
        path.join(process.cwd(), '.env'),
        path.join(path.dirname(process.execPath), '.env'),
        process.resourcesPath ? path.join(process.resourcesPath, '.env') : null,
        path.join(__dirname, '..', '..', '.env'),
    ].filter(Boolean).find(p => fs.existsSync(p));
    for (const line of envPath ? fs.readFileSync(envPath, 'utf8').split(/\r?\n/) : []) {
        const at = line.indexOf('=');
        const key = at > 0 ? line.slice(0, at).trim() : '';
        if (key && !process.env[key]) process.env[key] = line.slice(at + 1).trim();
    }
} catch (e) {
    console.error('[Debrid] Failed to load .env file:', e);
}

const gatewayUrl = () => String(process.env.VAULT_DEBRID_URL || 'http://100.71.101.21:8801').replace(/\/+$/, '');

let fileToken = null;
function gatewayToken() {
    if (process.env.VAULT_DEBRID_TOKEN) return process.env.VAULT_DEBRID_TOKEN;
    if (fileToken === null) {
        try {
            fileToken = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', '..', '.access', 'vault_debrid_tokens.json'), 'utf8'))['vault-streaming'] || '';
        } catch (_) { fileToken = ''; }
    }
    return fileToken;
}
const configured = () => !!gatewayToken();

/** The answer of an event stream (events update, done, failed): every update is handed to `onUpdate`, the last one returned. */
async function readEvents(res, onUpdate) {
    const decoder = new TextDecoder();
    let text = '';
    for await (const chunk of res.body) {
        text += decoder.decode(chunk, { stream: true });
        const events = text.split('\n\n');
        text = events.pop();
        for (const e of events) {
            const name = (e.match(/^event: *(.+)$/m) || [])[1];
            const data = e.split('\n').filter(l => l.startsWith('data:')).map(l => l.slice(5)).join('\n');
            if (!data) continue;
            const value = JSON.parse(data);
            if (name === 'failed') throw Object.assign(new Error(value.error || 'The debrid gateway failed.'), { reason: value.reason || null });
            if (name === 'done') return value;
            if (name === 'update') onUpdate(value);
        }
    }
    throw new Error('ended before its answer');
}

/** One question to the gateway: its JSON answer. With `onUpdate`, what it has so far is handed over as it lands. Throws an Error with `reason` when it refuses or does not answer. */
async function ask(route, body = null, timeoutMs = 20000, { onUpdate = null, signal = null } = {}) {
    if (!configured()) throw Object.assign(new Error('The debrid gateway is not set up (VAULT_DEBRID_TOKEN).'), { reason: 'not-configured' });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    if (signal) signal.addEventListener('abort', () => controller.abort(), { once: true });
    try {
        const res = await fetch(`${gatewayUrl()}${route}`, {
            method: body ? 'POST' : 'GET', signal: controller.signal,
            headers: { accept: onUpdate ? 'text/event-stream' : 'application/json', authorization: `Bearer ${gatewayToken()}`, ...(body && { 'content-type': 'application/json' }) },
            ...(body && { body: JSON.stringify(body) }),
        });
        if (res.ok && onUpdate && /event-stream/.test(res.headers.get('content-type') || '')) return await readEvents(res, onUpdate);
        const answer = await res.json().catch(() => null);
        if (!res.ok || !answer) throw Object.assign(new Error((answer && answer.error) || `The debrid gateway answered HTTP ${res.status}.`), { reason: answer && answer.reason });
        return answer;
    } catch (e) {
        if (e.reason !== undefined) throw e;
        throw Object.assign(new Error(e.name === 'AbortError' ? 'The debrid gateway took too long.' : 'The debrid gateway does not answer.'), { reason: 'unreachable' });
    } finally {
        clearTimeout(timer);
    }
}

/** The route of a `watch` address, always asked of our own gateway whatever host it names; null for any other address. */
function watchRoute(url) {
    const m = String(url || '').match(/^https?:\/\/[^/]+(\/v1\/watch\/[\w-]+\.[\w-]+\/[^?#]*)/);
    return m ? m[1] : null;
}

/**
 * A link saved before Wed, 30 Dec 2026, when another resolver made them: "comet:/playback/<hash>/<n>/<n>/<season>/<episode>
 * ?torrent_name=…" ("n" for none) -> what to ask the gateway for, or null.
 */
function oldLink(url) {
    const m = String(url || '').match(/^(?:comet:|https?:\/\/.*)\/playback\/([a-f0-9]{40})\/[^/]*\/[^/]*\/(\d+|n)\/(\d+|n)(?:\?(.*))?$/i);
    if (!m) return null;
    const q = new URLSearchParams(m[4] || '');
    const number = v => (/^\d+$/.test(v) ? Number(v) : null);
    return { hash: m[1].toLowerCase(), season: number(m[2]), episode: number(m[3]), name: q.get('torrent_name') || q.get('name') || undefined };
}

/** An address as it may be written to disk: one of the former resolver held the debrid keys, which are cut out. */
function safeLink(url) {
    const m = String(url || '').match(/^https?:\/\/[^/]+\/eyJ[A-Za-z0-9_\-+=/]*?(\/(?:playback|stream)\/.*)$/);
    return m ? `comet:${m[1]}` : String(url || '');
}

module.exports = { fetchWithTimeout, ask, configured, gatewayUrl, watchRoute, oldLink, safeLink };
