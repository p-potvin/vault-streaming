// js/player/series-controls.js — the player's series features (episode data from js/player/episodes.js):
//   • previous / next episode buttons, with a hover preview (still, label, title, air date / runtime);
//   • the "Up next" card, bottom-left, N seconds before the end (Settings → "Up next card", default 40 s), which also
//     carries autoplay: at the end it counts down 5 s (autoplay on) or waits for "Play now";
//   • the per-series "skip intro / skip credits" seconds (set in the series' details window): the intro is jumped over
//     when an episode starts from the beginning, the credits point counts as the end;
//   • the episodes panel (a drawer from under the app's bar to the player's control bar, a light shade over the video):
//     seasons, episodes with still, title, description, watched marks, the public rating and the viewer's own, click to
//     play. A click outside or Escape closes it; the video plays on.
// Library files keep the playlist behaviour in player.js; everything here applies only while a series episode plays.

(function () {
    const fr = () => window.currentLang === 'fr';
    const tx = (en, frText) => (fr() ? frText : en);
    const STILL = (p, size = 'w300') => (p ? window.vwImage(`https://image.tmdb.org/t/p/${size}${p}`) : '');
    const UP_NEXT_DEFAULT = 40;

    let vp = null;
    let state = null;   // per episode: { media, next, prev, card: 'hidden'|'shown'|'dismissed', introDone, ended, countdown }

    const isSeries = () => {
        const m = window.activeStreamingMedia;
        return !!(m && m.mediaType === 'tv' && m.season != null && m.episode != null);
    };

    /** Settings → "Up next card" seconds before the end (0 = off), default 40. */
    window.upNextSeconds = function (value) {
        const raw = value !== undefined ? value : (window.appSettings && window.appSettings.upNextSeconds);
        const n = Math.round(Number(raw));
        return raw === '' || raw == null || !Number.isFinite(n) ? UP_NEXT_DEFAULT : Math.min(600, Math.max(0, n));
    };

    /** The per-series skip seconds { intro, outro } (0 = none), saved in appSettings.seriesSkip[tvId]. */
    window.seriesSkipFor = function (tvId) {
        const all = (window.appSettings && window.appSettings.seriesSkip) || {};
        const v = all[String(tvId)] || {};
        const clamp = (x) => { const n = Math.round(Number(x)); return Number.isFinite(n) && n > 0 ? Math.min(900, n) : 0; };
        return { intro: clamp(v.intro), outro: clamp(v.outro) };
    };

    window.setSeriesSkip = function (tvId, intro, outro) {
        window.appSettings = window.appSettings || {};
        const all = window.appSettings.seriesSkip = window.appSettings.seriesSkip || {};
        const v = { intro: Math.max(0, Math.round(Number(intro) || 0)), outro: Math.max(0, Math.round(Number(outro) || 0)) };
        if (!v.intro && !v.outro) delete all[String(tvId)]; else all[String(tvId)] = v;
        if (window.electronAPI && window.electronAPI.saveSettings) window.electronAPI.saveSettings(window.appSettings);
    };

    /** Play another episode of the series now playing (the normal stream flow: last source, else the search). */
    function playEpisode(season, episode) {
        const m = window.activeStreamingMedia;
        if (!m || typeof window.triggerStream !== 'function') return;
        hideCard();
        closePanel();
        window.triggerStream(m.title, m.tmdbId, 'tv', season, episode, { poster: m.poster, year: m.year });
    }
    window.playSeriesEpisode = playEpisode;

    function effectiveEnd() {
        if (!vp || !(vp.duration > 0) || !state) return Infinity;
        const { outro } = window.seriesSkipFor(state.media.tmdbId);
        return outro > 0 && outro < vp.duration - 30 ? vp.duration - outro : vp.duration;
    }

    // ── Previous / next buttons ─────────────────────────────────────────────────
    let preview = null;
    function previewEl() {
        if (preview) return preview;
        preview = document.createElement('div');
        preview.className = 'series-nav-preview';
        (el('custom-controls') || document.body).appendChild(preview);
        return preview;
    }

    function showNavPreview(btn, target, label) {
        const p = previewEl();
        p.classList.toggle('has-still', !!(target && target.info && target.info.still_path));
        if (!target) {
            p.innerHTML = `<div class="snp-body"><div class="snp-label">${window.escapeHtml(label)}</div>
                <div class="snp-title">${window.escapeHtml(tx('No episode', 'Aucun épisode'))}</div></div>`;
        } else {
            const info = target.info || {};
            const meta = [info.air_date ? info.air_date.slice(0, 4) : '', info.runtime ? `${info.runtime} min` : ''].filter(Boolean).join(' · ');
            p.innerHTML = `${info.still_path ? `<img class="snp-still" alt="" src="${STILL(info.still_path)}">` : ''}
                <div class="snp-body">
                  <div class="snp-label">${window.escapeHtml(`${label} · ${window.episodeLabel(target.season, target.episode)}`)}</div>
                  <div class="snp-title">${window.escapeHtml(info.name || '')}</div>
                  ${meta ? `<div class="snp-meta">${window.escapeHtml(meta)}</div>` : ''}
                </div>`;
        }
        const r = btn.getBoundingClientRect();
        const host = p.parentElement.getBoundingClientRect();
        p.style.left = `${Math.max(8, r.left - host.left)}px`;
        p.style.display = 'flex';
    }

    function wireNavButton(id, dir) {
        const btn = el(id);
        if (!btn) return;
        const label = () => (dir > 0 ? tx('Next', 'Suivant') : tx('Previous', 'Précédent'));
        let over = false;
        // (mouseenter / mouseleave are captured, so the icon's own come through here too: only the button's count, or
        // the preview went away each time the pointer crossed a line of the icon)
        btn.addEventListener('mouseenter', (e) => {
            if (!isSeries() || !state) {
                if (e.target === btn && !btn.hasAttribute('data-tooltip')) btn.title = btn.getAttribute('aria-label') || '';
                return;
            }
            e.stopImmediatePropagation();
            if (e.target !== btn) return;
            btn.removeAttribute('data-tooltip');   // the preview already says it: the tooltip covered its corner
            over = true;
            const t = dir > 0 ? state.next : state.prev;
            if (t && typeof t.then === 'function') t.then((x) => { if (over) showNavPreview(btn, x, label()); });
            else showNavPreview(btn, t, label());
        }, true);
        btn.addEventListener('mouseleave', (e) => {
            if (!isSeries()) return;
            e.stopImmediatePropagation();
            if (e.target === btn) { over = false; if (preview) preview.style.display = 'none'; }
        }, true);
        btn.addEventListener('click', async (e) => {
            if (!isSeries() || !state) return;
            e.stopImmediatePropagation();
            e.preventDefault();
            const t = await (dir > 0 ? state.next : state.prev);
            if (t) playEpisode(t.season, t.episode);
        }, true);
    }

    function showNavButtons(show) {
        for (const id of ['btn-prev', 'btn-next']) {
            const b = el(id);
            if (b) b.style.display = show ? 'block' : 'none';
        }
    }

    // ── Up next card ───────────────────────────────────────────────────────────
    let card = null;
    function cardEl() {
        if (card) return card;
        card = document.createElement('div');
        card.id = 'up-next-card';
        card.setAttribute('role', 'dialog');
        const wrapper = vp && vp.parentElement;   // inside .video-wrapper, so it shows in fullscreen too
        (wrapper || document.body).appendChild(card);
        return card;
    }

    function hideCard() {
        if (state && state.countdown) { clearInterval(state.countdown); state.countdown = null; }
        if (card) { card.classList.remove('visible', 'unc-loading', 'error'); card._loadingFor = undefined; }
    }

    /**
     * The card as the stream loading indicator while the player is open (js/streaming/loading-card.js): the title
     * being opened (an episode: its still, label and name), the flow's status, and a ring on the right (spinning, or
     * filled to `pct`). null hides it. { media, status, detail, pct, error, canChoose, onCancel, onChoose }.
     */
    window.upNextLoading = function (o) {
        if (!o) {
            if (card && card.classList.contains('unc-loading')) hideCard();
            return;
        }
        const c = cardEl();
        const m = o.media || {};
        const isEp = m.mediaType === 'tv' && m.season != null && m.episode != null;
        if (state && state.countdown) { clearInterval(state.countdown); state.countdown = null; }
        if (c._loadingFor !== m) {
            c._loadingFor = m;
            c.classList.remove('error');
            c.innerHTML = `
                <div class="unc-still unc-still-empty"></div>
                <div class="unc-body">
                  <div class="unc-kicker">${window.escapeHtml(tx('Loading', 'Chargement'))}${isEp ? ` · ${window.escapeHtml(window.episodeLabel(m.season, m.episode))}` : ''}</div>
                  <div class="unc-title"></div>
                  <div class="unc-status"></div>
                  <div class="unc-detail"></div>
                  <button type="button" class="unc-choose">${window.escapeHtml(tx('Choose source', 'Choisir la source'))}</button>
                </div>
                <div class="unc-ring" aria-hidden="true">
                  <svg viewBox="0 0 36 36"><circle class="unc-ring-track" cx="18" cy="18" r="15"/><circle class="unc-ring-fill" cx="18" cy="18" r="15" pathLength="100"/></svg>
                </div>
                <button type="button" class="unc-cancel" title="${window.escapeHtml(tx('Cancel', 'Annuler'))}"
                  aria-label="${window.escapeHtml(tx('Cancel', 'Annuler'))}">${window.icons ? window.icons.close('', 'width:12px;height:12px;') : '×'}</button>`;
            c.querySelector('.unc-title').textContent = isEp ? (m.episodeName || m.title || '') : (m.title || '');
            if (isEp) {
                window.tvEpisodeInfo(m.tmdbId, m.season, m.episode).then((info) => {
                    if (c._loadingFor !== m || !info) return;
                    if (info.name) c.querySelector('.unc-title').textContent = info.name;
                    if (info.still_path) {
                        const img = document.createElement('img');
                        img.className = 'unc-still';
                        img.alt = '';
                        img.src = STILL(info.still_path);
                        c.querySelector('.unc-still').replaceWith(img);
                    }
                }).catch(() => {});
            }
        }
        c.querySelector('.unc-status').textContent = o.status || '';
        c.querySelector('.unc-detail').textContent = o.detail || '';
        const choose = c.querySelector('.unc-choose');
        choose.style.display = o.canChoose ? '' : 'none';
        choose.onclick = (e) => { e.stopPropagation(); if (o.onChoose) o.onChoose(); };
        c.querySelector('.unc-cancel').onclick = (e) => { e.stopPropagation(); hideCard(); if (o.onCancel) o.onCancel(); };
        const ring = c.querySelector('.unc-ring');
        ring.classList.toggle('determinate', o.pct != null);
        ring.querySelector('.unc-ring-fill').style.strokeDasharray = o.pct != null ? `${o.pct} 100` : '';
        c.classList.toggle('error', !!o.error);
        c.classList.add('unc-loading', 'visible');
    };

    function renderCard(next, countdownSec) {
        const c = cardEl();
        const info = next.info || {};
        const meta = [info.air_date ? info.air_date.slice(0, 4) : '', info.runtime ? `${info.runtime} min` : ''].filter(Boolean).join(' · ');
        c.innerHTML = `
            ${info.still_path ? `<img class="unc-still" alt="" src="${STILL(info.still_path)}">` : '<div class="unc-still unc-still-empty"></div>'}
            <div class="unc-body">
              <div class="unc-kicker">${window.escapeHtml(tx('Up next', 'À suivre'))} · ${window.escapeHtml(window.episodeLabel(next.season, next.episode))}</div>
              <div class="unc-title">${window.escapeHtml(info.name || '')}</div>
              ${meta ? `<div class="unc-meta">${window.escapeHtml(meta)}</div>` : ''}
              ${info.overview ? `<div class="unc-overview">${window.escapeHtml(info.overview)}</div>` : ''}
              <div class="unc-actions">
                <button type="button" class="unc-play">${window.icons ? window.icons.play('', 'width:11px;height:11px;') : ''}
                  <span>${window.escapeHtml(countdownSec != null
                      ? tx(`Playing in ${countdownSec} s`, `Lecture dans ${countdownSec} s`) : tx('Play now', 'Lire maintenant'))}</span></button>
                <button type="button" class="unc-dismiss" title="${window.escapeHtml(tx('Hide', 'Masquer'))}"
                  aria-label="${window.escapeHtml(tx('Hide', 'Masquer'))}">${window.icons ? window.icons.close('', 'width:12px;height:12px;') : '×'}</button>
              </div>
            </div>`;
        c.querySelector('.unc-play').onclick = (e) => { e.stopPropagation(); playEpisode(next.season, next.episode); };
        c.querySelector('.unc-dismiss').onclick = (e) => {
            e.stopPropagation();
            if (state) state.card = 'dismissed';
            hideCard();
        };
        c.classList.add('visible');
    }

    async function maybeShowCard() {
        if (!state || state.card !== 'hidden') return;
        const secs = window.upNextSeconds();
        if (!secs) return;
        const left = effectiveEnd() - vp.currentTime;
        if (!(left <= secs && left > 0)) return;
        state.card = 'shown';
        const next = await state.next;
        if (!next || !state || state.card !== 'shown') return;
        renderCard(next, null);
    }

    /** The episode ended (or reached its credits): next one after a 5 s countdown with autoplay on, else the card. */
    window.upNextOnEnded = async function () {
        if (!state || state.ended) return;
        state.ended = true;
        const next = await state.next;
        if (!next) { console.log('[up next] no next episode (end of the show, or the online catalog has none)'); return; }
        console.log(`[up next] ${window.autoplayMode === 'off' ? 'autoplay off: showing the card' : 'next in 5 s'}: ${window.episodeLabel(next.season, next.episode)}`);
        if (window.autoplayMode === 'off') { state.card = 'shown'; renderCard(next, null); return; }
        let n = 5;
        state.card = 'shown';
        renderCard(next, n);
        state.countdown = setInterval(() => {
            n -= 1;
            if (!state || state.card === 'dismissed') { hideCard(); return; }
            if (n <= 0) { hideCard(); playEpisode(next.season, next.episode); return; }
            renderCard(next, n);
        }, 1000);
    };

    // ── Episodes panel ─────────────────────────────────────────────────────────
    let panel = null;
    let shade = null;
    let seasonToken = 0;   // the season asked for last: an older one's answer is dropped
    function closePanel() {
        if (!panel) return;
        seasonToken++;
        const btn = el('btn-episodes');
        if (panel.contains(document.activeElement) && btn) btn.focus({ preventScroll: true });   // (it is about to be hidden)
        panel.classList.remove('open');
        document.body.classList.remove('episodes-panel-open');   // (keeps the controls shown: player.js)
        if (vp && vp.parentElement) vp.parentElement.scrollLeft = 0;   // never leave the player scrolled sideways
    }

    const panelOpen = () => !!panel && panel.classList.contains('open');

    /** Escape closes the panel before anything else (player.js); true when it was open. */
    window.closeEpisodesPanel = () => { const was = panelOpen(); if (was) closePanel(); return was; };

    // A click outside the panel closes it. On the picture that click does nothing else (it would pause the video), nor
    // does the rest of a double-click; on a button it still does what the button does. Capture: before the player's own.
    let swallowUntil = 0;
    function onOutsideClick(e) {
        const at = e.target;
        if (!at || !at.closest || at.closest('#episodes-panel, #btn-episodes')) return;
        const onPicture = !!at.closest('.video-wrapper') && !at.closest('#custom-controls, button, a, input, select, [role="button"]');
        if (panelOpen()) {
            closePanel();
            if (onPicture) swallowUntil = Date.now() + 500;
        } else if (Date.now() >= swallowUntil) {
            return;
        }
        if (onPicture) { e.stopPropagation(); e.preventDefault(); }
    }
    document.addEventListener('click', onOutsideClick, true);
    document.addEventListener('dblclick', onOutsideClick, true);

    async function renderPanelSeason(season) {
        const m = window.activeStreamingMedia;
        const list = panel.querySelector('.ep-panel-list');
        const token = ++seasonToken;
        list.innerHTML = `<div class="ep-panel-empty">${window.escapeHtml(tx('Loading…', 'Chargement…'))}</div>`;
        const [eps, prog] = await Promise.all([
            window.tvSeasonEpisodes(m.tmdbId, season),
            window.electronAPI.getShowProgress ? window.electronAPI.getShowProgress({ tmdbId: m.tmdbId, title: m.title }).catch(() => null) : null,
        ]);
        if (window.activeStreamingMedia !== m || token !== seasonToken) return;
        const saved = new Map(((prog && prog.items) || []).map(it => [`${it.season}:${it.episode}`, it]));
        if (!eps.length) { list.innerHTML = `<div class="ep-panel-empty">${window.escapeHtml(tx('No episodes found.', 'Aucun épisode trouvé.'))}</div>`; return; }
        list.innerHTML = '';
        const rows = new Map();   // episode number -> its row
        for (const ep of eps) {
            const it = saved.get(`${season}:${ep.episode_number}`);
            const current = Number(season) === Number(m.season) && ep.episode_number === Number(m.episode);
            const pct = it && it.durationSec > 0 ? Math.min(100, Math.round(it.positionSec / it.durationSec * 100)) : 0;
            const row = document.createElement('div');
            row.className = `ep-panel-row${current ? ' current' : ''}${it && it.completed ? ' watched' : ''}`;
            const name = ep.name || `Episode ${ep.episode_number}`;
            const facts = [ep.air_date ? ep.air_date.slice(0, 4) : '', ep.runtime ? `${ep.runtime} min` : ''].filter(Boolean).join(' · ');
            row.innerHTML = `
                <button type="button" class="ep-panel-thumb" aria-label="${window.escapeHtml(`${tx('Play', 'Lire')} E${ep.episode_number} ${name}`)}"${current ? ' aria-current="true"' : ''}>
                  ${ep.still_path ? `<img alt="" loading="lazy" src="${STILL(ep.still_path)}">` : ''}
                  ${it && (it.completed || pct) ? `<span class="ep-panel-bar"><span style="width:${it.completed ? 100 : pct}%"></span></span>` : ''}
                </button>
                <div class="ep-panel-text">
                  <div class="ep-panel-line">
                    <span class="ep-panel-num">${window.escapeHtml(`E${ep.episode_number}`)}${it && it.completed ? ' <span class="ep-panel-check">✓</span>' : ''}</span>
                    <span class="ep-panel-name">${window.escapeHtml(name)}</span>
                  </div>
                  <div class="ep-panel-line ep-panel-meta">
                    <span>${window.escapeHtml(facts)}</span>
                    ${current ? `<span class="ep-panel-now">${window.escapeHtml(tx('Playing', 'En cours'))}</span>` : ''}
                    ${ep.overview ? `<button type="button" class="ep-panel-more" aria-expanded="false" aria-controls="ep-panel-overview-${ep.episode_number}" hidden></button>` : ''}
                  </div>
                  ${ep.overview ? `<p class="ep-panel-overview" id="ep-panel-overview-${ep.episode_number}">${window.escapeHtml(ep.overview)}</p>` : ''}
                </div>
                <div class="ep-panel-ratings">
                  <span class="ep-panel-public" hidden></span>
                  <button type="button" class="my-rating-modal-btn ep-panel-rate"></button>
                </div>
                <div class="ep-panel-rate-host"></div>`;
            // the whole row plays, but for its own buttons
            row.addEventListener('click', (e) => {
                if (current || e.target.closest('.ep-panel-ratings, .ep-panel-rate-host, .ep-panel-more')) return;
                playEpisode(Number(season), ep.episode_number);
            });
            wireRating(row, { media_type: 'episode', id: m.tmdbId, season: Number(season), episode: ep.episode_number });
            wireMore(row);
            list.appendChild(row);
            rows.set(ep.episode_number, row);
            // the list's own scroll only: scrollIntoView would also scroll the video wrapper (the panel sits off its
            // right edge while closed) and leave the whole player shifted sideways after closing
            if (current) requestAnimationFrame(() => {
                list.scrollTop = Math.max(0, row.offsetTop - list.clientHeight / 2 + row.offsetHeight / 2);
            });
        }
        // "More" and the title's tooltip only where the text is really cut (known once laid out)
        requestAnimationFrame(() => rows.forEach((row) => {
            const name = row.querySelector('.ep-panel-name');
            if (name.scrollWidth > name.clientWidth) name.title = name.textContent;
            const text = row.querySelector('.ep-panel-overview');
            if (text) row.querySelector('.ep-panel-more').hidden = text.scrollHeight <= text.clientHeight + 1;
        }));
        const imdb = await window.publicSeasonRatings(m.tmdbId, season);
        if (token !== seasonToken) return;
        for (const [n, rating] of imdb) {
            const at = rows.get(n) && rows.get(n).querySelector('.ep-panel-public');
            if (!at) continue;
            at.innerHTML = `${window.icons.starFilled('', 'width:12px;height:12px;')}<span>${rating.toLocaleString(fr() ? 'fr-CA' : 'en-US', { minimumFractionDigits: 1 })}</span>`;
            at.title = tx('Public rating', 'Note du public');
            at.hidden = false;
        }
    }

    /** The viewer's own rating of the episode (js/ratings.js), apart from the series' own. */
    function wireRating(row, episode) {
        const btn = row.querySelector('.ep-panel-rate');
        if (!window.MyRatings) { btn.remove(); return; }
        const paint = () => {
            btn.innerHTML = window.MyRatings.buttonHtml(episode, { withText: true });
            btn.title = window.MyRatings.label(episode);
            btn.setAttribute('aria-label', btn.title);
        };
        paint();
        btn.addEventListener('click', () => window.MyRatings.togglePicker(row.querySelector('.ep-panel-rate-host'), episode,
            { onDone: () => { paint(); btn.focus(); } }));
    }

    function wireMore(row) {
        const btn = row.querySelector('.ep-panel-more');
        if (!btn) return;
        const paint = (open) => {
            row.classList.toggle('expanded', open);
            btn.setAttribute('aria-expanded', String(open));
            btn.textContent = open ? tx('Less', 'Moins') : tx('More', 'Plus');
        };
        paint(false);
        btn.addEventListener('click', () => paint(!row.classList.contains('expanded')));
    }

    /** Down to the control bar, whatever its height (it wraps on a narrow window). */
    function fitPanel() {
        const controls = el('custom-controls');
        if (controls) panel.style.bottom = shade.style.bottom = `${controls.offsetHeight}px`;
    }

    async function openPanel() {
        if (!isSeries()) return;
        const m = window.activeStreamingMedia;
        if (!panel) {
            panel = document.createElement('aside');
            panel.id = 'episodes-panel';
            panel.innerHTML = `
                <div class="ep-panel-head">
                  <select class="ep-panel-season" aria-label="${window.escapeHtml(tx('Season', 'Saison'))}"></select>
                  <button type="button" class="ep-panel-close" aria-label="${window.escapeHtml(tx('Close', 'Fermer'))}">${window.icons ? window.icons.close('', 'width:13px;height:13px;') : '×'}</button>
                </div>
                <div class="ep-panel-list"></div>`;
            panel.addEventListener('click', (e) => e.stopPropagation());
            panel.addEventListener('dblclick', (e) => e.stopPropagation());
            panel.querySelector('.ep-panel-close').onclick = closePanel;
            panel.querySelector('.ep-panel-season').onchange = (e) => renderPanelSeason(Number(e.target.value));
            shade = document.createElement('div');
            shade.id = 'episodes-shade';
            (vp.parentElement || document.body).append(shade, panel);
            const controls = el('custom-controls');
            if (controls && window.ResizeObserver) new ResizeObserver(fitPanel).observe(controls);
        }
        const seasons = await window.tvSeasonsOf(m.tmdbId);
        const sel = panel.querySelector('.ep-panel-season');
        sel.innerHTML = seasons.map(s => `<option value="${s.season_number}">${window.escapeHtml(s.name || `${tx('Season', 'Saison')} ${s.season_number}`)}</option>`).join('');
        sel.value = String(m.season);
        if (window.activeStreamingMedia !== m) return;   // closed or changed meanwhile
        fitPanel();
        panel.classList.add('open');
        document.body.classList.add('episodes-panel-open');
        if (vp.parentElement) vp.parentElement.scrollLeft = 0;
        panel.querySelector('.ep-panel-close').focus({ preventScroll: true });
        await renderPanelSeason(Number(m.season));
    }

    // ── Per episode: called by playStream once the stream is set ───────────────
    window.seriesControlsOnPlay = function () {
        hideCard();
        closePanel();
        const media = window.activeStreamingMedia;
        const series = isSeries();
        showNavButtons(series);
        const epBtn = el('btn-episodes');
        if (epBtn) epBtn.style.display = series ? '' : 'none';
        if (!series) { state = null; return; }
        state = {
            media, card: 'hidden', introDone: false, ended: false, countdown: null,
            next: window.tvAdjacentEpisode(media.tmdbId, media.season, media.episode, +1),
            prev: window.tvAdjacentEpisode(media.tmdbId, media.season, media.episode, -1),
        };
        state.next.then(n => { if (state && state.media === media) state.next = n; });
        state.prev.then(p => { if (state && state.media === media) state.prev = p; });
    };

    function onTime() {
        if (!state || !isSeries() || window.activeStreamingMedia !== state.media || !(vp.duration >= 60)) return;
        // skip the intro once, only when the episode starts at the beginning (a resume is left where it was)
        if (!state.introDone) {
            state.introDone = true;
            const { intro } = window.seriesSkipFor(state.media.tmdbId);
            if (intro > 0 && vp.currentTime < 5 && intro < vp.duration - 60) {
                vp.currentTime = intro;
                window.showToast(tx(`Intro skipped (${intro} s)`, `Intro passée (${intro} s)`), 'info');
            }
        }
        maybeShowCard();
        // 30 s before the end (the credits point when set): the next episode is resolved and its Moments read queued
        // (js/streaming/preload.js), so Play next opens it at once
        if (!state.preloaded && typeof window.preloadNextEpisode === 'function'
            && effectiveEnd() - vp.currentTime <= (window.PRELOAD_BEFORE_END_S || 30) && vp.currentTime < effectiveEnd()) {
            state.preloaded = true;
            const media = state.media;
            Promise.resolve(state.next).then((n) => { if (n && window.activeStreamingMedia === media) window.preloadNextEpisode(media, n); });
        }
        // the credits point counts as the end; so does the last second of the file: a debrid stream often stalls a
        // moment before its last frame and the player's own "ended" never comes (Play next then never started)
        const end = effectiveEnd();
        if (!state.ended && vp.currentTime >= Math.min(end, vp.duration - 1)) {
            console.log(`[up next] ${window.episodeLabel(state.media.season, state.media.episode)} reached its end (${Math.round(vp.currentTime)} / ${Math.round(vp.duration)} s)`);
            state.media.creditsDone = true;   // later saves (tick, close) keep it watched (player.js)
            window.electronAPI.markWatched({
                mediaType: 'tv', tmdbId: state.media.tmdbId, title: state.media.title, season: state.media.season,
                episode: state.media.episode, poster: state.media.poster, year: state.media.year,
            });
            vp.pause();
            window.upNextOnEnded();
        }
    }

    document.addEventListener('DOMContentLoaded', () => {
        vp = el('video-player');
        if (!vp) return;
        vp.addEventListener('timeupdate', onTime);
        // a stream that stops for good a few seconds short of its end (the last bytes never come): after 4 s without
        // progress there, the episode counts as ended and Up next takes over
        let stallTimer = null;
        vp.addEventListener('waiting', () => {
            clearTimeout(stallTimer);
            if (!state || state.ended || !(vp.duration >= 60) || vp.duration - vp.currentTime > 5) return;
            const at = vp.currentTime, media = state.media;
            stallTimer = setTimeout(() => {
                // (a viewer's pause is not a stall: a stalled video is still "playing", only waiting for data)
                if (!state || state.ended || state.media !== media || vp.paused || Math.abs(vp.currentTime - at) > 0.25) return;
                console.log(`[up next] ${window.episodeLabel(media.season, media.episode)} stalled ${Math.round(vp.duration - at)} s before its end: counting it as ended`);
                state.media.creditsDone = true;
                window.electronAPI.markWatched({ mediaType: 'tv', tmdbId: media.tmdbId, title: media.title, season: media.season,
                    episode: media.episode, poster: media.poster, year: media.year });
                window.upNextOnEnded();
            }, 4000);
        });
        vp.addEventListener('playing', () => clearTimeout(stallTimer));
        // seeking back before the card's point hides it again
        vp.addEventListener('seeked', () => {
            if (!state) return;
            if (effectiveEnd() - vp.currentTime > window.upNextSeconds() && state.card === 'shown' && !state.ended) {
                state.card = 'hidden';
                hideCard();
            }
            if (vp.currentTime < effectiveEnd()) state.ended = false;
        });
        wireNavButton('btn-prev', -1);
        wireNavButton('btn-next', +1);
        const epBtn = el('btn-episodes');
        if (epBtn) epBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            if (panelOpen()) closePanel(); else openPanel();
        });
    });
})();
