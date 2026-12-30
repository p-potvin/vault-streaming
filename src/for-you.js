// src/for-you.js — Discover's "For You" rows (iOS app, operator Thu 17 Dec 2026): horizontally scrolled rows built
// from what the device liked and disliked, in the spirit of vault-music's Listen Now (vault-raggae
// app/music/sections.py): "Because you liked X", "Because you like <actor>", "<director> fan", "Popular now, picked
// for you" and "Something different" (popular, outside the usual genres, never in the disliked ones).
//
// The device sends its own taste (its ratings, watched titles and watchlist are per device): `for-you:rows`
//   { language, liked: [{ mediaType, tmdbId, title, weight }], disliked: [{ mediaType, tmdbId, title }],
//     seen: ['movie:<catalog>', 'tv:<catalog>'], notForMe: [{ target, value }] }
// -> { success, rows: [{ id, kind, title, about?, items: [card] }] }. `about` is what the title names, for a link:
// { kind: 'person', id, name } or { kind: 'title', id, media_type, name, …its card }. A title is shown in one row at most, never one seen or
// disliked. Every row is ranked by taste (genres liked, people liked, genres disliked) with a lot of weight on
// popularity (votes) and recency. Reads go through the catalog (src/catalog.js); the details of a title are kept 6 h,
// a whole answer 10 min, and at most 12 liked / 6 disliked titles are read per answer.
//
// `notForMe` is what the asking device marked "not for me" (its own taste history, added by the server or the desktop
// app, not by the client): a title is never shown and counts as disliked even when it is also on the watchlist, a
// genre is left out of every row, a person gets no row. Marks of one device never touch another's rows.
//
// The taste shared between the apps (vault-raggae's `general` group: films, series, music, books, photos) then moves
// titles up or down inside the rows, removes what was marked "not for me" anywhere, and says why (`reasons` on a card).
// That is the PC's taste: it is asked only when `sharedTaste` is true, which the server and the desktop app set for the
// PC itself. Any other device gets its own order, and reasons from what it liked itself. `device` keeps the answers of
// two devices apart in the cache.
// The device's own taste still decides which rows there are. No answer in 2.5 s: the rows as they were before.

const DETAILS_TTL_MS = 6 * 3600 * 1000;
const ANSWER_TTL_MS = 10 * 60 * 1000;
const LATE_ANSWER_TTL_MS = 60 * 1000;
const SOURCE_TIMEOUT_MS = 12000;
const MAX_LIKED = 12;
const MAX_DISLIKED = 6;
const ROW_SIZE = 16;
const SHARED_WEIGHT = 0.35;       // as much as popularity, the heaviest of scoreCard's parts

const detailsCache = new Map();   // "movie:123|fr-CA" -> { at, data }
const answerCache = new Map();    // input key -> { at, rows }

const T = {
    because: (fr, x) => fr ? `Parce que vous avez aimé ${x}` : `Because you liked ${x}`,
    actor: (fr, x) => fr ? `Parce que vous aimez ${x}` : `Because you like ${x}`,
    director: (fr, x) => fr ? `Pour l'amateur de ${x} que vous êtes` : `You might like these: you're a ${x} fan`,
    popular: (fr) => fr ? 'Populaire en ce moment, choisi pour vous' : 'Popular now, picked for you',
    different: (fr) => fr ? 'Pour changer un peu' : 'Something different',
};

const keyOf = (mediaType, id) => `${mediaType === 'tv' ? 'tv' : 'movie'}:${id}`;
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const genreList = (card) => String(card && card.genres || '').split(',').map(g => g.trim().toLowerCase()).filter(Boolean);
// a card in another language keeps the catalog's English names beside its own
const genreNames = (card) => [...genreList(card), ...genreList({ genres: card && card.catalog_genres })];

function cleanRefs(list, max) {
    const out = [];
    const seen = new Set();
    for (const r of Array.isArray(list) ? list : []) {
        if (!r || !/^\d+$/.test(String(r.tmdbId))) continue;
        const k = keyOf(r.mediaType, r.tmdbId);
        if (seen.has(k)) continue;
        seen.add(k);
        out.push({ mediaType: r.mediaType === 'tv' ? 'tv' : 'movie', tmdbId: Number(r.tmdbId),
            title: String(r.title || '').slice(0, 200), weight: Math.max(0.1, Math.min(3, num(r.weight) || 1)) });
    }
    return out.sort((a, b) => b.weight - a.weight).slice(0, max);
}

