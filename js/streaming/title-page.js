// js/streaming/title-page.js — what the full-screen title page shows around the play controls of details-modal.js: the
// backdrop, the tagline and facts, everyone in the cast with their character, and the crew by job. Every name opens
// that person's page (js/people.js).

(function () {
    const esc = (s) => window.escapeHtml(String(s == null ? '' : s));
    const CAST_SHORT = 14;
    let token = 0;   // bumps on every title: late answers are dropped

    const STATUS = {
        'Returning Series': ['statusReturning', 'Returning'], Ended: ['statusEnded', 'Ended'], Canceled: ['statusCanceled', 'Canceled'],
        'In Production': ['statusInProduction', 'In production'], 'Post Production': ['statusPostProduction', 'In post-production'],
        Planned: ['statusPlanned', 'Planned'], Rumored: ['statusRumored', 'Rumored'],
    };

    function runtime(min) {
        const m = Math.round(Number(min) || 0);
        if (!m) return '';
        return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}`;
    }

    function day(iso) {
        if (!/^\d{4}-\d{2}-\d{2}/.test(String(iso || ''))) return '';
        return new Date(`${String(iso).slice(0, 10)}T12:00:00`)
            .toLocaleDateString(window.currentLang === 'fr' ? 'fr-CA' : 'en-CA', { day: 'numeric', month: 'long', year: 'numeric' });
    }

    /** Empty everything of the title shown before; returns this title's token. */
    function reset() {
        token++;
        const backdrop = el('title-page-backdrop');
        if (backdrop) { backdrop.style.backgroundImage = ''; backdrop.classList.remove('ready'); }
        for (const id of ['streaming-details-tagline', 'streaming-details-facts']) { const n = el(id); if (n) { n.textContent = ''; n.hidden = true; } }
        for (const id of ['title-page-cast', 'title-page-crew']) { const n = el(id); if (n) n.hidden = true; }
        return token;
    }

    /** The details answer (getCatalogMovie / getCatalogTV): backdrop, tagline, facts, the whole overview. */
    function details(data, isTV) {
        const d = data || {};
        const url = d.backdrop || (d.backdrop_path ? `https://image.tmdb.org/t/p/w1280${d.backdrop_path}` : null);
        const backdrop = el('title-page-backdrop');
        if (backdrop && url) {
            const mine = token;
            const img = new Image();
            img.onload = () => {
                if (mine !== token) return;
                backdrop.style.backgroundImage = `url("${img.src}")`;
                backdrop.classList.add('ready');
            };
            img.src = window.vwImage(url);
        }
        const tagline = el('streaming-details-tagline');
        if (tagline && d.tagline) { tagline.textContent = d.tagline; tagline.hidden = false; }
        if (d.overview) el('streaming-details-overview').textContent = d.overview;

        const facts = [];
        const add = (label, value) => { if (value) facts.push([label, value]); };
        if (isTV) {
            const seasons = (d.seasons || []).filter(s => s.season_number > 0 && s.episode_count > 0);
            if (seasons.length) add(tr('factSeasons', 'Seasons'), `${seasons.length} (${seasons.reduce((n, s) => n + s.episode_count, 0)} ${tr('episodesShort', 'ep.')})`);
            add(tr('factEpisode', 'Episode'), runtime(d.runtime || (d.episode_run_time || [])[0]));
            add(tr('factFirstAired', 'First aired'), day(d.first_air_date));
            if (d.status === 'Ended' || d.status === 'Canceled') add(tr('factLastAired', 'Last aired'), day(d.last_air_date));
            add(tr('factNetwork', 'Network'), (d.networks || []).map(n => (n && n.name) || n).slice(0, 3).join(', '));
        } else {
            add(tr('factRuntime', 'Runtime'), runtime(d.runtime));
            add(tr('factReleased', 'Released'), day(d.release_date));
        }
        const status = STATUS[d.status];
        if (status) add(tr('factStatus', 'Status'), tr(status[0], status[1]));
        if (d.original_language && !['en', window.currentLang].includes(d.original_language)) {
            try {
                add(tr('factLanguage', 'Original language'), new Intl.DisplayNames([window.currentLang === 'fr' ? 'fr' : 'en'], { type: 'language' }).of(d.original_language));
            } catch (_) { /* a code the browser does not know */ }
        }
        if (d.vote_count) add(tr('factVotes', 'Votes'), Number(d.vote_count).toLocaleString(window.currentLang === 'fr' ? 'fr-CA' : 'en-CA'));
        const box = el('streaming-details-facts');
        if (box && facts.length) {
            box.innerHTML = facts.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('');
            box.hidden = false;
        }
    }

    /** Everyone credited (the cast catalog), or null: { cast, crew } drawn on the page. */
    async function people(movie) {
        const mine = token;
        if (!window.electronAPI || !window.electronAPI.peopleTitle) return null;
        const id = String(movie.id == null ? '' : movie.id);
        let res = null;
        try {
            res = await window.electronAPI.peopleTitle({
                catalogId: movie.catalog_id || null, mediaType: movie.media_type === 'tv' ? 'tv' : 'movie',
                tmdbId: /^\d+$/.test(id) ? id : null, imdbId: movie.imdb_id || (id.startsWith('tt') ? id : null),
            });
        } catch (e) {
            console.warn('[streaming] cast unavailable:', e);
        }
        if (mine !== token || !res || !res.success) return null;
        drawCast(res);
        drawCrew(res.crew, movie.media_type === 'tv');
        return res;
    }

    function drawCast({ cast, castTotal }) {
        const box = el('title-page-cast');
        if (!box || !cast.length) return;
        box.innerHTML = `<h2>${esc(tr('castHeading', 'Cast'))} <span class="vw-count">${Math.max(castTotal || 0, cast.length)}</span></h2><div class="person-grid"></div>`;
        const grid = box.querySelector('.person-grid');
        const put = (list) => {
            for (const p of list) {
                const episodes = p.episodes ? `${p.episodes} ${tr('episodesShort', 'ep.')}` : '';
                grid.append(window.vwPeople.card({ ...p, department: 'Acting' }, [p.character, episodes].filter(Boolean).join(' · ')));
            }
        };
        put(cast.slice(0, CAST_SHORT));
        if (cast.length > CAST_SHORT) {
            const more = document.createElement('button');
            more.type = 'button';
            more.className = 'vw-more';
            more.textContent = tr('castShowAll', 'Show the whole cast');
            more.onclick = () => { put(cast.slice(CAST_SHORT)); more.remove(); };
            box.append(more);
        }
        box.hidden = false;
    }

    function drawCrew(crew, isTV) {
        const box = el('title-page-crew');
        if (!box || !crew.length) return;
        box.innerHTML = `<h2>${esc(tr('crewHeading', 'Crew'))}</h2><div class="crew-groups"></div>`;
        const groups = box.querySelector('.crew-groups');
        const order = [...(isTV ? ['creating', 'directing'] : ['directing', 'creating']), 'writing', 'producing', 'music', 'camera', 'editing', 'crew'];
        for (const role of order) {
            const list = crew.filter(p => p.role === role).sort((a, b) => (b.episodes || 0) - (a.episodes || 0));
            if (!list.length) continue;
            const group = document.createElement('div');
            group.className = 'crew-group';
            group.innerHTML = `<h3>${esc(window.vwPeople.roleLabel(role))}</h3>`;
            const line = (p) => {
                const b = document.createElement('button');
                b.type = 'button';
                b.className = 'crew-person';
                const jobs = role === 'crew' || role === 'producing' ? p.jobs.slice(0, 2).join(', ') : '';
                const episodes = p.episodes ? `${p.episodes} ${tr('episodesShort', 'ep.')}` : '';
                const sub = [jobs, episodes].filter(Boolean).join(' · ');
                b.innerHTML = `<span>${esc(p.name)}</span>${sub ? `<small>${esc(sub)}</small>` : ''}`;
                b.onclick = () => window.vwPeople.open(p);
                return b;
            };
            list.slice(0, 6).forEach(p => group.append(line(p)));
            if (list.length > 6) {
                const more = document.createElement('button');
                more.type = 'button';
                more.className = 'vw-more small';
                more.textContent = tr('crewMore', '{n} more').replace('{n}', list.length - 6);
                more.onclick = () => { more.remove(); list.slice(6).forEach(p => group.append(line(p))); };
                group.append(more);
            }
            groups.append(group);
        }
        box.hidden = false;
    }

    window.titlePage = { reset, details, people };
})();
