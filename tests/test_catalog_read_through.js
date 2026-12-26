// tests/test_catalog_read_through.js — the catalog serves every detail; the online catalog / the trailer source are asked once to fill it;
// Discover and trending come from the catalog's lists; trailers are looked up and downloaded once.
// Self-contained: `fetch` is a router over an in-memory gateway (xref, raw_enrichment merge, lists), so nothing
// reaches the live gateway, the online catalog, the trailer source or the video site. Trailers go to a temp dir.
//
//   node tests/test_catalog_read_through.js

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.TMDB_BEARER_TOKEN = 'test-token';
process.env.RAGGAE_URL = 'http://raggae.test';
process.env.TRAILER_CACHE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'vs-trailers-'));

// ---- an in-memory gateway --------------------------------------------------------------------------------------
const items = new Map();   // catalog_id -> item (with raw_enrichment)
const xref = new Map();    // "tmdb:movie:603" -> catalog_id
const lists = new Map();   // key -> [catalog_id]
const merge = (a, b) => (a && b && typeof a === 'object' && typeof b === 'object' && !Array.isArray(a) && !Array.isArray(b))
    ? Object.fromEntries([...new Set([...Object.keys(a), ...Object.keys(b)])].map(k => [k, k in b ? merge(a[k], b[k]) : a[k]]))
    : b;
function ingestOne(it) {
    const ext = it.external_ids || {};
    const cid = it.catalog_id || (ext.imdb ? `imdb:${ext.imdb}` : `tmdb:${it.category}:${ext.tmdb}`);
    const have = items.get(cid);
    const next = have ? { ...have } : { catalog_id: cid, category: it.category, title: it.title, source: it.source, external_ids: {} };
    for (const k of ['year', 'rating', 'votes', 'genres', 'overview', 'poster_url', 'release_date', 'runtime_mins']) {
        if (it[k] && (next[k] === undefined || next[k] === null || (Array.isArray(next[k]) && !next[k].length))) next[k] = it[k];
    }
    next.external_ids = { ...ext, ...next.external_ids };
    for (const [k, v] of Object.entries(next.external_ids)) if (v === null) delete next.external_ids[k];
    if (it.raw_enrichment) next.raw_enrichment = merge(next.raw_enrichment || {}, it.raw_enrichment);
    items.set(cid, next);
    if (next.external_ids.tmdb) xref.set(`tmdb:${next.category}:${next.external_ids.tmdb}`, cid);
    return { catalog_id: cid, created: !have };
}
const strip = (it, raw) => { if (!it) return it; const c = { ...it }; if (!raw) delete c.raw_enrichment; return c; };

const calls = [];
function json(body, status = 200) {
    return { ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body) };
}
let catalogAnswers = {};
let kinoAnswers = {};
global.fetch = async (url, opts = {}) => {
    url = String(url);
    calls.push({ url, method: opts.method || 'GET' });
    const u = new URL(url);
    const raw = u.searchParams.get('raw') === 'true';
    if (u.host === 'raggae.test') {
        let m;
        if (u.pathname === '/v1/catalog/ingest') {
            const body = JSON.parse(opts.body);
            return json({ items: (body.items || [body]).map(ingestOne) });
        }
        if ((m = u.pathname.match(/^\/v1\/catalog\/xref\/tmdb\/(movie|tv)\/(\d+)$/))) {
            const cid = xref.get(`tmdb:${m[1]}:${m[2]}`) || (items.has(`tmdb:${m[1]}:${m[2]}`) ? `tmdb:${m[1]}:${m[2]}` : null);
            return cid ? json(strip(items.get(cid), raw)) : json({ detail: 'nope' }, 404);
        }
        if ((m = u.pathname.match(/^\/v1\/catalog\/lists\/(.+)$/))) {
            const key = decodeURIComponent(m[1]);
            if ((opts.method || 'GET') === 'POST') {
                const ids = JSON.parse(opts.body).catalog_ids.filter(id => items.has(id));
                lists.set(key, ids);
                return json({ key, count: ids.length });
            }
            const ids = lists.get(key) || [];
            const off = parseInt(u.searchParams.get('offset') || '0', 10);
            const lim = parseInt(u.searchParams.get('limit') || '100', 10);
            return json({ key, total: ids.length, items: ids.slice(off, off + lim).map(id => strip(items.get(id), raw)) });
        }
        if (u.pathname === '/v1/catalog/browse') return json({ items: [...items.values()].map(i => strip(i, false)) });
        if ((m = u.pathname.match(/^\/v1\/catalog\/(.+)$/))) {
            const it = items.get(decodeURIComponent(m[1]));
            return it ? json(strip(it, raw)) : json({ detail: 'nope' }, 404);
        }
        return json({ error: 'no route' }, 404);
    }
    if (u.host === 'api.themoviedb.org') {
        const key = u.pathname.replace('/3', '');
        return key in catalogAnswers ? json(catalogAnswers[key]) : json({ status_message: 'nope' }, 404);
    }
    if (u.host === 'api.kinocheck.com') {
        const id = u.searchParams.get('tmdb_id');
        return id in kinoAnswers ? json(kinoAnswers[id]) : json({}, 404);
    }
    return json({ error: `unexpected ${url}` }, 599);
};
const outside = () => calls.filter(c => !c.url.startsWith('http://raggae.test'));
const settle = () => new Promise(r => setTimeout(r, 20));

