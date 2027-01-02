// tests/test_stream_picker.js — which sources a play tries, and in what order.
//
//   node tests/test_stream_picker.js

const assert = require('assert');
const path = require('path');

global.window = { appSettings: { streamLang: 'en' } };
global.el = () => null;
const { rankTorrents, buildPlayQueue, mayHaveLanguage, PLAY_QUEUE_MAX } = require('../js/streaming/ranking');
const { asSource } = require('../src/debrid/search');

// an episode as the debrid gateway answers it: single episodes, packs, ready or not
const release = (n, title, o = {}) => ({ id: String(n).repeat(40).slice(0, 40), hash: String(n).repeat(40).slice(0, 40), title, size: 2 * 1024 ** 3, seeders: 20,
    fit: 'exact', ready: false, services: [], languages: [], height: Number((title.match(/(\d{3,4})p/) || [])[1]) || null, watch: `http://pc:8801/v1/watch/${n}.s/x.mkv`, ...o });
const raw = [
    release(1, 'Show.S01.Complete.2160p.BluRay.REMUX', { fit: 'pack', size: 90 * 1024 ** 3 }),
    release(2, 'Show.S01E01.1080p.WEB-DL.x264-NTb', { ready: true, services: ['alldebrid', 'torbox'] }),
    release(3, 'Show.S01.1080p.BluRay.x265', { fit: 'pack', ready: true, services: ['torbox'], size: 20 * 1024 ** 3 }),
    ...[4, 5, 6, 7, 8, 9].map(n => release(n, `Show.S01E01.720p.WEB-DL.x264-G${n}`)),
    release('a', 'Show.S01E01.480p.WEB-DL-NTb'),
    release('b', 'Show S01E01 1080p WEB', { hash: null, id: 'r-1', kind: 'direct', ready: true, services: ['easynews'] }),
];

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

// What search.js hands the renderer, then what stream-flow.js does with it.
function pipeline(list) {
    const torrents = list.map(asSource).map(t => ({ ...t, isDebridCached: !!t.cached }));
    const ranked = rankTorrents(torrents);
    return { torrents, ranked, queue: buildPlayQueue(ranked) };
}

test('a release of the gateway as the apps know it: the service first in its name, a link that keeps working', () => {
    const s = asSource(raw[1]);
    assert.deepStrictEqual([s.name, s.type, s.quality, s.size, s.seeds, s.cached, s.fit], ['[AD⚡] 1080p', '⚡ AD · TB', '1080p', '2.0 GB', '20', true, 'exact']);
    assert.strictEqual(s.url, raw[1].watch);
    const none = asSource(raw[3]);
    assert.deepStrictEqual([none.name, none.cached], ['[TORRENT⬇️] 720p', false]);
    const direct = asSource(raw.at(-1));
    assert.deepStrictEqual([direct.name, direct.hash, direct.magnet], ['[EN⚡] 1080p', '', '']);
    const { detectDebridProvider } = require('../src/telemetry/debrid-stats');
    assert.deepStrictEqual([s, none, direct].map(x => detectDebridProvider(x.name)), ['alldebrid', 'torrent', 'easynews']);
});

test('what a release may be spoken in, going by its name', () => {
    assert.strictEqual(mayHaveLanguage({ desc: 'Film.2024.1080p.WEB', languages: [] }, 'en'), null);
    assert.strictEqual(mayHaveLanguage({ desc: 'Film.2024.RUSSIAN', languages: ['ru'] }, 'en'), false);
    assert.strictEqual(mayHaveLanguage({ desc: 'Film.2024.MULTi.1080p', languages: [] }, 'en'), true);
    assert.strictEqual(mayHaveLanguage({ desc: 'Film.2024.VFF', languages: [] }, 'fr'), true);
    assert.strictEqual(mayHaveLanguage({ desc: 'x', languages: ['it', 'en'] }, 'en'), true);
    assert.strictEqual(mayHaveLanguage({ desc: 'x', languages: ['ru'] }, 'multi'), true, 'no preference');
});

test('play queue: cached first, then single episodes, packs last; every entry has a link', () => {
    const { queue } = pipeline(raw);
    assert.strictEqual(queue.length, PLAY_QUEUE_MAX);
    assert.ok(queue.every(t => t.url), 'no link-less attempts');
    assert.deepStrictEqual(queue.map(t => t.cached), [true, true, true, false, false, false, false, false]);
    assert.ok(queue[0].fit === 'exact', 'a ready episode before a ready pack');
    assert.ok(queue.slice(3).every(t => t.fit === 'exact'), queue.map(t => `${t.fit} ${t.desc}`).join('\n'));
});

