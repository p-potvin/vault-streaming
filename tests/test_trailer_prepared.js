// tests/test_trailer_prepared.js — the front-page job (scripts/ingest-front-page.js) prepares trailers ahead and counts
// only the titles that need an outside request: src/trailers.js isPrepared reads index.json and the cache folder.
//
//   node tests/test_trailer_prepared.js

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vs-trailer-prep-'));
process.env.TRAILER_CACHE_DIR = dir;
process.env.RAGGAE_URL = 'http://127.0.0.1:8750';   // this device keeps its own cache (not another tailnet device)
const trailers = require('../src/trailers');

const now = new Date().toISOString();
const old = new Date(Date.now() - 30 * 24 * 3600 * 1000).toISOString();
fs.writeFileSync(path.join(dir, 'index.json'), JSON.stringify({
    keys: {
        'movie:1:en-US': { youtube_id: 'AAAAAAAAAAA', provider: 'tmdb', resolved_at: now },     // file below
        'movie:2:en-US': { youtube_id: 'BBBBBBBBBBB', provider: 'tmdb', resolved_at: now },     // no file yet
        'movie:3:en-US': { none: true, resolved_at: now },                                      // recent miss
        'movie:4:en-US': { none: true, resolved_at: old },                                      // miss, asked again
        'tv:5:fr-FR': { youtube_id: 'CCCCCCCCCCC', provider: 'kinocheck', resolved_at: now },  // download failed today
    },
    downloads: { CCCCCCCCCCC: { failed_at: now, error: 'HTTP 403' } },
}));
fs.writeFileSync(path.join(dir, 'AAAAAAAAAAA.mp4'), 'x');

try {
    assert.strictEqual(trailers.isPrepared({ id: 1, mediaType: 'movie', language: 'en-US' }), true, 'key and file');
    assert.strictEqual(trailers.isPrepared({ id: 2, mediaType: 'movie', language: 'en-US' }), false, 'key, no file: download');
    assert.strictEqual(trailers.isPrepared({ id: 3, mediaType: 'movie', language: 'en-US' }), true, 'a recent miss is not asked again');
    assert.strictEqual(trailers.isPrepared({ id: 4, mediaType: 'movie', language: 'en-US' }), false, 'an old miss is');
    assert.strictEqual(trailers.isPrepared({ id: 5, mediaType: 'tv', language: 'fr-FR' }), true, 'a failed download waits a day');
    assert.strictEqual(trailers.isPrepared({ id: 1, mediaType: 'movie', language: 'fr-FR' }), false, 'per language');
    assert.strictEqual(trailers.isPrepared({ id: 6, mediaType: 'tv', language: 'en-US' }), false, 'unknown title');
    console.log('ok   trailers: prepared ahead or not, from index.json and the cache folder');
} finally {
    fs.rmSync(dir, { recursive: true, force: true });
}
