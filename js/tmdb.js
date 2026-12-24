/* ==========================================================================
   Vault TMDB searching & Results Rendering Module
   ========================================================================== */

const MOCK_TMDB_DATA = [
    {
        title: "Dune: Part Two",
        year: "2024",
        rating: "8.3",
        genres: "Sci-Fi, Adventure",
        poster: "public/poster_placeholder.svg",
        overview: "Follow the mythic journey of Paul Atreides as he unites with Chani and the Fremen while on a path of revenge against the conspirators who destroyed his family."
    },
    {
        title: "Oppenheimer",
        year: "2023",
        rating: "8.1",
        genres: "Drama, History",
        poster: "public/poster_placeholder.svg",
        overview: "The story of J. Robert Oppenheimer's role in the development of the atomic bomb during World War II."
    },
    {
        title: "Interstellar",
        year: "2014",
        rating: "8.4",
        genres: "Sci-Fi, Drama",
        poster: "public/poster_placeholder.svg",
        overview: "The adventures of a group of explorers who make use of a newly discovered wormhole to surpass the limitations on human space travel."
    },
    {
        title: "The Dark Knight",
        year: "2008",
        rating: "8.6",
        genres: "Action, Crime, Drama",
        poster: "public/poster_placeholder.svg",
        overview: "When the menace known as the Joker wreaks havoc and chaos on Gotham, Batman must accept one of the greatest psychological and physical tests."
    }
];

// One brand palette drives both states, so an active pill fills with the
// provider's own colour instead of the generic accent — which made every
// selected provider look identical.
const PROVIDER_BRAND = {
    'all':  { color: 'var(--vault-accent)', fill: 'var(--vault-accent)', on: 'var(--vt-primary)' },
    '8':    { color: '#E50914', fill: '#E50914', on: '#fff' },   // Netflix
    '337':  { color: '#0063e5', fill: '#0063e5', on: '#fff' },   // Disney+
    '350':  { color: '#fff',    fill: '#fff',    on: '#000' },   // Apple TV+
    '119':  { color: '#00A8E1', fill: '#00A8E1', on: '#00131a' },// Prime Video (CA id)
    '9':    { color: '#00A8E1', fill: '#00A8E1', on: '#00131a' },// Prime Video (US id)
};

function rgbaFrom(hex, alpha) {
    if (!hex.startsWith('#')) return `rgba(255,255,255,${alpha})`;
    const h = hex.length === 4
        ? hex.slice(1).split('').map((c) => c + c).join('')
        : hex.slice(1);
    const n = parseInt(h, 16);
    return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

function updateProviderButtonsUI() {
    document.querySelectorAll('.provider-btn').forEach(btn => {
        const prov = btn.dataset.provider;
        const brand = PROVIDER_BRAND[prov] || {
            color: 'var(--vault-text)', fill: 'var(--vault-accent)', on: 'var(--vt-primary)',
        };
        if (prov === window.tmdbCurrentProvider) {
            btn.classList.add('active');
            btn.style.background = brand.fill;
            btn.style.color = brand.on;
            btn.style.border = '1px solid ' + brand.fill;
        } else {
            btn.classList.remove('active');
            btn.style.background = 'transparent';
            btn.style.color = brand.color;
            btn.style.border = '1px solid ' + (
                prov === 'all' ? 'var(--vault-border)' : rgbaFrom(brand.color, 0.4)
            );
        }
    });
}

function updateFiltersUI() {
    // Segmented Movies/Series control: both options always visible, active filled.
    document.querySelectorAll('.media-type-btn').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.media === window.tmdbCurrentMediaType);
    });

    const btnMovies = el('filter-format-movies');
    const btnSeries = el('filter-format-series');
    if (btnMovies && btnSeries) {
        if (window.tmdbCurrentMediaType === 'movie') {
            btnMovies.classList.add('active');
            btnMovies.style.background = 'var(--vault-accent)';
            btnMovies.style.color = 'var(--vt-primary)';
            btnMovies.style.border = 'none';

            btnSeries.classList.remove('active');
            btnSeries.style.background = 'transparent';
            btnSeries.style.color = 'var(--vault-text)';
            btnSeries.style.border = '1px solid var(--vault-border)';
        } else {
            btnSeries.classList.add('active');
            btnSeries.style.background = 'var(--vault-accent)';
            btnSeries.style.color = 'var(--vt-primary)';
            btnSeries.style.border = 'none';

            btnMovies.classList.remove('active');
            btnMovies.style.background = 'transparent';
            btnMovies.style.color = 'var(--vault-text)';
            btnMovies.style.border = '1px solid var(--vault-border)';
        }
    }
}

