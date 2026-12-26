// src/taste-profile.js — the app's Taste Profile (VaultWares template v1: vaultwares-docs
// docs-content/software/taste-profile-template.mdx), built from vault-streaming-taste.db (src/taste-history.js) and sent
// to the shared store as `vault-streaming/default`, where the other apps' profiles are.
//
//   buildProfile({ plays, seeks, marks, facts, exposure })   pure: rows in, template JSON out
//   startPublisher({ ... })                                  the web server's timer around it
//
// Everything is counted per title: a series' episodes add up on the series, and one title never weighs more than
// TITLE_CAP, or a long series would be the whole profile. What a title is (genres, decade, language, people, studios)
// comes from the catalog, one title at a time, kept in the taste database for a month.

const TEMPLATE_VERSION = '1';
const DAY_MS = 86400000;
const HALF_LIFE_DAYS = 365;
const TITLE_CAP = 6;
const MIN_EXPOSURE = 15;
const MIN_TITLES_FOR_INFERRED = 20;   // "watched less than it is available" says nothing after a handful of titles
const DISLIKED_AT = 2;                // a rating of 2 of 5 (4 of 10) or less is a dislike
const LIKED_AT = 3.5;                 // 7 of 10 or more is a like
const PEOPLE_KEPT = 300;
// `like` is the watchlist here ("I want to see it"), so it weighs less than the template's 2.5
const WEIGHTS = { full: 2, early_close: -0.5, short: 0.25, replay: 0.25, favorite: 4, like: 1, dislike: -2, not_for_me: -3, rating_step: 1.25, episode_share: 0.5 };
const FIELDS = ['genre', 'decade', 'language', 'person', 'studio', 'series', 'keyword'];
const TARGET_FIELD = { genre: 'genre', category: 'genre', decade: 'decade', language: 'language', person: 'person',
    performer: 'person', studio: 'studio', series: 'series', keyword: 'keyword' };

const round = (n) => Math.round(n * 1000) / 1000;

/** The title an item belongs to: "tv:1399:2:3" -> "tv:1399", "movie:603" -> itself, local files -> null. */
function titleOf(itemId) {
    const m = /^(movie|tv):(\d+)(?::|$)/.exec(String(itemId || ''));
    return m ? `${m[1]}:${m[2]}` : null;
}

function mergeSegments(list) {
    const out = [];
    for (const [a, b] of list.filter((s) => s[1] > s[0]).sort((x, y) => x[0] - y[0])) {
        const last = out[out.length - 1];
        if (last && a <= last[1] + 1) last[1] = Math.max(last[1], b); else out.push([a, b]);
    }
    return out;
}

/** The values a title has in one field, each with its share of the title's weight. */
function valuesOf(fact, field) {
    if (!fact) return [];
    if (field === 'person') return (fact.people || []).map((p) => [p.name, p.share]);
    const list = [].concat(fact[field] || []).filter(Boolean);
    return list.map((v) => [String(v), 1 / Math.sqrt(list.length)]);
}

/**
 * The profile. `plays`: rows of the plays table; `seeks`: { item_id, from_s, to_s }; `marks`: live marks; `facts`: Map
 * title -> { genre: [], decade, language, people: [{ name, share }], studio: [], series, keyword: [] }; `exposure`:
 * { field: { value: count } }, what the app offers (its Discover lists).
 */
