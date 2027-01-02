// js/streaming/stream-flow.js — debrid streaming flow: search, rank, cache-check, unrestrict, play
// Part of the streaming feature, split out of the former monolithic js/streaming.js.

// ─── Quality/Language-Aware triggerStream ───────────────────────────────────

let _torrentRequestCounter = 0;

// Results are shown as they land, the quick sources first (operator, Fri 01 Jan 2027: as qBittorrent's search does). The
// search pushes the list so far under the id it was asked with.
const _searchParts = new Map();      // id -> what takes the list so far
let _searchNo = 0;
if (window.electronAPI && window.electronAPI.onSearchProgress) {
    window.electronAPI.onSearchProgress((p) => { const take = p && _searchParts.get(p.id); if (take) take(p); });
}
function searchSources(query, onPart) {
    const id = `s${++_searchNo}-${Math.random().toString(36).slice(2)}`;
    _searchParts.set(id, onPart);
    return window.electronAPI.searchTorrents({ ...query, lang: getPreferredLang(), progress: id }).finally(() => _searchParts.delete(id));
}
const AUTO_PICK_AFTER_MS = 1500;     // from the first results: the quick sources have all answered by then

/** Whether one of the sources found so far is what the viewer asked for: ready, in the quality and the language wanted. */
function goodToStart(ranked) {
    const lang = getPreferredLang();
    const height = (t) => Number((String(t.quality || '').match(/(\d{3,4})p/) || [])[1]) || 0;
    const wanted = Math.min(1080, parseInt(getPreferredQuality(), 10) || 1080);
    const rejected = window.isRejectedForAutoPlay || (() => false);
    return ranked.some((t) => {
        const may = window.mayHaveLanguage(t, lang);
        return t.cached && t.url && !rejected(t) && t.fit !== 'other' && height(t) >= wanted && (lang === 'fr' ? may === true : may !== false);
    });
}

/**
 * "Other sources" (the player's quality menu): every source of the active title, listed at once for the viewer to
 * pick (operator, Tue 08 Dec 2026: no automatic pick first). `{ auto: true }`: search and play the best one as a
 * normal play does (a provider's error video, js/player/player.js statusVideoFound).
 */
window.findOtherSources = function (opts = {}) {
    const m = window.activeStreamingMedia;
    if (!m) return;
    window.triggerStream(m.title, m.tmdbId, m.mediaType || 'movie', m.season, m.episode,
        { poster: m.poster, year: m.year, skipLastSource: true, manual: !opts.auto });
};

/**
 * Another quality of what is playing, picked in the player's quality menu: a release of the title in that quality opens
 * at the same position, with the same audio language and subtitles (playStream carries them over). What plays goes on
 * until the new link is ready, so a release that fails costs nothing. A title reopened from its last source knows only
 * that source: the others are searched first, quietly. The source list opens only when no release of that quality plays.
 */
window.switchStreamQuality = async function (label) {
    const media = window.activeStreamingMedia;
    if (!media || !media.streamUrl || !label || label === window._activeStreamLabel) return false;
    const name = label.toUpperCase();
    const fr = window.currentLang === 'fr';
    const flowId = window.activeStreamFlowId = Math.random();   // a newer request, or closing the player, stops this one
    const stopped = () => window.activeStreamFlowId !== flowId || window.activeStreamingMedia !== media;
    window.showToast(fr ? `Passage en ${name}…` : `Switching to ${name}…`, 'info');

    let list = Array.isArray(window.currentTorrentList) ? window.currentTorrentList : [];
    let sources = window.sourcesOfQuality(list, label, window.qualityLabelOf);
    if (!sources.length && list.length < 2) {
        const res = await window.electronAPI.searchTorrents({ movieTitle: media.title, tmdbId: media.tmdbId,
            mediaType: media.mediaType, season: media.season || 1, episode: media.episode || 1,
            all: true, lang: getPreferredLang() }).catch(() => null);
        if (stopped()) return false;
        const found = res && res.success && Array.isArray(res.torrents) ? res.torrents : [];
        if (found.length) {
            list = window.currentTorrentList = rankTorrents(found.map(t => ({ ...t, isDebridCached: !!t.cached })));
            sources = window.sourcesOfQuality(list, label, window.qualityLabelOf);
        }
    }

    const until = Date.now() + 60000;
    for (const src of sources) {
        if (Date.now() > until) break;
        const r = await window.electronAPI.streamDebridTorrent({ url: src.url, name: src.name }).catch(() => null);
        if (stopped()) return false;
        if (!r || !r.success || !r.streamUrl) continue;
        window._activeStreamLabel = label;
        media.quality = src.quality || '';
        media.release = String(src.desc || '').replace(/^📄\s*/, '');
        media.lastSource = { url: src.url, hash: src.hash || null, name: src.name || '', desc: src.desc || '',
            quality: src.quality || '', size: src.size || '', savedAt: new Date().toISOString() };
        const vp = el('video-player');
        window._resumePosAfterSwitch = vp ? vp.currentTime : 0;
        // the quality asked for, as it is: the settings' ceiling must not bring it back down
        window._qualityOverride = (window.qualityToHeight && window.qualityToHeight(label)) || 'original';
        window.playStream(r.streamUrl, window.currentMovieTitle || media.title || '');
        return true;
    }
    window.showToast(fr ? `Aucune source ${name} disponible : choisissez-en une.` : `No ${name} source available: choose one.`, 'info');
    const vp = el('video-player');
    window._resumePosAfterSwitch = vp ? vp.currentTime : 0;
    window.findOtherSources();
    return false;
};

