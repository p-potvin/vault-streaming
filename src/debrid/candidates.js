// src/debrid/candidates.js — turns the stream resolver's raw stream list into the candidates worth showing and trying.
//
// The stream resolver returns one entry per (torrent × debrid service) plus plain torrents it could not hand to any service and a
// "Sync debrid account library" action per service. Measured on Game of Thrones S01E01 (Wed 18 Nov 2026): 71
// entries, but only 24 distinct torrents, and the retry loop spent its 5 attempts on link-less torrents and the same
// hash twice. This module removes what can never play and keeps one entry per torrent.
const { detectDebridProvider } = require('../telemetry/debrid-stats');

// Debrid services that are always left out (Thu 19 Nov 2026: the debrid service is not paid for). A service whose subscription
// lapsed is also found in each answer: the stream resolver then lists a "[❌] <service>" entry ("No active subscription"), see
// lapsedProviders. The second debrid service used to be hardcoded here; it is now used again as soon as the stream resolver stops reporting it lapsed.
const INACTIVE_PROVIDERS = new Set(['torbox']);

/**
 * Whether a service's ⚡ means anything. Every service's ⚡ counts, the debrid service's included. v2.21.3 (Sat 12 Dec 2026)
 * treated every [RD⚡] as uncached: the releases the debrid service did have then lost their place at the head of the play
 * queue, the 8 tries went to releases it did not have (each answered with the stream resolver's "downloading" video) and playback
 * fell through to the backup debrid, which has far fewer of them (Mon 14 Dec 2026). A false ⚡ is still caught where it
 * matters: stream.js probes every link's size and moves on from a placeholder. Add a service here only if its ⚡ is
 * shown to be wrong for most entries again.
 */
const NO_CACHE_SIGNAL = new Set();
function cacheFlagMeaningful(provider) {
    return !NO_CACHE_SIGNAL.has(provider);
}

/** The stream resolver's "🔄 the stream resolver Sync — Sync debrid account library now." action. It has a url, but it is not a stream. */
function isSyncEntry(t) {
    const text = `${t.name || ''} ${t.desc || ''}`;
    return /🔄/.test(t.name || '') || /sync debrid account library/i.test(text);
}

/** The stream resolver's "[❌] alldebrid — No active subscription" entry: a service error, not a stream. */
function isErrorEntry(t) {
    return /^\s*\[\s*❌/.test(t.name || '');
}

/** The services the stream resolver reports lapsed in this answer ("[❌] alldebrid"), by detectDebridProvider name. */
function lapsedProviders(list) {
    const out = new Set();
    for (const t of list || []) {
        if (!t || !isErrorEntry(t)) continue;
        const p = detectDebridProvider(String(t.name || '').replace(/^\s*\[\s*❌\s*\]\s*/, ''));
        if (p && p !== 'unknown' && p !== 'torrent') out.add(p);
    }
    return out;
}

// Higher wins when two entries carry the same torrent: a cached link, then any link, then a bare magnet.
function preference(t) {
    return (t.url && t.cached ? 4 : 0) + (t.url ? 2 : 0) + (t.provider === 'realdebrid' ? 1 : 0);
}

/**
 * Drop sync actions, service errors and inactive services, then keep one entry per torrent (by info hash; by name +
 * size when the stream resolver gave no hash). Order is preserved by first appearance. When another service also has a link for the
 * same torrent, the kept entry carries it as `alt`: the debrid service refuses many releases (copyright block, Sat 12 Dec
 * 2026: every well-seeded release of tt8404614) that the second debrid service may still serve, and stream-flow.js tries `alt` then.
 */
function filterAndDedupe(list) {
    const lapsed = lapsedProviders(list);
    const byKey = new Map();
    const linked = new Map();   // key -> every entry with a link, any service
    for (const raw of list || []) {
        if (!raw) continue;
        const t = { ...raw, provider: raw.provider || detectDebridProvider(raw.name) };
        if (t.cached && !cacheFlagMeaningful(t.provider)) t.cached = false;
        if (isSyncEntry(t) || isErrorEntry(t)) continue;
        if (INACTIVE_PROVIDERS.has(t.provider) || lapsed.has(t.provider)) continue;
        const key = t.hash ? `h:${t.hash.toLowerCase()}` : `n:${(t.desc || t.name || '').toLowerCase()}|${t.size || ''}`;
        if (t.url) linked.set(key, [...(linked.get(key) || []), t]);
        const prev = byKey.get(key);
        if (!prev || preference(t) > preference(prev)) byKey.set(key, t);
    }
    const out = [];
    for (const [key, t] of byKey) {
        const alt = (linked.get(key) || []).filter(o => o.provider !== t.provider)
            .sort((a, b) => preference(b) - preference(a))[0];
        out.push(alt ? { ...t, alt: { url: alt.url, name: alt.name, cached: !!alt.cached, provider: alt.provider } } : t);
    }
    return out;
}

/**
 * How a release relates to the requested episode:
 *   'exact'   — that one episode (S01E01, S01 E01, 1x01, S01EP01)
 *   'pack'    — a range or a whole season that contains it (S01E01-10, S01EP(01-10), S01, Season 1, Complete)
 *   'other'   — clearly a different episode or season
 *   'unknown' — no episode marker at all
 * Films (season == null) are always 'exact'.
 */
function episodeFit(text, season, episode) {
    if (season == null) return 'exact';
    const s = Number(season);
    const e = Number(episode || 1);
    const str = String(text || '');

    // S01E01, S1E01, S01 E01, S01.E01, S01EP01, S01EP(01-10), S01E01-E05, S01E01-02, S01 E01-10, and chained
    // multi-episode files S01E01E02(E03…) (the range end must not run into a resolution: "S01E01-1080p" is one episode)
    const m = str.match(/\bS(\d{1,2})[ ._-]?EP?\(?(\d{1,3})(?:\s*-\s*(?:EP?)?(\d{1,3})(?![\dp])|((?:E\d{1,3})+))?\)?/i)
        || str.match(/\b(\d{1,2})x(\d{1,3})(?:-(\d{1,3}))?\b/i);
    if (m) {
        const ms = Number(m[1]);
        const from = Number(m[2]);
        const chained = m[4] ? m[4].match(/\d{1,3}/g) : null;
        const to = m[3] ? Number(m[3]) : (chained ? Number(chained[chained.length - 1]) : from);
        if (ms !== s) return 'other';
        if (e < from || e > to) return 'other';
        return to > from ? 'pack' : 'exact';
    }
    // Several seasons: S01-S08, S01-08, Seasons 1-8, Saisons 1 à 8
    const range = str.match(/\bS(\d{1,2})\s*-\s*S?(\d{1,2})\b/i)
        || str.match(/\b(?:seasons?|saisons?)[ ._-]?(\d{1,2})\s*(?:-|to|à|a)\s*(\d{1,2})\b/i);
    if (range) return s >= Number(range[1]) && s <= Number(range[2]) ? 'pack' : 'other';
    // A season with no episode: S01, Season 1, Saison 1
    const sm = str.match(/\bS(\d{1,2})\b/i) || str.match(/\b(?:season|saison)[ ._-]?(\d{1,2})\b/i);
    if (sm) return Number(sm[1]) === s ? 'pack' : 'other';
    if (/\b(complete|integrale|intégrale)\b/i.test(str)) return 'pack';
    return 'unknown';
}

module.exports = { INACTIVE_PROVIDERS, cacheFlagMeaningful, isSyncEntry, isErrorEntry, lapsedProviders, filterAndDedupe, episodeFit };
