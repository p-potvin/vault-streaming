// src/debrid/stream.js — opens a source: the debrid gateway (client.js) says whether it plays, and from which service.
// What the player gets is the source's `watch` address; the gateway sends it on to a fresh link each time.
const { fetchWithTimeout, ask, watchRoute, oldLink, configured } = require("./client");
const { recordSelection, recordOutcome } = require("../telemetry/debrid-stats");
const { asSource } = require("./search");
const { releaseEpisode, namedEpisode, recall, releaseKey } = require("../release-numbers");

const PLAY_MS = 75000;          // the gateway gives up a play after 60 s

/** A play the gateway answered "failed" to, in the words the pickers know. */
function failure(r) {
    const errors = {
        'not-ready': 'No debrid service has this release ready. Trying the next source.',
        blocked: 'The debrid service refused this release (most often a copyright block). Trying the next source.',
        'no-episode': 'This release does not hold the episode. Trying the next source.',
    };
    return { success: false, reason: r.reason || null, notCached: true, placeholder: r.reason === 'not-ready', refused: r.reason === 'blocked',
        error: errors[r.reason] || r.message || 'This source does not play.' };
}

/** Whether none of a link's audio is in `lang`: only when every track names its language (else the player finds out by ear). */
async function lacksLanguage(url, lang) {
    const { normLang, langFromTitle } = require('../ipc/audio-tracks.ipc');
    const want = normLang(lang);
    if (want === 'und' || want === 'multi') return false;
    try {
        // kept 15 minutes: the player's own probe reads this answer, so nothing is asked twice
        const audio = (JSON.parse(await require('../source-probe').probeSource(url, { timeoutMs: 10000 })).streams || []).filter(s => s.codec_type === 'audio');
        const spoken = audio.map(s => { const t = normLang((s.tags || {}).language); return t === 'und' ? langFromTitle((s.tags || {}).title) || 'und' : t; });
        return spoken.length > 0 && !spoken.some(l => l === want || l === 'und' || l === 'multi');
    } catch (_) { return false; }
}

/** The season and episode a `watch` address was made for, or null. */
function watchedEpisode(url) {
    try {
        const v = JSON.parse(Buffer.from(watchRoute(url).split('/')[3].split('.')[0], 'base64url').toString('utf8'));
        return Array.isArray(v) && v[3] != null ? { season: Number(v[3]), episode: Number(v[4]) } : null;
    } catch (_) { return null; }
}

const ANOTHER_EPISODE = { success: false, reason: 'no-episode', notCached: true, error: 'This release plays another episode. Trying the next source.' };

/** What a source answers: { r, url } (the gateway's play, and the address to hand out). */
async function open(url) {
    const route = watchRoute(url);
    if (route) return { r: await ask(route, null, PLAY_MS), url };
    const old = oldLink(url);
    if (!old) throw new Error('This address is not one of the debrid gateway.');
    const r = await ask('/v1/play', { hash: old.hash, ...(old.name && { name: old.name.slice(0, 500) }), season: old.season ?? null, episode: old.episode ?? null, download: false }, PLAY_MS);
    return { r, url: r.release && r.release.watch };
}

const opening = new Map();       // address -> its play, shared by whoever asks at the same time
const played = new Map();        // a download's id -> the source it fetches