window.updateProviderButtonsUI = updateProviderButtonsUI;
window.updateFiltersUI = updateFiltersUI;

window.renderTMDB = async function (query = '', append = false) {
    if (!append) {
        if (window.vwPages.isOpen()) window.vwPages.close();
        if (typeof window.destroyTrailer === 'function') window.destroyTrailer();
    }

    // Ask results and a person's titles come in one ranked list: nothing to page through
    if (append && window.tmdbCurrentAsk && !window.tmdbCurrentQuery) return;
    if (append && window.tmdbCurrentPerson && window.tmdbCurrentPerson.name === window.tmdbCurrentQuery) return;

    const forYou = window.tmdbCurrentProvider === 'foryou' && !window.tmdbCurrentAsk && !(append ? window.tmdbCurrentQuery : query);
    if (append && forYou) return;

    if (window.tmdbIsFetching && append) {
        console.log('[TMDB] Fetch already in progress, ignoring duplicate load-more call.');
        return;
    }

    const grid = el('tmdb-results-grid');
    if (!grid) return;
    if (!append && typeof window.renderContinueWatching === 'function') {
        // an Ask question is a search too: recent titles step aside for its results
        window.renderContinueWatching(!!(query && String(query).trim()) || !!window.tmdbCurrentAsk);
    }

    window.tmdbIsFetching = true;
    window.tmdbRequestId = (window.tmdbRequestId || 0) + 1;
    const currentRequestId = window.tmdbRequestId;

    const loadMoreContainer = el('tmdb-load-more-container');
    const loadMoreText = el('tmdb-load-more-text');

    if (!append) {
        grid.innerHTML = '';
        window.tmdbCurrentPage = 1;
        window.tmdbCurrentQuery = query;
        const asking = !!(window.tmdbCurrentAsk && !query);
        const searching = asking ? tr('askSearching', 'Searching the catalog...') : tr('catalogLoading', 'Loading titles...');
        grid.innerHTML = `<div style="grid-column: 1 / -1; text-align: center; color: var(--vault-slate); padding: 40px 0;"><div class="spinner" style="margin: 0 auto 12px;"></div>${searching}</div>`;
        if (loadMoreContainer) loadMoreContainer.style.display = 'none';
    } else {
        if (loadMoreText) loadMoreText.innerText = 'Loading...';
    }

    // Update UI for active/inactive state of providers and filters
    updateProviderButtonsUI();
    updateFiltersUI();

    try {
        let response;
        const langCode = window.tmdbLanguage();
        const ask = !window.tmdbCurrentQuery ? window.tmdbCurrentAsk : null;
        // a name clicked in the details modal: that person's titles (the search box shows the name)
        const person = window.tmdbCurrentPerson && window.tmdbCurrentQuery
            && window.tmdbCurrentPerson.name === window.tmdbCurrentQuery ? window.tmdbCurrentPerson : null;
        if (forYou) {
            response = await window.vwForYou.load();
            if (currentRequestId !== window.tmdbRequestId) return;
            if (response && response.success) {
                if (!window.vwForYou.show(grid, response.rows)) {
                    grid.innerHTML = `<div class="empty-state" style="grid-column: 1 / -1; padding: 40px 0;"><p>${tr('forYouEmpty', 'Rate or watch a few titles and this page fills up.')}</p></div>`;
                }
                window.updateStatusBar();
                return;
            }
        } else if (person && window.electronAPI.personCredits) {
            response = await window.electronAPI.personCredits({ id: person.id, name: person.name, role: person.role, language: langCode });
            if (loadMoreContainer) loadMoreContainer.style.display = 'none';
        } else if (ask) {
            response = await window.electronAPI.raggaeAsk({
                look: ask.look,
                mediaType: window.tmdbCurrentMediaType,
                yearMin: ask.filters.yearMin,
                yearMax: ask.filters.yearMax,
                genres: ask.filters.genres,
                language: langCode,
            });
        } else if (window.tmdbCurrentQuery) {
            response = await window.electronAPI.searchTMDB(window.tmdbCurrentQuery, window.tmdbCurrentPage, langCode);
        } else {
            response = await window.electronAPI.discoverTMDB(
                window.tmdbCurrentProvider,
                window.tmdbCurrentMediaType,
                window.tmdbCurrentPage,
                langCode,
                window.tmdbCurrentGenre,
                window.tmdbCurrentDecade,
                window.tmdbCurrentRegion,
                window.tmdbCurrentSort,
                // Undefined on purpose when the user has not picked one — the
                // handler then resolves it from geo IP. Passing 'US' here meant
                // geo detection could never take effect (Prime returned nothing
                // outside the US because watch_region was pinned to it).
                (window.appSettings && window.appSettings.watchRegion) || undefined
            );
        }

        // Check if this request is still the latest one
        if (currentRequestId !== window.tmdbRequestId) {
            console.log(`[TMDB] Discarding stale request ${currentRequestId} in favor of ${window.tmdbRequestId}`);
            return;
        }

        if (!append) {
            grid.innerHTML = '';
        } else {
            if (loadMoreText) loadMoreText.innerText = 'Load More';
        }

        if (!response || !response.success) {
            const errMsg = response ? response.error : 'Unknown error';
            // The raw upstream text (TMDB status_message, HTTP codes) is for the
            // console, not the grid: it was rendered verbatim and untranslated.
            console.error('[TMDB] discover/search failed:', errMsg);
            const t = (window.translations && window.translations[window.currentLang]) || {};
            if (!append) {
                grid.innerHTML = `
                    <div class="empty-state" style="grid-column: 1 / -1; padding: 40px 0;">
                       ${window.icons ? window.icons.error('', 'width: 48px; height: 48px; margin-bottom: 12px; stroke-width: 1.5; stroke: var(--vault-signal-alert, #FF6B7A);') : ''}
                       <h3>${t.tmdbFailedTitle || 'Could not load titles'}</h3>
                       <p>${ask ? (t.askFailedBody || 'The catalog did not answer. Ask again in a moment, or use the search.') : (t.tmdbFailedBody || 'The catalog did not answer. Try again in a moment.')}</p>
                    </div>
                `;
            } else {
                window.showToast(tr('toastFailedLoadMore', 'Failed to load more items: ') + errMsg, 'error');
            }
            if (loadMoreContainer) loadMoreContainer.style.display = 'none';
            return;
        }

        const results = response.results || [];
        if (results.length === 0) {
            if (!append) {
                grid.innerHTML = `
                    <div class="empty-state" style="grid-column: 1 / -1; padding: 40px 0;">
                       ${window.icons ? window.icons.search('', 'width: 48px; height: 48px; margin-bottom: 12px; stroke-width: 1.5; color: var(--vault-accent);') : ''}
                       <h3>${ask ? tr('askEmptyTitle', 'Nothing matches') : tr('catalogEmptyTitle', 'No titles found')}</h3>
                       <p>${ask ? tr('askEmptyBody', 'Nothing in the catalog matches this question. Drop a part under the search, or ask differently.') : "We couldn't find any movies or TV shows matching your criteria."}</p>
                    </div>
                `;
            } else {
                window.showToast(tr('toastNoMoreItems', 'No more items found'), 'info');
            }
            if (loadMoreContainer) loadMoreContainer.style.display = 'none';
            return;
        }

        // Ensure watch-status map is loaded before rendering cards
        if (typeof window.refreshWatchStatusMap === 'function') {
            await window.refreshWatchStatusMap();
        }

        results.forEach(movie => {
            const card = document.createElement('div');

            // Check if movie is currently saved in the library to apply the premium highlight state
            window.appSettings = window.appSettings || {};
            window.appSettings.library = window.appSettings.library || [];
            const isCurrentlySaved = window.appSettings.library.some(item => item.id === movie.id && item.media_type === movie.media_type);

            if (isCurrentlySaved) {
                card.className = 'file-card tmdb-movie-card in-library';
                card.style.cssText = 'cursor: pointer; background: var(--vault-warm-card); border: 1.5px solid var(--vault-console-gold); border-radius: 6px; box-shadow: 0 0 12px rgba(214, 164, 65, 0.35); position: relative;';
            } else {
                card.className = 'file-card tmdb-movie-card';
                card.style.cssText = 'cursor: pointer; background: var(--vault-warm-card); border: 1px solid var(--vault-border); border-radius: 6px; position: relative;';
            }

            card.addEventListener('click', () => {
                window.showMediaDetails(movie);
            });

            const isTV = movie.media_type === 'tv';

            // Modernized SVGs for standard badging
            const tvSvg = window.icons ? window.icons.tv('', 'width:11px; height:11px; display:inline-block;') : '';
            const movieSvg = window.icons ? window.icons.movie('', 'width:11px; height:11px; display:inline-block;') : '';

            card.innerHTML = `
                <div class="thumbnail-container" style="position:relative; background:#111; width: 100%; border-top-left-radius: 5px; border-top-right-radius: 5px; overflow: hidden;">
                   <!-- Informational only. These were <button>s, but hovering a card
                        sets visibility:hidden on it and swaps in the hover popup, so
                        neither could ever be clicked. The popup already carries play,
                        library and details, so the actions live there and these convey
                        state: what kind of title it is, and whether it is saved. -->
                   <div class="card-type-badge" title="${isTV ? 'Series' : 'Movie'}" style="position: absolute; top: 8px; left: 8px; border: none; background: rgba(0,0,0,0.8); color: var(--vault-accent); width:24px; height:24px; border-radius:4px; display:flex; align-items:center; justify-content:center; z-index:10; padding:0; pointer-events:none;">
                      ${isTV ? tvSvg : movieSvg}
                   </div>
                   ${isCurrentlySaved ? `<div class="card-lib-badge" title="${(window.translations[window.currentLang]||{}).addedToLibrary || 'In your library'}" style="position:absolute; top:8px; right:8px; border:1px solid var(--vault-gold); background:var(--vault-gold); color:var(--vt-primary); width:24px; height:24px; border-radius:4px; display:flex; align-items:center; justify-content:center; z-index:10; padding:0; pointer-events:none;">${window.icons ? window.icons.checkmark('', 'width:12px;height:12px;') : ''}</div>` : ''}
                   <img class="thumbnail" src="${movie.poster}" alt="${window.escapeHtml(movie.title)}" style="object-fit: cover; width:100%; height:100%; transition: opacity 0.25s ease;" onerror="this.src='public/poster_placeholder.svg'">
                </div>
                <div class="filename-container" style="padding:12px; text-align:left;">
                   <div class="card-badge-row">
                      <div class="size-badge" style="background:var(--vault-accent); color:var(--vt-primary); font-weight:800; position:absolute; bottom: 8px; left: 8px; width: 28px; height: 28px; border-radius: 4px; display: flex; flex-direction: column; align-items: center; justify-content: center; font-size: 8.5px; line-height: 1.1; padding: 0; box-shadow: 0 2px 6px rgba(0,0,0,0.4); text-align: center;">
                      <span>${window.icons.star('', 'width:10px;height:10px;', 'currentColor', 'currentColor')}</span>
                      <span style="margin-top:-1px;">${movie.rating}</span>
                      </div>
                   </div>
                   <div style="font-weight:700; font-size:13px; color:#fff; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-family:var(--font-mono);">${window.escapeHtml(movie.title)}</div>
                   <div style="font-size:10px; color:var(--vault-slate); margin-top:2px; font-weight:500;">${movie.year} • ${window.escapeHtml(movie.genres)}</div>
                   <div style="font-size:11px; color:#bbb; margin-top:6px; display:-webkit-box; -webkit-line-clamp:3; -webkit-box-orient:vertical; overflow:hidden; line-height:1.4; font-family:var(--font-body);">${window.escapeHtml(movie.overview)}</div>
                </div>
            `;
            card.setAttribute('data-id', String(movie.id));
            if (typeof window.applyWatchStatusCues === 'function') window.applyWatchStatusCues(card, movie);
            if (window.MyRatings) window.MyRatings.applyToCard(card, movie);
            window.attachPremiumHoverCard(card, movie);
            if (typeof window.attachCardTouchInteractions === 'function') window.attachCardTouchInteractions(card, movie);
            grid.appendChild(card);
        });

        // Show pagination container if results are returned (Ask results are one list)
        if (loadMoreContainer) {
            loadMoreContainer.style.display = ask ? 'none' : 'flex';
        }

        window.updateStatusBar();
    } catch (e) {
        console.error("TMDB render error:", e);
        if (currentRequestId !== window.tmdbRequestId) return;
        if (!append) {
            grid.innerHTML = '<div style="grid-column: 1 / -1; text-align: center; color: var(--vault-slate); padding: 40px 0;">Error loading TMDB results.</div>';
        } else {
            window.showToast(tr('toastErrorLoadingMore', 'Error loading more items'), 'error');
        }
        if (loadMoreContainer) loadMoreContainer.style.display = 'none';
    } finally {
        if (currentRequestId === window.tmdbRequestId) {
            window.tmdbIsFetching = false;
        }
    }
};

