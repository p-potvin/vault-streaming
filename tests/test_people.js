// tests/test_people.js — people pages (src/people.js), offline: the gateway client and the online catalog are stubbed.
//
//   node tests/test_people.js

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const raggae = require('../src/raggae');

const calls = { person: [], tmdb: 0, title: [] };
global.fetch = async () => {
    calls.tmdb++;
    return { ok: true, status: 200, json: async () => ({ biography: '', birthday: '1980-02-03', translations: { translations: [{ iso_639_1: 'en', data: { biography: 'An English biography.' } }] } }) };
};
const credit = (n, extra) => ({ catalog_id: `imdb:tt${n}`, category: 'movie', kind: 'cast', character: 'Hero', job: null, department: 'Acting', title: `Title ${n}`, year: 2000 + n, ...extra });
let person = null, items = [], titles = {}, item = null;
raggae.castPerson = async (id, opts) => {
    calls.person.push({ id, ...opts });
    if (!person) return null;
    const from = opts.offset || 0;
    return { ...person, person_id: id, credits_total: person.credits.length, credits: person.credits.slice(from, from + opts.credits) };
};
raggae.castTitle = async (id, { kind }) => { calls.title.push(kind); return titles[kind] || null; };
raggae.castSearch = async () => [
    { person_id: 'tmdb:1', name: 'Ann Lee', popularity: 0.1, department: 'Acting' },
    { person_id: 'tmdb:2', name: 'Ann Leeds', popularity: 9, department: 'Directing', title_count: 4 },
    { person_id: 'tmdb:3', name: 'Joann Lee', popularity: 5, department: 'Writing' }];
raggae.getItems = async () => items;
raggae.getItem = async () => item;
raggae.isOffline = () => false;

const { roleOf, mergeCredits, personPage, personEpisodes, titlePeople, searchPeople, followedNews, cache } = require('../src/people')._internals;