test('play queue: an uncached pack only comes after every uncached single episode', () => {
    const { ranked } = pipeline(raw);
    const all = buildPlayQueue(ranked, { max: Infinity });
    const firstPack = all.findIndex(t => t.fit === 'pack' && !t.cached);
    const lastExact = all.map(t => t.fit).lastIndexOf('exact');
    assert.ok(firstPack > lastExact, `pack at ${firstPack}, last episode at ${lastExact}`);
});

test('play queue: a manual pick goes first, once', () => {
    const { ranked } = pipeline(raw);
    const pick = ranked.find(t => t.fit === 'pack' && t.url);
    const q = buildPlayQueue(ranked, { pick });
    assert.strictEqual(q[0], pick);
    assert.strictEqual(q.filter(t => t.hash === pick.hash).length, 1);
});

test('play queue: without a cached copy the first try is a single episode, not a 30 GB pack', () => {
    const uncached = raw.map(t => ({ ...t, ready: false, services: [] }));
    const { queue } = pipeline(uncached);
    assert.strictEqual(queue[0].fit, 'exact');
});

test('ranking: unknown seeders cost nothing', () => {
    const { scoreTorrent } = require('../js/streaming/ranking');
    const base = { quality: '1080p', desc: 'Show S01E01 1080p WEB-DL', size: '2 GB' };
    assert.strictEqual(scoreTorrent({ ...base, seeds: '—' }, 'en'), scoreTorrent({ ...base, seeds: undefined }, 'en'));
    assert.ok(scoreTorrent({ ...base, seeds: '0' }, 'en') < scoreTorrent({ ...base, seeds: '—' }, 'en'));
});

test('Moments copy: only above 1080p; 720p before 480p; the same release group first', () => {
    const { momentsCopyCandidates } = require('../js/streaming/ranking');
    const { ranked } = pipeline(raw);
    assert.deepStrictEqual(momentsCopyCandidates(ranked, '1080p', 'x'), [], '1080p and below: read the played stream');
    const c = momentsCopyCandidates(ranked, '2160p', 'Show.S01E01.2160p.HEVC-PirateMKV');
    assert.ok(c.length > 0 && c.every(t => t.url && t.fit !== 'other'));
    assert.ok(c.every(t => /720p|480p/i.test(`${t.quality} ${t.desc}`)));
    assert.ok(/720p/i.test(c[0].quality), 'a 720p first');
    const same = [
        { quality: '720p', desc: 'Show.S01E01.720p.WEB-DL-OTHER', url: 'u1', fit: 'exact' },
        { quality: '480p', desc: 'Show.S01E01.480p.WEB-DL-NTb', url: 'u2', fit: 'exact' },
        { quality: '720p', desc: 'Show.S01E01.720p.WEB-DL-NTb.mkv', url: 'u3', fit: 'exact' },
        { quality: '720p', desc: 'Show.S01E01.720p.HDCAM-NTb', url: 'u4', fit: 'exact' },
        { quality: '720p', desc: 'Show.S01E01.720p.WEB-DL-NTb', url: null, fit: 'exact' },
    ];
    assert.deepStrictEqual(momentsCopyCandidates(same, 'remux', 'Show.S01E01.2160p.WEB-DL.DV-NTb').map(t => t.url),
        ['u3', 'u2', 'u1'], 'same group (720p, then 480p), then others; never CAM or link-less');
});

test('imdbId: an id given as one is used as is (no catalog or the online catalog needed)', async () => {
    const { imdbIdFor } = require('../src/debrid/search');
    require.cache[require.resolve('../src/catalog')] = { exports: new Proxy({}, { get: () => { throw new Error('catalog asked'); } }) };
    assert.strictEqual(await imdbIdFor('tt0133093', 'movie'), 'tt0133093');
    assert.strictEqual(await imdbIdFor('imdb:tt0944947', 'tv'), 'tt0944947');
    delete require.cache[require.resolve('../src/catalog')];
});

