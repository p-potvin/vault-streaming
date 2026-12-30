// js/streaming/site-player.js — a title played on a streaming site's own page, over the app, when no debrid service has it
// ready (src/streaming-sites.js). Such sites refuse a sandboxed frame, so the desktop app itself keeps the page in its place: no
// window of its own, and the app's window never goes elsewhere (main.js keepToTheApp).
// What is watched there is not in the watch history: the page does not say where the viewer is.

(function () {
    let box = null;

    function close() {
        if (!box) return;
        document.removeEventListener('keydown', onKey, true);
        box.remove();
        box = null;
    }

    function onKey(e) {
        if (e.key !== 'Escape') return;
        e.preventDefault();
        e.stopImmediatePropagation();
        close();
    }

    /** `sites`: addresses, the first one shown. `onDownload`: "have a debrid service fetch it instead". */
    window.openSitePlayer = function openSitePlayer({ sites, title, onDownload }) {
        close();
        const fr = window.currentLang === 'fr';
        let at = 0;
        const button = (text, cls, onClick) => {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = cls;
            b.textContent = text;
            b.addEventListener('click', onClick);
            return b;
        };
        const frame = document.createElement('iframe');
        frame.setAttribute('allow', 'autoplay; fullscreen; encrypted-media; picture-in-picture');
        frame.allowFullscreen = true;
        frame.referrerPolicy = 'origin';
        frame.title = title || '';
        const from = document.createElement('span');
        from.className = 'site-player-from';
        const show = () => {
            frame.src = sites[at];
            from.textContent = `${fr ? 'Sur' : 'From'} ${new URL(sites[at]).hostname} · ${fr ? 'aucun service debrid ne l\'a de prêt' : 'no debrid service has it ready'}`;
        };
        const name = document.createElement('strong');
        name.textContent = title || '';
        const bar = document.createElement('div');
        bar.className = 'site-player-bar';
        bar.append(name, from);
        if (sites.length > 1) bar.append(button(fr ? 'Autre site' : 'Another site', 'ctrl-btn-sm', () => { at = (at + 1) % sites.length; show(); }));
        if (onDownload) bar.append(button(fr ? 'Télécharger par debrid' : 'Download with debrid', 'ctrl-btn-sm', () => { close(); onDownload(); }));
        const shut = button('', 'modal-close-btn', close);
        shut.setAttribute('aria-label', fr ? 'Fermer' : 'Close');
        shut.innerHTML = window.icons ? window.icons.close('', 'width:16px; height:16px;') : '×';
        bar.append(shut);
        box = document.createElement('div');
        box.id = 'site-player';
        box.setAttribute('role', 'dialog');
        box.setAttribute('aria-label', title || '');
        box.append(bar, frame);
        const video = document.getElementById('video-player');
        if (video && !video.paused) video.pause();
        show();
        document.body.append(box);
        document.addEventListener('keydown', onKey, true);
        shut.focus();
    };
    window.closeSitePlayer = close;
})();
