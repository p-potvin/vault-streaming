// js/streaming/details-modal.js — a title's page: play, watchlist, trailer, season/episode picker, similar titles. It
// fills the whole window (css/pages.css); its backdrop, facts, cast and crew are js/streaming/title-page.js, and Back
// is js/streaming/pages.js.
// Part of the streaming feature, split out of the former monolithic js/streaming.js.

// ─── Details Modal ───────────────────────────────────────────────────────────

let _currentModalTvId = null;
let _currentModalTitle = null;
let _currentModalMediaType = null;

// Series progress for the open show: saved episodes by "s<S>e<E>", and the episode to resume or play next.
let _tvModalToken = 0;          // bumps on every series opened; stale async results are dropped
let _seasonLoadToken = 0;       // bumps on every season list load (a quick season switch keeps the last one)
let _showProgress = new Map();
let _resumeTarget = null;       // { kind: 'resume' | 'next', season, episode, positionSec? }

/**
 * Open the streaming-details-modal for a media item from the online catalog card grid.
 * @param {object} movie - The media object from the card grid (has id, title, media_type, etc.)
 */
window.showMediaDetails = async function(movie, startAtTime = 0, { trailerMuted = null, restored = false } = {}) {
    const modal = el('streaming-details-modal');
    if (!modal) return;

    // `restored`: Back returned to this title (js/streaming/pages.js has it on screen already)
    if (typeof window.destroyTrailer === 'function') window.destroyTrailer();
    if (!restored) window.vwPages.push({ kind: 'title', key: _pageKey(movie), data: movie });
    window.titlePage.reset();
    _openMovie = movie;
    _openDetails = null;
    _openPeople = null;

    _currentModalTvId = movie.id;
    const resolvedTitle = movie.title || movie.name || 'Unknown title';
    _currentModalTitle = resolvedTitle;
    _currentModalMediaType = movie.media_type;
    window._persistedTrailerTime = startAtTime;
    // The hover preview's sound state carries into the modal's trailer (null = the "Mute trailers" setting).
    window._persistedTrailerMuted = typeof trailerMuted === 'boolean' ? trailerMuted : null;

    // Reset modal state
    el('streaming-details-header-title').textContent = resolvedTitle;
    el('streaming-details-title').textContent = resolvedTitle;
    _renderPills(movie);
    _renderPeople(movie);
    _trailerButton(false);
    el('streaming-details-rating').innerHTML = `${window.icons.starFilled('', 'width:13px;height:13px;vertical-align:middle;')} ${window.escapeHtml(String(movie.rating || '—'))}`;
    el('streaming-details-overview').textContent = movie.overview || '';
    const btnMyRating = el('streaming-details-myrating');
    const myRatingHost = el('streaming-details-myrating-host');
    if (myRatingHost) myRatingHost.innerHTML = '';
    if (btnMyRating && window.MyRatings) {
        const paint = () => {
            btnMyRating.innerHTML = window.MyRatings.buttonHtml(movie, { withText: true });
            btnMyRating.title = window.MyRatings.label(movie);
        };
        paint();
        btnMyRating.onclick = (e) => { e.stopPropagation(); window.MyRatings.togglePicker(myRatingHost, movie, { onDone: paint }); };
    }
    _showPoster(movie.poster);

    // Reset action containers
    const movieActions = el('movie-actions-container');
    const tvActions = el('tv-actions-container');
    const trailerWrapper = el('movie-trailer-wrapper');
    const btnFollow = el('btn-modal-follow');

    if (movieActions) movieActions.style.display = 'none';
    if (tvActions) tvActions.style.display = 'none';
    if (trailerWrapper) trailerWrapper.style.display = 'none';
    if (btnFollow) btnFollow.style.display = 'none';

    const isTV = movie.media_type === 'tv';

    const openToken = ++_openToken;
    _loadPeople(movie, openToken);
    _loadSimilar(movie);   // not awaited: the row fills in when the gateway answers

    // started now, awaited after the library button is bound to this title: a series loads its episodes first, and
    // a click on the button meanwhile must save this title, not the one shown before (review of #31)
    const setupDone = isTV ? _setupTVModal(movie) : (_setupMovieModal(movie), null);

    // Setup Add to Library visual state and click handler
    const btnLib = el('btn-modal-library');
    if (btnLib) {
        window.appSettings = window.appSettings || {};
        window.appSettings.library = window.appSettings.library || [];
        const isCurrentlySaved = window.appSettings.library.some(item => item.id === movie.id && item.media_type === movie.media_type);
        
        const plusSvg = window.icons ? window.icons.plus('tab-icon', 'width:12px; height:12px; margin-right:4.5px; display:inline-block; vertical-align:middle;') : '';
        const minusSvg = window.icons ? window.icons.minus('tab-icon', 'width:12px; height:12px; margin-right:4.5px; display:inline-block; vertical-align:middle;') : '';
        
        btnLib.innerHTML = isCurrentlySaved 
            ? `${minusSvg}<span>${tr('removeFromWatchlist', 'Remove from Watchlist')}</span>` 
            : `${plusSvg}<span>${tr('addToWatchlist', 'Add to Watchlist')}</span>`;
        btnLib.style.background = isCurrentlySaved ? 'var(--vwr-violet-soft)' : 'var(--vwr-raised)';
        btnLib.style.borderColor = isCurrentlySaved ? 'var(--vwr-violet)' : 'var(--vwr-line)';
        
        btnLib.onclick = () => {
            window.appSettings.library = window.appSettings.library || [];
            const idx = window.appSettings.library.findIndex(item => item.id === movie.id && item.media_type === movie.media_type);
            let added = false;
            if (idx !== -1) {
                window.appSettings.library.splice(idx, 1);
                window.showToast(tr('removedFromWatchlist', 'Removed from Watchlist'), 'success');
            } else {
                window.appSettings.library.push(movie);
                window.showToast(tr('addedToWatchlist', 'Added to Watchlist'), 'success');
                added = true;
            }
            
            // Jump animation
            btnLib.style.transition = 'transform 0.2s cubic-bezier(0.175, 0.885, 0.32, 1.275), background 0.2s, border-color 0.2s';
            btnLib.style.transform = 'scale(1.1)';
            btnLib.style.background = 'var(--vwr-violet-soft)';
            btnLib.style.borderColor = 'var(--vwr-violet)';
            setTimeout(() => {
                btnLib.style.transform = 'scale(1)';
                btnLib.style.background = added ? 'var(--vwr-violet-soft)' : 'var(--vwr-raised)';
                btnLib.style.borderColor = added ? 'var(--vwr-violet)' : 'var(--vwr-line)';
                btnLib.innerHTML = added 
                    ? `${minusSvg}<span>${tr('removeFromWatchlist', 'Remove from Watchlist')}</span>` 
                    : `${plusSvg}<span>${tr('addToWatchlist', 'Add to Watchlist')}</span>`;
            }, 200);
            
            // Save settings persistently
            window.electronAPI.saveSettings(window.appSettings);
            
            // Live refresh of the library view if open
            if (window.currentTab === 'favorites' && typeof window.renderFavorites === 'function') {
                window.renderFavorites();
            } else if (window.currentTab === 'library' && typeof window.renderLibrary === 'function') {
                window.renderLibrary();
            }
            
            // Live refresh of the catalog results to update golden border/glow instantly
            if (window.currentTab === 'streaming' && typeof window.searchCatalog === 'function') {
                // If they are on catalog tab, trigger class update or redraw
                const cards = document.querySelectorAll('.catalog-movie-card');
                cards.forEach(card => {
                    // Quick check if this card corresponds to this movie
                    if (card.innerHTML.includes(movie.poster)) {
                        if (added) {
                            card.classList.add('in-library');
                            card.style.border = '1.5px solid var(--vwr-violet)';
                            card.style.boxShadow = 'none';
                        } else {
                            card.classList.remove('in-library');
                            card.style.border = '1px solid var(--vwr-line)';
                            card.style.boxShadow = 'none';
                        }
                    }
                });
            }
        };
    }

    await setupDone;
    if (openToken !== _openToken) return;   // another title was opened while this one loaded

    // The trailer plays by itself on a title just opened; coming back to one, it waits for its button.
    if (restored || !window.vwPages.isShowing(_pageKey(movie))) _trailerButton(true);
    else _fetchAndInjectTrailer(movie.id, movie.media_type);
};

