// src/debrid/search.js — the releases of a film or an episode, from the debrid gateway (client.js).
const { ask } = require("./client");
const { recordResolve, codeOf } = require("../telemetry/debrid-stats");
const { releaseEpisode, namedEpisode, remember, releaseKey } = require("../release-numbers");
const { unaired, sayUnaired } = require('../unaired');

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

const within = (promise, ms) => Promise.race([promise, new Promise(r => setTimeout(r, ms, null))]);
const titleCache = new Map();   // "<category>:<id>:<language>" -> the title

/** The title in a language, from the catalog; null when it is not known in a few seconds. */
async function titleIn(tmdbId, series, language) {
    const category = series ? 'tv' : 'movie';
    const key = `${category}:${tmdbId}:${language}`;
    if (titleCache.has(key)) return titleCache.get(key);
    try {
        const r = await within(require('../catalog').readThroughDetails(tmdbId, category, language), 4000);
        const title = String((r && r.data && (series ? r.data.name || r.data.title : r.data.title || r.data.name)) || '').trim();
        if (title) titleCache.set(key, title);
        return title || null;
    } catch (_) { return null; }
}

/**
 * The titles to search by (operator, Fri 01 Jan 2027): releases carry the English one, whatever language the app is shown
 * in; French audio comes in MULTI releases, named in English, and in French ones, so both titles are searched for it.
 */
async function searchTitles(given, tmdbId, series, lang) {
    const french = lang === 'fr';
    const [en, fr] = tmdbId ? await Promise.all([titleIn(tmdbId, series, 'en-US'), french ? titleIn(tmdbId, series, 'fr-FR') : null]) : [];
    const title = en || given;
    // the title as the app shows it first: the French one of Canada and the one of France are not always the same
    const seen = new Set([title.toLowerCase()]);
    const aliases = (french ? [given, fr] : []).filter(t => t && !seen.has(t.toLowerCase()) && seen.add(t.toLowerCase()));
    return { title, aliases };
}

/**
 * Whether what has landed so far will do for an app that gets its list in one piece (the iPhone, iPad and TV apps): several
 * ready releases in the language, full HD among them. The slower indexes go on at the gateway: asking again gives the rest.
 */
function enough(list, lang, sinceMs) {
    const ready = list.filter(t => t.cached && t.url && t.fit !== 'other' && (lang === 'fr'
        ? t.languages.some(l => l === 'fr' || l === 'multi') : !t.languages.length || t.languages.some(l => l === lang || l === 'multi')));
    const sharp = ready.filter(t => /^(1080|2160)p$/.test(t.quality));
    return (sinceMs >= 1500 && ready.length >= 8 && sharp.length >= 3) || (sinceMs >= 5000 && sharp.length >= 1);
}

let offered = () => true;       // the web server's ceiling on sources (web/source-limits.js); the desktop app has none
const offerOnly = (allows) => { offered = allows; };
const PART_MS = 500;            // a growing list is sent on this often at most