const MOVIE_GENRES = [
    { id: 'all', name: 'All Genres' },
    { id: 28, name: 'Action' },
    { id: 12, name: 'Adventure' },
    { id: 16, name: 'Animation' },
    { id: 35, name: 'Comedy' },
    { id: 80, name: 'Crime' },
    { id: 99, name: 'Documentary' },
    { id: 18, name: 'Drama' },
    { id: 10751, name: 'Family' },
    { id: 14, name: 'Fantasy' },
    { id: 36, name: 'History' },
    { id: 27, name: 'Horror' },
    { id: 10402, name: 'Music' },
    { id: 9648, name: 'Mystery' },
    { id: 10749, name: 'Romance' },
    { id: 878, name: 'Sci-Fi' },
    { id: 10770, name: 'TV Movie' },
    { id: 53, name: 'Thriller' },
    { id: 10752, name: 'War' },
    { id: 37, name: 'Western' }
];

const TV_GENRES = [
    { id: 'all', name: 'All Genres' },
    { id: 10759, name: 'Action & Adventure' },
    { id: 16, name: 'Animation' },
    { id: 35, name: 'Comedy' },
    { id: 80, name: 'Crime' },
    { id: 99, name: 'Documentary' },
    { id: 18, name: 'Drama' },
    { id: 10751, name: 'Family' },
    { id: 10762, name: 'Kids' },
    { id: 9648, name: 'Mystery' },
    { id: 10763, name: 'News' },
    { id: 10764, name: 'Reality' },
    { id: 10765, name: 'Sci-Fi & Fantasy' },
    { id: 10766, name: 'Soap' },
    { id: 10767, name: 'Talk' },
    { id: 10768, name: 'War & Politics' },
    { id: 37, name: 'Western' }
];

