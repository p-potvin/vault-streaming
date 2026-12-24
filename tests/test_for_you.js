// tests/test_for_you.js — src/for-you.js: the For You rows from a device's taste (no network: fake catalog reads).
const assert = require('assert');
const { forYouRows, _internals } = require('../src/for-you');

const card = (id, title, genres, votes, year, extra = {}) => ({ id, media_type: 'movie', title, genres, votes, year: String(year),
    rating: '7.5', poster: `https://img/${id}.jpg`, ...extra });
const DETAILS = {
    'movie:1': { genres: [{ name: 'Crime' }, { name: 'Drama' }], credits: {
        cast: [{ id: 100, name: 'Actor A', order: 0 }, { id: 101, name: 'Actor B', order: 1 }],
        crew: [{ id: 200, name: 'Director D', job: 'Director' }] } },
    'movie:2': { genres: [{ name: 'Crime' }], credits: { cast: [{ id: 100, name: 'Actor A', order: 0 }],
        crew: [{ id: 200, name: 'Director D', job: 'Director' }] } },
    'movie:5': { title: 'Known By Its Rating', genres: [{ name: 'Crime' }], credits: { cast: [], crew: [] } },
    'movie:9': { genres: [{ name: 'Horror' }], credits: { cast: [], crew: [] } },
};
const calls = [];
const deps = {
    details: async (t, id) => DETAILS[`${t}:${id}`] || null,
    similar: async ({ tmdbId }) => { calls.push(['similar', tmdbId]);
        return [card(11, 'Sim 1', 'Crime', 50000, 2024), card(12, 'Sim 2', 'Drama', 20000, 2020), card(13, 'Sim 3', 'Crime', 9000, 2019),
            card(14, 'Sim 4', 'Crime', 3000, 2023), card(2, 'Liked already', 'Crime', 900000, 2010), card(15, 'Seen', 'Crime', 1000, 2024)]; },
    person: async ({ id, role }) => { calls.push(['person', id, role]);
        return [card(30 + id, `P${id}a`, 'Crime', 100000, 2022), card(40 + id, `P${id}b`, 'Drama', 5000, 2015),
            card(50 + id, `P${id}c`, 'Crime', 70000, 2024), card(60 + id, `P${id}d`, 'Thriller', 800, 2001),
            card(11, 'Sim 1 again', 'Crime', 50000, 2024)]; },
    popular: async (t) => t === 'movie' ? [card(70, 'Pop crime', 'Crime', 300000, 2025), card(71, 'Pop horror', 'Horror', 300000, 2025),
        card(72, 'Pop comedy', 'Comedy', 200000, 2025), card(73, 'Pop family', 'Family', 150000, 2024), card(74, 'Pop doc', 'Documentary', 90000, 2025),
        card(75, 'Pop music', 'Music', 90000, 2024), card(76, 'Pop drama', 'Drama', 400000, 2025), card(77, 'Pop war', 'War', 120000, 2023),
        card(78, 'Pop crime 2', 'Crime', 250000, 2024), card(79, 'Pop crime 3', 'Crime', 200000, 2025)] : [],
};

