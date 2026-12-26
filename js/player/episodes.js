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
     * The public rating of each episode of an online catalog season: Map(episode number -> 8.4). `imdb` is the ratings source's list of the season
     * under the same number. The two number some series differently, so an episode takes the rating only when the air
     * date (two days at most apart) or the name agrees too: no rating rather than another episode's.
     */
    function matchPublicEpisodes(eps, imdb) {
        const plain = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '');
        const byNumber = new Map((imdb || []).map(e => [Number(e.episode), e]));
        const out = new Map();
        for (const ep of eps || []) {
            const e = byNumber.get(Number(ep.episode_number));
            if (!e || !(e.rating > 0)) continue;
            const apart = Math.abs(Date.parse(ep.air_date) - Date.parse(e.released)) / 86400000;   // NaN when a date is missing
            const sameName = !!plain(ep.name) && plain(ep.name) === plain(e.title);
            if (apart <= 2 || sameName) out.set(Number(ep.episode_number), e.rating);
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
        const r = await api.getRatingDetails({ imdbId, season: Number(season) }).catch(() => null);
        return matchPublicEpisodes(eps, r && r.success ? r.episodes : []);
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