function buildProfile({ plays = [], seeks = [], marks = [], facts = new Map(), exposure = {}, now = Date.now() } = {}) {
    const decay = (at) => {
        const t = Date.parse(at);
        return Number.isFinite(t) ? Math.pow(0.5, Math.max(0, now - t) / (HALF_LIFE_DAYS * DAY_MS)) : 1;
    };
    const counts = { items: 0, plays: 0, completes: 0, early_closes: 0, replays: 0, hours: 0, favorites: 0, likes: 0,
        dislikes: 0, not_for_me: 0, ratings: 0 };
    const weights = new Map();
    const perTitle = new Map();   // title -> { plays, early }
    const add = (title, w) => weights.set(title, (weights.get(title) || 0) + w);
    const day = (p) => String(p.started_at || '').slice(0, 10);

    // an early close taken up again later the same day was an interruption, not a refusal
    const lasting = new Set(plays.filter((p) => (p.played_s || 0) >= 30 || (p.coverage || 0) >= 0.1).map((p) => `${p.item_id}|${day(p)}`));
    const hours = new Array(168).fill(0);
    let fullscreen = 0;
    for (const p of plays) {
        const title = titleOf(p.item_id);
        if (!title) continue;
        counts.plays++;
        counts.hours += (p.played_s || 0) / 3600;
        counts.replays += p.replays || 0;
        if (p.fullscreen) fullscreen++;
        const t = new Date(p.started_at);
        if (!Number.isNaN(t.getTime()) && p.context !== 'legacy') hours[t.getDay() * 24 + t.getHours()]++;
        const seen = perTitle.get(title) || { plays: 0, early: 0 };
        seen.plays++;
        const coverage = p.coverage || 0;
        const played = p.played_s || 0;
        let w = 0;
        if (p.end_reason === 'ended' || coverage >= 0.7) { w = WEIGHTS.full; counts.completes++; }
        else if (/^(closed|next|replaced)$/.test(p.end_reason || '') && played < 30 && coverage < 0.1) {
            if (!lasting.has(`${p.item_id}|${day(p)}`)) { w = WEIGHTS.early_close; counts.early_closes++; seen.early++; }
        } else if (coverage >= 0.25 || played >= 120) w = 0.5 + coverage;
        else if (played >= 15) w = WEIGHTS.short;
        w += Math.min(1, WEIGHTS.replay * (p.replays || 0));
        perTitle.set(title, seen);
        if (w) add(title, w * decay(p.started_at));
    }
    for (const [title, w] of weights) weights.set(title, Math.min(TITLE_CAP, w));

    const disliked = new Set();
    const hard = [];
    const onValues = [];   // marks on a genre, a person… rather than on a title
    const episodeScores = new Map();   // series -> [scores]
    const ratedSeries = new Set();
    for (const m of marks) {
        const key = { favorite: 'favorites', like: 'likes', dislike: 'dislikes', not_for_me: 'not_for_me', rating: 'ratings' }[m.mark];
        if (!key) continue;
        const title = m.target === 'item' ? titleOf(m.value) : null;
        if (m.target === 'item' && !title) continue;       // a local file's mark says nothing about films and series
        counts[key]++;
        const score = Number.isFinite(m.score) ? m.score : 3;
        if (m.mark === 'rating' && m.target === 'item') {
            if (title !== m.value) { episodeScores.set(title, [...(episodeScores.get(title) || []), score]); continue; }
            ratedSeries.add(title);
        }
        // the store weighs an app by its plays, likes and dislikes: a high or a low rating is one
        if (m.mark === 'rating' && score >= LIKED_AT) counts.likes++;
        if (m.mark === 'rating' && score <= DISLIKED_AT) counts.dislikes++;
        const w = m.mark === 'rating' ? (score - 3) * WEIGHTS.rating_step : WEIGHTS[m.mark];
        if (m.mark === 'not_for_me') hard.push({ target: title ? 'item' : (TARGET_FIELD[m.target] || m.target), value: title || m.value });
        if (!title) { onValues.push({ field: TARGET_FIELD[m.target], value: m.value, w, mark: m.mark }); continue; }
        if (m.mark === 'dislike' || m.mark === 'not_for_me' || (m.mark === 'rating' && score <= DISLIKED_AT)) disliked.add(title);
        add(title, w * (m.mark === 'favorite' ? 1 : decay(m.at)));
    }
    // rated episodes say a little about their series, by their average, and only when the series has no rating of its
    // own; a bad episode never makes the series a dislike
    for (const [title, scores] of episodeScores) {
        if (ratedSeries.has(title)) continue;
        add(title, (scores.reduce((a, b) => a + b, 0) / scores.length - 3) * WEIGHTS.rating_step * WEIGHTS.episode_share);
    }
    // finished and then disliked is a dislike: the time spent does not make up for it
    for (const title of disliked) weights.set(title, Math.min(weights.get(title), -1));
    counts.items = weights.size;
    counts.hours = Math.round(counts.hours * 10) / 10;

    const affinity = Object.fromEntries(FIELDS.map((f) => [f, {}]));
    const dislikes = Object.fromEntries(FIELDS.map((f) => [f, {}]));
    const early = Object.fromEntries(FIELDS.map((f) => [f, {}]));
    for (const [title, w] of weights) {
        const fact = facts.get(title);
        const seen = perTitle.get(title);
        for (const f of FIELDS) for (const [v, share] of valuesOf(fact, f)) {
            affinity[f][v] = (affinity[f][v] || 0) + w * share;
            if (disliked.has(title)) dislikes[f][v] = (dislikes[f][v] || 0) + 1;
            if (seen) {
                const e = early[f][v] || (early[f][v] = { plays: 0, early: 0 });
                e.plays += seen.plays; e.early += seen.early;
            }
        }
    }
    for (const m of onValues) if (m.field) affinity[m.field][m.value] = (affinity[m.field][m.value] || 0) + m.w;

    const liked = [...weights.values()].filter((w) => w > 0).length;
    const anti = {};
    for (const f of FIELDS) {
        const exposed = exposure[f] || {};
        const offered = Object.values(exposed).reduce((a, b) => a + b, 0);
        const positive = Object.values(affinity[f]).reduce((a, b) => a + Math.max(0, b), 0);
        const marked = onValues.filter((m) => m.field === f && (m.mark === 'not_for_me' || m.mark === 'dislike'));
        anti[f] = {};
        for (const v of new Set([...Object.keys(exposed), ...Object.keys(dislikes[f]), ...marked.map((m) => m.value)])) {
            const seen = exposed[v] || 0;
            const watched = Math.max(0, affinity[f][v] || 0);
            const e = early[f][v];
            const earlyRate = e && e.plays ? e.early / e.plays : 0;
            let inferred = 0;
            if (seen >= MIN_EXPOSURE && liked >= MIN_TITLES_FOR_INFERRED && positive > 0) {
                inferred = 0.7 * Math.max(0, 1 - (watched / positive) / (seen / offered)) + 0.3 * earlyRate;
            }
            const n = dislikes[f][v] || 0;
            const explicit = marked.some((m) => m.value === v && m.mark === 'not_for_me') ? 1
                : n >= 2 || marked.some((m) => m.value === v) ? 0.6 : Math.min(1, 0.3 * n);
            const score = 1 - (1 - 0.4 * inferred) * (1 - explicit);
            if (score < 0.02) continue;
            anti[f][v] = { score: round(score), inferred: round(inferred), explicit: round(explicit), exposure: seen,
                watched: round(watched), early_close_rate: round(earlyRate) };
        }
    }

    const moments = {};
    for (const s of seeks) {
        if (!titleOf(s.item_id) || !Number.isFinite(s.from_s) || !Number.isFinite(s.to_s)) continue;
        const m = moments[s.item_id] || (moments[s.item_id] = { liked: [], skipped: [] });
        if (s.from_s - s.to_s >= 5) m.liked.push([Math.round(s.to_s), Math.round(s.from_s)]);
        else if (s.to_s - s.from_s >= 30) m.skipped.push([Math.round(s.from_s), Math.round(s.to_s)]);
    }
    for (const [id, m] of Object.entries(moments)) {
        m.liked = mergeSegments(m.liked); m.skipped = mergeSegments(m.skipped);
        if (!m.liked.length && !m.skipped.length) delete moments[id];
    }

    const ranked = (o, keep = Infinity) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, round(v)])
        .filter(([, v]) => v !== 0).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1])).slice(0, keep));
    return {
        template_version: TEMPLATE_VERSION, app: 'vault-streaming', profile: 'default', built_at: new Date(now).toISOString(),
        params: { half_life_days: HALF_LIFE_DAYS, weights: WEIGHTS, title_cap: TITLE_CAP, min_exposure: MIN_EXPOSURE,
            min_titles_for_inferred: MIN_TITLES_FOR_INFERRED },
        counts, items: ranked(Object.fromEntries(weights)), clusters: [],
        affinity: Object.fromEntries(FIELDS.map((f) => [f, ranked(affinity[f], f === 'person' ? PEOPLE_KEPT : Infinity)])),
        anti_taste: anti, hard_filters: hard, moments,
        rhythm: { hour_of_week: hours, fullscreen_share: counts.plays ? round(fullscreen / counts.plays) : 0 },
    };
}

