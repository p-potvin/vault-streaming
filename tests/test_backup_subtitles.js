// tests/test_backupSubtitles_subtitles.js — French AI subtitles request and the backup subtitle source backup subtitle source (2.22.0).
// Offline: no backup subtitle source, the subtitle source or PC job requests; the API key is a made-up one in a temp folder.
//
//   node tests/test_backupSubtitles_subtitles.js

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

// the main-process modules need 'electron' only for app paths, never used here
const stubDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wz-electron-'));
const stub = path.join(stubDir, 'electron.cjs');   // (.cjs: a package.json in the temp folder can make .js an ES module)
fs.writeFileSync(stub, "module.exports = { app: { getPath: () => require('os').tmpdir() } };\n");
const realResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
    if (request === 'electron') return stub;
    return realResolve.call(this, request, ...rest);
};

global.window = {};
const { frenchAiRequest } = require('../js/player/subtitles');
const backupSubtitles = require('../src/backup-subtitles');
const { _withBackupSubtitles: withBackupSubtitles, _capPerLanguage: capPerLanguage } = require('../src/ipc/subtitles.ipc');

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

test('French AI request: -TranslateTo fr from the audio being listened to', () => {
    const audioInfo = { defaultAudioIndex: 0, chosenLang: 'en',
                        tracks: [{ audioIndex: 0, lang: 'en' }, { audioIndex: 1, lang: 'fr' }, { audioIndex: 2, lang: 'it' }] };
    assert.deepStrictEqual(frenchAiRequest({ source: 'https://x/playback/a', audioInfo }),
        { videoPath: 'https://x/playback/a', translateTo: 'fr', translateFrom: 'en', audioIndex: 0 });
    // the Italian track picked in the player: translated from Italian, from that track
    assert.deepStrictEqual(frenchAiRequest({ source: 'S', audioInfo, activeAudioIndex: 2 }),
        { videoPath: 'S', translateTo: 'fr', translateFrom: 'it', audioIndex: 2 });
    // French audio already: a French transcript, nothing to translate
    assert.strictEqual(frenchAiRequest({ source: 'S', audioInfo, activeAudioIndex: 1 }).translateTo, null);
    // one track, unknown language: from English (the script's default), no track selection
    assert.deepStrictEqual(frenchAiRequest({ source: 'C:\\v.mkv', audioInfo: { chosenLang: 'und', tracks: [] } }),
        { videoPath: 'C:\\v.mkv', translateTo: 'fr', translateFrom: 'en', audioIndex: null });
    assert.strictEqual(frenchAiRequest({ source: null }), null);
});

test('Backup subtitle source key: from WYZIE_API_KEY, else the key file in "Github Repos\\.access", never required', () => {
    const saved = { env: process.env.WYZIE_API_KEY, up: process.env.USERPROFILE };
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wz-'));
    try {
        delete process.env.WYZIE_API_KEY;
        process.env.USERPROFILE = home;
        backupSubtitles._resetKey();
        // no file anywhere under this home (the repo-relative one is not in a checkout here)
        const repoRel = backupSubtitles._keyFileCandidates()[2];
        if (!fs.existsSync(repoRel)) assert.strictEqual(backupSubtitles.hasKey(), false);
        const dir = path.join(home, 'Desktop', 'Github Repos', '.access');
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, 'wyzie_subtitles_api_key.txt'), '\uFEFF  made-up-key \r\n');
        backupSubtitles._resetKey();
        assert.strictEqual(backupSubtitles.hasKey(), true);
        process.env.WYZIE_API_KEY = ' env-key ';
        assert.strictEqual(backupSubtitles.hasKey(), true);
    } finally {
        if (saved.env === undefined) delete process.env.WYZIE_API_KEY; else process.env.WYZIE_API_KEY = saved.env;
        if (saved.up === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = saved.up;
        backupSubtitles._resetKey();
        fs.rmSync(home, { recursive: true, force: true });
    }
});

test('Backup subtitle source result: listed like a subtitle source one, marked (backup)', () => {
    const e = backupSubtitles._backupSubtitlesEntry({ id: 'abc123', url: 'https://sub.wyzie.io/c/x/id/abc123?format=srt', language: 'fr-CA',
        release: 'Movie.2024.1080p.WEB-DL', downloadCount: 42, isHearingImpaired: true, machine: false, ai: true, media: 'Movie' });
    assert.strictEqual(e.fileId, 'wyzie:abc123');
    assert.strictEqual(e.lang, 'fr');
    assert.ok(/\(backup\)$/.test(e.label));
    assert.strictEqual(e.downloads, 42);
    assert.strictEqual(e.hearingImpaired, true);
    assert.strictEqual(e.machineTranslated, true);
    assert.strictEqual(e.isOpenSubtitles, true);
    assert.strictEqual(e.source, 'wyzie');
    assert.ok(backupSubtitles.isBackupSubtitleId(e.fileId) && !backupSubtitles.isBackupSubtitleId('12345'));
    // nothing of the link or key in what the renderer sees
    assert.ok(!JSON.stringify(e).includes('sub.wyzie.io'));
});

