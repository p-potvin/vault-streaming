// src/streaming-sites.js — the sites a title is played from when no debrid service has it ready (operator, Wed 30 Dec 2026).
//
// STREAMING_SITES in .env: addresses separated by spaces, tried in that order. "{path}" stands for the title by its catalog
// number: tv/<id>/<season>/<episode> or movie/<id>. The site's own page is shown (js/streaming/site-player.js): its video
// addresses only answer to that page.

function sitesFor({ mediaType, tmdbId, season, episode } = {}, list = process.env.STREAMING_SITES) {
    const id = Number(tmdbId);
    if (!Number.isInteger(id) || id <= 0) return [];
    const path = mediaType === 'tv' ? `tv/${id}/${Number(season) || 1}/${Number(episode) || 1}` : `movie/${id}`;
    return String(list || '').split(/\s+/).filter(s => /^https:\/\/[^/]+\/.*\{path\}/.test(s)).map(s => s.replace('{path}', path));
}

function registerStreamingSites(ipcMain) {
    ipcMain.handle('streaming-sites', async (_e, title = {}) => {
        // the sites number episodes as releases do
        const n = title && title.mediaType === 'tv' ? await require('./release-numbers').releaseEpisode(title.tmdbId, title.season || 1, title.episode || 1) : null;
        return sitesFor(n ? { ...title, season: n.season, episode: n.episode } : title);
    });
}

module.exports = { sitesFor, registerStreamingSites };
