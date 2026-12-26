/* ==========================================================================
   Vault Streaming — Navigation Routing
   ========================================================================== */

window.currentStreamingSubtab = 'discover';

/** The tab the app opens on (Settings → "Open the App On"): discover (default), library or history. Older installs
 *  saved 'files' (a removed tab), which means Discover. */
window.startTabOf = function (settings) {
    const v = settings && settings.defaultHomeTab;
    return ['discover', 'library', 'history'].includes(v) ? v : 'discover';
};

window.switchStreamingSubtab = function (subtab) {
    window.currentStreamingSubtab = subtab;
    if (window.vwPages.isOpen()) window.vwPages.close();   // a title's or person's page gives way to the tab

    // Toggle active classes on subnav pills
    const pills = document.querySelectorAll('#sub-nav-streaming .sub-nav-pill');
    pills.forEach(pill => {
        const id = pill.id;
        const targetId = `subtab-streaming-${subtab}`;
        if (id === targetId) {
            // Clean underline tab: accent text + subtle tint + accent underline
            // (replaces the heavy solid-purple fill).
            pill.classList.add('active');
            pill.style.background = 'rgba(176, 124, 255, 0.12)';
            pill.style.color = 'var(--vault-accent)';
            pill.style.border = 'none';
            pill.style.borderBottom = '2px solid var(--vault-accent)';
            pill.style.opacity = '1';
        } else {
            pill.classList.remove('active');
            pill.style.background = 'transparent';
            pill.style.color = 'var(--vault-slate)';
            pill.style.border = 'none';
            pill.style.borderBottom = '2px solid transparent';
            pill.style.opacity = '1';
        }
    });

    // Handle container visibility
    const catalogContainer = document.getElementById('catalog-container');
    const libGrid = document.getElementById('library-grid');
    const histGrid = document.getElementById('history-grid');
    const peopleGrid = document.getElementById('people-grid');
    if (peopleGrid) peopleGrid.style.display = subtab === 'people' ? 'block' : 'none';

    if (subtab === 'discover') {
        // Edge-to-edge: #catalog-container owns its own scroll
        document.body.classList.add('tab-streaming-active');
        if (catalogContainer) catalogContainer.style.display = 'block';
        if (libGrid) libGrid.style.display = 'none';
        if (histGrid) histGrid.style.display = 'none';
        if (typeof window.renderCatalog === 'function') window.renderCatalog();
    } else if (subtab === 'library') {
        document.body.classList.remove('tab-streaming-active');
        if (catalogContainer) catalogContainer.style.display = 'none';
        if (libGrid) libGrid.style.display = 'grid';
        if (histGrid) histGrid.style.display = 'none';
        if (typeof window.renderLibrary === 'function') window.renderLibrary();
    } else if (subtab === 'history') {
        document.body.classList.remove('tab-streaming-active');
        if (catalogContainer) catalogContainer.style.display = 'none';
        if (libGrid) libGrid.style.display = 'none';
        if (histGrid) histGrid.style.display = 'grid';
        if (typeof window.renderWatchHistoryTab === 'function') window.renderWatchHistoryTab();
    } else if (subtab === 'people') {
        document.body.classList.remove('tab-streaming-active');
        if (catalogContainer) catalogContainer.style.display = 'none';
        if (libGrid) libGrid.style.display = 'none';
        if (histGrid) histGrid.style.display = 'none';
        if (typeof window.renderPeopleTab === 'function') window.renderPeopleTab();
    }
};

window.initTabListeners = function () {
    console.log('[tabs] Initializing navigation click listeners...');

    // Boot default is the Discover grid
    document.body.classList.add('tab-streaming-active');

    // Streaming subtab listeners
    const subtabDisc = document.getElementById('subtab-streaming-discover');
    const subtabLib = document.getElementById('subtab-streaming-library');
    const subtabHist = document.getElementById('subtab-streaming-history');
    if (subtabDisc) subtabDisc.addEventListener('click', () => window.switchStreamingSubtab('discover'));
    if (subtabLib) subtabLib.addEventListener('click', () => window.switchStreamingSubtab('library'));
    if (subtabHist) subtabHist.addEventListener('click', () => window.switchStreamingSubtab('history'));
    const subtabPeople = document.getElementById('subtab-streaming-people');
    if (subtabPeople) subtabPeople.addEventListener('click', () => window.switchStreamingSubtab('people'));

    // NOTE: the initial Discover load is triggered at the END of initApp (app.js)
    // — firing it here ran renderCatalog before initCatalogListeners had initialized
    // the online catalog state, which silently produced an empty grid at boot.
};
