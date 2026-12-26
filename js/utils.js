var el = id => document.getElementById(id);

function escapeHtml(unsafe) {
  if (typeof unsafe !== 'string') return unsafe;
  return unsafe
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function formatBytes(bytes) {
  if (!+bytes) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  const unit = sizes[i];
  const value = bytes / Math.pow(k, i);
  if (unit === 'GB' || unit === 'TB') {
    return parseFloat(value.toFixed(2)) + ' ' + unit;
  }
  return Math.round(value) + ' ' + unit;
}

function formatDuration(sec) {
  if (sec == null || isNaN(sec) || !isFinite(sec)) return '0:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s < 10 ? '0' : ''}${s}`;
}

// Fix for all file:// breakages (spaces, special chars)
function sanitizePath(p) {
  if (!p) return '';
  const standardized = p.replace(/\\/g, '/');
  const encoded = standardized.split('/').map(segment => encodeURIComponent(segment).replace(/'/g, "%27")).join('/');
  const decodedDrive = encoded.replace(/^([a-zA-Z])%3A\//, '$1:/');
  return 'file:///' + decodedDrive;
}

function showClipboardNotification(message) {
  const pill = document.createElement('div');
  pill.style.position = 'fixed';
  pill.style.bottom = '40px';
  pill.style.left = '50%';
  pill.style.transform = 'translateX(-50%) translateY(20px)';
  pill.style.background = 'linear-gradient(135deg, #10b981, #059669)'; // Beautiful emerald/green gradient
  pill.style.color = '#ffffff';
  pill.style.padding = '8px 16px';
  pill.style.borderRadius = '20px';
  pill.style.fontSize = '12px';
  pill.style.fontWeight = '700';
  pill.style.fontFamily = 'var(--font-mono)';
  pill.style.boxShadow = '0 8px 24px rgba(16, 185, 129, 0.4)';
  pill.style.zIndex = '99999';
  pill.style.opacity = '0';
  pill.style.transition = 'all 0.5s cubic-bezier(0.16, 1, 0.3, 1)';
  pill.style.pointerEvents = 'none';
  pill.style.display = 'flex';
  pill.style.alignItems = 'center';
  pill.style.gap = '8px';

  pill.innerHTML = `
    ${window.icons ? window.icons.checkmark('', 'width: 14px; height: 14px; stroke-width: 3;') : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" style="width: 14px; height: 14px;"><polyline points="20 6 9 17 4 12"></polyline></svg>'}
    <span>${message}</span>
  `;

  document.body.appendChild(pill);

  requestAnimationFrame(() => {
    pill.style.opacity = '1';
    pill.style.transform = 'translateX(-50%) translateY(0)';
  });

  setTimeout(() => {
    pill.style.opacity = '0';
    pill.style.transform = 'translateX(-50%) translateY(-20px)';
    setTimeout(() => {
      pill.remove();
    }, 500);
  }, 2200);
}

// ── Mark as watched at N % (Settings, default 95) ──────────────────────────
// The same rule as the watch history in the main process (src/watch-history.js, watchedAtPercent).
const WATCHED_AT_DEFAULT = 95;

/** The setting as a whole percent in 50–100; `value` (a field's text) is clamped, else the saved setting. */
window.watchedAtPercent = function (value) {
  const raw = value !== undefined ? value : (window.appSettings && window.appSettings.watchedAtPercent);
  const n = Math.round(Number(raw));
  return Number.isFinite(n) && raw !== '' && raw !== null ? Math.min(100, Math.max(50, n)) : WATCHED_AT_DEFAULT;
};

/** True when playback at `positionSec` of `durationSec` counts as watched. */
window.isWatchedAt = function (positionSec, durationSec) {
  // under a minute is a provider status video (an error clip), never the title: never "watched"
  return durationSec >= 60 && positionSec / durationSec >= window.watchedAtPercent() / 100;
};

// ── Dev mode + toast noise filter ──────────────────────────────────────────
// When Dev Mode is OFF (default), suppress chatty non-essential toasts and
// route console.log/info/debug to no-ops. Errors always show and ALSO clear
// any pending toasts in the queue so the urgent message stands alone.
window.isDevMode = function () {
  return !!(window.appSettings && window.appSettings.devMode === true);
};

// Substring patterns (case-insensitive) of non-essential informational
// toasts to suppress in non-dev mode. Add freely as new noise crops up.
const _TOAST_NOISE_PATTERNS = [
  'direct high-speed',
  'direct high speed',
  'subtitles loading',
  'downloading subtitles',
  'subtitles ready',
  'subtitles reset',
  'subtitles loaded',
  'auto-selecting',
  'switching to',
  'opening in default app',
  'opened in windows explorer',
  'views refreshed',
  'loaded ',           // generic "Loaded X" toasts (sub loads etc.)
  'searching online subtitles',
  'loading favorites',
  'resuming stream',
];

function _isToastNoise(message) {
  if (!message) return false;
  const m = String(message).toLowerCase();
  return _TOAST_NOISE_PATTERNS.some(p => m.includes(p));
}

function showToast(message, type = 'success') {
  // errors and warnings reach the log file (src/app-log.js) through the forwarded console
  if (type === 'error' || type === 'warning') console.warn(`[toast:${type}] ${message}`);
  const msgLower = (message || '').toLowerCase();
  const isClipboard = msgLower.includes('copied') || msgLower.includes('presse-papiers') || msgLower.includes('press-papiers') || msgLower.includes('cut ') || msgLower.includes('pasted');
  if (isClipboard && type === 'success') {
    showClipboardNotification(message);
    return;
  }

  let container = document.getElementById('toast-container');

  // Errors are always urgent — clear the queue so this toast stands alone.
  if (type === 'error' && container) {
    container.querySelectorAll('.toast').forEach(t => t.remove());
  }

  // Non-dev mode: drop low-signal toasts.
  if (type !== 'error' && type !== 'warning' && !window.isDevMode() && _isToastNoise(message)) {
    return;
  }

  if (!container) {
    container = document.createElement('div');
    container.id = 'toast-container';
    container.className = 'toast-container';
    document.body.appendChild(container);
  }

  const toast = document.createElement('div');
  toast.className = `toast ${type}`;

  let icon = '';
  if (window.icons) {
    icon = type === 'success' ? window.icons.success() : window.icons.error();
  }

  toast.innerHTML = `<span class="toast-icon">${icon}</span><span>${message}</span>`;
  container.appendChild(toast);

  requestAnimationFrame(() => {
    toast.classList.add('show');
  });

  setTimeout(() => {
    toast.classList.remove('show');
    setTimeout(() => {
      toast.remove();
    }, 300);
  }, 3000);
}

// Console gating: route .log/.info/.debug through a check so they're silent
// in non-dev mode. .warn/.error always pass through. Wrap once.
(function gateConsole() {
  if (window._consoleGated) return;
  window._consoleGated = true;
  const origLog = console.log.bind(console);
  const origInfo = console.info.bind(console);
  const origDebug = console.debug.bind(console);
  console.log = (...args) => { if (window.isDevMode()) origLog(...args); };
  console.info = (...args) => { if (window.isDevMode()) origInfo(...args); };
  console.debug = (...args) => { if (window.isDevMode()) origDebug(...args); };
})();

function attachHoverWebmToCard(card, hoverWebmPath) {
  if (!card || !hoverWebmPath) return;
  let wT;
  const mainImg = card.querySelector('.thumbnail');
  const thumbCont = card.querySelector('.thumbnail-container');
  if (!mainImg || !thumbCont) return;

  card.addEventListener('mouseenter', () => {
    clearTimeout(wT);
    wT = setTimeout(() => {
      if (!document.body.contains(card) || card.offsetParent === null) return;
      if (window.hoverAudioPreview) {
        try { window.hoverAudioPreview.pause(); } catch (e) { }
        window.hoverAudioPreview = null;
      }
      if (thumbCont.querySelector('video.trickplay')) return;
      let v = document.createElement('video');
      v.src = sanitizePath(hoverWebmPath);
      const isMuted = window.appSettings && window.appSettings.mutePreviews === true;
      v.autoplay = true; v.loop = true; v.muted = isMuted; v.volume = 0.5; v.className = 'trickplay';
      v.style.display = 'block'; v.style.objectFit = 'cover';
      thumbCont.appendChild(v);
      mainImg.style.display = 'none';
    }, 300);
  });
  card.addEventListener('mouseleave', () => {
    clearTimeout(wT);
    const v = thumbCont.querySelector('video.trickplay');
    if (v) { v.pause(); v.src = ""; v.remove(); }
    if (mainImg) mainImg.style.display = 'block';
  });
}

function killAllHoverVideos() {
  document.querySelectorAll('#file-grid video.trickplay').forEach(v => {
    try { v.pause(); v.src = ''; v.remove(); } catch (e) { }
  });
  if (window.hoverAudioPreview) {
    try { window.hoverAudioPreview.pause(); } catch (e) { }
    window.hoverAudioPreview = null;
  }
}

function showConfirmDialog(message, title) {
  return new Promise((resolve) => {
    const dialog = document.getElementById('custom-confirm-dialog');
    const msgEl = document.getElementById('confirm-message');
    const titleEl = document.getElementById('confirm-title');
    const btnCancel = document.getElementById('btn-confirm-cancel');
    const btnOk = document.getElementById('btn-confirm-ok');

    if (!dialog) {
      resolve(confirm(message));
      return;
    }

    titleEl.textContent = title || (window.currentLang === 'fr' ? 'Action système requise' : 'System Action Required');
    msgEl.textContent = message;
    dialog.style.display = 'block';

    let backdrop = document.getElementById('dialog-backdrop');
    if (!backdrop) {
      backdrop = document.createElement('div');
      backdrop.id = 'dialog-backdrop';
      backdrop.style.position = 'fixed';
      backdrop.style.top = '0';
      backdrop.style.left = '0';
      backdrop.style.width = '100vw';
      backdrop.style.height = '100vh';
      backdrop.style.background = 'rgba(0, 0, 0, 0.4)';
      backdrop.style.backdropFilter = 'blur(2px)';
      backdrop.style.zIndex = '3050';
      document.body.appendChild(backdrop);
    }
    backdrop.style.display = 'block';

    const cleanup = (value) => {
      dialog.style.display = 'none';
      if (backdrop) backdrop.style.display = 'none';
      btnCancel.removeEventListener('click', onCancel);
      btnOk.removeEventListener('click', onOk);
      resolve(value);
    };

    function onCancel() { cleanup(false); }
    function onOk() { cleanup(true); }

    btnCancel.addEventListener('click', onCancel);
    btnOk.addEventListener('click', onOk);
  });
}

function createFolderChooserEmptyState(message, onChoose) {
  const wrap = document.createElement('div');
  wrap.className = 'empty-state';
  wrap.style.cssText = 'padding: 60px 24px; text-align: center; color: var(--vault-slate);';
  wrap.innerHTML = `
    <svg viewBox="0 0 24 24" width="48" height="48" fill="none" stroke="currentColor" stroke-width="1.5" style="margin-bottom: 16px; opacity: 0.6;">
      <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>
    </svg>
    <h3 style="font-size: 14px; font-weight: 700; margin-bottom: 8px; color: var(--vault-text); font-family: var(--font-mono); text-transform: uppercase; letter-spacing: 0.05em;">${message.title}</h3>
    <p style="font-size: 12px; opacity: 0.7; font-family: var(--font-mono); margin-bottom: 20px;">${message.body}</p>
    <button class="btn-browse-tab-folder" style="background: var(--vault-accent); color: var(--vt-primary); border: none; padding: 8px 16px; border-radius: 4px; font-weight: 700; font-family: var(--font-mono); font-size: 11px; text-transform: uppercase; cursor: pointer; display: inline-flex; align-items: center; gap: 6px;">
      <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>
      Choose Folder
    </button>
  `;
  const btn = wrap.querySelector('.btn-browse-tab-folder');
  if (btn) btn.addEventListener('click', onChoose);
  return wrap;
}

function browseTabFolder(tabName) {
  if (!window.electronAPI || !window.electronAPI.openDirectory) {
    window.showToast(tr('toastNoFolderPicker', 'Folder picker not available'), 'error');
    return;
  }
  window.electronAPI.openDirectory().then(folderPath => {
    if (!folderPath) return;
    const keyMap = {
      'music': 'defaultFolderAudio',
      'photoalbums': 'defaultFolderAlbums',
      'misc': 'defaultFolderMisc'
    };
    const key = keyMap[tabName] || ('defaultFolder' + tabName.charAt(0).toUpperCase() + tabName.slice(1));
    window.appSettings[key] = folderPath;
    if (window.electronAPI.saveSettings) {
      window.electronAPI.saveSettings(window.appSettings);
    }
    const navName = folderPath.split(/[\\/]/).pop() || 'root';
    if (window.loadDirectory) {
      window.loadDirectory('root/' + navName, folderPath, true);
    }
  });
}

function getTabDefaultFolder(tabName) {
  const keyMap = {
    'music': 'defaultFolderAudio',
    'photoalbums': 'defaultFolderAlbums',
    'misc': 'defaultFolderMisc'
  };
  const key = keyMap[tabName] || ('defaultFolder' + tabName.charAt(0).toUpperCase() + tabName.slice(1));
  return window.appSettings[key] || window.appSettings.defaultFolder || null;
}

// Bind globals for accessibility
window.el = el;

/** An online catalog picture URL the renderer builds itself, from the local copies: the web client gets it through its server's
 *  /api/img (the desktop window redirects image.tmdb.org to the gateway itself, main.js). */
window.vwImage = (url) => (url && window.__VW_WEB__ && /^https:\/\/image\.tmdb\.org\/t\/p\//.test(url)
    ? `/api/img?u=${encodeURIComponent(url)}` : url);
window.escapeHtml = escapeHtml;
window.formatBytes = formatBytes;
window.formatDuration = formatDuration;
window.sanitizePath = sanitizePath;
window.showToast = showToast;
window.showClipboardNotification = showClipboardNotification;
window.attachHoverWebmToCard = attachHoverWebmToCard;
window.killAllHoverVideos = killAllHoverVideos;
window.showConfirmDialog = showConfirmDialog;
window.createFolderChooserEmptyState = createFolderChooserEmptyState;
window.browseTabFolder = browseTabFolder;
window.getTabDefaultFolder = getTabDefaultFolder;

// Status bar (the original lived in the removed local-vault navigation module).
// Streaming context: show the number of rendered online catalog cards.
window.updateStatusBar = function () {
  const items = el('status-items');
  if (!items) return;
  const grid = el('catalog-results-grid');
  const count = grid ? grid.querySelectorAll('.catalog-movie-card').length : 0;
  items.innerText = `${count} items`;
  const sel = el('status-selected');
  if (sel) sel.innerText = '';
  const size = el('status-size');
  if (size) size.innerText = '';
};

// ── Watch-status card cues ──────────────────────────────────────────────
// Badges online catalog cards with a "watched" checkmark or an "in-progress" ring.
// Uses a cached watch-history map to avoid repeated IPC calls.
let _watchStatusMap = null;
let _watchStatusPromise = null;

async function refreshWatchStatusMap() {
  if (_watchStatusPromise) return _watchStatusPromise;
  _watchStatusPromise = (async () => {
    try {
      const result = await window.electronAPI.getWatchHistory({ limit: 500 });
      const items = (result && result.items) || [];
      _watchStatusMap = {};
      for (const item of items) {
        const key = item.tmdbId != null
          ? `${item.mediaType || 'movie'}:${item.tmdbId}`
          : `${item.mediaType || 'movie'}:${item.title}`;
        _watchStatusMap[key] = item;
      }
    } catch (e) {
      _watchStatusMap = {};
    } finally {
      _watchStatusPromise = null;
    }
    return _watchStatusMap;
  })();
  return _watchStatusPromise;
}

function getWatchStatus(movie) {
  if (!_watchStatusMap) return null;
  const mediaType = movie.media_type || 'movie';
  const key = `${mediaType}:${movie.id}`;
  return _watchStatusMap[key] || null;
}

function applyWatchStatusCues(card, movie) {
  const status = getWatchStatus(movie);
  if (!status) return;
  // Remove any existing cue
  const existing = card.querySelector('.watch-status-cue');
  if (existing) existing.remove();
  // Poster cards carry a badge row just above their details (rating left, this cue right); other cards the poster.
  const thumb = card.querySelector('.card-badge-row') || card.querySelector('.thumbnail-container');
  if (!thumb) return;

  if (status.completed) {
    // Watched — green checkmark badge
    const badge = document.createElement('div');
    badge.className = 'watch-status-cue watched-cue';
    badge.title = tr('watchedBadge', 'Watched');
    badge.innerHTML = window.icons
      ? window.icons.check('watch-check', 'width:12px; height:12px; stroke:#fff; stroke-width:2.5;')
      : '✓';
    thumb.appendChild(badge);
  } else if (status.positionSec > 30 && status.durationSec > 0) {
    // In-progress — progress ring
    const pct = Math.min(1, status.positionSec / status.durationSec);
    const ring = document.createElement('div');
    ring.className = 'watch-status-cue inprogress-cue';
    ring.title = `${Math.round(pct * 100)}% watched`;
    const r = 10;
    const circ = 2 * Math.PI * r;
    const dash = circ * pct;
    ring.innerHTML = `<svg width="24" height="24" viewBox="0 0 24 24">
            <circle cx="12" cy="12" r="${r}" fill="rgba(0,0,0,0.7)" stroke="rgba(255,255,255,0.2)" stroke-width="2"/>
            <circle cx="12" cy="12" r="${r}" fill="none" stroke="var(--vault-accent)" stroke-width="2"
                stroke-dasharray="${dash} ${circ}" stroke-linecap="round"
                transform="rotate(-90 12 12)"/>
        </svg>`;
    thumb.appendChild(ring);
  }
}

window.refreshWatchStatusMap = refreshWatchStatusMap;
window.applyWatchStatusCues = applyWatchStatusCues;

// Locale for external metadata (the online catalog, the trailer source). Kept in one place: the
// `currentLang === 'fr' ? 'fr-FR' : 'en-US'` ternary was copy-pasted at six call
// sites, so localising a new endpoint meant finding all of them.
// fr-FR rather than fr-CA deliberately — the online catalog's fr-CA catalogue is sparse and
// returns null overviews for many titles, where fr-FR is well populated.
function catalogLanguage() {
  return (window.currentLang === 'fr') ? 'fr-FR' : 'en-US';
}
window.catalogLanguage = catalogLanguage;

// Runtime string lookup for JS-generated text (toasts, dynamic labels), the
// counterpart to the data-i18n attributes used in markup. Resolved at call time
// so a language change applies to everything shown afterwards, and always falls
// back to the authored English if a key is missing.
function tr(key, fallback) {
  const dict = (window.translations && window.translations[window.currentLang]) || {};
  const value = dict[key];
  return (value == null || value === '') ? fallback : value;
}
window.tr = tr;
