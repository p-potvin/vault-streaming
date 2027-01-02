// tests/test_unaired.js — an episode that is not out yet, or that its season does not have, is said to be so.
//
//   node tests/test_unaired.js

const assert = require('assert');
const http = require('http');
const { unaired, sayUnaired } = require('../src/unaired');

const ep = (n, date) => ({ episode_number: n, air_date: date });
const season = [ep(1, '2026-12-22'), ep(2, '2026-12-29'), ep(3, '2027-01-05'), ep(4, null)];
const old = [ep(1, '2001-01-01'), ep(2, null)];
const now = new Date(2027, 0, 1, 21);
const at = (episodes, n, when = now) => unaired(1, 1, n, { now: when, readSeason: async () => ({ data: { episodes } }) });

process.env.VAULT_DEBRID_TOKEN = 'test-token';
let episodes = season;
require.cache[require.resolve('../src/catalog')] = { exports: { findCatalogItem: async () => null, readThroughDetails: async () => null,
    readThroughSeason: async () => ({ data: { episodes } }) } };
require.cache[require.resolve('../src/telemetry/debrid-stats')] = { exports: { recordResolve() { }, codeOf: () => 'TB' } };
const print = console.log;
console.log = () => { };

(async () => {
    let failed = 0;
    const test = async (name, fn) => { try { await fn(); print(`ok   ${name}`); } catch (e) { failed++; print(`FAIL ${name}\n     ${e.message}`); } };

    await test('told from the air dates', async () => {
        assert.deepStrictEqual(await at(season, 3), { why: 'not-out', date: '2027-01-05' });
        assert.deepStrictEqual(await at(season, 4), { why: 'not-out', date: null }, 'no date, after one that is not out');
        assert.deepStrictEqual(await at(season, 9), { why: 'no-episode', last: 4 });
        assert.strictEqual(await at(season, 2), null);
        assert.strictEqual(await at(season, 3, new Date(2027, 0, 5, 1)), null, 'the day itself: it may be out');
    });
    await test('nothing is claimed when the catalog does not know', async () => {
        assert.strictEqual(await at(old, 2), null, 'an old episode without a date');
        assert.strictEqual(await at([], 3), null);
        assert.strictEqual(await unaired(1, 1, 3, { readSeason: async () => { throw new Error('away'); } }), null);
        assert.strictEqual(await unaired(1, 1, 3, { readSeason: async () => null }), null);
    });
    await test('in both languages', async () => {
        const u = await at(season, 3);
        assert.strictEqual(sayUnaired(u, 2, 6), "Season 2, episode 6 isn't out yet. It airs on January 5, 2027.");
        assert.strictEqual(sayUnaired(u, 2, 6, true), "L'épisode 6 de la saison 2 n'est pas encore sorti. Il sort le 5 janvier 2027.");
        assert.strictEqual(sayUnaired({ why: 'no-episode', last: 10 }, 2, 14), 'Season 2 has no episode 14: it has 10.');
    });

    // the search, against a stand-in gateway
    let found = [];
    const server = http.createServer((q, r) => { q.resume().on('end', () => r.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ releases: found }))); });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    process.env.VAULT_DEBRID_URL = `http://127.0.0.1:${server.address().port}`;
    let handler;
    require('../src/debrid/search').registerSearchHandlers({ handle: (_n, fn) => { handler = fn; } });
    const search = (episode) => handler({ sender: { send() { } } }, { movieTitle: 'Show', tmdbId: 'tt0000009', mediaType: 'tv', season: 1, episode });
    const rel = (fit, ready) => ({ id: `${fit}${ready}`, title: 'Show S01 1080p', height: 1080, fit, ready, services: ready ? ['torbox'] : [], languages: [], watch: 'http://x/v1/watch/a.b/a.mkv' });
    const year = new Date().getFullYear();
    episodes = [ep(1, '2001-01-01'), ep(2, `${year + 1}-06-01`)];
    await test('a search for it: packs without it are no answer', async () => {
        found = [rel('pack', true), rel('exact', false)];
        const r = await search(2);
        assert.deepStrictEqual([r.success, r.unaired], [false, 'not-out']);
        assert.match(r.error, /isn't out yet/);
        assert.match(r.errorFr, /pas encore sorti/);
        assert.strictEqual((await search(7)).unaired, 'no-episode');
    });
    await test('one that is out early plays; an episode that is out is searched as before', async () => {
        found = [rel('pack', true), rel('exact', true)];
        assert.deepStrictEqual((await search(2)).torrents.map(t => t.id), ['exacttrue']);
        assert.strictEqual((await search(1)).torrents.length, 2);
    });
    process.exit(failed ? 1 : 0);
})().catch((e) => { print(e.stack); process.exit(1); });
