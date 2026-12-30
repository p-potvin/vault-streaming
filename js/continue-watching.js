/* ==========================================================================
   Continue Watching — the most recent titles of the watch history, on a shelf (js/shelf.js) at the top of Discover
   (Settings → "Continue Watching on Discover", on by default). A card resumes the title: its last source opens
   directly (js/streaming/stream-flow.js, playLastSource) and playback continues where it stopped.
   ========================================================================== */

(function () {
    const COUNT = 12;
    let shelf = null;
    let token = 0;
    let searchingNow = false;   // the last state Discover reported (a search hides the row)

    function enabled() {
        return !(window.appSettings && window.appSettings.continueWatchingRow === false);
    }

    function labelOf(item) {
        if (item.mediaType === 'tv' && item.season != null && item.episode != null) {
            return `S${String(item.season).padStart(2, '0')}E${String(item.episode).padStart(2, '0')}`;
        }
        return item.year ? String(item.year) : '';
    }

    /** One entry per title: a series shows only its most recently played episode (finished or not); the history is
     *  already sorted most recent first. Same show = same tmdbId (compared as text), else the same title. */
    function latestPerTitle(history) {
        const seen = new Set();         // films by key, series by tmdbId
        const titles = new Map();       // series title -> the ids seen under it ('' for an episode saved without one)
        const out = [];
        for (const item of history) {
            if (item.mediaType !== 'tv') {
                const key = item.key || `${item.mediaType}:${item.tmdbId || item.title}`;
                if (seen.has(key)) continue;
                seen.add(key);
                out.push(item);
                continue;
            }
            const id = item.tmdbId != null && item.tmdbId !== '' ? `tv:${item.tmdbId}` : '';
            const under = titles.get(item.title) || new Set();
            // the same series: its id; an episode saved without an id goes with the series of that title (and the
            // other way round). Two series sharing a title but with different ids stay apart.
            const same = id ? (seen.has(id) || under.has('')) : under.size > 0;
            under.add(id);
            titles.set(item.title, under);
            if (id) seen.add(id);
            if (same) continue;
            out.push(item);
        }
        return out;
    }
    window._continueWatchingLatestPerTitle = latestPerTitle;   // (tests)

    function resume(item) {
        // A finished episode: open the series on its next episode (the details modal offers "Next: S02E06")
        // instead of replaying the one already watched.
        if (item.mediaType === 'tv' && item.completed && item.tmdbId && typeof window.showMediaDetails === 'function') {
            window.showMediaDetails({ id: item.tmdbId, media_type: 'tv', title: item.title, poster: item.poster,
                                      year: item.year });
            return;
        }
        if (typeof window.triggerStream !== 'function') return;
        window.triggerStream(item.title, item.tmdbId, item.mediaType || 'movie', item.season || null,
            item.episode || null, { poster: item.poster, year: item.year });
    }

    /** Show (or hide) the row; `searching` = a search query is active (the row is for the plain Discover page);
     *  left out, the last state Discover reported is kept (a Settings save, the player closing). */
    window.renderContinueWatching = async function (searching) {
        if (typeof searching === 'boolean') searchingNow = searching;
        searching = searchingNow;
        const mine = ++token;
        const section = document.getElementById('continue-watching');
        if (!section) return;
        if (!enabled() || searching || !window.electronAPI || !window.electronAPI.getWatchHistory) {
            section.style.display = 'none';
            return;
        }
        let items = [];
        try {
            // most recent first: enough entries to fill the row once a series' episodes collapse into one card
            const res = await window.electronAPI.getWatchHistory({ limit: 100000 });   // all of it: grouping comes after
            items = (res && res.success && Array.isArray(res.items)) ? latestPerTitle(res.items).slice(0, COUNT) : [];
        } catch (_) { items = []; }
        if (mine !== token) return;
        if (!items.length) { section.style.display = 'none'; return; }

        if (!shelf) {
            shelf = window.vwShelf.make('shelf-wide');
            section.append(shelf.root);
        }
        const cards = items.map((item) => {
            const pct = item.durationSec > 0 ? Math.min(100, Math.round((item.positionSec / item.durationSec) * 100)) : 0;
            const left = item.durationSec > 0 && !item.completed
                ? Math.max(1, Math.round((item.durationSec - item.positionSec) / 60)) : null;
            const state = item.completed ? tr('cwWatched', 'Watched') : (left ? `${left} ${tr('cwLeft', 'min left')}` : '');
            const card = document.createElement('button');
            card.type = 'button';
            card.className = 'continue-watching-card';
            card.innerHTML = `
                <img class="cw-poster" alt="" loading="lazy" src="${window.escapeHtml(item.poster || '')}" onerror="this.style.visibility='hidden'">
                <span class="cw-body">
                  <span class="cw-title">${window.escapeHtml(item.title || '')}</span>
                  <span class="cw-meta cw-which">${window.escapeHtml(labelOf(item))}</span>
                  ${state ? `<span class="cw-meta">${window.escapeHtml(state)}</span>` : ''}
                  <span class="cw-progress" aria-hidden="true"><span style="width:${item.completed ? 100 : pct}%"></span></span>
                </span>`;
            card.title = item.title || '';
            card.addEventListener('click', () => resume(item));
            return card;
        });
        shelf.set(cards);
        section.style.display = '';
        nameEpisodes(items, cards, mine);
    };

    /** The episode's own title beside its number. The history has none: the season's list does (kept by the catalog), read
     *  one series after the other, the first cards first. */
    async function nameEpisodes(items, cards, mine) {
        for (let i = 0; i < items.length; i++) {
            const item = items[i];
            if (item.mediaType !== 'tv' || item.season == null || item.episode == null || typeof window.tvEpisodeInfo !== 'function') continue;
            const info = await window.tvEpisodeInfo(item.tmdbId, item.season, item.episode).catch(() => null);
            if (mine !== token) return;
            if (!info || !info.name) continue;
            cards[i].querySelector('.cw-which').textContent = `${labelOf(item)} · ${info.name}`;
            cards[i].title = `${item.title}\n${labelOf(item)} · ${info.name}`;
        }
    }
})();
