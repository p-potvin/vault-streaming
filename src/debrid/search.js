// src/debrid/search.js - torrent source discovery (the stream resolver primary, Torrentio/EZTV/YTS fallbacks)
const { fetchWithTimeout, checkDebridCache, COMET_STREAM_BASE, RESOLVER_CACHED_PACKS_BASE } = require("./client");
const { recordResolve, detectDebridProvider } = require("../telemetry/debrid-stats");
const { filterAndDedupe, episodeFit, cacheFlagMeaningful } = require("./candidates");

/** The stream resolver marked this entry cached (⚡ with a link) and its service's ⚡ means something (candidates.js: cacheFlagMeaningful). */
function isResolverCached(s) {
    const flagged = !!s.url && !!((s.name && s.name.includes('⚡')) || (s.description && s.description.includes('⚡')));
    return flagged && cacheFlagMeaningful(detectDebridProvider(s.name));
}

// The magnet handed to the backup debrid (the stream resolver keeps each torrent's own trackers server-side and does not return them).
// Fri 20 Nov 2026: with one dead tracker (coppersurfer, offline for years) and one live one, the backup debrid sat on
// "Family Guy" / "American Dad!" at QUEUED, 0 seeds, 0 % — no peer found, not even the torrent's metadata.
// Long-running public trackers instead, and the release's file name as the name (backup debrid lists it).
const PUBLIC_TRACKERS = [
    'udp://tracker.opentrackr.org:1337/announce',
    'udp://open.demonii.com:1337/announce',
    'udp://open.stealth.si:80/announce',
    'udp://tracker.torrent.eu.org:451/announce',
    'udp://exodus.desync.com:6969/announce',
    'udp://explodie.org:6969/announce',
    'udp://tracker.tiny-vps.com:6969/announce',
    'http://tracker.opentrackr.org:1337/announce',
];

function magnetOf(hash, name) {
    const tr = PUBLIC_TRACKERS.map(t => `&tr=${encodeURIComponent(t)}`).join('');
    return `magnet:?xt=urn:btih:${hash}&dn=${encodeURIComponent(String(name || '').trim())}${tr}`;
}

/**
 * The audio languages the stream resolver found for a release: its description ends with a line of flags ("🇫🇷", "🌎" for multi,
 * "🌎/🇫🇷/🇷🇺"), which the list shows and filters by (French releases were there but could not be told apart).
 * -> ['multi', 'fr', 'ru'] in that line's order; [] when it names none.
 */
const FLAG_LANG = { '🌎': 'multi', '🇫🇷': 'fr', '🇨🇦': 'fr', '🇧🇪': 'fr', '🇬🇧': 'en', '🇺🇸': 'en', '🇪🇸': 'es', '🇲🇽': 'es',
    '🇩🇪': 'de', '🇮🇹': 'it', '🇵🇹': 'pt', '🇧🇷': 'pt', '🇷🇺': 'ru', '🇺🇦': 'uk', '🇯🇵': 'ja', '🇰🇷': 'ko', '🇨🇳': 'zh',
    '🇮🇳': 'hi', '🇳🇱': 'nl', '🇵🇱': 'pl', '🇹🇷': 'tr', '🇸🇪': 'sv' };
function streamLanguages(desc) {
    const out = [];
    for (const line of String(desc || '').split('\n')) {
        // only a line made of flags (and slashes): a title may hold an emoji too
        const t = line.trim();
        if (!t || /[A-Za-z0-9]/.test(t)) continue;
        for (const m of t.matchAll(/🌎|[\u{1F1E6}-\u{1F1FF}]{2}/gu)) {
            const code = FLAG_LANG[m[0]];
            if (code && !out.includes(code)) out.push(code);
        }
    }
    return out;
}

