// taste-wiring.js: what vault-streaming tells the taste tracker (js/player/taste-tracker.js): the playing title
// (movie:<catalog> / tv:<catalog>:<season>:<episode>), library saves and removals as explicit marks, favourite local files,
// and why a playback ended (next / previous episode).
(function () {
    const dirOf = (p) => String(p || '').replace(/[\\/][^\\/]*$/, '');
    const yearOf = (m) => m.year || (m.release_date || m.first_air_date || '').slice(0, 4) || null;
    const titleId = (type, id) => `${type === 'tv' ? 'tv' : 'movie'}:${id}`;

    function streaming() {
        const m = window.activeStreamingMedia;
        if (!m || !m.tmdbId) return null;
        const tv = m.mediaType === 'tv';
        return {
            item_id: tv ? `tv:${m.tmdbId}:${m.season || 1}:${m.episode || 1}` : `movie:${m.tmdbId}`,
            kind: tv ? 'episode' : 'movie', title: m.title || null,
            ext_ids: { tmdb: m.tmdbId, imdb: m.imdbId || m.imdb_id || null },
            attrs: { series: tv ? `tv:${m.tmdbId}` : null, season: tv ? m.season || 1 : null, episode: tv ? m.episode || 1 : null,
                     episode_name: m.episodeName || null, year: yearOf(m), quality: m.quality || null,
                     release: m.release || m.streamTitle || null, source: m.lastSource || null,
                     subtitle: m.selectedSubtitleLang || null },
            context: m.resumed ? 'continue' : (tv ? 'series' : 'title'),
        };
    }

    function local() {
        const itm = window.currentPlayingItem
            || (window.currentPlayingIndex >= 0 && Array.isArray(window.displayedItems) ? window.displayedItems[window.currentPlayingIndex] : null);
        if (!itm || !itm.path) return null;
        return { item_id: itm.path, kind: 'video', title: itm.name || null, path: itm.path,
                 size_bytes: typeof itm.size === 'number' ? itm.size : null, attrs: { folder: dirOf(itm.path) }, context: 'folder' };
    }

    // an online catalog card or details object (library entries) as a template item
    function titleItem(movie) {
        const type = movie.media_type || (movie.first_air_date ? 'tv' : 'movie');
        return { item_id: titleId(type, movie.id), kind: type === 'tv' ? 'series' : 'movie',
                 title: movie.title || movie.name || null, ext_ids: { tmdb: movie.id },
                 attrs: { genre_ids: movie.genre_ids || (movie.genres || []).map((g) => g.id), year: yearOf(movie),
                          language: movie.original_language || null, vote: movie.vote_average || null,
                          popularity: movie.popularity || null } };
    }

    function wire() {
        if (!window.tasteTracker || !window.electronAPI || !window.electronAPI.tasteEvents) return;
        window.tasteTracker.init({ video: 'video-player', describe: () => streaming() || local() });
        document.addEventListener('click', (e) => {
            const b = e.target && e.target.closest && e.target.closest('[id*="btn-next"], [id*="btn-prev"], [id*="next-episode"]');
            if (b) window.tasteTracker.reason(/prev/.test(b.id) ? 'previous' : 'next');
        }, true);

        const saveOrig = window.toggleLibrarySave;
        if (typeof saveOrig === 'function' && !saveOrig.__taste) {
            const wrapped = function (movie, ...rest) {
                const added = saveOrig.call(this, movie, ...rest);
                try {
                    const item = titleItem(movie);
                    window.tasteTracker.mark(added ? 'like' : 'removed', { item_id: item.item_id, item,
                        extra: { from: 'library', how: 'library_save' } });
                } catch { /* never block the library */ }
                return added;
            };
            wrapped.__taste = true;
            window.toggleLibrarySave = wrapped;
        }
        const rmOrig = window.removeFromLibrary;
        if (typeof rmOrig === 'function' && !rmOrig.__taste) {
            const wrapped = async function (movieId, movieTitle, ...rest) {
                const lib = () => (window.appSettings && window.appSettings.library) || [];
                const before = lib().filter((m) => m.id === movieId);
                const out = await rmOrig.call(this, movieId, movieTitle, ...rest);
                if (before.length && !lib().some((m) => m.id === movieId)) {
                    const item = titleItem(before[0]);
                    window.tasteTracker.mark('removed', { item_id: item.item_id, item, extra: { from: 'library' } });
                }
                return out;
            };
            wrapped.__taste = true;
            window.removeFromLibrary = wrapped;
        }
        const favOrig = window.toggleFavorite;
        if (typeof favOrig === 'function' && !favOrig.__taste) {
            const wrapped = function (filePath, ...rest) {
                const has = () => ((window.appSettings && window.appSettings.favorites) || []).includes(filePath);
                const was = has();
                const out = favOrig.call(this, filePath, ...rest);
                Promise.resolve(out).then(() => {
                    if (has() !== was) window.tasteTracker.mark(was ? 'unfavorite' : 'favorite', { item_id: filePath,
                        item: { item_id: filePath, kind: 'video', path: filePath, title: String(filePath).split(/[\\/]/).pop() } });
                }).catch(() => { });
                return out;
            };
            wrapped.__taste = true;
            window.toggleFavorite = wrapped;
        }
    }

    if (document.readyState === 'complete') wire();
    else window.addEventListener('load', wire);
})();
