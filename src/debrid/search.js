// src/debrid/search.js — the releases of a film or an episode, from the debrid gateway (client.js).
const { ask } = require("./client");
const { recordResolve, codeOf } = require("../telemetry/debrid-stats");
const { releaseEpisode, namedEpisode, remember, releaseKey } = require("../release-numbers");

// a magnet for people who want one: the release's name and long-running public trackers
const PUBLIC_TRACKERS = [
    'udp://tracker.opentrackr.org:1337/announce',
    'udp://open.demonii.com:1337/announce',
    'udp://open.stealth.si:80/announce',
    'udp://tracker.torrent.eu.org:451/announce',
    'udp://exodus.desync.com:6969/announce',
    'udp://explodie.org:6969/announce',
    'http://tracker.opentrackr.org:1337/announce',
];

function magnetOf(hash, name) {
    const tr = PUBLIC_TRACKERS.map(t => `&tr=${encodeURIComponent(t)}`).join('');
    return `magnet:?xt=urn:btih:${hash}&dn=${encodeURIComponent(String(name || '').trim())}${tr}`;
}

function sizeText(bytes) {
    if (!(bytes > 0)) return 'Unknown Size';
    return bytes >= 1e9 ? `${(bytes / 1024 ** 3).toFixed(bytes < 10 * 1024 ** 3 ? 1 : 0)} GB` : `${Math.round(bytes / 1024 ** 2)} MB`;
}

/**
 * A release of the gateway as the pickers know it (this app, the iPad and the TV): `name` starts with the service that has
 * it, "[AD⚡]", or "[TORRENT⬇️]" when none does. `fit`: exact (the episode, any film), pack, unknown.
 */
function asSource(r) {
    const codes = (r.services || []).map(codeOf);
    const quality = r.height ? `${r.height}p` : 'HD';
    return {
        id: r.id,
        quality,
        languages: r.languages || [],
        name: `[${codes.length ? `${codes[0]}⚡` : 'TORRENT⬇️'}] ${quality}`,
        type: codes.length ? `⚡ ${codes.join(' · ')}` : '⬇️',
        size: sizeText(r.size),
        seeds: r.seeders == null ? '—' : String(r.seeders),
        peers: '—',
        hash: r.hash || '',
        magnet: r.hash ? magnetOf(r.hash, r.title) : '',
        desc: r.title,
        url: r.watch || null,
        cached: !!r.ready,
        fit: r.fit,
    };
}

/**
 * The imdbId of a title, from the catalog: the item carrying this tmdbId, or (first time) the catalog's
 * read-through details, which fill it from the online catalog once. An imdbId passed as the id is used as is. Null when unknown.
 * Shared by the release search and the subtitle search (the subtitle source).
 */
async function imdbIdFor(tmdbId, mediaType = 'movie') {
    if (!tmdbId) return null;
    const sid = String(tmdbId).replace(/^imdb:/, '');
    if (/^tt\d+$/.test(sid)) return sid;
    const category = mediaType === 'tv' || mediaType === 'series' ? 'tv' : 'movie';
    try {
        const { readThroughDetails, findCatalogItem } = require('../catalog');
        const item = await findCatalogItem(tmdbId, category, false);
        let imdbId = (item && item.external_ids && item.external_ids.imdb)
            || (item && String(item.catalog_id || '').startsWith('imdb:') ? item.catalog_id.slice(5) : null);
        if (!imdbId) {
            const details = await readThroughDetails(tmdbId, category);
            imdbId = details && details.data && (details.data.imdb_id
                || (details.data.external_ids && details.data.external_ids.imdb_id)) || null;
        }
        console.log(`[Search] imdbId for ${category} ${tmdbId}: ${imdbId || 'unknown'} (catalog)`);
        return imdbId;
    } catch (err) {
        console.error('[Search] imdbId lookup failed:', err.message);
        return null;
    }
}

function registerSearchHandlers(ipcMain) {
    ipcMain.handle('search-torrents', async (event, arg) => {
        try {
            const opts = typeof arg === 'string' ? { movieTitle: arg } : (arg || {});
            const { movieTitle = '', tmdbId, mediaType, season, episode } = opts;
            const series = mediaType === 'tv' || mediaType === 'series';
            const title = String(movieTitle).trim();
            const imdb = await imdbIdFor(tmdbId, mediaType || 'movie');
            // without its number a name alone would bring other titles
            if (!imdb) return { success: false, error: 'No imdb_id available — cannot look for streams.' };
            const own = { season: Number(season) || 1, episode: Number(episode) || 1 };
            const look = async (numbers) => (await ask('/v1/search', {
                tag: 'streaming', kind: series ? 'series' : 'movie', imdb, title, ...(series && numbers),
            }, 45000)).releases.map(asSource);
            const want = series ? await releaseEpisode(tmdbId, own.season, own.episode) : null;
            const keep = (list, numbers) => {
                for (const t of list) remember([t.url, releaseKey(t.id, own.season, own.episode)], { ...want, ...numbers });
                return list;
            };
            let torrents;
            if (!want) torrents = await look(own);
            else {
                // numbered as releases are; one that carries another episode's name follows some other order
                const numbers = { season: want.season, episode: want.episode };
                console.log(`[Search] S${own.season}E${own.episode} is S${numbers.season}E${numbers.episode} for releases`);
                torrents = keep((await look(numbers)).filter(t => namedEpisode(t.desc, want) !== 'other'), numbers);
                // nothing ready: older releases may be named in our own order. Only those that name the episode are taken
                if (!torrents.some(t => t.cached) && (numbers.season !== own.season || numbers.episode !== own.episode)) {
                    const have = new Set(torrents.map(t => t.id));
                    const older = (await look(own).catch(() => [])).filter(t => !have.has(t.id) && namedEpisode(t.desc, want) === 'ours');
                    torrents.push(...keep(older, own));
                }
            }
            try { recordResolve(torrents); } catch (e) { console.warn('[Debrid] statistics:', e.message); }
            console.log(`[Search] ${torrents.length} release(s), ${torrents.filter(t => t.cached).length} ready`);
            if (!torrents.length) return { success: false, error: 'No streams found for this title.' };
            return { success: true, title, torrents };
        } catch (e) {
            console.error('[Search] failed:', e.message);
            return { success: false, error: e.message };
        }
    });
}

module.exports = { registerSearchHandlers, imdbIdFor, magnetOf, asSource, PUBLIC_TRACKERS };