const handlers = {};
const catalog = require('../src/catalog');
catalog.registerCatalogHandlers({ handle: (ch, fn) => { handlers[ch] = fn; } });
const trailers = require('../src/trailers');
require('../src/ipc/trailer-cache.ipc').registerTrailerCacheIpc({ handle: (ch, fn) => { handlers[ch] = fn; } });

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

// ---- details ---------------------------------------------------------------------------------------------------
test('movie details: a catalog miss asks the online catalog once; both answers are served from the catalog', async () => {
    items.set('imdb:tt0133093', { catalog_id: 'imdb:tt0133093', category: 'movie', title: 'The Matrix', year: 1999,
                                  rating: 8.7, votes: 2294151, genres: ['Action', 'Sci-Fi'], external_ids: {} });
    catalogAnswers['/movie/603'] = { id: 603, title: 'The Matrix', imdb_id: 'tt0133093', release_date: '1999-03-30',
        overview: 'Neo.', vote_average: 8.2, vote_count: 26000, runtime: 136, poster_path: '/p.jpg', backdrop_path: '/b.jpg',
        genres: [{ id: 28, name: 'Action' }], videos: { results: [{ key: 'vKQi3bBA1y8', site: 'YouTube', type: 'Trailer', official: true }] } };
    calls.length = 0;
    const first = await handlers['get-catalog-movie']({}, { id: 603, language: 'en-US' });
    assert.strictEqual(first.source, 'raggae');
    assert.strictEqual(first.data.title, 'The Matrix');
    assert.strictEqual(first.data.vote_average, 8.7, 'the catalog rating wins');
    assert.strictEqual(first.data.backdrop, 'https://image.tmdb.org/t/p/w1280/b.jpg');
    assert.strictEqual(first.data.videos.results[0].key, 'vKQi3bBA1y8');
    assert.strictEqual(outside().length, 1, 'one online catalog request');
    assert.strictEqual(items.get('imdb:tt0133093').external_ids.tmdb, 603, 'landed on the imdb: item');
    calls.length = 0;
    const second = await handlers['get-catalog-movie']({}, { id: 603, language: 'en-US' });
    assert.strictEqual(second.source, 'raggae');
    assert.strictEqual(outside().length, 0, 'served from the catalog, no online catalog request');
    assert.deepStrictEqual(second.data.genres, first.data.genres);
});

test('another UI language is its own online catalog copy; the English overview is not overwritten', async () => {
    catalogAnswers['/movie/603'] = { ...catalogAnswers['/movie/603'], overview: 'Néo.', title: 'Matrix' };
    calls.length = 0;
    const fr = await handlers['get-catalog-movie']({}, { id: 603, language: 'fr-CA' });
    assert.strictEqual(fr.data.overview, 'Néo.');
    assert.strictEqual(fr.data.title, 'Matrix');
    assert.strictEqual(outside().length, 1);
    assert.strictEqual(items.get('imdb:tt0133093').overview, 'Neo.', 'the catalog overview stays English');
});