/** The device's "not for me" marks: titles (as disliked refs, newest first), genres and people, lower case. */
function cleanMarks(list) {
    const out = { titles: [], genres: new Set(), people: new Set() };
    for (const m of Array.isArray(list) ? list.slice(0, 2000) : []) {
        const value = String(m && m.value || '').trim();
        const title = /^(movie|tv):(\d+)$/.exec(value);
        if (!m || !value) continue;
        if (m.target === 'item') { if (title) out.titles.push({ mediaType: title[1], tmdbId: Number(title[2]), weight: 3 }); }
        else if (m.target === 'genre' || m.target === 'category') out.genres.add(value.toLowerCase());
        else if (m.target === 'person' || m.target === 'performer') out.people.add(value.toLowerCase());
    }
    return out;
}

/** The people of a title: actors with their billing order, directors (films) and creators / directors (series). */
function peopleOf(details) {
    const credits = details && details.credits;
    const cast = (credits && Array.isArray(credits.cast) ? credits.cast : [])
        .filter(p => p && p.id && p.name).slice(0, 6)
        .map((p, i) => ({ id: p.id, name: p.name, order: Number.isInteger(p.order) ? p.order : i }));
    const crew = credits && Array.isArray(credits.crew) ? credits.crew : [];
    const directors = crew.filter(p => p && p.id && p.name && (/^director$/i.test(p.job || '')
        || (Array.isArray(p.jobs) && p.jobs.some(j => /^director$/i.test(j.job || '')))))
        .slice(0, 2).map(p => ({ id: p.id, name: p.name }));
    const creators = (Array.isArray(details && details.created_by) ? details.created_by : [])
        .filter(p => p && p.id && p.name).slice(0, 2).map(p => ({ id: p.id, name: p.name }));
    return { cast, directors: directors.length ? directors : creators };
}

/** Taste from the liked and disliked titles' details: genre weights, people scores, anti-genres. */
function buildProfile(likedDetails, dislikedDetails) {
    const genres = new Map();
    const anti = new Map();
    const actors = new Map();
    const directors = new Map();
    const add = (m, k, v, extra) => {
        const cur = m.get(k) || { score: 0, ...extra };
        cur.score += v;
        m.set(k, cur);
    };
    for (const { ref, details } of likedDetails) {
        for (const g of (details.genres || [])) if (g && g.name) add(genres, g.name.toLowerCase(), ref.weight);
        const { cast, directors: dirs } = peopleOf(details);
        for (const p of cast) add(actors, p.id, ref.weight / (1 + p.order * 0.35), { name: p.name, from: [] });
        for (const p of dirs) add(directors, p.id, ref.weight * 1.5, { name: p.name, from: [] });
        for (const p of cast) actors.get(p.id).from.push(ref.title);
        for (const p of dirs) directors.get(p.id).from.push(ref.title);
    }
    for (const { details } of dislikedDetails) {
        for (const g of (details.genres || [])) if (g && g.name) add(anti, g.name.toLowerCase(), 1);
        const { cast, directors: dirs } = peopleOf(details);
        for (const p of cast) if (actors.has(p.id)) actors.get(p.id).score -= 0.8;
        for (const p of dirs) if (directors.has(p.id)) directors.get(p.id).score -= 1.5;
    }
    // a genre disliked as often as liked is not a taste
    for (const [g, n] of anti) if (genres.has(g)) genres.get(g).score -= n * 0.5;
    const maxGenre = Math.max(1, ...[...genres.values()].map(v => v.score));
    return { genres, anti, actors, directors, maxGenre };
}

/** The liked title a row is named after, with enough of its card to open its page. */
function aboutTitle(ref, details) {
    const d = details || {};
    const date = String(d.release_date || d.first_air_date || '');
    return { kind: 'title', id: ref.tmdbId, media_type: ref.mediaType, name: ref.title,
        poster: d.poster || null, year: date.slice(0, 4) || null, rating: d.vote_average ? Number(d.vote_average).toFixed(1) : null,
        genres: (d.genres || []).map(g => g && g.name).filter(Boolean).join(', '), overview: d.overview || '' };
}

