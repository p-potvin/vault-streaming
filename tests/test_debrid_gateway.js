// tests/test_debrid_gateway.js — searching, opening and fetching through the debrid gateway, against a stand-in one.
//
//   node tests/test_debrid_gateway.js

const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'vs-gateway-'));
process.env.APPDATA = data;
fs.mkdirSync(path.join(data, 'vault-streaming'));
process.env.VAULT_DEBRID_TOKEN = 'test-token';
const H = 'c'.repeat(40);
const asked = [];
let answer = () => ({});
const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', c => { body += c; }).on('end', () => {
        const q = { route: `${req.method} ${req.url}`, token: req.headers.authorization, body: body ? JSON.parse(body) : null };
        asked.push(q);
        const [status, out] = [].concat(answer(q)).length === 2 && Array.isArray(answer(q)) ? answer(q) : [200, answer(q)];
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(out));
    });
});

(async () => {
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    const base = process.env.VAULT_DEBRID_URL = `http://127.0.0.1:${server.address().port}`;
    const probes = {};
    require.cache[require.resolve('../src/source-probe')] = { exports: { probeSource: async (url) => { if (!probes[url]) throw new Error('no answer'); return JSON.stringify({ streams: probes[url] }); } } };
    require.cache[require.resolve('../src/catalog')] = { exports: { readThroughDetails: async () => null, findCatalogItem: async () => null } };
    const handlers = {};
    const ipcMain = { handle: (name, fn) => { handlers[name] = (arg) => fn({}, arg); } };
    require('../src/debrid/search').registerSearchHandlers(ipcMain);
    require('../src/debrid/stream').registerStreamHandlers(ipcMain);
    require('../src/debrid/proxy-handlers').registerProxyHandlers(ipcMain);
    const watch = `${base}/v1/watch/abc.def/Show.mkv`;
    const release = { id: H, hash: H, title: 'Show S02E04 1080p', height: 1080, ready: true, services: ['torbox'], fit: 'exact', watch };

    // search
    answer = () => ({ releases: [release] });
    let r = await handlers['search-torrents']({ movieTitle: 'Show', tmdbId: 'tt0000001', mediaType: 'tv', season: 2, episode: 4 });
    assert.deepStrictEqual([r.success, r.torrents[0].url, r.torrents[0].name], [true, watch, '[TB⚡] 1080p']);
    assert.deepStrictEqual(asked.pop(), { route: 'POST /v1/search', token: 'Bearer test-token', body: { tag: 'streaming', kind: 'series', imdb: 'tt0000001', title: 'Show', season: 2, episode: 4 } });
    answer = () => ({ releases: [] });
    assert.strictEqual((await handlers['search-torrents']({ movieTitle: 'Show', tmdbId: 'tt0000001' })).success, false);

    // open: by its address, always at our own gateway; a refusal says which
    answer = () => ({ state: 'ready', service: 'alldebrid', name: 'Show.S02E04.mkv', url: 'https://cdn.test/x', release });
    r = await handlers['debrid-stream-torrent']({ url: watch.replace(base, 'http://somewhere.else:1') });
    assert.strictEqual(r.success, true);
    assert.strictEqual(asked.pop().route, 'GET /v1/watch/abc.def/Show.mkv');
    // a link saved before the gateway
    r = await handlers['debrid-stream-torrent']({ url: `comet:/playback/${H}/0/3/2/4?torrent_name=Show.S02` });
    assert.deepStrictEqual([r.streamUrl, r.sourceUrl], [watch, watch]);
    assert.deepStrictEqual(asked.pop().body, { hash: H, name: 'Show.S02', season: 2, episode: 4, download: false });
    answer = () => ({ state: 'failed', reason: 'blocked', message: 'no' });
    r = await handlers['debrid-stream-torrent']({ url: watch });
    assert.deepStrictEqual([r.success, r.refused, r.placeholder, r.notCached], [false, true, false, true]);
    asked.length = 0;
    r = await handlers['debrid-stream-torrent']({ url: 'https://cdn.test/file.mkv', hash: H });
    assert.deepStrictEqual([r.success, asked.length], [false, 0]);

    // the language: only when every track names one, and none is it
    answer = () => ({ state: 'ready', service: 'alldebrid', name: 'x.mkv', url: 'https://cdn.test/x', release });
    const audio = (...langs) => langs.map(l => ({ codec_type: 'audio', tags: l ? { language: l } : {} }));
    for (const [tracks, lang, wrong] of [[audio('rus'), 'en', true], [audio('rus', 'eng'), 'en', false], [audio('rus', null), 'en', false], [audio('rus'), 'multi', false], [null, 'en', false],
        [[{ codec_type: 'audio', tags: { title: 'VFF 5.1' } }], 'fr', false], [[{ codec_type: 'audio', tags: { title: 'VFF 5.1' } }], 'en', true], [audio('rus'), null, false]]) {
        probes[watch] = tracks;
        r = await handlers['debrid-stream-torrent']({ url: watch, lang });
        assert.deepStrictEqual([r.success, !!r.wrongLanguage, r.streamUrl], [!wrong, wrong, watch], JSON.stringify([tracks, lang]));
    }

    // fetch: starts, is followed, plays the release that was fetched
    answer = q => (q.route === 'POST /v1/play' && q.body.download !== false ? { state: 'downloading', job: { id: 'j-1', progress: 1.4, eta: 90 }, release: { ...release, ready: false, services: [] } } : {});
    r = await handlers['backup-debrid-stream']({ releases: [H, 'r-2'], magnet: 'magnet:?xt=urn:btih:x', season: 2, episode: 4 });
    assert.deepStrictEqual([r.success, r.downloading, r.torrentId, r.progress, r.source.hash], [false, true, 'j-1', 1, H]);
    assert.deepStrictEqual(asked.pop().body, { releases: [H, 'r-2'], season: 2, episode: 4, download: true });
    answer = () => ({ id: 'j-1', state: 'downloading', progress: 50 });
    r = await handlers['backup-debrid-stream']({ torrentId: 'j-1' });
    assert.deepStrictEqual([r.progress, r.source.hash, asked.pop().route], [50, H, 'GET /v1/jobs/j-1']);
    answer = q => (q.route.startsWith('GET') ? { id: 'j-1', state: 'ready' } : { state: 'ready', service: 'torbox', name: 'x.mkv', size: 5, release });
    r = await handlers['backup-debrid-stream']({ torrentId: 'j-1', season: 2, episode: 4 });
    assert.deepStrictEqual([r.success, r.streamUrl, asked.pop().body.download], [true, watch, false]);
    answer = () => ({ id: 'j-1', state: 'failed', reason: 'dead', message: 'gone' });
    r = await handlers['backup-debrid-stream']({ torrentId: 'j-1' });
    assert.deepStrictEqual([r.success, r.ended, r.error], [false, true, 'gone']);

    // the downloader
    answer = () => ({ state: 'ready', service: 'alldebrid', files: [{ url: 'https://cdn.test/f', name: 'f.zip', size: 9 }], tried: [] });
    assert.deepStrictEqual(await handlers['debrid-unrestrict-url']({ link: 'https://host.test/f' }), { success: true, download: 'https://cdn.test/f', filename: 'f.zip', filesize: 9, isMagnet: false });
    answer = () => ({ state: 'failed', reason: 'unsupported', files: [], tried: [] });
    assert.strictEqual((await handlers['debrid-unrestrict-url']({ link: 'https://host.test/f' })).error, 'link_not_allowed');

    // the gateway away
    server.close(); server.closeAllConnections();
    r = await handlers['debrid-stream-torrent']({ url: watch });
    assert.deepStrictEqual([r.success, r.error], [false, 'The debrid gateway does not answer.']);
    r = await handlers['backup-debrid-stream']({ torrentId: 'j-1' });
    assert.ok(!r.ended && !r.success, 'asked again by the caller');
    fs.rmSync(data, { recursive: true, force: true });
    console.log('debrid gateway: all checks pass');
    process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