test('a magnet: the release name, several live trackers, never the dead coppersurfer one', () => {
    const { magnetOf, PUBLIC_TRACKERS } = require('../src/debrid/search');
    const m = magnetOf('68d3b43a6a628ba7b8f686d88462f37c674b0585', 'Family Guy S04E02 - Fast Times.avi');
    assert.ok(m.startsWith('magnet:?xt=urn:btih:68d3b43a6a628ba7b8f686d88462f37c674b0585&dn=Family%20Guy%20S04E02'));
    assert.strictEqual((m.match(/&tr=/g) || []).length, PUBLIC_TRACKERS.length);
    assert.ok(PUBLIC_TRACKERS.length >= 5 && !/coppersurfer/.test(m));
    assert.ok(new URLSearchParams(m.slice('magnet:?'.length)).getAll('tr').includes('udp://tracker.opentrackr.org:1337/announce'));
});

test("languages: a French release ranks first under a French preference", () => {
    const fr = { quality: '1080p', desc: 'Intouchables (2011) FR [1080p] BluRay x264', size: '2.2 GB', languages: ['fr'] };
    const en = { quality: '1080p', desc: 'The Intouchables 2011 1080p BluRay x264', size: '2.2 GB', languages: ['en'] };
    const before = window.appSettings.streamLang;
    try {
        window.appSettings.streamLang = 'fr';
        assert.strictEqual(rankTorrents([en, fr])[0], fr, 'the language alone makes it French');
        window.appSettings.streamLang = 'en';
        assert.strictEqual(rankTorrents([fr, en])[0], en);
        const it = { quality: '2160p', desc: 'Film 2011 2160p BluRay x264', size: '2.2 GB', languages: ['it'] };
        assert.strictEqual(rankTorrents([it, en])[0], en, 'a dub in another language does not ride on its quality');
    } finally { window.appSettings.streamLang = before; }
});

/** stream-flow.js in a page of stand-ins: `open(url, lang)` and `fetch(args)` answer for the server. */
function flowPage(list, { open, fetch = async () => ({ success: false, error: 'none' }), lang = 'en' }) {
    const calls = [];
    const node = () => ({ style: {}, dataset: {}, innerHTML: '', appendChild() {}, addEventListener() {}, querySelector: () => ({ style: {} }) });
    const nodes = {};
    Object.assign(window, { appSettings: { streamLang: lang }, activeStreamingMedia: { mediaType: 'tv', title: 'Show', season: 1, episode: 1 }, currentTorrentList: pipeline(list).ranked,
        escapeHtml: s => s, showToast: m => calls.push(`toast ${m}`), qualityLabelOf: t => t.quality, playStream: url => calls.push(`play ${url}`),
        electronAPI: { streamDebridTorrent: async (a) => { calls.push(`open ${a.url.match(/watch\/(\w+)/)[1]} ${a.lang}`); return open(a); },
            streamBackupDebrid: async (a) => { calls.push(a.torrentId ? `ask ${a.torrentId}` : `fetch ${a.releases.map(r => r[0]).join('')}`); return fetch(a); } } });
    global.el = id => (nodes[id] = nodes[id] || node());
    global.document = { createElement: node };
    const code = require('fs').readFileSync(path.join(__dirname, '..', 'js', 'streaming', 'stream-flow.js'), 'utf8');
    new Function('rankTorrents', 'getPreferredLang', 'tr', 'setTimeout', code)(rankTorrents, () => lang, (k, en) => en, f => { setImmediate(f); });
    return { calls, nodes };
}
test('nothing ready: a streaming site when one is set up, and the debrid download from there', async () => {
    const list = [release(4, 'Show.S01E01.720p.WEB')];
    const asked = [];
    const p = flowPage(list, { open: () => null, fetch: async (a) => { asked.push(a.download); return a.download === false ? { success: false, ended: true, error: 'no' } : { success: true, streamUrl: 'http://pc/4', source: asSource(list[0]) }; } });
    let site = null;
    window.openSitePlayer = s => { site = s; };
    window.electronAPI.streamingSites = async t => require('../src/streaming-sites').sitesFor({ ...t, tmdbId: 7 }, 'https://a.test/{path}?x=1 http://no.test/{path} https://b.test/e/{path}');
    try {
        await window.startDebridFlow(null, 'Show');
        assert.deepStrictEqual([site.sites, site.title, asked], [['https://a.test/tv/7/1/1?x=1', 'https://b.test/e/tv/7/1/1'], 'Show S01E01', [false]]);
        assert.strictEqual(p.nodes['stream-dialog'].style.display, 'none');
        site.onDownload();
        await later();
        assert.ok(p.calls.includes('play http://pc/4'));
        assert.strictEqual(p.nodes['stream-dialog'].style.display, 'flex');
        // a pick of the viewer's is fetched, never swapped for a site
        site = null;
        await window.startDebridFlow(window.currentTorrentList[0], 'Show', { manual: true });
        assert.strictEqual(site, null);
    } finally { delete window.openSitePlayer; }
    const { sitesFor } = require('../src/streaming-sites');
    assert.deepStrictEqual(sitesFor({ mediaType: 'movie', tmdbId: 278 }, 'https://a.test/{path}'), ['https://a.test/movie/278']);
    assert.deepStrictEqual([sitesFor({ tmdbId: 'tt1' }, 'https://a.test/{path}'), sitesFor({ tmdbId: 1 }, '')], [[], []]);
});

