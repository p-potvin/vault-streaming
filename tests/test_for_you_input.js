// js/for-you.js: a device's ratings, history and watchlist as the taste sent to for-you:rows. Plain Node.
const assert = require('assert');
const { tasteInput } = require('../js/for-you');
const got = tasteInput({
    history: [{ mediaType: 'movie', tmdbId: 1, title: 'Finished', completed: true }, { mediaType: 'movie', tmdbId: 2, title: 'Started' },
        { mediaType: 'tv', tmdbId: 9, title: 'Kept up', season: 1, episode: 1 }, { mediaType: 'tv', tmdbId: 9, title: 'Kept up', season: 1, episode: 2 },
        { mediaType: 'tv', tmdbId: 8, title: 'One episode', season: 1, episode: 1 }, { mediaType: 'local', title: 'file.mp4', completed: true }],
    library: [{ id: 3, media_type: 'movie', title: 'Later' }, { id: 'tt5', title: 'no number' }],
    ratings: { 'movie:1': 10, 'movie:4': 9, 'tv:7': 3, 'movie:6': 5, junk: 10 },
});
assert.deepStrictEqual(got.liked.map((r) => [`${r.mediaType}:${r.tmdbId}`, r.weight, r.title]), [['movie:1', 3, 'Finished'], ['tv:9', 1, 'Kept up'],
    ['movie:3', 0.5, 'Later'], ['movie:4', 1.6, '']], 'named titles first, weights stop at 3');
assert.deepStrictEqual(got.disliked.map((r) => `${r.mediaType}:${r.tmdbId}`), ['tv:7']);
assert.deepStrictEqual(got.seen.sort(), ['movie:1', 'movie:2', 'movie:4', 'movie:6', 'tv:7', 'tv:8', 'tv:9']);
assert.deepStrictEqual(tasteInput(), { liked: [], disliked: [], seen: [] });
console.log('✓ for-you input: liked, disliked, seen');