test('tv details and seasons are read through and kept on the series item', async () => {
    catalogAnswers['/tv/1396'] = { id: 1396, name: 'Breaking Bad', first_air_date: '2008-01-20', vote_average: 8.9, poster_path: '/bb.jpg',
        external_ids: { imdb_id: 'tt0903747' }, seasons: [{ season_number: 1, name: 'Season 1', episode_count: 7 }],
        videos: { results: [] } };
    catalogAnswers['/tv/1396/season/1'] = { name: 'Season 1', episodes: [{ episode_number: 1, name: 'Pilot', vote_average: 8.3 }] };
    calls.length = 0;
    const tv = await handlers['get-catalog-tv']({}, { id: 1396, language: 'en-US' });
    assert.strictEqual(tv.source, 'raggae');
    assert.strictEqual(tv.data.seasons[0].episode_count, 7);
    assert.strictEqual(tv.data.external_ids.imdb_id, 'tt0903747');
    const s1 = await handlers['get-catalog-tv-season']({}, { id: 1396, seasonNumber: 1, language: 'en-US' });
    assert.strictEqual(s1.source, 'raggae');
    assert.strictEqual(s1.data.episodes[0].name, 'Pilot');
    assert.strictEqual(outside().length, 2);
    calls.length = 0;
    const again = await handlers['get-catalog-tv-season']({}, { id: 1396, seasonNumber: 1, language: 'en-US' });
    assert.strictEqual(again.data.episodes[0].name, 'Pilot');
    assert.strictEqual(outside().length, 0, 'season served from the catalog');
    assert.ok(items.get('imdb:tt0903747').raw_enrichment.tmdb['en-US'].seasons, 'the season list survived the season merge');
});

test('unknown everywhere: a plain failure, no made-up "Offline Fallback" title', async () => {
    const r = await handlers['get-catalog-movie']({}, { id: 999999, language: 'en-US' });
    assert.strictEqual(r.success, false);
});

// ---- Discover / trending ---------------------------------------------------------------------------------------
// (Discover and trending leave out titles with no poster yet: src/catalog.js hasPoster; the fixtures carry one)
test('discover reads the stored list, filters it locally, and never calls the online catalog', async () => {
    items.set('imdb:tt1', { catalog_id: 'imdb:tt1', category: 'movie', title: 'Old Western', year: 1965, rating: 7.9,
                            genres: ['Western'], external_ids: { tmdb: 11 }, poster_url: 'https://image.tmdb.org/t/p/w500/x.jpg', raw_enrichment: { tmdb: { meta: { origin_country: ['US'] } } } });
    items.set('imdb:tt2', { catalog_id: 'imdb:tt2', category: 'movie', title: 'New Drama', year: 2023, rating: 6.1,
                            genres: ['Drama'], external_ids: { tmdb: 12 }, poster_url: 'https://image.tmdb.org/t/p/w500/x.jpg', raw_enrichment: { tmdb: { meta: { origin_country: ['FR'] } } } });
    lists.set('vs:discover:movie:8:CA', ['imdb:tt2', 'imdb:tt1', 'imdb:tt0133093']);
    calls.length = 0;
    const all = await handlers['discover-catalog']({}, { providerId: '8', mediaType: 'movie', watchRegion: 'CA' });
    assert.deepStrictEqual(all.results.map(r => r.title), ['New Drama', 'Old Western', 'The Matrix']);
    const western = await handlers['discover-catalog']({}, { providerId: '8', mediaType: 'movie', watchRegion: 'CA', withGenres: 'wes' });
    assert.deepStrictEqual(western.results.map(r => r.title), ['Old Western']);
    // the dropdown sends online catalog genre ids (37 Western, 10759 Action & Adventure = either one)
    const western37 = await handlers['discover-catalog']({}, { providerId: '8', mediaType: 'movie', watchRegion: 'CA', withGenres: '37' });
    assert.deepStrictEqual(western37.results.map(r => r.title), ['Old Western']);
    const action = await handlers['discover-catalog']({}, { providerId: '8', mediaType: 'movie', watchRegion: 'CA', withGenres: 10759 });
    assert.deepStrictEqual(action.results.map(r => r.title), ['The Matrix']);
    const sixties = await handlers['discover-catalog']({}, { providerId: '8', mediaType: 'movie', watchRegion: 'CA', decade: '1960' });
    assert.deepStrictEqual(sixties.results.map(r => r.title), ['Old Western']);
    const french = await handlers['discover-catalog']({}, { providerId: '8', mediaType: 'movie', watchRegion: 'CA', region: 'FR' });
    assert.deepStrictEqual(french.results.map(r => r.title), ['New Drama']);
    const topRated = await handlers['discover-catalog']({}, { providerId: '8', mediaType: 'movie', watchRegion: 'CA', sort: 'vote_average.desc' });
    assert.strictEqual(topRated.results[0].title, 'The Matrix');
    assert.strictEqual(all.results[0].id, 12, 'cards carry the tmdbId the rest of the app uses');
    assert.strictEqual(outside().length, 0);
});

