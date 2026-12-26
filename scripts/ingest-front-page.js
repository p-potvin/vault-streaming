#!/usr/bin/env node
// scripts/ingest-front-page.js — copies what the Discover page shows from the online catalog into the local catalog (vault-raggae),
// so the app itself never asks the online catalog for it: the trending row and, per watch region, each provider's popular titles
// (All, Netflix, Disney+, Apple TV+, Prime) for films and series.
//
// For every title: the catalog item is found by its tmdbId, or created keyed on its imdbId (one /external_ids
// request, only for titles the catalog has not seen); the online catalog's card facts (poster, backdrop, origin country…) are
// ingested; then each list is stored in order (POST /v1/catalog/lists/<key>, keys in src/front-page-keys.js).
//
// Bounded (REQUEST_RATE_LIMITING): at most --max-requests the online catalog requests per run (default 1500), one every
// --interval-ms (default 250 ms, 4/s; the online catalog allows ~40/s), no retries; a list whose pages did not all arrive is not
// written, so the previous copy stays. --dry-run makes no online catalog request and prints the plan.
//
//   node scripts/ingest-front-page.js [--dry-run] [--regions CA,US] [--pages 10] [--max-requests 1500]
//
// 10 pages = 200 titles a list, so Discover keeps loading past the first 60 as the page is scrolled (operator, Mon
// 23 Nov 2026). A run that hits the cap still stores the titles it looked up (not the list), so the next run goes on.
//
// Trailers (operator, Tue 08 Dec 2026: "fetch trailers and embed them"): after the lists, the trailers of their first
// titles (the first page of each list, trending first) are looked up and downloaded into the trailer cache
// (src/trailers.js: the trailer source / the online catalog for the video site id, yt-dlp for the file, the id written onto the catalog item),
// so the hover preview and the details modal play at once instead of downloading on the first open. Bounded: at
// most --trailers titles a run that need an outside request (default 40; 0 turns it off), one every
// --trailer-interval-ms (default 5000), per language in --trailer-languages (default en-US,fr-FR, what the app asks
// for in English and French). Titles already prepared cost nothing and do not count; the next run goes on.
//
// Scheduled by scripts/Register-FrontPageTask.ps1 (twice a day). Stop: disable the task
// "\VaultWares\Vault Streaming Front Page" (Disable-ScheduledTask), or unregister it.

const fs = require('fs');
const path = require('path');

// ── the repo's .env first: src/raggae.js reads RAGGAE_URL and the options below read FRONT_PAGE_REGIONS at load
// (the token is never logged) ──────────────────────────
function loadEnv() {
    const envPath = path.join(__dirname, '..', '.env');
    if (!fs.existsSync(envPath)) return;
    for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
        const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
        if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
    }
}
loadEnv();
const raggae = require('../src/raggae');
const keys = require('../src/front-page-keys');

// ── options ──────────────────────────────────────────────────────────────────
function arg(name, fallback) {
    const i = process.argv.indexOf(`--${name}`);
    return i > -1 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : fallback;
}
const DRY_RUN = process.argv.includes('--dry-run');
const REGIONS = String(arg('regions', process.env.FRONT_PAGE_REGIONS || 'CA,US')).split(',').map(s => s.trim().toUpperCase()).filter(r => /^[A-Z]{2}$/.test(r));
const PAGES = Math.max(1, Math.min(10, parseInt(arg('pages', '10'), 10) || 10));
const MAX_REQUESTS = Math.max(1, parseInt(arg('max-requests', '1500'), 10) || 1500);
const INTERVAL_MS = Math.max(100, parseInt(arg('interval-ms', '250'), 10) || 250);
const LANGUAGE = 'en-US';
const TRAILERS = Math.max(0, parseInt(arg('trailers', '40'), 10) || 0);
const TRAILER_INTERVAL_MS = Math.max(1000, parseInt(arg('trailer-interval-ms', '5000'), 10) || 5000);
const TRAILER_LANGUAGES = String(arg('trailer-languages', 'en-US,fr-FR')).split(',').map(s => s.trim()).filter(l => /^[a-z]{2}-[A-Z]{2}$/.test(l));
const TRAILER_TITLES_PER_LIST = 20;   // the first page: what Discover shows before any scroll