test('The backup subtitle source backup: for the languages the subtitle source has fewer than 3 results in', async () => {
    const calls = [];
    const fake = async (q) => { calls.push(q); return q.langs.map(l => ({ fileId: `wyzie:${l}1`, lang: l })); };
    const os1 = [{ fileId: 1, lang: 'en' }, { fileId: 2, lang: 'en' }, { fileId: 3, lang: 'en' }];
    const out = await withBackupSubtitles(os1, { id: 'tt0111161', langs: ['en', 'fr'] }, fake);
    assert.deepStrictEqual(calls.map(c => c.langs), [['fr']]);
    assert.strictEqual(calls[0].id, 'tt0111161');
    assert.deepStrictEqual(out.map(r => r.fileId), [1, 2, 3, 'wyzie:fr1']);
    // 'qc' (older settings) asks for French
    calls.length = 0;
    await withBackupSubtitles([], { id: 'tt1', langs: ['qc'], season: 2, episode: 3 }, fake);
    assert.deepStrictEqual([calls[0].langs, calls[0].season, calls[0].episode], [['fr'], 2, 3]);
    // a lone French result is topped up
    calls.length = 0;
    await withBackupSubtitles([{ lang: 'fr' }], { id: 'tt1', langs: ['fr'] }, fake);
    assert.deepStrictEqual(calls.map(c => c.langs), [['fr']]);
    // every language covered, or no id: the backup subtitle source is not asked
    calls.length = 0;
    await withBackupSubtitles([{ lang: 'fr' }, { lang: 'fr' }, { lang: 'fr-CA' }], { id: 'tt1', langs: ['fr'] }, fake);
    await withBackupSubtitles([], { id: null, langs: ['fr'] }, fake);
    assert.strictEqual(calls.length, 0);
    // a backup subtitle source failure keeps the subtitle source results
    const out2 = await withBackupSubtitles(os1, { id: 'tt1', langs: ['fr'] }, async () => { throw new Error('down'); });
    assert.deepStrictEqual(out2, os1);
});

test('Subtitle source results: capped per language, so English cannot push French out', () => {
    const rows = [...Array(25)].map((_, i) => ({ fileId: i, lang: 'en' })).concat([{ fileId: 'f1', lang: 'fr' }, { fileId: 'f2', lang: 'fr-CA' }]);
    const kept = rows.filter(capPerLanguage(20));
    assert.strictEqual(kept.filter(r => r.lang === 'en').length, 20);
    assert.deepStrictEqual(kept.filter(r => r.lang !== 'en').map(r => r.fileId), ['f1', 'f2']);
});

test('The backup subtitle source with no key: no request, no results', async () => {
    const saved = { env: process.env.WYZIE_API_KEY, up: process.env.USERPROFILE };
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wz-'));
    try {
        delete process.env.WYZIE_API_KEY;
        process.env.USERPROFILE = home;
        backupSubtitles._resetKey();
        if (!fs.existsSync(backupSubtitles._keyFileCandidates()[2])) {
            assert.deepStrictEqual(await backupSubtitles.searchBackupSubtitle({ id: 'tt1', langs: ['fr'] }), []);
        }
    } finally {
        if (saved.env === undefined) delete process.env.WYZIE_API_KEY; else process.env.WYZIE_API_KEY = saved.env;
        if (saved.up === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = saved.up;
        backupSubtitles._resetKey();
        fs.rmSync(home, { recursive: true, force: true });
    }
});

(async () => {
    let failed = 0;
    for (const [name, fn] of tests) {
        try { await fn(); console.log(`  ok   ${name}`); }
        catch (e) { failed++; console.log(`  FAIL ${name}\n       ${e.stack.split('\n').slice(0, 3).join('\n       ')}`); }
    }
    fs.rmSync(stubDir, { recursive: true, force: true });
    console.log(failed ? `${failed} of ${tests.length} failed` : `${tests.length}/${tests.length} passed`);
    process.exit(failed ? 1 : 0);
})();