let _openMovie = null;     // the title on the page, its details answer and its people, as they arrive
let _openDetails = null;
let _openPeople = null;

const _pageKey = (movie) => `title:${movie.media_type === 'tv' ? 'tv' : 'movie'}:${movie.id}`;

/** The "Play trailer" button, shown where the trailer would be once it was stopped. */
function _trailerButton(show) {
    const btn = el('btn-trailer-play');
    if (!btn) return;
    btn.hidden = !show;
    btn.onclick = () => {
        btn.hidden = true;
        if (_openMovie) _fetchAndInjectTrailer(_openMovie.id, _openMovie.media_type);
    };
}

async function _loadPeople(movie, openToken) {
    const people = await window.titlePage.people(movie);
    if (!people || openToken !== _openToken) return;
    _openPeople = people;
    _renderPeople(movie);
}

/** After playing: the watched marks and the episode to resume, without redrawing the page. */
async function _refreshProgress(movie) {
    if (movie.media_type !== 'tv' || !window.electronAPI.getShowProgress) return;
    const token = _tvModalToken;
    const res = await window.electronAPI.getShowProgress({ tmdbId: movie.id, title: movie.title || movie.name }).catch(() => null);
    if (token !== _tvModalToken || !res || !res.success || !Array.isArray(res.items)) return;
    _showProgress = new Map(res.items.map(it => [_epKey(it.season, it.episode), it]));
    const seasons = ((_openDetails && _openDetails.seasons) || []).filter(s => s.season_number > 0 && s.episode_count > 0);
    _resumeTarget = _pickResumeTarget(res.items, seasons);
    _renderResumeRow(movie.id);
    const select = el('tv-season-select');
    if (!select || !select.value) return;
    if (_resumeTarget && seasons.some(s => s.season_number === _resumeTarget.season)) select.value = String(_resumeTarget.season);
    await _loadSeasonEpisodes(movie.id, Number(select.value));
}

window.vwPages.register('title', {
    element: () => el('streaming-details-modal'),
    render: (entry) => window.showMediaDetails(entry.data, 0, { restored: true }),
    left: () => {
        if (typeof window.destroyTrailer === 'function') window.destroyTrailer();
        _trailerButton(true);
    },
    // the player saves its last position as it closes: read it a moment later
    resumed: (entry) => setTimeout(() => _refreshProgress(entry.data), 400),
});

// ─── Pills and people: each one searches ─────────────────────────────────────
// The year and every genre are buttons that ask the catalog (the Ask bar: "films 1999", "series Drama") and close the
// page; the director (a series' creators), the writers and the first actors open that person's page.
function _kindWord(movie) { return movie && movie.media_type === 'tv' ? 'series' : 'films'; }

