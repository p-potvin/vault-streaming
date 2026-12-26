// src/user-state-sync.js — Backwards-compatible sync between vault-streaming's vault-settings.json
// (library + myRatings) and the shared G:\Catalogs\vw-user-state.json via vault-raggae gateway.

const fs = require('fs');
const path = require('path');

const SHARED_FILE = process.env.RAGGAE_USER_STATE || 'G:\\Catalogs\\vw-user-state.json';
const GATEWAY_URL = (process.env.RAGGAE_URL || 'http://127.0.0.1:8750').replace(/\/+$/, '');

function readSharedFile() {
    try {
        if (!fs.existsSync(SHARED_FILE)) return null;
        const data = JSON.parse(fs.readFileSync(SHARED_FILE, 'utf8'));
        return data && typeof data === 'object' ? data : null;
    } catch {
        return null;
    }
}

function writeSharedFile(state) {
    try {
        const dir = path.dirname(SHARED_FILE);
        fs.mkdirSync(dir, { recursive: true });
        const tmp = `${SHARED_FILE}.tmp-${process.pid}-${Date.now()}`;
        fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
        fs.renameSync(tmp, SHARED_FILE);
        return true;
    } catch {
        return false;
    }
}

function itemKey(item) {
    if (!item || typeof item !== 'object') return null;
    const type = item.media_type === 'tv' ? 'tv' : item.media_type === 'episode' ? 'episode' : 'movie';
    const base = item.id != null ? String(item.id) : (item.tmdb_id != null ? String(item.tmdb_id) : (item.catalog_id || item.imdb_id || ''));
    if (!base) return null;
    if (type === 'episode' && item.season != null && item.episode != null) {
        return `episode:${base}:s${Number(item.season)}e${Number(item.episode)}`;
    }
    return `${type}:${base}`;
}

function normalizeShared(raw) {
    const out = raw && typeof raw === 'object' ? { ...raw } : {};
    out.version = 1;
    out.ratings = out.ratings && typeof out.ratings === 'object' && !Array.isArray(out.ratings) ? { ...out.ratings } : {};
    out.watchlist = Array.isArray(out.watchlist) ? [...out.watchlist] : [];
    return out;
}

/**
 * Merge shared user state into vault-streaming's loaded settings.
 * If the shared file does not exist yet, seed it from settings.library & settings.myRatings.
 */
function mergeIntoSettings(settings) {
    if (!settings || typeof settings !== 'object') return settings;
    let shared = readSharedFile();
    if (!shared) {
        shared = buildSharedFromSettings(settings, normalizeShared(null));
        if (shared.watchlist.length || Object.keys(shared.ratings).length) {
            writeSharedFile(shared);
        }
        return settings;
    }
    shared = normalizeShared(shared);

    // Project shared watchlist -> settings.library (movies/tv for vault-streaming grid; preserve episodes if any)
    const byKey = new Map();
    const existingLib = Array.isArray(settings.library) ? settings.library : [];
    for (const item of shared.watchlist) {
        const k = item.key || itemKey(item);
        if (!k) continue;
        byKey.set(k, {
            id: item.tmdb_id ?? item.id ?? item.catalog_id,
            tmdb_id: item.tmdb_id ?? (typeof item.id === 'number' ? item.id : undefined),
            imdb_id: item.imdb_id ?? undefined,
            catalog_id: item.catalog_id ?? undefined,
            media_type: item.media_type || 'movie',
            season: item.season ?? undefined,
            episode: item.episode ?? undefined,
            title: item.title || item.name || '',
            name: item.name || item.title || '',
            year: item.year || '',
            poster: item.poster || '',
            genres: item.genres || '',
            rating: item.rating || '',
            overview: item.overview || '',
        });
    }
    if (byKey.size > 0 || shared.watchlist.length === 0) {
        // Keep any local items whose key wasn't synced yet only if shared file has never been populated
        settings.library = shared.watchlist.length > 0 ? Array.from(byKey.values()) : existingLib;
    }

    // Project shared ratings -> settings.myRatings ("movie:<id>" / "tv:<id>" -> integer score)
    const mergedRatings = { ...(settings.myRatings && typeof settings.myRatings === 'object' ? settings.myRatings : {}) };
    for (const [k, val] of Object.entries(shared.ratings)) {
        const score = typeof val === 'number' ? val : (val && typeof val.score === 'number' ? val.score : null);
        if (score == null) continue;
        if (/^(movie|tv):\d+$/.test(k)) {
            mergedRatings[k] = score;
        } else if (val && typeof val === 'object' && val.tmdb_id != null) {
            const mt = val.media_type === 'tv' ? 'tv' : 'movie';
            mergedRatings[`${mt}:${val.tmdb_id}`] = score;
        }
    }
    settings.myRatings = mergedRatings;
    return settings;
}

