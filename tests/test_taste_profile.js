// The Taste Profile (src/taste-profile.js) and the marks brought in line with the settings (src/taste-history.js).
// Plain Node (node:sqlite), no network: the catalog and the store are fakes.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { buildProfile, factsOf, exposureOf, titleOf, createPublisher } = require('../src/taste-profile');
const th = require('../src/taste-history');

const NOW = Date.parse('2026-12-24T12:00:00Z');
const at = '2026-12-23T20:00:00Z';
const play = (item_id, extra) => ({ item_id, context: 'title', started_at: at, played_s: 6000, coverage: 0.9, replays: 0, end_reason: 'ended', ...extra });
const fact = (genre, decade, people = [], more = {}) => ({ genre, decade, language: 'en', people: people.map((name) => ({ name, share: 1 })), studio: [], series: null, keyword: [], ...more });

(async () => {
    assert.strictEqual(titleOf('tv:1399:2:3'), 'tv:1399');
    assert.strictEqual(titleOf('G:/videos/a.mp4'), null);

    // -- one title: finished, rated, disliked --------------------------------------------------------------------------
    const facts = new Map([
        ['movie:1', fact(['Crime'], '1990s', ['Dir A'])], ['movie:2', fact(['Horror'], '2020s', ['Dir B'])],
        ['movie:3', fact(['Horror'], '2020s', ['Dir B'])], ['tv:9', fact(['Drama'], '2010s', [], { series: 'Long Series', studio: ['Net'] })],
        ['movie:4', fact(['Comedy'], '2000s')],
    ]);
    const plays = [play('movie:1'), play('movie:2'), play('movie:3', { played_s: 12, coverage: 0.002, end_reason: 'closed' }),
        play('movie:4', { played_s: 10, coverage: 0.001, end_reason: 'closed' }), play('movie:4', { played_s: 300, coverage: 0.05, end_reason: 'closed' }),
        play('G:/videos/a.mp4')];
    for (let e = 1; e <= 40; e++) plays.push(play(`tv:9:1:${e}`));
    const marks = [{ target: 'item', value: 'movie:1', mark: 'rating', score: 5, at }, { target: 'item', value: 'movie:2', mark: 'rating', score: 1.5, at },
        { target: 'item', value: 'movie:3', mark: 'rating', score: 1, at }, { target: 'item', value: 'G:/videos/a.mp4', mark: 'favorite', at }];
    const p = buildProfile({ plays, marks, facts, now: NOW, seeks: [{ item_id: 'movie:1', from_s: 100, to_s: 60 }] });
    assert.strictEqual(p.template_version, '1');
    assert.ok(p.items['movie:1'] > 4, 'finished and rated 10');
    assert.ok(p.items['movie:2'] <= -1, 'finished then rated 3 of 10 is a dislike');
    assert.ok(p.items['tv:9'] <= 6, 'forty episodes do not make the whole profile');
    assert.ok(!Object.keys(p.items).some((k) => k.startsWith('G:')), 'local files left out');
    assert.strictEqual(p.counts.early_closes, 1, 'a close taken up again the same day is not a refusal');
    assert.deepStrictEqual([p.counts.likes, p.counts.dislikes, p.counts.ratings], [1, 2, 3], 'high and low ratings count as evidence');
    assert.ok(p.affinity.genre.Crime > 0 && p.affinity.genre.Horror < 0);
    assert.ok(p.affinity.series['Long Series'] > 0 && p.affinity.studio.Net > 0 && p.affinity.decade['1990s'] > 0 && p.affinity.language.en !== undefined);
    assert.strictEqual(p.anti_taste.genre.Horror.explicit, 0.6, 'two disliked titles');
    assert.strictEqual(p.anti_taste.person['Dir B'].score, 0.6);
    assert.ok(!p.anti_taste.genre.Crime);
    assert.deepStrictEqual(p.moments['movie:1'].liked, [[60, 100]]);

    // -- inferred anti-taste: offered a lot, hardly watched, and never above 0.4 ----------------------------------------
    const many = new Map(), manyPlays = [];
    for (let i = 100; i < 125; i++) { many.set(`movie:${i}`, fact(['Crime'], '1990s')); manyPlays.push(play(`movie:${i}`)); }
    const offered = exposureOf([...Array(30)].map((_, i) => ({ genres: i < 20 ? ['Western'] : ['Crime'], year: 1995 })));
    assert.strictEqual(offered.genre.Western, 20);
    const q = buildProfile({ plays: manyPlays, facts: many, exposure: offered, now: NOW });
    assert.strictEqual(q.anti_taste.genre.Western.explicit, 0);
    assert.ok(q.anti_taste.genre.Western.score > 0.2 && q.anti_taste.genre.Western.score <= 0.4);
    assert.ok(!q.anti_taste.genre.Crime);
    assert.deepStrictEqual(buildProfile({ plays: manyPlays.slice(0, 5), facts: many, exposure: offered, now: NOW }).anti_taste.genre, {},
        'a handful of titles infers nothing');

    // -- what a title is ------------------------------------------------------------------------------------------------
    const f = factsOf({ category: 'movie', title: 'X', year: 1999, genres: ['Sci-Fi'], raw_enrichment: { tmdb: {
        'en-US': { original_language: 'fr' }, credits: { cast: [{ name: 'Lead' }, { name: 'Second' }], crew: [{ name: 'Boss', job: 'Director' }] } } } });
    assert.deepStrictEqual([f.decade, f.language, f.people.map((x) => x.name)], ['1990s', 'fr', ['Boss', 'Lead', 'Second']]);
    assert.ok(f.people[1].share > f.people[2].share, 'billing order counts');
    const bare = factsOf({ category: 'movie', title: 'Y', year: 1980, genres: [], cast_or_credits: ['Ann Doe (director)', 'Bo Ek (writer)', 'Cy Fox as Hero'] });
    assert.deepStrictEqual(bare.people.map((x) => x.name), ['Ann Doe', 'Cy Fox']);

    // -- the settings' ratings and watchlist become marks, once ----------------------------------------------------------
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'taste-profile-'));
    th.open({ getPath: () => dir, getVersion: () => '0' }, 'vault-streaming');
    const settings = { ratings: { 'movie:1': 9, 'tv:9': 3, bad: 4 }, library: [{ id: 5, media_type: 'movie', title: 'Five' }, { id: 'tt1', title: 'no catalog id' }] };
    assert.strictEqual(th.syncMarks(settings).changed, 3);
    assert.strictEqual(th.syncMarks(settings).changed, 0, 'a second pass records nothing');
    assert.strictEqual(th.syncMarks({}).changed, 0, 'settings that were not read clear nothing');
    assert.strictEqual(th.syncMarks({ ratings: { 'movie:1': 8 }, library: [] }).changed, 3, 'one changed, one cleared, one taken off the list');
    const live = th.database().prepare('SELECT value, mark, score FROM marks WHERE cleared_at IS NULL').all().map((m) => ({ ...m }));
    assert.deepStrictEqual(live, [{ value: 'movie:1', mark: 'rating', score: 4 }]);

    // an episode's rating is a mark of its own: the series' rating stays, and a bad episode doesn't disown the series
    assert.strictEqual(th.syncMarks({ ratings: { 'movie:1': 8 }, episodeRatings: { 'tv:9:1:2': 2, 'tv:9': 1 } }).changed, 1);
    assert.strictEqual(th.syncMarks({ ratings: { 'movie:1': 8 } }).changed, 0, 'a client that knows no episode ratings clears none');
    assert.strictEqual(th.syncMarks({ episodeRatings: {} }).changed, 1);
    const rated = (...marks) => buildProfile({ marks: marks.map(([value, score]) => ({ target: 'item', value, mark: 'rating', score, at: new Date(NOW).toISOString() })), now: NOW });
    const weight = (p) => p.items['tv:9'] || 0;
    assert.strictEqual(weight(rated(['tv:9', 5], ['tv:9:1:2', 0])), weight(rated(['tv:9', 5])), 'the series\' own rating wins');
    assert.strictEqual(rated(['tv:9:1:2', 0]).counts.dislikes, 0);

    // -- the publisher --------------------------------------------------------------------------------------------------
    let up = false, asked = 0; const got = [];
    const pub = createPublisher({ db: th.database, pauseMs: 0, offered: async () => [],
        lookup: async () => { asked++; return up ? { category: 'movie', title: 'T', year: 2001, genres: ['Crime'] } : undefined; },
        send: async (profile) => { got.push(profile); return { bytes: 1 }; } });
    assert.strictEqual((await pub.tick(NOW)).sent, false, 'gateway down: nothing sent');
    assert.strictEqual(got.length, 0);
    up = true;
    assert.strictEqual((await pub.tick(NOW)).sent, true);
    assert.strictEqual(got[0].affinity.genre.Crime > 0, true);
    const before = asked;
    assert.strictEqual((await pub.tick(NOW + 7200000)).why, 'nothing new');
    th.syncMarks({ ratings: { 'movie:1': 10 } });
    assert.strictEqual((await pub.tick(NOW + 60000)).why, 'too soon');
    assert.strictEqual((await pub.tick(NOW + 7200000)).sent, true);
    assert.strictEqual(asked, before, 'known titles are not asked for again');
    assert.strictEqual(th.database().prepare('SELECT count(*) AS n FROM profiles').get().n, 2);
    th.close();
    fs.rmSync(dir, { recursive: true, force: true });
    console.log('✓ taste profile: weights, anti-taste, facts, marks from the settings, publisher');
})().catch((e) => { console.error(e); process.exit(1); });
