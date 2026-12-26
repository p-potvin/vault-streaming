// tests/test_list_disk_cache.js — Discover's stored lists (src/catalog.js cachedList) are answered from the last copy on
// disk at once and refreshed in the background; a person's titles (personCredits) come from the online catalog's combined credits.
// Offline: the gateway and the online catalog are stubbed.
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

// the cast catalog (vault-raggae): Keanu Reeves's credits, named as /v1/cast/person names them
const castCalls = [];
raggae.castSearch = async (q) => { castCalls.push(`search:${q}`); return [{ person_id: 'tmdb:6384', name: 'Keanu Reeves' }]; };
raggae.castPerson = async (pid) => {
    castCalls.push(`person:${pid}`);
    if (pid !== 'tmdb:6384') return null;
    return { person_id: 'tmdb:6384', name: 'Keanu Reeves', credits: [
        { catalog_id: 'imdb:tt0133093', category: 'movie', kind: 'cast', title: 'The Matrix', year: 1999, poster_url: 'https://image.tmdb.org/t/p/w500/m.jpg' },
        { catalog_id: 'imdb:tt2911666', category: 'movie', kind: 'cast', title: 'John Wick', year: 2014, poster_url: 'https://image.tmdb.org/t/p/w500/j.jpg' },
        { catalog_id: 'imdb:tt0133093', category: 'movie', kind: 'crew', job: 'Producer', title: 'The Matrix', year: 1999 },
        { catalog_id: 'imdb:tt9999999', category: 'tv', kind: 'guest', title: 'A talk show', year: 2020 },
        { catalog_id: 'imdb:tt2321405', category: 'movie', kind: 'crew', job: 'Director', title: 'Man of Tai Chi', year: 2013, poster_url: 'https://image.tmdb.org/t/p/w500/t.jpg' },
    ] };
};
let itemsRoute = true;
raggae.getItems = async (ids) => itemsRoute ? ids.filter(i => i !== 'imdb:tt2321405').map(cid => ({
    catalog_id: cid, category: 'movie', title: cid === 'imdb:tt0133093' ? 'The Matrix' : 'John Wick',
    votes: cid === 'imdb:tt0133093' ? 2000000 : 700000, rating: 8.7, genres: ['Action'],
    poster_url: 'https://image.tmdb.org/t/p/w500/x.jpg', external_ids: { imdb: cid.slice(5) } })) : null;
const catalogCalls = [];
global.fetch = async url => { catalogCalls.push(String(url)); return { ok: false, status: 404, json: async () => ({}) }; };

const catalog = require('../src/catalog');
const { cachedList, listCache, personCredits } = catalog._internals;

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

        // 4. A person's titles: from the cast catalog (by tmdbId, else by name), most voted first, cast or directed
        const cast = await personCredits({ id: 6384, name: 'Keanu Reeves', role: 'cast' });
        assert.ok(cast.success);
        assert.deepStrictEqual(cast.results.map(c => c.title), ['The Matrix', 'John Wick'], 'no guest spot, no crew credit');
        assert.strictEqual(cast.results[0].rating, '8.7', 'the catalog item makes the card');
        assert.deepStrictEqual(castCalls, ['person:tmdb:6384'], 'the tmdbId is enough');
        castCalls.length = 0;
        const byName = await personCredits({ name: 'Keanu Reeves', role: 'director' });
        assert.deepStrictEqual(byName.results.map(c => c.title), ['Man of Tai Chi'], 'named from the credit itself');
        assert.deepStrictEqual(castCalls, ['search:Keanu Reeves', 'person:tmdb:6384']);
        itemsRoute = false;   // a gateway older than 0.59.0: the credits' own names
        const older = await personCredits({ id: 6384, role: 'cast' });
        assert.deepStrictEqual(older.results.map(c => c.title).sort(), ['John Wick', 'The Matrix']);
        assert.strictEqual(catalogCalls.length, 0, 'The online catalog is never asked');
        console.log('✓ a person’s titles come from the cast catalog: by tmdbId or name, cast or directed');
    } finally {
        await new Promise(r => setTimeout(r, 50));   // the last background write
        fs.rmSync(dir, { recursive: true, force: true });
    }
})().then(() => process.exit(0), e => { console.error(e); process.exit(1); });