(async () => {
    // 1. roles
    const crew = (job, department) => roleOf({ kind: 'crew', job, department });
    assert.deepStrictEqual([crew('Director', 'Directing'), crew('First Assistant Director', 'Directing'), crew('Screenplay', 'Writing'),
        crew('Executive Producer', 'Production'), crew('Original Music Composer', 'Sound'), crew('Director of Photography', 'Camera'),
        crew('Editor', 'Editing'), crew('Thanks', 'Crew'), crew('Creator', null), crew('Art Direction', 'Art')],
    ['directing', 'crew', 'writing', 'producing', 'music', 'camera', 'editing', 'crew', 'creating', 'crew']);
    assert.strictEqual(roleOf({ kind: 'cast', character: 'Self - Host' }), 'self');
    assert.strictEqual(roleOf({ kind: 'cast', character: 'Selfish Man' }), 'acting');
    console.log('✓ credits land in the right group');

    // 2. one entry per title, newest first, undated before everything
    const works = mergeCredits([credit(1), credit(1, { kind: 'crew', character: null, job: 'Director', department: 'Directing' }),
        credit(5), credit(9, { year: null }), credit(7, { category: 'music' })]);
    assert.deepStrictEqual(works.map(w => w.catalog_id), ['imdb:tt9', 'imdb:tt5', 'imdb:tt1']);
    assert.deepStrictEqual(works[2].roles.map(r => [r.role, r.detail]), [['acting', 'Hero'], ['directing', 'Director']]);
    console.log('✓ a title counts once, with everything the person did on it');

    // 3. the whole body of work, past the gateway's 500 a request, and the English biography when there is no other
    person = { name: 'Busy', biography: null, birthday: null, xrefs: { imdb: 'nm1' }, credits: Array.from({ length: 1100 }, (_, i) => credit(i + 1)) };
    const page = await personPage({ id: 42, language: 'fr-FR' });
    assert.ok(page.success);
    assert.strictEqual(page.works.length, 1100);
    assert.deepStrictEqual(calls.person.map(c => c.offset || 0), [0, 500, 1000]);
    assert.strictEqual(calls.person[0].id, 'tmdb:42', 'a bare the online catalog number is the catalog\'s tmdb:N');
    assert.strictEqual(page.person.biography, 'An English biography.');
    assert.strictEqual(page.person.birthday, '1980-02-03');
    await personPage({ id: 'tmdb:42', language: 'fr-FR' });
    assert.strictEqual(calls.tmdb, 1, 'The online catalog is asked once per person');
    assert.strictEqual(calls.person.length, 3, 'and the catalog too');
    console.log('✓ every credit is read, once');

    person = null;
    cache.clear();
    assert.deepStrictEqual(await personPage({ id: 7 }), { success: false, error: 'person not found' });
    console.log('✓ an unknown person says so');

    // 3b. the episodes a person was in: guest episodes from the cast catalog, whole seasons of the main cast from the online catalog
    person = { name: 'Regular', credits: [
        credit(3, { category: 'tv', character: 'Joel', episode_count: 12 }),
        credit(3, { category: 'tv', kind: 'guest', character: 'Joel', episode_count: 2, episodes: [[2, 1], [2, 6]] }),
        credit(4, { category: 'tv', kind: 'guest', character: 'Other show', episode_count: 1, episodes: [[1, 1]] })] };
    item = { catalog_id: 'imdb:tt3', external_ids: { tmdb: '100' } };
    const plainFetch = global.fetch;
    global.fetch = async (url) => {
        const body = /tv_credits/.test(url)
            ? { cast: [{ id: 100, credit_id: 'c1', character: 'Joel', episode_count: 11 }, { id: 200, credit_id: 'c9', character: 'No' }],
                crew: [{ id: 100, credit_id: 'c2', job: 'Director', episode_count: 1 }] }
            : /credit\/c1/.test(url) ? { media: { character: 'Joel', episodes: [{ season_number: 2, episode_number: 1, name: 'Future Days' }], seasons: [{ season_number: 1, episode_count: 9 }] } }
                : /credit\/c2/.test(url) ? { media: { episodes: [{ season_number: 0, episode_number: 4, name: 'Special' }], seasons: [{ season_number: 1, episode_count: 9 }] } } : null;
        return { ok: !!body, status: body ? 200 : 404, json: async () => body };
    };
    const eps = await personEpisodes({ id: 'tmdb:55', catalogId: 'imdb:tt3' });
    assert.ok(eps.success);
    assert.strictEqual(eps.seriesId, 100);
    assert.strictEqual(eps.total, 12);
    assert.deepStrictEqual(eps.seasons.map(s => [s.season, s.every, s.episodes.map(e => [e.episode, e.name, e.parts])]), [
        [1, true, []], [2, false, [[1, 'Future Days', ['Joel']], [6, null, ['Joel']]]], [0, false, [[4, 'Special', ['Director']]]]]);
    global.fetch = async () => { throw new Error('offline'); };
    cache.clear();
    const offline = await personEpisodes({ id: 'tmdb:55', catalogId: 'imdb:tt3' });
    assert.deepStrictEqual(offline.seasons.map(s => [s.season, s.episodes.length]), [[2, 2]], 'without the online catalog: the guest episodes');
    global.fetch = plainFetch;
    person = null; item = null;
    cache.clear();
    console.log('✓ the episodes a person was in, by season');

    // 4. a title's people: cast and crew asked apart, crew one entry per role with all jobs
    titles = {
        cast: { total: 90, people: [{ person_id: 'tmdb:1', name: 'A', character: 'X', kind: 'cast' }] },
        crew: { total: 3, people: [{ person_id: 'tmdb:2', name: 'B', kind: 'crew', job: 'Writer', department: 'Writing' }, { person_id: 'tmdb:2', name: 'B', kind: 'crew', job: 'Story', department: 'Writing' }, { person_id: 'tmdb:2', name: 'B', kind: 'crew', job: 'Director', department: 'Directing' }] },
    };
    const t = await titlePeople({ catalogId: 'imdb:tt1' });
    assert.deepStrictEqual(calls.title.sort(), ['cast', 'crew']);
    assert.strictEqual(t.castTotal, 90);
    assert.deepStrictEqual(t.crew.map(c => [c.role, c.jobs]), [['writing', ['Writer', 'Story']], ['directing', ['Director']]]);
    console.log('✓ a title lists its cast and its crew by role');

    // 5. a title the cast catalog has not read: the credits kept with the item
    titles = {};
    item = { catalog_id: 'imdb:tt2', category: 'movie', raw_enrichment: { tmdb: { credits: {
        cast: [{ id: 5, name: 'Second', order: 1, character: 'Y' }, { id: 4, name: 'First', order: 0, character: 'X' }],
        crew: [{ id: 6, name: 'Boss', job: 'Director', department: 'Directing' }] } } } };
    let s = await titlePeople({ catalogId: 'imdb:tt2' });
    assert.deepStrictEqual([s.cast.map(c => c.name), s.crew[0].role, s.crew[0].id], [['First', 'Second'], 'directing', 'tmdb:6']);
    item = { catalog_id: 'imdb:tt2', category: 'movie', cast_or_credits: ['Jo Dir (director)', 'Al Act as Bob', 'Cy Plain'] };
    s = await titlePeople({ catalogId: 'imdb:tt2' });
    assert.deepStrictEqual([s.cast.map(c => [c.name, c.character]), s.crew.map(c => [c.name, c.role])], [[['Al Act', 'Bob'], ['Cy Plain', null]], [['Jo Dir', 'directing']]]);
    item = null;
    assert.strictEqual((await titlePeople({ catalogId: 'imdb:tt2' })).success, false);
    console.log('✓ a title the cast catalog has not read yet still shows its people');

    // 6. search: the exact name first, then the best known
    assert.deepStrictEqual((await searchPeople({ query: 'ann lee' })).people.map(p => p.name), ['Ann Lee', 'Ann Leeds', 'Joann Lee']);
    assert.deepStrictEqual(await searchPeople({ query: '  ' }), { success: true, people: [] });
    console.log('✓ people search order');

    // 7. followed people: recent work only, no talk-show visits, one card for a shared title
    const now = new Date().getFullYear();
    person = { name: 'P', credits: [credit(1, { year: now }), credit(2, { year: now - 5 }), credit(3, { year: now, character: 'Self - Guest' }),
        credit(4, { year: now, kind: 'guest' }), credit(6, { year: null })] };
    const news = await followedNews({ ids: ['tmdb:1', 'tmdb:2', 'tmdb:1'] });
    assert.deepStrictEqual(news.titles.map(x => [x.catalog_id, x.people.length]), [['imdb:tt6', 2], ['imdb:tt1', 2]]);
    console.log('✓ new titles from followed people');

    // 8. the desktop bridge, the web bridge and the handlers name the same channels
    const root = path.join(__dirname, '..');
    const read = f => fs.readFileSync(path.join(root, f), 'utf8');
    const handled = [...read('src/people.js').matchAll(/handle\('(people-[a-z-]+)'/g)].map(m => m[1]).sort();
    const pairs = (text, re) => [...text.matchAll(re)].map(m => `${m[1]}=${m[2]}`).sort();
    const desktop = pairs(read('preload.js'), /(\w+): \(data\) => ipcRenderer\.invoke\('(people-[a-z-]+)'/g);
    assert.deepStrictEqual(desktop, pairs(read('web/public/electron-api-shim.js'), /(\w+): inv\('(people-[a-z-]+)'/g));
    assert.deepStrictEqual(desktop.map(d => d.split('=')[1]).sort(), handled);
    assert.ok(/registerPeopleHandlers\(ipcMain\)/.test(read('main.js')) && /registerPeopleHandlers\(ipcMain\)/.test(read('web/server.js')));
    console.log('✓ desktop and web expose the same people channels');
    process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
