// js/settings/core.js - settings panel wiring (open/save/dismiss) + sub-module bootstrapping

/**
 * AI Upscaling on or off, everywhere at once: the player's upscale button and the AI upscaling settings group
 * are shown only when it is on (off by default). Turning it off stops an upscale that is running. The VSR group stays
 * hidden on iOS / the web client, which cannot upscale.
 */
window.applyUpscalingSetting = function applyUpscalingSetting(on) {
    const isIOS = /iPhone|iPad|iPod|VaultStreaming-iOS/i.test(navigator.userAgent) || window.location.search.includes('platform=ios');
    const canUpscale = !isIOS && !window.__VW_WEB__;
    const show = !!on && canUpscale;
    const btn = document.getElementById('btn-upscale');
    if (btn) btn.style.display = show ? '' : 'none';
    document.querySelectorAll('.settings-vsr-group').forEach(node => { node.style.display = show ? '' : 'none'; });
    if (!show && typeof window.isUpscaleActive === 'function' && window.isUpscaleActive()) {
        window.setUpscaleActive(false);
        if (typeof window.stopUpscaleMode === 'function') window.stopUpscaleMode();
        if (btn) btn.classList.remove('active');
    }
};
function initSettingsListeners() {
  const inputGlob = document.getElementById('pill-tag-input-glob');
  if (inputGlob) {
    inputGlob.addEventListener('keydown', (e) => {
        const input = e.target;
        if (e.key === 'Enter' || e.key === ',' || e.key === ' ') {
            e.preventDefault();
            pillTagAdd(input.value);
            input.value = '';
        } else if (e.key === 'Backspace' && input.value === '') {
            const pills = document.querySelectorAll('#pill-tag-container-glob .pill-tag');
            if (pills.length > 0) pills[pills.length - 1].remove();
        }
    });
    inputGlob.addEventListener('blur', (e) => {
        if (e.target.value.trim()) { pillTagAdd(e.target.value); e.target.value = ''; }
    });
  }

  const upscalingToggle = el('settings-upscaling');
  if (upscalingToggle) {
    // Show / hide the AI upscaling settings as the box is ticked; the player follows on Save.
    upscalingToggle.addEventListener('change', () => {
        document.querySelectorAll('.settings-vsr-group').forEach(node => { node.style.display = upscalingToggle.checked ? '' : 'none'; });
    });
  }

  const trigger = el('settings-trigger');
  if (trigger) {
    trigger.addEventListener('click', (e) => {
        e.stopPropagation();
        const panel = el('settings-panel');
        // Read the COMPUTED display, not the inline one. The panel starts hidden
        // via the stylesheet, so panel.style.display is "" on the first click —
        // which made this false, set display:none explicitly, and skip the
        // hydration block below. The visible symptom was settings that looked
        // unsaved: the panel opened (on the second click) showing markup
        // defaults instead of the stored values.
        const isOpening = getComputedStyle(panel).display === 'none';
        panel.style.display = isOpening ? 'flex' : 'none';
        const backdrop = el('settings-backdrop');
        if (backdrop) backdrop.style.display = isOpening ? 'block' : 'none';
        if (isOpening) {
            // Adapt settings UI for iOS web container vs desktop
            const isIOS = /iPhone|iPad|iPod|VaultStreaming-iOS/i.test(navigator.userAgent) || (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.vaultStreamingBridge) || window.location.search.includes('platform=ios');
            if (isIOS) {
                document.querySelectorAll('.settings-vsr-group').forEach(node => { node.style.display = 'none'; });
                const trayRow = document.getElementById('settings-minimize-to-tray')?.closest('.settings-toggle-row');
                if (trayRow) trayRow.style.display = 'none';
                document.querySelectorAll('.settings-folder-input').forEach(node => { node.closest('div')?.style?.setProperty('display', 'none'); });
            }

            pillTagLoad(window.appSettings.globExclusions || []);
            if (el('settings-default-folder')) el('settings-default-folder').value = window.appSettings.defaultFolder || '';
            el('settings-default-lang').value = window.appSettings.lang || window.appSettings.defaultLang || 'en';
            el('settings-default-sub-lang').value = window.appSettings.defaultSubLang || 'original';
            el('settings-sub-font-size').value = window.appSettings.subFontSize || '20px';
            el('settings-remember-position').checked = window.appSettings.rememberPosition !== false;
            if (el('settings-watched-at')) el('settings-watched-at').value = String(window.watchedAtPercent());
            if (el('settings-up-next') && window.upNextSeconds) el('settings-up-next').value = String(window.upNextSeconds());
            // settings-mute-previews was removed from the UI; guard so opening the
            // modal doesn't throw a TypeError (which broke the Settings button).
            if (el('settings-mute-previews')) el('settings-mute-previews').checked = window.appSettings.mutePreviews === true;
            if (el('settings-mute-trailers')) el('settings-mute-trailers').checked = window.appSettings.muteTrailers === true;
            el('settings-minimize-to-tray').checked = window.appSettings.minimizeToTray === true;
            if (el('settings-dev-mode')) el('settings-dev-mode').checked = window.appSettings.devMode === true;
            if (el('settings-trailer-skip-intro')) el('settings-trailer-skip-intro').checked = window.appSettings.trailerSkipIntro !== false;
            if (el('settings-continue-watching')) el('settings-continue-watching').checked = window.appSettings.continueWatchingRow !== false;
            if (el('settings-upscaling')) el('settings-upscaling').checked = window.appSettings.upscaling === true;
            window.applyUpscalingSetting(window.appSettings.upscaling === true);
            if (el('settings-subs-include-es')) el('settings-subs-include-es').checked = window.appSettings.subsIncludeSpanish === true;
            if (el('settings-subtitle-source-key')) {
                el('settings-subtitle-source-key').value = window.appSettings.openSubtitlesKey || '';
            }
            if (el('settings-default-home-tab')) {
                el('settings-default-home-tab').value = window.startTabOf(window.appSettings);
            }
            if (el('settings-default-folder-photoalbums')) {
                el('settings-default-folder-photoalbums').value = window.appSettings.defaultFolderAlbums || '';
            }
            if (el('settings-default-folder-music')) {
                el('settings-default-folder-music').value = window.appSettings.defaultFolderAudio || '';
            }
            if (el('settings-default-folder-misc')) {
                el('settings-default-folder-misc').value = window.appSettings.defaultFolderMisc || '';
            }
            el('settings-stream-quality').value = window.appSettings.streamQuality || '1080p';
            el('settings-stream-lang').value = window.appSettings.streamLang || 'en';
            // Region list comes from the online catalog so it can't drift from what the API
            // will actually answer watch-provider queries for.
            populateWatchRegions(window.appSettings.watchRegion || 'US');
            if (el('settings-vsr-quality')) el('settings-vsr-quality').value = window.appSettings.vsrQuality || 'HIGH';
            if (el('settings-vsr-scale')) el('settings-vsr-scale').value = window.appSettings.vsrScale || '2';
            if (el('settings-vsr-bitrate')) el('settings-vsr-bitrate').value = window.appSettings.vsrBitrate || '12M';
            if (el('settings-vsr-chroma')) el('settings-vsr-chroma').value = window.appSettings.vsrChroma || 'yuv420p';
            // Same removed-control guard as the Save handler: these inputs are no
            // longer in the markup, and reading .checked off null threw here —
            // aborting hydration part-way, so anything below this line (streaming
            // mode, focus) never ran when the panel opened.
            if (el('debrid-proxy-enable')) el('debrid-proxy-enable').checked = window.appSettings.debridProxyEnable === true;
            if (el('debrid-proxy-address-input')) el('debrid-proxy-address-input').value = window.appSettings.debridProxyAddress || '';
            if (el('settings-streaming-mode')) el('settings-streaming-mode').value = window.appSettings.streamingMode || 'torrent-only';
            const globInput = document.getElementById('pill-tag-input-glob');
            if (globInput) globInput.focus();
        }
    });

    // Close on backdrop or outside click without saving
    const backdrop = el('settings-backdrop');
    if (backdrop) {
        backdrop.addEventListener('click', () => {
            el('settings-panel').style.display = 'none';
            backdrop.style.display = 'none';
        });
    }

    document.addEventListener('click', (e) => {
        const panel = el('settings-panel');
        if (panel && panel.style.display === 'flex') {
            if (!panel.contains(e.target) && !trigger.contains(e.target)) {
                panel.style.display = 'none';
                const backdrop = el('settings-backdrop');
                if (backdrop) backdrop.style.display = 'none';
            }
        }
    });
  }

  // Clickable folder inputs (icon + readonly input)
  const folderInputWrappers = document.querySelectorAll('.settings-folder-input');
  folderInputWrappers.forEach(wrapper => {
      const targetId = wrapper.dataset.target;
      if (!targetId) return;
      const target = el(targetId);
      if (!target) return;
      wrapper.addEventListener('click', async () => {
          const folderPath = await window.electronAPI.openDirectory();
          if (folderPath) {
              target.value = folderPath;
          }
      });
  });

  // Theme switching removed — the console shell is applied statically in
  // index.html. The old light/dark theme-trigger handler (which called the
  // now-deleted applyTheme) has been dropped.

  const btnSave = el('settings-btn-save');
  if (btnSave) {
    btnSave.addEventListener('click', async () => {
        const rawInput = document.getElementById('pill-tag-input-glob');
        if (rawInput && rawInput.value.trim()) { pillTagAdd(rawInput.value); rawInput.value = ''; }
        
        // Capture old structural values before updating window.appSettings
        const oldGlobExclusions = JSON.stringify(window.appSettings.globExclusions || []);
        const oldDefaultFolder = window.appSettings.defaultFolder || '';
        
        const newGlobExclusions = pillTagGetValues();
        const newDefaultFolder = el('settings-default-folder') ? el('settings-default-folder').value.trim() : (window.appSettings.defaultFolder || '');
        
        const hasStructuralChange = 
            JSON.stringify(newGlobExclusions) !== oldGlobExclusions ||
            newDefaultFolder !== oldDefaultFolder;
            
        window.appSettings.globExclusions = newGlobExclusions;
        window.appSettings.defaultFolder = newDefaultFolder;
        // App Language now lives in Settings (top-bar toggle removed). Persist it
        // as both the startup default and the active language, and apply it live.
        const chosenLang = el('settings-default-lang').value;
        window.appSettings.defaultLang = chosenLang;
        window.appSettings.lang = chosenLang;
        if (typeof window.setLanguage === 'function') window.setLanguage(chosenLang);
        window.appSettings.defaultSubLang = el('settings-default-sub-lang').value;
        
        const subSize = el('settings-sub-font-size').value;
        window.appSettings.subFontSize = subSize;
        document.documentElement.style.setProperty('--sub-font-size', subSize);
        
        window.appSettings.rememberPosition = el('settings-remember-position').checked;
        if (el('settings-watched-at')) window.appSettings.watchedAtPercent = window.watchedAtPercent(el('settings-watched-at').value);
        if (el('settings-up-next') && window.upNextSeconds) window.appSettings.upNextSeconds = window.upNextSeconds(el('settings-up-next').value);
        if (el('settings-mute-previews')) window.appSettings.mutePreviews = el('settings-mute-previews').checked;
        if (el('settings-mute-trailers')) window.appSettings.muteTrailers = el('settings-mute-trailers').checked;
        window.appSettings.minimizeToTray = el('settings-minimize-to-tray').checked;
        if (el('settings-dev-mode')) window.appSettings.devMode = el('settings-dev-mode').checked;
        if (el('settings-trailer-skip-intro')) window.appSettings.trailerSkipIntro = el('settings-trailer-skip-intro').checked;
        if (el('settings-continue-watching')) {
            window.appSettings.continueWatchingRow = el('settings-continue-watching').checked;
            if (window.currentStreamingSubtab === 'discover' && typeof window.renderContinueWatching === 'function') window.renderContinueWatching();
        }
        if (el('settings-upscaling')) window.appSettings.upscaling = el('settings-upscaling').checked;
        window.applyUpscalingSetting(window.appSettings.upscaling === true);
        if (el('settings-subs-include-es')) window.appSettings.subsIncludeSpanish = el('settings-subs-include-es').checked;
        if (el('settings-subtitle-source-key')) {
            window.appSettings.openSubtitlesKey = el('settings-subtitle-source-key').value.trim();
        }
        if (el('settings-default-home-tab')) {
            window.appSettings.defaultHomeTab = el('settings-default-home-tab').value;
        }
        if (el('settings-default-folder-photoalbums')) {
            window.appSettings.defaultFolderAlbums = el('settings-default-folder-photoalbums').value.trim() || undefined;
        }
        if (el('settings-default-folder-music')) {
            window.appSettings.defaultFolderAudio = el('settings-default-folder-music').value.trim() || undefined;
        }
        if (el('settings-default-folder-misc')) {
            window.appSettings.defaultFolderMisc = el('settings-default-folder-misc').value.trim() || undefined;
        }
        window.appSettings.streamQuality = el('settings-stream-quality').value;
        window.appSettings.streamLang = el('settings-stream-lang').value;
        if (el('settings-watch-region')) window.appSettings.watchRegion = el('settings-watch-region').value;
        if (el('settings-streaming-mode')) {
            window.appSettings.streamingMode = el('settings-streaming-mode').value;
        }
        if (el('settings-vsr-quality')) window.appSettings.vsrQuality = el('settings-vsr-quality').value;
        if (el('settings-vsr-scale')) window.appSettings.vsrScale = el('settings-vsr-scale').value;
        if (el('settings-vsr-bitrate')) window.appSettings.vsrBitrate = el('settings-vsr-bitrate').value;
        if (el('settings-vsr-chroma')) window.appSettings.vsrChroma = el('settings-vsr-chroma').value;
        // Guarded like every other optional control here. These two inputs were
        // removed from the settings markup but the reads were left unguarded, so
        // every Save threw "Cannot read properties of null (reading 'checked')"
        // before reaching saveSettings() — the button appeared to do nothing at
        // all: no save, no toast, panel stayed open.
        if (el('debrid-proxy-enable')) window.appSettings.debridProxyEnable = el('debrid-proxy-enable').checked;
        if (el('debrid-proxy-address-input')) window.appSettings.debridProxyAddress = el('debrid-proxy-address-input').value.trim();
        await window.electronAPI.saveSettings(window.appSettings);
        showToast(window.currentLang === 'fr' ? 'Paramètres enregistrés' : 'Settings saved', 'success');
        el('settings-panel').style.display = 'none';
        const backdrop = el('settings-backdrop');
        if (backdrop) backdrop.style.display = 'none';
        
        if (hasStructuralChange) {
            console.log('[settings] Structural change detected (exclusions/folder). Reloading directory...');
            if (window.appSettings.defaultFolder) {
                window.loadDirectory('root/' + window.appSettings.defaultFolder.split(/[\\/]/).pop(), window.appSettings.defaultFolder, false);
            } else if (window.currentRealPath) {
                window.loadDirectory(window.currentNavPath, window.currentRealPath, false);
            }
        } else {
            console.log('[settings] Non-structural change saved. Skipping directory reload.');
        }
    });
  }

  // Dismiss settings panels
  document.addEventListener('click', (e) => {
      if ((!el('theme-panel') || !e.target.closest('#theme-panel')) && (!el('theme-trigger') || !e.target.closest('#theme-trigger'))) {
        const panel = el('theme-panel');
        if (panel && panel.style.display === 'block') {
          panel.style.display = 'none';
          if (el('theme-trigger')) el('theme-trigger').setAttribute('aria-expanded', 'false');
        }
      }
  });

  // Sub-panels were split into their own modules for maintainability.
  initDebridDownloader();
}

