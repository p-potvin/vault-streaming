// src/debrid/stream.js — Resolver-only stream resolution.
//
// VaultWares policy (STRICT — the account is at ban risk): every magnet
// resolution and stream-URL fetch goes through the stream resolver, which handles the debrid service
// server-side on a rotating IP. This client NEVER calls api.real-debrid.com
// directly (no addMagnet / selectFiles / unrestrict / info polling), so it can't
// grab a torrent from the account's own IP and can't create duplicate grabs.
//
// A stream is playable iff the stream resolver returned a resolved `url` for it (search.js
// sets `cached:true` for those). We follow that the stream resolver url to the final media
// location. Resolved urls are cached by hash so repeated plays don't re-hit
// The stream resolver's resolver for the same content.
const { fetchWithTimeout, resolverUrl } = require("./client");
const { recordSelection, recordOutcome } = require("../telemetry/debrid-stats");

const _inFlightMagnets = new Set();
const _resolvedCache = new Map(); // hash/url -> { streamUrl, filename, ts }
const RESOLVED_TTL_MS = 30 * 60 * 1000; // 30 min

async function resolveResolverUrl(url) {
    // With PROXY_DEBRID_STREAM enabled server-side, the stream resolver's `url` IS the playable
    // endpoint: the stream resolver proxies the debrid stream through its VPN (Mullvad) so all
    // traffic stays on ONE IP. We must hand this URL straight to the player and
    // let it issue GET range requests. Do NOT HEAD it (the proxy route only
    // serves GET — HEAD returns 405) and do NOT follow it to the RD CDN (that
    // would hit the debrid service from the user's own IP and break the single-IP
    // guarantee). The player/browser handles any redirect natively.
    return { streamUrl: url, filename: (url.split('/').pop() || 'stream.mp4').split('?')[0] };
}

// A real movie/episode is always well over this; a debrid "provider unavailable"
// placeholder clip is a few MB. Used to catch streams a provider flagged cached
// but can't actually serve (RD's optimistic URLs since instantAvailability died).
const MIN_REAL_BYTES = 50 * 1024 * 1024; // 50 MB

// Stream resolver answers a failed playback with one of its status videos (resolver/assets/status_videos/<KEY>.mp4), with no header
// naming the status: only the size tells them apart. Measured on our stream resolver, Fri 20 Nov 2026:
//   433,923 B = MEDIA_NOT_CACHED_YET: the debrid service accepted the torrent and is downloading it — asking again later works.
//   410,511 B = UNAVAILABLE_FOR_LEGAL_REASONS (the debrid service "infringing_file", HTTP 451: a copyright block on that
//               release), also SERVER_ERROR / DOWNLOAD_SERVER_ERROR / NO_SERVER / MAINTENANCE: refused, waiting is useless.
//               American Dad S06E14 and Family Guy S04E02 got this for every uncached release.
// Other sizes (or a new the stream resolver with other videos) stay a plain placeholder: no wait, next source.
const STATUS_VIDEO_BYTES = { 433923: 'notCachedYet', 410511: 'refused' };
function placeholderKind(totalBytes) {
    return STATUS_VIDEO_BYTES[totalBytes] || 'unknown';
}

// Probe the resolved stream's real total size with ONE tiny GET range request
// to the RESOLVER PROXY url (same origin the player hits — stays on the stream resolver's IP,
// never touches the RD CDN directly). Returns total bytes, or null if unknown.
async function probeStreamBytes(url, timeoutMs = 12000) {
    try {
        const res = await fetchWithTimeout(url, { method: 'GET', headers: { Range: 'bytes=0-1' } }, timeoutMs);
        // 206 → Content-Range: "bytes 0-1/<total>"; 200 → Content-Length is total.
        const cr = res.headers.get('content-range');
        if (cr) {
            const total = parseInt((cr.split('/')[1] || '').trim(), 10);
            if (Number.isFinite(total) && total > 0) return total;
        }
        const cl = res.headers.get('content-length');
        if (res.status === 200 && cl) {
            const total = parseInt(cl, 10);
            if (Number.isFinite(total) && total > 0) return total;
        }
        return null;
    } catch (e) {
        // Network hiccup on the probe shouldn't block playback — treat as unknown.
        console.warn('[Resolver] size probe failed (allowing stream):', e.message);
        return null;
    }
}