test('trending reads its list; with no list it falls back to the catalog browse', async () => {
    lists.set('vs:trending:all:day', ['imdb:tt0903747', 'imdb:tt0133093']);
    const r = await handlers['search-catalog']({}, { query: '', page: 1 });
    assert.deepStrictEqual(r.results.map(c => c.title), ['Breaking Bad', 'The Matrix']);
    assert.strictEqual(r.results[0].media_type, 'tv');
    const none = await handlers['discover-catalog']({}, { providerId: '337', mediaType: 'tv', watchRegion: 'JP' });
    assert.strictEqual(none.missingList, true, 'a provider with no stored list shows nothing, not unrelated titles');
    assert.deepStrictEqual(none.results, []);
    const browse = await handlers['discover-catalog']({}, { providerId: 'all', mediaType: 'tv', watchRegion: 'JP', withGenres: '80' });
    assert.strictEqual(browse.list, false, '"All" with filters and no list: the catalog browse');
});

test('newest first leaves out titles not released yet', async () => {
    const nextYear = new Date().getUTCFullYear() + 1;
    items.set('imdb:tt3', { catalog_id: 'imdb:tt3', category: 'movie', title: 'Upcoming', year: nextYear,
                            release_date: `${nextYear}-06-01`, genres: ['Drama'], external_ids: { tmdb: 13 }, poster_url: 'https://image.tmdb.org/t/p/w500/x.jpg' });
    lists.set('vs:discover:movie:350:CA', ['imdb:tt3', 'imdb:tt1', 'imdb:tt2']);
    const r = await handlers['discover-catalog']({}, { providerId: '350', mediaType: 'movie', watchRegion: 'CA', sort: 'primary_release_date.desc' });
    assert.deepStrictEqual(r.results.map(x => x.title), ['New Drama', 'Old Western']);
    const pop = await handlers['discover-catalog']({}, { providerId: '350', mediaType: 'movie', watchRegion: 'CA' });
    assert.strictEqual(pop.results[0].title, 'Upcoming', 'popularity order keeps it');
});

// ---- trailers --------------------------------------------------------------------------------------------------
test('trailer key: the trailer source once, then index + catalog; a miss is remembered', async () => {
    kinoAnswers['603'] = { trailer: { youtube_video_id: 'm8e-FF8MsqU', title: 'The Matrix trailer' } };
    calls.length = 0;
    const first = await trailers.resolveKey({ id: 603, mediaType: 'movie', language: 'en-US' });
    // The trailer source is skipped when no key file exists on this machine; the online catalog's catalog copy then answers
    assert.ok(first.success && ['m8e-FF8MsqU', 'vKQi3bBA1y8'].includes(first.key), JSON.stringify(first));
    await settle();
    const onItem = items.get('imdb:tt0133093').raw_enrichment.trailer['en-US'];
    assert.strictEqual(onItem.youtube_id, first.key, 'the key is kept on the catalog item');
    calls.length = 0;
    const second = await trailers.resolveKey({ id: 603, mediaType: 'movie', language: 'en-US' });
    assert.strictEqual(second.key, first.key);
    assert.strictEqual(second.cached, true);
    assert.strictEqual(outside().length, 0, 'no outside request the second time');

    const miss = await trailers.resolveKey({ id: 424242, mediaType: 'movie', language: 'en-US' });
    assert.strictEqual(miss.success, false);
    calls.length = 0;
    const missAgain = await trailers.resolveKey({ id: 424242, mediaType: 'movie', language: 'en-US' });
    assert.strictEqual(missAgain.cached, true);
    assert.strictEqual(outside().length, 0, 'a miss is not asked again within the week');
});

