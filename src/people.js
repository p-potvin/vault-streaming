// src/people.js — people pages: a person with their whole body of work, everyone who made a title, people search, and
// the newest titles from the people the viewer follows, the episodes a person was in. All of it from vault-raggae's cast catalog; the online catalog is asked
// once per person, only for the biography and dates the catalog does not hold yet.
//
// The renderer side is js/people.js (person page, People tab) and js/streaming/title-page.js (a title's cast rail).

const raggae = require('./raggae');

const CREDITS_PAGE = 500;          // the gateway's own maximum per request
const CREDITS_MAX = 2000;          // a talk-show host has thousands of guest spots: stop there
const LOCALIZE_MAX = 60;           // titles looked up in the viewer's language per page (one gateway read each, cached)
const PERSON_TTL_MS = 6 * 60 * 60 * 1000;
const FOLLOWED_MAX = 60;           // people read for "new from people you follow"
const CACHE_MAX = 300;

const catalog = () => require('./catalog');   // required late: src/catalog.js is loaded by the same callers

// ── roles ────────────────────────────────────────────────────────────────────
const SELF_RE = /^(self|himself|herself|themselves|themself)\b/i;

/** The body-of-work group a credit belongs to. */
function roleOf(credit) {
    const c = credit || {};
    if (c.kind === 'cast' || c.kind === 'guest') return SELF_RE.test(String(c.character || '').trim()) ? 'self' : 'acting';
    const job = String(c.job || '');
    const dep = String(c.department || '');
    if (/^(co-)?director$|^series director$/i.test(job)) return 'directing';
    if (/^(co-)?creator$/i.test(job)) return 'creating';
    if (/writing/i.test(dep) || /\b(writer|screenplay|story|teleplay|novel|characters|author)\b/i.test(job)) return 'writing';
    if (/producer/i.test(job)) return 'producing';
    if (/composer|original music/i.test(job)) return 'music';
    if (/director of photography|cinematograph/i.test(job)) return 'camera';
    if (/^(co-)?editor$|film editor/i.test(job)) return 'editing';
    return 'crew';
}

/** Credits merged by title, newest first (undated ones, usually announced titles, before everything else):
 *  [{ catalog_id, category, title, year, poster_url, roles: [{ role, detail, episodes, guest }] }]. */
function mergeCredits(credits) {
    const byTitle = new Map();
    for (const c of credits || []) {
        if (!c || !c.catalog_id || (c.category !== 'movie' && c.category !== 'tv')) continue;
        let work = byTitle.get(c.catalog_id);
        if (!work) {
            work = { catalog_id: c.catalog_id, category: c.category, title: c.title, year: c.year || null, poster_url: c.poster_url || null, roles: [] };
            byTitle.set(c.catalog_id, work);
        }
        const role = roleOf(c);
        const detail = c.kind === 'cast' || c.kind === 'guest' ? (c.character || null) : (c.job || null);
        const same = work.roles.find(r => r.role === role && (r.detail || '') === (detail || ''));
        if (same) { same.episodes = Math.max(same.episodes || 0, c.episode_count || 0) || null; continue; }
        work.roles.push({ role, detail, episodes: c.episode_count || null, guest: c.kind === 'guest', order: c.billing_order ?? null });
    }
    return [...byTitle.values()].sort((a, b) => (b.year || 9999) - (a.year || 9999) || String(a.title).localeCompare(String(b.title)));
}

// ── small cache ──────────────────────────────────────────────────────────────
const cache = new Map();   // key -> { at, value }

async function cached(key, ttlMs, make) {
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < ttlMs) return hit.value;
    const value = await make();
    if (value) {
        cache.delete(key);
        cache.set(key, { at: Date.now(), value });
        if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
    }
    return value;
}

// ── one person ───────────────────────────────────────────────────────────────
const catalogIdOf = (person) => {
    const m = /^tmdb:(\d+)$/.exec(String((person && person.person_id) || ''));
    return m ? m[1] : ((person && person.xrefs && person.xrefs.tmdb) || null);
};

/** Biography and dates from the online catalog (one request, kept): in the viewer's language, the English biography when that one
 *  is empty. null when the online catalog did not answer. */