const TOKEN = process.env.TMDB_BEARER_TOKEN;

// ── the gateway, as a batch job uses it ─────────────────────────────────────
// The app's 6 s timeout and its circuit breaker are for a page waiting on an answer. This job runs while Media Sync
// and Scenes Sync write through the same gateway (Sun 29 Nov 2026: both started at 16:25, the front page at 16:25:41
// timed out on a write, the breaker skipped every later call): it waits up to GATEWAY_TIMEOUT_MS, never trips the
// breaker, and tries a write again after a pause.
const GATEWAY_TIMEOUT_MS = 120000;
const GATEWAY = { timeoutMs: GATEWAY_TIMEOUT_MS, tripOnTimeout: false };
const WRITE_TRIES = 3;
const XREF_CONCURRENCY = 6;

async function write(what, fn) {
    for (let attempt = 1; attempt <= WRITE_TRIES; attempt++) {
        const res = await fn();
        if (res) return res;
        if (attempt < WRITE_TRIES) {
            console.log(`  ${what}: no answer from the gateway, again in ${15 * attempt} s`);
            await new Promise(r => setTimeout(r, 15000 * attempt));
        }
    }
    return null;
}

// ── one bounded the online catalog request ────────────────────────────────────────────────
let requests = 0;
let lastAt = 0;
class BudgetSpent extends Error { }

async function catalog(route) {
    if (requests >= MAX_REQUESTS) throw new BudgetSpent(`request cap reached (${MAX_REQUESTS})`);
    const wait = lastAt + INTERVAL_MS - Date.now();
    if (wait > 0) await new Promise(r => setTimeout(r, wait));
    lastAt = Date.now();
    requests++;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
        const res = await fetch(`https://api.themoviedb.org/3${route}`, {
            headers: { accept: 'application/json', Authorization: `Bearer ${TOKEN}` }, signal: controller.signal,
        });
        if (res.status === 429) throw new BudgetSpent('The online catalog answered 429 (rate limited): stopping this run');
        if (!res.ok) {
            console.warn(`  the online catalog ${route.split('?')[0]} -> HTTP ${res.status}`);
            return null;
        }
        return await res.json();
    } catch (e) {
        if (e instanceof BudgetSpent) throw e;
        console.warn(`  the online catalog ${route.split('?')[0]} failed: ${e.message}`);
        return null;
    } finally {
        clearTimeout(timer);
    }
}

// ── the plan ────────────────────────────────────────────────────────────────
function plan() {
    const lists = [{ key: keys.trending(), route: p => `/trending/all/day?language=${LANGUAGE}&page=${p}`, category: null }];
    for (const region of REGIONS) {
        for (const category of ['movie', 'tv']) {
            for (const provider of keys.PROVIDERS) {
                let route = `/discover/${category}?sort_by=popularity.desc&include_adult=false&language=${LANGUAGE}`;
                if (provider !== 'all') {
                    // watch_region is mandatory: without it the online catalog ignores the provider filter
                    route += `&with_watch_providers=${keys.catalogProvider(provider, region)}&watch_region=${region}&with_watch_monetization_types=flatrate`;
                } else {
                    route += `&watch_region=${region}`;
                }
                lists.push({ key: keys.discover(category, provider, region), route: p => `${route}&page=${p}`, category });
            }
        }
    }
    return lists;
}

function toIngest(hit, category, imdb) {
    const date = hit.release_date || hit.first_air_date || '';
    return {
        category,
        title: hit.title || hit.name,
        original_title: hit.original_title || hit.original_name || null,
        year: date ? parseInt(date.slice(0, 4), 10) || null : null,
        release_date: date || null,
        rating: hit.vote_average ? parseFloat(hit.vote_average.toFixed(1)) : null,
        votes: hit.vote_count || null,
        poster_url: hit.poster_path ? `https://image.tmdb.org/t/p/w500${hit.poster_path}` : null,
        overview: hit.overview || null,
        external_ids: { tmdb: hit.id, imdb: imdb || null },
        raw_enrichment: {
            tmdb: {
                meta: {
                    origin_country: hit.origin_country || [], original_language: hit.original_language || null,
                    genre_ids: hit.genre_ids || [], popularity: hit.popularity || null,
                    poster_path: hit.poster_path || null, backdrop_path: hit.backdrop_path || null,
                    listed_at: new Date().toISOString(),
                },
            },
        },
        source: 'tmdb',
    };
}