/** Taste, popularity and recency: the order of a row's titles. */
function scoreCard(card, profile, nowYear) {
    const gs = genreList(card);
    const affinity = gs.reduce((s, g) => s + Math.max(0, (profile.genres.get(g) || { score: 0 }).score), 0) / profile.maxGenre;
    const antiHits = gs.filter(g => profile.anti.has(g) && !((profile.genres.get(g) || { score: 0 }).score > 0)).length;
    const popularity = Math.min(1, Math.log10(num(card.votes) + 1) / 6);           // 1M votes -> 1
    const year = parseInt(card.year, 10);
    const age = Number.isFinite(year) ? Math.max(0, nowYear - year) : 30;
    const recency = Math.max(0, 1 - age / 15);
    const rating = Math.min(1, num(card.rating) / 10);
    return 0.35 * popularity + 0.25 * recency + 0.25 * Math.min(1, affinity) + 0.15 * rating - 0.6 * antiHits;
}

/** The three values that speak most for a title. One value can be both liked and avoided: what counts is the balance. */
function speaksFor(reasons) {
    const byValue = new Map();
    for (const x of Array.isArray(reasons) ? reasons : []) {
        if (!x) continue;
        const k = `${x.field}|${x.value}`;
        const sum = byValue.get(k) || { field: x.field, value: x.value, app: x.app, weight: 0, best: 0 };
        sum.weight += num(x.weight);
        if (num(x.weight) > sum.best) { sum.best = num(x.weight); sum.app = x.app; }
        byValue.set(k, sum);
    }
    return [...byValue.values()].filter(x => x.weight > 0).sort((a, b) => b.weight - a.weight).slice(0, 3)
        .map(({ field, value, app }) => ({ field, value, app }));
}

/** The shared taste's opinion of every card: Map key -> { rank 0..1, filtered, reasons }. Empty without an answer. */
async function sharedTaste(cards, score) {
    const byKey = new Map();
    for (const c of cards) if (c && c.id != null) byKey.set(keyOf(c.media_type, c.id), c);
    const out = new Map();
    if (!byKey.size || !score) return out;
    const candidates = [...byKey].slice(0, 500).map(([id, c]) => {
        const year = parseInt(c.year, 10);
        return { id, kind: c.media_type === 'tv' ? 'tv' : 'movie', ...(Number.isFinite(year) ? { year } : {}),
            genres: String(c.catalog_genres || c.genres || '').split(',').map(g => g.trim()).filter(Boolean) };
    });
    const results = await Promise.resolve(score(candidates)).catch(() => null);
    const known = (Array.isArray(results) ? results : []).filter(r => r && byKey.has(r.id));
    const open = known.filter(r => !r.filtered).map(r => num(r.score));
    const low = Math.min(...open), span = Math.max(...open) - low;
    for (const r of known) {
        out.set(r.id, {
            filtered: !!r.filtered, rank: span > 0 ? (num(r.score) - low) / span : 0.5,   // scores only compare within an answer
            reasons: speaksFor(r.reasons),
        });
    }
    return out;
}

/** Reasons from the device's own taste: the genres it likes most among the card's, by their English names. */
function ownReasons(card, profile) {
    const shown = genreList(card);
    const english = String(card.catalog_genres || card.genres || '').split(',').map(g => g.trim()).filter(Boolean);
    const liking = (g) => (profile.genres.get(String(g).toLowerCase()) || { score: 0 }).score;
    return english
        .map((value, i) => ({ value, score: Math.max(liking(value), shown.length === english.length ? liking(shown[i]) : 0) }))
        .filter(x => x.score > 0).sort((a, b) => b.score - a.score).slice(0, 2)
        .map(({ value }) => ({ field: 'genre', value, app: 'vault-streaming' }));
}

function pickRow(cards, { profile, used, blocked, nowYear, shared = new Map(), refusedGenres = new Set(), own = false, keepOutsideTaste = true, minScore = -Infinity }) {
    const out = [];
    const ranked = (cards || [])
        .filter(c => c && c.id != null && c.poster && !/placeholder/i.test(String(c.poster)))
        .filter(c => !refusedGenres.size || !genreNames(c).some(g => refusedGenres.has(g)))
        .map(c => ({ c, s: scoreCard(c, profile, nowYear) }))
        .filter(x => x.s > minScore && (keepOutsideTaste || x.s > 0))
        .map(x => ({ ...x, taste: shared.get(keyOf(x.c.media_type, x.c.id)) }))
        .filter(x => !(x.taste && x.taste.filtered))
        .map(x => (x.taste ? { ...x, s: x.s + SHARED_WEIGHT * x.taste.rank } : x))
        .sort((a, b) => b.s - a.s);
    for (const { c, taste } of ranked) {
        const k = keyOf(c.media_type, c.id);
        const imdbKey = c.imdb_id ? `imdb:${c.imdb_id}` : null;
        if (used.has(k) || blocked.has(k) || (imdbKey && used.has(imdbKey))) continue;
        used.add(k);
        if (imdbKey) used.add(imdbKey);
        const reasons = own ? ownReasons(c, profile) : (taste ? taste.reasons : []);
        out.push(reasons.length ? { ...c, reasons } : c);
        if (out.length >= ROW_SIZE) break;
    }
    return out;
}

