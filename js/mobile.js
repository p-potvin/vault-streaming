// js/mobile.js — Mobile and iOS layout enhancements, bottom navigation,
// mobile search clear button, and touch-and-hold (long-press 500ms) Quick Action Sheet.

(function () {
  'use strict';

  function isMobileViewport() {
    return (
      window.innerWidth <= 768 ||
      ('ontouchstart' in window) ||
      (navigator.maxTouchPoints > 0) ||
      /iPhone|iPad|iPod|Android|VaultStreaming-iOS/i.test(navigator.userAgent)
    );
  }

  function initMobileEnvironment() {
    const isMobile = isMobileViewport();
    if (isMobile) {
      document.body.classList.add('is-mobile');
    }
    if (/iPhone|iPad|iPod|VaultStreaming-iOS/i.test(navigator.userAgent)) {
      document.body.classList.add('is-ios-app');
    }
    // the small player's button sits beside Close there: the bottom row has no room for one more
    const pip = document.getElementById('minimize-modal');
    const closeBtn = document.getElementById('close-modal');
    if (isMobile && !/Electron\//.test(navigator.userAgent) && pip && closeBtn) {
      pip.className = 'player-corner-btn';
      closeBtn.before(pip);
    }

    // Wrap media type and providers in mobile-filter-strip if not already wrapped
    const mediaSwitch = document.getElementById('media-type-switch');
    const providers = document.getElementById('streaming-providers');
    const toolbar = document.getElementById('streaming-toolbar');

    if (toolbar && mediaSwitch && providers && !document.querySelector('.mobile-filter-strip')) {
      const filterStrip = document.createElement('div');
      filterStrip.className = 'mobile-filter-strip';
      
      // Move them inside the scrollable strip
      mediaSwitch.parentNode.insertBefore(filterStrip, mediaSwitch);
      filterStrip.appendChild(mediaSwitch);
      filterStrip.appendChild(providers);
    }

    // Add search magnifying glass and clear button
    const searchWrapper = document.querySelector('.catalog-search-wrapper');
    const searchInput = document.getElementById('catalog-search-input');
    if (searchWrapper && searchInput && !searchWrapper.querySelector('.mobile-search-icon')) {
      const searchIcon = document.createElement('span');
      searchIcon.className = 'mobile-search-icon';
      searchIcon.innerHTML = window.icons ? window.icons.search('', 'width:14px;height:14px;') : '🔍';
      searchWrapper.insertBefore(searchIcon, searchInput);

      const clearBtn = document.createElement('button');
      clearBtn.type = 'button';
      clearBtn.className = 'mobile-search-clear';
      clearBtn.innerHTML = '✕';
      clearBtn.title = tr('tipClearSearch', 'Clear search');
      clearBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        searchInput.value = '';
        clearBtn.style.display = 'none';
        searchInput.focus();
        if (typeof window.executeCatalogSearch === 'function') {
          window.executeCatalogSearch('');
        }
      });
      searchWrapper.appendChild(clearBtn);

      searchInput.addEventListener('input', () => {
        clearBtn.style.display = searchInput.value.trim() ? 'flex' : 'none';
      });
      if (searchInput.value.trim()) clearBtn.style.display = 'flex';
    }

    // Mount iOS Bottom Tab Navigation Bar
    mountBottomNav();

    // body.vw-player-open while the player is open (not minimized): css/mobile.css hides the app's top and bottom
    // bars then, on phones and tablets alike (they covered the player's own controls on the iPad).
    const modal = document.getElementById('video-modal');
    if (modal) {
      // On a touch device the page under the player is pinned where it was (css/mobile.css, .vw-scroll-locked): on
      // the iPad it scrolled behind the player and showed at its top and bottom edges. Closing puts the scroll back.
      let lockedAt = null;
      const lockScroll = (on) => {
        const body = document.body;
        if (on && lockedAt === null && body.classList.contains('is-mobile')) {
          lockedAt = window.scrollY || 0;
          body.style.top = `-${lockedAt}px`;
          body.classList.add('vw-scroll-locked');
        } else if (!on && lockedAt !== null) {
          body.classList.remove('vw-scroll-locked');
          body.style.top = '';
          window.scrollTo(0, lockedAt);
          lockedAt = null;
        }
      };
      const sync = () => {
        const open = modal.style.display === 'flex' && !modal.classList.contains('minimized');
        document.body.classList.toggle('vw-player-open', open);
        lockScroll(open);
      };
      new MutationObserver(sync).observe(modal, { attributes: true, attributeFilter: ['style', 'class'] });
      sync();
    }
  }

  function mountBottomNav() {
    if (document.getElementById('mobile-bottom-nav')) return;

    const nav = document.createElement('nav');
    nav.id = 'mobile-bottom-nav';
    nav.setAttribute('aria-label', 'Mobile Navigation');

    const discSvg = window.icons.grid('', 'width:22px;height:22px;');
    const libSvg = window.icons.bookmark('', 'width:22px;height:22px;');
    const histSvg = window.icons.history('', 'width:22px;height:22px;');
    const peopleSvg = window.icons.users('', 'width:22px;height:22px;');
    const setSvg = window.icons.settings('', 'width:22px;height:22px;');

    nav.innerHTML = `
      <div class="mobile-nav-item active" data-tab="discover">
        <span class="mobile-nav-icon">${discSvg}</span>
        <span data-i18n="tabDiscover">${tr('tabDiscover', 'Discover')}</span>
      </div>
      <div class="mobile-nav-item" data-tab="library">
        <span class="mobile-nav-icon">${libSvg}</span>
        <span data-i18n="tabLibrary">${tr('tabLibrary', 'Library')}</span>
      </div>
      <div class="mobile-nav-item" data-tab="history">
        <span class="mobile-nav-icon">${histSvg}</span>
        <span data-i18n="navHistory">${tr('navHistory', 'History')}</span>
      </div>
      <div class="mobile-nav-item" data-tab="people">
        <span class="mobile-nav-icon">${peopleSvg}</span>
        <span data-i18n="tabPeople">${tr('tabPeople', 'People')}</span>
      </div>
      <div class="mobile-nav-item" data-tab="settings">
        <span class="mobile-nav-icon">${setSvg}</span>
        <span data-i18n="settings">${tr('settings', 'Settings')}</span>
      </div>
    `;

    document.body.appendChild(nav);

    const items = nav.querySelectorAll('.mobile-nav-item');
    items.forEach(item => {
      item.addEventListener('click', (e) => {
        const tab = item.dataset.tab;
        if (tab === 'settings') {
          // this tap must not reach the settings panel's click-outside handler (it closed the panel it just opened)
          e.stopPropagation();
          const trigger = document.getElementById('settings-trigger');
          if (trigger) trigger.click();
          return;
        }

        items.forEach(i => i.classList.remove('active'));
        item.classList.add('active');

        if (typeof window.switchStreamingSubtab === 'function') {
          window.switchStreamingSubtab(tab);
        }
      });
    });
  }

  // Native iOS Quick Action Sheet
  window.showQuickActionSheet = function (card, movie) {
    // Dismiss any existing action sheet
    const existing = document.getElementById('ios-quick-action-backdrop');
    if (existing) existing.remove();

    const backdrop = document.createElement('div');
    backdrop.id = 'ios-quick-action-backdrop';
    backdrop.className = 'ios-quick-action-sheet-backdrop';

    const title = movie.title || movie.name || 'Selected title';
    const year = movie.year || (movie.release_date ? movie.release_date.slice(0, 4) : '');
    const genres = movie.genres || '';
    const poster = movie.poster || 'public/poster_placeholder.svg';

    window.appSettings = window.appSettings || {};
    window.appSettings.library = window.appSettings.library || [];
    const inLib = window.appSettings.library.some(m => m.id === movie.id && m.media_type === movie.media_type);

    backdrop.innerHTML = `
      <div class="ios-quick-action-sheet">
        <div class="ios-quick-action-group">
          <div class="ios-quick-action-header">
            <img src="${poster}" alt="${window.escapeHtml(title)}" onerror="this.src='public/poster_placeholder.svg'">
            <div style="min-width:0; flex:1;">
              <div class="ios-quick-action-title">${window.escapeHtml(title)}</div>
              <div class="ios-quick-action-meta">${year ? year + ' • ' : ''}${window.escapeHtml(genres)}</div>
            </div>
          </div>
          <button class="ios-quick-action-btn primary" id="action-play-now">
            <span>▶️</span>
            <span>${tr('qsPlayNow', 'Play now (instant stream)')}</span>
          </button>
          <button class="ios-quick-action-btn" id="action-toggle-library">
            <span>${inLib ? '➖' : '➕'}</span>
            <span>${inLib ? tr('removeFromLibrary', 'Remove from Library') : tr('addToLibrary', 'Add to Library')}</span>
          </button>
          <button class="ios-quick-action-btn" id="action-view-details">
            <span>ℹ️</span>
            <span>${tr('moreDetails', 'View details')}</span>
          </button>
          <button class="ios-quick-action-btn" id="action-mark-watched">
            <span>👁️</span>
            <span>${tr('qsMarkWatched', 'Mark as Watched')}</span>
          </button>
        </div>
        <button class="ios-quick-action-cancel" id="action-cancel">${tr('cancel', 'Cancel')}</button>
      </div>
    `;

    document.body.appendChild(backdrop);

    const close = () => { backdrop.remove(); };
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) close();
    });
    backdrop.querySelector('#action-cancel').addEventListener('click', close);

    backdrop.querySelector('#action-play-now').addEventListener('click', () => {
      close();
      if (typeof window.triggerStream === 'function') {
        window.triggerStream(title, movie.id, movie.media_type || 'movie', null, null, {
          poster: movie.poster,
          year: movie.year
        });
      }
    });

    backdrop.querySelector('#action-toggle-library').addEventListener('click', () => {
      close();
      if (typeof window.toggleLibrarySave === 'function') {
        const added = window.toggleLibrarySave(movie);
        window.showToast(added ? 'Added to Library' : 'Removed from Library', 'success');
        if (typeof window.renderLibrary === 'function' && window.currentStreamingSubtab === 'library') {
          window.renderLibrary();
        }
      }
    });

    backdrop.querySelector('#action-view-details').addEventListener('click', () => {
      close();
      if (typeof window.showMediaDetails === 'function') {
        window.showMediaDetails(movie);
      }
    });

    backdrop.querySelector('#action-mark-watched').addEventListener('click', async () => {
      close();
      try {
        if (window.electronAPI && window.electronAPI.markWatched) {
          await window.electronAPI.markWatched({
            id: movie.id,
            mediaType: movie.media_type || 'movie',
            title: title
          });
          window.showToast(`Marked "${title}" as watched`, 'success');
        }
      } catch (err) {
        console.warn('markWatched error:', err);
      }
    });
  };

  // Touch and hold listener (500ms) on movie cards
  window.attachCardTouchInteractions = function (card, movie) {
    let timer = null;
    let startX = 0;
    let startY = 0;
    let isLongPress = false;

    card.addEventListener('touchstart', (e) => {
      if (e.touches.length !== 1) return;
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
      isLongPress = false;

      timer = setTimeout(() => {
        isLongPress = true;
        if (navigator.vibrate) navigator.vibrate(50);
        card.classList.add('card-touch-active');
        window.showQuickActionSheet(card, movie);
      }, 500);
    }, { passive: true });

    card.addEventListener('touchmove', (e) => {
      if (!timer) return;
      const dx = Math.abs(e.touches[0].clientX - startX);
      const dy = Math.abs(e.touches[0].clientY - startY);
      if (dx > 8 || dy > 8) {
        clearTimeout(timer);
        timer = null;
        card.classList.remove('card-touch-active');
      }
    }, { passive: true });

    const clearTimer = () => {
      if (timer) { clearTimeout(timer); timer = null; }
      card.classList.remove('card-touch-active');
    };

    card.addEventListener('touchend', (e) => {
      clearTimer();
      if (isLongPress) {
        e.preventDefault();
        e.stopPropagation();
      }
    });

    card.addEventListener('touchcancel', clearTimer);

    // Support right-click on desktop as well
    card.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      window.showQuickActionSheet(card, movie);
    });
  };

  // Run on DOM ready
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initMobileEnvironment);
  } else {
    initMobileEnvironment();
  }
})();
