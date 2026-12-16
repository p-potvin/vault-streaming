// tests/test_ask_sentence.js — the iOS "Describe it" search: one sentence read by the desktop Ask parser (2.27.0).
// Offline: the catalog answer is a stub.
//
//   node tests/test_ask_sentence.js

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

// the main-process modules need 'electron' only for app paths, never used here
const stubDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ask-electron-'));
const stub = path.join(stubDir, 'electron.js');
fs.writeFileSync(stub, "module.exports = { app: { getPath: () => require('os').tmpdir() }, ipcMain: { handle() {} } };\n");
const realResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
    if (request === 'electron') return stub;
    return realResolve.call(this, request, ...rest);
};

const { _askSentence: askSentence } = require('../src/ipc/media.ipc');

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

test('a sentence naming no kind: films and series, one of each in turn', async () => {
    const calls = [];
    const fake = async (q) => { calls.push(q); return { success: true, results: [1, 2, 3].map(i => `${q.mediaType}${i}`) }; };
    const out = await askSentence('heist in Paris from the 90s', 'fr-FR', fake);
    assert.deepStrictEqual(calls.map(c => c.mediaType), ['movie', 'tv']);
    assert.deepStrictEqual([calls[0].look, calls[0].yearMin, calls[0].yearMax, calls[0].language], ['heist in Paris', 1990, 1999, 'fr-FR']);
    assert.deepStrictEqual(out.results, ['movie1', 'tv1', 'movie2', 'tv2', 'movie3', 'tv3']);
    assert.ok(out.parts.some(p => p.key === 'look'));
});

test('a sentence naming a kind and genres: that kind only, with the genres', async () => {
    const calls = [];
    const fake = async (q) => { calls.push(q); return { success: true, results: ['a'] }; };
    await askSentence('un drame familial, série', 'fr-FR', fake);
    assert.deepStrictEqual(calls.map(c => c.mediaType), ['tv']);
    assert.deepStrictEqual(calls[0].genres, ['Drama', 'Family']);
});

test('the catalog down: its error, no results', async () => {
    const out = await askSentence('anything', 'en-US', async () => ({ success: false, error: 'catalog unavailable', results: [] }));
    assert.strictEqual(out.success, false);
    assert.deepStrictEqual(out.results, []);
});

(async () => {
    let failed = 0;
    for (const [name, fn] of tests) {
        try { await fn(); console.log(`  ok   ${name}`); }
        catch (e) { failed++; console.log(`  FAIL ${name}\n       ${e.message.split('\n')[0]}`); }
    }
    console.log(failed ? `${failed} of ${tests.length} failed` : `${tests.length}/${tests.length} passed`);
    process.exit(failed ? 1 : 0);
})();