async function fetchResolverStreams(streamType, idParam, cleanTitle, base = COMET_STREAM_BASE) {
    if (!COMET_STREAM_BASE) return null;
    const url = `${base}/stream/${streamType}/${idParam}.json`;

    // The stream resolver fans out to indexers + the debrid services in its config on a rotating IP; a cold,
    // uncached query routinely takes 15-40s (hence the 45s per-attempt timeout).
    // It also frequently returns an EMPTY list on the first hit for a title while
    // it's still scraping server-side, then populates seconds later. So retry on
    // empty — otherwise a popular movie is wrongly reported "no sources" and, since
    // nothing was cached, stayed that way until an app restart.
    const MAX_ATTEMPTS = base === COMET_STREAM_BASE ? 3 : 1;   // the cached-packs request: one try (empty is a normal answer)
    let streams = null;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
        try {
            console.log(`[Resolver] Fetching (attempt ${attempt}/${MAX_ATTEMPTS}): ${url.replace(/\/eyJ[^/]+/, '/<config>')}`);
            const res = await fetchWithTimeout(url, {}, 45000);
            if (!res.ok) {
                console.warn(`[Resolver] HTTP ${res.status}`);
            } else {
                const data = await res.json();
                if (data && Array.isArray(data.streams) && data.streams.length > 0) {
                    streams = data.streams;
                    console.log(`[Resolver] Found ${streams.length} streams`);
                    break;
                }
                console.log(`[Resolver] No streams returned${attempt < MAX_ATTEMPTS ? ' — retrying (the stream resolver may still be scraping)…' : ''}`);
            }
        } catch (err) {
            console.warn(`[Resolver] Fetch failed: ${err.message}`);
        }
        if (attempt < MAX_ATTEMPTS) await new Promise(r => setTimeout(r, 3000));
    }
    if (!streams) return null;

    // Provider breakdown. This used to be a console line that vanished on
    // restart; it is now persisted, because "which service can we drop?" needs
    // history rather than a snapshot of the last search.
    //
    // Detection moved into debrid-stats: the bare `\bAD\b` / `RD\+?` substrings
    // used here matched ordinary release titles (NORDiC, ADDiCT, HDR) and filed
    // those results under the wrong service.
    try {
        recordResolve(streams.map((s) => ({ name: s.name, cached: isResolverCached(s) })));
        const counts = {};
        for (const s of streams) {
            const provider = detectDebridProvider(s.name);
            counts[provider] = (counts[provider] || 0) + 1;
        }
        console.log('[Resolver] provider breakdown:', counts, `cached: ${streams.filter(isResolverCached).length}`);
    } catch (e) {
        console.warn('[Resolver] provider breakdown failed:', e.message);
    }
    return streams.map(s => {
            const nameStr = s.name || '';
            const descStr = s.description || s.title || '';
            const qualMatch = nameStr.match(/(4[Kk]|2160[Pp]|1080[Pp]|720[Pp]|480[Pp]|HDR10\+?|HDR|DV|DoVi)/i)
                || descStr.match(/(4[Kk]|2160[Pp]|1080[Pp]|720[Pp]|480[Pp]|HDR10\+?|HDR|DV|DoVi)/i);
            const quality = qualMatch ? qualMatch[0] : 'HD';
            const sizeMatch = descStr.match(/💾\s*([0-9.]+\s*[GgMm][Bb])/i)
                || descStr.match(/Size:\s*([0-9.]+\s*[GgMm][Bb])/i)
                || descStr.match(/([0-9.]+\s*[GgMm][Bb])/i);
            const size = sizeMatch ? sizeMatch[1] : 'Unknown Size';
            const seedsMatch = descStr.match(/👥\s*([0-9]+)/i) || descStr.match(/S:\s*([0-9]+)/i);
            const seeds = seedsMatch ? seedsMatch[1] : '—';
            const hash = (s.infoHash || s.behaviorHints?.bingeGroup?.match(/[a-fA-F0-9]{40}/)?.[0] || '').toLowerCase();
            const magnet = hash ? magnetOf(hash, s.behaviorHints?.filename || cleanTitle) : '';
            const isCached = isResolverCached(s);
            const languages = streamLanguages(descStr);
            return {
                languages,
                quality,
                // Raw stream resolver name, kept unprefixed so the debrid marker stays at
                // the start where detection anchors. `type` below decorates it
                // for display and is not safe to attribute from.
                name: nameStr,
                // The stream resolver's own name already carries the provider marker (e.g. [TB⚡],
                // [RD⚡], [RD⬇️]). Lapsed services are dropped afterwards (candidates.js).
                // Prepend ⚡ only if genuinely cached; otherwise show download symbol. A ⚡ from a service whose flag
                // is not trusted (candidates.js: cacheFlagMeaningful) is not shown ([XX⚡] reads [XX]).
                type: (isCached ? '⚡ ' : (nameStr.includes('⬇️') ? '⬇️ ' : '')) + 'The stream resolver '
                    + (isCached ? nameStr : nameStr.replace(/^(\[\s*[A-Za-z]{2})⚡/, '$1')).split('\n')[0].trim(),
                size,
                seeds,
                peers: '—',
                hash,
                magnet,
                desc: descStr.split('\n')[0] || nameStr,
                url: s.url || null,
                cached: isCached
            };
    });
}

