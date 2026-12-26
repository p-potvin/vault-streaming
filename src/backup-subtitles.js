// src/backup-subtitles.js — the backup subtitle source Subs (sub.wyzie.io), the backup subtitle source (Tue 15 Dec 2026).
//
// The subtitle source stays the first source. When it has nothing in a language the player asked for (often French), the
// same search goes to the backup subtitle source, by imdbId (or tmdbId), season and episode. Its results are listed like the main source's
// ones, with fileId "wyzie:<id>" and "(the backup subtitle source)" in the label; src/ipc/subtitles.ipc.js downloads them.
//
// The API key is the operator's: read at run time from the environment (WYZIE_API_KEY) or from the key file on the
// PC (%USERPROFILE%\Desktop\Github Repos\.access\wyzie_subtitles_api_key.txt). It is never logged, never returned to
// the renderer, and never part of an error message: request addresses are not logged either.

const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');

const HOST = 'sub.wyzie.io';
const KEY_FILE = 'wyzie_subtitles_api_key.txt';
const MAX_LINKS = 500;

function keyFileCandidates() {
    const home = process.env.USERPROFILE || os.homedir();
    return [
        path.join(home, 'Desktop', 'Github Repos', '.access', KEY_FILE),
        path.join(home, 'Github Repos', '.access', KEY_FILE),
        // this repo checked out inside "Github Repos": its sibling .access folder
        path.join(__dirname, '..', '..', '.access', KEY_FILE),
    ];
}

let cachedKey = null;
/** The API key, or '' when none is set up. */
function apiKey() {
    if (process.env.WYZIE_API_KEY) return String(process.env.WYZIE_API_KEY).trim();
    if (cachedKey) return cachedKey;
    for (const p of keyFileCandidates()) {
        try {
            const k = fs.readFileSync(p, 'utf8').replace(/^﻿/, '').trim();
            if (k) { cachedKey = k; return k; }
        } catch (_) { /* not there */ }
    }
    return '';
}

const hasKey = () => !!apiKey();

// download links by fileId ("wyzie:<id>"), kept here so the renderer only ever sees the id
const links = new Map();
function rememberLink(fileId, url) {
    links.delete(fileId);
    links.set(fileId, url);
    while (links.size > MAX_LINKS) links.delete(links.keys().next().value);
}

function getJson(pathAndQuery) {
    return new Promise((resolve, reject) => {
        const req = https.get({ host: HOST, path: pathAndQuery, headers: { 'User-Agent': 'VaultStreaming v1.0', Accept: 'application/json' } }, (res) => {
            const chunks = [];
            res.on('data', c => chunks.push(c));
            res.on('end', () => {
                const text = Buffer.concat(chunks).toString('utf8');
                if (res.statusCode !== 200) return reject(new Error(`Backup subtitle search failed (HTTP ${res.statusCode})`));
                try { resolve(JSON.parse(text)); } catch (_) { reject(new Error('The backup subtitle source answered something other than JSON')); }
            });
            res.on('error', () => reject(new Error('Backup subtitle search failed (connection)')));
        });
        req.on('error', () => reject(new Error('Backup subtitle search failed (connection)')));
        req.setTimeout(15000, () => { req.destroy(); reject(new Error('Backup subtitle search timed out')); });
    });
}

const baseLang = (l) => String(l || 'und').toLowerCase().split(/[-_]/)[0];
const CAM_RE = /\b(cam|camrip|hdcam|ts|hdts|telesync|tc|hdtc|telecine)\b/i;