/**
 * The rows. `deps` (tests give their own): details(mediaType, tmdbId, language) -> details | null,
 * similar({ mediaType, tmdbId, language }) -> [card], person({ id, role, language }) -> [card],
 * popular(mediaType, language) -> [card], score(candidates) -> the shared taste's results | null.
 */
async function forYouRows(input = {}, deps = defaultDeps(), { sourceTimeoutMs = SOURCE_TIMEOUT_MS } = {}) {
    const language = typeof input.language === 'string' ? input.language : 'en-US';
    const fr = /^fr/i.test(language);
    const refused = cleanMarks(input.notForMe);
    const refusedKeys = new Set(refused.titles.map(r => keyOf(r.mediaType, r.tmdbId)));
    const liked = cleanRefs((Array.isArray(input.liked) ? input.liked : [])
        .filter(r => r && !refusedKeys.has(keyOf(r.mediaType, r.tmdbId))), MAX_LIKED);
    // the refused titles first: they say more than a low rating
    const disliked = cleanRefs([...refused.titles, ...(Array.isArray(input.disliked) ? input.disliked : [])], MAX_DISLIKED);
    const seen = new Set((Array.isArray(input.seen) ? input.seen : []).map(String).slice(0, 2000));

    const withShared = input.sharedTaste === true;
    const cacheKey = JSON.stringify([String(input.device || ''), withShared, language, liked.map(r => [keyOf(r.mediaType, r.tmdbId), r.weight]),
        disliked.map(r => keyOf(r.mediaType, r.tmdbId)), [...seen].sort(),
        [...refusedKeys].sort(), [...refused.genres].sort(), [...refused.people].sort()]);
    const cached = answerCache.get(cacheKey);
    if (cached && Date.now() - cached.at < cached.ttl) return { success: true, rows: cached.rows, cached: true };

    const readAll = async (refs) => {
        const out = [];
        for (const ref of refs) {            // one at a time: a cold catalog reads the online catalog once per title
            const d = await deps.details(ref.mediaType, ref.tmdbId, language).catch(() => null);
            if (d) out.push({ ref, details: d });
        }
        return out;
    };
    const likedDetails = await readAll(liked);
    const dislikedDetails = await readAll(disliked);
    // a title only known by its rating is sent without a name: its row is named after it all the same
    for (const { ref, details } of likedDetails) if (!ref.title) ref.title = String(details.title || details.name || '');
    const profile = buildProfile(likedDetails, dislikedDetails);

    const blocked = new Set([...seen, ...refusedKeys, ...disliked.map(r => keyOf(r.mediaType, r.tmdbId)),
        ...liked.map(r => keyOf(r.mediaType, r.tmdbId))]);
    const used = new Set();
    const nowYear = new Date().getFullYear();
    const top = (m, n) => [...m.entries()].filter(([, v]) => v.score > 0.6 && !refused.people.has(String(v.name).toLowerCase())).sort((a, b) => b[1].score - a[1].score).slice(0, n);

    // every row's titles first, so the shared taste is asked about all of them at once
    // "Because you liked X": the two titles liked most; a director (a stronger signal than an actor), then actors
    // A busy gateway can take half a minute over one of them: that row is left out this time, and the answer is only
    // kept a minute (the gateway has the late one ready by then).
    let late = false;
    const inTime = (cards, id, kind, title, about) => {
        let timer;
        const limit = new Promise((resolve) => { timer = setTimeout(() => { late = true; resolve([]); }, sourceTimeoutMs); });
        return Promise.race([cards.catch(() => []), limit]).then((got) => { clearTimeout(timer); return { id, kind, title, about, cards: got || [] }; });
    };
    const reads = [];
    const read = (id, kind, title, cards, about) => { reads.push(inTime(cards, id, kind, title, about)); };
    for (const ref of liked.filter(r => r.title).slice(0, 2)) {
        read(`because:${keyOf(ref.mediaType, ref.tmdbId)}`, 'because', T.because(fr, ref.title),
            deps.similar({ mediaType: ref.mediaType, tmdbId: ref.tmdbId, language }),
            aboutTitle(ref, (likedDetails.find(d => d.ref === ref) || {}).details));
    }
    for (const [id, p] of top(profile.directors, 1)) {
        read(`director:${id}`, 'director', T.director(fr, p.name), deps.person({ id, role: 'director', language }),
            { kind: 'person', id, name: p.name });
    }
    for (const [id, p] of top(profile.actors, 2)) {
        read(`actor:${id}`, 'actor', T.actor(fr, p.name), deps.person({ id, role: 'cast', language }),
            { kind: 'person', id, name: p.name });
    }
    const [popularFilms, popularSeries, ...sources] = await Promise.all([
        inTime(deps.popular('movie', language)), inTime(deps.popular('tv', language)), ...reads]);
    const popular = [...popularFilms.cards, ...popularSeries.cards];

    const shared = await sharedTaste([...sources.flatMap(s => s.cards || []), ...popular], withShared ? deps.score : null);
    const ctx = { profile, used, blocked, nowYear, shared, refusedGenres: refused.genres, own: !withShared };
    const rows = [];
    const push = (id, kind, title, items, about) => { if (items.length >= 4) rows.push({ id, kind, title, ...(about ? { about } : {}), items }); };
    for (const s of sources) push(s.id, s.kind, s.title, pickRow(s.cards, ctx), s.about);

    // picked for you: in a liked genre (anything popular when nothing is liked yet)
    const liking = (c) => genreList(c).some(g => (profile.genres.get(g) || { score: 0 }).score > 0);
    push('popular', 'popular', T.popular(fr), pickRow(profile.genres.size ? popular.filter(liking) : popular, { ...ctx, minScore: 0.25 }));
    // the anti-taste row: popular titles in none of the liked genres and none of the disliked ones
    if (profile.genres.size) {
        const outside = popular.filter(c => !genreList(c).some(g => profile.genres.has(g) || profile.anti.has(g)));
        push('different', 'different', T.different(fr), pickRow(outside, ctx));
    }

    answerCache.set(cacheKey, { at: Date.now(), ttl: late ? LATE_ANSWER_TTL_MS : ANSWER_TTL_MS, rows });
    if (answerCache.size > 50) answerCache.delete(answerCache.keys().next().value);
    return { success: true, rows };
}