function updateGenreOptions() {
    const genreSelect = el('filter-genre');
    if (!genreSelect) return;
    const genres = window.tmdbCurrentMediaType === 'movie' ? MOVIE_GENRES : TV_GENRES;

    // Remember currently selected genre if valid in target format
    const oldVal = genreSelect.value;
    // This rebuild replaces the markup's <option>s, which is why the data-i18n
    // attributes authored in index.html never survived. Derive a stable key from
    // the English name and translate here, so the list is localised both on
    // first render and on a later language switch (applyI18n re-resolves it).
    const dict = (window.translations && window.translations[window.currentLang]) || {};
    const genreKey = (name) => 'tmdbGenre' + String(name).replace(/[^A-Za-z]/g, '');
    genreSelect.innerHTML = genres.map(g => {
        const key = genreKey(g.name);
        const label = dict[key] || g.name;
        return `<option value="${g.id}" data-i18n="${key}">${label}</option>`;
    }).join('');
    if (genres.some(g => String(g.id) === oldVal)) {
        genreSelect.value = oldVal;
        window.tmdbCurrentGenre = oldVal;
    } else {
        genreSelect.value = 'all';
        window.tmdbCurrentGenre = 'all';
    }
}

/* -- The Ask bar --------------------------------------------------------------
   window.tmdbCurrentAsk holds the parsed sentence (js/streaming/ask.js); renderTMDB() with no query asks the
   catalog with it. The toolbar's Movies / Series switch carries the kind. */