const later = () => new Promise(r => setTimeout(r, 30));

test('a play: a release without the wanted audio is set aside, one that may have it is looked for, else it plays after all', async () => {
    const list = [release(1, 'Show.S01E01.2160p.WEB-DL', { ready: true, services: ['torbox'] }), release(2, 'Show.S01E01.1080p.WEB-DL', { ready: true, services: ['torbox'], languages: ['ru'] }),
        release(3, 'Show.S01E01.720p.WEB-DL.DUAL', { ready: true, services: ['torbox'] }), release(4, 'Show.S01E01.480p.WEB')];
    const answers = { 1: { success: false, wrongLanguage: true, streamUrl: 'http://pc/1' }, 3: { success: true, streamUrl: 'http://pc/3' } };
    const open = ({ url }) => answers[url.match(/watch\/(\w+)/)[1]] || { success: false, error: 'x' };
    let p = flowPage(list, { open });
    await window.startDebridFlow(null, 'Show');
    await later();
    assert.deepStrictEqual(p.calls.filter(c => !c.startsWith('toast')), ['open 1 en', 'open 3 en', 'play http://pc/3'], 'the Russian one is not even opened');
    answers[3] = { success: false, wrongLanguage: true, streamUrl: 'http://pc/3' };
    p = flowPage(list, { open });
    await window.startDebridFlow(null, 'Show');
    await later();
    assert.deepStrictEqual(p.calls.filter(c => !c.startsWith('toast')), ['open 1 en', 'open 3 en', 'play http://pc/1'], 'the first one, and nothing is fetched');
    assert.ok(p.calls.some(c => /your language/.test(c)));
    assert.strictEqual(window.activeStreamingMedia.lastSource.hash, '1'.repeat(40));
});

test('a play: nothing ready is fetched, its progress shown until it plays; a pick is played or fetched itself', async () => {
    const list = [release(4, 'Show.S01E01.720p.WEB'), release(5, 'Show.S01E01.480p.WEB')];
    const answers = [{ success: false, downloading: true, torrentId: 'j1', progress: 5, eta: 300, source: asSource(list[1]) }, null, { success: false, downloading: true, torrentId: 'j1', progress: 60 },
        { success: true, streamUrl: 'http://pc/5', source: asSource(list[1]) }];
    const seen = [];
    let p = flowPage(list, { open: () => { throw new Error('not opened one by one'); }, fetch: async () => { seen.push(p && p.nodes['stream-status-text'].innerHTML); return answers.shift(); } });
    await window.startDebridFlow(null, 'Show');
    assert.deepStrictEqual(p.calls.filter(c => !c.startsWith('toast')), ['fetch 45', 'ask j1', 'ask j1', 'ask j1', 'play http://pc/5']);
    assert.ok(/5 % · 5 min/.test(seen[1]) && /60 %/.test(seen[3]), seen.join('\n'));
    assert.strictEqual(window.activeStreamingMedia.lastSource.hash, '5'.repeat(40), 'the release that was fetched');
    p = flowPage(list, { open: () => ({ success: false, error: 'not ready' }), fetch: async () => ({ success: false, ended: true, error: 'dead' }) });
    await window.startDebridFlow(window.currentTorrentList.find(t => t.hash[0] === '5'), 'Show', { manual: true });
    assert.deepStrictEqual(p.calls, ['open 5 null', 'fetch 5']);
    assert.ok(/dead/.test(p.nodes['stream-status-text'].innerHTML));
});

// Size ratio (Wed 16 Dec 2026): the Spider-Man case, a 43 GB 4K remux against a 1.4 GB 720p
const film = (desc, size, extra = {}) => ({ desc, size, url: `https://example.invalid/${desc}`, isDebridCached: true, cached: true, fit: 'exact', ...extra });