/**
 * The imdbId of a title, from the catalog: the item carrying this tmdbId, or (first time) the catalog's
 * read-through details, which fill it from the online catalog once. An imdbId passed as the id is used as is. Null when unknown.
 * Shared by the torrent search (the stream resolver) and the subtitle search (the subtitle source).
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
            const itemMediaType = mediaType || 'movie';
            const imdbId = tmdbId ? await imdbIdFor(tmdbId, itemMediaType) : null;

            // ── the stream resolver is the ONLY torrent source ────────────────────────────
            // VaultWares policy: every torrent/debrid lookup MUST go through
            // The stream resolver, which fans out to indexers + debrid on a rotating IP.
            // Talking to Torrentio / EZTV / YTS / the debrid service directly uses the
            // account's own IP and gets it banned. The old direct-indexer
            // fallbacks were removed for exactly this reason — do NOT re-add them.
            const cleanTitle = movieTitle.replace(/[.]/g, '').trim();

            if (!COMET_STREAM_BASE) {
                return { success: false, error: 'The stream resolver is not configured (COMET_STREAM_BASE). Streaming is disabled to protect the debrid account.' };
            }

            if (imdbId) {
                const streamType = itemMediaType === 'tv' || itemMediaType === 'series' ? 'series' : 'movie';
                const s = season || 1;
                const e = episode || 1;
                const idParam = (itemMediaType === 'tv' || itemMediaType === 'series') ? `${imdbId}:${s}:${e}` : imdbId;

                // an episode: also the packs the debrid service has cached (see client.js, RESOLVER_CACHED_PACKS_BASE); the
                // cached entries come first so one torrent listed by both keeps its cached link
                const [everyday, packs] = await Promise.all([
                    fetchResolverStreams(streamType, idParam, cleanTitle),
                    streamType === 'series' && RESOLVER_CACHED_PACKS_BASE
                        ? fetchResolverStreams(streamType, idParam, cleanTitle, RESOLVER_CACHED_PACKS_BASE).catch(() => null)
                        : null,
                ]);
                if (packs && packs.length) console.log(`[Resolver] cached packs request: ${packs.length} entries`);
                const resolverList = [...(packs || []), ...(everyday || [])];
                if (resolverList && resolverList.length > 0) {
                    // The stream resolver already flags cached streams (they carry a resolved
                    // url). No direct the debrid service instantAvailability call.
                    // One entry per torrent, no sync actions, no lapsed services; each tagged with how it fits the
                    // requested episode so the picker can prefer the episode itself over a season pack.
                    const isTv = streamType === 'series';
                    const torrents = filterAndDedupe(resolverList).map(t => ({
                        ...t,
                        fit: episodeFit(`${t.desc || ''} ${t.name || ''}`, isTv ? s : null, isTv ? e : null),
                    }));
                    console.log(`[Resolver] ${torrents.length} distinct candidates (from ${resolverList.length} entries)`);
                    if (torrents.length > 0) return { success: true, title: cleanTitle, torrents };
                }
                return { success: false, error: 'No streams found for this title.' };
            }

            return { success: false, error: 'No imdb_id available — cannot look for streams.' };
        } catch (e) {
            console.error('[Debrid] Search error:', e);
            return { success: false, error: e.message };
        }
    });
}

module.exports = { registerSearchHandlers, isResolverCached, imdbIdFor, magnetOf, PUBLIC_TRACKERS, streamLanguages };