/** One backup subtitle source result as the player lists it (the shape of a subtitle source entry, src/ipc/subtitles.ipc.js osEntry). */
function backupSubtitlesEntry(r) {
    const lang = baseLang(r.language);
    const release = String(r.release || r.fileName || (Array.isArray(r.releases) && r.releases[0]) || '');
    return {
        fileId: `wyzie:${r.id}`,
        lang,
        release,
        label: `${lang.toUpperCase()} — ${release || 'unknown release'} (backup)`,
        downloads: Number(r.downloadCount) || 0,
        hearingImpaired: !!r.isHearingImpaired,
        machineTranslated: !!(r.machine || r.ai),
        trusted: false,
        fps: null,
        feature: r.media ? String(r.media) : null,
        cam: CAM_RE.test(release.replace(/[._]/g, ' ')),
        isLocal: false,
        isOpenSubtitles: true,     // a remote result the player downloads by fileId, like the main source's
        source: 'wyzie',
    };
}

/**
 * Search the backup subtitle source: { id: 'tt…' | tmdbId, season, episode, langs: ['fr'], limit } -> entries, best first. [] when there
 * is no key or no id; throws only on a failed request.
 */
async function searchBackupSubtitle({ id, season = null, episode = null, langs = ['en'], limit = 20 } = {}) {
    const key = apiKey();
    if (!key || !id) return [];
    const q = new URLSearchParams();
    q.set('id', String(id));
    if (season != null && episode != null) { q.set('season', String(season)); q.set('episode', String(episode)); }
    q.set('language', [...new Set((langs || ['en']).map(baseLang))].join(','));
    q.set('format', 'srt');
    q.set('key', key);
    const data = await getJson(`/search?${q.toString()}`);
    const rows = Array.isArray(data) ? data : [];
    const out = [];
    for (const r of rows) {
        if (!r || r.id == null || !r.url || !/^https:\/\//i.test(String(r.url))) continue;
        const e = backupSubtitlesEntry(r);
        rememberLink(e.fileId, String(r.url));
        out.push(e);
    }
    return out
        .sort((a, b) => (a.machineTranslated - b.machineTranslated) || (a.cam - b.cam) || (b.downloads - a.downloads))
        .slice(0, limit);
}

function fetchBuffer(url, redirects = 0) {
    return new Promise((resolve, reject) => {
        if (redirects > 4) return reject(new Error('Too many redirects'));
        const req = https.get(url, { headers: { 'User-Agent': 'VaultStreaming v1.0' } }, (res) => {
            if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
                res.resume();
                return resolve(fetchBuffer(new URL(res.headers.location, url).toString(), redirects + 1));
            }
            if (res.statusCode !== 200) { res.resume(); const e = new Error(`Backup subtitle download failed (HTTP ${res.statusCode})`); e.status = res.statusCode; return reject(e); }
            const chunks = [];
            res.on('data', c => chunks.push(c));
            res.on('end', () => resolve(Buffer.concat(chunks)));
            res.on('error', () => reject(new Error('Backup subtitle download failed (connection)')));
        });
        req.on('error', () => reject(new Error('Backup subtitle download failed (connection)')));
        req.setTimeout(20000, () => { req.destroy(); reject(new Error('Backup subtitle download timed out')); });
    });
}

/** The subtitle file of a "wyzie:<id>" result found by searchBackupSubtitle in this run, as a Buffer. */
async function downloadBackupSubtitle(fileId) {
    const url = links.get(fileId);
    if (!url) throw new Error('This subtitle result is no longer known: search again');
    try {
        return await fetchBuffer(url);
    } catch (e) {
        // the link carries its own token; a link that wants the key as well gets it once
        if ((e.status === 401 || e.status === 403) && apiKey()) {
            const u = new URL(url);
            u.searchParams.set('key', apiKey());
            return fetchBuffer(u.toString());
        }
        throw e;
    }
}

const isBackupSubtitleId = (fileId) => /^wyzie:/.test(String(fileId || ''));

module.exports = { searchBackupSubtitle, downloadBackupSubtitle, hasKey, isBackupSubtitleId, _backupSubtitlesEntry: backupSubtitlesEntry, _keyFileCandidates: keyFileCandidates,
                   _resetKey: () => { cachedKey = null; } };
