// js/for-you.js — For You, the front page's first rows, as in the iOS app and on the TV ("Because you liked X", a director,
// an actor, "Popular now, picked for you", "Something different"), built by src/for-you.js from the taste sent here: this
// device's ratings, watch history and watchlist. Each row is a shelf (js/shelf.js) of the same cards as the grid under
// them (window.catalogCard, js/catalog.js); a person named in a heading opens their page.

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

    /** The rows for this device: { success, rows }. */
    async function load() {
        const settings = root.appSettings || {};
        const history = await root.electronAPI.getWatchHistory({ limit: 100000 }).catch(() => null);
        return root.electronAPI.forYouRows({ ...tasteInput({ history: (history && history.items) || [], library: settings.library || [],
            ratings: settings.myRatings || {} }), language: root.catalogLanguage() });
    }

    const MIN_ITEMS = 4;   // a row of one kind alone may be left with too few

    /** The rows of one kind ('movie', 'tv'), or as they are ('all'). */
    function ofKind(rows, kind) {
        const full = (rows || []).filter((r) => r && Array.isArray(r.items) && r.items.length);
        if (kind !== 'movie' && kind !== 'tv') return full;
        return full.map((r) => ({ ...r, items: r.items.filter((c) => (c.media_type === 'tv' ? 'tv' : 'movie') === kind) }))
            .filter((r) => r.items.length >= MIN_ITEMS);
    }

    /** A row's heading; what it is about (`about`: a person, or the title liked) is a button to its page. */
    function headingOf(row) {
        const h = document.createElement('h2');
        h.className = 'shelf-heading';
        const about = row.about;
        const at = about && about.name ? row.title.indexOf(about.name) : -1;
        if (at < 0) { h.textContent = row.title; return h; }
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'shelf-name';
        b.textContent = about.name;
        b.title = about.kind === 'person' ? tr('openPerson', 'Open their page') : tr('moreDetails', 'More details');
        b.addEventListener('click', () => {
            if (about.kind === 'person') root.vwPeople.open({ id: about.id, name: about.name });
            else {
                const { kind, name, ...card } = about;
                root.showMediaDetails({ ...card, title: name });
            }
        });
        h.append(row.title.slice(0, at), b, row.title.slice(at + about.name.length));
        return h;
    }

    function rowOf(row) {
        const section = document.createElement('section');
        section.className = 'for-you-row';
        const shelf = root.vwShelf.make();
        section.append(headingOf(row), shelf.root);
        shelf.set(row.items.map(root.catalogCard));
        return section;
    }

    /** The places the rows will take, while they are being built (the first time only: it can take some seconds). */
    function placeholder() {
        const section = document.createElement('section');
        section.className = 'for-you-row is-loading';
        section.setAttribute('aria-hidden', 'true');
        const h = document.createElement('h2');
        h.className = 'shelf-heading';
        h.textContent = tr('providerForYou', 'For you');
        const track = document.createElement('div');
        track.className = 'shelf-track';
        for (let i = 0; i < 12; i++) track.append(Object.assign(document.createElement('div'), { className: 'shelf-blank' }));
        section.append(h, track);
        return section;
    }

    let token = 0;
    let last = null;      // the last rows, shown at once when the front page comes back
    let drawn = '';       // what is on screen: drawn again only when it changed

    function draw(box, rows, kind) {
        const shown = ofKind(rows, kind);
        const key = JSON.stringify([kind, root.currentLang, shown.map((r) => [r.title, r.items.map((c) => c.id)])]);
        if (key !== drawn) {
            drawn = key;
            box.replaceChildren(...shown.map(rowOf));
        }
        box.style.display = shown.length ? '' : 'none';
    }

    /** Shows the rows for a kind ('all', 'movie', 'tv'), or hides them (null: Discover is showing something else). */
    async function render(kind) {
        const box = document.getElementById('for-you');
        if (!box) return;
        const mine = ++token;
        if (!kind) { box.style.display = 'none'; return; }
        if (last) draw(box, last, kind);
        else { drawn = ''; box.replaceChildren(placeholder()); box.style.display = ''; }
        const answer = await load().catch((e) => { console.warn('[for you]', e); return null; });
        if (answer && answer.success) last = answer.rows;
        if (mine !== token) return;
        if (typeof root.refreshWatchStatusMap === 'function') await root.refreshWatchStatusMap();
        if (mine !== token) return;
        draw(box, last || [], kind);
    }

    root.vwForYou = { load, render, tasteInput };
})(typeof window !== 'undefined' ? window : null);