test('size ratio: a copy over 5x lighter (720p or better) goes first, the heavy one stays as fallback', () => {
    const big = film('Spider-Man.Brand.New.Day.2026.2160p.iT.WEB-DL.DV.HDR10+.Atmos.H265-BTM', '43 GB');
    const small = film('Spider-Man.Brand.New.Day.2026.720p.10bit.BluRay.6CH.x265.HEVC-PSA', '1.4 GB');
    const ranked = rankTorrents([big, small]);
    assert.deepStrictEqual(ranked, [small, big]);
});

test('size ratio: under 5x, or a lighter copy below 720p, keeps the ranked order', () => {
    const big = film('Film.2024.2160p.WEB-DL.x265', '20 GB');
    assert.strictEqual(rankTorrents([big, film('Film.2024.1080p.WEB-DL.x265', '5 GB')])[0], big, '4x');
    assert.strictEqual(rankTorrents([big, film('Film.2024.480p.WEB-DL.x265', '700 MB')])[0], big, '480p is not a substitute');
});

test('size ratio: never trades for an uncached, worse-language or season-pack copy', () => {
    const big = film('Film.2024.2160p.WEB-DL.x265', '40 GB');
    assert.strictEqual(rankTorrents([big, film('Film.2024.720p.WEB-DL.x265', '1.5 GB', { isDebridCached: false, cached: false })])[0], big, 'uncached');
    assert.strictEqual(rankTorrents([big, film('Film.2024.720p.WEB-DL.RUSSIAN.x265', '1.5 GB')])[0], big, 'a foreign dub');
    const ep = film('Show.S01E01.2160p.WEB-DL.x265', '12 GB');
    assert.strictEqual(rankTorrents([ep, film('Show.S01.720p.WEB-DL.x265', '2 GB', { fit: 'pack' })])[0], ep, 'a pack');
});

test('size ratio: unknown sizes are left as ranked', () => {
    const big = film('Film.2024.2160p.WEB-DL.x265', '');
    const small = film('Film.2024.720p.WEB-DL.x265', '1 GB');
    assert.strictEqual(rankTorrents([big, small])[0], big);
});

test('another quality: opened directly where it is, searched once when unknown, the list only when there is none', async () => {
    const src = (q, n) => ({ quality: q, desc: `Film.2020.${q}.WEB-${n}`, url: `http://comet/${n}`, hash: n, fit: 'exact' });
    const calls = [];
    const load = (list, opens = () => true) => {
        calls.length = 0;
        Object.assign(window, {
            activeStreamingMedia: { mediaType: 'movie', tmdbId: 1, title: 'Film', streamUrl: 'http://now' }, currentTorrentList: list,
            _activeStreamLabel: '1080p', qualityLabelOf: t => t.quality, qualityToHeight: q => parseInt(q, 10), showToast() { },
            playStream: (url) => calls.push(`play ${url} at ${window._resumePosAfterSwitch}`),
            electronAPI: { searchTorrents: async () => { calls.push('search'); return { success: true, torrents: [src('1080p', 'a'), src('720p', 'b')] }; },
                streamDebridTorrent: async ({ url }) => (opens(url) ? { success: true, streamUrl: `${url}/file` } : { success: false }) },
        });
        global.el = () => ({ currentTime: 321 });
        const code = require('fs').readFileSync(path.join(__dirname, '..', 'js', 'streaming', 'stream-flow.js'), 'utf8');
        new Function('rankTorrents', 'getPreferredLang', code)(rankTorrents, () => 'en');
        window.findOtherSources = () => calls.push('list');
    };
    load([src('1080p', 'a'), src('720p', 'x'), src('720p', 'y')], url => !url.endsWith('/x'));
    await window.switchStreamQuality('720p');
    assert.deepStrictEqual(calls, ['play http://comet/y/file at 321'], 'the next release of that quality, never another quality');
    load([src('1080p', 'a')]);
    await window.switchStreamQuality('720p');
    assert.deepStrictEqual(calls, ['search', 'play http://comet/b/file at 321']);
    load([src('1080p', 'a')]);
    await window.switchStreamQuality('2160p');
    assert.deepStrictEqual(calls, ['search', 'list']);
    global.el = () => null;
});

(async () => {
    let failed = 0;
    for (const [name, fn] of tests) {
        try { await fn(); console.log(`ok   ${name}`); } catch (e) { failed++; console.log(`FAIL ${name}\n     ${e.message}`); }
    }
    console.log(`${tests.length - failed}/${tests.length} passed`);
    process.exit(failed ? 1 : 0);
})();