/** A source's languages as short badges (read from its name by the debrid gateway). */
const LANG_BADGE = { multi: 'MULTI', fr: 'FR', en: 'EN' };
function langBadges(t) {
    const langs = Array.isArray(t.languages) ? t.languages : [];
    return langs.slice(0, 3).map(l => `<span class="src-lang src-lang-${l === 'fr' || l === 'multi' || l === 'en' ? l : 'other'}">${window.escapeHtml(LANG_BADGE[l] || l.toUpperCase())}</span>`).join('');
}
/** Which language filter a source falls under: fr (French audio, alone or with others), en, multi, or none. */
function langGroups(t) {
    const langs = Array.isArray(t.languages) ? t.languages : [];
    const text = `${t.desc || ''} ${t.name || ''}`.toLowerCase();
    const g = new Set();
    if (langs.includes('fr') || /\b(vf|vff|vfq|vfi|french|truefrench)\b/.test(text)) g.add('fr');
    if (langs.includes('multi') || /\b(multi|dual)\b/.test(text)) g.add('multi');
    if (langs.includes('en') || (!langs.length && !g.size)) g.add('en');     // untagged: English, as most are
    return [...g];
}

/** One source of the list. */
function sourceButton(t, title, { isBest, isPlaying }) {
    const btn = document.createElement('button');
    btn.className = 'ctrl-btn-sm';
    btn.style.cssText = 'background:var(--vwr-surface); border:1px solid var(--vwr-line); border-radius:var(--vwr-radius-control); padding:12px; color:var(--vwr-text); font-family:var(--vwr-font-text); text-align:left; cursor:pointer; display:flex; flex-direction:column; gap:4px; transition:all 0.2s; width:100%; position:relative;';

    btn.dataset.langs = langGroups(t).join(' ');
    btn.innerHTML = `
        ${isBest ? `<span style="position:absolute; top:6px; right:8px; background:var(--vs-act); color:var(--vwr-on-violet); font-size:12px; font-weight:600; padding:2px 6px; border-radius:var(--vwr-radius-control); font-family:var(--vwr-font-text);">${window.escapeHtml(tr('srcBestMatch', 'Best match'))}</span>` : ''}
        ${isPlaying ? `<span class="src-playing">● ${window.escapeHtml(tr('srcNowPlaying', 'Now playing'))}</span>` : ''}
        <div style="display:flex; justify-content:space-between; align-items:center; width:100%; padding-right:${isBest || isPlaying ? '96px' : '0'};">
            <strong style="color:var(--vwr-violet); font-family:var(--vwr-font-text); font-size:12px; display:inline-flex; align-items:center; gap:6px;">
                ${t.hash ? `<span title="Torrent" style="display:inline-flex; align-items:center; gap:4px; background:var(--vwr-violet-soft); color:var(--vwr-info); font-size:12px; font-weight:600; padding:2px 5px; border-radius:var(--vwr-radius-control); font-family:var(--vwr-font-text); border:1px solid var(--vwr-violet);">${window.icons.share('', 'width:14px;height:14px;')} P2P</span>` : ''}
                ${window.escapeHtml(t.quality)} ${langBadges(t)}
                <span style="color:var(--vwr-muted); font-weight:400; font-size:12px;">(${window.escapeHtml(t.type.substring(0, 30).toUpperCase())})</span>
            </strong>
            <span style="font-size:12px; color:var(--vwr-muted); font-weight:600; display:inline-flex; align-items:center; gap:3.5px;">${window.icons ? window.icons.folder('', 'width:10px; height:10px; display:inline-block; vertical-align:middle;') : ''} ${window.escapeHtml(t.size)}</span>
        </div>
        <div style="font-size:12px; color:var(--vwr-text); text-align:left; margin:2px 0; font-weight:500; font-family:var(--vwr-font-text); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; max-width:100%;">${window.escapeHtml(t.desc || '')}</div>
        <div style="display:flex; gap:15px; font-size:12px; color:var(--vwr-muted); margin-top:2px;">
            <span style="display:inline-flex; align-items:center; gap:4.5px;"><span style="display:inline-block; width:5.5px; height:5.5px; border-radius:50%; background:var(--vwr-success); box-shadow: 0 0 5px var(--vwr-success);"></span> Seeds: ${t.seeds}</span>
            <span style="display:inline-flex; align-items:center; gap:4.5px;"><span style="display:inline-block; width:5.5px; height:5.5px; border-radius:50%; background:var(--vwr-danger); box-shadow: 0 0 5px var(--vwr-danger);"></span> Peers: ${t.peers}</span>
        </div>`;

    btn.addEventListener('mouseenter', () => {
        btn.style.borderColor = 'var(--vwr-violet)';
        btn.style.background = 'var(--vwr-violet-soft)';
    });
    btn.addEventListener('mouseleave', () => {
        btn.style.borderColor = 'var(--vwr-line)';
        btn.style.background = 'var(--vwr-surface)';
    });

    btn.addEventListener('click', () => window.startDebridFlow(t, title, { manual: true }));
    return btn;
}

/**
 * The list of sources, drawn again each time it grows: what was there stays the same element (only its place may change),
 * the language filter stays picked, and what the viewer points at, or has scrolled to, stays where it is on the screen.
 */