async function catalogPerson(id, language) {
    if (!id) return null;
    const { fetchWithTimeout, catalogHeaders } = catalog()._internals;
    return cached(`catalog|${id}|${language}`, PERSON_TTL_MS, async () => {
        try {
            const res = await fetchWithTimeout(`https://api.themoviedb.org/3/person/${id}?language=${encodeURIComponent(language)}&append_to_response=translations`,
                { headers: catalogHeaders() }, 8000);
            if (!res.ok) return null;
            const p = await res.json();
            const english = (((p.translations && p.translations.translations) || []).find(t => t.iso_639_1 === 'en') || {}).data;
            return {
                biography: p.biography || (english && english.biography) || null,
                birthday: p.birthday || null, deathday: p.deathday || null, place_of_birth: p.place_of_birth || null,
                profile: p.profile_path ? `https://image.tmdb.org/t/p/h632${p.profile_path}` : null,
            };
        } catch (e) {
            console.warn('[people] person lookup failed:', e.message);
            return null;
        }
    });
}

/** The person with every credit the catalog holds (paged). */
async function fullPerson(personId) {
    return cached(`person|${personId}`, PERSON_TTL_MS, async () => {
        const first = await raggae.castPerson(personId, { credits: CREDITS_PAGE });
        if (!first) return null;
        const credits = [...(first.credits || [])];
        const total = Math.min(first.credits_total || 0, CREDITS_MAX);
        while (credits.length < total) {
            const next = await raggae.castPerson(personId, { credits: CREDITS_PAGE, offset: credits.length });
            if (!next || !Array.isArray(next.credits) || !next.credits.length) break;
            credits.push(...next.credits);
        }
        return { ...first, credits };
    });
}

/** A person as the renderer lists them. */
function personCard(p) {
    return {
        id: p.person_id, name: p.name, photo: p.profile_url || null,
        department: p.known_for_department || p.department || null,
        titles: p.title_count || null,
    };
}

/** Works as cards (rating, votes, overview from the catalog items; the credit's own title, year and poster when the
 *  gateway has no item), the best known ones in the viewer's language. */
async function workCards(works, language) {
    const { catalogToCard, localizeCards } = catalog()._internals;
    const items = await raggae.getItems(works.map(w => w.catalog_id));
    const byId = new Map((items || []).map(it => [it.catalog_id, it]));
    const cards = works.map(w => ({ ...catalogToCard(byId.get(w.catalog_id) || w, language), roles: w.roles }));
    const known = [...cards].sort((a, b) => (b.votes || 0) - (a.votes || 0)).slice(0, LOCALIZE_MAX);
    const localized = await localizeCards(known, language);
    const swap = new Map(known.map((c, i) => [c, localized[i]]));
    return cards.map(c => swap.get(c) || c);
}

/**
 * A person page: { success, person: { id, name, photo, department, professions, birthday, deathday, birthYear,
 * deathYear, placeOfBirth, biography, imdbId, tmdbId }, works: [card + roles] }, works newest first. The person by id
 * ("tmdb:N" or the bare number), else the best match for `name`.
 */
async function personPage({ id, name, language = 'en-US' } = {}) {
    let personId = id ? (/^\d+$/.test(String(id)) ? `tmdb:${id}` : String(id)) : null;
    let person = personId ? await fullPerson(personId) : null;
    if (!person && name) {
        const hit = (await raggae.castSearch(name, { limit: 1 }))[0];
        if (hit) { personId = hit.person_id; person = await fullPerson(personId); }
    }
    if (!person) return { success: false, error: raggae.isOffline() ? 'catalog unavailable' : 'person not found' };

    const tmdbId = catalogIdOf(person);
    const needsMore = !person.biography || !/^en/i.test(language) || !person.birthday;
    const [works, extra] = await Promise.all([
        workCards(mergeCredits(person.credits), language),
        needsMore ? catalogPerson(tmdbId, language) : null,
    ]);
    const x = extra || {};
    return {
        success: true,
        person: {
            id: person.person_id, name: person.name, photo: person.profile_url || x.profile || null,
            department: person.known_for_department || null,
            professions: String(person.professions || '').split(',').map(s => s.trim()).filter(Boolean),
            birthday: person.birthday || x.birthday || null, deathday: person.deathday || x.deathday || null,
            birthYear: person.birth_year || null, deathYear: person.death_year || null,
            placeOfBirth: person.place_of_birth || x.place_of_birth || null,
            biography: x.biography || person.biography || null,
            imdbId: (person.xrefs && person.xrefs.imdb) || null, tmdbId,
        },
        works,
    };
}

