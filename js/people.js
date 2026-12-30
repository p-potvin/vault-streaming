// js/people.js — people: the ones the viewer likes and follows (appSettings.people), the person page (photo, facts,
// biography, their whole body of work) and the People tab (search, following, liked, new titles from followed people).
// Data: src/people.js, from vault-raggae's cast catalog. Pages and Back: js/streaming/pages.js.

(function () {
    const esc = (s) => window.escapeHtml(String(s == null ? '' : s));
    const api = () => window.electronAPI || {};
    const lang = () => (typeof window.catalogLanguage === 'function' ? window.catalogLanguage() : 'en-US');
    const icon = (name, css = 'width:14px;height:14px;') => (window.icons && window.icons[name] ? window.icons[name]('', css) : '');
    const PLACEHOLDER = 'public/poster_placeholder.svg';

    /** The person's id as the cast catalog has it: "tmdb:N" (online catalog credits carry the bare number). */
    const idOf = (id) => (id == null || id === '' ? null : (/^\d+$/.test(String(id)) ? `tmdb:${id}` : String(id)));

    // ── liked and followed ─────────────────────────────────────────────────────
    function store() {
        window.appSettings = window.appSettings || {};
        if (!window.appSettings.people || typeof window.appSettings.people !== 'object') window.appSettings.people = {};
        return window.appSettings.people;
    }
    const entryOf = (id) => store()[idOf(id)] || null;

    /** Switch 'liked' or 'followed' for a person and save; returns the new state. */
    function toggle(person, what) {
        const id = idOf(person.id);
        if (!id) return false;
        const all = store();
        const cur = all[id] || {};
        const next = { ...cur, id, name: person.name, photo: person.photo || cur.photo || null, department: person.department || cur.department || null,
            [what]: !cur[what], at: { ...(cur.at || {}), [what]: new Date().toISOString() } };
        if (next.liked || next.followed) all[id] = next; else delete all[id];
        api().saveSettings(window.appSettings);
        const on = !!next[what];
        const messages = {
            liked: on ? tr('personLiked', 'Added to the people you like') : tr('personUnliked', 'Removed from the people you like'),
            followed: on ? tr('personFollowed', 'Following. Their new titles show in People') : tr('personUnfollowed', 'No longer following'),
        };
        window.showToast(messages[what], 'success');
        document.dispatchEvent(new CustomEvent('vw-people-changed', { detail: { id } }));
        return on;
    }

    const listOf = (what) => Object.values(store()).filter(p => p && p[what])
        .sort((a, b) => String((b.at || {})[what] || '').localeCompare(String((a.at || {})[what] || '')));

    // ── pieces shared with the title page ──────────────────────────────────────
    /** What someone is known for, in the viewer's language (online catalog department names). */
    function departmentLabel(dep) {
        const map = {
            Acting: ['depActing', 'Acting'], Directing: ['depDirecting', 'Directing'], Writing: ['depWriting', 'Writing'],
            Production: ['depProduction', 'Production'], Sound: ['depSound', 'Music & sound'], Camera: ['depCamera', 'Camera'],
            Editing: ['depEditing', 'Editing'], Art: ['depArt', 'Art'], 'Costume & Make-Up': ['depCostume', 'Costume & make-up'],
            'Visual Effects': ['depVfx', 'Visual effects'], Crew: ['depCrew', 'Crew'], Lighting: ['depLighting', 'Lighting'],
        };
        const m = map[dep];
        return m ? tr(m[0], m[1]) : (dep || '');
    }

    function photoHtml(p) {
        const initials = String(p.name || '?').split(/\s+/).filter(Boolean).map(w => w[0]).slice(0, 2).join('').toUpperCase();
        return `<span class="person-photo"><span class="person-initials" aria-hidden="true">${esc(initials)}</span>${p.photo
            ? `<img alt="" loading="lazy" src="${esc(window.vwImage(p.photo))}" onerror="this.remove()">` : ''}</span>`;
    }

    /** A person as a card that opens their page; `sub` is the line under the name (a character, a department). */
    function personCard(p, sub) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'person-card';
        const saved = entryOf(p.id);
        b.innerHTML = `${photoHtml(p)}<span class="person-card-name">${esc(p.name)}</span>${sub ? `<span class="person-card-sub">${esc(sub)}</span>` : ''}${
            saved ? `<span class="person-card-marks">${saved.liked ? icon('heart', 'width:12px;height:12px;fill:currentColor;') : ''}${saved.followed ? icon('checkmark', 'width:12px;height:12px;') : ''}</span>` : ''}`;
        b.title = sub ? `${p.name} · ${sub}` : p.name;
        b.addEventListener('click', () => open(p));
        return b;
    }

    /** A title as a poster card that opens its page; `sub` says what the person did there. With `person`, a series card
     *  also has the button to the episodes they were in (js/person-episodes.js). */
    function workCard(w, sub, person) {
        const { roles, people, ...movie } = w;   // the card alone: it may end up in the watchlist
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'work-card';
        const saved = ((window.appSettings || {}).library || []).some(m => m.id === movie.id && m.media_type === movie.media_type);
        const rated = movie.rating && movie.rating !== '—';
        const year = movie.year && movie.year !== '—' ? movie.year : tr('workUndated', 'Announced');
        b.innerHTML = `<span class="work-poster thumbnail-container"><img alt="" loading="lazy" src="${esc(movie.poster || PLACEHOLDER)}" onerror="this.onerror=null;this.src='${PLACEHOLDER}'">${
            rated ? `<span class="work-rating">${window.icons.starFilled('', 'width:12px;height:12px;')} ${esc(movie.rating)}</span>` : ''}${
            saved ? `<span class="work-saved" title="${esc(tr('inWatchlist', 'In your watchlist'))}">${icon('checkmark', 'width:11px;height:11px;')}</span>` : ''}</span>
            <span class="work-title">${esc(movie.title)}</span>
            <span class="work-meta">${esc(year)} · ${esc(movie.media_type === 'tv' ? tr('kindSeries', 'Series') : tr('kindMovie', 'Movie'))}</span>
            ${sub ? `<span class="work-sub">${esc(sub)}</span>` : ''}`;
        b.title = sub ? `${movie.title} · ${sub}` : movie.title;
        if (typeof window.applyWatchStatusCues === 'function') window.applyWatchStatusCues(b, movie);
        b.addEventListener('click', () => window.showMediaDetails(movie));
        if (!person || w.media_type !== 'tv') return b;
        const cell = document.createElement('div');
        cell.className = 'work-cell';
        const count = Math.max(0, ...w.roles.map(r => r.episodes || 0));
        const eps = document.createElement('button');
        eps.type = 'button';
        eps.className = 'work-episodes';
        eps.innerHTML = `${icon('episodes', 'width:14px;height:14px;')}<span>${count || ''}</span>`;
        eps.title = tr('personEpisodesOf', 'Episodes of {title} with {name}').replace('{title}', movie.title).replace('{name}', person.name);
        eps.setAttribute('aria-label', eps.title);
        eps.addEventListener('click', () => showEpisodes(person, w));
        cell.append(b, eps);
        return cell;
    }

    /** The episodes window: every series of the person on screen, `w` picked first. */
    function showEpisodes(person, w) {
        const series = view.works.filter(x => x.media_type === 'tv')
            .map(({ roles, people, ...movie }) => ({ movie, episodes: Math.max(0, ...roles.map(r => r.episodes || 0)), detail: detailOf({ media_type: 'tv', roles: roles.map(r => ({ ...r, episodes: 0 })) }, 'all') }));
        window.showPersonEpisodes({ person, series, first: w ? w.id : null });
    }

    // ── the person page ────────────────────────────────────────────────────────
    const ROLES = [
        ['acting', 'roleActing', 'Acting'], ['directing', 'roleDirecting', 'Directing'], ['creating', 'roleCreating', 'Creator'],
        ['writing', 'roleWriting', 'Writing'], ['producing', 'roleProducing', 'Producing'], ['music', 'roleMusic', 'Music'],
        ['camera', 'roleCamera', 'Cinematography'], ['editing', 'roleEditing', 'Editing'], ['self', 'roleSelf', 'As themselves'],
        ['crew', 'roleCrew', 'Other crew'],
    ];
    const roleLabel = (role) => { const r = ROLES.find(x => x[0] === role); return r ? tr(r[1], r[2]) : role; };
    const PAGE_STEP = 90;
    const answers = new Map();   // person id|language -> the answer, for the session
    let view = null;             // the page on screen: { person, works, role, kind, sort, shown }

    function pageEl() {
        let page = document.getElementById('person-page');
        if (page) return page;
        page = document.createElement('section');
        page.id = 'person-page';
        page.className = 'vw-page';
        page.setAttribute('role', 'dialog');
        page.tabIndex = -1;
        page.style.display = 'none';
        document.body.appendChild(page);
        return page;
    }

    const headerHtml = (title) => `<div class="modal-header-bar vw-page-bar">
        <button type="button" class="vw-page-back" data-page-action="back">${icon('chevronLeft')}<span>${esc(tr('pageBack', 'Back'))}</span></button>
        <span class="vw-page-bar-title">${esc(title)}</span>
        <button type="button" class="modal-close-btn" data-page-action="close" aria-label="${esc(tr('tipClose', 'Close'))}" title="${esc(tr('tipClose', 'Close'))}">${icon('close')}</button></div>`;

    function open(p) {
        const id = idOf(p.id);
        const person = { ...p, id };
        window.vwPages.push({ kind: 'person', key: `person:${id || p.name}`, data: person });
        render(person);
    }

    async function render(p) {
        const page = pageEl();
        const key = `person:${p.id || p.name}`;
        page.setAttribute('aria-label', p.name || '');
        const cacheKey = `${p.id || p.name}|${lang()}`;
        let res = answers.get(cacheKey);
        if (!res) {
            page.innerHTML = `${headerHtml(p.name)}<div class="person-hero">${photoHtml(p)}<div class="person-hero-text"><h1>${esc(p.name)}</h1>
                <div class="person-wait"><span class="spinner"></span>${esc(tr('personLoading', 'Loading their work…'))}</div></div></div>`;
            try {
                res = await api().peoplePerson({ id: p.id, name: p.name, language: lang() });
            } catch (e) {
                res = { success: false, error: e.message };
            }
            if (res && res.success) {
                answers.set(cacheKey, res);
                if (answers.size > 40) answers.delete(answers.keys().next().value);
            }
            if (page.dataset.pageKey !== key) return;   // another person was opened meanwhile
        }
        if (typeof window.refreshWatchStatusMap === 'function') await window.refreshWatchStatusMap();
        if (page.dataset.pageKey !== key) return;
        if (!res || !res.success) {
            const wait = page.querySelector('.person-wait');
            if (wait) wait.textContent = res && res.error === 'person not found'
                ? tr('personUnknown', 'The catalog does not know this person yet.')
                : tr('personFailed', 'The catalog did not answer. Try again in a moment.');
            return;
        }
        const counts = {};
        for (const w of res.works) for (const r of new Set(w.roles.map(x => x.role))) counts[r] = (counts[r] || 0) + 1;
        view = { person: res.person, works: res.works, counts, role: 'all', kind: 'all', sort: 'new', shown: PAGE_STEP };
        paint(page);
    }

    function day(iso) {
        if (!iso) return '';
        const d = new Date(`${String(iso).slice(0, 10)}T12:00:00`);
        return Number.isNaN(d.getTime()) ? String(iso) : d.toLocaleDateString(window.currentLang === 'fr' ? 'fr-CA' : 'en-CA', { day: 'numeric', month: 'long', year: 'numeric' });
    }

    function ageOn(birth, end) {
        const b = new Date(`${birth}T12:00:00`), e = end ? new Date(`${end}T12:00:00`) : new Date();
        const years = e.getFullYear() - b.getFullYear() - (e.getMonth() < b.getMonth() || (e.getMonth() === b.getMonth() && e.getDate() < b.getDate()) ? 1 : 0);
        return years >= 0 && years < 130 ? years : null;
    }

    function factsHtml(p) {
        const facts = [];
        const born = p.birthday ? day(p.birthday) : (p.birthYear || '');
        if (born) {
            const age = p.birthday && !p.deathday && !p.deathYear ? ageOn(p.birthday) : null;
            facts.push([tr('personBorn', 'Born'), `${born}${age != null ? ` (${tr('personAge', '{n} years old').replace('{n}', age)})` : ''}`]);
        }
        const died = p.deathday ? day(p.deathday) : (p.deathYear || '');
        if (died) {
            const age = p.birthday && p.deathday ? ageOn(p.birthday, p.deathday) : null;
            facts.push([tr('personDied', 'Died'), `${died}${age != null ? ` (${tr('personAge', '{n} years old').replace('{n}', age)})` : ''}`]);
        }
        if (p.placeOfBirth) facts.push([tr('personFrom', 'Birthplace'), p.placeOfBirth]);
        return facts.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('');
    }

    function paint(page) {
        const { person: p, works, counts } = view;
        const known = [...works].filter(w => w.roles.some(r => r.role !== 'self')).sort((a, b) => (b.votes || 0) - (a.votes || 0)).slice(0, 12);
        const jobs = ROLES.filter(([r]) => counts[r] && r !== 'self' && r !== 'crew').sort((a, b) => counts[b[0]] - counts[a[0]]).slice(0, 4);
        page.innerHTML = `${headerHtml(p.name)}
            <div class="person-hero">
              ${photoHtml(p)}
              <div class="person-hero-text">
                <h1>${esc(p.name)}</h1>
                <div class="person-jobs">${(jobs.length ? jobs.map(([, k, en]) => tr(k, en)) : [departmentLabel(p.department)]).filter(Boolean).map(j => `<span>${esc(j)}</span>`).join('')}</div>
                <div class="person-actions">
                  <button type="button" class="person-action" data-what="liked"></button>
                  <button type="button" class="person-action" data-what="followed"></button>
                  ${works.some(w => w.media_type === 'tv') ? `<button type="button" class="person-episodes-open">${icon('episodes', 'width:16px;height:16px;')}<span>${esc(tr('episodesHeading', 'Episodes'))}</span></button>` : ''}
                  ${p.imdbId ? `<button type="button" class="person-link" data-url="https://www.imdb.com/name/${esc(p.imdbId)}/">IMDb</button>` : ''}
                  ${p.tmdbId ? `<button type="button" class="person-link" data-url="https://www.themoviedb.org/person/${esc(p.tmdbId)}">Catalog page</button>` : ''}
                </div>
                <dl class="person-facts">${factsHtml(p)}</dl>
                ${p.biography ? `<div class="person-bio clamped"></div><button type="button" class="vw-more" data-more="bio" hidden>${esc(tr('readMore', 'Read more'))}</button>` : ''}
              </div>
            </div>
            <section class="vw-section" ${known.length < 4 ? 'hidden' : ''}><h2>${esc(tr('personKnownFor', 'Known for'))}</h2><div class="work-rail"></div></section>
            <section class="vw-section">
              <h2>${esc(tr('personAllWork', 'All their work'))} <span class="vw-count"></span></h2>
              <div class="work-filters">
                <div class="work-roles" role="group" aria-label="${esc(tr('personRoleFilter', 'What they did'))}"></div>
                <div class="work-selects">
                  <select data-pick="kind" aria-label="${esc(tr('personKindFilter', 'Movies or series'))}">
                    <option value="all">${esc(tr('kindBoth', 'Movies and series'))}</option><option value="movie">${esc(tr('kindMovies', 'Movies'))}</option><option value="tv">${esc(tr('kindSeriesAll', 'Series'))}</option>
                  </select>
                  <select data-pick="sort" aria-label="${esc(tr('personSort', 'Order'))}">
                    <option value="new">${esc(tr('sortNewest', 'Newest first'))}</option><option value="old">${esc(tr('sortOldest', 'Oldest first'))}</option>
                    <option value="known">${esc(tr('sortKnown', 'Best known'))}</option><option value="rated">${esc(tr('sortRated', 'Best rated'))}</option>
                  </select>
                </div>
              </div>
              <div class="work-grid"></div>
              <button type="button" class="vw-more" data-more="works" hidden>${esc(tr('showMore', 'Show more'))}</button>
            </section>`;

        const rail = page.querySelector('.work-rail');
        for (const w of known) rail.append(workCard(w, detailOf(w, 'all'), p));

        const bio = page.querySelector('.person-bio');
        if (bio) {
            bio.textContent = p.biography.replace(/\s*\n\s*/g, '\n');   // one line break between paragraphs
            const more = page.querySelector('[data-more="bio"]');
            more.hidden = bio.scrollHeight <= bio.clientHeight + 4;
            more.onclick = () => {
                const closed = bio.classList.toggle('clamped');
                more.textContent = closed ? tr('readMore', 'Read more') : tr('readLess', 'Read less');
            };
        }
        page.querySelectorAll('.person-action').forEach(b => { b.onclick = () => { toggle(p, b.dataset.what); paintActions(page, p); }; });
        paintActions(page, p);
        const episodes = page.querySelector('.person-episodes-open');
        if (episodes) episodes.onclick = () => showEpisodes(p, null);
        page.querySelectorAll('.person-link').forEach(b => { b.onclick = () => api().openExternalURL && api().openExternalURL(b.dataset.url); });

        const roles = page.querySelector('.work-roles');
        const pills = [['all', tr('roleAll', 'All'), works.length], ...ROLES.filter(([r]) => counts[r]).map(([r]) => [r, roleLabel(r), counts[r]])];
        for (const [r, label, n] of pills) {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'vw-pill';
            b.dataset.role = r;
            b.innerHTML = `${esc(label)} <span>${n}</span>`;
            b.onclick = () => { view.role = r; view.shown = PAGE_STEP; paintWorks(page); };
            roles.append(b);
        }
        page.querySelectorAll('[data-pick]').forEach(s => { s.onchange = () => { view[s.dataset.pick] = s.value; view.shown = PAGE_STEP; paintWorks(page); }; });
        page.querySelector('[data-more="works"]').onclick = () => { view.shown += PAGE_STEP; paintWorks(page); };
        paintWorks(page);
    }

    function paintActions(page, p) {
        const saved = entryOf(p.id) || {};
        page.querySelectorAll('.person-action').forEach(b => {
            const on = !!saved[b.dataset.what];
            b.classList.toggle('on', on);
            b.setAttribute('aria-pressed', String(on));
            b.innerHTML = b.dataset.what === 'liked'
                ? `${icon('heart', `width:15px;height:15px;${on ? 'fill:currentColor;' : ''}`)}<span>${esc(on ? tr('personLikedOn', 'Liked') : tr('personLike', 'Like'))}</span>`
                : `${icon(on ? 'checkmark' : 'plus', 'width:14px;height:14px;')}<span>${esc(on ? tr('personFollowingOn', 'Following') : tr('personFollow', 'Follow'))}</span>`;
        });
    }

    /** "Lady Bird: Director, Writer" → the line under a title: characters and jobs, of one role or of all. */
    function detailOf(w, role) {
        const rows = role === 'all' ? w.roles : w.roles.filter(r => r.role === role);
        const words = [...new Set(rows.map(r => r.detail || roleLabel(r.role)))];
        const episodes = Math.max(0, ...rows.map(r => r.episodes || 0));
        const line = words.slice(0, 3).join(', ');
        return episodes > 0 && w.media_type === 'tv' ? `${line} · ${episodes} ${tr('episodesShort', 'ep.')}` : line;
    }

    function paintWorks(page) {
        const { works, role, kind, sort, shown } = view;
        page.querySelectorAll('.work-roles .vw-pill').forEach(b => {
            b.classList.toggle('active', b.dataset.role === role);
            b.setAttribute('aria-pressed', String(b.dataset.role === role));
        });
        let list = works.filter(w => (role === 'all' || w.roles.some(r => r.role === role)) && (kind === 'all' || w.media_type === kind));
        const year = (w) => Number(w.year) || 0;
        // a rating from a handful of votes says little: those go after the others
        const score = (w) => ((w.votes || 0) >= 200 ? 100 : 0) + (Number(w.rating) || 0);
        if (sort === 'old') list = [...list].sort((a, b) => (year(a) || 9999) - (year(b) || 9999));
        else if (sort === 'known') list = [...list].sort((a, b) => (b.votes || 0) - (a.votes || 0));
        else if (sort === 'rated') list = [...list].sort((a, b) => score(b) - score(a));
        page.querySelector('.vw-count').textContent = String(list.length);
        const grid = page.querySelector('.work-grid');
        grid.innerHTML = '';
        if (!list.length) grid.innerHTML = `<p class="vw-none">${esc(tr('personNoWork', 'Nothing here with these filters.'))}</p>`;
        for (const w of list.slice(0, shown)) grid.append(workCard(w, detailOf(w, role), view.person));
        page.querySelector('[data-more="works"]').hidden = list.length <= shown;
    }

    window.vwPages.register('person', { element: pageEl, render: (entry) => render(entry.data) });

    // ── the People tab ─────────────────────────────────────────────────────────
    const DEPARTMENTS = [
        ['all', 'peopleAll', 'Everyone', () => true], ['actors', 'peopleActors', 'Actors', p => p.department === 'Acting'],
        ['directors', 'peopleDirectors', 'Directors', p => p.department === 'Directing'], ['writers', 'peopleWriters', 'Writers', p => p.department === 'Writing'],
        ['others', 'peopleOthers', 'Other', p => !['Acting', 'Directing', 'Writing'].includes(p.department)],
    ];
    let tab = { query: '', dep: 'all', found: null, failed: false };
    let searchToken = 0, newsToken = 0, suggestToken = 0, typing = null;

    window.renderPeopleTab = function () {
        const root = document.getElementById('people-grid');
        if (!root) return;
        if (!root.querySelector('.people-search')) {
            root.innerHTML = `<div class="people-top">
                <label class="people-search">${icon('search', 'width:16px;height:16px;')}<input type="search" id="people-search-input" autocomplete="off" spellcheck="false"></label>
                <div class="people-deps" role="group"></div></div>
                <div class="people-body"></div>`;
            const input = root.querySelector('input');
            input.addEventListener('input', () => { clearTimeout(typing); typing = setTimeout(() => search(input.value), 300); });
            input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { clearTimeout(typing); search(input.value); } });
        }
        const input = root.querySelector('input');
        input.placeholder = tr('peopleSearchPlaceholder', 'Find an actor, a director, a writer…');
        input.setAttribute('aria-label', input.placeholder);
        const deps = root.querySelector('.people-deps');
        deps.innerHTML = '';
        for (const [key, k, en] of DEPARTMENTS) {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = `vw-pill${tab.dep === key ? ' active' : ''}`;
            b.setAttribute('aria-pressed', String(tab.dep === key));
            b.textContent = tr(k, en);
            b.onclick = () => { tab.dep = key; window.renderPeopleTab(); };
            deps.append(b);
        }
        if (tab.query) paintFound(root.querySelector('.people-body')); else paintHome(root.querySelector('.people-body'));
    };

    async function search(text) {
        const query = String(text || '').trim();
        if (query === tab.query && tab.found) return;
        const token = ++searchToken;
        tab = { ...tab, query, found: null, failed: false };
        window.renderPeopleTab();
        if (!query) return;
        let res = null;
        try { res = await api().peopleSearch({ query, limit: 60 }); } catch (_) { /* shown below */ }
        if (token !== searchToken) return;
        tab.failed = !res || !res.success;
        tab.found = (res && res.people) || [];
        window.renderPeopleTab();
    }

    const byDepartment = (list) => { const d = DEPARTMENTS.find(x => x[0] === tab.dep); return list.filter(d[3]); };
    const subOf = (p) => [departmentLabel(p.department), p.titles ? tr('peopleTitles', '{n} titles').replace('{n}', p.titles) : ''].filter(Boolean).join(' · ');

    function section(title, cls) {
        const s = document.createElement('section');
        s.className = 'vw-section';
        s.innerHTML = `<h2>${esc(title)}</h2><div class="${cls}"></div>`;
        return s;
    }

    function paintFound(body) {
        body.innerHTML = '';
        if (!tab.found) { body.innerHTML = `<div class="person-wait"><span class="spinner"></span>${esc(tr('peopleSearching', 'Searching…'))}</div>`; return; }
        const list = byDepartment(tab.found);
        if (!list.length) {
            body.innerHTML = `<p class="vw-none">${esc(tab.failed ? tr('personFailed', 'The catalog did not answer. Try again in a moment.') : tr('peopleNobody', 'Nobody found with this name.'))}</p>`;
            return;
        }
        const grid = document.createElement('div');
        grid.className = 'person-grid';
        for (const p of list) grid.append(personCard(p, subOf(p)));
        body.append(grid);
    }

    function paintHome(body) {
        body.innerHTML = '';
        const followedAll = listOf('followed');
        const followed = byDepartment(followedAll);
        const liked = byDepartment(listOf('liked'));
        if (followedAll.length) {
            const news = section(tr('peopleNews', 'New from people you follow'), 'work-rail');
            news.hidden = true;
            body.append(news);
            loadNews(news, followed);
        }
        for (const [list, key, en] of [[followed, 'peopleFollowing', 'Following'], [liked, 'peopleLiked', 'Liked']]) {
            if (!list.length) continue;
            const s = section(tr(key, en), 'person-grid');
            for (const p of list) s.lastElementChild.append(personCard(p, departmentLabel(p.department)));
            body.append(s);
        }
        if (!followedAll.length) {
            const hint = document.createElement('p');
            hint.className = 'people-hint';
            hint.textContent = tr('peopleHint', 'Search a name, or open any title and pick someone from its cast. Follow people to see their new titles here.');
            body.prepend(hint);
        }
        if (followedAll.length < 6) loadSuggestions(body);
    }

    async function loadNews(node, followed) {
        const token = ++newsToken;
        let res = null;
        try { res = await api().peopleFollowedNews({ ids: followed.map(p => p.id), language: lang() }); } catch (_) { return; }
        if (token !== newsToken || !res || !res.success || !res.titles.length) return;
        for (const w of res.titles) node.lastElementChild.append(workCard(w, w.people.map(p => `${p.name} (${roleLabel(p.role).toLowerCase()})`).slice(0, 2).join(', ')));
        node.hidden = false;
    }

    /** Someone to start from: the leads and directors of the last titles saved in the watchlist. */
    async function loadSuggestions(body) {
        const token = ++suggestToken;
        const recent = ((window.appSettings || {}).library || []).filter(m => m && m.id && (m.media_type === 'tv' || m.media_type === 'movie')).slice(-6).reverse();
        if (!recent.length || !api().peopleTitle) return;
        const all = await Promise.all(recent.map(m => api().peopleTitle({ catalogId: m.catalog_id || null, mediaType: m.media_type, tmdbId: m.id, imdbId: m.imdb_id || null }).catch(() => null)));
        if (token !== suggestToken || !body.isConnected || tab.query) return;
        const seen = new Set(Object.keys(store()));
        const people = [];
        all.forEach((r, i) => {
            if (!r || !r.success) return;
            const lead = r.cast.slice(0, 3).map(p => ({ ...p, department: 'Acting' }));
            // a series has many directors: the one with the most episodes
            const made = r.crew.filter(c => c.role === 'directing' || c.role === 'creating').sort((a, b) => (b.episodes || 0) - (a.episodes || 0)).slice(0, 1).map(p => ({ ...p, department: 'Directing' }));
            for (const p of [...made, ...lead]) if (!seen.has(p.id)) { seen.add(p.id); people.push({ ...p, from: recent[i].title }); }
        });
        const list = byDepartment(people);
        if (!list.length) return;
        const s = section(tr('peopleFromWatchlist', 'From your watchlist'), 'person-grid');
        for (const p of list) s.lastElementChild.append(personCard(p, p.from));
        body.append(s);
    }

    // a like or follow made on a page shows on the tab under it
    document.addEventListener('vw-people-changed', () => {
        if (window.currentStreamingSubtab === 'people' && !tab.query) window.renderPeopleTab();
    });

    window.vwPeople = { open, card: personCard, workCard, roleLabel, departmentLabel, entryOf, toggle, idOf, headerHtml };
})();