function renderAskChips() {
    const row = el('ask-readas');
    const chips = el('ask-readas-chips');
    const wrapper = el('ask-wrapper');
    const asked = window.tmdbCurrentAsk;
    if (wrapper) wrapper.classList.toggle('active', !!asked);
    if (!row || !chips) return;
    if (!asked) { row.style.display = 'none'; chips.innerHTML = ''; return; }
    chips.innerHTML = '';
    const dropTip = tr('askDropPart', 'Drop this part');
    for (const part of asked.parts) {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'ask-chip' + (part.kind === 'look' ? ' look' : '');
        chip.title = dropTip;
        const label = part.labelKey ? tr(part.labelKey, part.label) : part.label;
        const shown = part.kind === 'look' ? `“${label}”` : label;
        chip.innerHTML = `<span>${window.escapeHtml(shown)}</span><span class="ask-chip-x" aria-hidden="true">×</span>`;
        chip.setAttribute('aria-label', `${dropTip}: ${label}`);
        chip.addEventListener('click', () => dropAskPart(part.key, true));
        chips.appendChild(chip);
    }
    row.style.display = 'flex';
}

function commitAsk(sentence) {
    const parser = window.vsAsk;
    if (!parser) return;
    const asked = parser.parseAsk(sentence);
    if (parser.isEmpty(asked)) { clearAsk(true); return; }
    // the toolbar's own kind, put back if the sentence's kind chip is dropped
    asked.toolbarMediaType = (window.tmdbCurrentAsk && window.tmdbCurrentAsk.toolbarMediaType)
        || window.tmdbCurrentMediaType;
    window.tmdbCurrentAsk = asked;
    // the latest search wins: the title search is emptied
    const search = el('tmdb-search-input');
    if (search) search.value = '';
    clearTimeout(window._tmdbSearchDebounce);
    if (asked.filters.mediaType && asked.filters.mediaType !== window.tmdbCurrentMediaType) {
        window.tmdbCurrentMediaType = asked.filters.mediaType;
        updateGenreOptions();
    }
    renderAskChips();
    window.renderTMDB('');
}