// ── the episodes a person was in ─────────────────────────────────────────────
const CREDITS_PER_SERIES = 8;      // a person's roles and jobs on one series read from the online catalog (one request each, kept)

/** One JSON answer of the online catalog, kept for hours; null when it did not answer. */
function catalogJson(path) {
    const { fetchWithTimeout, catalogHeaders } = catalog()._internals;
    return cached(`catalog|${path}`, PERSON_TTL_MS, async () => {
        try {
            const res = await fetchWithTimeout(`https://api.themoviedb.org/3${path}`, { headers: catalogHeaders() }, 8000);
            return res.ok ? await res.json() : null;
        } catch (e) {
            console.warn('[people] credit lookup failed:', e.message);
            return null;
        }
    });
}

/**
 * The episodes of one series a person was in: { success, seasons: [{ season, every, parts, episodes: [{ episode, name,
 * air_date, still_path, parts }] }], total }. `every` is a season they belong to the main cast of: all its episodes, which the
 * renderer lists from the season itself. Guest episodes come from the cast catalog; the online catalog adds the seasons of the
 * main cast, which the cast catalog only counts. `parts` are characters and jobs. `total`: the episodes the catalog counts.
 */
async function personEpisodes({ id, catalogId, seriesId, language = 'en-US' } = {}) {
    const personId = /^\d+$/.test(String(id || '')) ? `tmdb:${id}` : String(id || '');
    if (!personId || !(catalogId || seriesId)) return { success: false, error: 'person and series needed' };
    const [person, item] = await Promise.all([fullPerson(personId), catalog().findCatalogItem(catalogId || seriesId, 'tv', false)]);
    const cid = catalogId || (item && item.catalog_id);
    const seasons = new Map();
    const seasonOf = (n) => {
        if (!seasons.has(n)) seasons.set(n, { season: n, every: false, parts: new Set(), episodes: new Map() });
        return seasons.get(n);
    };
    const addEpisode = (season, episode, part, facts) => {
        if (season == null || episode == null) return;
        const s = seasonOf(Number(season));
        const had = s.episodes.get(Number(episode)) || { episode: Number(episode), name: null, air_date: null, still_path: null, parts: new Set() };
        if (part) had.parts.add(part);
        if (facts) Object.assign(had, { name: facts.name || had.name, air_date: facts.air_date || had.air_date, still_path: facts.still_path || had.still_path });
        s.episodes.set(Number(episode), had);
    };

    let total = 0;
    for (const c of (person && person.credits) || []) {
        if (c.catalog_id !== cid) continue;
        total = Math.max(total, c.episode_count || 0);
        for (const [season, episode] of c.episodes || []) addEpisode(season, episode, c.character || c.job || null);
    }

    const tmdbPerson = catalogIdOf(person || { person_id: personId });
    const tmdbSeries = Number((item && item.external_ids && item.external_ids.tmdb) || (/^\d+$/.test(String(seriesId || '')) ? seriesId : 0));
    if (tmdbPerson && tmdbSeries) {
        const all = await catalogJson(`/person/${tmdbPerson}/tv_credits`);
        const mine = all ? [...(all.cast || []), ...(all.crew || [])].filter(c => c.id === tmdbSeries && c.credit_id) : [];
        const details = await Promise.all(mine.slice(0, CREDITS_PER_SERIES)
            .map(c => catalogJson(`/credit/${encodeURIComponent(c.credit_id)}?language=${encodeURIComponent(language)}`)));
        details.forEach((d, i) => {
            const media = (d && d.media) || {};
            const part = mine[i].character || media.character || mine[i].job || null;
            total = Math.max(total, mine[i].episode_count || 0);
            for (const e of media.episodes || []) addEpisode(e.season_number, e.episode_number, part, e);
            // a job on the whole series comes with its seasons too, but "Producer, 24 episodes" does not say all of them
            const count = (media.seasons || []).reduce((n, s) => n + (s.episode_count || 0), 0) + (media.episodes || []).length;
            const whole = !!mine[i].character || (mine[i].episode_count || 0) >= count;
            for (const s of whole ? media.seasons || [] : []) {
                const entry = seasonOf(Number(s.season_number));
                entry.every = true;
                if (part) entry.parts.add(part);
            }
        });
    }
    const list = [...seasons.values()]
        .sort((a, b) => (a.season || 1e6) - (b.season || 1e6))   // the specials (season 0) last
        .map(s => ({
            season: s.season, every: s.every, parts: [...s.parts],
            episodes: [...s.episodes.values()].sort((a, b) => a.episode - b.episode).map(e => ({ ...e, parts: [...e.parts] })),
        }));
    return { success: true, seriesId: tmdbSeries || null, total, seasons: list };
}