function buildSharedFromSettings(settings, base) {
    const now = new Date().toISOString();
    const shared = normalizeShared(base);
    shared.updated_at = now;

    // Sync library -> shared.watchlist (preserve episode entries that vault-streaming doesn't manage)
    const episodes = shared.watchlist.filter(w => w && w.media_type === 'episode');
    const lib = Array.isArray(settings.library) ? settings.library : [];
    const seen = new Set();
    const nextWatchlist = [];
    for (const m of lib) {
        const k = itemKey(m);
        if (!k || seen.has(k)) continue;
        seen.add(k);
        nextWatchlist.push({
            key: k,
            media_type: m.media_type === 'tv' ? 'tv' : m.media_type === 'episode' ? 'episode' : 'movie',
            id: m.id,
            tmdb_id: typeof m.id === 'number' ? m.id : (m.tmdb_id ?? null),
            imdb_id: m.imdb_id || (typeof m.id === 'string' && m.id.startsWith('tt') ? m.id : null),
            catalog_id: m.catalog_id || null,
            season: m.season ?? null,
            episode: m.episode ?? null,
            title: m.title || m.name || '',
            year: m.year || '',
            poster: m.poster || '',
            genres: m.genres || '',
            rating: m.rating || '',
            overview: m.overview || '',
            added_at: m.added_at || now,
        });
    }
    for (const ep of episodes) {
        const k = ep.key || itemKey(ep);
        if (k && !seen.has(k)) {
            seen.add(k);
            nextWatchlist.push(ep);
        }
    }
    shared.watchlist = nextWatchlist;

    // Sync myRatings -> shared.ratings (preserve catalog_id-keyed entries if they don't map to a catalog key)
    const myRatings = settings.myRatings && typeof settings.myRatings === 'object' ? settings.myRatings : {};
    const nextRatings = {};
    for (const [k, v] of Object.entries(shared.ratings)) {
        // Keep entries keyed by catalog_id that aren't simple movie:/tv: keys unless overwritten
        if (!/^(movie|tv):\d+$/.test(k)) nextRatings[k] = v;
    }
    for (const [k, score] of Object.entries(myRatings)) {
        if (!Number.isInteger(score)) continue;
        const [mt, idStr] = k.split(':');
        const tmdbId = /^\d+$/.test(idStr || '') ? Number(idStr) : null;
        const existing = shared.ratings[k] && typeof shared.ratings[k] === 'object' ? shared.ratings[k] : {};
        nextRatings[k] = {
            ...existing,
            score,
            media_type: mt === 'tv' ? 'tv' : 'movie',
            tmdb_id: tmdbId,
            updated_at: now,
        };
    }
    shared.ratings = nextRatings;
    return shared;
}

/**
 * Push vault-streaming's library + myRatings to vault-raggae gateway (with atomic file fallback).
 */
async function pushFromSettings(settings) {
    if (!settings || typeof settings !== 'object') return;
    const payload = {
        library: Array.isArray(settings.library) ? settings.library : [],
        myRatings: settings.myRatings && typeof settings.myRatings === 'object' ? settings.myRatings : {},
    };
    try {
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), 2500);
        const res = await fetch(`${GATEWAY_URL}/v1/user/sync`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
            signal: ctrl.signal,
        });
        clearTimeout(t);
        if (res.ok) return;
    } catch {
        // Gateway offline or not yet restarted — fall back to atomic file write
    }
    const next = buildSharedFromSettings(settings, readSharedFile());
    writeSharedFile(next);
}

module.exports = { mergeIntoSettings, pushFromSettings, SHARED_FILE };