function renderSourceList(box, ranked, { title, epLabel, playingHash, searching }) {
    const state = box.firstChild && box._sources ? box._sources : (box._sources = { buttons: new Map(), lang: 'all' });
    const rows = () => [...box.querySelectorAll('button.ctrl-btn-sm[data-langs]')];
    const top = box.getBoundingClientRect ? box.getBoundingClientRect().top : 0;
    const held = rows().find(b => b.matches(':hover, :focus')) || (box.scrollTop > 0 ? rows().find(b => b.getBoundingClientRect().bottom > top) : null);
    const heldAt = held ? held.getBoundingClientRect().top : 0;

    const header = document.createElement('div');
    header.style.cssText = 'font-weight:600; font-size:13px; color:var(--vwr-title); margin-bottom:6px; font-family:var(--vwr-font-text); display:flex; justify-content:space-between; align-items:center;';
    header.innerHTML = `
        <span>${window.escapeHtml(tr('srcAvailableFor', 'Available streams for'))} "<em>${window.escapeHtml(title)}${epLabel}</em>"</span>
        <span role="status" style="font-size:12px; color:var(--vwr-muted); font-weight:500;">
            ${searching ? `${window.escapeHtml(tr('srcFound', '{n} found').replace('{n}', String(ranked.length)))} · ${window.escapeHtml(tr('srcStill', 'Still searching…'))}`
        : `${window.escapeHtml(tr('srcRanked', 'Ranked'))}: ${getPreferredQuality()} · ${getPreferredLang().toUpperCase()}`}
        </span>`;
    const parts = [header];

    // Language filter (what the names say): French releases were in the list but could not be told apart
    const counts = { fr: 0, en: 0, multi: 0 };
    for (const t of ranked) for (const k of langGroups(t)) counts[k]++;
    const filters = [['all', tr('srcLangAll', 'All'), ranked.length], ['fr', tr('srcLangFr', 'French'), counts.fr],
        ['en', tr('srcLangEn', 'English'), counts.en], ['multi', tr('srcLangMulti', 'Multi'), counts.multi]]
        .filter(([k, , n]) => k === 'all' || n > 0);
    if (!filters.some(([k]) => k === state.lang)) state.lang = 'all';
    const shown = (b) => { b.style.display = state.lang === 'all' || b.dataset.langs.split(' ').includes(state.lang) ? 'flex' : 'none'; };
    if (filters.length > 2) {
        const bar = document.createElement('div');
        bar.className = 'src-filter';
        bar.setAttribute('role', 'group');
        bar.innerHTML = filters.map(([k, label, n]) => `<button type="button" class="src-filter-chip${k === state.lang ? ' active' : ''}" data-lang="${k}" aria-pressed="${k === state.lang}">${window.escapeHtml(label)} <span>${n}</span></button>`).join('');
        bar.addEventListener('click', (e) => {
            const chip = e.target.closest('.src-filter-chip');
            if (!chip) return;
            e.stopPropagation();
            bar.querySelectorAll('.src-filter-chip').forEach(c => { const on = c === chip; c.classList.toggle('active', on); c.setAttribute('aria-pressed', String(on)); });
            state.lang = chip.dataset.lang;
            rows().forEach(shown);
        });
        parts.push(bar);
    }

    const buttons = new Map();
    ranked.forEach((t, idx) => {
        // (the source playing, when "Other sources" was asked from the player)
        const isPlaying = !!(playingHash && t.hash && t.hash === playingHash);
        const isBest = idx === 0 && !isPlaying;
        const key = t.id || t.url || `${t.desc}|${t.size}`;
        const look = [isBest, isPlaying, t.type, t.seeds, t.size, t.url].join('|');
        let b = state.buttons.get(key);
        if (!b || b._look !== look) { b = sourceButton(t, title, { isBest, isPlaying }); b._look = look; }
        shown(b);
        buttons.set(key, b);
        parts.push(b);
    });
    state.buttons = buttons;
    box.replaceChildren(...parts);
    if (held && held.isConnected) box.scrollTop += held.getBoundingClientRect().top - heldAt;
}

/** Stop the running stream request: the search / auto-pick (request counter) and the source tries (flow id). Used
 *  when the viewer cancels or opens the source list to choose (js/streaming/loading-card.js). */
window.stopStreamRequest = function () {
    _torrentRequestCounter++;
    window.activeStreamFlowId = null;
};

/**
 * Play the source that worked last time for the active title (saved as `lastSource` with its watch progress).
 * Resolves true when it is playing; false (after a short notice) when there is none or it no longer resolves.
 */
async function playLastSource(requestNum, movieTitle, epLabel, statusText) {
    const m = window.activeStreamingMedia;
    if (!m || !window.electronAPI.getWatchProgress) return false;
    let prog = null;
    try {
        prog = await window.electronAPI.getWatchProgress({ mediaType: m.mediaType, tmdbId: m.tmdbId, title: m.title,
                                                           season: m.season, episode: m.episode });
    } catch (_) { return false; }
    // (a TV lookup without an episode returns the latest episode: only reuse the episode asked for)
    const src = prog && prog.lastSource;
    if (!src || !src.url || (m.mediaType === 'tv' && (prog.season !== m.season || prog.episode !== m.episode))) return false;
    if (requestNum !== _torrentRequestCounter) return true;   // superseded: nothing to do here
    // while it opens, "Choose Manually" runs the normal search instead (another release)
    const chooseBtn = el('btn-stream-choose-manually');
    if (chooseBtn) {
        chooseBtn.style.display = 'block';
        chooseBtn.onclick = () => window.findOtherSources();
    }
    statusText.innerHTML = `${window.icons ? window.icons.lightning('tab-icon spinner-inline', 'width:13px; height:13px; display:inline-block; vertical-align:middle; color:var(--vwr-violet); margin-right:4px;') : ''} ${window.currentLang === 'fr' ? 'Ouverture de la dernière source' : 'Opening the last source'}:<br><strong>${window.escapeHtml(`${movieTitle}${epLabel}`)}</strong><br><span style="font-size:12px; color:var(--vwr-muted);">${window.escapeHtml(`${src.quality || ''} ${src.desc || ''}`)}</span>`;
    let r = null;
    try {
        r = await window.electronAPI.streamDebridTorrent({ url: src.url, name: src.name,
            ...(m.mediaType === 'tv' && { media: { tmdbId: m.tmdbId, season: m.season, episode: m.episode } }) });
    } catch (_) { r = null; }
    if (requestNum !== _torrentRequestCounter) return true;
    if (!r || !r.success || !r.streamUrl) {
        console.warn('[streaming] last source no longer plays:', r && r.error);
        window.showToast(tr('toastCachedExpired', 'Cached stream expired — finding a fresh source…'), 'info');
        return false;
    }
    const t = { ...src, isDebridCached: true, cached: true, fit: 'exact', type: `⚡ ${src.name || ''}`, seeds: '—', peers: '—' };
    window.currentTorrentList = [t];      // the quality menu lists this one (a manual search finds the others)
    window.currentMovieTitle = movieTitle;
    if (typeof window.qualityLabelOf === 'function') window._activeStreamLabel = window.qualityLabelOf(t);
    m.quality = src.quality || '';
    m.release = String(src.desc || '').replace(/^📄\s*/, '');
    m.lastSource = { ...src, url: r.sourceUrl || src.url, savedAt: new Date().toISOString() };
    console.log('[streaming] playing the last source:', (src.desc || src.name || '').slice(0, 80));
    window.playStream(r.streamUrl, movieTitle);
    window.showToast(window.currentLang === 'fr' ? 'Dernière source rouverte.' : 'Opened the last source.', 'success');
    return true;
}