function clearAsk(rerender) {
    const had = !!window.tmdbCurrentAsk;
    window.tmdbCurrentAsk = null;
    const input = el('ask-input');
    if (input) input.value = '';
    const clear = el('ask-clear');
    if (clear) clear.style.display = 'none';
    renderAskChips();
    if (had && rerender) window.renderTMDB('');
}

function dropAskPart(key, rerender) {
    const parser = window.vsAsk;
    if (!parser || !window.tmdbCurrentAsk) return;
    const prev = window.tmdbCurrentAsk;
    const next = parser.dropPart(prev, key);
    next.toolbarMediaType = prev.toolbarMediaType;
    // a chip click on the sentence's kind gives the switch back its own kind ("crime series" asked from Movies)
    if (key === 'kind' && rerender && prev.filters.mediaType && prev.toolbarMediaType
        && prev.toolbarMediaType !== window.tmdbCurrentMediaType) {
        window.tmdbCurrentMediaType = prev.toolbarMediaType;
        updateGenreOptions();
    }
    if (parser.isEmpty(next)) { clearAsk(rerender); return; }
    window.tmdbCurrentAsk = next;
    renderAskChips();
    if (rerender) window.renderTMDB('');
}

window.vsAskBar = { commit: commitAsk, clear: clearAsk, drop: dropAskPart };

// Searches started from the details modal (a name, a pill, "More like this"): the modal closes (renderTMDB does it)
// and the Discover grid shows the answer.
function toDiscover() {
    if (typeof window.switchStreamingSubtab === 'function') window.switchStreamingSubtab('discover');
}
window.vsSearchFrom = {
    // a director or actor: their titles from vault-raggae's cast catalog, the most voted first
    person(name, { id, role } = {}) {
        if (!name) return;
        toDiscover();
        if (window.tmdbCurrentAsk) clearAsk(false);
        window.tmdbCurrentPerson = { id: id || null, name, role: role || 'cast' };
        const search = el('tmdb-search-input');
        if (search) search.value = name;
        clearTimeout(window._tmdbSearchDebounce);
        window.renderTMDB(name);
    },
    // a sentence for the Ask bar: filters (kind, year, genre) and words searched by meaning
    ask(sentence) {
        if (!sentence) return;
        toDiscover();
        window.tmdbCurrentPerson = null;
        const input = el('ask-input');
        if (input) input.value = sentence;
        const clear = el('ask-clear');
        if (clear) clear.style.display = '';
        commitAsk(sentence);
    },
};

