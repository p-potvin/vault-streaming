// src/unaired.js — an episode nobody can have a source for: not aired yet, or not one of its season.
//
// After the last episode of a running season the apps go on to the next one, a week before it airs. What is found then is
// season packs without it, and the viewer read "no source found" as a fault (operator, Fri 01 Jan 2027).

/** The day as the air dates have it (YYYY-MM-DD), here. */
const dayOf = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/**
 * { why: 'not-out', date: 'YYYY-MM-DD' | null }, { why: 'no-episode', last } or null: it is out, or nobody knows.
 * `readSeason(tmdbId, season)` gives the catalog's season.
 */
async function unaired(tmdbId, season, episode, { readSeason = (id, n) => require('./catalog').readThroughSeason(id, n), now = new Date() } = {}) {
    let episodes;
    try { episodes = ((await readSeason(tmdbId, season)) || {}).data?.episodes || []; } catch (_) { return null; }
    const numbers = episodes.map(e => Number(e.episode_number)).filter(Number.isFinite);
    if (!numbers.length) return null;
    const today = dayOf(now);
    const later = (e) => /^\d{4}-\d\d-\d\d$/.test(e.air_date || '') && e.air_date > today;
    const own = episodes.find(e => Number(e.episode_number) === episode);
    if (own && own.air_date) return later(own) ? { why: 'not-out', date: own.air_date } : null;
    // without a date of its own: not out when one before it is not
    if (episodes.some(e => Number(e.episode_number) < episode && later(e))) return own ? { why: 'not-out', date: null } : { why: 'no-episode', last: Math.max(...numbers) };
    return own || episode < Math.max(...numbers) ? null : { why: 'no-episode', last: Math.max(...numbers) };
}

/** What the viewer is told. */
function sayUnaired(u, season, episode, french = false) {
    const day = u.date && new Date(`${u.date}T12:00:00Z`).toLocaleDateString(french ? 'fr-CA' : 'en-US', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
    if (u.why === 'not-out') {
        return french ? `L'épisode ${episode} de la saison ${season} n'est pas encore sorti.${day ? ` Il sort le ${day}.` : ''}`
            : `Season ${season}, episode ${episode} isn't out yet.${day ? ` It airs on ${day}.` : ''}`;
    }
    return french ? `L'épisode ${episode} de la saison ${season} n'existe pas : elle en compte ${u.last}.`
        : `Season ${season} has no episode ${episode}: it has ${u.last}.`;
}

module.exports = { unaired, sayUnaired };