/**
 * Overrides the base triggerStream to inject season/episode for TV and
 * apply quality+language ranking before displaying the torrent list.
 *
 * @param {string} movieTitle
 * @param {number|null} tmdbId
 * @param {string} mediaType  'movie' | 'tv'
 * @param {number} [season]   Season number (TV only)
 * @param {number} [episode]  Episode number (TV only)
 */
window.triggerStream = async function(movieTitle, tmdbId = null, mediaType = 'movie', season = null, episode = null, meta = null) {
    _torrentRequestCounter++;
    const currentRequestNum = _torrentRequestCounter;

    // a source tried for the previous request must not open under this one (startDebridFlow checks its flow id)
    window.activeStreamFlowId = null;
    window._sourceSearch = null;
    window._rdDialogJustOpened = true;
    setTimeout(() => { window._rdDialogJustOpened = false; }, 100);

    const dialog = el('stream-dialog');
    const loadingStatus = el('stream-loading-status');
    const statusText = el('stream-status-text');
    const torrentsList = el('stream-torrents-list');
    const titleTextEl = el('stream-title-text');

    if (!dialog || !loadingStatus || !statusText || !torrentsList) return;

    // Reset view state
    dialog.style.display = 'flex';
    const backdrop = el('stream-backdrop');
    if (backdrop) backdrop.style.display = 'block';
    loadingStatus.style.display = 'block';
    // Re-show the spinner — prior runs hide it (display:none) on completion/error,
    // and it was never reset, so subsequent searches showed a spinner-less dialog.
    const _spin = loadingStatus.querySelector('.spinner');
    if (_spin) _spin.style.display = 'block';
    torrentsList.style.display = 'none';
    torrentsList.innerHTML = '';
    const chooseManuallyBtn = el('btn-stream-choose-manually');
    if (chooseManuallyBtn) chooseManuallyBtn.style.display = 'none';

    if (titleTextEl) titleTextEl.textContent = 'VaultWares Streaming';

    const isTV = mediaType === 'tv';
    const epLabel = isTV && season != null ? ` S${String(season).padStart(2,'0')}E${String(episode || 1).padStart(2,'0')}` : '';

    statusText.innerHTML = `${window.icons ? window.icons.search('tab-icon spinner-inline', 'width:13px; height:13px; display:inline-block; vertical-align:middle; color:var(--vwr-violet); margin-right:4px;') : ''} ${window.escapeHtml(tr('statusQueryingResolver', 'Looking for ready streams:'))}<br><strong>${window.escapeHtml(movieTitle)}${epLabel}</strong>...`;

    const preferredQuality = getPreferredQuality();
    const preferredLang = getPreferredLang();

    // Cache streaming media metadata for the watch history system.
    // Prefer explicit `meta` (passed by direct-play callers like the Library grid,
    // where the details-modal DOM holds stale poster/year); fall back to the DOM.
    const posterEl = el('streaming-details-poster');
    const yearEl = el('streaming-details-year');
    // A position kept for a quality / source switch belongs to that title (episode) only: another one (Play next, an
    // episode picked while playing) starts at its own saved position, not where the previous episode was.
    const prevMedia = window.activeStreamingMedia;
    window._prevStreamingMedia = prevMedia;   // a cancel in the player goes back to it (js/streaming/loading-card.js)
    const sameItem = prevMedia && String(prevMedia.tmdbId || prevMedia.title) === String(tmdbId || movieTitle)
        && (prevMedia.season || null) === (isTV ? (season || 1) : null) && (prevMedia.episode || null) === (isTV ? (episode || 1) : null);
    if (!sameItem) {
        window._resumePosAfterSwitch = null;
        // leaving a playing title for another: its position is saved now (as itself) and it stops, so its clock is
        // never saved under the new one while the new one's source is searched
        const vpEl = el('video-player');
        if (prevMedia && prevMedia.streamUrl && vpEl && vpEl.duration > 0 && !prevMedia.creditsDone) {
            const at = vpEl.currentTime, dur = vpEl.duration;
            if (window.isWatchedAt && window.isWatchedAt(at, dur)) {
                window.electronAPI.markWatched({ mediaType: prevMedia.mediaType, tmdbId: prevMedia.tmdbId, title: prevMedia.title,
                    season: prevMedia.season, episode: prevMedia.episode, poster: prevMedia.poster, year: prevMedia.year }).catch(() => {});
            } else {
                window.electronAPI.setWatchProgress({ ...prevMedia, positionSec: at, durationSec: dur }).catch(() => {});
            }
        }
        if (prevMedia && vpEl && !vpEl.paused) vpEl.pause();
    }
    // "Other sources" on what is playing: the title keeps its state (stream, position saving) until another is picked
    const keepPlaying = !!(meta && meta.manual && sameItem && prevMedia && prevMedia.streamUrl);
    window.activeStreamingMedia = keepPlaying ? prevMedia : {
        mediaType: mediaType || 'movie',
        tmdbId: tmdbId || null,
        title: movieTitle,
        season: isTV ? (season || 1) : null,
        episode: isTV ? (episode || 1) : null,
        // (the details page's poster element may hold an inline placeholder image: never keep that)
        poster: (meta && meta.poster) || (posterEl && /^https?:/i.test(posterEl.src) && !/poster_placeholder\.svg/i.test(posterEl.src) ? posterEl.src : null),
        year: (meta && meta.year) || (yearEl ? yearEl.textContent : null)
    };

    try {
        // Stagger request to prevent rate limits
        await new Promise(r => setTimeout(r, 500));

        // Cancel output if another search was triggered during the stagger delay
        if (currentRequestNum !== _torrentRequestCounter) {
            console.log(`[streaming] Cancelled outdated torrent search stagger for: ${movieTitle}`);
            return;
        }

        // The next episode, resolved ahead while the previous one ended (js/streaming/preload.js): open it at once.
        const pre = isTV && !(meta && meta.skipLastSource) && typeof window.takePreloadedEpisode === 'function'
            ? await window.takePreloadedEpisode(tmdbId || movieTitle, season || 1, episode || 1) : null;
        if (currentRequestNum !== _torrentRequestCounter) return;
        if (pre) {
            const m = window.activeStreamingMedia;
            const src = pre.source || {};
            statusText.innerHTML = `${window.currentLang === 'fr' ? 'Ouverture de l\'épisode préchargé' : 'Opening the pre-loaded episode'}`;
            window.currentTorrentList = pre.list && pre.list.length ? pre.list : [src];
            window.currentMovieTitle = movieTitle;
            if (typeof window.qualityLabelOf === 'function') window._activeStreamLabel = window.qualityLabelOf(src);
            m.quality = src.quality || '';
            m.release = String(src.desc || '').replace(/^📄\s*/, '');
            m.lastSource = src.url ? { url: src.url, hash: src.hash || null, name: src.name || '', desc: src.desc || '',
                quality: src.quality || '', size: src.size || '', savedAt: new Date().toISOString() } : null;
            console.log('[streaming] playing the pre-loaded episode:', (src.desc || src.name || '').slice(0, 80));
            window.playStream(pre.streamUrl, movieTitle);
            return;
        }

        // The source this title (episode) played from last time: open it directly — no search, no picking. Only if
        // it no longer resolves (dropped from the debrid account, …) does the normal search run.
        if (!(meta && meta.skipLastSource) && await playLastSource(currentRequestNum, movieTitle, epLabel, statusText)) return;
        if (currentRequestNum !== _torrentRequestCounter) return;

        const title = movieTitle;
        const manual = !!(meta && meta.manual);
        const listOf = (r) => (r && r.torrents || []).map(t => ({ ...t, isDebridCached: !!t.cached }));   // `cached`: a debrid service has it ready
        const playingHash = keepPlaying && prevMedia.lastSource && prevMedia.lastSource.hash;
        const current = () => currentRequestNum === _torrentRequestCounter;
        const picked = () => !!window.activeStreamFlowId;       // a source was clicked in the list while it was still growing
        let choosing = manual;
        let firstAt = 0;
        let opened = false;      // the list was put on the screen once: hiding it again is the viewer's choice
        let ranked = [];
        const openList = () => {
            opened = true;
            if (chooseManuallyBtn) chooseManuallyBtn.style.display = 'none';
            loadingStatus.style.display = 'none';
            torrentsList.style.display = 'flex';
        };
        // the viewer picks: the automatic pick stops, the search goes on and the list fills (also loading-card.js)
        window.openGrowingSources = () => {
            if (!current() || !window._sourceSearch || !ranked.length) return false;
            choosing = true;
            window.activeStreamFlowId = null;
            openList();
            return true;
        };
        const show = (found, searching) => {
            if (!found.length || !current()) return;
            firstAt = firstAt || Date.now();
            // Listed in the order they will be tried (so "Best Match" is what plays first), then the entries auto-play
            // skips (no link, CAM/3D, other episode).
            const scored = rankTorrents(found);
            const autoQueue = window.buildPlayQueue(scored, { max: Infinity });
            ranked = [...autoQueue, ...scored.filter(t => !autoQueue.includes(t))];
            window.currentTorrentList = ranked;
            window.currentMovieTitle = title;
            renderSourceList(torrentsList, ranked, { title, epLabel, playingHash, searching });
            if (picked()) return;
            if (choosing) {
                if (!opened) openList();
            } else if (searching && chooseManuallyBtn) {
                // the list can be looked through at once; it goes on filling
                chooseManuallyBtn.style.display = 'block';
                chooseManuallyBtn.onclick = () => window.openGrowingSources();
            }
        };

        let over = false;
        let missing = null;      // why nobody has it: not out yet, or no such episode
        const search = searchSources({ movieTitle, tmdbId, mediaType, season: season || 1, episode: episode || 1 }, p => show(listOf(p), true))
            .then(r => { missing = r && r.unaired ? r : null; show(r && r.success ? listOf(r) : ranked, false); }, (e) => { console.warn('[streaming] search failed:', e.message); show(ranked, false); throw e; })
            .finally(() => { over = true; if (window._sourceSearch === search) window._sourceSearch = null; });
        window._sourceSearch = search;
        search.catch(() => {});
        // to play: not before the quick sources have answered, not after a good one is there
        while (!over && !(!choosing && firstAt && Date.now() - firstAt >= AUTO_PICK_AFTER_MS && goodToStart(ranked))) {
            await Promise.race([search.catch(() => {}), new Promise(r => setTimeout(r, 200))]);
            if (!current() || picked()) break;
        }
        if (over && !ranked.length) await search;      // it failed: the error is shown below

        // Cancel output if a different movie was opened in the meantime
        if (!current()) {
            console.log(`[streaming] Cancelled outdated search results for: ${movieTitle}`);
            return;
        }
        if (picked()) return;

        if (!ranked.length) {
            if (!manual && !missing && await playOnSite(window.activeStreamingMedia, movieTitle)) return;
            loadingStatus.querySelector('.spinner').style.display = 'none';
            if (missing) {
                statusText.innerHTML = `<strong>${window.escapeHtml(movieTitle)}${epLabel}</strong><br>${window.escapeHtml(window.currentLang === 'fr' ? missing.errorFr : missing.error)}`;
                return;
            }
            statusText.innerHTML = `${window.icons ? window.icons.close('tab-icon', 'width:13px; height:13px; display:inline-block; vertical-align:middle; margin-right:4px; stroke:var(--vwr-danger);') : ''} ${window.escapeHtml(tr('statusNoSources', 'No media sources found for:'))}<br><strong>${window.escapeHtml(movieTitle)}${epLabel}</strong>.`;
            return;
        }

        // "Other sources": the list is the answer, nothing plays until the viewer picks
        if (choosing) {
            // the card above the list says the search is over (it read "Querying the stream resolver" until the list was closed)
            statusText.innerHTML = `${window.escapeHtml(tr('srcChooseOne', 'Choose a source'))}<br>${window.escapeHtml(tr('srcFound', '{n} found').replace('{n}', String(torrentsList.querySelectorAll('button.ctrl-btn-sm[data-langs]').length)))} · 100%`;
            if (!opened) openList();
            return;
        }

        // ── Auto-start the best result (filtering out CAM/3D/promo releases) ──
        statusText.innerHTML = `${window.icons ? window.icons.lightning('tab-icon spinner-inline', 'width:13px; height:13px; display:inline-block; vertical-align:middle; color:var(--vwr-violet); margin-right:4px;') : ''} ${window.escapeHtml(tr('statusAutoSelecting', 'Auto-selecting the best {q} stream...').replace('{q}', `${preferredQuality}${preferredLang !== 'en' ? ' ' + preferredLang.toUpperCase() : ''}`))}`;
        await new Promise(r => setTimeout(r, 400));
        if (!current() || picked() || choosing) return;

        const isRejected = window.isRejectedForAutoPlay || (() => false);
        const acceptableStreams = ranked.filter(t => !isRejected(t) && t.fit !== 'other');

        if (acceptableStreams.length === 0) {
            // All streams are CAM / 3D / promo recordings! Never auto-play.
            // Reveal the manual stream picker with a clear warning.
            loadingStatus.style.display = 'none';
            torrentsList.style.display = 'flex';
            if (chooseManuallyBtn) chooseManuallyBtn.style.display = 'none';
            
            const warningBanner = document.createElement('div');
            warningBanner.style.cssText = 'background: var(--vwr-danger-soft); border: 1px solid var(--vwr-danger); border-radius: var(--vwr-radius-control); padding: 10px 12px; margin-bottom: 10px; color: var(--vwr-title); font-size: 12px; display: flex; align-items: center; gap: 8px; font-family: var(--vwr-font-text);';
            warningBanner.innerHTML = `${window.icons ? window.icons.alert('', 'width:16px; height:16px; stroke:var(--vwr-danger); flex-shrink:0;') : ''} <span><strong>Notice:</strong> Only CAM / low-quality or 3D releases were found. Auto-play disabled — select a stream manually below if you wish to proceed.</span>`;
            torrentsList.insertBefore(warningBanner, torrentsList.firstChild);
            return;
        }

        window.startDebridFlow(null, title);

    } catch (e) {
        console.error('[streaming] triggerStream failed:', e);
        loadingStatus.querySelector('.spinner').style.display = 'none';
        statusText.innerText = tr('statusSearchError', 'Error searching for sources.');
    }
};