function _renderPills(movie) {
    const year = movie.year || (movie.release_date ? movie.release_date.substring(0, 4) : (movie.first_air_date ? movie.first_air_date.substring(0, 4) : ''));
    const yearBtn = el('streaming-details-year');
    if (yearBtn) {
        yearBtn.textContent = year || '—';
        yearBtn.disabled = !/^\d{4}$/.test(String(year));
        yearBtn.title = yearBtn.disabled ? '' : tr('searchThisYear', 'Search titles from this year');
        yearBtn.onclick = (e) => { e.stopPropagation(); if (window.vsSearchFrom) window.vsSearchFrom.ask(`${_kindWord(movie)} ${year}`); };
    }
    const box = el('streaming-details-genres');
    if (!box) return;
    box.innerHTML = '';
    const genres = String(movie.genres || '').split(',').map(g => g.trim()).filter(g => g && g !== 'General' && g !== '—');
    for (const g of genres) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'details-pill';
        b.textContent = g;
        b.title = tr('searchThisGenre', 'Search this genre');
        b.onclick = (e) => { e.stopPropagation(); if (window.vsSearchFrom) window.vsSearchFrom.ask(`${_kindWord(movie)} ${g}`); };
        box.appendChild(b);
    }
}

/** Directors (a series' creators first) and the three first-billed actors, from the details answer: online catalog credits when
 *  the catalog holds them, else the catalog's "Name (director)" / "Name as Role" list. */
function _peopleOf(data, isTV) {
    const d = data || {};
    const c = d.credits && typeof d.credits === 'object' ? d.credits : null;
    let directors = [];
    if (isTV && Array.isArray(d.created_by)) directors = d.created_by.map(p => ({ id: p.id, name: p.name }));
    if (!directors.length && !isTV && c && Array.isArray(c.crew)) {
        directors = c.crew.filter(p => p.job === 'Director').map(p => ({ id: p.id, name: p.name }));
    }
    const list = Array.isArray(d.cast_or_credits) ? d.cast_or_credits.map(String) : [];
    const isDir = s => /\(director\)|^director:/i.test(s);
    if (!directors.length && !isTV) directors = list.filter(isDir).map(s => ({ name: s.replace(/\s*\(director\)|^director:\s*/i, '').trim() }));
    let cast = [];
    if (c && Array.isArray(c.cast) && c.cast.length) {
        cast = [...c.cast].sort((a, b) => (a.order ?? 999) - (b.order ?? 999)).map(p => ({ id: p.id, name: p.name }));
    } else {
        cast = list.filter(s => !isDir(s) && !/\((writer|producer|composer|creator)\)/i.test(s))
            .map(s => ({ name: s.replace(/\s+as\s+.*$/i, '').trim() }));
    }
    const uniq = arr => { const seen = new Set(); return arr.filter(p => p.name && !seen.has(p.name) && seen.add(p.name)); };
    return { directors: uniq(directors).slice(0, 2), cast: uniq(cast).slice(0, 3) };
}

/** The lines under the overview, from the cast catalog when it answered, else from the details answer. */
function _renderPeople(movie) {
    const box = el('streaming-details-people');
    if (!box) return;
    box.innerHTML = '';
    if (!_openDetails && !_openPeople) return;
    const isTV = movie.media_type === 'tv';
    const { directors, cast } = _peopleOf(_openDetails, isTV);
    const crew = (_openPeople && _openPeople.crew) || [];
    const names = (role, max) => crew.filter(p => p.role === role).sort((a, b) => (b.episodes || 0) - (a.episodes || 0)).slice(0, max);
    const made = isTV ? names('creating', 3) : names('directing', 3);
    const makers = made.length ? made : directors;
    const actors = _openPeople && _openPeople.cast.length ? _openPeople.cast.slice(0, 4) : cast;
    const line = (label, people, cls) => {
        if (!people.length) return;
        const row = document.createElement('div');
        row.className = 'details-people-line';
        const lab = document.createElement('span');
        lab.className = 'details-people-label';
        lab.textContent = label;
        row.appendChild(lab);
        people.forEach((p, i) => {
            if (i) row.appendChild(document.createTextNode(', '));
            const b = document.createElement('button');
            b.type = 'button';
            b.className = `details-person ${cls}`;
            b.textContent = p.name;
            b.title = tr('searchThisPerson', 'Show their titles');
            b.onclick = () => window.vwPeople.open(p);
            row.appendChild(b);
        });
        box.appendChild(row);
    };
    line(isTV ? tr('createdBy', 'Created by') : (makers.length > 1 ? tr('directors', 'Directors') : tr('director', 'Director')),
        makers, 'is-director');
    line(tr('writtenBy', 'Written by'), names('writing', 3), 'is-director');
    line(tr('starring', 'Starring'), actors, 'is-cast');
}

