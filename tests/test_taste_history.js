// Taste history (src/taste-history.js + js/player/taste-tracker.js): the store, the legacy import and the tracker
// driven by a fake <video>. Plain Node (node:sqlite), no Electron.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'taste-'));
{
    const { DatabaseSync } = require('node:sqlite');
    const old = new DatabaseSync(path.join(dir, 'test-app-taste.db'));
    old.exec('CREATE TABLE plays (play_id TEXT PRIMARY KEY, item_id TEXT, session TEXT, context TEXT, started_at TEXT,'
        + ' ended_at TEXT, start_pos_s REAL, end_pos_s REAL, max_pos_s REAL, length_s REAL, played_s REAL, coverage REAL,'
        + ' segments TEXT, seeks INTEGER, seek_back_s REAL, seek_fwd_s REAL, pauses INTEGER, rate_max REAL, muted_s REAL,'
        + ' fullscreen INTEGER, end_reason TEXT)');
    old.close();
}
const th = require('../src/taste-history');
const handlers = {};
const app = { getPath: () => dir, getVersion: () => '0.0.0-test', on: () => { } };
th.registerTasteHandlers({ handle: (k, f) => { handlers[k] = f; } }, app, 'test-app');

// -- legacy import: idempotent, maps local / movie / tv --------------------------------------------------------------
const legacy = { items: {
    'local:a.mp4': { key: 'local:a.mp4', mediaType: 'local', title: 'a.mp4', positionSec: 300, durationSec: 600, completed: false, lastWatched: '2026-11-10T19:24:02.110Z' },
    'movie:603': { key: 'movie:603', mediaType: 'movie', tmdbId: 603, title: 'A film', positionSec: 7000, durationSec: 7200, completed: true, lastWatched: '2026-11-11T10:00:00.000Z' },
    'tv:1:2:3': { key: 'tv:1:2:3', mediaType: 'tv', tmdbId: 1, season: 2, episode: 3, title: 'A series', positionSec: 60, durationSec: 1800, completed: false, lastWatched: '2026-11-12T10:00:00.000Z' },
} };
assert.strictEqual(th.importWatchHistory(() => legacy).imported, 3);
assert.strictEqual(th.importWatchHistory(() => legacy).imported, 0, 'a second import adds nothing');
assert.strictEqual(th.itemIdOf(legacy.items['tv:1:2:3']), 'tv:1:2:3');
assert.strictEqual(th.itemIdOf(legacy.items['local:a.mp4']), 'name:a.mp4');

// -- the tracker on a fake <video> ------------------------------------------------------------------------------------
class FakeVideo extends EventTarget {
    constructor() { super(); this.currentTime = 0; this.duration = NaN; this.paused = true; this.ended = false; this.playbackRate = 1;
        this.volume = 1; this.muted = false; this.dataset = {}; this.attrs = {}; this.currentSrc = ''; }
    getAttribute(k) { return this.attrs[k] || null; }
    fire(type) { this.dispatchEvent(new Event(type)); }
}
const vp = new FakeVideo();
const sent = [];
global.window = { addEventListener: () => { }, electronAPI: { tasteEvents: (b) => { sent.push(b); return Promise.resolve(handlers['taste:events']({}, b)); } } };
global.document = { fullscreenElement: null, pictureInPictureElement: null, addEventListener: () => { }, getElementById: () => vp };
const realSetInterval = global.setInterval;
global.setInterval = () => 0;
require('../js/player/taste-tracker.js');
global.setInterval = realSetInterval;
let item = { item_id: 'G:/videos/b.mp4', kind: 'video', title: 'b.mp4', path: 'G:/videos/b.mp4', attrs: { folder: 'G:/videos' }, context: 'folder' };
window.tasteTracker.init({ video: vp, describe: () => (item ? { ...item } : null) });

vp.attrs.src = 'file:///G:/videos/b.mp4'; vp.currentSrc = vp.attrs.src;
vp.fire('loadstart');
vp.duration = 100; vp.paused = false; vp.fire('playing');
for (let t = 1; t <= 40; t++) { vp.currentTime = t; vp.fire('timeupdate'); }
vp.fire('seeking'); vp.currentTime = 10; vp.fire('seeked');          // a replay of 30 s
for (let t = 11; t <= 20; t++) { vp.currentTime = t; vp.fire('timeupdate'); }
vp.paused = true; vp.fire('pause'); vp.paused = false; vp.fire('playing');
vp.playbackRate = 1.5; vp.fire('ratechange');
delete vp.attrs.src; vp.fire('emptied');                                    // closed

