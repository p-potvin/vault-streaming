// tests/test_release_numbers.js — a series our catalog numbers in its own order, asked for by the releases' numbers.
//
//   node tests/test_release_numbers.js

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'vs-numbers-'));
process.env.APPDATA = data;
process.env.STREAMING_SITES = 'https://site.test/{path}';
fs.mkdirSync(path.join(data, 'vault-streaming'));

const stub = (file, exports) => { const id = require.resolve(file); require.cache[id] = { id, filename: id, loaded: true, exports }; };
const ep = (id, n, name) => ({ id, episode_number: n, name });
const blob = { id: 7, order_locked: 'imdb', season_details: {
    0: { episodes: [ep(1, 1, 'A Special')] },
    1: { episodes: [ep(null, 1, 'Opening Night'), ep(12, 2, 'Hot Water')] },
    2: { episodes: [ep(21, 1, 'Productive Panic'), ep(22, 2, 'Echoes (2)')] },
} };
const online = { '': { seasons: [0, 1, 2, 3, 4].map(season_number => ({ season_number })) },
    '?append_to_response=season/1,season/2,season/3,season/4': { 'season/1': { episodes: [] }, 'season/2': { episodes: [{ id: 11, episode_number: 1 }, { id: 12, episode_number: 2 }] },
        'season/3': { episodes: [] }, 'season/4': { episodes: [{ id: 21, episode_number: 1 }, { id: 22, episode_number: 2 }] } } };
let requests = 0, up = true;
const item = { catalog_id: 'imdb:tt0000007', title: 'Show', external_ids: { imdb: 'tt0000007', tmdb: 7 }, raw_enrichment: { tmdb: { 'en-US': blob } } };
stub('../src/catalog', {
    findCatalogItem: async (id) => (String(id) === '7' ? item : String(id) === '8' ? { ...item, raw_enrichment: { tmdb: { 'en-US': { ...blob, order_locked: undefined } } } } : null),
    _internals: { catalogHeaders: () => ({}), fetchWithTimeout: async (url) => { requests++; return { ok: up, status: up ? 200 : 503, json: async () => online[url.replace(/^.*\/tv\/7/, '')] }; } },
});
stub('../src/raggae', { ingest: async (i) => { blob.release_numbers = i.raw_enrichment.tmdb['en-US'].release_numbers; } });
const asked = [];
let answer = () => ({ releases: [] });
const client = require('../src/debrid/client');
stub('../src/debrid/client', { ...client, configured: () => true, ask: async (route, body) => { asked.push({ route, body }); return answer(route, body); } });
stub('../src/telemetry/debrid-stats', { recordResolve() {}, recordSelection() {}, recordOutcome() {}, codeOf: s => s });

