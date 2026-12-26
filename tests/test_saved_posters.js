// tests/test_saved_posters.js — a history entry keeps a real poster, never the placeholder or a link with a page in front.
//
//   node tests/test_saved_posters.js

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { realPoster, fromWebLinks } = require('../src/image-links');

const PIC = 'https://image.tmdb.org/t/p/w500/abc.jpg';
const PIC2 = 'https://image.tmdb.org/t/p/w780/def.jpg';
const TV_PAGE = 'https://appassets.androidplatform.net/vw';
const PLACEHOLDER = 'file:///C:/Users/x/AppData/Local/Programs/Vault%20Streaming/resources/app.asar/public/poster_placeholder.svg';

assert.strictEqual(realPoster(PIC), PIC);
assert.strictEqual(realPoster(TV_PAGE + PIC), PIC);
assert.strictEqual(realPoster(`${TV_PAGE}http://127.0.0.1:8750/v1/artwork/imdb:tt1`), 'http://127.0.0.1:8750/v1/artwork/imdb:tt1');
assert.strictEqual(realPoster('file:///F:/films/a.jpg'), 'file:///F:/films/a.jpg');
for (const none of [PLACEHOLDER, 'public/poster_placeholder.svg', 'http://100.1.1.1:8722/public/poster_placeholder.svg', 'data:image/png;base64,AA', '', null, undefined, 3]) {
    assert.strictEqual(realPoster(none), null, String(none));
}
// what the TV app sends back: its page, its proxy path, then the server's picture route
assert.strictEqual(fromWebLinks(`{"poster":"${TV_PAGE}/api/img?u=${encodeURIComponent(PIC)}"}`), `{"poster":"${PIC}"}`);

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vs-posters-'));
(async () => {
    const at = (d) => `2026-12-${d}T10:00:00.000Z`;
    const show = (e, poster, d) => ({ key: `tv:1433:s17e${e}`, mediaType: 'tv', tmdbId: 1433, title: 'A Show', season: 17, episode: e, poster, lastWatched: at(d) });
    const items = [show(15, PLACEHOLDER, 26), show(9, null, 24), show(5, TV_PAGE + PIC, 23), show(1, PIC2, 20),
        { key: 'movie:62', mediaType: 'movie', tmdbId: 62, title: 'A Film', poster: TV_PAGE + PIC2, lastWatched: at(22) },
        { key: 'movie:63', mediaType: 'movie', tmdbId: 63, title: 'No Picture', poster: null, lastWatched: at(21) }];
    fs.writeFileSync(path.join(dir, 'vault-watch-history.json'), JSON.stringify({ items: Object.fromEntries(items.map(i => [i.key, i])) }));

    const handlers = {};
    const history = require('../src/watch-history');
    history.registerWatchHistoryHandlers({ handle: (ch, fn) => { handlers[ch] = fn; } }, { getPath: () => dir });
    const all = async () => Object.fromEntries((await handlers['watch-history:get-all']({}, {})).items.map(i => [i.key, i.poster]));

    assert.deepStrictEqual(await all(), {
        'tv:1433:s17e15': PIC, 'tv:1433:s17e9': PIC, 'tv:1433:s17e5': PIC, 'tv:1433:s17e1': PIC2,   // most recent real one
        'movie:62': PIC2, 'movie:63': null,
    });
    // the next episode, started from a page that had only the placeholder
    await handlers['watch-history:set-progress']({}, { mediaType: 'tv', tmdbId: 1433, title: 'A Show', season: 17, episode: 16, positionSec: 60, durationSec: 1300, poster: PLACEHOLDER });
    assert.ok([PIC, PIC2].includes((await all())['tv:1433:s17e16']));
    await handlers['watch-history:mark-watched']({}, { mediaType: 'movie', tmdbId: 62, title: 'A Film', poster: null });
    assert.strictEqual((await all())['movie:62'], PIC2);
    // written to the file, so the other process and the next start have it too
    history.flushNow();
    const saved = JSON.parse(fs.readFileSync(path.join(dir, 'vault-watch-history.json'), 'utf8')).items;
    assert.strictEqual(saved['tv:1433:s17e15'].poster, PIC);
    console.log('saved posters: all checks pass');
})().then(() => 0, (e) => { console.error(e); return 1; }).then((code) => { fs.rmSync(dir, { recursive: true, force: true }); process.exit(code); });