/** The streaming sites' pages for a title (src/streaming-sites.js); none when none is set up. */
async function sitesFor({ mediaType, tmdbId, season, episode } = {}) {
    if (!window.openSitePlayer || !window.electronAPI.streamingSites) return [];
    return await window.electronAPI.streamingSites({ mediaType, tmdbId, season, episode }).catch(() => null) || [];
}

/** The title on such a page (site-player.js): true when it was opened. */
async function playOnSite(media, movieTitle, onDownload) {
    const { mediaType, season, episode } = media;
    const sites = await sitesFor(media);
    if (!sites.length || window.activeStreamingMedia !== media) return false;
    for (const id of ['stream-dialog', 'stream-backdrop']) if (el(id)) el(id).style.display = 'none';
    window.openSitePlayer({ sites, onDownload, title: `${movieTitle}${mediaType === 'tv' && season != null ? ` S${String(season).padStart(2, '0')}E${String(episode || 1).padStart(2, '0')}` : ''}` });
    return true;
}

/**
 * Opens a source and plays it. `torrent` with `manual`: the viewer's own pick, played whatever its language is, fetched
 * when no service has it ready. Else the ranked list from triggerStream is gone through: what a debrid service has ready, then
 * the others (the gateway asks every service for them). When none has any: a streaming site's page if one is set up, else, or with
 * `download`, a debrid service fetches the best release.
 * A release without audio in the wanted language is kept aside while a few others that may have it are looked at (operator,
 * Wed 30 Dec 2026); it plays when they do not.
 */
