/* ==========================================================================
   Vault Watch History Rendering Module
   ========================================================================== */

window.renderWatchHistoryTab = async function() {
    const grid = el('history-grid');
    if (!grid) return;

    const t = window.translations[window.currentLang === 'fr' ? 'fr' : 'en'] || {};

    grid.innerHTML = `<div style="grid-column:1/-1; text-align:center; color:var(--vwr-muted); padding:40px 0;"><div class="spinner" style="margin:0 auto 12px;"></div>${t.loadingHistory || 'Loading watch history...'}</div>`;

    try {
        const res = await window.electronAPI.getWatchHistory();
        if (!res || !res.success || !res.items || res.items.length === 0) {
            const histIcon = window.icons ? window.icons.history('', 'width: 48px; height: 48px; margin-bottom: 12px; display: inline-block; stroke: var(--vwr-violet);') : '';
            grid.innerHTML = `
                <div class="empty-state">
                   ${histIcon}
                   <h3 style="color: var(--vwr-title); font-size: 18px; margin-bottom: 8px; ">
                       ${t.historyEmpty || 'Your watch history is empty'}
                   </h3>
                   <p style="color: var(--vwr-muted); font-family: var(--vwr-font-text); font-size: 13px; max-width: 320px; margin: 0 auto;">
                       ${t.historyEmptyDesc || 'Start streaming movies or series to see them here.'}
                   </p>
                </div>
            `;
            return;
        }

        grid.innerHTML = '';

        const closeSvg = window.icons ? window.icons.close('', 'width: 10px; height: 10px; display: inline-block;') : '';
        const playSvg = window.icons ? window.icons.play('', 'width: 11px; height: 11px; display: inline-block;') : '';

        // One card per series (its most recent episode, which the list puts first); films and library files as they are.
        const items = [];
        const showCards = new Map();
        for (const it of res.items) {
            if (it.mediaType === 'tv') {
                const key = String(it.tmdbId || it.title);
                if (showCards.has(key)) { showCards.get(key)._episodes.push(it); continue; }
                const card = { ...it, _episodes: [it] };
                showCards.set(key, card);
                items.push(card);
            } else {
                items.push(it);
            }
        }

        items.forEach(item => {
            const card = document.createElement('div');
            card.className = 'file-card catalog-movie-card';
            card.style.cssText = 'cursor: pointer; background: var(--vwr-surface); border: 1px solid var(--vwr-line); border-radius: var(--vwr-radius-control); position: relative;';

            // Click to resume play or show details
            card.addEventListener('click', async () => {
                try {
                    // Check if it has watch progress to resume
                    if (!item.completed && item.positionSec > 0) {
                        window.showToast(t.resumingStream || 'Resuming stream...', 'info');
                        if (typeof window.triggerStream === 'function') {
                            window.triggerStream(
                                item.title,
                                item.tmdbId,
                                item.mediaType || 'movie',
                                item.season || null,
                                item.episode || null,
                                { poster: item.poster, year: item.year }
                            );
                        }
                    } else {
                        // Fallback to media details
                        const movieMeta = {
                            id: item.id || item.tmdbId,
                            media_type: item.mediaType,
                            title: item.title,
                            poster: item.poster,
                            year: item.year,
                            rating: item.rating || '0.0',
                            genres: item.genres || 'General',
                            overview: item.overview || ''
                        };
                        window.showMediaDetails(movieMeta);
                    }
                } catch (e) {
                    console.error("Error resuming history item:", e);
                }
            });

            // Delete from history handler
            const deleteBtn = document.createElement('button');
            deleteBtn.onclick = async (e) => {
                e.stopPropagation();
                const entries = item._episodes || [item];
                const fr = window.currentLang === 'fr';
                const name = entries.length > 1
                    ? `${item.title} (${entries.length} ${fr ? 'épisodes' : 'episodes'})` : item.title;
                const confirmMsg = t.confirmRemoveFromHistory
                    ? t.confirmRemoveFromHistory.replace('{0}', name)
                    : `Are you sure you want to remove "${name}" from your watch history?`;
                if (await window.showConfirmDialog(confirmMsg, t.removeFromHistory || 'Remove from History')) {
                    for (const e of entries) {
                        await window.electronAPI.removeWatchHistory({
                            mediaType: e.mediaType,
                            tmdbId: e.tmdbId,
                            title: e.title,
                            season: e.season,
                            episode: e.episode
                        });
                    }
                    window.showToast(t.removedFromHistory || 'Removed from History', 'success');
                    window.renderWatchHistoryTab();
                }
            };
            deleteBtn.style.cssText = 'position: absolute; top: 8px; right: 8px; border: none; background: var(--vwr-media-scrim); color: var(--vwr-danger); font-family: var(--vwr-font-text); font-size: 12px; font-weight: 600; padding: 4px 6.5px; border-radius: var(--vwr-radius-control); cursor: pointer; display: flex; align-items: center; justify-content: center; z-index: 10; border: 1px solid var(--vwr-danger); transition: all 0.2s; width: 24px; height: 24px;';
            deleteBtn.title = t.removeFromHistory || 'Remove from History';
            deleteBtn.innerHTML = closeSvg;

            const isTV = item.mediaType === 'tv';
            const tvLabel = isTV ? `S${String(item.season).padStart(2, '0')}E${String(item.episode).padStart(2, '0')}` : '';

            // Calculate watch progress percentage
            const percent = (item.durationSec > 0) ? Math.min(100, Math.round((item.positionSec / item.durationSec) * 100)) : 0;
            const progressHtml = percent > 0 ? `
                <div class="history-progress-container">
                    <div class="history-progress-bar" style="width: ${percent}%;"></div>
                </div>
            ` : '';

            const fr = window.currentLang === 'fr';
            const epCount = (item._episodes || []).length;
            const metaParts = [];
            if (isTV && epCount > 1) metaParts.push(`${epCount} ${fr ? 'épisodes' : 'episodes'}`);   // (the title line shows SxxEyy)
            else if (item.year) metaParts.push(String(item.year));
            metaParts.push(`${fr ? 'Vu le' : 'Last watched'} ${new Date(item.lastWatched).toLocaleDateString()}`);
            card.innerHTML = `
                <div class="thumbnail-container" style="position:relative; background:var(--vwr-media); width: 100%; overflow: hidden;">
                   <img class="thumbnail" src="${item.poster || 'public/poster_placeholder.svg'}" alt="${window.escapeHtml(item.title)}" style="object-fit: cover; width:100%; height:100%; transition: opacity 0.25s ease;" onerror="this.src='public/poster_placeholder.svg'">
                   ${progressHtml}
                </div>
                <div class="filename-container" style="padding:12px; text-align:left;">
                   <div class="card-badge-row">
                      <div class="size-badge vs-share">
                      <span>${percent > 0 ? `${percent}%` : tr('watchedBadge', 'Watched').toUpperCase()}</span>
                   </div>
                   </div>
                   <div style="font-weight:600; font-size:14px; color:var(--vwr-title); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-family:var(--vwr-font-text);">${window.escapeHtml(item.title)} ${tvLabel ? `<span style="color:var(--vwr-violet); font-size:12px; margin-left:4px;">${tvLabel}</span>` : ''}</div>
                   <div style="font-size:12px; color:var(--vwr-muted); margin-top:2px; font-weight:500;">${window.escapeHtml(metaParts.join(' • '))}</div>
                </div>
            `;

            if (window.MyRatings && item.tmdbId) window.MyRatings.applyToCard(card, { id: item.tmdbId, media_type: item.mediaType === 'tv' ? 'tv' : 'movie', title: item.title });

            // Append delete button
            card.appendChild(deleteBtn);
            grid.appendChild(card);
        });

    } catch (e) {
        console.error("Watch History render error:", e);
        grid.innerHTML = '<div style="grid-column: 1 / -1; text-align: center; color: var(--vwr-muted); padding: 40px 0;">Error loading watch history.</div>';
    }
};
