// js/player/episodes.js — what the player knows about the series it is playing: season lists and episode details
// (the online catalog, cached for the session), the previous / next episode, and the titles shown over the player and in the app bar.
// Used by the player's prev/next buttons, the "Up next" card, the episodes panel and the skip-intro/outro setting.

(function () {
    const _shows = new Map();     // tvId -> Promise<tv details | null>
    const _seasons = new Map();   // "tvId:season" -> Promise<episodes[]>

    /** A tmdbId the online catalog calls accept (a "tt…" id or a missing one cannot be used). */
    function catalogIdOf(id) {
        const n = Number(id);
        return Number.isInteger(n) && n > 0 ? n : null;
    }

    function lang() {
        return typeof window.catalogLanguage === 'function' ? window.catalogLanguage() : undefined;
    }

    /** The show's details (seasons with episode counts), or null. */
    window.tvShowDetails = function (tvId) {
        const id = catalogIdOf(tvId);
        if (!id || !window.electronAPI || !window.electronAPI.getCatalogTV) return Promise.resolve(null);
        if (!_shows.has(id)) {
            _shows.set(id, window.electronAPI.getCatalogTV({ id, language: lang() })
                .then(r => (r && r.success && r.data) ? r.data : null)
                .catch(() => null));
        }
        return _shows.get(id);
    };

    /** The episodes of one season ([] when unknown). */
    window.tvSeasonEpisodes = function (tvId, season) {
        const id = catalogIdOf(tvId);
        if (!id || season == null || !window.electronAPI || !window.electronAPI.getCatalogTVSeason) return Promise.resolve([]);
        const key = `${id}:${season}`;
        if (!_seasons.has(key)) {
            _seasons.set(key, window.electronAPI.getCatalogTVSeason({ id, seasonNumber: Number(season), language: lang() })
                .then(r => (r && r.success && r.data && Array.isArray(r.data.episodes)) ? r.data.episodes : [])
                .catch(() => []));
        }
        return _seasons.get(key);
    };

    /**
     * The public rating of each episode of an online catalog season: Map(episode number -> 8.4). `rated` is the ratings
     * source's list of the season under the same number ({ episode, title, rating, released or year }). The two number some
     * series differently, so an episode takes a rating only when more than its number agrees: the air date (two days at most
     * apart) or the name; the same name under another number, when it is the only one; and in a season where most names agree
     * number by number, the number and the year (a name written differently). `english`: the season in English, the language
     * of the source's names.
     */
    function matchPublicEpisodes(eps, rated, english = []) {
        const plain = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
            .replace(/&/g, 'and').replace(/\bpart\b/g, '').replace(/[^a-z0-9]+/g, '');
        const list = (rated || []).filter(e => e.rating > 0);
        const byNumber = new Map(list.map(e => [Number(e.episode), e]));
        const enName = new Map((english || []).map(e => [Number(e.episode_number), e.name]));
        const namesOf = (ep) => [ep.name, enName.get(Number(ep.episode_number))].map(plain).filter(Boolean);
        const named = (ep, e) => namesOf(ep).includes(plain(e.title));
        // under the same number, "Bad Wolf (1)" is "Bad Wolf"
        const bare = (t) => plain(String(t || '').replace(/\s*\(\d+\)\s*$/, ''));
        const namedHere = (ep, e) => named(ep, e) || [ep.name, enName.get(Number(ep.episode_number))].some(n => bare(n) && bare(n) === bare(e.title));
        const out = new Map(), used = new Set();
        const take = (ep, e) => { out.set(Number(ep.episode_number), e.rating); used.add(e); };
        const pairs = (eps || []).map(ep => [ep, byNumber.get(Number(ep.episode_number))]);

        let known = 0;
        for (const [ep, e] of pairs) {
            if (!e) continue;
            known++;
            const apart = Math.abs(Date.parse(ep.air_date) - Date.parse(e.released)) / 86400000;   // NaN when a date is missing
            if (apart <= 2 || namedHere(ep, e)) take(ep, e);
        }
        const sameOrder = out.size >= 3 && out.size >= known * 0.6;
        for (const [ep, e] of pairs) {
            if (out.has(Number(ep.episode_number))) continue;
            const namesakes = list.filter(x => !used.has(x) && named(ep, x));
            if (namesakes.length === 1) take(ep, namesakes[0]);
            else if (sameOrder && e && !used.has(e) && e.year && String(ep.air_date || '').startsWith(String(e.year))) take(ep, e);
        }
        return out;
    }
    window.matchPublicEpisodes = matchPublicEpisodes;

    /** The public ratings of one season, through the ratings source: one request for the season being looked at. Empty when unknown. */
    window.publicSeasonRatings = async function (tvId, season) {
        const api = window.electronAPI;
        if (!api || !api.getRatingDetails) return new Map();
        const [show, eps] = await Promise.all([window.tvShowDetails(tvId), window.tvSeasonEpisodes(tvId, season)]);
        const imdbId = show && (show.imdb_id || (show.external_ids && show.external_ids.imdb_id));
        if (!imdbId || !eps.length) return new Map();
        const [r, english] = await Promise.all([
            api.getRatingDetails({ imdbId, season: Number(season) }).catch(() => null),
            /^en/.test(lang()) ? [] : api.getCatalogTVSeason({ id: catalogIdOf(tvId), seasonNumber: Number(season), language: 'en-US' })
                .then(a => (a && a.success && a.data && a.data.episodes) || []).catch(() => []),
        ]);
        return matchPublicEpisodes(eps, r && r.success ? r.episodes : [], english);
    };

    /** Seasons worth listing (no specials, at least one episode), in order. */
    window.tvSeasonsOf = async function (tvId) {
        const show = await window.tvShowDetails(tvId);
        return ((show && show.seasons) || [])
            .filter(s => s.season_number > 0 && s.episode_count > 0)
            .sort((a, b) => a.season_number - b.season_number);
    };

    /** The online catalog's episode object, or null. */
    window.tvEpisodeInfo = async function (tvId, season, episode) {
        const eps = await window.tvSeasonEpisodes(tvId, season);
        return eps.find(e => e.episode_number === Number(episode)) || null;
    };

    /**
     * The episode before (dir = -1) or after (dir = +1): same season ±1, else the last episode of the previous season /
     * the first of the next. { season, episode, info } or null at either end of the show (or when it is unknown).
     */
    window.tvAdjacentEpisode = async function (tvId, season, episode, dir) {
        const seasons = await window.tvSeasonsOf(tvId);
        if (!seasons.length) return null;
        const s = Number(season), e = Number(episode);
        const idx = seasons.findIndex(x => x.season_number === s);
        if (idx < 0) return null;
        let target = null;
        if (dir > 0) {
            if (e < seasons[idx].episode_count) target = { season: s, episode: e + 1 };
            else if (seasons[idx + 1]) target = { season: seasons[idx + 1].season_number, episode: 1 };
        } else {
            if (e > 1) target = { season: s, episode: e - 1 };
            else if (seasons[idx - 1]) target = { season: seasons[idx - 1].season_number, episode: seasons[idx - 1].episode_count };
        }
        if (!target) return null;
        target.info = await window.tvEpisodeInfo(tvId, target.season, target.episode);
        return target;
    };

    window.episodeLabel = (season, episode) =>
        `S${String(season).padStart(2, '0')}E${String(episode).padStart(2, '0')}`;

    /** "American Dad! · S06E14 · Cops and Roger" (the episode name once known), or the film's title. */
    /** The audio language playing now, as its code ("FR"), once the stream's tracks are known; '' when unknown. */
    window.playerAudioLangCode = function () {
        const info = window._audioTracks;
        const tracks = (info && info.tracks) || [];
        if (!tracks.length) return '';
        const idx = window._activeAudioIndex != null ? window._activeAudioIndex : info.defaultAudioIndex;
        const cur = tracks.find((t) => t.audioIndex === idx) || tracks[0];
        const lang = String((cur && cur.lang) || '').trim();
        return lang && lang !== 'und' ? lang.toUpperCase() : '';
    };

    /** "Title - (2026) - FR": the year and the audio language after the title, each when known. */
    const titleWithYearAndLang = (media) => {
        const year = String(media.year || '').match(/\d{4}/);
        const lang = window.playerAudioLangCode();
        return [media.title || '', year ? `(${year[0]})` : '', lang].filter(Boolean).join(' - ');
    };

    window.playerTitleText = function (media, info) {
        if (!media) return '';
        if (media.mediaType !== 'tv' || media.season == null || media.episode == null) return titleWithYearAndLang(media);
        const parts = [titleWithYearAndLang(media), window.episodeLabel(media.season, media.episode)];
        if (info && info.name) parts.push(info.name);
        return parts.filter(Boolean).join(' · ');
    };

    /** Write the title into the player's top bar and the app's title bar, then again once the episode name is known. */
    window.updatePlayerTitles = function (fallbackTitle) {
        const media = window.activeStreamingMedia;
        const write = (text) => {
            const t = el('player-title');
            if (t) t.textContent = text;
            const tb = el('titlebar-video-title');
            if (tb) { tb.textContent = text; tb.style.display = 'inline-block'; }
        };
        write(media ? window.playerTitleText(media, media.episodeName ? { name: media.episodeName } : null) : String(fallbackTitle || ''));
        if (media && media.mediaType === 'tv' && media.season != null) {
            window.tvEpisodeInfo(media.tmdbId, media.season, media.episode).then((info) => {
                if (info && window.activeStreamingMedia === media) {
                    media.episodeName = info.name || null;
                    write(window.playerTitleText(media, info));
                }
            });
        }
    };
})();