window.initSettingsListeners = initSettingsListeners;

// Fill the streaming-region dropdown from the online catalog's supported list. Cached by the
// main process, so reopening the panel costs nothing.
// TODO: default this from IP geolocation rather than 'US', falling back to the
// stored setting when lookup fails or the user has opted out.
let _watchRegionsLoaded = false;
async function populateWatchRegions(selected) {
    const sel = el('settings-watch-region');
    if (!sel) return;
    if (!_watchRegionsLoaded && window.electronAPI && window.electronAPI.getWatchRegions) {
        try {
            const res = await window.electronAPI.getWatchRegions();
            // With no stored choice, preselect whatever geo IP detected rather
            // than defaulting everyone to the US.
            if (!(window.appSettings && window.appSettings.watchRegion)) {
                selected = res && (res.detected || res.fallbackRegion) || 'US';
                if (res && !res.detected) console.warn('[settings] geo lookup failed; defaulting region to', selected);
            }
            if (res && res.success && res.regions && res.regions.length) {
                sel.innerHTML = res.regions
                    .map((r) => `<option value="${r.code}">${window.escapeHtml(r.name)} (${r.code})</option>`)
                    .join('');
                _watchRegionsLoaded = true;
            }
        } catch (e) {
            console.warn('[settings] Could not load watch regions:', e.message);
        }
    }
    if ([...sel.options].some((o) => o.value === selected)) sel.value = selected;
}
