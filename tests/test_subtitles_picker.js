// tests/test_subtitles_picker.js — which subtitle loads by default, and the main process's file handling.
// Offline: no subtitle source or vault-raggae requests.
//
//   node tests/test_subtitles_picker.js

const assert = require('assert');

global.window = {};
const { preferredSubtitleLang, pickBestSubtitle, srtToVtt, _shiftCues } = require('../js/player/subtitles');
const { _decodeSubtitle: decodeSubtitle, _cuesToVtt: cuesToVtt, _episodeImdbIdIfLocked: episodeImdbIdIfLocked } = require('../src/ipc/subtitles.ipc');

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

test('default language: the setting, "original" follows the stream language, "none" is none', () => {
    assert.strictEqual(preferredSubtitleLang({ defaultSubLang: 'en' }), 'en');
    assert.strictEqual(preferredSubtitleLang({ defaultSubLang: 'fr' }), 'fr');
    assert.strictEqual(preferredSubtitleLang({ defaultSubLang: 'qc' }), 'fr');
    assert.strictEqual(preferredSubtitleLang({ defaultSubLang: 'original', streamLang: 'fr' }), 'fr');
    assert.strictEqual(preferredSubtitleLang({ defaultSubLang: 'original', streamLang: 'multi' }), 'en');
    assert.strictEqual(preferredSubtitleLang({}), 'en');
    assert.strictEqual(preferredSubtitleLang({ defaultSubLang: 'und' }), null);
});

const R = (release, downloads, extra = {}) => ({ release, downloads, fileId: release, ...extra });

test('best subtitle: the same release group beats a more downloaded one', () => {
    const results = [
        R('The.Odyssey.2026.1080p.WEB-DL.DDP5.1.H.264-FLUX', 9000),
        R('The.Odyssey.2026.2160p.UHD.BluRay.REMUX.DV.HDR10-FraMeSToR', 1200),
    ];
    const pick = pickBestSubtitle(results, 'The.Odyssey.2026.2160p.UHD.BluRay.x265-FraMeSToR');
    assert.strictEqual(pick.release, results[1].release);
});

test('best subtitle: the same source (BluRay vs WEB) breaks a near tie', () => {
    const results = [R('Movie.2026.WEB-DL.1080p-AAA', 500), R('Movie.2026.BluRay.1080p-BBB', 450)];
    assert.strictEqual(pickBestSubtitle(results, 'Movie.2026.1080p.BluRay.x264-CCC').release, results[1].release);
});

test('best subtitle: machine translations last, hearing-impaired after plain', () => {
    const results = [R('A', 50000, { machineTranslated: true }), R('B', 900, { hearingImpaired: true }), R('C', 800)];
    assert.strictEqual(pickBestSubtitle(results, '').release, 'C');
    assert.strictEqual(pickBestSubtitle([R('A', 50000, { machineTranslated: true })], '').release, 'A', 'still better than nothing');
    assert.strictEqual(pickBestSubtitle([], 'x'), null);
});

test('best subtitle: a CAM/telesync subtitle loses to a proper release (unless a CAM plays)', () => {
    const results = [R('The.Odyssey.2026.1080p.CAM.x264-AAA', 73000), R('The.Odyssey.2026.TELESYNC.HEVC-BBB', 16000),
                     R('The.Odyssey.2026.MULTi.VFQ.UHD.BluRay-CCC', 521)];
    assert.strictEqual(pickBestSubtitle(results, 'The.Odyssey.2026.2160p.BluRay.REMUX-XYZ').release, results[2].release);
    assert.strictEqual(pickBestSubtitle(results, 'The.Odyssey.2026.CAM.x264-AAA').release, results[0].release);
});

test('decoding: UTF-8, UTF-8 with BOM, UTF-16 LE, Windows-1252', () => {
    const text = '1\n00:00:01,000 --> 00:00:02,000\nÇa va très bien, Hélène\n';
    assert.strictEqual(decodeSubtitle(Buffer.from(text, 'utf8')), text);
    assert.strictEqual(decodeSubtitle(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text, 'utf8')])), text);
    assert.strictEqual(decodeSubtitle(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')])), text);
    assert.strictEqual(decodeSubtitle(Buffer.from(text, 'latin1')), text, 'a Windows-1252 file keeps its accents');
});

