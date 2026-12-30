// js/person-episodes.js — the episodes a person was in, in a window over their page (js/people.js opens it): their series
// on the left (a list to pick from on a phone), the episodes of the picked one on the right, by season. Data: src/people.js
// (personEpisodes); a season they are in the main cast of is listed from the season itself (js/player/episodes.js).

(function () {
    const esc = (s) => window.escapeHtml(String(s ?? ''));
    const tr = (k, en) => window.tr(k, en);
    const icon = (name, style = 'width:16px;height:16px;') => (window.icons && window.icons[name] ? window.icons[name]('', style) : '');
    const lang = () => window.catalogLanguage();
    const answers = new Map();   // "person|series|language" -> the answer, for the session
    let box = null;              // the window on screen
    let from = null;             // what had the focus before it
    let token = 0;

    function close() {
        if (!box) return;
        token++;
        box.remove();
        box = null;
        if (from && from.isConnected) from.focus({ preventScroll: true });
        from = null;
    }

    window.showPersonEpisodes = function ({ person, series, first }) {
        close();
        if (!series.length) return;
        from = document.activeElement;
        box = document.createElement('div');
        box.className = 'pe-backdrop';
        const heading = tr('personEpisodesTitle', 'Episodes with {name}').replace('{name}', person.name);
        box.innerHTML = `<div class="pe-box" role="dialog" aria-modal="true" aria-label="${esc(heading)}">
            <div class="pe-head"><h2>${esc(heading)}</h2>
              <button type="button" class="modal-close-btn" aria-label="${esc(tr('tipClose', 'Close'))}" title="${esc(tr('tipClose', 'Close'))}">${icon('close')}</button></div>
            <select class="pe-pick" aria-label="${esc(tr('personEpisodesPick', 'Series'))}"></select>
            <div class="pe-body"><nav class="pe-series" aria-label="${esc(tr('personEpisodesPick', 'Series'))}"></nav><div class="pe-list" tabindex="-1"></div></div></div>`;
        const nav = box.querySelector('.pe-series');
        const pick = box.querySelector('.pe-pick');
        const select = (i) => {
            nav.querySelectorAll('.pe-one').forEach((b, n) => {
                b.classList.toggle('active', n === i);
                b.setAttribute('aria-current', String(n === i));
            });
            pick.value = String(i);
            show(person, series[i]);
        };
        series.forEach((s, i) => {
            const m = s.movie;
            const count = s.episodes ? `${s.episodes} ${tr('episodesShort', 'ep.')}` : '';
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'pe-one';
            b.innerHTML = `<img alt="" loading="lazy" src="${esc(m.poster || '')}" onerror="this.style.visibility='hidden'"><span><b>${esc(m.title)}</b><small>${esc([m.year !== '—' ? m.year : '', count].filter(Boolean).join(' · '))}</small></span>`;
            b.onclick = () => select(i);
            nav.append(b);
            pick.add(new Option([m.title, count].filter(Boolean).join(' · '), String(i)));
        });
        pick.onchange = () => select(Number(pick.value));
        box.querySelector('.modal-close-btn').onclick = close;
        box.addEventListener('mousedown', (e) => { if (e.target === box) close(); });
        document.body.append(box);
        const start = Math.max(0, series.findIndex(s => s.movie.id === first));
        select(start);
        const active = nav.children[start];
        active.scrollIntoView({ block: 'nearest' });
        box.querySelector('.modal-close-btn').focus({ preventScroll: true });
    };

    async function show(person, one) {
        const mine = ++token;
        const list = box.querySelector('.pe-list');
        list.scrollTop = 0;
        list.innerHTML = `<div class="person-wait"><span class="spinner"></span>${esc(tr('personEpisodesLoading', 'Looking up the episodes…'))}</div>`;
        const key = `${person.id}|${one.movie.id}|${lang()}`;
        let res = answers.get(key);
        if (!res) {
            try {
                res = await window.electronAPI.peopleEpisodes({ id: person.id, catalogId: one.movie.catalog_id || null, seriesId: one.movie.id, language: lang() });
            } catch (e) {
                res = { success: false, error: e.message };
            }
            if (res && res.success) answers.set(key, res);
            if (mine !== token) return;
        }
        paint(list, person, one, res, mine);
    }

    function paint(list, person, one, res, mine) {
        list.innerHTML = '';
        const title = document.createElement('div');
        title.className = 'pe-title';
        title.innerHTML = `<button type="button">${esc(one.movie.title)}</button><span>${esc(one.detail)}</span>`;
        title.firstElementChild.onclick = () => { close(); window.showMediaDetails(one.movie); };
        list.append(title);
        const seasons = (res && res.success && res.seasons) || [];
        if (!seasons.length) {
            const none = document.createElement('p');
            none.className = 'vw-none';
            const count = (res && res.total) || one.episodes;
            none.textContent = !res || !res.success ? tr('personFailed', 'The catalog did not answer. Try again in a moment.')
                : count ? tr('personEpisodesCount', 'The catalog counts {n} episodes but does not list which ones.').replace('{n}', count)
                    : tr('personEpisodesNone', 'The catalog does not list which episodes.');
            list.append(none);
            return;
        }
        const seriesId = res.seriesId || one.movie.id;
        for (const s of seasons) {
            const part = document.createElement('section');
            part.className = 'pe-season';
            const name = s.season === 0 ? tr('personEpisodesSpecials', 'Specials') : tr('personEpisodesSeason', 'Season {n}').replace('{n}', s.season);
            part.innerHTML = `<h3>${esc(name)}<span>${esc(s.every ? tr('personEpisodesEvery', 'Every episode') : `${s.episodes.length} ${tr('episodesShort', 'ep.')}`)}</span></h3><div></div>`;
            list.append(part);
            const rows = part.lastElementChild;
            fill(rows, one, seriesId, s, s.episodes);
            // the whole season, or episodes the catalog only numbers: their names come from the season
            if (!s.every && s.episodes.every(e => e.name)) continue;
            window.tvSeasonEpisodes(seriesId, s.season).then(all => {
                if (mine !== token || !all.length) return;
                const known = new Map(s.episodes.map(e => [e.episode, e]));
                const wanted = s.every ? all : all.filter(e => known.has(e.episode_number));
                const found = wanted.map(e => ({ ...e, episode: e.episode_number, parts: (known.get(e.episode_number) || {}).parts || [] }));
                const missing = s.episodes.filter(e => !found.some(f => f.episode === e.episode));
                fill(rows, one, seriesId, s, [...found, ...missing].sort((a, b) => a.episode - b.episode));
            });
        }
    }

    function fill(rows, one, seriesId, s, episodes) {
        rows.innerHTML = '';
        for (const e of episodes) {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'pe-ep';
            const code = `S${String(s.season).padStart(2, '0')}E${String(e.episode).padStart(2, '0')}`;
            const parts = e.parts && e.parts.length ? e.parts : s.parts;
            const still = e.still_path ? window.vwImage(`https://image.tmdb.org/t/p/w300${e.still_path}`) : '';
            b.innerHTML = `<span class="pe-still">${still ? `<img alt="" loading="lazy" src="${esc(still)}" onerror="this.remove()">` : ''}${icon('play', 'width:24px;height:24px;')}</span>
                <span class="pe-text"><b>${esc([code, e.name].filter(Boolean).join(' · '))}</b><small>${esc([e.air_date, (parts || []).join(', ')].filter(Boolean).join(' · '))}</small></span>`;
            b.title = `${tr('epPlay', 'Play')} ${code}`;
            b.onclick = () => {
                close();
                window.vwPages.suspend();   // the person's page returns when the player closes
                const m = one.movie;
                window.triggerStream(m.title, m.id, 'tv', s.season, e.episode, { poster: m.poster || null, year: m.year && m.year !== '—' ? m.year : null });
            };
            rows.append(b);
        }
    }

    // before the pages' own Escape and Back (js/streaming/pages.js), which leave the person
    document.addEventListener('keydown', (e) => {
        if (!box) return;
        if (e.key === 'Escape' || (e.altKey && e.key === 'ArrowLeft')) {
            e.preventDefault();
            e.stopPropagation();
            close();
        } else if (e.key === 'Tab') {   // the focus stays in the window
            const all = [...box.querySelectorAll('button, select')].filter(n => n.offsetParent);
            const edge = e.shiftKey ? all[0] : all[all.length - 1];
            if (document.activeElement === edge || !box.contains(document.activeElement)) {
                e.preventDefault();
                (e.shiftKey ? all[all.length - 1] : all[0]).focus();
            }
        }
    }, true);
    document.addEventListener('mouseup', (e) => {
        if (!box || e.button !== 3) return;
        e.preventDefault();
        e.stopPropagation();
        close();
    }, true);
})();
