// src/release-numbers.js — the season and episode number a release carries, for a series our catalog keeps in another order.
//
// A series locked to one order (`order_locked`, scripts/apply-public-episode-order.py) is numbered differently from the
// releases, the streaming sites and the subtitle files: these follow the online catalog's aired order (our S18E13 is their
// S20E13). The two are joined by the online catalog's episode id, which every episode of the catalog keeps; the numbers
// are stored on the series (`raw_enrichment.tmdb["en-US"].release_numbers`), which the catalog's own refresh leaves alone.
// Older releases were named in our order, or in a third one: there only the episode's name in the file name settles it.

const KEEP_MS = 30 * 24 * 3600 * 1000;
const RETRY_MS = 24 * 3600 * 1000;       // an episode the numbers lack: asked for again once a day at most

const plain = s => String(s || '').normalize('NFD').replace(/\p{M}+/gu, '').toLowerCase().replace(/&/g, ' and ').replace(/['’`]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
/** An episode's name as file names have it: without the part number, which they write in many ways. */
const plainName = s => plain(String(s || '').replace(/\s*\((?:\d+|[IVX]+|part\s*\d+)\)\s*$/i, ''));

/** The online catalog's numbers of every episode: { <episode id>: [season, episode] }; null when it does not answer. */
async function fetchNumbers(tmdbId) {
    const { fetchWithTimeout, catalogHeaders } = require('./catalog')._internals;
    const get = async (query) => {
        const res = await fetchWithTimeout(`https://api.themoviedb.org/3/tv/${tmdbId}${query}`, { headers: catalogHeaders() });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
    };
    try {
        const seasons = ((await get('')).seasons || []).map(s => s.season_number).filter(n => n >= 1);
        const ids = {};
        for (let i = 0; i < seasons.length; i += 20) {          // 20 seasons fit in one request
            const part = seasons.slice(i, i + 20);
            const data = await get(`?append_to_response=${part.map(n => `season/${n}`).join(',')}`);
            for (const n of part) for (const e of (data[`season/${n}`] || {}).episodes || []) ids[e.id] = [n, e.episode_number];
        }
        return Object.keys(ids).length ? ids : null;
    } catch (e) {
        console.warn(`[Numbers] the online catalog's order of ${tmdbId} is not known (${e.message})`);
        return null;
    }
}

/** The release's number of episode `i` of a season. One without an id takes its place from the episode beside it. */
function numberAt(episodes, i, ids) {
    const at = j => (episodes[j] && episodes[j].id && ids[episodes[j].id]) || null;
    if (at(i)) return at(i);
    const taken = new Set(episodes.map((_, j) => at(j)).filter(Boolean).map(String));
    for (const step of [1, -1]) {
        const beside = at(i + step);
        const n = beside && [beside[0], beside[1] - step];
        if (n && n[1] >= 1 && !taken.has(String(n))) return n;
    }
    return null;
}

/**
 * How releases number an episode of ours: { season, episode, own: { season, episode }, name, names }, or null for a series
 * that is not locked to an order of its own (its numbers are the releases' already) and whenever the order is not known.
 */
async function releaseEpisode(tmdbId, season, episode) {
    if (!tmdbId || season == null || episode == null) return null;
    try {
        const item = await require('./catalog').findCatalogItem(tmdbId, 'tv', true);
        const blob = item && item.raw_enrichment && item.raw_enrichment.tmdb && item.raw_enrichment.tmdb['en-US'];
        if (!blob || !blob.order_locked) return null;
        const details = Object.entries(blob.season_details || {}).filter(([n, s]) => Number(n) >= 1 && s && Array.isArray(s.episodes));
        const episodes = (details.find(([n]) => Number(n) === Number(season)) || [])[1]?.episodes || [];
        const i = episodes.findIndex(e => Number(e.episode_number) === Number(episode));
        if (i < 0) return null;

        let numbers = blob.release_numbers;
        const age = numbers ? Date.now() - Date.parse(numbers.fetched_at) : Infinity;
        if (!(age < KEEP_MS) || (age > RETRY_MS && episodes[i].id && !numbers.ids[episodes[i].id])) {
            const ids = await fetchNumbers((item.external_ids && item.external_ids.tmdb) || blob.id);
            if (ids) {
                numbers = { fetched_at: new Date().toISOString(), ids };
                await Promise.resolve(require('./raggae').ingest({
                    catalog_id: item.catalog_id, category: 'tv', title: item.title, source: 'tmdb',
                    raw_enrichment: { tmdb: { 'en-US': { release_numbers: numbers } } },
                })).catch(e => console.warn('[Numbers] not kept:', e.message));
            }
        }
        const n = numbers && numberAt(episodes, i, numbers.ids);
        if (!n) return null;
        return {
            season: n[0], episode: n[1], own: { season: Number(season), episode: Number(episode) }, name: plainName(episodes[i].name),
            names: [...new Set(details.flatMap(([, s]) => s.episodes.map(e => plainName(e.name))))].filter(x => x.length > 3),
        };
    } catch (e) {
        console.warn('[Numbers] lookup failed:', e.message);
        return null;
    }
}

/**
 * Which episode a file or release name says it is, by the name written right after its number ("S18E13.Productive.Panic"):
 * 'ours', 'other' (another episode's name), or null when it names none we know.
 */
function namedEpisode(text, want) {
    const m = String(text || '').split(/[\\/]/).pop().match(/(?:\bS\d{1,2}[ ._-]*E\d{1,3}|\b\d{1,2}x\d{1,3})(?![\d])(.*)$/i);
    if (!m || !want) return null;
    const rest = `${plain(m[1])} `;
    const starts = name => !!name && rest.startsWith(`${name} `);
    const best = want.names.filter(starts).sort((a, b) => b.length - a.length)[0];
    if (starts(want.name) && (!best || want.name.length >= best.length)) return 'ours';
    return best ? 'other' : null;
}

// What was searched, for the steps that follow with only an address or a release id (the iPad and the TV send no more).
const found = new Map();
function remember(keys, want) {
    for (const k of keys) { if (!k) continue; found.delete(k); found.set(k, want); }
    while (found.size > 5000) found.delete(found.keys().next().value);
}
const releaseKey = (id, season, episode) => `${id}|${Number(season)}|${Number(episode)}`;

module.exports = { releaseEpisode, namedEpisode, remember, recall: k => found.get(k) || null, releaseKey, _internals: { numberAt, plainName } };