window.initTMDBListeners = function () {
    console.log('[tmdb] Initializing TMDB listeners...');

    // Initialize global TMDB streaming state
    window.tmdbIsFetching = false;
    window.tmdbRequestId = 0;
    window.tmdbCurrentProvider = 'all';
    window.tmdbCurrentMediaType = 'movie';
    window.tmdbCurrentPage = 1;
    window.tmdbCurrentQuery = '';
    window.tmdbCurrentAsk = null;

    // Advanced Filters State
    window.tmdbCurrentGenre = 'all';
    window.tmdbCurrentDecade = 'all';
    window.tmdbCurrentRegion = 'all';
    window.tmdbCurrentSort = 'popularity.desc';
    window.tmdbAdvancedExpanded = false;

    // Initialize genres dropdown
    updateGenreOptions();

    // TMDB Search listeners
    const tmdbSearchBtn = el('tmdb-search-btn');
    const tmdbSearchInput = el('tmdb-search-input');
    if (tmdbSearchBtn) {
        tmdbSearchBtn.addEventListener('click', () => {
            const query = tmdbSearchInput ? tmdbSearchInput.value.trim() : '';
            window.renderTMDB(query);
        });
    }
    if (tmdbSearchInput) {
        tmdbSearchInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                clearTimeout(window._tmdbSearchDebounce);
                window.renderTMDB(tmdbSearchInput.value.trim());
            }
        });
        // Dynamic, debounced live search as the user types (mirrors vault-tv).
        // Clearing the box (empty query) falls back to Discover via renderTMDB.
        tmdbSearchInput.addEventListener('input', () => {
            clearTimeout(window._tmdbSearchDebounce);
            const q = tmdbSearchInput.value.trim();
            if (q && window.tmdbCurrentAsk) clearAsk(false);   // the latest search wins
            window.tmdbCurrentPerson = null;                    // typed: a title search again
            window._tmdbSearchDebounce = setTimeout(() => { window.renderTMDB(q); }, 380);
        });
    }

    // Toggle search type pill (Movie/Series) on the search bar
    document.querySelectorAll('.media-type-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
            const next = btn.dataset.media;
            if (next === window.tmdbCurrentMediaType) return;
            window.tmdbCurrentMediaType = next;
            if (window.tmdbCurrentAsk) {   // the switch overrides the sentence's kind, and is the kind from now on
                dropAskPart('kind', false);
                if (window.tmdbCurrentAsk) window.tmdbCurrentAsk.toolbarMediaType = next;
            }
            if (tmdbSearchInput) tmdbSearchInput.value = '';
            window.tmdbCurrentQuery = '';
            window.tmdbCurrentPage = 1;
            updateGenreOptions();
            updateFiltersUI();
            window.renderTMDB();
        });
    });

    // Advanced Drawer Toggle
    const advancedToggle = el('tmdb-advanced-toggle');
    const advancedChevron = el('advanced-chevron');
    const advancedFiltersDrawer = el('streaming-advanced-filters');
    if (advancedToggle && advancedFiltersDrawer) {
        advancedToggle.addEventListener('click', () => {
            window.tmdbAdvancedExpanded = !window.tmdbAdvancedExpanded;
            if (window.tmdbAdvancedExpanded) {
                advancedFiltersDrawer.style.display = 'flex';
                if (advancedChevron) advancedChevron.style.transform = 'rotate(180deg)';
                advancedToggle.style.background = 'rgba(255, 255, 255, 0.08)';
            } else {
                advancedFiltersDrawer.style.display = 'none';
                if (advancedChevron) advancedChevron.style.transform = 'rotate(0deg)';
                advancedToggle.style.background = 'transparent';
            }
        });
    }

    // Filter Format buttons (inside advanced filters)
    const filterFormatMovies = el('filter-format-movies');
    const filterFormatSeries = el('filter-format-series');
    if (filterFormatMovies) {
        filterFormatMovies.addEventListener('click', () => {
            if (window.tmdbCurrentMediaType !== 'movie') {
                window.tmdbCurrentMediaType = 'movie';
                if (tmdbSearchInput) tmdbSearchInput.value = '';
                window.tmdbCurrentQuery = '';
                window.tmdbCurrentPage = 1;
                updateGenreOptions();
                window.renderTMDB();
            }
        });
    }
    if (filterFormatSeries) {
        filterFormatSeries.addEventListener('click', () => {
            if (window.tmdbCurrentMediaType !== 'tv') {
                window.tmdbCurrentMediaType = 'tv';
                if (tmdbSearchInput) tmdbSearchInput.value = '';
                window.tmdbCurrentQuery = '';
                window.tmdbCurrentPage = 1;
                updateGenreOptions();
                window.renderTMDB();
            }
        });
    }

    // Dropdown Select Filters
    const filterGenre = el('filter-genre');
    const filterDecade = el('filter-decade');
    const filterRegion = el('filter-region');
    const filterSort = el('filter-sort');

    if (filterGenre) {
        filterGenre.addEventListener('change', () => {
            clearAsk(false);   // the Advanced filters are Discover's: the question gives way to them
            window.tmdbCurrentGenre = filterGenre.value;
            window.tmdbCurrentPage = 1;
            window.renderTMDB();
        });
    }
    if (filterDecade) {
        filterDecade.addEventListener('change', () => {
            clearAsk(false);   // the Advanced filters are Discover's: the question gives way to them
            window.tmdbCurrentDecade = filterDecade.value;
            window.tmdbCurrentPage = 1;
            window.renderTMDB();
        });
    }
    if (filterRegion) {
        filterRegion.addEventListener('change', () => {
            clearAsk(false);   // the Advanced filters are Discover's: the question gives way to them
            window.tmdbCurrentRegion = filterRegion.value;
            window.tmdbCurrentPage = 1;
            window.renderTMDB();
        });
    }
    if (filterSort) {
        filterSort.addEventListener('change', () => {
            clearAsk(false);   // the Advanced filters are Discover's: the question gives way to them
            window.tmdbCurrentSort = filterSort.value;
            window.tmdbCurrentPage = 1;
            window.renderTMDB();
        });
    }

    // Reset Advanced Filters
    const btnResetFilters = el('btn-clear-advanced-filters');
    if (btnResetFilters) {
        btnResetFilters.addEventListener('click', () => {
            window.tmdbCurrentProvider = 'all';
            window.tmdbCurrentMediaType = 'movie';
            window.tmdbCurrentGenre = 'all';
            window.tmdbCurrentDecade = 'all';
            window.tmdbCurrentRegion = 'all';
            window.tmdbCurrentSort = 'popularity.desc';
            window.tmdbCurrentPage = 1;
            window.tmdbCurrentQuery = '';
            clearAsk(false);

            if (tmdbSearchInput) tmdbSearchInput.value = '';
            if (filterGenre) filterGenre.value = 'all';
            if (filterDecade) filterDecade.value = 'all';
            if (filterRegion) filterRegion.value = 'all';
            if (filterSort) filterSort.value = 'popularity.desc';

            updateGenreOptions();
            window.renderTMDB();
        });
    }

    // For You has its own rows of films and series: a kind or a filter picked there goes back to the whole catalog
    // (capture: before the control's own handler asks for the titles)
    const leaveForYou = () => { if (window.tmdbCurrentProvider === 'foryou') window.tmdbCurrentProvider = 'all'; };
    ['media-type-switch', 'filter-format-movies', 'filter-format-series'].forEach((id) => {
        const node = el(id);
        if (node) node.addEventListener('click', leaveForYou, true);
    });
    ['filter-genre', 'filter-decade', 'filter-region', 'filter-sort'].forEach((id) => {
        const node = el(id);
        if (node) node.addEventListener('change', leaveForYou, true);
    });

    // TMDB Watch Providers click handlers
    document.querySelectorAll('.provider-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            if (tmdbSearchInput) tmdbSearchInput.value = '';
            window.tmdbCurrentQuery = '';
            clearAsk(false);   // providers are TMDB's Discover, which the Ask bar does not filter
            window.tmdbCurrentProvider = btn.dataset.provider;
            window.tmdbCurrentPage = 1;
            window.renderTMDB();
        });
    });

    // The Ask bar (js/streaming/ask.js): Enter asks, Escape or the cross clears
    const askInput = el('ask-input');
    const askClear = el('ask-clear');
    if (askInput) {
        askInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') { e.preventDefault(); commitAsk(askInput.value); }
            else if (e.key === 'Escape' && (window.tmdbCurrentAsk || askInput.value)) {
                e.preventDefault();
                clearAsk(true);   // a draft too; the grid is asked again only if a question was showing
            }
        });
        askInput.addEventListener('input', () => {
            if (askClear) askClear.style.display = askInput.value ? '' : 'none';
        });
    }
    if (askClear) askClear.addEventListener('click', () => { clearAsk(true); if (askInput) askInput.focus(); });

    // TMDB Load More pagination click handler
    const tmdbLoadMoreBtn = el('tmdb-load-more-btn');
    if (tmdbLoadMoreBtn) {
        tmdbLoadMoreBtn.addEventListener('click', () => {
            window.tmdbCurrentPage++;
            window.renderTMDB(window.tmdbCurrentQuery, true);
        });
    }

    // Auto-paginate
    const tmdbContainer = el('tmdb-container');
    if (tmdbContainer) {
        tmdbContainer.addEventListener('scroll', () => {
            if (window.tmdbIsFetching) return;
            const loadMoreContainer = el('tmdb-load-more-container');
            if (!loadMoreContainer || loadMoreContainer.style.display === 'none') return;
            const nearBottom = tmdbContainer.scrollTop + tmdbContainer.clientHeight
                >= tmdbContainer.scrollHeight - 600;
            if (nearBottom) {
                window.tmdbCurrentPage++;
                window.renderTMDB(window.tmdbCurrentQuery, true);
            }
        }, { passive: true });
    }
};