// "More like this" searches the catalog by meaning (its EmbeddingGemma 2 text vectors, through the Ask bar) with the
// title's own description; the row under it stays the nearest titles by their stored vectors.
(function _wireMoreLikeThis() {
    const wire = () => {
        const btn = el('btn-more-like-this');
        if (!btn) return;
        btn.onclick = (e) => {
            e.stopPropagation();
            const text = String((el('streaming-details-overview') || {}).textContent || '').replace(/["“”«»]/g, ' ').replace(/\s+/g, ' ').trim();
            const title = String((el('streaming-details-title') || {}).textContent || '').replace(/["“”«»]/g, ' ').trim();
            const look = (text || title).slice(0, 400);
            if (!look || !window.vsSearchFrom) return;
            window.vsSearchFrom.ask(`${_currentModalMediaType === 'tv' ? 'series' : 'films'} "${look}"`);
        };
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', wire);
    else wire();
})();

// ─── More like this ──────────────────────────────────────────────────────────
// The nearest titles by meaning (vault-raggae's /v1/catalog/similar, known titles only), as one row of small
// posters; a click opens that title in this modal. Hidden when the gateway is down or the title has no vector.
let _similarToken = 0;
let _openToken = 0;     // bumps on every title opened (showMediaDetails); stale openings stop after their awaits

async function _loadSimilar(movie) {
    const box = el('streaming-similar');
    const row = el('streaming-similar-row');
    if (!box || !row) return;
    const token = ++_similarToken;
    // the section (its search button) is always shown; only the row of posters waits for the gateway's answer
    const pager = box.querySelector('.streaming-similar-pager');
    box.hidden = false;
    if (pager) pager.hidden = true;
    row.innerHTML = '';
    if (!window.electronAPI || !window.electronAPI.raggaeSimilar || !movie || !movie.id) return;
    let cards = [];
    try {
        const tt = String(movie.id).startsWith('tt') ? String(movie.id) : null;   // a catalog card may carry tt… as id
        cards = await window.electronAPI.raggaeSimilar({
            catalogId: movie.catalog_id || null,
            mediaType: movie.media_type === 'tv' ? 'tv' : 'movie',
            tmdbId: tt ? null : movie.id,
            imdbId: movie.imdb_id || tt,
            language: typeof window.catalogLanguage === 'function' ? window.catalogLanguage() : null,
        });
    } catch (e) {
        console.warn('[streaming] More like this unavailable:', e);
    }
    if (token !== _similarToken || !Array.isArray(cards) || !cards.length) return;   // another title opened meanwhile
    for (const card of cards) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'streaming-similar-card';
        btn.title = card.year ? `${card.title} (${card.year})` : card.title;
        const img = document.createElement('img');
        img.loading = 'lazy';
        img.alt = '';
        img.src = card.poster || 'public/poster_placeholder.svg';
        img.onerror = () => { img.onerror = null; img.src = 'public/poster_placeholder.svg'; };
        const caption = document.createElement('span');
        caption.className = 'streaming-similar-caption';
        const name = document.createElement('span');
        name.className = 'streaming-similar-title';
        name.textContent = card.title;
        caption.append(name);
        if (card.year && card.year !== '—') {
            const year = document.createElement('span');
            year.className = 'streaming-similar-year';
            year.textContent = String(card.year);
            caption.append(year);
        }
        btn.append(img, caption);
        btn.onclick = () => window.showMediaDetails(card);
        row.append(btn);
    }
    if (pager) pager.hidden = false;
    _similarPage = 0;
    _layoutSimilar();
    requestAnimationFrame(_layoutSimilar);
}

// Paging: as many whole cards as the row shows; an arrow slides the track by that many (no scrollbar).
let _similarPage = 0;

const SIMILAR_MIN_CARD = 112;   // px: a page holds as many cards of at least this width as fit, stretched to fill it

function _layoutSimilar() {
    const row = el('streaming-similar-row');
    const prev = el('streaming-similar-prev');
    const next = el('streaming-similar-next');
    const viewport = row && row.parentElement;
    if (!row || !prev || !next || !viewport) return;
    const count = row.children.length;
    const gap = parseFloat(getComputedStyle(row).columnGap) || 10;
    const width = viewport.clientWidth;
    if (width <= 0) return;
    const per = Math.max(1, Math.floor((width + gap) / (SIMILAR_MIN_CARD + gap)));
    const card = (width - gap * (per - 1)) / per;
    row.style.setProperty('--similar-card', `${card}px`);
    const pages = Math.max(1, Math.ceil(count / per));
    _similarPage = Math.min(Math.max(0, _similarPage), pages - 1);
    // the last page ends on the last card rather than leaving a gap after it
    const startIndex = Math.min(_similarPage * per, Math.max(0, count - per));
    row.style.transform = `translateX(${-startIndex * (card + gap)}px)`;
    prev.hidden = next.hidden = pages <= 1;
    prev.disabled = _similarPage === 0;
    next.disabled = _similarPage >= pages - 1;
}

function _pageSimilar(delta) {
    _similarPage += delta;
    _layoutSimilar();
}

(function _wireSimilarPager() {
    const wire = () => {
        const prev = el('streaming-similar-prev');
        const next = el('streaming-similar-next');
        if (!prev || !next) return;
        prev.onclick = (e) => { e.stopPropagation(); _pageSimilar(-1); };
        next.onclick = (e) => { e.stopPropagation(); _pageSimilar(1); };
        window.addEventListener('resize', () => { if (!el('streaming-similar').hidden) _layoutSimilar(); });
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', wire);
    else wire();
})();

const _isPoster = (p) => typeof p === 'string' && !!p && !/poster_placeholder\.svg/i.test(p);

function _showPoster(poster) {
    el('streaming-details-poster').src = _isPoster(poster) ? poster : 'public/poster_placeholder.svg';
}

/** A title opened without its poster (an old history entry) takes the one its details carry. */
function _fillPoster(movie, data) {
    if (_isPoster(movie.poster)) return;
    const found = data.poster_path ? `https://image.tmdb.org/t/p/w500${data.poster_path}` : data.poster;
    if (!_isPoster(found)) return;
    movie.poster = found;
    _showPoster(found);
}

async function _setupMovieModal(movie) {
    _tvModalToken++;   // a series still loading in the background no longer fills the modal
    _resetEpisodeFind();
    const movieActions = el('movie-actions-container');
    if (!movieActions) return;
    movieActions.style.display = 'flex';

    const btnStream = el('btn-stream-movie');
    if (btnStream) {
        btnStream.onclick = () => {
            window.vwPages.suspend();
            window.triggerStream(
                movie.title || movie.name,
                movie.id,
                'movie',
                null,
                null,
                { poster: movie.poster, year: movie.year }
            );
        };
    }

    try {
        const movieRes = await window.electronAPI.getCatalogMovie({ id: movie.id, language: window.catalogLanguage() });
        if (movieRes && movieRes.success && movieRes.data) {
            if (_openMovie !== movie) return;   // another title was opened meanwhile
            _openDetails = movieRes.data;
            _fillPoster(movie, movieRes.data);
            window.titlePage.details(movieRes.data, false);
            _renderPeople(movie);
        }
    } catch (e) {
        console.warn('[streaming] Failed to fetch movie details:', e);
    }
}

async function _setupTVModal(movie) {
    const tvActions = el('tv-actions-container');
    const seasonSelect = el('tv-season-select');
    const episodesList = el('tv-episodes-list');
    const btnFollow = el('btn-modal-follow');

    if (!tvActions || !seasonSelect || !episodesList) return;

    tvActions.style.display = 'flex';
    if (btnFollow) {
        btnFollow.style.display = 'flex';
        
        window.appSettings = window.appSettings || {};
        window.appSettings.followedShows = window.appSettings.followedShows || [];
        const isFollowed = window.appSettings.followedShows.some(id => id === movie.id);
        
        const plusSvg = window.icons ? window.icons.plus('tab-icon', 'width:12px; height:12px; margin-right:4.5px; display:inline-block; vertical-align:middle;') : '';
        const minusSvg = window.icons ? window.icons.minus('tab-icon', 'width:12px; height:12px; margin-right:4.5px; display:inline-block; vertical-align:middle;') : '';
        
        btnFollow.innerHTML = isFollowed
            ? `${minusSvg}<span>${window.currentLang === 'fr' ? 'Ne plus suivre' : 'Unfollow Show'}</span>`
            : `${plusSvg}<span>${window.currentLang === 'fr' ? 'Suivre la série' : 'Follow show'}</span>`;
        btnFollow.style.background = isFollowed ? 'var(--vwr-violet-soft)' : 'var(--vwr-raised)';
        btnFollow.style.borderColor = isFollowed ? 'var(--vwr-violet)' : 'var(--vwr-line)';
        
        btnFollow.onclick = () => {
            window.appSettings.followedShows = window.appSettings.followedShows || [];
            const idx = window.appSettings.followedShows.indexOf(movie.id);
            let followed = false;
            if (idx !== -1) {
                window.appSettings.followedShows.splice(idx, 1);
                window.showToast(window.currentLang === 'fr' ? 'Série retirée des suivis' : 'Unfollowed Show', 'success');
            } else {
                window.appSettings.followedShows.push(movie.id);
                window.showToast(window.currentLang === 'fr' ? 'Série ajoutée aux suivis' : 'Followed Show', 'success');
                followed = true;
            }
            
            // Jump animation
            btnFollow.style.transition = 'transform 0.2s cubic-bezier(0.175, 0.885, 0.32, 1.275), background 0.2s, border-color 0.2s';
            btnFollow.style.transform = 'scale(1.1)';
            btnFollow.style.background = 'var(--vwr-violet-soft)';
            btnFollow.style.borderColor = 'var(--vwr-violet)';
            setTimeout(() => {
                btnFollow.style.transform = 'scale(1)';
                btnFollow.style.background = followed ? 'var(--vwr-violet-soft)' : 'var(--vwr-raised)';
                btnFollow.style.borderColor = followed ? 'var(--vwr-violet)' : 'var(--vwr-line)';
                btnFollow.innerHTML = followed
                    ? `${minusSvg}<span>${window.currentLang === 'fr' ? 'Ne plus suivre' : 'Unfollow Show'}</span>`
                    : `${plusSvg}<span>${window.currentLang === 'fr' ? 'Suivre la série' : 'Follow show'}</span>`;
            }, 200);

            window.electronAPI.saveSettings(window.appSettings);
        };
    }

    const token = ++_tvModalToken;
    _resetEpisodeFind();      // before any early return: the previous series' results must not stay clickable
    // skip intro / credits seconds for every episode of this series (js/player/series-controls.js)
    const skipIntro = el('tv-skip-intro'), skipOutro = el('tv-skip-outro');
    if (skipIntro && skipOutro && window.seriesSkipFor) {
        const cur = window.seriesSkipFor(movie.id);
        skipIntro.value = String(cur.intro);
        skipOutro.value = String(cur.outro);
        const save = () => window.setSeriesSkip(movie.id, skipIntro.value, skipOutro.value);
        skipIntro.onchange = save;
        skipOutro.onchange = save;
    }
    _showProgress = new Map();
    _resumeTarget = null;
    _renderResumeRow(movie.id);

    seasonSelect.innerHTML = '<option value="">Loading seasons...</option>';
    episodesList.innerHTML = '<tr><td colspan="3" style="text-align:center; color:var(--vwr-muted); padding:20px;">Loading...</td></tr>';

    try {
        const tvRes = await window.electronAPI.getCatalogTV({ id: movie.id, language: window.catalogLanguage() });
        if (token !== _tvModalToken) return;   // another title was opened meanwhile
        if (!tvRes || !tvRes.success || !tvRes.data) {
            seasonSelect.innerHTML = '<option value="">No seasons found</option>';
            return;
        }

        const tvData = tvRes.data;
        _openDetails = tvData;
        _fillPoster(movie, tvData);
        window.titlePage.details(tvData, true);
        _renderPeople(movie);

        // Populate season dropdown — exclude specials (season_number 0) unless it's the only one
        const seasons = (tvData.seasons || []).filter(s => s.season_number > 0 && s.episode_count > 0);
        if (seasons.length === 0) {
            seasonSelect.innerHTML = '<option value="">No seasons available</option>';
            episodesList.innerHTML = '<tr><td colspan="3" style="text-align:center;color:var(--vwr-muted);padding:16px;">No episodes found.</td></tr>';
            return;
        }

        seasonSelect.innerHTML = seasons.map(s =>
            `<option value="${s.season_number}">${window.escapeHtml(s.name || `Season ${s.season_number}`)} (${s.episode_count} ep.)</option>`
        ).join('');

        // Where the show stands: every saved episode, then the one to resume (or the next after a finished one).
        let defaultSeason = seasons[0].season_number;
        try {
            const res = window.electronAPI.getShowProgress
                ? await window.electronAPI.getShowProgress({ tmdbId: movie.id, title: movie.title || movie.name })
                : null;
            if (token !== _tvModalToken) return;   // another title was opened meanwhile
            const items = (res && res.success && Array.isArray(res.items)) ? res.items : [];
            for (const it of items) _showProgress.set(_epKey(it.season, it.episode), it);
            _resumeTarget = _pickResumeTarget(items, seasons);
            const wanted = _resumeTarget ? _resumeTarget.season : (items[0] && items[0].season);
            if (wanted != null && seasons.some(s => s.season_number === wanted)) {
                defaultSeason = wanted;
                seasonSelect.value = String(wanted);
            }
        } catch (e) {
            // Non-fatal: fall back to the first season.
            console.warn('[streaming] Could not resolve the show progress:', e);
        }
        _renderResumeRow(movie.id);

        _wireEpisodeFind(movie, tvData, seasons, token);

        // Load episodes for the remembered (or first) season
        await _loadSeasonEpisodes(movie.id, defaultSeason);

        // Season change handler
        seasonSelect.onchange = async () => {
            const selectedSeason = parseInt(seasonSelect.value, 10);
            if (!isNaN(selectedSeason)) {
                episodesList.innerHTML = '<tr><td colspan="3" style="text-align:center;color:var(--vwr-muted);padding:16px;"><div class="spinner" style="margin:0 auto;"></div></td></tr>';
                await _loadSeasonEpisodes(movie.id, selectedSeason);
            }
        };

    } catch (e) {
        console.error('[streaming] Failed to set up TV modal:', e);
        seasonSelect.innerHTML = '<option value="">Error loading seasons</option>';
        episodesList.innerHTML = `<tr><td colspan="3" style="text-align:center;color:var(--vwr-danger);padding:16px;">${window.escapeHtml(e.message)}</td></tr>`;
    }
}

// ─── Find an episode by scene ────────────────────────────────────────────────
// "the one where they're on a boat": vault-raggae ranks the series' episodes by their online catalog still and their name /
// overview (GET /v1/pictures/episodes). One small box beside the season picker; Enter lists a few episodes, a click
// opens that season and marks the episode. Hidden when the IPC is missing (iOS has no channel yet).
let _episodeFindToken = 0;

/** Empty, hidden and unwired until a series with seasons wires it again; a search still running is dropped. */
function _resetEpisodeFind() {
    _episodeFindToken++;
    const input = el('tv-episode-find');
    const box = el('tv-episode-find-results');
    if (input) {
        input.value = '';
        input.hidden = true;
        input.onkeydown = null;
    }
    if (box) {
        box.hidden = true;
        box.innerHTML = '';
        box.onkeydown = null;
    }
}

function _wireEpisodeFind(movie, tvData, seasons, modalToken) {
    const input = el('tv-episode-find');
    const box = el('tv-episode-find-results');
    if (!input || !box) return;
    _resetEpisodeFind();
    const api = window.electronAPI;
    input.hidden = !(api && api.raggaeEpisodes);
    if (input.hidden) return;
    const known = new Set(seasons.map(s => s.season_number));
    const imdbId = (tvData && tvData.external_ids && tvData.external_ids.imdb_id) || movie.imdb_id || null;

    const note = (text) => {
        box.innerHTML = '';
        const p = document.createElement('div');
        p.className = 'tv-episode-find-note';
        p.textContent = text;
        box.append(p);
        box.hidden = false;
    };

    // Escape clears the search (field) or closes the list (a result row) without closing the modal; with nothing to
    // clear it reaches the modal's own Escape
    box.onkeydown = (e) => {
        if (e.key !== 'Escape' || box.hidden) return;
        e.stopPropagation();
        box.hidden = true;
        input.focus();
    };

    input.onkeydown = async (e) => {
        if (e.key === 'Escape') {
            if (!input.value && box.hidden) return;
            e.stopPropagation();
            input.value = '';
            box.hidden = true;
            _episodeFindToken++;          // a search still running does not reopen the list
            return;
        }
        if (e.key !== 'Enter') return;
        e.preventDefault();
        const query = input.value.trim();
        if (!query) { box.hidden = true; return; }
        const token = ++_episodeFindToken;
        note(tr('findEpisodeSearching', 'Searching…'));
        let res = null;
        try {
            res = await api.raggaeEpisodes({ catalogId: movie.catalog_id || null, tmdbId: movie.id, imdbId, query });
        } catch (_) { /* shown below */ }
        if (token !== _episodeFindToken || modalToken !== _tvModalToken) return;   // a newer search or another title
        if (!res || !res.success) { note(tr('findEpisodeUnreachable', 'The catalog did not answer. Try again in a moment.')); return; }
        const hits = (res.hits || []).filter(h => known.has(h.season)).slice(0, 5);
        if (!hits.length) { note(tr('findEpisodeNothing', 'No episode found for this.')); return; }
        box.innerHTML = '';
        for (const h of hits) {
            const row = document.createElement('button');
            row.type = 'button';
            row.className = 'tv-episode-find-row';
            const img = document.createElement('img');
            img.alt = '';
            img.loading = 'lazy';
            if (h.still) img.src = h.still; else img.className = 'empty';
            img.onerror = () => { img.onerror = null; img.removeAttribute('src'); img.className = 'empty'; };
            const text = document.createElement('span');
            text.className = 'tv-episode-find-text';
            const head = document.createElement('span');
            head.className = 'tv-episode-find-head';
            head.textContent = `S${h.season}E${h.episode}${h.name ? ` · ${h.name}` : ''}`;
            text.append(head);
            if (h.overview) {
                const ov = document.createElement('span');
                ov.className = 'tv-episode-find-overview';
                ov.textContent = h.overview;
                text.append(ov);
            }
            row.append(img, text);
            row.onclick = async (ev) => {
                ev.stopPropagation();
                box.hidden = true;
                const select = el('tv-season-select');
                if (select && select.value !== String(h.season)) {
                    select.value = String(h.season);
                    await _loadSeasonEpisodes(movie.id, h.season);
                }
                _markEpisode(h.episode);
            };
            box.append(row);
        }
        box.hidden = false;
    };
}

/** Bring one episode row of the list into view and mark it briefly. */
function _markEpisode(episode) {
    const list = el('tv-episodes-list');
    const row = list && list.querySelector(`tr[data-episode="${episode}"]`);
    if (!row) return;
    row.scrollIntoView({ block: 'center', behavior: 'smooth' });
    row.classList.remove('tv-ep-found');
    void row.offsetWidth;                 // restart the mark's animation on a second pick
    row.classList.add('tv-ep-found');
}

function _epKey(season, episode) {
    return `s${Number(season)}e${Number(episode)}`;
}

function _epLabel(season, episode) {
    return `S${String(season).padStart(2, '0')}E${String(episode).padStart(2, '0')}`;
}

function _clock(sec) {
    const s = Math.max(0, Math.floor(sec || 0));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
    const mm = h ? String(m).padStart(2, '0') : String(m);
    return `${h ? `${h}:` : ''}${mm}:${String(r).padStart(2, '0')}`;
}

/**
 * The episode to offer from the show's saved episodes (most recent first) and its online catalog seasons:
 * the last one watched when it is not finished, else the next one (same season +1, else episode 1 of the
 * next season). Null when nothing was watched or the last finished episode is the show's last.
 */
function _pickResumeTarget(items, seasons) {
    const last = items && items[0];
    if (!last || last.season == null || last.episode == null) return null;
    const season = Number(last.season), episode = Number(last.episode);
    if (!last.completed) return { kind: 'resume', season, episode, positionSec: last.positionSec || 0 };
    const ordered = [...seasons].sort((a, b) => a.season_number - b.season_number);
    const done = new Set(items.filter(it => it.completed).map(it => _epKey(it.season, it.episode)));
    const after = (sn, en) => {
        const cur = ordered.find(s => s.season_number === sn);
        if (cur && en < cur.episode_count) return { season: sn, episode: en + 1 };
        const nextSeason = ordered.find(s => s.season_number > sn);
        return nextSeason ? { season: nextSeason.season_number, episode: 1 } : null;
    };
    // the first episode after the last one finished that is not finished already (a rewatch of an older one
    // does not send the show back to an episode seen since)
    let next = after(season, episode);
    for (let guard = 0; next && done.has(_epKey(next.season, next.episode)) && guard < 1000; guard++) {
        next = after(next.season, next.episode);
    }
    return next ? { kind: 'next', ...next } : null;
}

/** The "Resume S02E05 (12:40)" / "Next: S02E06" button above the season picker (hidden when there is nothing). */
function _renderResumeRow(tvId) {
    const row = el('tv-resume-row');
    const btn = el('btn-tv-resume');
    const note = el('tv-resume-note');
    if (!row || !btn) return;
    const fr = window.currentLang === 'fr';
    const target = _resumeTarget;
    if (!target) {
        row.style.display = 'none';
        btn.onclick = null;
        return;
    }
    const label = _epLabel(target.season, target.episode);
    const bolt = window.icons ? window.icons.lightning('', 'width:11px;height:11px;vertical-align:middle;margin-right:4px;') : '';
    if (target.kind === 'resume') {
        const at = target.positionSec > 30 ? ` (${_clock(target.positionSec)})` : '';
        btn.innerHTML = `${bolt}${window.escapeHtml(`${fr ? 'Reprendre' : 'Resume'} ${label}${at}`)}`;
        if (note) note.textContent = fr ? 'Dernier épisode regardé' : 'Last episode watched';
    } else {
        btn.innerHTML = `${bolt}${window.escapeHtml(fr ? `Suivant : ${label}` : `Next: ${label}`)}`;
        const prev = [..._showProgress.values()][0];
        if (note) note.textContent = prev
            ? `${_epLabel(prev.season, prev.episode)} ${fr ? 'terminé' : 'finished'}`
            : '';
    }
    btn.onclick = () => window._streamEpisode(tvId, target.season, target.episode);
    row.style.display = 'flex';
}

async function _loadSeasonEpisodes(tvId, seasonNumber) {
    const episodesList = el('tv-episodes-list');
    if (!episodesList) return;
    const loadToken = ++_seasonLoadToken;

    try {
        const seasonRes = await window.electronAPI.getCatalogTVSeason({ id: tvId, seasonNumber, language: window.catalogLanguage() });
        if (loadToken !== _seasonLoadToken) return;   // another season (or show) was asked for meanwhile
        if (!seasonRes || !seasonRes.success || !seasonRes.data) {
            episodesList.innerHTML = '<tr><td colspan="3" style="text-align:center;color:var(--vwr-muted);padding:16px;">No episodes found.</td></tr>';
            return;
        }

        const episodes = seasonRes.data.episodes || [];
        if (episodes.length === 0) {
            episodesList.innerHTML = '<tr><td colspan="3" style="text-align:center;color:var(--vwr-muted);padding:16px;">No episodes in this season.</td></tr>';
            return;
        }

        const fr = window.currentLang === 'fr';
        const target = _resumeTarget && _resumeTarget.season === Number(seasonNumber) ? _resumeTarget.episode : null;
        episodesList.innerHTML = episodes.map(ep => {
            const num = ep.episode_number;
            const title = window.escapeHtml(ep.name || `${tr('factEpisode', 'Episode')} ${num}`);
            const prog = _showProgress.get(_epKey(seasonNumber, num));
            const pct = prog && prog.durationSec > 0 ? Math.min(100, Math.round((prog.positionSec / prog.durationSec) * 100)) : 0;
            let state = '';
            if (prog && prog.completed) {
                state = `<span class="tv-ep-watched-mark">✓ ${fr ? 'Vu' : 'Watched'}</span>`;
            } else if (prog && prog.positionSec > 30) {
                state = `<span>${window.escapeHtml(`${fr ? 'Arrêté à' : 'Stopped at'} ${_clock(prog.positionSec)}`)}</span>`;
            }
            const bar = prog && (prog.completed || pct > 0)
                ? `<span class="tv-ep-progress" aria-hidden="true"><span style="width:${prog.completed ? 100 : pct}%"></span></span>` : '';
            const cls = ['tv-ep-row', prog && prog.completed ? 'tv-ep-watched' : '', num === target ? 'tv-ep-target' : '']
                .filter(Boolean).join(' ');
            const still = ep.still_path ? window.vwImage(`https://image.tmdb.org/t/p/w300${ep.still_path}`) : '';
            const meta = [ep.air_date || '', ep.runtime ? `${ep.runtime} min` : ''].filter(Boolean).map(v => `<span>${window.escapeHtml(v)}</span>`).join('');
            return `
                <tr class="${cls}" data-episode="${num}">
                    <td class="tv-ep-still-cell"><button type="button" class="tv-ep-still" data-play="${num}" aria-label="${window.escapeHtml(`${tr('epPlay', 'Play')} E${num}`)}">
                        ${still ? `<img alt="" loading="lazy" src="${window.escapeHtml(still)}" onerror="this.remove()">` : ''}
                        <span class="tv-ep-num">E${num}</span>${bar}</button></td>
                    <td class="tv-ep-text">
                        <div class="tv-ep-title">${title}</div>
                        <div class="tv-ep-meta">${meta}<span class="tv-ep-rating" hidden></span>${state}</div>
                        <p class="tv-ep-overview${ep.overview ? '' : ' none'}">${window.escapeHtml(ep.overview || tr('epNoOverview', 'No description for this episode yet.'))}</p>
                    </td>
                    <td class="tv-ep-action"><button type="button" class="tv-ep-play" data-play="${num}">${window.icons.lightning('', 'width:11px;height:11px;vertical-align:middle;')} ${window.escapeHtml(tr('epPlay', 'Play'))}</button></td>
                </tr>`;
        }).join('');
        // the whole box plays its episode (its two buttons are there for the keyboard)
        episodesList.querySelectorAll('tr[data-episode]').forEach((row) => {
            row.onclick = () => window._streamEpisode(tvId, seasonNumber, Number(row.dataset.episode));
        });
        _rateEpisodes(tvId, seasonNumber, episodes, loadToken);

    } catch (e) {
        console.error('[streaming] Failed to load season episodes:', e);
        episodesList.innerHTML = `<tr><td colspan="3" style="text-align:center;color:var(--vwr-danger);padding:16px;">${window.escapeHtml(e.message)}</td></tr>`;
    }
}

const MIN_EPISODE_VOTES = 10;

/** The episodes' public ratings, from the ratings source (js/player/episodes.js). An episode it does not know falls back
 *  on the online catalog's average, but only with enough votes: a single 10 made whole series "10.0". */
async function _rateEpisodes(tvId, seasonNumber, episodes, loadToken) {
    const known = await window.publicSeasonRatings(tvId, seasonNumber).catch(() => new Map());
    if (loadToken !== _seasonLoadToken) return;
    for (const ep of episodes) {
        const rating = known.get(Number(ep.episode_number)) || (ep.vote_count >= MIN_EPISODE_VOTES ? ep.vote_average : 0);
        const at = rating && document.querySelector(`#tv-episodes-list tr[data-episode="${Number(ep.episode_number)}"] .tv-ep-rating`);
        if (!at) continue;
        at.innerHTML = `${window.icons.starFilled('', 'width:12px;height:12px;vertical-align:middle;')} ${Number(rating).toFixed(1)}`;
        at.title = tr('publicRating', 'Public rating');
        at.hidden = false;
    }
}

/**
 * Called when the user clicks an episode's box.
 */
window._streamEpisode = function(tvId, seasonNumber, episodeNumber) {
    window.vwPages.suspend();   // the page returns when the player closes

    window.triggerStream(
        _currentModalTitle,
        tvId,
        'tv',
        seasonNumber,
        episodeNumber,
        {
            // the title's own, not the <img>'s address: that one may be the placeholder's
            poster: (_openMovie && _isPoster(_openMovie.poster) && _openMovie.poster) || null,
            year: el('streaming-details-year')?.textContent || null
        }
    );
};

// ─── Modal close handlers (click-outside / Esc) ──────────────────────────────
// Close the source dialog when clicking outside it (the pages have their own Back and close: js/streaming/pages.js)
document.addEventListener('click', (e) => {
    const rdDialog = document.getElementById('stream-dialog');
    // (with the player open the loading shows on the player's card, which has its own cancel: playing with the video
    // must not stop the next episode's loading)
    if (rdDialog && rdDialog.style.display === 'flex' && !window._rdDialogJustOpened && !rdDialog.classList.contains('in-player')) {
        if (!rdDialog.contains(e.target)) {
            rdDialog.style.display = 'none';
            const backdrop = document.getElementById('stream-backdrop');
            if (backdrop) backdrop.style.display = 'none';
        }
    }
});

// Keyboard controls (Esc key to close modals)
document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
        const rdDialog = document.getElementById('stream-dialog');
        if (rdDialog && rdDialog.style.display === 'flex' && !rdDialog.classList.contains('in-player')) {
            rdDialog.style.display = 'none';
            const backdrop = document.getElementById('stream-backdrop');
            if (backdrop) backdrop.style.display = 'none';
        }
    }
});
