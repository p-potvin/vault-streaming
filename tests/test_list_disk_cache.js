// tests/test_list_disk_cache.js — Discover's stored lists (src/tmdb.js cachedList) are answered from the last copy on
// disk at once and refreshed in the background; a person's titles (personCredits) come from TMDB's combined credits.
// Offline: the gateway and TMDB are stubbed.
//
//   node tests/test_list_disk_cache.js

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vs-lists-'));
process.env.VS_LIST_CACHE_DIR = dir;
process.env.TMDB_BEARER_TOKEN = process.env.TMDB_BEARER_TOKEN || 'test-token';

const raggae = require('../src/raggae');
let gets = 0;
let heads = 0;
let answer = [{ catalog_id: 'imdb:tt1', title: 'One' }];
raggae.getList = async (key, { limit }) => {
    if (limit < 500) heads++; else gets++;
    await new Promise(r => setTimeout(r, 20));
    return { items: limit < 500 ? answer.slice(0, 1) : answer };
};
raggae.byExternal = async () => null;

const urls = [];
global.fetch = async url => {
    urls.push(String(url).replace(/\?.*$/, '').replace('https://api.themoviedb.org/3', ''));
    if (/\/search\/person/.test(url)) return { ok: true, status: 200, json: async () => ({ results: [{ id: 6384, name: 'Keanu Reeves' }] }) };
    if (/\/person\/6384\/combined_credits/.test(url)) return { ok: true, status: 200, json: async () => ({
        cast: [
            { id: 603, media_type: 'movie', title: 'The Matrix', vote_count: 26000, release_date: '1999-03-31', genre_ids: [28] },
            { id: 245891, media_type: 'movie', title: 'John Wick', vote_count: 19000, genre_ids: [28] },
            { id: 603, media_type: 'movie', title: 'The Matrix', vote_count: 26000 },                          // twice in the list
            { id: 1, media_type: 'tv', name: 'An awards show', vote_count: 900, episode_count: 1 },           // one episode
            { id: 2, media_type: 'tv', name: 'A talk show', vote_count: 500, episode_count: 40, genre_ids: [10767] },
        ],
        crew: [{ id: 99, media_type: 'movie', title: 'Man of Tai Chi', job: 'Director', vote_count: 700 }],
    }) };
    return { ok: false, status: 404, json: async () => ({}) };
};

const tmdb = require('../src/tmdb');
const { cachedList, listCache, personCredits } = tmdb._internals;

(async () => {
    try {
        // 1. First read: the head of the list at once, the whole list behind it, then kept on disk
        answer = [{ catalog_id: 'imdb:tt1', title: 'One' }, { catalog_id: 'imdb:tt9', title: 'Nine' }];
        const first = await cachedList('vs:discover:movie:all:CA');
        assert.deepStrictEqual(first, answer.slice(0, 1), 'the head first');
        assert.strictEqual(heads, 1);
        await new Promise(r => setTimeout(r, 100));   // the whole list and its disk write are not awaited
        assert.strictEqual(gets, 1, 'the whole list read behind it');
        assert.deepStrictEqual(await cachedList('vs:discover:movie:all:CA'), answer, 'then the whole list');
        const files = fs.readdirSync(dir);
        assert.strictEqual(files.length, 1, 'one file on disk');
        console.log('✓ a list never read here: its head at once, the whole list behind it, kept on disk');

        // 2. A new run (memory empty): the disk copy is answered without asking the gateway while it is fresh
        listCache.clear();
        const again = await cachedList('vs:discover:movie:all:CA');
        assert.deepStrictEqual(again, answer);
        assert.strictEqual(gets, 1, 'no gateway call for a fresh disk copy');
        console.log('✓ the disk copy answers a new run at once');

        // 3. An old copy is answered at once and fetched again in the background (once, however many reads)
        listCache.clear();
        const file = path.join(dir, files[0]);
        fs.writeFileSync(file, JSON.stringify({ ts: Date.now() - 3600 * 1000, items: answer }));
        answer = [{ catalog_id: 'imdb:tt2', title: 'Two' }];
        const t0 = Date.now();
        const stale = await cachedList('vs:discover:movie:all:CA');
        const stale2 = await cachedList('vs:discover:movie:all:CA');
        assert.ok(Date.now() - t0 < 15, 'not waiting on the gateway');
        assert.strictEqual(stale[0].title, 'One');
        assert.strictEqual(stale2[0].title, 'One');
        await new Promise(r => setTimeout(r, 120));
        assert.strictEqual(gets, 2, 'one background fetch');
        assert.strictEqual((await cachedList('vs:discover:movie:all:CA'))[0].title, 'Two', 'the refreshed copy next time');
        console.log('✓ an old copy is answered at once and refreshed in the background');

        // 4. A person's titles: looked up by name, most voted first, no duplicates, no one-episode or talk shows
        const cast = await personCredits({ name: 'Keanu Reeves', role: 'cast' });
        assert.ok(cast.success);
        assert.deepStrictEqual(cast.results.map(c => c.title), ['The Matrix', 'John Wick']);
        assert.deepStrictEqual(urls.slice(0, 2), ['/search/person', '/person/6384/combined_credits']);
        urls.length = 0;
        const directed = await personCredits({ id: 6384, name: 'Keanu Reeves', role: 'director' });
        assert.deepStrictEqual(directed.results.map(c => c.title), ['Man of Tai Chi']);
        assert.deepStrictEqual(urls, ['/person/6384/combined_credits'], 'an id skips the name lookup');
        console.log('✓ a person\'s titles: by name or id, cast or directed');
    } finally {
        await new Promise(r => setTimeout(r, 50));   // the last background write
        fs.rmSync(dir, { recursive: true, force: true });
    }
})().then(() => process.exit(0), e => { console.error(e); process.exit(1); });
