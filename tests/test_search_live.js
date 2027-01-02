// tests/test_search_live.js — sources shown as they land, and the titles searched by (Fri, 01 Jan 2027).
//
//   node tests/test_search_live.js

const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'vs-live-'));
process.env.APPDATA = data;
fs.mkdirSync(path.join(data, 'vault-streaming'));
process.env.VAULT_DEBRID_TOKEN = 'test-token';
const titles = { 'en-US': 'Bad Monkey', 'fr-FR': 'La malédiction du singe' };
require.cache[require.resolve('../src/catalog')] = { exports: { findCatalogItem: async () => null, readThroughDetails: async (_id, _c, lang) => ({ data: { name: titles[lang] } }) } };
require.cache[require.resolve('../src/release-numbers')] = { exports: { releaseEpisode: async () => null, namedEpisode: () => null, remember() { }, releaseKey: () => '' } };
require.cache[require.resolve('../src/telemetry/debrid-stats')] = { exports: { recordResolve() { }, codeOf: () => 'TB' } };
console.log = ((print) => (...a) => (/^(ok|FAIL)/.test(a[0]) ? print(...a) : undefined))(console.log);

const wait = ms => new Promise(r => setTimeout(r, ms));
const releases = (n, from = 0, o = {}) => Array.from({ length: n }, (_, i) => ({ id: `r${from + i}`, title: `Bad Monkey S02E05 1080p ${from + i}`, height: 1080, ready: true,
    services: ['torbox'], languages: [], fit: 'exact', watch: `http://x/v1/watch/${from + i}.s/a.mkv`, ...o }));
const asked = [];
let script = [];            // [ms, event, releases]: the gateway's answer
let hungUp = 0;
const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', c => { body += c; }).on('end', async () => {
        asked.push(JSON.parse(body));
        res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
        let ended = false;
        res.on('close', () => { if (!ended) hungUp++; });
        for (const [ms, event, list] of script) {
            await wait(ms);
            if (event === 'cut') { ended = true; res.destroy(); return; }
            const text = `event: ${event}\ndata: ${JSON.stringify(event === 'failed' ? { error: 'no' } : { releases: list })}\n\n`;
            res.write(text.slice(0, 40)); await wait(5); res.write(text.slice(40));      // in two pieces, as a network may
        }
        ended = true;
        res.end();
    });
});

(async () => {
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    process.env.VAULT_DEBRID_URL = `http://127.0.0.1:${server.address().port}`;
    const search = require('../src/debrid/search');
    let handler = null;
    search.registerSearchHandlers({ handle: (_n, fn) => { handler = fn; } });
    const pushed = [];
    const run = async (o) => {
        pushed.length = 0;
        const t0 = Date.now();
        const r = await handler({ sender: { send: (channel, p) => pushed.push([Date.now() - t0, channel, p]) } },
            { movieTitle: 'La malédiction du singe', tmdbId: 'tt0000009', mediaType: 'tv', season: 2, episode: 5, ...o });
        return { ...r, ms: Date.now() - t0 };
    };
    let failed = 0;
    const test = async (name, fn) => { try { await fn(); console.log(`ok   ${name}`); } catch (e) { failed++; console.log(`FAIL ${name}\n     ${e.message}`); } };

    await test('the list so far is pushed while the search runs, then the whole of it is answered', async () => {
        script = [[20, 'update', releases(3)], [900, 'update', releases(5)], [700, 'done', releases(9)]];
        const r = await run({ progress: 'p1' });
        assert.deepStrictEqual(pushed.map(([, c, p]) => [c, p.id, p.torrents.length]), [['search-torrents-progress', 'p1', 3], ['search-torrents-progress', 'p1', 5]]);
        assert.ok(pushed[0][0] < 400, `the first after ${pushed[0][0]} ms`);
        assert.deepStrictEqual([r.torrents.length, r.partial], [9, undefined]);
    });
    await test('an app that takes its list in one piece gets it when there is enough, without the slow indexes', async () => {
        script = [[20, 'update', releases(10)], [6000, 'done', releases(40)]];
        hungUp = 0;
        const r = await run({});
        assert.ok(r.ms < 2500, `after ${r.ms} ms`);
        assert.deepStrictEqual([r.torrents.length, r.partial, pushed.length], [10, true, 0]);
        await wait(50);
        assert.strictEqual(hungUp, 1, 'the gateway is not listened to any longer');
    });
    await test('too few, or none in the language, or everything asked for: the whole search', async () => {
        script = [[20, 'update', releases(2, 0, { ready: false })], [2200, 'done', releases(4)]];
        assert.strictEqual((await run({})).torrents.length, 4);
        script = [[20, 'update', releases(10, 0, { languages: ['en'] })], [2200, 'done', releases(12)]];
        assert.strictEqual((await run({ lang: 'fr' })).torrents.length, 12);
        script = [[20, 'update', releases(10)], [2200, 'done', releases(13)]];
        assert.strictEqual((await run({ all: true })).torrents.length, 13);
    });
    await test('a gateway that breaks off: what had landed is used; nothing landed is a failure', async () => {
        script = [[20, 'update', releases(4)], [50, 'cut']];
        assert.strictEqual((await run({ progress: 'p2' })).torrents.length, 4);
        script = [[20, 'failed']];
        assert.deepStrictEqual([(await run({ progress: 'p3' })).success], [false]);
    });
    await test('English audio is searched by the English title only, French audio by both', async () => {
        script = [[5, 'done', releases(1)]];
        asked.length = 0;
        await run({ progress: 'a', lang: 'en' });
        await run({ progress: 'b', lang: 'fr' });
        await run({ progress: 'c' });
        await run({ progress: 'e', lang: 'fr', movieTitle: 'Bad Monkey' });      // the app in English, French audio
        assert.deepStrictEqual(asked.map(q => [q.title, q.aliases]), [['Bad Monkey', undefined], ['Bad Monkey', ['La malédiction du singe']], ['Bad Monkey', undefined], ['Bad Monkey', ['La malédiction du singe']]]);
    });
    await test('the web server\'s ceiling holds for what is pushed too', async () => {
        search.offerOnly(t => !/ 1$/.test(t.desc));
        script = [[20, 'update', releases(3)], [20, 'done', releases(3)]];
        await run({ progress: 'd' });
        assert.strictEqual(pushed[0][2].torrents.length, 2);
    });
    server.close(); server.closeAllConnections();
    fs.rmSync(data, { recursive: true, force: true });
    process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