(async () => {
    const res = await forYouRows({ language: 'en-US',
        liked: [{ mediaType: 'movie', tmdbId: 1, title: 'Liked One', weight: 2 }, { mediaType: 'movie', tmdbId: 2, title: 'Liked Two', weight: 1 }],
        disliked: [{ mediaType: 'movie', tmdbId: 9, title: 'Bad' }], seen: ['movie:15'] }, deps);
    assert.ok(res.success);
    const kinds = res.rows.map(r => r.kind);
    assert.strictEqual(res.rows[0].title, 'Because you liked Liked One');
    assert.ok(kinds.includes('director') && res.rows.find(r => r.kind === 'director').title.includes('Director D'), 'a director row');
    assert.ok(res.rows.find(r => r.kind === 'actor' && r.title === 'Because you like Actor A'), 'an actor row');
    const all = res.rows.flatMap(r => r.items.map(c => `${c.media_type}:${c.id}`));
    assert.strictEqual(new Set(all).size, all.length, 'a title in one row at most');
    assert.ok(!all.includes('movie:15') && !all.includes('movie:2') && !all.includes('movie:1'), 'seen and liked titles left out');
    assert.ok(!all.includes('movie:71'), 'the disliked genre is kept out of the popular rows');
    const diff = res.rows.find(r => r.kind === 'different');
    assert.ok(diff && diff.items.every(c => !/crime|drama|horror/i.test(c.genres)), 'Something different: outside liked and disliked genres');
    // newer, more voted first in a row
    const because = res.rows[0].items.map(c => c.id);
    assert.ok(because.indexOf(11) < because.indexOf(13), 'popular and recent ranked first');
    // French titles
    _internals.answerCache.clear();
    const frRes = await forYouRows({ language: 'fr-CA', liked: [{ mediaType: 'movie', tmdbId: 1, title: 'Liked One', weight: 2 }] }, deps);
    assert.strictEqual(frRes.rows[0].title, 'Parce que vous avez aimé Liked One');
    // nothing liked: only the popular row, no crash
    const empty = await forYouRows({ language: 'en-US' }, deps);
    assert.ok(empty.success && empty.rows.every(r => r.kind === 'popular'));

    // "not for me" on this device: the title is gone and disliked even though it is on the watchlist, a genre leaves
    // every row, a person gets no row; a cleared mark (no marks) gives the first rows again
    const mine = (notForMe) => forYouRows({ language: 'en-US', liked: [{ mediaType: 'movie', tmdbId: 1, title: 'Liked One', weight: 2 },
        { mediaType: 'movie', tmdbId: 2, title: 'Liked Two', weight: 1 }], disliked: [], seen: [], notForMe }, deps);
    const shown = (r) => r.rows.flatMap(x => x.items.map(c => c.id));
    const before = await mine([]);
    assert.ok(shown(before).includes(11) && before.rows.some(r => r.title.includes('Liked One')));
    const refused = await mine([{ target: 'item', value: 'movie:11' }, { target: 'item', value: 'movie:1' }]);
    assert.ok(!shown(refused).includes(11), 'the refused title is in no row, at once');
    assert.ok(!shown(refused).includes(1) && !refused.rows.some(r => r.title.includes('Liked One')), 'refused wins over liked');
    const noHorror = await mine([{ target: 'item', value: 'movie:9' }]);
    assert.ok(shown(before).includes(71) && !shown(noHorror).includes(71), 'the refused title counts as disliked');
    const noCrime = await mine([{ target: 'genre', value: 'Crime' }, { target: 'person', value: 'director d' }]);
    assert.ok(noCrime.rows.every(r => r.kind !== 'director' && r.items.every(c => !/crime/i.test(c.genres))));
    const many = await mine(Array.from({ length: 30 }, (_, i) => ({ target: 'item', value: `movie:${i + 11}` })));
    assert.ok(![11, 12, 13, 14, 40].some(id => shown(many).includes(id)), 'more marks than titles read: still all left out');
    assert.deepStrictEqual((await mine([])).rows, before.rows, 'taken back');
    assert.ok((await mine([null, { target: 'item', value: 'G:/x' }, { target: 'item' }, 5])).success);

    // the taste shared between the apps: moves titles inside the rows, removes a "not for me", says why
    const asked = [];
    const withScore = (score) => { _internals.answerCache.clear();
        return forYouRows({ language: 'en-US', liked: [{ mediaType: 'movie', tmdbId: 1, title: 'Liked One', weight: 2 }], sharedTaste: true }, { ...deps, score }); };
    const plain = await withScore(null);
    const moved = await withScore(async (list) => { asked.push(list); return list.map(c => ({ id: c.id, filtered: c.id === 'movie:12',
        score: c.id === 'movie:12' ? -1 : c.id === 'movie:14' ? 0.9 : 0.1, reasons: [{ field: 'genre', value: 'Crime', app: 'vault-books', weight: 0.2 },
            { field: 'decade', value: '2020s', app: 'vault-music', weight: 0.1 }, { field: 'decade', value: '2020s', app: 'vault-streaming', weight: -0.3 }] })); });
    const firstIds = (r) => r.rows[0].items.map(c => c.id);
    assert.ok(firstIds(plain).indexOf(14) > 0, 'without it, the little known title is not first');
    assert.strictEqual(asked.length, 1, 'one request for every row');
    assert.deepStrictEqual(asked[0].find(c => c.id === 'movie:11'), { id: 'movie:11', kind: 'movie', year: 2024, genres: ['Crime'] });
    assert.strictEqual(firstIds(moved)[0], 14, 'the shared taste moved it up');
    assert.ok(!moved.rows.some(r => r.items.some(c => c.id === 12)), 'not for me: gone from every row');
    assert.deepStrictEqual(moved.rows[0].items[0].reasons, [{ field: 'genre', value: 'Crime', app: 'vault-books' }], 'only what speaks for it');
    for (const none of [async () => null, async () => { throw new Error('down'); }, async () => []]) {
        assert.deepStrictEqual((await withScore(none)).rows, plain.rows, 'no answer: the rows as before');
    }
    // another device: the shared taste is never asked, its reasons are its own, and the PC's kept answer is not served
    let scored = 0;
    const counting = { ...deps, score: async (list) => { scored++; return list.map(c => ({ id: c.id, score: 0,
        reasons: [{ field: 'decade', value: '1950s', app: 'vault-music', weight: 1 }] })); } };
    const ask = (who) => forYouRows({ language: 'en-US', liked: [{ mediaType: 'movie', tmdbId: 1, title: 'Liked One', weight: 2 }], ...who }, counting);
    _internals.answerCache.clear();
    assert.ok(JSON.stringify((await ask({ device: '', sharedTaste: true })).rows).includes('1950s') && scored === 1);
    for (const who of [{ device: '100.101.5.7', sharedTaste: false }, { device: 'other-unknown' }, { device: '100.101.5.8', sharedTaste: 'yes' }]) {
        const theirs = await ask(who);
        assert.ok(!theirs.cached && !JSON.stringify(theirs.rows).includes('1950s'), JSON.stringify(who));
        assert.deepStrictEqual(theirs.rows[0].items.find(c => c.id === 11).reasons, [{ field: 'genre', value: 'Crime', app: 'vault-streaming' }]);
    }
    assert.strictEqual(scored, 1, 'asked for the PC only');

    _internals.answerCache.clear();
    const unnamed = await forYouRows({ language: 'en-US', liked: [{ mediaType: 'movie', tmdbId: 5 }] }, deps);
    assert.strictEqual(unnamed.rows[0].title, 'Because you liked Known By Its Rating', 'the catalog names it');
    // one slow read costs its row, not the answer
    _internals.answerCache.clear();
    const slow = await forYouRows({ language: 'en-US', liked: [{ mediaType: 'movie', tmdbId: 1, title: 'Liked One', weight: 2 }] },
        { ...deps, similar: () => new Promise(() => {}) }, { sourceTimeoutMs: 20 });
    assert.ok(!slow.rows.some(r => r.kind === 'because') && slow.rows.some(r => r.kind === 'director'));
    assert.strictEqual([..._internals.answerCache.values()][0].ttl, 60000, 'asked again a minute later');
    console.log(`✓ for-you: ${res.rows.length} rows (${kinds.join(', ')})`);
})().catch(e => { console.error(e); process.exit(1); });
