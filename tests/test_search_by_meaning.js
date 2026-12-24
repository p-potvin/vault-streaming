// tests/test_search_by_meaning.js — a title search that is a description is also answered by meaning (src/tmdb.js
// withMeaning, src/raggae.js find / titlesByMeaning). The gateway is a fake fetch; TMDB is never asked.
const assert = require('assert');
const os = require('os');
const Module = require('module');
const origLoad = Module._load;
Module._load = function (request) {
    if (request === 'electron') return { app: { getPath: () => require('fs').mkdtempSync(require('path').join(os.tmpdir(), 'vs-')), isPackaged: false } };
    return origLoad.apply(this, arguments);
};
delete process.env.TMDB_BEARER_TOKEN;
process.env.RAGGAE_URL = 'http://127.0.0.1:8750';
const item = (id, title, votes, category = 'movie') => ({ catalog_id: id, title, votes, category, year: 1993, genres: ['Comedy'],
    external_ids: { tmdb: Number(id.replace(/\D/g, '')) }, poster_url: `https://img/${id}.jpg` });
const ITEMS = { 'imdb:tt1': item('imdb:tt1', 'Groundhog Day', 700000), 'imdb:tt2': item('imdb:tt2', 'Looping', 9000, 'tv') };
let findLive = true;
const asked = [];
global.fetch = async (url) => {
    const u = new URL(url);
    asked.push(u.pathname + u.search);
    const json = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
    if (u.hostname !== '127.0.0.1') return json({}, 404);
    if (u.pathname === '/v1/find') return findLive ? json({ sections: [{ kind: 'movie', items: [{ id: 'imdb:tt1' }] }, { kind: 'tv', items: [{ id: 'imdb:tt2' }] }] }) : json({}, 404);
    if (u.pathname === '/v1/catalog/items') return json({ items: u.searchParams.get('ids').split(',').map(i => ITEMS[i]) });
    if (u.pathname === '/v1/catalog/search') {
        if (u.searchParams.get('mode') === 'hybrid') return json({ results: u.searchParams.get('category') === 'movie' ? [ITEMS['imdb:tt1']] : [] });
        return json({ results: /the matrix has you/i.test(u.searchParams.get('q')) && u.searchParams.get('category') === 'movie' ? [item('imdb:tt3', 'The Matrix Has You', 900000)] : [] });
    }
    return json({}, 404);
};
const handlers = {};
require('../src/tmdb').registerTmdbHandlers({ handle: (k, f) => { handlers[k] = f; } });
const search = async (query) => { asked.length = 0; return (await handlers['search-tmdb']({}, { query })).results.map(c => c.title); };

(async () => {
    console.log = () => {}; console.warn = () => {};
    assert.deepStrictEqual(await search('movie where a man relives the same day'), ['Groundhog Day', 'Looping']);
    assert.ok(asked.some(a => a.startsWith('/v1/find?') && a.includes('in=movie,tv') && a.includes('scope=general')));
    findLive = false;
    assert.deepStrictEqual(await search('a film where the same day comes back'), ['Groundhog Day'], 'no /v1/find: the search the Ask bar makes');
    assert.deepStrictEqual(await search('xqzw'), [], 'one word is a title, not a description');
    assert.ok(!asked.some(a => a.includes('hybrid')));
    assert.deepStrictEqual(await search('the matrix has you'), ['The Matrix Has You'], 'a known title found by its words is the answer');
    process.stdout.write('✓ search by meaning: descriptions, fallback, titles left alone\n');
    process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