// ── what a title is, from its catalog item ──────────────────────────────────
const decadeOf = (year) => { const y = parseInt(year, 10); return y > 1870 && y < 2200 ? `${Math.floor(y / 10) * 10}s` : null; };

function factsOf(item) {
    if (!item) return null;
    const extra = item.raw_enrichment || {};
    const catalog = extra.tmdb || {};
    const blob = catalog['en-US'] || Object.values(catalog).find((b) => b && b.original_language) || {};
    const credits = catalog.credits || {};
    const names = (list) => (Array.isArray(list) ? list : []).map((x) => (typeof x === 'string' ? x : x && x.name)).filter(Boolean);
    let cast = names(credits.cast);
    let makers = names((credits.crew || []).filter((c) => c && (/^director$/i.test(c.job || '')
        || (Array.isArray(c.jobs) && c.jobs.some((j) => /^director$/i.test(j.job || ''))))));
    if (item.category === 'tv') makers = names(blob.created_by).concat(makers);
    if (!cast.length && !makers.length) {
        // no online catalog credits kept: the catalog's own line, "Name as Character" / "Name (director)"
        for (const line of names(item.cast_or_credits)) {
            const m = /^(.*?)\s+(?:as\s+.*|\((\w+)\))$/.exec(line);
            if (m && /director|creator/i.test(m[2] || '')) makers.push(m[1]);
            else if (!m || !m[2]) cast.push(m ? m[1] : line);
        }
    }
    const people = new Map();
    [...new Set(makers)].slice(0, 2).forEach((n) => people.set(n, 1.5));
    [...new Set(cast)].slice(0, 6).forEach((n, i) => { if (!people.has(n)) people.set(n, round(1 / (1 + i * 0.35))); });
    const keywords = blob.keywords && (blob.keywords.keywords || blob.keywords.results || blob.keywords);
    return {
        genre: names(item.genres), decade: decadeOf(item.year), language: blob.original_language || null,
        people: [...people].map(([name, share]) => ({ name, share })),
        studio: names(blob.production_companies).concat(names(blob.networks)).slice(0, 4),
        series: item.category === 'tv' ? item.title : null, keyword: names(keywords).slice(0, 15),
    };
}

