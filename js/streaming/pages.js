// js/streaming/pages.js — the full-screen pages (a title: js/streaming/details-modal.js + title-page.js; a person:
// js/people.js) and the way between them: every page opened is kept in a list, so Back (the button, Escape, Alt+Left,
// a mouse's back button) returns to the one before, where it was scrolled. Playing something hides the page; closing the
// player brings it back.

(function () {
    const MAX = 60;
    const kinds = new Map();   // kind -> { element: () => HTMLElement, render: (entry) => void, left?: () => void, resumed?: (entry) => void }
    let stack = [];            // [{ kind, key, data, scroll }], the last one is on screen
    let suspended = false;     // hidden while something plays
    let sawPlayer = false;     // the player (or its loading card) has shown since suspend()
    let checkTimer = null;

    const top = () => stack[stack.length - 1] || null;
    const elementOf = (entry) => { const k = entry && kinds.get(entry.kind); return k ? k.element() : null; };
    const shown = (node) => !!node && node.style.display === 'flex';

    /** On a desktop window the page starts under the tabs, which stay usable (css/pages.css). */
    function measure() {
        // (the tab row is hidden on phones and tablets: the page starts under the title bar there)
        const bottom = [document.querySelector('.titlebar'), document.getElementById('sub-nav-bar')]
            .reduce((y, bar) => (bar ? Math.max(y, Math.round(bar.getBoundingClientRect().bottom)) : y), 0);
        document.documentElement.style.setProperty('--vw-page-top', `${bottom}px`);
    }

    function hideAll(except) {
        for (const [, k] of kinds) {
            const node = k.element();
            if (!node || node === except || !shown(node)) continue;
            node.style.display = 'none';
            if (k.left) k.left();
        }
    }

    function reveal(entry) {
        const node = elementOf(entry);
        if (!node) return null;
        measure();
        hideAll(node);
        node.style.display = 'flex';
        return node;
    }

    /** Put a page back where it was scrolled; its lists may still be loading, so this tries again for a moment and
     *  stops as soon as the viewer scrolls. */
    function restoreScroll(node, y) {
        node.scrollTop = y;
        if (!y || Math.abs(node.scrollTop - y) < 2) return;
        const until = Date.now() + 3000;
        let stopped = false;
        const stop = () => { stopped = true; };
        node.addEventListener('wheel', stop, { once: true, passive: true });
        node.addEventListener('touchstart', stop, { once: true, passive: true });
        const again = () => {
            if (stopped || !shown(node) || Date.now() > until) return;
            node.scrollTop = y;
            if (Math.abs(node.scrollTop - y) >= 2) setTimeout(again, 120);
        };
        setTimeout(again, 120);
    }

    function showTop() {
        const entry = top();
        const node = reveal(entry);
        if (!node) return;
        const kind = kinds.get(entry.kind);
        if (node.dataset.pageKey !== entry.key) {
            node.dataset.pageKey = entry.key;
            kind.render(entry);
        }
        restoreScroll(node, entry.scroll || 0);
    }

    // ── playing: the page steps aside and comes back ───────────────────────────
    function playerOnScreen() {
        const dialog = document.getElementById('stream-dialog');
        if (shown(dialog)) return true;
        const player = document.getElementById('video-modal');
        // minimized on a desktop: browsing goes on beside it. A phone's pages would cover the small player.
        return shown(player) && (!player.classList.contains('minimized') || window.innerWidth <= 768);
    }

    function checkResume(wait) {
        clearTimeout(checkTimer);
        checkTimer = setTimeout(() => {
            if (!suspended) return;
            if (playerOnScreen()) { sawPlayer = true; return; }
            suspended = false;
            const entry = top();
            if (!entry) return;
            showTop();
            const kind = kinds.get(entry.kind);
            if (kind.resumed) kind.resumed(entry);
        }, wait);
    }

    window.vwPages = {
        register(kind, spec) { kinds.set(kind, spec); },

        /** Put a page on screen; its module fills it. The same page again only replaces its data. */
        push({ kind, key, data }) {
            if (suspended) { suspended = false; stack = []; }
            const cur = top();
            if (cur && cur.key === key) {
                cur.data = data;
                cur.scroll = 0;
            } else {
                if (cur) { const node = elementOf(cur); if (node) cur.scroll = node.scrollTop; }
                stack.push({ kind, key, data, scroll: 0 });
                if (stack.length > MAX) stack.shift();
            }
            const node = reveal(top());
            if (!node) return;
            node.dataset.pageKey = key;
            node.scrollTop = 0;
            node.focus({ preventScroll: true });
        },

        back() {
            if (!stack.length || suspended) return false;
            stack.pop();
            if (stack.length) showTop(); else hideAll();
            return true;
        },

        close() {
            stack = [];
            suspended = false;
            hideAll();
        },

        /** Hide the page while something plays; it returns when the player closes (or when nothing opened at all). */
        suspend() {
            const cur = top();
            const node = elementOf(cur);
            if (cur && node) cur.scroll = node.scrollTop;
            hideAll();
            suspended = !!cur;
            sawPlayer = false;
            if (suspended) checkResume(2500);
        },

        isOpen: () => stack.length > 0 && !suspended,
        isShowing: (key) => !suspended && !!top() && top().key === key,
        depth: () => stack.length,
    };

    // ── Back: Escape, Alt+Left, the mouse's back button ────────────────────────
    document.addEventListener('keydown', (e) => {
        if (e.defaultPrevented || !window.vwPages.isOpen()) return;
        if (e.key !== 'Escape' && !(e.altKey && e.key === 'ArrowLeft')) return;
        if (shown(document.getElementById('stream-dialog'))) return;   // its own Escape closes it
        e.preventDefault();
        window.vwPages.back();
    });
    document.addEventListener('mouseup', (e) => {
        if (e.button !== 3 || !window.vwPages.isOpen() || shown(document.getElementById('stream-dialog'))) return;
        const player = document.getElementById('video-modal');
        if (shown(player) && !player.classList.contains('minimized')) return;
        e.preventDefault();
        window.vwPages.back();
    });

    document.addEventListener('click', (e) => {
        const btn = e.target.closest && e.target.closest('[data-page-action]');
        if (!btn) return;
        if (btn.dataset.pageAction === 'back') window.vwPages.back(); else window.vwPages.close();
    });

    document.addEventListener('DOMContentLoaded', () => {
        measure();
        window.addEventListener('resize', measure);
        const watch = new MutationObserver(() => {
            if (!suspended) {
                // the player came up some other way (the small one enlarged, a slow start): the page steps aside too
                const player = document.getElementById('video-modal');
                if (stack.length && shown(player) && !player.classList.contains('minimized')) window.vwPages.suspend();
                return;
            }
            if (playerOnScreen()) { sawPlayer = true; clearTimeout(checkTimer); return; }
            // a beat: the loading card closes just before the player opens
            if (sawPlayer) checkResume(500);
        });
        for (const id of ['video-modal', 'stream-dialog']) {
            const node = document.getElementById(id);
            if (node) watch.observe(node, { attributes: true, attributeFilter: ['style', 'class'] });
        }
    });
})();