test('trailer key: an IMDb-only title still asks the trailer source; a service that did not answer is not remembered', async () => {
    items.set('imdb:tt0111161', { catalog_id: 'imdb:tt0111161', category: 'movie', title: 'The Shawshank Redemption', year: 1994, external_ids: {} });
    catalogAnswers['/find/tt0111161'] = { movie_results: [{ id: 278, title: 'The Shawshank Redemption' }] };
    catalogAnswers['/movie/278'] = { id: 278, title: 'The Shawshank Redemption', imdb_id: 'tt0111161', videos: { results: [] } };
    kinoAnswers['278'] = { trailer: { youtube_video_id: 'PLl99DlL6b4', title: 'Trailer' } };
    const r = await trailers.resolveKey({ id: 'tt0111161', mediaType: 'movie', language: 'en-US' });
    if (r.success) assert.strictEqual(r.key, 'PLl99DlL6b4');      // Trailer source key file present on this machine
    else assert.match(r.error, /No trailer found/);              // no key file: the trailer source skipped, the online catalog had no video

    const realFetch = global.fetch;
    global.fetch = async (url, opts) => (String(url).includes('raggae.test') ? realFetch(url, opts)
        : (() => { throw new Error('ECONNRESET'); })());
    try {
        const down = await trailers.resolveKey({ id: 777, mediaType: 'movie', language: 'en-US' });
        assert.strictEqual(down.success, false);
        assert.match(down.error, /did not answer/);
    } finally {
        global.fetch = realFetch;
    }
    const idx = JSON.parse(fs.readFileSync(path.join(process.env.TRAILER_CACHE_DIR, 'index.json'), 'utf8'));
    assert.strictEqual(idx.keys['movie:777:en-US'], undefined, 'no week-long miss after an outage');
});

// these two are the PC's own cache: a gateway on this machine (a remote RAGGAE_URL fetches trailers from the PC,
// tests/test_trailers_from_pc.js)
async function onThePc(fn) {
    const url = process.env.RAGGAE_URL;
    process.env.RAGGAE_URL = 'http://127.0.0.1:8750';
    try { return await fn(); } finally { process.env.RAGGAE_URL = url; }
}

test('trailer file: an existing local copy is served without yt-dlp, as file:// and /trailers/', () => onThePc(async () => {
    const id = 'vKQi3bBA1y8';
    fs.writeFileSync(path.join(process.env.TRAILER_CACHE_DIR, `${id}.mp4`), Buffer.alloc(1024));
    const r = await handlers['trailer-cache:get']({}, id);
    assert.strictEqual(r.success, true);
    assert.strictEqual(r.cached, true);
    assert.ok(r.fileUrl.startsWith('file:///'));
    assert.strictEqual(r.httpPath, `/trailers/${id}.mp4`);
    const bad = await handlers['trailer-cache:get']({}, '../../etc/passwd');
    assert.strictEqual(bad.success, false, 'only the video site ids');
    const stats = await handlers['trailer-cache:stats']();
    assert.strictEqual(stats.files, 1);
}));

test('a failed download is remembered for a day (the video site is not asked again)', () => onThePc(async () => {
    const idx = path.join(process.env.TRAILER_CACHE_DIR, 'index.json');
    const j = JSON.parse(fs.readFileSync(idx, 'utf8'));
    j.downloads.AAAAAAAAAAA = { failed_at: new Date().toISOString(), error: 'HTTP 403' };
    fs.writeFileSync(idx, JSON.stringify(j));
    const r = await trailers.ensureFile('AAAAAAAAAAA');
    assert.strictEqual(r.success, false);
    assert.strictEqual(r.cachedFailure, true);
}));

// ---- the backup debrid --------------------------------------------------------------------------------------------------
test('Backup debrid: a season pack yields the requested episode, or fails; never another one', async () => {
    process.env.DEEPBRID_API_TOKEN = 'test-backupDebrid';
    const backupDebrid = require('../src/debrid-backup/client');
    const realFetch = global.fetch;
    const files = { a: 'Show.S01E01.mkv', b: 'Show.S01E02.mkv', c: 'Show.S01E03.mkv' };
    global.fetch = async (url, opts = {}) => {
        url = String(url);
        if (url.endsWith('/torrents/add')) return json({ error: 0, id: '9' });
        if (url.includes('/torrents/info')) return json({ status: 'downloaded', links: Object.keys(files).map(f => `https://www.deepbrid.test/mytorrents?torrent=9&file=${f}`) });
        if (url.endsWith('/generate/link')) {
            const f = new URLSearchParams(opts.body).get('link').split('file=')[1];
            return json({ error: 0, link: `https://dl.test/${f}`, filename: files[f], size: '1 GB' });
        }
        return json({}, 404);
    };
    try {
        const e2 = await backupDebrid.unrestrictMagnet('magnet:?xt=urn:btih:pack', '', 'pack', { season: 1, episode: 2 });
        assert.strictEqual(e2.filename, 'Show.S01E02.mkv');
        const e9 = await backupDebrid.unrestrictMagnet('magnet:?xt=urn:btih:pack', '', 'pack', { season: 1, episode: 9 });
        assert.strictEqual(e9.success, false);
        assert.match(e9.error, /S01E09/);
    } finally {
        global.fetch = realFetch;
    }
});

