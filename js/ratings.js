// js/ratings.js — the user's own score for a title (0 to 10), shown beside the public one on every card, in the hover card and
// in the details modal. Stored in settings (appSettings.myRatings, "movie:<catalog id>" / "tv:<catalog id>" -> number),
// saved like the library. Its star is --vs-my-rating, never the accent the public rating's badge uses.
// An episode ({ media_type: 'episode', id: <the series' catalog id>, season, episode }) is rated apart from its series, in
// appSettings.myEpisodeRatings ("tv:<catalog id>:<season>:<episode>" -> number): myRatings also feeds the user state shared
// between the apps, which knows films and series only.

(function () {
    const MAX = 10;

    const isEpisode = (m) => !!m && m.media_type === 'episode';

    function keyOf(m) {
        if (!m || m.id == null) return null;
        if (isEpisode(m)) return m.season == null || m.episode == null ? null : `tv:${m.id}:${Number(m.season)}:${Number(m.episode)}`;
        return `${m.media_type === 'tv' ? 'tv' : 'movie'}:${m.id}`;
    }

    function store(m) {
        window.appSettings = window.appSettings || {};
        const name = isEpisode(m) ? 'myEpisodeRatings' : 'myRatings';
        const s = window.appSettings[name];
        if (!s || typeof s !== 'object' || Array.isArray(s)) window.appSettings[name] = {};
        return window.appSettings[name];
    }

    function get(m) {
        const k = keyOf(m);
        if (!k) return null;
        const v = store(m)[k];
        return Number.isInteger(v) && v >= 0 && v <= MAX ? v : null;
    }

    function star(size, fill) {
        return window.icons
            ? window.icons.star('', `width:${size}px;height:${size}px;vertical-align:middle;`, fill ? 'currentColor' : 'none', 'currentColor')
            : '★';
    }

    function label(m) {
        const v = get(m);
        return v == null ? tr('myRatingNone', 'Rate it') : `${tr('myRating', 'Your rating')}: ${v}/10`;
    }

    // The card's badge, the same shape as the public one beside it. Nothing when the title is not rated.
    function cardBadgeHtml(m) {
        const v = get(m);
        if (v == null) return '';
        return `<div class="my-rating-badge" title="${window.escapeHtml(label(m))}"><span>${star(10, true)}</span><span>${v}</span></div>`;
    }

    // Puts the badge on a card (after the public score, else first in the badge row) and marks the card so a new rating
    // updates it in place. Called by every card renderer, and again for each card of a title when its rating changes.
    function applyToCard(card, m) {
        const k = keyOf(m);
        if (!card || !k) return;
        card.setAttribute('data-rate-key', k);
        card._rateMovie = m;
        const old = card.querySelector('.my-rating-badge');
        if (old) old.remove();
        const html = cardBadgeHtml(m);
        if (!html) return;
        const row = card.querySelector('.card-badge-row');
        if (!row) return;
        const imdb = row.querySelector('.size-badge');
        if (imdb) imdb.insertAdjacentHTML('afterend', html);
        else row.insertAdjacentHTML('afterbegin', html);
    }

    const listeners = new Set();
    function onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }

    function set(m, score) {
        const k = keyOf(m);
        if (!k) return;
        const s = store(m);
        if (score == null) delete s[k];
        else s[k] = Math.max(0, Math.min(MAX, Math.round(score)));
        if (window.electronAPI && window.electronAPI.saveSettings) window.electronAPI.saveSettings(window.appSettings);
        document.querySelectorAll(`[data-rate-key="${k}"]`).forEach(card => applyToCard(card, card._rateMovie || m));
        listeners.forEach(fn => { try { fn(m, get(m)); } catch (e) { console.error('[ratings]', e); } });
        const v = get(m);
        if (window.showToast) window.showToast(v == null ? tr('myRatingCleared', 'Rating removed') : `${tr('myRating', 'Your rating')}: ${v}/10`, 'success');
    }

    // The 0-10 picker, put inside `host` (the hover card or the modal: a picker outside the hover card would close it
    // as the mouse leaves). A second call on the same host closes it. Clicks never reach the card or the modal.
    function togglePicker(host, m, { onDone } = {}) {
        if (!host) return;
        const open = host.querySelector(':scope > .my-rating-picker');
        if (open) { open.remove(); return; }
        const current = get(m);
        const picker = document.createElement('div');
        picker.className = 'my-rating-picker';
        picker.setAttribute('role', 'group');
        picker.setAttribute('aria-label', tr('myRating', 'Your rating'));
        let html = '';
        for (let i = 0; i <= MAX; i++) {
            html += `<button type="button" class="my-rating-pick${i === current ? ' active' : ''}" data-score="${i}" aria-pressed="${i === current}">${i}</button>`;
        }
        if (current != null) html += `<button type="button" class="my-rating-clear" title="${window.escapeHtml(tr('myRatingClear', 'Remove my rating'))}">✕</button>`;
        picker.innerHTML = html;
        const stop = (e) => { e.stopPropagation(); };
        picker.addEventListener('mousedown', stop);
        picker.addEventListener('pointerdown', stop);
        picker.addEventListener('click', (e) => {
            e.stopPropagation();
            e.preventDefault();
            const b = e.target.closest('button');
            if (!b) return;
            set(m, b.classList.contains('my-rating-clear') ? null : Number(b.dataset.score));
            picker.remove();
            if (onDone) onDone(get(m));
        });
        host.appendChild(picker);
    }

    // The rate button's face: the user's score, or an empty star when there is none.
    function buttonHtml(m, { withText = false } = {}) {
        const v = get(m);
        const text = withText ? `<span class="my-rating-btn-text">${v == null ? tr('myRatingNone', 'Rate it') : `${v}/10`}</span>` : (v == null ? '' : `<span>${v}</span>`);
        return `${star(withText ? 13 : 12, v != null)}${text}`;
    }

    window.MyRatings = { MAX, keyOf, get, set, label, cardBadgeHtml, applyToCard, togglePicker, buttonHtml, onChange };
})();
