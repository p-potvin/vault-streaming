// The taste history of the TV, the phones and browsers (web/device-taste.js, web/devices.js), made from what they
// already tell the server. Plain Node (node:sqlite), no network.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createTracker } = require('../web/device-taste');
const { createDevices } = require('../web/devices');

(async () => {
    // -- the tracker: reports every 30 s ---------------------------------------------------------------------------------
    let t = Date.parse('2026-12-24T20:00:00Z');
    const batches = [];
    const tracker = createTracker({ record: (b) => batches.push(b), now: () => t });
    const film = { mediaType: 'movie', tmdbId: 603, title: 'A film', durationSec: 1000 };
    const at = (data, pos, seconds) => { t += seconds * 1000; tracker.progress({ ...data, positionSec: pos }); };
    at(film, 30, 0); at(film, 60, 30); at(film, 60, 30); at(film, 90, 30);   // a 30 s pause in there
    at(film, 40, 30);                                                        // a jump back
    at(film, 70, 30); at(film, 500, 30); at(film, 530, 30);                  // a jump forward
    let play = batches[batches.length - 1].play;
    assert.strictEqual(play.ended_at, null, 'still playing');
    assert.strictEqual(play.played_s, 150);
    assert.deepStrictEqual(play.segments, [[0, 90], [500, 530]]);
    assert.deepStrictEqual([play.seeks, play.replays, play.seek_back_s, play.seek_fwd_s], [2, 1, 50, 430]);
    const episode = { mediaType: 'tv', tmdbId: 1399, title: 'A series', season: 1, episode: 2, durationSec: 100 };
    at(episode, 5, 30);
    const closed = batches[batches.length - 2].play;
    assert.strictEqual(closed.end_reason, 'replaced');
    at(episode, 35, 30); at(episode, 65, 30); at(episode, 96, 30);
    tracker.finish('closed');
    play = batches[batches.length - 1].play;
    assert.deepStrictEqual([play.item_id, play.end_reason, play.coverage], ['tv:1399:1:2', 'ended', 0.96]);
    const n = batches.length;
    tracker.progress({ mediaType: 'movie', title: 'no id', positionSec: 5 });
    tracker.finish('closed');
    assert.strictEqual(batches.length, n, 'nothing to say about a title without an id');
    at(film, 600, 30); at(film, 610, 3600);                                  // an hour later: another playback
    assert.strictEqual(new Set(batches.slice(n).map((b) => b.play.play_id)).size, 2);
    tracker.finish('closed');

    // -- a device's own database, through the server's calls ---------------------------------------------------------------
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'vw-device-taste-'));
    const dir = path.join(userData, 'devices', '100.101.5.7');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'vault-settings.json'), JSON.stringify({ myRatings: { 'movie:1': 9 }, library: [] }));
    fs.writeFileSync(path.join(dir, 'vault-watch-history.json'), JSON.stringify({ items: { 'movie:7': { key: 'movie:7', mediaType: 'movie',
        tmdbId: 7, title: 'Seen before', positionSec: 990, durationSec: 1000, completed: true, lastWatched: '2026-12-01T00:00:00Z' } } }));
    const log = console.log; console.log = () => { };
    const devices = createDevices({ userData, loadSharedSettings: () => ({ lang: 'fr', myRatings: { 'movie:9': 10 }, myEpisodeRatings: { 'tv:9:1:1': 10 }, library: [{ id: 9 }] }), envExtras: () => ({}) });
    const req = { socket: { remoteAddress: '100.101.5.7' }, get: () => undefined };
    const call = async (channel, data) => {
        const r = await devices.route(req, channel).invoke(channel, [data], 'tv');
        assert.ok(r.ok, r.error);
        return r.result;
    };
    assert.deepStrictEqual(await call('watch-history:set-progress', { ...film, positionSec: 20 }), { success: true }, 'the answer is what it was');
    await call('watch-history:mark-watched', { mediaType: 'tv', tmdbId: 5, title: 'S', season: 1, episode: 1 });
    assert.strictEqual(await call('save-settings', { myRatings: { 'movie:1': 9, 'movie:2': 3 }, library: [{ id: 4, media_type: 'movie', title: 'Later' }] }), true);
    // "not for me" stays with the device that said it
    const mark = (kind, value) => ({ events: [{ kind, target: 'item', value }], item: { item_id: value, kind: 'movie', title: 'T' } });
    await call('taste:events', mark('not_for_me', 'movie:50'));
    await call('taste:events', mark('not_for_me', 'movie:51'));
    await call('taste:events', mark('not_for_me_clear', 'movie:50'));
    const other = { socket: { remoteAddress: '100.101.5.8' }, get: () => undefined };
    const here = { socket: { remoteAddress: '127.0.0.1' }, get: () => undefined };
    assert.deepStrictEqual(devices.notForMe(req), [{ target: 'item', value: 'movie:51' }]);
    assert.deepStrictEqual([devices.notForMe(other), devices.notForMe(here)], [[], null], "nobody else's");
    const fresh = (await devices.route(other, 'get-settings').invoke('get-settings', [], 'x')).result;
    assert.deepStrictEqual([fresh.lang, fresh.myRatings, fresh.myEpisodeRatings, fresh.library], ['fr', undefined, undefined, undefined], "a new device doesn't start with the PC's taste");
    assert.deepStrictEqual((await call('taste:summary', {})).notForMe, ['movie:51']);
    devices.flushAll();
    console.log = log;
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(path.join(dir, 'vault-streaming-taste.db'), { readOnly: true });
    const plays = db.prepare('SELECT item_id, end_reason, context FROM plays ORDER BY item_id').all().map((p) => `${p.item_id} ${p.end_reason} ${p.context}`);
    assert.deepStrictEqual(plays, ['movie:603 closed device', 'movie:7 ended legacy', 'tv:5:1:1 ended marked']);
    const marks = db.prepare('SELECT value, mark, score FROM marks WHERE cleared_at IS NULL ORDER BY value').all().map((m) => `${m.value} ${m.mark} ${m.score}`);
    assert.deepStrictEqual(marks, ['movie:1 rating 4.5', 'movie:2 rating 1.5', 'movie:4 like null', 'movie:51 not_for_me null']);
    db.close();
    assert.ok(!fs.existsSync(path.join(userData, 'vault-streaming-taste.db')), "nothing goes into the PC's taste");
    fs.rmSync(userData, { recursive: true, force: true });
    console.log('✓ device taste: plays, seeks, marks, each device its own database');
    process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
