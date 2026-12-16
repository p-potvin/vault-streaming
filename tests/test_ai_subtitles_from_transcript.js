// tests/test_ai_subtitles_from_transcript.js — French AI subtitles come from the Moments transcript (Wed 16 Dec 2026):
// the transcript itself when it is French, else its lines translated (each line once, a growing transcript only sends
// its new lines). Offline: vault-raggae, Moments and the translator are stubbed.
//
//   node tests/test_ai_subtitles_from_transcript.js

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vs-aisub-'));
let transcript = null;   // what vault-raggae answers
const stubs = {
    electron: { app: { getPath: () => tmp } },
    [path.resolve(__dirname, '../src/raggae.js')]: {
        transcriptsByPath: async () => (transcript ? [transcript] : []),
        streamStatus: async () => ({ state: 'reading', duration: 100, read_s: 40 }),
        isOffline: () => false,
    },
    [path.resolve(__dirname, '../src/ipc/moments.ipc.js')]: { streamKeyFor: async () => ({ key: 'stream:imdb:tt1' }) },
};
const origResolve = Module._resolveFilename;
const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
    if (request === 'electron') return stubs.electron;
    let file = null;
    try { file = origResolve.call(this, request, parent, isMain); } catch (_) { /* not a file */ }
    if (file && stubs[file]) return stubs[file];
    return origLoad.apply(this, arguments);
};

const ipc = require('../src/ipc/subtitles.ipc');
const handlers = {};
ipc.registerSubtitlesIpc({ handle: (ch, fn) => { handlers[ch] = fn; } }, null, () => ({}));
const ask = (p) => handlers['subtitles:ai-translated'](null, { tmdbId: 1, mediaType: 'movie', videoPath: 'https://x/y', targetLang: 'fr', ...p });

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

test('no transcript yet: its state comes back (the menu waits), nothing translated', async () => {
    transcript = null;
    const r = await ask();
    assert.strictEqual(r.state, 'reading');
    assert.strictEqual(r.progress, 40);
});

test('a French transcript is used as it is', async () => {
    transcript = { path: 'stream:imdb:tt1', language: 'fr', flags: '{}', cue_list: [{ start_ms: 0, end_ms: 1000, text: 'Bonjour' }] };
    const r = await ask();
    assert.strictEqual(r.state, 'ready');
    assert.strictEqual(r.translated, false);
    assert.match(fs.readFileSync(r.path, 'utf8'), /Bonjour/);
});

test('another language is translated line by line, each line once', async () => {
    const sent = [];
    const fake = async (req) => { sent.push(...req.texts); return req.texts.map(t => `FR(${t})`); };
    const cues = [{ start_ms: 0, end_ms: 1000, text: 'Hello' }, { start_ms: 1000, end_ms: 2000, text: 'Hello' }];
    const out = await ipc._translateCues(cues, 'en', 'fr', fake);
    assert.deepStrictEqual(out.map(c => c.text), ['FR(Hello)', 'FR(Hello)']);
    assert.deepStrictEqual(sent, ['Hello'], 'a repeated line is sent once');
    const more = await ipc._translateCues([...cues, { start_ms: 2000, end_ms: 3000, text: 'Bye' }], 'en', 'fr', fake);
    assert.deepStrictEqual(sent, ['Hello', 'Bye'], 'a growing transcript only sends its new lines');
    assert.strictEqual(more[2].text, 'FR(Bye)');
    assert.strictEqual(more[2].start_ms, 2000, 'timings kept');
});

test('a line the translator could not do stays in its language', async () => {
    const out = await ipc._translateCues([{ start_ms: 0, end_ms: 1, text: 'Unchanged' }], 'en', 'fr', async (r) => r.texts);
    assert.strictEqual(out[0].text, 'Unchanged');
});

(async () => {
    let failed = 0;
    for (const [name, fn] of tests) {
        try { await fn(); console.log(`ok   ${name}`); } catch (e) { failed++; console.log(`FAIL ${name}\n     ${e.stack}`); }
    }
    fs.rmSync(tmp, { recursive: true, force: true });
    console.log(`${tests.length - failed}/${tests.length} passed`);
    process.exit(failed ? 1 : 0);
})();