function defaultDeps() {
    const catalog = require('./catalog');
    return {
        score: (candidates) => require('./raggae').tasteScore(candidates),
        details: async (mediaType, tmdbId, language) => {
            const k = `${keyOf(mediaType, tmdbId)}|${language}`;
            const hit = detailsCache.get(k);
            if (hit && Date.now() - hit.at < DETAILS_TTL_MS) return hit.data;
            const res = await catalog.readThroughDetails(String(tmdbId), mediaType, language);
            const data = res && res.success ? res.data : null;
            if (data) detailsCache.set(k, { at: Date.now(), data });
            return data;
        },
        similar: (p) => catalog.similarCards({ ...p, tmdbId: String(p.tmdbId) }),
        person: async ({ id, role, language }) => {
            const r = await catalog._internals.personCredits({ id, role, language, limit: 60 });
            return (r && r.results) || [];
        },
        popular: async (mediaType, language) => {
            const r = await catalog._internals.trendingFromCatalog(1, language);
            const all = (r && r.results) || [];
            return all.filter(c => (c.media_type === 'tv' ? 'tv' : 'movie') === mediaType);
        },
    };
}

/** `sharedTaste()`: whether this is the PC itself. `notForMe()`: the marks of whoever asks, when the caller has not put them in `input` (web/server.js does, per device). */
function registerForYouHandlers(ipcMain, { notForMe = () => [], sharedTaste = () => false } = {}) {
    ipcMain.handle('for-you:rows', async (_e, input) => {
        try {
            const asked = input || {};
            return await forYouRows({ ...asked, notForMe: asked.notForMe || notForMe(),
                sharedTaste: asked.sharedTaste === true || sharedTaste() === true });
        } catch (err) {
            console.error('[for-you] rows failed:', err.message);
            return { success: false, error: err.message, rows: [] };
        }
    });
}

module.exports = { registerForYouHandlers, forYouRows, _internals: { buildProfile, scoreCard, pickRow, peopleOf, cleanRefs, answerCache } };
