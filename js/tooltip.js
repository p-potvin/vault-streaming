// js/tooltip.js — the app's own tooltips, the only ones shown.
//
// Any `title` in the page, present or set later (markup, .title = …, setAttribute), becomes a `data-tooltip` at once and
// the `title` is removed, so Windows never draws its own. The tooltip stays while the pointer (or the keyboard focus) is
// on the element, and is drawn inside the full-screen element when there is one: anything outside it is invisible.

(function () {
    const SHOW_AFTER_MS = 400;
    const GAP = 8;

    /** `title` -> `data-tooltip`; an empty title removes it. An element with no text of its own keeps it as its name. */
    function adopt(node) {
        if (!node.hasAttribute || !node.hasAttribute('title')) return;
        const text = (node.getAttribute('title') || '').trim();
        node.removeAttribute('title');
        const named = node.hasAttribute('aria-label') && !node.hasAttribute('data-tooltip-names');
        if (!text) {
            node.removeAttribute('data-tooltip');
            if (node.hasAttribute('data-tooltip-names')) { node.removeAttribute('data-tooltip-names'); node.removeAttribute('aria-label'); }
            return;
        }
        node.setAttribute('data-tooltip', text);
        if (!named && !node.textContent.trim()) {
            node.setAttribute('aria-label', text);
            node.setAttribute('data-tooltip-names', '');
        }
    }

    function adoptAll(root) {
        if (root.nodeType !== 1) return;
        adopt(root);
        root.querySelectorAll('[title]').forEach(adopt);
    }

    function start() {
        const tip = document.createElement('div');
        tip.id = 'vw-tooltip';
        tip.setAttribute('role', 'tooltip');
        document.body.appendChild(tip);

        let target = null;      // the element the tooltip is for (waiting or shown)
        let timer = null;

        const shown = () => tip.classList.contains('visible');

        function hide() {
            clearTimeout(timer);
            timer = null;
            target = null;
            tip.classList.remove('visible');
        }

        function place() {
            const r = target.getBoundingClientRect();
            const w = tip.offsetWidth, h = tip.offsetHeight;
            let top = r.top - h - GAP;
            if (top < GAP) top = r.bottom + GAP;
            top = Math.max(GAP, Math.min(top, window.innerHeight - h - GAP));
            const left = Math.max(GAP, Math.min(r.left + (r.width - w) / 2, window.innerWidth - w - GAP));
            tip.style.left = `${Math.round(left)}px`;
            tip.style.top = `${Math.round(top)}px`;
        }

        function show() {
            timer = null;
            const text = target && target.isConnected ? target.getAttribute('data-tooltip') : '';
            if (!text) { hide(); return; }
            const full = document.fullscreenElement;
            const host = full && full.tagName !== 'VIDEO' ? full : document.body;
            if (tip.parentNode !== host) host.appendChild(tip);
            tip.textContent = text;
            place();
            tip.classList.add('visible');
        }

        function aim(next) {
            if (next === target) return;
            hide();
            if (!next) return;
            target = next;
            timer = setTimeout(show, SHOW_AFTER_MS);
        }

        const tipped = (node) => (node && node.closest ? node.closest('[data-tooltip]') : null);

        adoptAll(document.documentElement);
        new MutationObserver((changes) => {
            for (const c of changes) {
                if (c.type === 'childList') { c.addedNodes.forEach(adoptAll); continue; }
                if (c.attributeName === 'title') adopt(c.target);
                else if (c.target === target && shown()) show();   // its text changed under the pointer (Mute -> Unmute)
            }
            if (target && !target.isConnected) hide();
        }).observe(document.documentElement, {
            subtree: true, childList: true, attributes: true, attributeFilter: ['title', 'data-tooltip'],
        });

        // a finger has no hover: a tap would leave the tooltip behind
        document.addEventListener('pointerover', (e) => { if (e.pointerType !== 'touch') aim(tipped(e.target)); }, true);
        document.documentElement.addEventListener('pointerleave', hide);
        document.addEventListener('focusin', (e) => {
            const t = tipped(e.target);
            if (t && e.target.matches(':focus-visible') && !e.target.matches('input, textarea')) aim(t);
        });
        document.addEventListener('focusout', hide);
        document.addEventListener('pointerdown', hide, true);
        document.addEventListener('keydown', hide, true);
        document.addEventListener('scroll', hide, true);
        document.addEventListener('fullscreenchange', hide);
        window.addEventListener('resize', hide);
        window.addEventListener('blur', hide);
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
    else start();
})();