// ── run ─────────────────────────────────────────────────────────────────────
async function main() {
    const t0 = Date.now();
    const lists = plan();
    console.log(`[front-page] ${new Date().toString().slice(0, 21)}  regions ${REGIONS.join(',')}  ${lists.length} lists x ${PAGES} pages` +
        `  cap ${MAX_REQUESTS} requests, one per ${INTERVAL_MS} ms${DRY_RUN ? '  (dry run)' : ''}`);
    if (DRY_RUN) {
        const pageCalls = lists.length * PAGES;
        console.log(`  list pages: ${pageCalls} requests, plus one /external_ids per title the catalog does not know yet` +
            ` (at most ${pageCalls * 20} titles, far fewer after the first run); the run stops at ${MAX_REQUESTS}`);
        for (const l of lists) console.log(`  ${l.key}`);
        console.log(`  trailers: the first ${TRAILER_TITLES_PER_LIST} titles of each list, at most ${TRAILERS} new a run` +
            ` (${TRAILER_LANGUAGES.join(', ')}), one per ${TRAILER_INTERVAL_MS} ms`);
        return;
    }
    if (!TOKEN) throw new Error('TMDB_BEARER_TOKEN is not set (.env)');
    const health = await raggae.health();
    if (!health.available) throw new Error('vault-raggae is not reachable (127.0.0.1:8750)');

    const known = new Map(); // "movie:603" -> catalog_id
    const firsts = [];       // [{ category, id, title }]: each stored list's first titles, for the trailers
    let created = 0;
    let written = 0;
    let stopped = null;
    for (const list of lists) {
        if (stopped) break;
        const hits = [];
        let complete = true;
        try {
            for (let page = 1; page <= PAGES; page++) {
                const data = await catalog(list.route(page));
                if (!data || !Array.isArray(data.results)) { complete = false; break; }
                hits.push(...data.results);
            }
        } catch (e) {
            if (!(e instanceof BudgetSpent)) throw e;
            stopped = e.message;
            complete = false;
        }
        if (!complete) {
            console.warn(`  ${list.key}: incomplete, the stored list is kept`);
            continue;
        }

        const ids = [];
        const batch = [];
        const categoryOf = (hit) => list.category || (hit.media_type === 'tv' ? 'tv' : hit.media_type === 'movie' ? 'movie' : null);
        // the catalog's answers for the titles not known yet, XREF_CONCURRENCY at a time: one by one they took ~80 s
        // a list while Media Sync and Scenes Sync loaded the gateway (0.4 s a lookup, Sun 29 Nov 2026)
        const looked = new Map();
        const todo = hits.filter(h => categoryOf(h) && h.id && (h.title || h.name) && !known.has(`${categoryOf(h)}:${h.id}`));
        for (let i = 0; i < todo.length; i += XREF_CONCURRENCY) {
            await Promise.all(todo.slice(i, i + XREF_CONCURRENCY).map(async (h) => {
                const item = await raggae.byExternal('tmdb', categoryOf(h), h.id, GATEWAY);
                looked.set(`${categoryOf(h)}:${h.id}`, item && item.catalog_id);
            }));
        }
        for (const hit of hits) {
            const category = categoryOf(hit);
            if (!category || !hit.id || !(hit.title || hit.name)) continue;
            const k = `${category}:${hit.id}`;
            const cid = known.get(k) || looked.get(k);
            let imdb = null;
            if (!cid) {
                try {
                    const ext = await catalog(`/${category}/${hit.id}/external_ids`);
                    imdb = ext && ext.imdb_id;
                } catch (e) {
                    if (!(e instanceof BudgetSpent)) throw e;
                    stopped = e.message;
                    break;
                }
            }
            batch.push({ k, item: { ...toIngest(hit, category, imdb), ...(cid ? { catalog_id: cid } : {}) } });
        }
        // stopped mid-list: the titles looked up so far are still stored (their /external_ids are not asked again
        // next run), but not the list, which would be short
        const partial = !!stopped;
        let ingestFailed = false;
        for (let i = 0; i < batch.length; i += 100) {
            const chunk = batch.slice(i, i + 100);
            const res = await write(`${list.key} ingest`, () => raggae.ingest(chunk.map(b => b.item), GATEWAY));
            if (!res || !Array.isArray(res.items)) { ingestFailed = true; continue; }
            const saved = res.items;
            chunk.forEach((b, j) => {
                const s = saved[j];
                if (s && s.catalog_id) {
                    known.set(b.k, s.catalog_id);
                    if (s.created) created++;
                }
            });
        }
        if (partial) {
            console.warn(`  ${list.key}: incomplete (${batch.length} titles stored), the stored list is kept`);
            break;
        }
        for (const b of batch) {
            const cid = known.get(b.k);
            if (cid && !ids.includes(cid)) ids.push(cid);
        }
        if (ingestFailed) {
            // a list missing the titles of a failed batch would replace a complete one: keep the stored copy
            console.warn(`  ${list.key}: the catalog did not store every title, the stored list is kept`);
            continue;
        }
        const out = await write(`${list.key} list`, () => raggae.setList(list.key, ids, GATEWAY));
        if (out) written++;
        for (const hit of hits.slice(0, TRAILER_TITLES_PER_LIST)) {
            const category = categoryOf(hit);
            if (category && hit.id) firsts.push({ category, id: hit.id, title: hit.title || hit.name || '' });
        }
        console.log(`  ${list.key}: ${out ? out.count : 'NOT stored'} titles`);
    }
    const tr = TRAILERS ? await prepareTrailers(firsts) : null;
    console.log(`[front-page] ${written}/${lists.length} lists stored, ${created} new catalog items, ${requests} the online catalog requests,` +
        `${tr ? ` trailers: ${tr.ready} ready, ${tr.done} new (${tr.missing} without one), ${tr.left} left for the next run,` : ''}` +
        ` ${((Date.now() - t0) / 1000).toFixed(0)} s${stopped ? `; stopped: ${stopped}` : ''}`);
    if (stopped) process.exitCode = 2;
}