/** Crew credits as one entry per person and role, with every job they had in it. */
function crewByRole(people) {
    const out = new Map();
    for (const p of people) {
        const role = roleOf(p);
        const key = `${p.person_id || p.name}|${role}`;
        const had = out.get(key);
        if (had) {
            if (p.job && !had.jobs.includes(p.job)) had.jobs.push(p.job);
            had.episodes = Math.max(had.episodes || 0, p.episode_count || 0) || null;
            continue;
        }
        out.set(key, { id: p.person_id, name: p.name, photo: p.profile_url || null, role, jobs: p.job ? [p.job] : [], episodes: p.episode_count || null });
    }
    return [...out.values()];
}

// ── one title's people ───────────────────────────────────────────────────────
/** Everyone credited on a title: { success, cast: [{ id, name, photo, character, episodes }], castTotal,
 *  crew: [{ id, name, photo, role, jobs, episodes }] }. Cast in billing order; crew one entry per person and role. */
async function titlePeople({ catalogId, mediaType = 'movie', tmdbId, imdbId } = {}) {
    let cid = catalogId || null;
    if (!cid) {
        const item = await catalog().findCatalogItem(imdbId || tmdbId, mediaType === 'tv' ? 'tv' : 'movie', false);
        cid = item && item.catalog_id;
    }
    if (!cid) return { success: false, error: 'not in the catalog', cast: [], crew: [] };
    // apart: one mixed answer of a long-running series is all cast (its 200 rows end before the crew)
    const [cast, crew] = await Promise.all([
        raggae.castTitle(cid, { kind: 'cast', limit: 200 }),
        raggae.castTitle(cid, { kind: 'crew', limit: 200 }),
    ]);
    if (!cast && !crew) return storedCredits(cid, mediaType);
    return {
        success: true,
        cast: ((cast && cast.people) || []).map(p => ({ id: p.person_id, name: p.name, photo: p.profile_url || null, character: p.character || null, episodes: p.episode_count || null })),
        castTotal: (cast && cast.total) || 0,
        crew: crewByRole((crew && crew.people) || []),
    };
}

/** A title the cast catalog has not read yet (a new release): the credits kept with the catalog item itself, the online catalog's
 *  when it has them, else the item's "Name (director)" / "Name as Role" list. Same shape as titlePeople. */
async function storedCredits(catalogId, mediaType) {
    const none = { success: false, error: 'no credits', cast: [], crew: [] };
    const item = await catalog().findCatalogItem(catalogId, mediaType === 'tv' ? 'tv' : 'movie', true);
    if (!item) return none;
    const stored = item.raw_enrichment && item.raw_enrichment.tmdb && item.raw_enrichment.tmdb.credits;
    const photo = p => (p.profile_path ? `https://image.tmdb.org/t/p/h632${p.profile_path}` : null);
    let cast = [], people = [];
    if (stored && ((stored.cast || []).length || (stored.crew || []).length)) {
        cast = [...(stored.cast || [])].sort((a, b) => (a.order ?? 999) - (b.order ?? 999)).map(p => ({
            id: `tmdb:${p.id}`, name: p.name, photo: photo(p),
            character: p.character || (p.roles || []).map(r => r.character).filter(Boolean).slice(0, 2).join(', ') || null,
            episodes: p.total_episode_count || null,
        }));
        people = (stored.crew || []).flatMap(p => (p.jobs && p.jobs.length ? p.jobs.map(j => j.job) : [p.job])
            .map(job => ({ kind: 'crew', person_id: `tmdb:${p.id}`, name: p.name, profile_url: photo(p), job, department: p.department, episode_count: p.total_episode_count })));
    } else {
        for (const line of (Array.isArray(item.cast_or_credits) ? item.cast_or_credits : []).map(String)) {
            const made = /^(.*?)\s*\(([^)]+)\)$/.exec(line);
            const played = /^(.*?)\s+as\s+(.*)$/i.exec(line);
            if (played) cast.push({ id: null, name: played[1].trim(), photo: null, character: played[2].trim(), episodes: null });
            else if (made) people.push({ kind: 'crew', person_id: null, name: made[1].trim(), job: made[2].replace(/^./, c => c.toUpperCase()), department: null });
            else if (line.trim()) cast.push({ id: null, name: line.trim(), photo: null, character: null, episodes: null });
        }
    }
    if (!cast.length && !people.length) return none;
    return { success: true, cast, castTotal: cast.length, crew: crewByRole(people) };
}