function registerSearchHandlers(ipcMain) {
    // `progress`: an id of the caller's; the list so far is pushed to it ("search-torrents-progress") while it grows.
    // `all`: the caller waits for everything. Neither: the answer comes as soon as there is enough to play from.
    ipcMain.handle('search-torrents', async (event, arg) => {
        const t0 = Date.now();
        try {
            const opts = typeof arg === 'string' ? { movieTitle: arg } : (arg || {});
            const { movieTitle = '', tmdbId, mediaType, season, episode, progress = null, all = false } = opts;
            const lang = ['en', 'fr', 'multi'].includes(opts.lang) ? opts.lang : 'en';
            const series = mediaType === 'tv' || mediaType === 'series';
            const title = String(movieTitle).trim();
            const own = { season: Number(season) || 1, episode: Number(episode) || 1 };
            const [imdb, titles, want, missing] = await Promise.all([imdbIdFor(tmdbId, mediaType || 'movie'), searchTitles(title, tmdbId, series, lang),
                series ? releaseEpisode(tmdbId, own.season, own.episode) : null, series && tmdbId ? within(unaired(tmdbId, own.season, own.episode), 4000) : null]);
            // without its number a name alone would bring other titles
            if (!imdb) return { success: false, error: 'No imdb_id available — cannot look for streams.' };
            const label = `"${[titles.title, ...titles.aliases].join('" / "')}"${series ? ` S${own.season}E${own.episode}` : ''} (${lang})`;
            console.log(`[Search] ${label}: asked`);

            let firstAt = 0;        // when the first release landed
            let early = false;
            let pushed = 0, later = null, over = false;
            const push = (list) => {
                if (!progress || over) return;
                clearTimeout(later);
                const wait = pushed + PART_MS - Date.now();
                if (wait > 0) { later = setTimeout(push, wait, list); return; }
                pushed = Date.now();
                try { event.sender.send('search-torrents-progress', { id: progress, title, torrents: list.filter(offered) }); } catch (_) { /* the window is gone */ }
            };

            /** One search; `part(list)` makes the list to show of what has landed. */
            const look = async (numbers, partOf) => {
                // an episode that is not out, or not one of the season: packs without it are no answer, one that names it and is ready is
                const part = missing ? list => partOf(list).filter(t => t.fit === 'exact' && t.cached) : partOf;
                const stop = new AbortController();
                let latest = null;
                let timer = null;
                const landed = (r) => {
                    latest = part((r.releases || []).map(asSource));
                    if (latest.length && !firstAt) {
                        firstAt = Date.now();
                        console.log(`[Search] ${label}: first ${latest.length} after ${((firstAt - t0) / 1000).toFixed(1)} s`);
                    }
                    if (latest.length) push(latest);
                };
                const soon = progress || all ? new Promise(() => {}) : new Promise((done) => {
                    timer = setInterval(() => { if (latest && enough(latest.filter(offered), lang, Date.now() - firstAt)) { early = true; done(latest); } }, 200);
                });
                try {
                    const whole = ask('/v1/search', {
                        tag: 'streaming', kind: series ? 'series' : 'movie', imdb, title: titles.title, ...(titles.aliases.length && { aliases: titles.aliases }), ...(series && numbers),
                    }, 45000, { onUpdate: landed, signal: stop.signal }).then(r => part(r.releases.map(asSource)), (e) => {
                        if (!early && latest && latest.length) { console.warn(`[Search] ${label}: ${e.message} What had landed is used.`); return latest; }
                        throw e;
                    });
                    whole.catch(() => {});      // given up below
                    return await Promise.race([whole, soon]);
                } finally {
                    clearInterval(timer);
                    if (early) stop.abort();
                }
            };
            const keep = (list, numbers) => {
                for (const t of list) remember([t.url, releaseKey(t.id, own.season, own.episode)], { ...want, ...numbers });
                return list;
            };
            let torrents;
            if (!want) torrents = await look(own, list => list);
            else {
                // numbered as releases are; one that carries another episode's name follows some other order
                const numbers = { season: want.season, episode: want.episode };
                console.log(`[Search] S${own.season}E${own.episode} is S${numbers.season}E${numbers.episode} for releases`);
                torrents = await look(numbers, list => keep(list.filter(t => namedEpisode(t.desc, want) !== 'other'), numbers));
                // nothing ready: older releases may be named in our own order. Only those that name the episode are taken
                if (!torrents.some(t => t.cached) && (numbers.season !== own.season || numbers.episode !== own.episode)) {
                    const first = torrents;
                    const have = new Set(first.map(t => t.id));
                    torrents = await look(own, list => [...first, ...keep(list.filter(t => !have.has(t.id) && namedEpisode(t.desc, want) === 'ours'), own)]).catch(() => first);
                }
            }
            over = true;
            clearTimeout(later);
            try { recordResolve(torrents); } catch (e) { console.warn('[Debrid] statistics:', e.message); }
            console.log(`[Search] ${label}: ${torrents.length} release(s), ${torrents.filter(t => t.cached).length} ready, in ${((Date.now() - t0) / 1000).toFixed(1)} s${early ? ' (enough to play from; the gateway goes on)' : ''}`);
            if (!torrents.length && missing) {
                console.log(`[Search] ${label}: ${sayUnaired(missing, own.season, own.episode)}`);
                return { success: false, unaired: missing.why, error: sayUnaired(missing, own.season, own.episode), errorFr: sayUnaired(missing, own.season, own.episode, true) };
            }
            if (!torrents.length) return { success: false, error: 'No streams found for this title.' };
            return { success: true, title, torrents, ...(early && { partial: true }) };
        } catch (e) {
            console.error(`[Search] failed after ${((Date.now() - t0) / 1000).toFixed(1)} s:`, e.message);
            return { success: false, error: e.message };
        }
    });
}

module.exports = { registerSearchHandlers, offerOnly, imdbIdFor, magnetOf, asSource, enough, searchTitles, PUBLIC_TRACKERS };
