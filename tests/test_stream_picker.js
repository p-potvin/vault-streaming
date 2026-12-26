// tests/test_stream_picker.js — which sources a play tries, and in what order.
// The fixture is the stream resolver's real answer for Game of Thrones S01E01 (Thu 19 Nov 2026), links redacted: 71 entries, of
// which the old picker spent its 5 attempts on link-less torrents and the same torrent twice (RD + the second debrid service).
//
//   node tests/test_stream_picker.js

const assert = require('assert');
const path = require('path');

global.window = { appSettings: { streamLang: 'en' } };
global.el = () => null;
const { filterAndDedupe, episodeFit, isSyncEntry } = require('../src/debrid/candidates');
const { rankTorrents, buildPlayQueue, pickBackupDebridSource, PLAY_QUEUE_MAX } = require('../js/streaming/ranking');
const raw = require(path.join(__dirname, 'fixtures', 'comet_got_s01e01.json'));

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

// What search.js hands the renderer, then what stream-flow.js does with it.
function pipeline(list, season = 1, episode = 1) {
    const torrents = filterAndDedupe(list).map(t => ({ ...t, magnet: t.hash ? `magnet:?xt=urn:btih:${t.hash}` : '', fit: episodeFit(`${t.desc} ${t.name}`, season, episode),
                                                       isDebridCached: !!t.cached }));
    const ranked = rankTorrents(torrents);
    return { torrents, ranked, queue: buildPlayQueue(ranked) };
}

test('episode fit: single episode, ranges, season packs, other episodes', () => {
    const cases = [
        ['Game.of.Thrones.S01E01.Winter.Is.Coming.1080p', 'exact'],
        ['Game of Thrones S01 E01 1080p BluRay', 'exact'],
        ['Game of Thrones S01e01 L Inverno', 'exact'],
        ['Show 1x01 HDTV', 'exact'],
        ['Show S01E01-1080p', 'exact'],
        ['Game.of.Thrones.S01E01-10.BD1080P', 'pack'],
        ['Game Of Thrones 2011 S1E01-E05 Blu-Ray', 'pack'],
        ['Game of Thrones S01 E01-10 BluRay', 'pack'],
        ['Game of Thrones (2011) S01EP(01-10) [720p', 'pack'],
        ['Game.Of.Thrones.S01E01-02.UHDRip.2160p', 'pack'],
        ['Game of Thrones S01 Complete 1080p', 'pack'],
        ['Game of Thrones Season 1 1080p', 'pack'],
        ['Game.of.Thrones.S01E02.1080p', 'other'],
        ['Game.of.Thrones.S02E01.1080p', 'other'],
        ['Game of Thrones S02 1080p', 'other'],
        ['Game of Thrones 1080p BluRay', 'unknown'],
    ];
    for (const [text, want] of cases) assert.strictEqual(episodeFit(text, 1, 1), want, text);
    // multi-episode files and multi-season bundles contain later episodes / seasons too
    const later = [
        ['Show.S01E01E02.1080p', 1, 2, 'pack'],
        ['Show.S01E01E02E03.1080p', 1, 3, 'pack'],
        ['Show.S01E01E02.1080p', 1, 4, 'other'],
        ['Show S01-S08 Complete 1080p', 5, 3, 'pack'],
        ['Show S01-08 1080p', 8, 1, 'pack'],
        ['Show Seasons 1-8 1080p', 3, 1, 'pack'],
        ['Show S01-S08 1080p', 9, 1, 'other'],
    ];
    for (const [text, s, e, want] of later) assert.strictEqual(episodeFit(text, s, e), want, `${text} S${s}E${e}`);
    assert.strictEqual(episodeFit('Anything at all', null, null), 'exact', 'films always fit');
});

