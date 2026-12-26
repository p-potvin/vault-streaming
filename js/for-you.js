// js/for-you.js — Discover's "For You": the rows the iOS app and the TV show ("Because you liked X", a director, an
// actor, "Popular now, picked for you", "Something different"), built by src/for-you.js from the taste sent here: this
// device's ratings, watch history and watchlist. Shown in place of the grid when the For You pill is the one picked.

(function (root) {
    'use strict';
    const key = (type, id) => `${type === 'tv' ? 'tv' : 'movie'}:${id}`;

    /**
     * The same reading of a taste as the iOS app and vault-tv (src/api/tasteInput.ts there): rated 7 or more is liked,
     * the higher the more; 4 or less disliked; a finished film, or a series with two episodes watched, liked once; the
     * watchlist a little. Titles with a name first: the first two name the "Because you liked" rows.
     */
    function tasteInput({ history = [], library = [], ratings = {} } = {}) {
        const names = new Map(), liked = new Map(), episodes = new Map(), seen = new Set(), disliked = [];
        const numeric = (id) => /^\d+$/.test(String(id));
        const like = (type, id, weight) => {
            const k = key(type, id);
            const cur = liked.get(k) || { mediaType: type, tmdbId: Number(id), weight: 0 };
            cur.weight = Math.min(3, cur.weight + weight);
            liked.set(k, cur);
        };
        for (const h of history) {
            if (!h || !numeric(h.tmdbId)) continue;
            const type = h.mediaType === 'tv' ? 'tv' : 'movie';
            const k = key(type, h.tmdbId);
            seen.add(k);
            if (h.title) names.set(k, h.title);
            if (type === 'tv') {
                const watched = episodes.get(k) || new Set();
                watched.add(`${h.season}x${h.episode}`);
                episodes.set(k, watched);
                if (watched.size === 2 && !liked.has(k)) like(type, h.tmdbId, 1);
            } else if (h.completed) like(type, h.tmdbId, 1);
        }
        for (const m of library) {
            const id = m && [m.id, m.tmdb_id].find(numeric);
            if (!id) continue;
            const type = m.media_type === 'tv' ? 'tv' : 'movie';
            if (m.title || m.name) names.set(key(type, id), m.title || m.name);
            like(type, id, 0.5);
        }
        for (const [k, score] of Object.entries(ratings || {})) {
            const m = /^(movie|tv):(\d+)$/.exec(k);
            if (!m || !Number.isFinite(score)) continue;
            seen.add(k);
            if (score >= 7) like(m[1], m[2], (score - 5) / 2.5);
            else if (score <= 4) { liked.delete(k); disliked.push({ mediaType: m[1], tmdbId: Number(m[2]), title: names.get(k) || '' }); }
        }
        const list = [...liked].map(([k, v]) => ({ ...v, title: names.get(k) || '' }))
            .sort((a, b) => (b.title ? 1 : 0) - (a.title ? 1 : 0) || b.weight - a.weight);
        return { liked: list, disliked, seen: [...seen] };
    }

    const api = { tasteInput };
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (!root) return;

    function cardOf(card) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'streaming-similar-card';
        const why = [...new Set((card.reasons || []).map((r) => r.value))].join(', ');
        btn.title = [card.year && card.year !== '—' ? `${card.title} (${card.year})` : card.title, why].filter(Boolean).join('\n');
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
        btn.addEventListener('click', () => root.showMediaDetails(card));
        return btn;
    }

    /** The rows for this device: { success, rows }. */
    async function load() {
        const settings = root.appSettings || {};
        const history = await root.electronAPI.getWatchHistory({ limit: 100000 }).catch(() => null);
        return root.electronAPI.forYouRows({ ...tasteInput({ history: (history && history.items) || [], library: settings.library || [],
            ratings: settings.myRatings || {} }), language: root.catalogLanguage() });
    }

    /** Puts the rows in Discover's grid; false when there are none to show. */
    function show(grid, rows) {
        const full = (rows || []).filter((r) => r && Array.isArray(r.items) && r.items.length);
        grid.replaceChildren(...full.map((r) => {
            const section = document.createElement('section');
            section.className = 'for-you-row';
            const heading = document.createElement('h2');
            heading.className = 'continue-watching-heading';
            heading.textContent = r.title;
            const track = document.createElement('div');
            track.className = 'for-you-track';
            track.append(...r.items.map(cardOf));
            section.append(heading, track);
            return section;
        }));
        return full.length > 0;
    }

    root.vwForYou = { load, show, tasteInput };
})(typeof window !== 'undefined' ? window : null);
