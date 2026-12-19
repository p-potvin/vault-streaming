// tests/test_ai_subtitles_from_catalog.js — AI subtitles from the subtitle catalog (Sat 19 Dec 2026): a file in another
// language is picked (English made by people first), read into cues and translated. Offline: the pure parts only.
//
//   node tests/test_ai_subtitles_from_catalog.js

const assert = require('assert');
const os = require('os');
const Module = require('module');

const origLoad = Module._load;
Module._load = function (request) {
    if (request === 'electron') return { app: { getPath: () => os.tmpdir() } };
    return origLoad.apply(this, arguments);
};
const ipc = require('../src/ipc/subtitles.ipc');

let failed = 0;
const test = (name, fn) => {
    try { fn(); console.log(`ok   ${name}`); } catch (e) { failed++; console.log(`FAIL ${name}\n     ${e.message}`); }
};

test('vttToCues reads WebVTT and SRT, drops tags, keeps multi-line cues', () => {
    const vtt = 'WEBVTT\n\n1\n00:00:01.000 --> 00:00:02.500 align:start\n<i>Hello</i>\nthere\n\n00:01.000 --> 00:02.000\n{\\an8}Short form\n';
    const cues = ipc._vttToCues(vtt);
    assert.deepStrictEqual(cues, [
        { start_ms: 1000, end_ms: 2500, text: 'Hello\nthere' },
        { start_ms: 1000, end_ms: 2000, text: 'Short form' },
    ]);
    const srt = '1\r\n00:00:03,200 --> 00:00:04,000\r\nLine\r\n\r\n2\r\n00:00:05,000 --> 00:00:06,000\r\n\r\n';
    assert.deepStrictEqual(ipc._vttToCues(srt), [{ start_ms: 3200, end_ms: 4000, text: 'Line' }]);
});

test('pickCatalogSource: English by people, then other languages, machine-translated, target last', () => {
    const pick = (rows) => ipc._pickCatalogSource(rows, 'fr');
    const fr = { fileId: 1, lang: 'fr' };
    const enMt = { fileId: 2, lang: 'en', machineTranslated: true };
    const es = { fileId: 3, lang: 'es' };
    const en = { fileId: 4, lang: 'en' };
    const enCam = { fileId: 5, lang: 'en', cam: true };
    assert.strictEqual(pick([fr, enMt, es, enCam, en]).fileId, 4);
    assert.strictEqual(pick([fr, enMt, es]).fileId, 3);
    assert.strictEqual(pick([fr, enMt]).fileId, 2);
    assert.strictEqual(pick([fr]).fileId, 1);
    assert.strictEqual(pick([{ lang: 'en' }]), null);   // no file id: nothing to download
});

if (failed) { console.log(`\n${failed} failed`); process.exit(1); }
console.log('\nall passed');
