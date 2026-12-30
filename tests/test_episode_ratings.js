// The public ratings of a season's episodes: which episode gets which rating (js/player/episodes.js, matchPublicEpisodes).
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const window = {};
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../js/player/episodes.js'), 'utf8'),
    { window, document: { addEventListener() {} }, console, Map, Set, Date, Math, Number, String });
const match = (...a) => Object.fromEntries(window.matchPublicEpisodes(...a));
const ep = (n, name, air_date = '2002-10-04') => ({ episode_number: n, name, air_date });
const rated = (episode, title, rating, more = { year: 2002 }) => ({ episode, title, rating, ...more });

// the same number and name, whatever the punctuation
assert.deepStrictEqual(match([ep(1, 'Pilot'), ep(2, 'The Fix-Up')], [rated(1, 'Pilot', 7.1), rated(2, 'The Fix Up', 7.7)]), { 1: 7.1, 2: 7.7 });
// another number: the name decides, never the number
assert.deepStrictEqual(match([ep(1, 'A'), ep(2, 'B')], [rated(1, 'B', 8), rated(2, 'A', 6)]), { 1: 6, 2: 8 });
// a different name in a season that is otherwise in the same order: the number and the year
const season = [ep(1, 'One'), ep(2, 'Two'), ep(3, 'Three'), ep(4, 'The Pilot')];
const list = [rated(1, 'One', 7), rated(2, 'Two', 7.2), rated(3, 'Three', 7.4), rated(4, 'Pilot', 7.6)];
assert.deepStrictEqual(match(season, list), { 1: 7, 2: 7.2, 3: 7.4, 4: 7.6 });
// a two-part title
assert.deepStrictEqual(match([ep(4, 'Aliens (1)'), ep(5, 'War (2)')], [rated(4, 'Aliens', 6.9), rated(5, 'War', 7)]), { 4: 6.9, 5: 7 });
// ... but not in another year, nor when the order can't be told
assert.deepStrictEqual(match(season, [...list.slice(0, 3), rated(4, 'Pilot', 7.6, { year: 2009 })]), { 1: 7, 2: 7.2, 3: 7.4 });
assert.deepStrictEqual(match([ep(1, 'X'), ep(2, 'Y')], [rated(1, 'One', 7), rated(2, 'Two', 8)]), {});
// a French season: matched by the English names
assert.deepStrictEqual(match([ep(1, 'Le pilote'), ep(2, 'Une journée au spa')], [rated(1, 'Pilot', 7.1), rated(2, 'Spa Day', 7.7)],
    [ep(1, 'Pilot'), ep(2, 'Spa Day')]), { 1: 7.1, 2: 7.7 });
// the outside source has dates instead of years, and no rating for some
assert.deepStrictEqual(match([ep(1, 'Le pilote', '2002-09-20'), ep(2, 'B', '2002-09-27')],
    [rated(1, 'Pilot', 7.1, { released: '2002-09-20' }), rated(2, 'B', null, { released: '2002-09-27' })]), { 1: 7.1 });
console.log('test_episode_ratings: OK');
