// src/watch-history.js - Persistent media watch history: episode progress, continue watching, seen items

const path = require('path');
const fs = require('fs');
const { realPoster } = require('./image-links');

let _app = null;
let _historyPath = null;

// In-memory cache to avoid reading/writing the JSON file on every progress tick.
let _cache = null;
let _lastMtimeMs = 0;
let _dirty = false;
let _flushTimer = null;
let _backupTimer = null;
let _pendingAllowEmptyBackup = false;
const FLUSH_DELAY_MS = 15000; // flush primary at most once per 15s
const BACKUP_STAGGER_MS = 5000; // stagger .bak.json write after primary so power loss cannot corrupt both
const MAX_DAILY_BACKUPS = 7;

function getHistoryPath() {
    if (!_historyPath) {
        _historyPath = path.join(_app.getPath('userData'), 'vault-watch-history.json');
    }
    return _historyPath;
}

function getBackupPaths(primaryPath) {
    const dir = path.dirname(primaryPath);
    return {
        bakPath: path.join(dir, 'vault-watch-history.bak.json'),
        dailyDir: path.join(dir, 'backups'),
    };
}

function writeJsonAtomic(filePath, jsonText) {
    const dir = path.dirname(filePath);
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${filePath}.tmp.${process.pid}`;
    fs.writeFileSync(tmp, jsonText, 'utf8');
    fs.renameSync(tmp, filePath);
}

function readValidHistory(filePath) {
    try {
        if (!fs.existsSync(filePath)) return null;
        const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        if (parsed && typeof parsed === 'object' && parsed.items && typeof parsed.items === 'object' && !Array.isArray(parsed.items)) {
            return parsed;
        }
    } catch (_) { /* corrupt or unreadable */ }
    return null;
}

function mergeHistoryItems(baseItems, incomingItems) {
    const out = { ...(baseItems || {}) };
    for (const [k, v] of Object.entries(incomingItems || {})) {
        if (!v || typeof v !== 'object') continue;
        const cur = out[k];
        if (!cur) { out[k] = v; continue; }
        const curTs = Date.parse(cur.lastWatched || '') || 0;
        const incTs = Date.parse(v.lastWatched || '') || 0;
        if (incTs >= curTs) out[k] = v;
    }
    return out;
}

function newestDailyBackup(dailyDir) {
    try {
        if (!fs.existsSync(dailyDir)) return null;
        const files = fs.readdirSync(dailyDir)
            .filter(f => /^vault-watch-history-\d{4}-\d{2}-\d{2}\.json$/.test(f))
            .sort()
            .reverse();
        for (const f of files) {
            const data = readValidHistory(path.join(dailyDir, f));
            if (data) return { data, file: f };
        }
    } catch (_) { /* ignore */ }
    return null;
}

function writeDailySnapshot(dailyDir, jsonText) {
    try {
        const day = new Date().toISOString().slice(0, 10);
        const target = path.join(dailyDir, `vault-watch-history-${day}.json`);
        if (fs.existsSync(target)) return;
        writeJsonAtomic(target, jsonText);
        const files = fs.readdirSync(dailyDir)
            .filter(f => /^vault-watch-history-\d{4}-\d{2}-\d{2}\.json$/.test(f))
            .sort();
        while (files.length > MAX_DAILY_BACKUPS) {
            const old = files.shift();
            try { fs.unlinkSync(path.join(dailyDir, old)); } catch (_) { }
        }
    } catch (e) {
        console.warn('[watch-history] Daily snapshot failed:', e.message);
    }
}

const showKey = (item) => `${item.mediaType}:${item.tmdbId || item.title}`;

/** Saved posters that are no picture (placeholder, a page address in front) are put right; an entry left without one
 *  takes the poster of another entry of the same title (an episode of the same series). Returns how many changed. */
function repairPosters(items) {
    const byShow = new Map();
    const before = new Map();
    for (const [k, item] of Object.entries(items || {})) {
        if (!item || typeof item !== 'object') continue;
        before.set(k, item.poster);
        const poster = realPoster(item.poster);
        if (poster !== (item.poster ?? null)) items[k] = { ...item, poster };
        if (poster) {
            const cur = byShow.get(showKey(item));
            if (!cur || String(item.lastWatched || '') > cur.at) byShow.set(showKey(item), { poster, at: String(item.lastWatched || '') });
        }
    }
    let changed = 0;
    for (const [k, was] of before) {
        const item = items[k];
        const sibling = !item.poster && byShow.get(showKey(item));
        if (sibling) items[k] = { ...item, poster: sibling.poster };
        if ((items[k].poster ?? null) !== (was ?? null)) changed++;
    }
    return changed;
}

/** The poster to save with an entry: the one given, else the one it had, else the title's from another entry. */
function posterFor(history, given, existing, item) {
    const own = realPoster(given) || realPoster(existing.poster);
    if (own) return own;
    const other = Object.values(history.items).find(i => realPoster(i.poster) && showKey(i) === showKey(item));
    return other ? realPoster(other.poster) : null;
}

// Stream links are kept without their stream resolver config (the debrid keys): "comet:/playback/…" (debrid/client.js).
function withoutSecrets(item) {
    const { resolverPath } = require('./debrid/client');
    const out = { ...item };
    if (out.streamUrl) out.streamUrl = resolverPath(out.streamUrl);
    if (out.lastSource && out.lastSource.url) out.lastSource = { ...out.lastSource, url: resolverPath(out.lastSource.url) };
    return out;
}

function loadHistory() {
    const p = getHistoryPath();
    if (_cache) {
        // Multi-process safety (Electron + web/server.js sharing the same host file): merge if modified on disk.
        try {
            if (fs.existsSync(p)) {
                const st = fs.statSync(p);
                if (st.mtimeMs !== _lastMtimeMs) {
                    const disk = readValidHistory(p);
                    if (disk) {
                        _cache.items = mergeHistoryItems(disk.items, _cache.items);
                        repairPosters(_cache.items);
                        _lastMtimeMs = st.mtimeMs;
                    }
                }
            }
        } catch (_) { /* ignore stat errors */ }
        return _cache;
    }

    const { bakPath, dailyDir } = getBackupPaths(p);
    let loaded = readValidHistory(p);
    if (loaded) {
        try { _lastMtimeMs = fs.statSync(p).mtimeMs; } catch (_) { _lastMtimeMs = 0; }
    } else {
        if (fs.existsSync(p)) {
            const corruptPath = `${p}.corrupt.${Date.now()}.json`;
            try {
                fs.renameSync(p, corruptPath);
                console.error(`[watch-history] Primary file corrupt; moved to ${corruptPath}`);
            } catch (_) {
                console.error('[watch-history] Primary file corrupt; attempting backup recovery');
            }
        }
        loaded = readValidHistory(bakPath);
        if (loaded) {
            console.warn('[watch-history] Recovered history from staggered backup (.bak.json)');
        } else {
            const daily = newestDailyBackup(dailyDir);
            if (daily) {
                loaded = daily.data;
                console.warn(`[watch-history] Recovered history from daily snapshot (${daily.file})`);
            }
        }
    }

    _cache = loaded || { items: {} };
    // entries written before links were stored without their config: clean them once
    let cleaned = 0;
    for (const [k, item] of Object.entries(_cache.items || {})) {
        const safe = withoutSecrets(item);
        if (JSON.stringify(safe) !== JSON.stringify(item)) { _cache.items[k] = safe; cleaned++; }
    }
    if (cleaned) { console.log(`[watch-history] removed the debrid config from ${cleaned} saved link(s)`); scheduleFlush(); }
    const repaired = repairPosters(_cache.items);
    if (repaired) { console.log(`[watch-history] put ${repaired} saved poster(s) right`); scheduleFlush(); }
    return _cache;
}

function scheduleFlush({ allowEmptyBackup = false } = {}) {
    _dirty = true;
    if (allowEmptyBackup) _pendingAllowEmptyBackup = true;
    if (_flushTimer) return;
    _flushTimer = setTimeout(() => flushNow(), FLUSH_DELAY_MS);
}

function flushBackupNow({ allowEmptyBackup = false } = {}) {
    if (_backupTimer) { clearTimeout(_backupTimer); _backupTimer = null; }
    if (!_cache) return;
    const allowEmpty = allowEmptyBackup || _pendingAllowEmptyBackup;
    _pendingAllowEmptyBackup = false;
    const p = getHistoryPath();
    const { bakPath, dailyDir } = getBackupPaths(p);
    const count = Object.keys(_cache.items || {}).length;
    if (count === 0 && !allowEmpty) {
        const existingBak = readValidHistory(bakPath);
        if (existingBak && Object.keys(existingBak.items).length > 0) return;
    }
    const jsonText = JSON.stringify(_cache, null, 2);
    try {
        writeJsonAtomic(bakPath, jsonText);
        if (count > 0) writeDailySnapshot(dailyDir, jsonText);
    } catch (e) {
        console.error('[watch-history] Failed to write backup:', e.message);
    }
}

function flushNow({ allowEmptyBackup = false } = {}) {
    if (_flushTimer) { clearTimeout(_flushTimer); _flushTimer = null; }
    if (allowEmptyBackup) _pendingAllowEmptyBackup = true;
    if (!_dirty || !_cache) return;
    _dirty = false;
    const p = getHistoryPath();
    try {
        // Merge any external writes from the sibling process before writing.
        const disk = readValidHistory(p);
        if (disk && !_pendingAllowEmptyBackup) {
            try {
                const st = fs.statSync(p);
                if (st.mtimeMs !== _lastMtimeMs) {
                    _cache.items = mergeHistoryItems(disk.items, _cache.items);
                }
            } catch (_) { /* ignore */ }
        }
        const jsonText = JSON.stringify(_cache, null, 2);
        writeJsonAtomic(p, jsonText);
        try { _lastMtimeMs = fs.statSync(p).mtimeMs; } catch (_) { }
        if (_backupTimer) clearTimeout(_backupTimer);
        _backupTimer = setTimeout(() => flushBackupNow(), BACKUP_STAGGER_MS);
    } catch (e) {
        console.error('[watch-history] Failed to flush:', e.message);
    }
}

function saveHistory(history, opts = {}) {
    _cache = history;
    scheduleFlush(opts);
    return true;
}

/**
 * Build a stable key for a media item.
 * Movies: "movie:tmdbId" or "movie:title"
 * TV:     "tv:tmdbId:season:episode"
 */
function makeKey(mediaType, tmdbId, title, season, episode) {
    if (mediaType === 'tv' && season != null && episode != null) {
        return `tv:${tmdbId || title}:s${season}e${episode}`;
    }
    return `${mediaType || 'movie'}:${tmdbId || title}`;
}

// Settings → "Mark as Watched at" (appSettings.watchedAtPercent, 50–100, default 95), read from the settings file the
// renderer saves; re-read only when the file changes. Same rule as js/utils.js (window.watchedAtPercent).
const WATCHED_AT_DEFAULT = 95;
let _watchedAt = { mtimeMs: -1, pct: WATCHED_AT_DEFAULT };
function watchedAtPercent() {
    try {
        const p = path.join(_app.getPath('userData'), 'vault-settings.json');
        const { mtimeMs } = fs.statSync(p);
        if (mtimeMs !== _watchedAt.mtimeMs) {
            const raw = JSON.parse(fs.readFileSync(p, 'utf8')).watchedAtPercent;
            const n = Math.round(Number(raw));
            _watchedAt = { mtimeMs, pct: raw != null && raw !== '' && Number.isFinite(n) ? Math.min(100, Math.max(50, n)) : WATCHED_AT_DEFAULT };
        }
    } catch (_) { /* no settings file yet: the default */ }
    return _watchedAt.pct;
}

/** Same show: ids compared as strings (a show saved with 1399 and asked with "1399" is the same one), else the title. */
function sameShow(item, tmdbId, title) {
    if (item.mediaType !== 'tv') return false;
    if (tmdbId != null && tmdbId !== '' && item.tmdbId != null && String(item.tmdbId) === String(tmdbId)) return true;
    return title != null && item.title === title;
}

function registerWatchHistoryHandlers(ipcMain, app) {
    _app = app;

    // ── Mark progress (called periodically during playback) ─────────────────
    ipcMain.handle('watch-history:set-progress', (_e, data) => {
        const { mediaType, tmdbId, title, season, episode, positionSec, durationSec, poster, year } = data;
        const history = loadHistory();
        const key = makeKey(mediaType, tmdbId, title, season, episode);

        const existing = history.items[key] || {};
        history.items[key] = {
            ...existing,
            ...withoutSecrets(data),
            key,
            mediaType: mediaType || 'movie',
            tmdbId: tmdbId || null,
            title: title || 'Unknown',
            season: season || null,
            episode: episode || null,
            positionSec: positionSec || 0,
            durationSec: durationSec || 0,
            // Completed once playback reaches Settings → "Mark as Watched at" (95 % by default)
            completed: durationSec > 0 && (positionSec / durationSec) >= watchedAtPercent() / 100,
            poster: posterFor(history, poster, existing, { mediaType: mediaType || 'movie', tmdbId, title }),
            year: year || existing.year || null,
            lastWatched: new Date().toISOString(),
            // Preserve original firstWatched
            firstWatched: existing.firstWatched || new Date().toISOString(),
        };

        saveHistory(history);
        return { success: true };
    });

    // ── Get progress for a specific item ────────────────────────────────────
    ipcMain.handle('watch-history:get-progress', (_e, { mediaType, tmdbId, title, season, episode }) => {
        const history = loadHistory();
        if (mediaType === 'tv' && (season == null || episode == null)) {
            const tvItems = Object.values(history.items).filter(item => sameShow(item, tmdbId, title));
            if (tvItems.length > 0) {
                tvItems.sort((a, b) => new Date(b.lastWatched) - new Date(a.lastWatched));
                return tvItems[0];
            }
            return null;
        }
        const key = makeKey(mediaType, tmdbId, title, season, episode);
        return history.items[key] || null;
    });

    // ── Every saved episode of a show (the details modal marks them), most recent first ──
    ipcMain.handle('watch-history:show-progress', (_e, { tmdbId, title } = {}) => {
        const history = loadHistory();
        const items = Object.values(history.items)
            .filter(item => sameShow(item, tmdbId, title) && item.season != null && item.episode != null)
            .sort((a, b) => new Date(b.lastWatched) - new Date(a.lastWatched));
        return { success: true, items };
    });

    // ── Get "Continue Watching" list (incomplete, sorted by recency) ─────────
    ipcMain.handle('watch-history:continue-watching', (_e, { limit = 20 } = {}) => {
        const history = loadHistory();
        const items = Object.values(history.items)
            .filter(item => !item.completed && item.positionSec > 30) // must have watched at least 30s
            .sort((a, b) => new Date(b.lastWatched) - new Date(a.lastWatched))
            .slice(0, limit);
        return { success: true, items };
    });

    // ── Get full watch history (all, sorted by recency) ─────────────────────
    ipcMain.handle('watch-history:get-all', (_e, { limit = 100 } = {}) => {
        const history = loadHistory();
        const items = Object.values(history.items)
            .sort((a, b) => new Date(b.lastWatched) - new Date(a.lastWatched))
            .slice(0, limit);
        return { success: true, items };
    });

    // ── Mark item as fully watched (skip progress check) ────────────────────
    ipcMain.handle('watch-history:mark-watched', (_e, { mediaType, tmdbId, title, season, episode, poster, year }) => {
        const history = loadHistory();
        const key = makeKey(mediaType, tmdbId, title, season, episode);
        const existing = history.items[key] || {};
        history.items[key] = {
            ...existing,
            key,
            mediaType: mediaType || 'movie',
            tmdbId: tmdbId || null,
            title: title || 'Unknown',
            season: season || null,
            episode: episode || null,
            completed: true,
            poster: posterFor(history, poster, existing, { mediaType: mediaType || 'movie', tmdbId, title }),
            year: year || existing.year || null,
            lastWatched: new Date().toISOString(),
            firstWatched: existing.firstWatched || new Date().toISOString(),
        };
        saveHistory(history);
        return { success: true };
    });

    // ── Remove a single history entry ────────────────────────────────────────
    ipcMain.handle('watch-history:remove', (_e, { mediaType, tmdbId, title, season, episode }) => {
        const history = loadHistory();
        const key = makeKey(mediaType, tmdbId, title, season, episode);
        delete history.items[key];
        saveHistory(history);
        return { success: true };
    });

    // ── Clear all history ────────────────────────────────────────────────────
    ipcMain.handle('watch-history:clear', () => {
        saveHistory({ items: {} }, { allowEmptyBackup: true });
        return { success: true };
    });

    console.log('[watch-history] IPC handlers registered. Storage:', getHistoryPath());
}

module.exports = {
    registerWatchHistoryHandlers,
    loadHistory,
    makeKey,
    flushNow,
    _internals: { writeJsonAtomic, flushBackupNow, BACKUP_STAGGER_MS }
};