// ── people search ────────────────────────────────────────────────────────────
/** People by name, the best known first within the gateway's own order of relevance. */
async function searchPeople({ query, limit = 40 } = {}) {
    const q = String(query || '').trim().slice(0, 120);
    if (!q) return { success: true, people: [] };
    const hits = await raggae.castSearch(q, { limit: Math.max(1, Math.min(Number(limit) || 40, 60)) });
    if (!hits.length && raggae.isOffline()) return { success: false, error: 'catalog unavailable', people: [] };
    // an exact name first, then who has worked the most: "greta" lists a dozen people with one credit
    const exact = h => (String(h.name).toLowerCase() === q.toLowerCase() ? 1 : 0);
    const people = [...hits].sort((a, b) => exact(b) - exact(a) || (b.popularity || 0) - (a.popularity || 0)).map(personCard);
    return { success: true, people };
}

// ── new from the people you follow ───────────────────────────────────────────
/** Titles of this year, last year and later by the followed people, newest first, each with who is in it:
 *  { success, titles: [card + people: [{ id, name, role }]] }. A few people at a time, each kept for hours. */
async function followedNews({ ids, language = 'en-US', limit = 40 } = {}) {
    const wanted = [...new Set((Array.isArray(ids) ? ids : []).filter(Boolean).map(String))].slice(0, FOLLOWED_MAX);
    const since = new Date().getFullYear() - 1;
    const titles = new Map();
    for (let i = 0; i < wanted.length; i += 4) {
        const people = await Promise.all(wanted.slice(i, i + 4).map(id =>
            cached(`recent|${id}`, PERSON_TTL_MS, () => raggae.castPerson(id, { credits: 60 }))));
        for (const p of people) {
            if (!p) continue;
            for (const w of mergeCredits(p.credits)) {
                if (w.year && w.year < since) continue;
                const roles = w.roles.filter(r => r.role !== 'self' && r.role !== 'crew' && !r.guest);
                if (!roles.length) continue;   // a talk-show visit or a "thanks" is not their work
                const had = titles.get(w.catalog_id) || { ...w, people: [] };
                had.people.push({ id: p.person_id, name: p.name, role: roles[0].role });
                titles.set(w.catalog_id, had);
            }
        }
    }
    const works = [...titles.values()].sort((a, b) => (b.year || 9999) - (a.year || 9999)).slice(0, limit);
    if (!works.length) return { success: !raggae.isOffline(), titles: [] };
    const cards = await workCards(works, language);
    return { success: true, titles: cards.map((c, i) => ({ ...c, people: works[i].people })) };
}

function registerPeopleHandlers(ipcMain) {
    const handle = (channel, fn) => ipcMain.handle(channel, async (event, arg) => {
        try {
            return await fn(arg || {});
        } catch (e) {
            console.error(`[people] ${channel} failed:`, e.message);
            return { success: false, error: e.message };
        }
    });
    handle('people-person', personPage);
    handle('people-episodes', personEpisodes);
    handle('people-title', titlePeople);
    handle('people-search', searchPeople);
    handle('people-followed-news', followedNews);
}

module.exports = {
    registerPeopleHandlers,
    // for tests/test_people.js
    _internals: { roleOf, mergeCredits, personPage, personEpisodes, titlePeople, searchPeople, followedNews, cache },
};