const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync(path.join(dir, 'test-app-taste.db'));
const play = db.prepare("SELECT * FROM plays WHERE item_id = 'G:/videos/b.mp4'").get();
assert.ok(play, 'the playback has a rollup');
assert.strictEqual(play.end_reason, 'closed');
assert.strictEqual(play.seeks, 1);
assert.ok(play.seek_back_s >= 29, 'seek back counted');
assert.strictEqual(play.pauses, 1);
assert.strictEqual(play.replays, 1, 'the replay is on the playback row');
// progress events carry the seconds since the previous one: together they make the playback's played_s
const progressSum = db.prepare("SELECT sum(played_s) AS s FROM events WHERE play_id = ? AND kind = 'progress'").get(play.play_id).s;
assert.ok(Math.abs(progressSum - play.played_s) < 0.5, `progress ${progressSum} vs played ${play.played_s}`);
assert.strictEqual(play.rate_max, 1.5);
assert.ok(Math.abs(play.coverage - 0.4) < 0.02, `coverage ${play.coverage}`);
assert.deepStrictEqual(JSON.parse(play.segments), [[0, 40]]);
const kinds = db.prepare("SELECT kind FROM events WHERE play_id = ? ORDER BY id").all(play.play_id).map((r) => r.kind);
for (const k of ['open', 'play_start', 'seek', 'pause', 'resume', 'rate', 'close']) assert.ok(kinds.includes(k), `event ${k}`);
const daily = db.prepare("SELECT * FROM daily WHERE item_id = 'G:/videos/b.mp4'").get();
assert.strictEqual(daily.starts, 1);
assert.strictEqual(daily.replays, 1);
assert.strictEqual(db.prepare("SELECT value FROM meta WHERE key = 'template_version'").get().value, th.TEMPLATE_VERSION);

// an early close: a few seconds, then the next item
item = { item_id: 'G:/videos/c.mp4', kind: 'video', title: 'c.mp4', path: 'G:/videos/c.mp4', context: 'folder' };
vp.attrs.src = 'file:///G:/videos/c.mp4'; vp.fire('loadstart'); vp.currentTime = 0; vp.playbackRate = 1; vp.fire('playing');
for (let t = 1; t <= 4; t++) { vp.currentTime = t; vp.fire('timeupdate'); }
window.tasteTracker.reason('next');
item = { item_id: 'G:/videos/d.mp4', kind: 'video', title: 'd.mp4', context: 'folder' };
vp.attrs.src = 'file:///G:/videos/d.mp4'; vp.fire('loadstart');
const c = db.prepare("SELECT end_reason FROM plays WHERE item_id = 'G:/videos/c.mp4'").get();
assert.strictEqual(c.end_reason, 'next');
assert.strictEqual(db.prepare("SELECT early_closes FROM daily WHERE item_id = 'G:/videos/c.mp4'").get().early_closes, 1);

// muted at 2x: muted_s is in the same (wall) seconds as played_s
item = { item_id: 'G:/videos/e.mp4', kind: 'video', title: 'e.mp4', context: 'folder' };
vp.attrs.src = 'file:///G:/videos/e.mp4'; vp.fire('loadstart'); vp.currentTime = 0; vp.fire('playing');
vp.playbackRate = 2; vp.muted = true;
for (let t = 2; t <= 20; t += 2) { vp.currentTime = t; vp.fire('timeupdate'); }
vp.playbackRate = 1; vp.muted = false;
delete vp.attrs.src; vp.fire('emptied');
const e = db.prepare("SELECT played_s, muted_s FROM plays WHERE item_id = 'G:/videos/e.mp4'").get();
assert.strictEqual(e.played_s, 10);
assert.strictEqual(e.muted_s, 10);

// explicit marks
window.tasteTracker.mark('not_for_me', { target: 'folder', value: 'G:/videos' });
window.tasteTracker.mark('favorite', { item_id: 'G:/videos/b.mp4' });
window.tasteTracker.mark('unfavorite', { item_id: 'G:/videos/b.mp4' });
const marks = db.prepare('SELECT mark, value, cleared_at FROM marks ORDER BY mark').all();
assert.deepStrictEqual(marks.map((m) => [m.mark, m.value, !!m.cleared_at]),
    [['favorite', 'G:/videos/b.mp4', true], ['not_for_me', 'G:/videos', false]]);
window.tasteTracker.mark('like', { item_id: 'movie:603' });
window.tasteTracker.mark('removed', { item_id: 'movie:603', extra: { from: 'library' } });
assert.ok(db.prepare("SELECT cleared_at FROM marks WHERE mark = 'like' AND value = 'movie:603'").get().cleared_at,
    'a removal clears the like');

db.close();
th.close();
fs.rmSync(dir, { recursive: true, force: true });
console.log('taste history: all checks passed');
process.exit(0);  // the tracker's flush timer would keep Node alive