test('candidates: no sync actions, one entry per torrent, the debrid service kept with the second debrid service link as alt', () => {
    const { torrents } = pipeline(raw);
    assert.strictEqual(raw.length, 71);
    assert.ok(raw.some(isSyncEntry), 'the fixture has the stream resolver Sync entries');
    assert.ok(!torrents.some(isSyncEntry), 'sync entries are not streams');
    assert.ok(!torrents.some(t => /^\[(AD|TB)/.test(t.name)), 'The debrid service is preferred for the same torrent');
    const withAlt = torrents.filter(t => t.alt);
    assert.ok(withAlt.length > 0 && withAlt.every(t => t.alt.provider === 'alldebrid' && t.alt.url && t.alt.url !== t.url),
        'the second debrid service link of the same torrent rides along as alt');
    const hashes = torrents.map(t => t.hash);
    assert.strictEqual(new Set(hashes).size, hashes.length, 'one entry per hash');
    assert.strictEqual(torrents.length, 23, '23 distinct torrents');
    // a torrent listed both as [TORRENT🧲] and [RD…] keeps the debrid service copy (it has a link)
    const ep = torrents.find(t => t.hash.startsWith('6c3fcaa6'));
    assert.ok(ep.url && ep.name.startsWith('[RD⚡]'));
    assert.ok(ep.cached, "a debrid service ⚡ counts as cached (v2.21.3 regression: it no longer did)");
});

test('play queue: cached first, then single episodes, packs last; every entry has a link', () => {
    const { queue } = pipeline(raw);
    assert.strictEqual(queue.length, PLAY_QUEUE_MAX);
    assert.ok(queue.every(t => t.url), 'no link-less attempts');
    assert.strictEqual(new Set(queue.map(t => t.hash)).size, queue.length, 'no duplicate attempts');
    assert.ok(queue[0].cached && queue[0].name.startsWith('[RD⚡]'), 'the [RD⚡] episode is tried first');
    assert.ok(queue.every(t => t.fit !== 'other'));
    // all 8 tries are the episode itself: there are enough single-episode releases to fill the queue
    assert.ok(queue.every(t => t.fit === 'exact'), queue.map(t => `${t.fit} ${t.desc}`).join('\n'));
});

test('play queue: an uncached pack only comes after every uncached single episode', () => {
    const { ranked } = pipeline(raw);
    const all = buildPlayQueue(ranked, { max: Infinity });
    const firstPack = all.findIndex(t => t.fit === 'pack');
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
    const uncached = raw.map(t => ({ ...t, cached: false }));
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
    const c = momentsCopyCandidates(ranked, '2160p', 'Game.Of.Thrones.S01E01-02.UHDRip.2160p.HEVC-PirateMKV');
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

test('Stream resolver config: the language requirement is cleared (untagged English releases were dropped), the rest kept', () => {
    const { keepUntaggedReleases } = require('../src/debrid/client');
    const cfg = { maxResultsPerResolution: 0, debridServices: [{ service: 'realdebrid', apiKey: 'K'.repeat(52) }],
                  languages: { required: ['multi', 'en', 'fr'], allowed: ['en', 'fr'], exclude: [], preferred: ['multi', 'en', 'fr'] } };
    const base = `http://comet.test:5173/${Buffer.from(JSON.stringify(cfg)).toString('base64')}`;
    const out = keepUntaggedReleases(base);
    const seg = new URL(out).pathname.split('/').filter(Boolean)[0];
    assert.ok(!seg.includes('/') && seg.startsWith('eyJ'), 'one path segment, still a config');
    const got = JSON.parse(Buffer.from(seg, 'base64').toString('utf8'));
    assert.deepStrictEqual(got.languages.required, []);
    assert.deepStrictEqual(got.languages.allowed, ['en', 'fr']);
    assert.deepStrictEqual(got.languages.preferred, ['multi', 'en', 'fr']);
    assert.strictEqual(got.debridServices[0].apiKey, 'K'.repeat(52));
    assert.strictEqual(keepUntaggedReleases(out), out, 'nothing required: unchanged');
    assert.strictEqual(keepUntaggedReleases('http://comet.test:5173/plain'), 'http://comet.test:5173/plain');
});

test('Stream resolver status videos: "downloading" is told apart from a debrid service refusal by its size', () => {
    const { placeholderKind } = require('../src/debrid/stream');
    assert.strictEqual(placeholderKind(433923), 'notCachedYet');   // MEDIA_NOT_CACHED_YET.mp4
    assert.strictEqual(placeholderKind(410511), 'refused');        // UNAVAILABLE_FOR_LEGAL_REASONS.mp4 (infringing_file)
    assert.strictEqual(placeholderKind(421667), 'unknown');        // UNKNOWN.mp4: no wait
});

test('waiting for the debrid service: single episodes before packs, at most 2, never another episode or a link-less one', () => {
    const { pickWaitSources } = require('../js/streaming/ranking');
    const src = (desc, fit, url = 'comet:/playback/x') => ({ desc, fit, url });
    const picked = pickWaitSources([src('pack', 'pack'), src('other', 'other'), src('e1', 'exact'), src('nolink', 'exact', null),
                                    src('e2', 'exact'), src('e3', 'exact')]);
    assert.deepStrictEqual(picked.map(t => t.desc), ['e1', 'e2']);
    assert.deepStrictEqual(pickWaitSources([src('pack', 'pack')]).map(t => t.desc), ['pack'], 'a pack when that is all');
    assert.deepStrictEqual(pickWaitSources([]), []);
});

test('magnet for Backup debrid: the release name, several live trackers, never the dead coppersurfer one', () => {
    const { magnetOf, PUBLIC_TRACKERS } = require('../src/debrid/search');
    const m = magnetOf('68d3b43a6a628ba7b8f686d88462f37c674b0585', 'Family Guy S04E02 - Fast Times.avi');
    assert.ok(m.startsWith('magnet:?xt=urn:btih:68d3b43a6a628ba7b8f686d88462f37c674b0585&dn=Family%20Guy%20S04E02'));
    assert.strictEqual((m.match(/&tr=/g) || []).length, PUBLIC_TRACKERS.length);
    assert.ok(PUBLIC_TRACKERS.length >= 5 && !/coppersurfer/.test(m));
    assert.ok(new URLSearchParams(m.slice('magnet:?'.length)).getAll('tr').includes('udp://tracker.opentrackr.org:1337/announce'));
});

test('The backup debrid retry: with the torrent id of a download in progress, the magnet is never added again', async () => {
    // Stub the network (src/debrid/proxy.js) before the backup debrid client loads; no request leaves this process.
    const calls = [];
    const proxyPath = require.resolve('../src/debrid/proxy');
    const realProxy = require.cache[proxyPath];
    require.cache[proxyPath] = { id: proxyPath, filename: proxyPath, loaded: true, exports: {
        makeProxiedRequest: async (url, opts) => {
            calls.push(`${opts.method} ${url.replace(/^.*\/api\/v1/, '')}`);
            const body = url.includes('/torrents/add') ? { id: 'T42' }
                : url.includes('/torrents/info') ? { status: 'downloaded', links: ['https://h/1'] }
                : { error: 0, link: 'https://dl/ep.mkv', filename: 'Show.S04E02.mkv', size: '350 MB' };
            return { ok: true, status: 200, json: async () => body };
        } } };
    const clientPath = require.resolve('../src/debrid-backup/client');
    delete require.cache[clientPath];
    process.env.DEEPBRID_API_TOKEN = 'test-token';
    try {
        const backupDebrid = require('../src/debrid-backup/client');
        const retry = await backupDebrid.unrestrictMagnet('magnet:?xt=urn:btih:abc', null, 'abc', null, 'T42');
        assert.ok(retry.success && retry.torrentId === 'T42');
        assert.ok(!calls.some(c => c.includes('/torrents/add')), calls.join(', '));
        assert.ok(calls.some(c => c.includes('/torrents/info?id=T42')));
        calls.length = 0;
        await backupDebrid.unrestrictMagnet('magnet:?xt=urn:btih:def', null, 'def');
        assert.strictEqual(calls[0], 'POST /torrents/add', 'a first try adds the magnet');
    } finally {
        delete process.env.DEEPBRID_API_TOKEN;
        delete require.cache[clientPath];
        if (realProxy) require.cache[proxyPath] = realProxy; else delete require.cache[proxyPath];
    }
});

test('Backup debrid: a single episode before a pack; a link-less manual pick wins', () => {
    const { ranked } = pipeline(raw);
    assert.notStrictEqual(pickBackupDebridSource(ranked).fit, 'pack');
    const bare = { magnet: 'magnet:?xt=urn:btih:abc', hash: 'abc', url: null, desc: 'Show S01E01', fit: 'exact' };
    assert.strictEqual(pickBackupDebridSource(ranked, { pick: bare }), bare);
});

test("languages: the stream resolver's flag line read; a French release ranks first under a French preference", () => {
    const { streamLanguages } = require('../src/debrid/search');
    assert.deepStrictEqual(streamLanguages('📄 Intouchables.2011.Rus.Fre.mkv\n⭐ BluRay\n💾 15.3 GB 🔎 BitMagnet\n🌎/🇫🇷/🇷🇺'), ['multi', 'fr', 'ru']);
    assert.deepStrictEqual(streamLanguages('📄 Intouchables (2011) FR [1080p]\n💾 2.2 GB\n🇫🇷'), ['fr']);
    assert.deepStrictEqual(streamLanguages('📄 A title with a flag 🇫🇷 in it\n💾 1 GB'), [], 'only a line of flags counts');
    assert.deepStrictEqual(streamLanguages('📄 no flags\n💾 1 GB'), []);
    const fr = { quality: '1080p', desc: 'Intouchables (2011) FR [1080p] BluRay x264', type: 'The stream resolver 1080p', size: '2.2 GB', languages: ['fr'] };
    const en = { quality: '1080p', desc: 'The Intouchables 2011 1080p BluRay x264', type: 'The stream resolver 1080p', size: '2.2 GB', languages: ['en'] };
    const before = window.appSettings.streamLang;
    try {
        window.appSettings.streamLang = 'fr';
        assert.strictEqual(rankTorrents([en, fr])[0], fr, 'the flag alone makes it French');
        window.appSettings.streamLang = 'en';
        assert.strictEqual(rankTorrents([fr, en])[0], en);
    } finally { window.appSettings.streamLang = before; }
});

test('candidates: a service the stream resolver reports lapsed ([❌] alldebrid) is dropped, alt included; the debrid service always', () => {
    const { lapsedProviders, isErrorEntry } = require('../src/debrid/candidates');
    const lapsedNote = { name: '[❌] alldebrid', desc: 'alldebrid: No active subscription.', url: 'https://example.invalid' };
    assert.ok(isErrorEntry(lapsedNote));
    assert.deepStrictEqual([...lapsedProviders([lapsedNote])], ['alldebrid']);
    const torrents = filterAndDedupe([lapsedNote, ...raw]);
    assert.ok(!torrents.some(isErrorEntry), 'the error entry is not a stream');
    assert.ok(!torrents.some(t => t.alt || /^\[AD/.test(t.name)), 'no second debrid service link at all while it is lapsed');
    const tb = filterAndDedupe([{ name: '[TB⬇️] the stream resolver 1080p', desc: 'x', hash: 'f'.repeat(40), url: 'https://example.invalid/tb' }]);
    assert.strictEqual(tb.length, 0);
});

test('candidates: a second debrid service cached link wins over an uncached the debrid service one, RD kept as alt', () => {
    const h = 'a'.repeat(40);
    const [t] = filterAndDedupe([
        { name: '[RD⬇️] the stream resolver 1080p', desc: 'Film.2019.1080p', hash: h, url: 'https://example.invalid/rd', cached: false },
        { name: '[AD⚡] the stream resolver 1080p', desc: 'Film.2019.1080p', hash: h, url: 'https://example.invalid/ad', cached: true },
    ]);
    assert.strictEqual(t.provider, 'alldebrid');
    assert.strictEqual(t.alt.provider, 'realdebrid');
});

test("cache flag: a debrid service ⚡ and a second debrid service ⚡ both count", () => {
    const { isResolverCached } = require('../src/debrid/search');
    const { cacheFlagMeaningful } = require('../src/debrid/candidates');
    assert.strictEqual(cacheFlagMeaningful('realdebrid'), true);
    assert.strictEqual(cacheFlagMeaningful('alldebrid'), true);
    assert.strictEqual(isResolverCached({ name: '[RD⚡] the stream resolver 1080p', url: 'https://example.invalid/rd' }), true);
    assert.strictEqual(isResolverCached({ name: '[RD⬇️] the stream resolver 1080p', url: 'https://example.invalid/rd' }), false);
    assert.strictEqual(isResolverCached({ name: '[AD⚡] the stream resolver 1080p', url: 'https://example.invalid/ad' }), true);
    assert.strictEqual(isResolverCached({ name: '[AD⚡] the stream resolver 1080p' }), false, 'no link, not playable');
    // both flagged: the debrid service copy is tried first, the second debrid service link rides along as alt
    const h = 'b'.repeat(40);
    const [t] = filterAndDedupe([
        { name: '[RD⚡] the stream resolver 1080p', desc: 'Film.2019.1080p', hash: h, url: 'https://example.invalid/rd', cached: true },
        { name: '[AD⚡] the stream resolver 1080p', desc: 'Film.2019.1080p', hash: h, url: 'https://example.invalid/ad', cached: true },
    ]);
    assert.strictEqual(t.provider, 'realdebrid');
    assert.strictEqual(t.cached, true);
    assert.strictEqual(t.alt.provider, 'alldebrid');
    assert.strictEqual(t.alt.cached, true);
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
        new Function('rankTorrents', code)(rankTorrents);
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