/** What the app offers, per value: the genres and decades of its Discover lists. */
function exposureOf(items) {
    const out = { genre: {}, decade: {} };
    const count = (f, v) => { if (v) out[f][v] = (out[f][v] || 0) + 1; };
    for (const it of items || []) {
        for (const g of (it && it.genres) || []) count('genre', g);
        count('decade', decadeOf(it && it.year));
    }
    return out;
}

// ── reading the taste database, keeping facts there ─────────────────────────
const FACTS_TTL_MS = 30 * DAY_MS;
const FACTS_MISSING_TTL_MS = DAY_MS;

function readTaste(db) {
    return {
        plays: db.prepare('SELECT item_id, context, started_at, played_s, coverage, replays, end_reason, fullscreen FROM plays').all(),
        seeks: db.prepare("SELECT item_id, from_s, to_s FROM events WHERE kind = 'seek' AND from_s IS NOT NULL AND to_s IS NOT NULL").all(),
        marks: db.prepare('SELECT target, value, mark, score, at FROM marks WHERE cleared_at IS NULL').all(),
    };
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** The facts of every title: the kept ones, the others asked for one at a time with a pause between two. */
async function collectFacts(db, titles, { lookup, pauseMs = 300, now = Date.now() }) {
    db.exec('CREATE TABLE IF NOT EXISTS title_facts (title TEXT PRIMARY KEY, at INTEGER NOT NULL, facts TEXT)');
    const kept = new Map(db.prepare('SELECT title, at, facts FROM title_facts').all().map((r) => [r.title, r]));
    const save = db.prepare('INSERT OR REPLACE INTO title_facts (title, at, facts) VALUES (?, ?, ?)');
    const facts = new Map();
    let missing = 0;
    for (const title of titles) {
        const hit = kept.get(title);
        if (hit && now - hit.at < (hit.facts ? FACTS_TTL_MS : FACTS_MISSING_TTL_MS)) {
            if (hit.facts) facts.set(title, JSON.parse(hit.facts));
            continue;
        }
        const [type, id] = title.split(':');
        const item = await lookup(type, id);
        if (item === undefined) {                  // the gateway is not answering: keep what there is, stop asking
            missing++;
            if (hit && hit.facts) facts.set(title, JSON.parse(hit.facts));
            continue;
        }
        const fact = factsOf(item);
        save.run(title, now, fact ? JSON.stringify(fact) : null);
        if (fact) facts.set(title, fact);
        await wait(pauseMs);
    }
    return { facts, missing };
}

// ── the timer ───────────────────────────────────────────────────────────────
/**
 * Builds and sends the profile when the taste changed, at most once an hour, and once a day anyway (old weights decay).
 * Never awaited by a request; a gateway that is down is tried again at the next tick without a word. `deps` (tests give
 * their own): db() -> the open taste database, lookup(type, id) -> catalog item | null | undefined (no answer),
 * offered() -> Discover list items, send(profile) -> receipt | null, beforeBuild() (marks brought in line).
 */
function createPublisher(deps) {
    const minGapMs = deps.minGapMs ?? 3600000;
    let last = null;       // { at, print }
    let running = null;

    const fingerprint = (db) => {
        const e = db.prepare('SELECT coalesce(max(id), 0) AS n FROM events').get().n;
        const p = db.prepare("SELECT count(*) AS n, coalesce(max(ended_at), '') AS at FROM plays").get();
        const m = db.prepare("SELECT count(*) AS n, coalesce(max(at), '') AS at, coalesce(max(cleared_at), '') AS c FROM marks").get();
        return [e, p.n, p.at, m.n, m.at, m.c].join('|');
    };

    async function run(now) {
        const db = deps.db();
        if (!db) return { sent: false, why: 'no taste database' };
        if (deps.beforeBuild) deps.beforeBuild();
        const print = fingerprint(db);
        if (last && now - last.at < minGapMs) return { sent: false, why: 'too soon' };
        if (last && last.print === print && now - last.at < DAY_MS) return { sent: false, why: 'nothing new' };
        const taste = readTaste(db);
        const titles = new Set([...taste.plays.map((p) => p.item_id), ...taste.marks.filter((m) => m.target === 'item').map((m) => m.value)]
            .map(titleOf).filter(Boolean));
        if (!titles.size) return { sent: false, why: 'no taste yet' };
        const { facts, missing } = await collectFacts(db, titles, deps);
        // half a profile would replace a whole one
        if (missing > titles.size * 0.1) return { sent: false, why: 'gateway not answering' };
        const exposure = exposureOf(await deps.offered());
        const profile = buildProfile({ ...taste, facts, exposure, now });
        const receipt = await deps.send(profile);
        if (!receipt) return { sent: false, why: 'gateway not answering', profile };
        last = { at: now, print };
        db.prepare("INSERT INTO profiles (profile, built_at, template_version, params, profile_json) VALUES ('default', ?, ?, ?, ?)")
            .run(profile.built_at, TEMPLATE_VERSION, JSON.stringify(profile.params), JSON.stringify(profile));
        db.exec("DELETE FROM profiles WHERE profile = 'default' AND id NOT IN (SELECT id FROM profiles WHERE profile = 'default' ORDER BY id DESC LIMIT 20)");
        return { sent: true, titles: titles.size, known: facts.size, bytes: receipt.bytes, profile };
    }

    function tick(now = Date.now()) {
        if (!running) running = run(now).finally(() => { running = null; });
        return running;
    }
    return { tick };
}

/** The web server's publisher: first after `delayMs`, then a look every quarter of an hour. */
function startPublisher({ history, loadSettings, delayMs = 120000, everyMs = 900000 }) {
    const raggae = require('./raggae');
    const publisher = createPublisher({
        db: history.database,
        beforeBuild: () => { const s = loadSettings() || {}; history.syncMarks({ ratings: s.myRatings, library: s.library, episodeRatings: s.myEpisodeRatings }); },
        lookup: async (type, id) => {
            const item = await raggae.byExternal('tmdb', type, id, { raw: true, timeoutMs: 10000, tripOnTimeout: false });
            return item || (raggae.isOffline() ? undefined : null);
        },
        offered: async () => {
            const catalog = require('./catalog')._internals;
            const keys = require('./front-page-keys');
            const lists = await Promise.all(['movie', 'tv'].map((c) => catalog.cachedList(keys.discover(c, 'all', 'US')).catch(() => null)));
            return lists.flat().filter(Boolean);
        },
        send: (profile) => raggae.putTasteProfile(profile),
    });
    const go = async () => {
        try {
            const r = await publisher.tick();
            if (r.sent) console.log(`[taste] profile sent: ${r.known} of ${r.titles} titles known to the catalog, ${r.bytes} bytes`);
        } catch (e) { console.warn('[taste] profile not built:', e.message); }
    };
    setTimeout(go, delayMs).unref();
    setInterval(go, everyMs).unref();
    return publisher;
}

module.exports = { buildProfile, factsOf, exposureOf, titleOf, createPublisher, startPublisher };