/**
 * The trailers of the front page's first titles, prepared ahead (see the header): at most TRAILERS that need an
 * outside request, one every TRAILER_INTERVAL_MS. -> { ready, done, missing, left }
 */
async function prepareTrailers(titles) {
    require('../src/catalog');                       // configures src/trailers.js (catalog, the trailer source, the online catalog read-through)
    const trailers = require('../src/trailers');
    const seen = new Set();
    const todo = [];
    let ready = 0;
    for (const t of titles) {
        for (const language of TRAILER_LANGUAGES) {
            const k = `${t.category}:${t.id}:${language}`;
            if (seen.has(k)) continue;
            seen.add(k);
            if (trailers.isPrepared({ id: t.id, mediaType: t.category, language })) ready++;
            else todo.push({ ...t, language });
        }
    }
    let done = 0, missing = 0, last = 0;
    for (const t of todo.slice(0, TRAILERS)) {
        const wait = last + TRAILER_INTERVAL_MS - Date.now();
        if (wait > 0) await new Promise(r => setTimeout(r, wait));
        last = Date.now();
        try {
            const r = await trailers.getTrailer({ id: t.id, mediaType: t.category, language: t.language, title: t.title });
            if (r && r.success) done++;
            else { missing++; console.log(`  trailer ${t.category}:${t.id} ${t.language} (${t.title}): ${(r && r.error) || 'none'}`); }
        } catch (e) {
            missing++;
            console.warn(`  trailer ${t.category}:${t.id} ${t.language}: ${e.message}`);
        }
    }
    return { ready, done, missing, left: Math.max(0, todo.length - TRAILERS) };
}

main().catch(e => {
    console.error(`[front-page] failed: ${e.message}`);
    process.exitCode = 1;
});
