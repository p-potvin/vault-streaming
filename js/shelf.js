// js/shelf.js — a shelf: a heading and one line of cards that slides, with an arrow at each end instead of a scrollbar.
// A finger or a trackpad slides it too. Used by Continue watching (js/continue-watching.js) and For You (js/for-you.js);
// its cards are as wide as the grid's columns under it (css/header.css, --vs-cols), so everything on the page lines up.

(function () {
    'use strict';

    /** The sliding line alone: { root, track, set(cards) }. */
    function makeShelf(className = '') {
        const root = document.createElement('div');
        root.className = `shelf ${className}`.trim();
        const track = document.createElement('div');
        track.className = 'shelf-track';
        const arrow = (dir) => {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = `shelf-arrow ${dir < 0 ? 'prev' : 'next'}`;
            b.title = dir < 0 ? tr('shelfPrev', 'Back') : tr('shelfNext', 'More');
            b.setAttribute('aria-label', b.title);
            b.innerHTML = window.icons[dir < 0 ? 'chevronLeft' : 'chevronRight']('', 'width:20px;height:20px;');
            b.hidden = true;
            b.addEventListener('click', (e) => { e.stopPropagation(); slide(dir); });
            return b;
        };
        const prev = arrow(-1), next = arrow(1);
        root.append(track, prev, next);

        /** One page: as many whole cards as are in view. */
        function slide(dir) {
            const first = track.firstElementChild;
            if (!first) return;
            const step = first.getBoundingClientRect().width + (parseFloat(getComputedStyle(track).columnGap) || 0);
            const whole = Math.max(1, Math.floor((track.clientWidth + 1) / step));
            const at = Math.round(track.scrollLeft / step);
            const smooth = !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
            track.scrollTo({ left: (at + dir * whole) * step, behavior: smooth ? 'smooth' : 'auto' });
        }

        function refresh() {
            prev.hidden = track.scrollLeft < 2;
            next.hidden = track.scrollLeft + track.clientWidth > track.scrollWidth - 2;
        }
        track.addEventListener('scroll', refresh, { passive: true });
        if (window.ResizeObserver) new ResizeObserver(refresh).observe(track);

        return {
            root, track,
            set(cards) { track.replaceChildren(...cards); refresh(); },
        };
    }

    window.vwShelf = { make: makeShelf };
})();