test('transcript cues -> WebVTT', () => {
    const vtt = cuesToVtt([{ start_ms: 1500, end_ms: 3200, text: 'Winter is coming.' },
                           { start_ms: 3661001, end_ms: 3661001, text: 'Short' }, { start_ms: 5, end_ms: 9, text: '  ' }]);
    assert.ok(vtt.startsWith('WEBVTT\n'));
    assert.ok(vtt.includes('00:00:01.500 --> 00:00:03.200\nWinter is coming.'));
    assert.ok(vtt.includes('01:01:01.001 --> 01:01:01.501\nShort'), 'a zero-length cue gets half a second');
    assert.ok(!/-->\s*\n\s*\n/.test(vtt), 'empty cues are dropped');
});

test('srt -> vtt keeps cues', () => {
    const vtt = srtToVtt('﻿1\r\n00:00:01,000 --> 00:00:02,500\r\nHello\r\n');
    assert.ok(vtt.startsWith('WEBVTT'));
    assert.ok(vtt.includes('00:00:01.000 --> 00:00:02.500'));
});

test('_shiftCues shifts live-sorting TextTrackCueList without skipping or double-shifting', () => {
    const list = [];
    const sortList = () => list.sort((a, b) => (a._start - b._start) || (b._end - a._end));
    const makeCue = (text, start, end) => {
        const cue = { text, _start: start, _end: end };
        Object.defineProperty(cue, 'startTime', {
            get: () => cue._start,
            set: (v) => { cue._start = v; sortList(); },
            enumerable: true
        });
        Object.defineProperty(cue, 'endTime', {
            get: () => cue._end,
            set: (v) => { cue._end = v; sortList(); },
            enumerable: true
        });
        return cue;
    };
    list.push(makeCue('First', 10.0, 11.5), makeCue('Second', 11.5, 13.0), makeCue('Third', 13.0, 14.5));
    const track = { cues: list };

    _shiftCues(track, 2.0);
    assert.deepStrictEqual(
        list.map(c => [c.text, c.startTime, c.endTime]),
        [['First', 12.0, 13.5], ['Second', 13.5, 15.0], ['Third', 15.0, 16.5]]
    );

    _shiftCues(track, -2.0);
    assert.deepStrictEqual(
        list.map(c => [c.text, c.startTime, c.endTime]),
        [['First', 10.0, 11.5], ['Second', 11.5, 13.0], ['Third', 13.0, 14.5]]
    );
});

test('episodeImdbIdIfLocked returns episode imdb_id only when order_locked === "imdb"', async () => {
    const catalog = require('../src/catalog');
    const origFind = catalog.findCatalogItem;
    catalog.findCatalogItem = async (id) => {
        if (String(id) === '1433') {
            return {
                raw_enrichment: {
                    tmdb: {
                        'en-US': {
                            order_locked: 'imdb',
                            season_details: { '12': { episodes: [{ episode_number: 7, imdb_id: 'tt6189004' }] } }
                        }
                    }
                }
            };
        }
        return {
            raw_enrichment: {
                tmdb: {
                    'en-US': {
                        season_details: { '1': { episodes: [{ episode_number: 1, imdb_id: 'tt0959621' }] } }
                    }
                }
            }
        };
    };
    try {
        assert.strictEqual(await episodeImdbIdIfLocked(1433, 12, 7), 'tt6189004');
        assert.strictEqual(await episodeImdbIdIfLocked(1433, 12, 99), null);
        assert.strictEqual(await episodeImdbIdIfLocked(1396, 1, 1), null);
    } finally {
        catalog.findCatalogItem = origFind;
    }
});

(async () => {
    let failed = 0;
    for (const [name, fn] of tests) {
        try { await fn(); console.log(`ok   ${name}`); } catch (e) { failed++; console.log(`FAIL ${name}\n     ${e.message}`); }
    }
    console.log(`${tests.length - failed}/${tests.length} passed`);
    process.exit(failed ? 1 : 0);
})();