function registerStreamHandlers(ipcMain) {
    // Paused on a stream (js/player/player.js, once a minute): one 2-byte range request keeps the link warm. Done
    // here, not with a renderer fetch: a no-cors fetch drops the Range header and would download the whole video.
    ipcMain.handle('stream-keep-warm', async (_e, { url } = {}) => {
        if (!/^https?:\/\//i.test(String(url || ''))) return { ok: false };
        try {
            const res = await fetchWithTimeout(url, { method: 'GET', headers: { Range: 'bytes=0-1' } }, 15000);
            try { if (res.body && typeof res.body.cancel === 'function') await res.body.cancel(); } catch (_) { /* done */ }
            return { ok: res.status === 206 || res.status === 200, status: res.status };
        } catch (e) {
            return { ok: false, error: e.message };
        }
    });

    // `lang`: the audio wanted. A source that opens without it answers { success: false, wrongLanguage: true } with its
    // streamUrl: the flow keeps it aside and looks at the next one (js/streaming/stream-flow.js).
    // `media` ({ tmdbId, season, episode }): what a source saved in the watch history is opened for. In a series with an order of
    // its own, one saved for another number must name the episode to be played (src/release-numbers.js).
    ipcMain.handle('debrid-stream-torrent', async (event, { url, name, lang, media } = {}) => {
        if (!url) return { success: false, notCached: true, error: 'This source has no link. Pick another one.' };
        const key = [url, lang || '', media ? `${media.tmdbId}:${media.season}:${media.episode}` : ''].join('|');
        if (!opening.has(key)) opening.set(key, (async () => {
            try {
                const want = recall(url) || (media && await releaseEpisode(media.tmdbId, media.season, media.episode));
                const made = want && (watchedEpisode(url) || oldLink(url));
                const doubtful = made && made.season != null && !recall(url) && (made.season !== want.season || made.episode !== want.episode);
                const { r, url: streamUrl } = await open(url);
                if (r.state !== 'ready' || !streamUrl) {
                    recordOutcome(name, r.reason === 'not-ready' ? 'placeholder' : 'failed');
                    console.warn(`[Debrid] does not play (${r.reason || r.state}): ${String(name || '').slice(0, 80)}`);
                    return failure(r);
                }
                const named = namedEpisode(r.name, want);
                if (named === 'other' || (doubtful && named !== 'ours')) {
                    console.warn(`[Debrid] another episode: ${String(r.name).slice(0, 100)}`);
                    return { ...ANOTHER_EPISODE };
                }
                const got = { streamUrl, filename: r.name, service: r.service, sourceUrl: streamUrl };
                if (lang && await lacksLanguage(streamUrl, lang)) {
                    console.log(`[Debrid] opens, but no audio in "${lang}": ${String(r.name || '').slice(0, 80)}`);
                    return { success: false, wrongLanguage: true, error: `No audio track in "${lang}".`, ...got };
                }
                recordSelection(r.service);
                recordOutcome(r.service, 'played');
                return { success: true, ...got };
            } catch (e) {
                console.error('[Debrid] open failed:', e.message);
                return { success: false, error: e.message };
            }
        })().finally(() => opening.delete(key)));
        return opening.get(key);
    });

    // Nothing was ready: the gateway fetches the best of `releases` (ids from the search; else the magnet given) on a debrid
    // service (`download: false`: only looks whether one has it after all). While it does, the answer is { downloading, torrentId, progress }; asked again with `torrentId`, how far it is.
    ipcMain.handle('backup-debrid-stream', async (event, { magnet, hash, name, season, episode, torrentId, releases, download = true } = {}) => {
        if (!configured()) return { success: false, notConfigured: true, error: 'The debrid gateway is not set up' };
        try {
            // numbered as in the search that found these releases
            const before = torrentId && played.get(torrentId);
            const numbersOf = id => recall(releaseKey(id, season, episode));
            const known = [before && before.id, ...(releases || []), hash].filter(Boolean).map(numbersOf).find(Boolean) || null;
            const want = known ? { season: known.season, episode: known.episode } : { season: season ?? null, episode: episode ?? null };
            if (known) releases = (releases || []).filter(id => { const n = numbersOf(id); return n && n.season === want.season && n.episode === want.episode; });
            let r;
            const job = torrentId ? await ask(`/v1/jobs/${encodeURIComponent(torrentId)}`).catch(e => { if (e.reason === 'not-found') return null; throw e; }) : null;
            if (job && job.state !== 'ready') r = job.state === 'downloading' ? { state: 'downloading', job } : { state: 'failed', reason: job.reason, message: job.message };
            else {
                const source = torrentId && played.get(torrentId);
                if (!magnet && !hash && !source && !(releases || []).length) return { success: false, error: 'No magnet for this source' };
                r = await ask('/v1/play', source ? { hash: source.hash || undefined, release: source.id, name: String(source.desc).slice(0, 500), ...want, download: false }
                    : { ...((releases || []).length ? { releases: releases.slice(0, 8) } : magnet ? { magnet } : { hash }), ...(name && { name: String(name).slice(0, 500) }), ...want, download: download !== false }, PLAY_MS);
            }
            const source = r.release ? asSource(r.release) : (played.get(torrentId) || null);
            if (r.state === 'downloading') {
                if (r.release) { played.set(r.job.id, source); if (played.size > 200) played.delete(played.keys().next().value); }
                return { success: false, downloading: true, torrentId: r.job.id, progress: Math.round(r.job.progress || 0), eta: r.job.eta || null, stalled: !!r.job.stalled, source,
                    error: `The debrid service is downloading this release (${Math.round(r.job.progress || 0)} %)` };
            }
            if (r.state !== 'ready') return { success: false, ended: true, error: failure(r).error };
            if (namedEpisode(r.name, known) === 'other') return { success: false, ended: true, error: ANOTHER_EPISODE.error };
            recordSelection(r.service);
            recordOutcome(r.service, 'played');
            return { success: true, provider: 'deepbrid', service: r.service, streamUrl: source.url, filename: r.name, filesize: r.size, source };
        } catch (e) {
            console.error('[Debrid] fetch failed:', e.message);
            return { success: false, error: e.message };
        }
    });

    // asked by older apps only: downloads are followed through 'backup-debrid-stream'
    ipcMain.handle('debrid-torrent-status', async () => ({ success: false, error: 'Not followed here.' }));
}

module.exports = { registerStreamHandlers, lacksLanguage, failure };