(async () => {
    const { releaseEpisode, namedEpisode, recall } = require('../src/release-numbers');
    const at = async (...a) => { const r = await releaseEpisode(...a); return r && [r.season, r.episode]; };

    // the online catalog away: unknown, and asked again the next time
    up = false;
    assert.strictEqual(await at(7, 2, 1), null);
    up = true;
    assert.deepStrictEqual(await at(7, 2, 1), [4, 1]);
    requests = 0;
    assert.deepStrictEqual([await at(7, 2, 2), await at(7, 1, 2)], [[4, 2], [2, 2]]);
    assert.deepStrictEqual(await at(7, 1, 1), [2, 1], 'an episode without an id: by the one beside it');
    assert.strictEqual(await at(7, 9, 1), null);
    assert.strictEqual(await at(8, 2, 1), null, 'a series in no order of its own is left as it is');
    assert.strictEqual(requests, 0, 'kept on the series');

    const want = await releaseEpisode(7, 2, 1);
    for (const [name, is] of [['Show.S04E01.Productive.Panic.1080p.mkv', 'ours'], ['Show - S02E01 - Hot Water.mkv', 'other'], ['Show S04E01 1080p WEB', null],
        ['Pack/Show 4x01 Productive Panic.mkv', 'ours'], ['Show S04 1080p Hot Water', null], ['Show.S04E01.Hot.Waterfall.mkv', null]]) assert.strictEqual(namedEpisode(name, want), is, name);

    const handlers = {};
    const ipcMain = { handle: (n, fn) => { handlers[n] = a => fn({}, a); } };
    require('../src/debrid/search').registerSearchHandlers(ipcMain);
    require('../src/debrid/stream').registerStreamHandlers(ipcMain);
    require('../src/streaming-sites').registerStreamingSites(ipcMain);
    const watch = (id, s, e) => `http://127.0.0.1:1/v1/watch/${Buffer.from(JSON.stringify(['p', id, id, s, e])).toString('base64url')}.sig/x.mkv`;
    const rel = (id, title, s, e, ready = true) => ({ id, title, ready, services: ready ? ['torbox'] : [], fit: 'exact', watch: watch(id, s, e) });
    const search = () => handlers['search-torrents']({ movieTitle: 'Show', tmdbId: 7, mediaType: 'tv', season: 2, episode: 1 });

    // asked by the releases' number; another episode's name is left out; one question is enough when something is ready
    answer = () => ({ releases: [rel('a', 'Show S04E01 1080p', 4, 1), rel('b', 'Show S04E01 Hot Water', 4, 1)] });
    let r = await search();
    assert.deepStrictEqual(r.torrents.map(t => t.id), ['a']);
    assert.deepStrictEqual(asked.map(a => [a.body.season, a.body.episode]), [[4, 1]]);

    // nothing ready: our own number too, only what names the episode
    asked.length = 0;
    answer = (_, b) => ({ releases: b.season === 4 ? [rel('c', 'Show S04E01', 4, 1, false)] : [rel('d', 'Show S02E01 Productive Panic', 2, 1), rel('e', 'Show S02E01 720p', 2, 1)] });
    r = await search();
    assert.deepStrictEqual(r.torrents.map(t => t.id), ['c', 'd']);
    assert.deepStrictEqual([recall(watch('c', 4, 1)).season, recall(watch('d', 2, 1)).season], [4, 2]);

    // fetched by the number it was found with
    asked.length = 0;
    answer = () => ({ state: 'downloading', job: { id: 'j', progress: 1 }, release: rel('c', 'Show S04E01', 4, 1, false) });
    await handlers['backup-debrid-stream']({ releases: ['c', 'd'], season: 2, episode: 1 });
    assert.deepStrictEqual([asked[0].body.releases, asked[0].body.season, asked[0].body.episode], [['c'], 4, 1]);

    // what opens is another episode: the next source is tried
    const opens = name => { answer = () => ({ state: 'ready', service: 'torbox', name }); };
    const open = (url, media) => handlers['debrid-stream-torrent']({ url, media });
    opens('Show.S04E01.Hot.Water.mkv');
    assert.strictEqual((await open(watch('c', 4, 1))).reason, 'no-episode');
    opens('Show.S04E01.mkv');
    assert.strictEqual((await open(watch('c', 4, 1))).success, true);

    // a source the watch history kept from before, under our number
    const media = { tmdbId: 7, season: 2, episode: 1 };
    opens('Show.S02E01.mkv');
    assert.strictEqual((await open(watch('old', 2, 1), media)).success, false);
    assert.strictEqual((await open(watch('new', 4, 1), media)).success, true);
    opens('Show.S02E01.Productive.Panic.mkv');
    assert.strictEqual((await open(watch('old', 2, 1), media)).success, true);

    assert.deepStrictEqual(await handlers['streaming-sites']({ mediaType: 'tv', tmdbId: 7, season: 2, episode: 1 }), ['https://site.test/tv/7/4/1']);
    assert.deepStrictEqual(await handlers['streaming-sites']({ mediaType: 'movie', tmdbId: 9 }), ['https://site.test/movie/9']);
    fs.rmSync(data, { recursive: true, force: true });
    console.log('release numbers: all checks pass');
    process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