window.startDebridFlow = async function(torrent, movieTitle, { manual = false, download = false } = {}) {
    const loadingStatus = el('stream-loading-status');
    const statusText = el('stream-status-text');
    const torrentsList = el('stream-torrents-list');
    const fr = window.currentLang === 'fr';
    const boltIcon = window.icons ? window.icons.lightning('tab-icon', 'width:13px; height:13px; display:inline-block; vertical-align:middle; color:var(--vwr-violet); margin-right:4px;') : '';

    // Record the committed quality so the quality picker can mark "now playing".
    if (torrent && typeof window.qualityLabelOf === 'function') {
        window._activeStreamLabel = window.qualityLabelOf(torrent);
    }

    torrentsList.style.display = 'none';
    loadingStatus.style.display = 'block';
    loadingStatus.querySelector('.spinner').style.display = 'block';
    statusText.innerHTML = `${boltIcon} ${fr ? 'Préparation du flux debrid…' : 'Preparing the debrid stream…'}<br><span style="font-size:12px; color:var(--vwr-muted);">${fr ? 'Vérification de la disponibilité' : 'Checking availability'}</span>`;

    const chooseManuallyBtn = el('btn-stream-choose-manually');
    if (chooseManuallyBtn) {
        chooseManuallyBtn.style.display = 'block';
        chooseManuallyBtn.onclick = () => {
            window.activeStreamFlowId = null;
            loadingStatus.style.display = 'none';
            torrentsList.style.display = 'flex';
            chooseManuallyBtn.style.display = 'none';
            window.showToast(fr ? 'Sélection manuelle activée' : 'Manual selection active', 'info');
        };
    }

    const currentFlowId = Math.random();
    window.activeStreamFlowId = currentFlowId;
    const cancelled = () => window.activeStreamFlowId !== currentFlowId;

    const media = window.activeStreamingMedia || {};
    const started = Date.now();
    const budgetMs = window.PLAY_QUEUE_BUDGET_MS || 120000;
    const say = (line, small = '') => { statusText.innerHTML = `${boltIcon} ${window.escapeHtml(line)}<br><span style="font-size:12px; color:var(--vwr-muted);">${window.escapeHtml(small)}</span>`; };
    const nameOf = (t) => `${t.quality || ''} ${t.desc || ''}`;
    const isReady = (t) => !!(t.isDebridCached || t.cached);

    let sources = window.buildPlayQueue(window.currentTorrentList || [], { pick: torrent, max: Infinity });
    const opened = new Set();
    /** The next ready source not tried yet; while the search still runs, what it goes on to find counts too. */
    const nextReady = async () => {
        for (;;) {
            const t = (manual ? sources.slice(0, 1) : sources.filter(isReady)).find(x => !opened.has(x.id || x.url));
            if (t) { opened.add(t.id || t.url); return t; }
            const search = window._sourceSearch;
            if (manual || !search) return null;
            say(fr ? 'Recherche d\'autres sources…' : 'Looking for more sources…');
            await search.catch(() => {});
            if (cancelled()) return null;
            if (window._sourceSearch === search) window._sourceSearch = null;
            sources = window.buildPlayQueue(window.currentTorrentList || [], { max: Infinity });
        }
    };
    const lang = manual || typeof getPreferredLang !== 'function' ? null : getPreferredLang();

    let lastError = null;
    let response = null;
    let spare = null;        // opens, but not in the wanted language
    let unlabelled = 0;      // sources tried whose name says nothing about the language
    let otherLanguage = 0;
    let tried = 0;
    let refused = 0;         // sources the debrid services refused (most often a copyright block on that release)
    let downloading = null;  // { torrentId, progress, stalled } while a debrid service fetches a release

    try {
        for (let current; !download && !response && (current = await nextReady());) {
            if (tried >= (window.PLAY_QUEUE_MAX || 8)) break;
            if (Date.now() - started > budgetMs) {
                console.warn(`[Stream] Time budget spent after ${tried} sources`);
                break;
            }
            const may = lang ? window.mayHaveLanguage(current, lang) : true;
            if (spare && (may === false || (may === null && unlabelled > 1))) continue;
            if (may === null) unlabelled++;
            tried++;
            say(spare ? (fr ? 'Recherche d\'une version dans votre langue…' : 'Looking for one in your language…') : (fr ? 'Ouverture du flux debrid…' : 'Opening the debrid stream…'),
                `Source ${tried}${isReady(current) ? ' ⚡' : ''}: ${nameOf(current)}`);
            const r = await window.electronAPI.streamDebridTorrent({ url: current.url, name: current.name, lang });
            if (cancelled()) {
                console.log('[Debrid] Flow cancelled during source', tried);
                return;
            }
            if (r && r.success) { response = { ...r, source: current }; break; }
            if (r && r.wrongLanguage && r.streamUrl) {
                spare = spare || { ...r, success: true, source: current };
                if (++otherLanguage > 3) break;
                continue;
            }
            if (r && r.refused) refused++;
            lastError = (r && r.error) || 'Unknown error';
            console.warn(`[Stream] Source ${tried} failed (${lastError}), trying next`);
        }
        if (cancelled()) return;
        response = response || spare;

        // Nothing marked ready played: the gateway asks every service for the likeliest others, and has the best one fetched
        // when none has any. The viewer sees how far it is, and may choose another source or close at any time.
        const rest = manual ? sources.slice(0, 1) : sources.filter(t => !isReady(t)).slice(0, 8);
        if (!response && rest.length && window.electronAPI.streamBackupDebrid) {
            const episode = media.mediaType === 'tv' ? { season: media.season, episode: media.episode } : {};
            say(fr ? 'Recherche d\'une source disponible…' : 'Looking for one a service can open…', rest.length > 1 ? `${rest.length} sources` : nameOf(rest[0]));
            const until = Date.now() + 45 * 60000;
            const best = { releases: rest.map(t => t.id).filter(Boolean), magnet: rest[0].magnet, hash: rest[0].hash, name: rest[0].desc, ...episode };
            let r = null;
            if (!manual && !download && (await sitesFor(media)).length) {
                r = await window.electronAPI.streamBackupDebrid({ ...best, download: false });
                if (cancelled()) return;
                const fetchIt = () => {
                    window.activeStreamingMedia = media;
                    for (const [id, shown] of [['stream-dialog', 'flex'], ['stream-backdrop', 'block']]) if (el(id)) el(id).style.display = shown;
                    window.startDebridFlow(null, movieTitle, { download: true });
                };
                if (!(r && r.success) && await playOnSite(media, movieTitle, fetchIt)) return;
                if (cancelled()) return;
            }
            if (!(r && r.success)) r = await window.electronAPI.streamBackupDebrid(best);
            let source = (r && r.source) || rest[0];
            let missed = 0;
            while (r && (r.downloading || missed) && missed < 5 && Date.now() < until) {
                if (cancelled()) return;
                if (r.downloading) downloading = r;
                const pct = Math.round(downloading.progress || 0);
                const left = downloading.eta > 0 ? ` · ${downloading.eta > 90 ? `${Math.round(downloading.eta / 60)} min` : `${downloading.eta} s`}` : '';
                say(fr ? 'Le service debrid télécharge cette version…' : 'The debrid service is downloading this…',
                    `${pct} %${left}${downloading.stalled ? (fr ? ' · personne ne la partage en ce moment' : ' · nobody is sharing it right now') : ''} · ${nameOf(source)}`);
                await new Promise(done => setTimeout(done, 3000));
                if (cancelled()) return;
                // an answer lost on the way is asked for again, five times in a row at most
                const next = await window.electronAPI.streamBackupDebrid({ torrentId: downloading.torrentId, magnet: rest[0].magnet, hash: rest[0].hash, ...episode }).catch(() => null);
                missed = next && (next.success || next.downloading || next.ended) ? 0 : missed + 1;
                r = next || r;
                source = r.source || source;
                if (r.ended) break;
            }
            if (cancelled()) return;
            if (r && r.success) response = { ...r, source: { ...source, isDebridCached: true, cached: true } };
            else {
                if (!r || !r.downloading) downloading = null;
                lastError = (r && r.error) || lastError;
            }
        }

        if (!response && !rest.length && !manual && await playOnSite(media, movieTitle)) return;
        if (!response || !response.success) {
            loadingStatus.querySelector('.spinner').style.display = 'none';
            let errMsg = lastError || (fr ? 'Échec du chargement du flux.' : 'Failed to load the stream.');

            if (tried === 0 && !rest.length) {
                errMsg = fr
                    ? "Aucune source n'a de lien debrid. Choisissez un flux manuellement."
                    : 'No source has a debrid link. Select a stream manually.';
            } else if (downloading) {
                const pct = Math.round(downloading.progress || 0);
                errMsg = fr
                    ? `Le service debrid télécharge encore cette version (${pct} %). Réessayez plus tard.`
                    : `The debrid service is still downloading this (${pct} %). Try again later.`;
            } else if (refused > 0 && refused === tried && !rest.length) {
                errMsg = fr
                    ? `Le service debrid a refusé ${refused} version(s) (le plus souvent un blocage pour droits d'auteur). Choisissez une autre version manuellement.`
                    : `The debrid service refused ${refused} release(s) (most often a copyright block). Pick another release manually.`;
            }

            statusText.innerHTML = `${window.icons ? window.icons.close('', 'width:13px; height:13px; display:inline-block; vertical-align:middle; margin-right:4px; stroke:var(--vwr-danger);') : ''} ${fr ? 'Erreur de flux' : 'Stream error'}:<br><strong style="color:var(--vwr-danger); font-size:12px; display: block; margin-top: 6px; line-height: 1.4;">${window.escapeHtml(errMsg)}</strong>`;

            const retryBtn = document.createElement('button');
            retryBtn.innerText = fr ? 'Retour aux Flux' : 'Back to Streams';
            retryBtn.style.cssText = 'margin-top: 15px; background: var(--vs-act); color: var(--vwr-on-violet); border: none; padding: 6px 16px; border-radius: var(--vwr-radius-control); cursor: pointer; font-weight: bold; font-size: 12px;';
            retryBtn.addEventListener('click', () => {
                loadingStatus.style.display = 'none';
                torrentsList.style.display = 'flex';
            });
            statusText.appendChild(retryBtn);
            return;
        }

        // SUCCESS! The dialog is dismissed by beginPlayerHandoff() once the
        // player shell is up, so the two never both disappear at once.
        const successfulTorrent = response.source || null;
        if (successfulTorrent && typeof window.qualityLabelOf === 'function') {
            window._activeStreamLabel = window.qualityLabelOf(successfulTorrent);
        }
        if (window.activeStreamingMedia) {
            window.activeStreamingMedia.quality = (successfulTorrent || {}).quality || '';
            // the release name: subtitles made for the same release (group, source) have the right timing
            window.activeStreamingMedia.release = String((successfulTorrent || {}).desc || '').replace(/^📄\s*/, '');
            // the source that played, so the next play of this title can open it directly (no search, no picking);
            // saved with the watch progress (its link keeps working)
            window.activeStreamingMedia.lastSource = (successfulTorrent && successfulTorrent.url)
                ? { url: successfulTorrent.url, hash: successfulTorrent.hash || null, name: successfulTorrent.name || '',
                    desc: successfulTorrent.desc || '', quality: successfulTorrent.quality || '', size: successfulTorrent.size || '',
                    savedAt: new Date().toISOString() }
                : null;
        }
        // another title was asked for while this one resolved: never play this source under it
        if (cancelled() || (window.activeStreamingMedia && window.activeStreamingMedia !== media)) return;
        window.playStream(response.streamUrl, movieTitle);
        window.showToast(tr('toastDebridStreamLoaded', 'Direct high-speed stream loaded successfully!'), 'success');
        if (response === spare) {
            setTimeout(() => window.showToast(fr
                ? 'Aucune version dans votre langue n\'a été trouvée : lecture de la meilleure disponible.'
                : 'No release with audio in your language was found: playing the best one.', 'info', 6000), 1200);
        }
    } catch (e) {
        console.error('debrid streaming workflow failed:', e);
        loadingStatus.querySelector('.spinner').style.display = 'none';
        statusText.innerHTML = `${window.icons ? window.icons.close('', 'width:13px; height:13px; display:inline-block; vertical-align:middle; margin-right:4px; stroke:var(--vwr-danger);') : ''} ${fr ? 'Erreur de flux' : 'Stream error'}:<br><strong style="color:var(--vwr-danger); font-size:12px; display: block; margin-top: 6px; line-height: 1.4;">${window.escapeHtml(e.message || e)}</strong>`;

        const retryBtn = document.createElement('button');
        retryBtn.innerText = fr ? 'Retour aux Flux' : 'Back to Streams';
        retryBtn.style.cssText = 'margin-top: 15px; background: var(--vs-act); color: var(--vwr-on-violet); border: none; padding: 6px 16px; border-radius: var(--vwr-radius-control); cursor: pointer; font-weight: bold; font-size: 12px;';
        retryBtn.addEventListener('click', () => {
            loadingStatus.style.display = 'none';
            torrentsList.style.display = 'flex';
        });
        statusText.appendChild(retryBtn);
    }
};