function registerStreamHandlers(ipcMain) {
    // Paused on a stream (js/player/player.js, once a minute): one 2-byte range request keeps the stream resolver's link warm. Done
    // here, not with a renderer fetch: a no-cors fetch drops the Range header and would download the whole video.
    ipcMain.handle('stream-keep-warm', async (_e, { url } = {}) => {
        const u = resolverUrl(url);
        if (!/^https?:\/\//i.test(String(u || ''))) return { ok: false };
        try {
            const res = await fetchWithTimeout(u, { method: 'GET', headers: { Range: 'bytes=0-1' } }, 15000);
            try { if (res.body && typeof res.body.cancel === 'function') await res.body.cancel(); } catch (_) { /* done */ }
            return { ok: res.status === 206 || res.status === 200, status: res.status };
        } catch (e) {
            return { ok: false, error: e.message };
        }
    });

    ipcMain.handle('debrid-stream-torrent', async (event, { magnet, hash, url: givenUrl, name, cached: markedCached = true } = {}) => {
        // a saved source (watch history) is stored without the stream resolver config: put the current one back
        const url = resolverUrl(givenUrl);
        // keyed by the link itself: a season pack's episodes share one hash but each has its own link (/playback/<hash>/…/<s>/<e>)
        const dedupKey = (url || hash || magnet || '').toLowerCase().trim();

        // Only a Resolver-resolved url is playable. No url = not cached/available;
        // we refuse rather than fall back to a direct the debrid service grab.
        if (!url) {
            return {
                success: false,
                error: 'This source is not available through the stream resolver (no resolved link). Pick a ⚡ cached result.',
                notCached: true
            };
        }

        // Serve from cache — avoids re-resolving the same content repeatedly.
        const cached = _resolvedCache.get(dedupKey);
        if (cached && (Date.now() - cached.ts) < RESOLVED_TTL_MS) {
            console.log('[Resolver] Serving cached resolved link for', dedupKey.slice(0, 16));
            return { success: true, streamUrl: cached.streamUrl, filename: cached.filename, cached: true };
        }

        if (_inFlightMagnets.has(dedupKey)) {
            return { success: false, error: 'Duplicate in-flight resolve request', dedup: true };
        }
        _inFlightMagnets.add(dedupKey);
        try {
            console.log('[Resolver] Resolving stream url…');
            const { streamUrl, filename } = await resolveResolverUrl(url);

            // Verify it's a real file, not a provider "unavailable" placeholder.
            // A provider can flag a torrent cached (the stream resolver returns a url) yet serve
            // a tiny placeholder when actually hit — since the debrid service killed the
            // instantAvailability check. Reject placeholder-sized streams so the
            // caller can fall back to the next ranked source.
            // An uncached source makes the stream resolver add it to the debrid service on this first hit: give it longer to answer.
            let totalBytes = await probeStreamBytes(streamUrl, markedCached ? 12000 : 20000);
            // A ⚡ source used to be trusted when its probe timed out; American Dad S06E14 (Fri 20 Nov 2026) then played
            // a stream resolver error video. Ask once more with a longer wait: a slow link generation answers by then.
            if (totalBytes === null && markedCached) {
                console.warn('[Resolver] size probe timed out — probing once more');
                totalBytes = await probeStreamBytes(streamUrl, 25000);
            }
            if (totalBytes !== null && totalBytes < MIN_REAL_BYTES) {
                const kind = placeholderKind(totalBytes);
                console.warn(`[Resolver] Placeholder detected (${totalBytes} B, ${kind}) — not playable now.`);
                // The single most useful signal for cutting a service: it
                // claimed a cache hit and served a stub.
                recordOutcome(name, 'placeholder');
                return {
                    success: false,
                    notCached: true,
                    placeholder: true,
                    notCachedYet: kind === 'notCachedYet',
                    refused: kind === 'refused',
                    error: kind === 'refused'
                        ? 'The debrid service refused this release (most often a copyright block). Trying the next source.'
                        : kind === 'notCachedYet'
                            ? 'The debrid service is downloading this release (not cached yet). Trying the next source.'
                            : 'Provider returned a placeholder (not actually cached). Trying the next source.'
                };
            }
            // A source the stream resolver did not mark cached (⬇️) is often on the debrid service anyway, which is why it is tried at
            // all — but only a probe that answers proves it. One that errors or times out would hand the player a
            // link that never starts, so it moves on to the next source instead. A ⚡ source keeps the benefit of
            // the doubt (a probe hiccup should not block it).
            if (totalBytes === null && !markedCached) {
                console.warn('[Resolver] Uncached source did not answer the size probe — trying the next one.');
                recordOutcome(name, 'failed');
                return {
                    success: false,
                    notCached: true,
                    placeholder: true,
                    error: 'Source did not answer (not on the debrid service yet). Trying the next source.'
                };
            }

            recordSelection(name);
            recordOutcome(name, 'played');
            _resolvedCache.set(dedupKey, { streamUrl, filename, ts: Date.now() });
            return { success: true, streamUrl, filename };
        } catch (e) {
            console.error('[Resolver] Resolve failed:', e.message);
            recordOutcome(name, 'failed');
            return { success: false, error: e.message };
        } finally {
            _inFlightMagnets.delete(dedupKey);
        }
    });

    // Legacy polling channel — under Resolver-only resolution there is no
    // client-side torrent to poll (the stream resolver manages downloads server-side).
    ipcMain.handle('debrid-torrent-status', async () => {
        return { success: false, error: 'Torrent status polling is disabled (the stream resolver manages resolution server-side).' };
    });
}

module.exports = { registerStreamHandlers, placeholderKind };