test('Backup debrid: works without the tunnel (direct), magnet -> poll -> link; sizes parsed', async () => {
    process.env.DEEPBRID_API_TOKEN = 'test-backupDebrid';
    const backupDebrid = require('../src/debrid-backup/client');
    const realFetch = global.fetch;
    const seen = [];
    global.fetch = async (url, opts = {}) => {
        url = String(url);
        seen.push({ url, auth: (opts.headers || {}).Authorization, body: opts.body });
        if (url.endsWith('/generate/link')) return json({ error: 0, link: 'https://premium-dl.deepbrid.test/d/x', filename: 'x.mkv', size: '1.50 GB' });
        if (url.endsWith('/torrents/add')) return json({ error: 0, id: '14648' });
        if (url.includes('/torrents/info?id=14648')) return json({ error: 0, status: 'downloaded', progress: 100, links: ['https://www.deepbrid.test/mytorrents?torrent=14648&file=a'] });
        return json({ error: 404 }, 404);
    };
    try {
        const r = await backupDebrid.unrestrictLink('https://hoster.test/file', '');
        assert.strictEqual(r.success, true);
        assert.strictEqual(r.download, 'https://premium-dl.deepbrid.test/d/x');
        assert.strictEqual(r.filesize, Math.round(1.5 * 1024 ** 3));
        assert.strictEqual(seen[0].auth, 'Bearer test-backupDebrid');
        seen.length = 0;
        const m = await backupDebrid.unrestrictMagnet('magnet:?xt=urn:btih:abc', '', 'abc');
        assert.strictEqual(m.success, true);
        assert.deepStrictEqual(seen.map(s => new URL(s.url).pathname), ['/api/v1/torrents/add', '/api/v1/torrents/info', '/api/v1/generate/link']);
    } finally {
        global.fetch = realFetch;
    }
    assert.strictEqual(backupDebrid._parseSize('1.50 GB'), Math.round(1.5 * 1024 ** 3));
    assert.ok(backupDebrid._isEpisode('Show.S01E01-E03.1080p.mkv', 1, 2) && !backupDebrid._isEpisode('Show.S01E12.mkv', 1, 2));
    assert.strictEqual(backupDebrid._parseSize('n/a'), 0);
});

test('order_locked series: stale fetched_at is served from raggae without hitting the online catalog', async () => {
    const stale = '2020-01-01T00:00:00.000Z';
    items.set('imdb:tt0397306', {
        catalog_id: 'imdb:tt0397306', category: 'tv', title: 'American Dad!', year: 2005,
        external_ids: { imdb: 'tt0397306', tmdb: 1433, tmdb_type: 'tv' },
        raw_enrichment: {
            tmdb: {
                'en-US': {
                    id: 1433, name: 'American Dad!', order_locked: 'imdb', fetched_at: stale,
                    seasons: [{ season_number: 6, name: 'Season 6', episode_count: 19, air_date: '2010-10-03' }],
                    season_details: {
                        '6': {
                            name: 'Season 6', order_locked: 'imdb', fetched_at: stale,
                            episodes: [{ episode_number: 1, name: '100 A.D.', air_date: '2010-10-03' }]
                        }
                    }
                }
            }
        }
    });
    xref.set('tmdb:tv:1433', 'imdb:tt0397306');
    calls.length = 0;
    const det = await handlers['get-catalog-tv']({}, { id: 'imdb:tt0397306', language: 'en-US' });
    assert.strictEqual(det.source, 'raggae');
    assert.strictEqual(det.data.seasons[0].episode_count, 19);
    const sea = await handlers['get-catalog-tv-season']({}, { id: 'imdb:tt0397306', seasonNumber: 6, language: 'en-US' });
    assert.strictEqual(sea.source, 'raggae');
    assert.strictEqual(sea.data.episodes[0].name, '100 A.D.');
    assert.strictEqual(outside().length, 0, 'order_locked series must not call the online catalog');
});

(async () => {
    let failed = 0;
    for (const [name, fn] of tests) {
        try {
            await fn();
            console.log(`✓ ${name}`);
        } catch (e) {
            failed++;
            console.error(`✗ ${name}\n  ${e.stack}`);
        }
    }
    fs.rmSync(process.env.TRAILER_CACHE_DIR, { recursive: true, force: true });
    if (failed) {
        console.error(`\n${failed} FAILED`);
        process.exit(1);
    }
    console.log('\nALL CATALOG READ-THROUGH TESTS PASSED');
})();
