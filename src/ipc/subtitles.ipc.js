// src/ipc/subtitles.ipc.js — subtitle discovery for the player.
//
//   • Local files  → scans for sidecar .srt/.vtt subtitles beside the video.
//   • Stream URLs  → returns [] gracefully (nothing local to find).
//   • the subtitle source remote → searches via v5 API when queryTitle + API key are available.
//   • the backup subtitle source (src/backup-subtitles.js) → backup source for the languages the subtitle source has nothing in.

const { app } = require('electron');
const fs = require('fs');
const path = require('path');
const https = require('https');

const backupSubtitles = require('../backup-subtitles');

const SUB_EXTS = ['.srt', '.vtt'];

const OS_API_BASE = 'api.opensubtitles.com';
const OS_API_PATH = '/api/v1';

// Map a trailing language token in a sidecar filename to a label/lang code.
function parseLangToken(token) {
    if (!token) return { lang: 'und', label: 'Original' };
    const t = token.toLowerCase();
    const map = {
        en: 'English', eng: 'English',
        fr: 'French', fre: 'French', fra: 'French',
        'fr-ca': 'French (CA)',
        es: 'Spanish', spa: 'Spanish',
        de: 'German', ja: 'Japanese', ko: 'Korean'
    };
    if (map[t]) return { lang: t, label: map[t] };
    return { lang: 'und', label: 'Original' };
}

// Convert SubRip (.srt) to WebVTT (.vtt) format
function srtToVtt(srtText) {
    if (!srtText) return 'WEBVTT\n\n';
    let vtt = srtText.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    vtt = vtt.replace(/^\uFEFF/, '');
    // Convert 00:00:20,000 --> 00:00:24,400 to 00:00:20.000 --> 00:00:24.400
    vtt = vtt.replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2');
    vtt = vtt.replace(/(\d{2}:\d{2}),(\d{3})/g, '00:$1.$2');
    if (!vtt.trim().startsWith('WEBVTT')) {
        vtt = 'WEBVTT\n\n' + vtt;
    }
    return vtt;
}

// Find sidecar subtitles ("<base>.srt", "<base>.en.srt", …) next to a video.
function findLocalSidecars(videoPath) {
    try {
        if (!videoPath || !fs.existsSync(videoPath)) return [];
        const dir = path.dirname(videoPath);
        const base = path.basename(videoPath, path.extname(videoPath)).toLowerCase();
        const results = [];
        for (const name of fs.readdirSync(dir)) {
            const ext = path.extname(name).toLowerCase();
            if (!SUB_EXTS.includes(ext)) continue;
            const stem = path.basename(name, ext).toLowerCase();
            if (stem === base || stem.startsWith(base + '.')) {
                const token = stem === base ? '' : stem.slice(base.length + 1);
                const { lang, label } = parseLangToken(token);
                let targetPath = path.join(dir, name);

                // If sidecar is .srt, ensure a .vtt copy exists beside it for HTML5 <track>
                if (ext === '.srt') {
                    const vttName = name.replace(/\.srt$/i, '.vtt');
                    const vttPath = path.join(dir, vttName);
                    if (!fs.existsSync(vttPath)) {
                        try {
                            const srtContent = fs.readFileSync(targetPath, 'utf8');
                            fs.writeFileSync(vttPath, srtToVtt(srtContent), 'utf8');
                            targetPath = vttPath;
                        } catch (_) {}
                    } else {
                        targetPath = vttPath;
                    }
                }

                results.push({
                    label,
                    lang,
                    path: targetPath,
                    isLocal: true,
                    isOpenSubtitles: false
                });
            }
        }
        return results;
    } catch (e) {
        console.error('[subtitles] sidecar scan failed:', e.message);
        return [];
    }
}

// ── the subtitle source v5 API helpers ───────────────────────────────────────

function osRequest(endpoint, apiKey, method = 'GET', body = null, redirects = 0) {
    return new Promise((resolve, reject) => {
        if (redirects > 3) return reject(new Error('Too many redirects'));
        const headers = {
            'Api-Key': apiKey,
            'User-Agent': 'VaultStreaming v1.0',
            'Content-Type': 'application/json',
            'Accept': 'application/json',
        };
        const requestPath = endpoint.startsWith(OS_API_PATH) ? endpoint : (OS_API_PATH + endpoint);
        const opts = {
            hostname: OS_API_BASE,
            path: requestPath,
            method,
            headers,
        };
        if (body) {
            const payload = JSON.stringify(body);
            headers['Content-Length'] = Buffer.byteLength(payload);
            opts.body = payload;
        }
        const req = https.request(opts, (res) => {
            if ([301, 302, 307, 308].includes(res.statusCode) && res.headers.location) {
                return resolve(osRequest(res.headers.location, apiKey, method, body, redirects + 1));
            }
            let data = '';
            res.on('data', (chunk) => { data += chunk; });
            res.on('end', () => {
                try {
                    resolve({ status: res.statusCode, data: JSON.parse(data) });
                } catch (_) {
                    resolve({ status: res.statusCode, data: null });
                }
            });
        });
        req.on('error', reject);
        req.setTimeout(10000, () => { req.destroy(); reject(new Error('The subtitle source request timed out')); });
        if (opts.body) req.write(opts.body);
        req.end();
    });
}

// The subtitle source wants ISO-639-1 codes ('fr', not 'fr-CA'); only a few regional variants are valid.
const OS_REGIONAL = new Set(['pt-br', 'pt-pt', 'zh-cn', 'zh-tw']);
function osLangs(langs) {
    const list = (Array.isArray(langs) ? langs : String(langs || '').split(','))
        .map(l => String(l).trim().toLowerCase()).filter(Boolean)
        .map(x => (x === 'qc' ? 'fr' : (OS_REGIONAL.has(x) ? x : x.split('-')[0])));
    return [...new Set(list.length ? list : ['en'])].join(',');
}

const CAM_RELEASE_RE = /\b(cam|camrip|hdcam|ts|hdts|telesync|tc|hdtc|telecine)\b/i;

/** One subtitle source result as the player lists it. */
function osEntry(entry) {
    const a = entry.attributes || {};
    const file = (a.files && a.files[0]) || {};
    const fd = a.feature_details || {};
    return {
        fileId: file.file_id || null,
        lang: a.language || 'und',
        release: a.release || file.file_name || '',
        label: `${String(a.language || 'und').toUpperCase()} — ${a.release || file.file_name || 'unknown release'}`,
        downloads: a.download_count || 0,
        hearingImpaired: !!a.hearing_impaired,
        machineTranslated: !!(a.machine_translated || a.ai_translated),
        trusted: !!a.from_trusted,
        fps: a.fps || null,
        // which title the subtitle source matched — shown so a wrong film (same name, other year) is visible
        feature: [fd.parent_title || fd.title, fd.year].filter(Boolean).join(' · ') || null,
        isLocal: false,
        isOpenSubtitles: true,
    };
}

/**
 * Search Subtitles Online, best first (most downloaded; machine translations last).
 *   { imdbId }                          a film, matched by its imdbId — never another film of the same name
 *   { imdbId, season, episode }         an episode: the series' imdbId + season + episode
 *   { query, year }                     no imdbId (a library file): by name, narrowed by year when known
 */
/**
 * A filter that keeps up to `limit` results of each language, in order: one overall cut let the most downloaded
 * language (English) fill the whole list and push the French ones out (operator, Wed 16 Dec 2026).
 */
function capPerLanguage(limit) {
    const seen = new Map();
    return (r) => {
        const lang = String(r.lang || '').toLowerCase().split('-')[0];
        const n = seen.get(lang) || 0;
        seen.set(lang, n + 1);
        return n < limit;
    };
}

async function searchSubtitleSource(apiKey, { imdbId, season, episode, query, year, langs, limit = 20 } = {}) {
    if (!apiKey) return [];
    const p = { languages: osLangs(langs), order_by: 'download_count', order_direction: 'desc' };
    const num = imdbId ? String(imdbId).replace(/^tt/i, '').replace(/^0+/, '') : '';
    if (num && season != null && episode != null) {
        p.parent_imdb_id = num;
        p.season_number = String(season);
        p.episode_number = String(episode);
    } else if (num) {
        p.imdb_id = num;
    } else if (query) {
        p.query = query;
        if (year) p.year = String(year);
    } else {
        return [];
    }
    try {
        // The subtitle source requires query params in ALPHABETICAL order and 301-redirects otherwise.
        const qs = new URLSearchParams(p);
        qs.sort();
        const res = await osRequest(`/subtitles?${qs.toString()}`, apiKey);
        if (res.status !== 200 || !res.data || !Array.isArray(res.data.data)) {
            console.warn('[subtitles] Online subtitle search returned status', res.status);
            return [];
        }
        // CAM / telesync subtitles are timed for a camcorder copy the app never auto-plays: after the rest
        const cam = (r) => (CAM_RELEASE_RE.test(r.release) ? 1 : 0);
        return res.data.data.map(osEntry).filter(s => s.fileId)
            .map(r => ({ ...r, cam: !!cam(r) }))
            .sort((a, b) => (a.machineTranslated - b.machineTranslated) || (cam(a) - cam(b)) || (b.downloads - a.downloads))
            .filter(capPerLanguage(limit));
    } catch (e) {
        console.error('[subtitles] Online subtitle search failed:', e.message);
        return [];
    }
}

async function downloadSubtitleSource(apiKey, fileId) {
    if (!apiKey || !fileId) return { success: false, error: 'Missing API key or file ID' };
    try {
        // a 5xx (often 521: their server unreachable behind Cloudflare) usually passes on a second try
        let res = await osRequest('/download', apiKey, 'POST', { file_id: fileId });
        for (let retry = 1; retry <= 2 && res.status >= 500; retry++) {
            console.warn(`[subtitles] Online subtitle download HTTP ${res.status}, retry ${retry}/2`);
            await new Promise(r => setTimeout(r, 1500 * retry));
            res = await osRequest('/download', apiKey, 'POST', { file_id: fileId });
        }
        if (res.status !== 200 || !res.data || !res.data.link) {
            return { success: false, error: `Online subtitle download failed (status ${res.status})` };
        }
        return { success: true, link: res.data.link, fileName: res.data.file_name || 'subtitle.srt', remaining: res.data.remaining };
    } catch (e) {
        return { success: false, error: e.message };
    }
}

// A subtitle file's text, whatever its encoding: UTF-8 (with or without BOM), UTF-16 with a BOM, else Windows-1252
// (most older Western-European .srt files) — decoding those as UTF-8 turned every accented letter into "�".
function decodeSubtitle(buf) {
    if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return new TextDecoder('utf-16le').decode(buf.subarray(2));
    if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) return new TextDecoder('utf-16be').decode(buf.subarray(2));
    try {
        return new TextDecoder('utf-8', { fatal: true }).decode(buf).replace(/^﻿/, '');
    } catch (_) {
        return new TextDecoder('windows-1252').decode(buf);
    }
}

/** GET a URL into a Buffer, following redirects (the subtitle source' download links may redirect to a CDN). */
function fetchBuffer(url, redirects = 0) {
    return new Promise((resolve, reject) => {
        if (redirects > 4) return reject(new Error('Too many redirects'));
        const req = https.get(url, { headers: { 'User-Agent': 'VaultStreaming v1.0' } }, (res) => {
            if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
                res.resume();
                return resolve(fetchBuffer(new URL(res.headers.location, url).toString(), redirects + 1));
            }
            if (res.statusCode !== 200) { res.resume(); return reject(new Error(`Download failed: HTTP ${res.statusCode}`)); }
            const chunks = [];
            res.on('data', c => chunks.push(c));
            res.on('end', () => resolve(Buffer.concat(chunks)));
            res.on('error', reject);
        });
        req.on('error', reject);
        req.setTimeout(20000, () => { req.destroy(); reject(new Error('Subtitle download timed out')); });
    });
}

const msToVtt = (ms) => {
    const t = Math.max(0, Math.round(ms));
    const h = Math.floor(t / 3600000), m = Math.floor(t / 60000) % 60, s = Math.floor(t / 1000) % 60, x = t % 1000;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(x).padStart(3, '0')}`;
};

/** WebVTT text from the transcripts store's cues ({ start_ms, end_ms, text }). */
const baseLang = (l) => String(l || 'und').toLowerCase().split(/[-_]/)[0].replace(/^qc$/, 'fr');

// Translated lines, kept across playbacks: "<from>|<to>|<text>" -> translation (subtitle cache folder)
let _trCache = null;
function trCachePath() { return path.join(subtitleCacheDir(), 'translations.json'); }
function trCache() {
    if (_trCache) return _trCache;
    try { _trCache = JSON.parse(fs.readFileSync(trCachePath(), 'utf8')); } catch (_) { _trCache = {}; }
    return _trCache;
}
const _trRunning = new Map();   // one translation at a time per language pair
const _catalogJobs = new Map(); // subtitles:ai-from-catalog: "<target>|<type>|<id>|<season>|<episode>" -> job

/** `cues` ({ start_ms, end_ms, text }) with their text in `to`; lines already translated come from the cache. */
async function translateCues(cues, from, to, run = runTranslateScript, onProgress = null) {
    const key = `${from}|${to}`;
    while (_trRunning.has(key)) await _trRunning.get(key).catch(() => {});
    const cache = trCache();
    const todo = [...new Set((cues || []).map(c => String(c.text || '').trim()).filter(t => t && !(`${key}|${t}` in cache)))];
    if (todo.length) {
        const job = (async () => {
            for (let i = 0; i < todo.length; i += 200) {
                const chunk = todo.slice(i, i + 200);
                const got = await run({ source: from, target: to, texts: chunk });
                chunk.forEach((t, j) => { if (got[j] && got[j] !== t) cache[`${key}|${t}`] = got[j]; });
                if (onProgress) { try { onProgress(Math.min(todo.length, i + chunk.length), todo.length); } catch (_) {} }
            }
            try { fs.writeFileSync(trCachePath(), JSON.stringify(cache), 'utf8'); } catch (_) { /* cache only */ }
        })();
        _trRunning.set(key, job);
        try { await job; } finally { _trRunning.delete(key); }
    }
    return (cues || []).map(c => {
        const t = String(c.text || '').trim();
        return { ...c, text: cache[`${key}|${t}`] || t };
    });
}

function runTranslateScript(req) {
    const { spawn } = require('child_process');
    const utils = require('../utils');
    return new Promise((resolve, reject) => {
        const proc = spawn(utils.getRobustPythonExe(), [utils.resolveScriptPath('translate_cues.py')],
            { windowsHide: true, env: utils.getPythonEnv ? utils.getPythonEnv() : process.env });
        let out = '', err = '';
        const timer = setTimeout(() => { try { proc.kill(); } catch (_) {} reject(new Error('translation timed out')); }, 10 * 60 * 1000);
        proc.stdout.on('data', d => { out += d; });
        proc.stderr.on('data', d => { err = (err + d).slice(-2000); });
        proc.on('error', (e) => { clearTimeout(timer); reject(e); });
        proc.on('close', (code) => {
            clearTimeout(timer);
            try {
                const j = JSON.parse(out);
                resolve(Array.isArray(j.texts) ? j.texts : []);
            } catch (_) {
                reject(new Error(`translate_cues.py exited ${code}: ${err.trim().split(/\r?\n/).pop() || 'no answer'}`));
            }
        });
        proc.stdin.end(JSON.stringify(req));
    });
}

function cuesToVtt(cues) {
    const out = ['WEBVTT', ''];
    for (const c of cues || []) {
        const text = String(c.text || '').trim();
        if (!text) continue;
        out.push(`${msToVtt(c.start_ms)} --> ${msToVtt(Math.max(c.end_ms, c.start_ms + 500))}`, text, '');
    }
    return out.join('\n');
}

const vttTimeMs = (t) => {
    const m = /^(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{1,3})$/.exec(String(t).trim());
    if (!m) return null;
    return ((Number(m[1] || 0) * 60 + Number(m[2])) * 60 + Number(m[3])) * 1000 + Number(m[4].padEnd(3, '0'));
};

/** WebVTT (or SRT) text -> cues ({ start_ms, end_ms, text }); styling tags dropped, lines of a cue joined by \n. */
function vttToCues(text) {
    const cues = [];
    const blocks = String(text || '').replace(/\r\n?/g, '\n').split(/\n{2,}/);
    for (const block of blocks) {
        const lines = block.split('\n');
        const at = lines.findIndex(l => l.includes('-->'));
        if (at < 0) continue;
        const [a, b] = lines[at].split('-->');
        const start = vttTimeMs(a);
        const end = vttTimeMs(String(b || '').trim().split(/\s+/)[0]);
        if (start == null || end == null) continue;
        const body = lines.slice(at + 1)
            .map(l => l.replace(/<[^>]+>/g, '').replace(/\{\\[^}]*\}/g, '').trim())
            .filter(Boolean).join('\n');
        if (body) cues.push({ start_ms: start, end_ms: end, text: body });
    }
    return cues;
}

/**
 * Which the subtitle source file to translate: English made by people first (the translator does best from it), then any
 * other language made by people, then a machine translation, and a file already in the target language last (sent as
 * it is). CAM-timed files after the others. `results` are best first already (subtitles:search order).
 */
function pickCatalogSource(results, target) {
    const rows = (results || []).filter(r => r && r.fileId);
    const lang = (r) => baseLang(r.lang);
    const rank = (r) => {
        if (lang(r) === target) return 6;
        let n = lang(r) === 'en' ? 0 : 2;
        if (r.machineTranslated) n += 3;
        return n;
    };
    return rows.map((r, i) => ({ r, i }))
        .sort((x, y) => (rank(x.r) - rank(y.r)) || ((x.r.cam ? 1 : 0) - (y.r.cam ? 1 : 0)) || (x.i - y.i))
        .map(x => x.r)[0] || null;
}

const subtitleCacheDir = () => {
    const dir = path.join(app.getPath('userData'), 'subtitles');
    fs.mkdirSync(dir, { recursive: true });
    return dir;
};

/**
 * The backup subtitle source as the backup source: for each language asked that the subtitle source results lack, its backup subtitle source results are
 * added after them. A backup subtitle source failure never hides the subtitle source results.
 */
const BACKUP_SUBTITLES_TOP_UP = 3;

async function withBackupSubtitles(osResults, { id, season = null, episode = null, langs, limit = 20 } = {}, search = backupSubtitles.searchBackupSubtitle) {
    const asked = osLangs(langs).split(',').map(l => l.split('-')[0]);
    // a language with fewer than BACKUP_SUBTITLES_TOP_UP results (a lone French file that may not match) is topped up too
    const have = new Map();
    for (const r of osResults || []) {
        const l = String(r.lang || '').toLowerCase().split('-')[0];
        have.set(l, (have.get(l) || 0) + 1);
    }
    const missing = asked.filter(l => (have.get(l) || 0) < BACKUP_SUBTITLES_TOP_UP);
    if (!missing.length || !id) return osResults || [];
    try {
        const extra = await search({ id, season, episode, langs: missing, limit });
        return [...(osResults || []), ...extra.filter(r => missing.includes(r.lang))];
    } catch (e) {
        console.warn('[subtitles] Backup subtitle search failed:', e.message);
        return osResults || [];
    }
}

function apiKeyFrom(loadSettings) {
    const settings = (typeof loadSettings === 'function') ? loadSettings() : {};
    return settings.openSubtitlesKey || process.env.OPENSUBTITLES_API_KEY || '';
}

/**
 * For series locked to IMDb episode ordering (`order_locked === 'imdb'`), return the episode's own imdbId
 * (`tt...`) so the subtitle source matches the exact episode rather than its shifted online catalog season/episode mapping.
 * Returns null for all other series so existing subtitle source lookup behavior is unchanged.
 */
async function episodeImdbIdIfLocked(tmdbId, season, episode) {
    if (!tmdbId || season == null || episode == null) return null;
    try {
        const { findCatalogItem } = require('../catalog');
        const item = await findCatalogItem(tmdbId, 'tv', true);
        const en = item && item.raw_enrichment && item.raw_enrichment.tmdb && item.raw_enrichment.tmdb['en-US'];
        if (!en || en.order_locked !== 'imdb') return null;
        const sec = en.season_details && en.season_details[String(season)];
        const eps = (sec && Array.isArray(sec.episodes)) ? sec.episodes : [];
        const match = eps.find(ep => Number(ep.episode_number) === Number(episode));
        const eid = match && match.imdb_id ? String(match.imdb_id).trim() : '';
        return /^tt\d+$/.test(eid) ? eid : null;
    } catch (_) {
        return null;
    }
}

function registerSubtitlesIpc(ipcMain, _settingsPath, loadSettings) {
    // Library player: sidecars beside a local file, plus (when a title is given) the subtitle source by name.
    // Signature mirrors the preload binding: (videoPath, queryTitle, skipSubtitleSource, langs)
    ipcMain.handle('find-subtitles', async (event, videoPath, queryTitle, skipSubtitleSource, langs) => {
        const local = findLocalSidecars(videoPath);
        if (!skipSubtitleSource && queryTitle) {
            const apiKey = apiKeyFrom(loadSettings);
            if (apiKey) return [...local, ...await searchSubtitleSource(apiKey, { query: queryTitle, langs })];
        }
        return local;
    });

    // The subtitle source for the title being played, matched by imdbId (a film; a series + season + episode), falling
    // back to its name and year: { success, results: [...best first], imdbId } or { success: false, error }.
    ipcMain.handle('subtitles:search', (_e, p = {}) => searchSubtitles(p));

    async function searchSubtitles(p = {}) {
        const apiKey = apiKeyFrom(loadSettings);
        if (!apiKey && !backupSubtitles.hasKey()) return { success: false, error: 'No subtitles API key configured (Settings).' };
        try {
            const isTv = p.mediaType === 'tv';
            // by number, subtitle files follow the releases' order (src/release-numbers.js)
            const numbers = isTv ? await require('../release-numbers').releaseEpisode(p.tmdbId, p.season, p.episode) : null;
            const season = isTv ? (numbers || p).season : null;
            const episode = isTv ? (numbers || p).episode : null;
            if (apiKey && isTv && p.tmdbId && p.season != null && p.episode != null) {
                const epImdbId = await episodeImdbIdIfLocked(p.tmdbId, p.season, p.episode);
                if (epImdbId) {
                    const epResults = await searchSubtitleSource(apiKey, {
                        imdbId: epImdbId, langs: p.langs, limit: p.limit || 20,
                    });
                    if (epResults.length) {
                        const results = await withBackupSubtitles(epResults, { id: epImdbId, langs: p.langs, limit: p.limit || 20 });
                        return { success: true, results, imdbId: epImdbId };
                    }
                }
            }
            const { imdbIdFor } = require('../debrid/search');
            const imdbId = p.tmdbId ? await imdbIdFor(p.tmdbId, isTv ? 'tv' : 'movie') : null;
            const os = apiKey ? await searchSubtitleSource(apiKey, {
                imdbId, langs: p.langs, limit: p.limit || 20, season, episode,
                query: p.title || null, year: p.year || null,
            }) : [];
            const results = await withBackupSubtitles(os, {
                id: imdbId || p.tmdbId || null, season, episode, langs: p.langs, limit: p.limit || 20,
            });
            return { success: true, results, imdbId };
        } catch (e) {
            return { success: false, error: e.message };
        }
    }

    // The AI transcript of what is playing — made by vault-raggae's Moments job for every played stream (and by
    // Moments for library files). Never starts a job: { state: 'ready', path, lang, cues } once it exists, else
    // { state: 'queued' | 'starting' | 'reading' | 'none' | 'failed' | 'unavailable', progress? }.
    ipcMain.handle('subtitles:transcript', async (_e, p = {}) => {
        const r = await lookupTranscript(p);
        delete r.cueList;
        return r;
    });

    // AI subtitles in `targetLang` from the Moments transcript (operator, Wed 16 Dec 2026): no download and no ffmpeg of
    // their own (Moments has already read the stream, a lighter copy when there is one). The transcript as it is when
    // it is in that language already, else its cues translated through Hugging Face (python-scripts/translate_cues.py,
    // the model vw better-subtitles uses), each line once: a growing (partial) transcript only sends its new lines.
    // { state: 'ready', path, lang, from, translated, partial, cues } or the transcript's own state while it is not ready.
    ipcMain.handle('subtitles:ai-translated', async (_e, p = {}) => {
        const target = baseLang(p.targetLang || 'fr');
        const t = await lookupTranscript(p);
        if (t.state !== 'ready') return t;
        const from = baseLang(t.lang);
        if (from === target) return { state: 'ready', path: t.path, lang: target, from, translated: false, partial: t.partial, cues: t.cues };
        try {
            const cues = await translateCues(t.cueList, from, target);
            const safe = String(t.key).replace(/[^A-Za-z0-9._-]+/g, '_').slice(-120);
            const out = path.join(subtitleCacheDir(), `ai-${target}-${safe}.vtt`);
            fs.writeFileSync(out, cuesToVtt(cues), 'utf8');
            return { state: 'ready', path: out, lang: target, from, translated: true, partial: t.partial, cues: cues.length };
        } catch (e) {
            console.warn('[subtitles] transcript translation failed:', e.message);
            return { state: 'failed', error: e.message };
        }
    });

    async function lookupTranscript(p) {
        const raggae = require('../raggae');
        try {
            const isStream = /^https?:\/\//i.test(String(p.videoPath || '')) || !p.videoPath;
            let key = null;
            if (isStream) {
                const { streamKeyFor } = require('./moments.ipc');
                const sk = await streamKeyFor(p);
                if (!sk) return { state: 'unavailable' };
                key = sk.key;
            } else {
                key = p.videoPath;
            }
            const files = (await raggae.transcriptsByPath(key))
                // a library .srt beside the video is a sidecar (listed already), not the AI transcript
                .filter(f => !/\.(srt|vtt|ass|ssa)$/i.test(String(f.path || '')) && Array.isArray(f.cue_list) && f.cue_list.length);
            if (files.length) {
                const f = files[0];
                const safe = String(key).replace(/[^A-Za-z0-9._-]+/g, '_').slice(-120);
                const out = path.join(subtitleCacheDir(), `transcript-${safe}.vtt`);
                fs.writeFileSync(out, cuesToVtt(f.cue_list), 'utf8');
                // vault-raggae publishes the transcript minute by minute while it reads the stream (flags.partial)
                let flags = f.flags;
                if (typeof flags === 'string') { try { flags = JSON.parse(flags); } catch (_) { flags = {}; } }
                const partial = !!(flags && flags.partial);
                return { state: 'ready', path: out, lang: f.language || 'und', cues: f.cue_list.length, partial,
                         key, cueList: f.cue_list };
            }
            if (!isStream) return { state: 'none' };
            const st = await raggae.streamStatus(key);
            if (!st) return { state: raggae.isOffline() ? 'unavailable' : 'none' };
            const progress = st.duration && st.read_s ? Math.min(99, Math.round((st.read_s / st.duration) * 100)) : null;
            // 'done' with no transcript in the store yet = the gateway is still saving it
            return { state: st.state === 'done' ? 'reading' : st.state, progress, error: st.error || null };
        } catch (e) {
            console.warn('[subtitles] transcript lookup failed:', e.message);
            return { state: 'unavailable', error: e.message };
        }
    }

    // Download a remote the subtitle source track by fileId -> a .vtt in the subtitle cache (UTF-8, whatever the source
    // encoding). Streams and library files alike: the cache is keyed by file id, nothing is written beside videos.
    ipcMain.handle('download-subtitle-track', (_event, { fileId, apiKey } = {}) => downloadTrack(fileId, apiKey));

    async function downloadTrack(fileId, apiKey) {
        // a backup subtitle source result (the backup source): its own link, no subtitle source key or quota needed
        if (backupSubtitles.isBackupSubtitleId(fileId)) {
            const safeId = String(fileId).slice(6).replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 120);
            const cachedW = path.join(subtitleCacheDir(), `backup-subtitle-${safeId}.vtt`);
            if (fs.existsSync(cachedW)) return { success: true, path: cachedW, cached: true };
            try {
                const text = decodeSubtitle(await backupSubtitles.downloadBackupSubtitle(fileId));
                const vtt = /^\s*WEBVTT/.test(text) ? text : srtToVtt(text);
                if (!/-->/.test(vtt)) return { success: false, error: 'The downloaded file has no subtitle cues' };
                fs.writeFileSync(cachedW, vtt, 'utf8');
                return { success: true, path: cachedW };
            } catch (e) {
                return { success: false, error: `Failed to save subtitle: ${e.message}` };
            }
        }
        const key = apiKey || apiKeyFrom(loadSettings);
        if (!key) return { success: false, error: 'No subtitles API key configured' };
        if (!fileId) return { success: false, error: 'No subtitle file id' };
        const cached = path.join(subtitleCacheDir(), `os-${fileId}.vtt`);
        if (fs.existsSync(cached)) return { success: true, path: cached, cached: true };

        const result = await downloadSubtitleSource(key, fileId);
        if (!result.success) return result;
        try {
            const text = decodeSubtitle(await fetchBuffer(result.link));
            const vtt = /^\s*WEBVTT/.test(text) ? text : srtToVtt(text);
            if (!/-->/.test(vtt)) return { success: false, error: 'The downloaded file has no subtitle cues' };
            fs.writeFileSync(cached, vtt, 'utf8');
            return { success: true, path: cached, remaining: result.remaining };
        } catch (e) {
            return { success: false, error: `Failed to save subtitle: ${e.message}` };
        }
    }

    // AI subtitles in `targetLang` from the subtitle catalog (operator, Sat 19 Dec 2026): no Nemotron and no ASR pass.
    // A subtitle file in another language (English first, pickCatalogSource) is downloaded and its lines translated
    // with the translation step of the ASR pipeline (python-scripts/translate_cues.py -> vault-commander's
    // hf_translate.py: the same prompt, openai/gpt-oss-120b:cheapest). A film takes a minute or two, longer than one
    // web request may last, so this starts a job and answers its state; the client asks again until it is ready:
    //   { state: 'working', step: 'searching' | 'downloading' | 'translating', done, total }
    //   { state: 'ready', path, lang, from, translated, cues, release }
    //   { state: 'failed', error }   (said once; the next call starts again)
    ipcMain.handle('subtitles:ai-from-catalog', async (_e, p = {}) => {
        const target = baseLang(p.targetLang || 'fr');
        const id = p.tmdbId || p.title || '';
        if (!id) return { state: 'failed', error: 'No title to look subtitles up for.' };
        const key = [target, p.mediaType || 'movie', id, p.season ?? '', p.episode ?? ''].join('|');
        const job = _catalogJobs.get(key);
        if (job) {
            if (job.state === 'failed') _catalogJobs.delete(key);
            return job.state === 'ready' ? job.result : { ...job.status };
        }
        const entry = { state: 'working', status: { state: 'working', step: 'searching', done: 0, total: 0 }, result: null };
        _catalogJobs.set(key, entry);
        runCatalogJob(entry, p, target).catch((e) => {
            console.warn('[subtitles] AI subtitles from the catalog failed:', e.message);
            entry.state = 'failed';
            entry.status = { state: 'failed', error: e.message };
        });
        return { ...entry.status };
    });

    async function runCatalogJob(entry, p, target) {
        const langs = ['en', target, 'es', 'de', 'it', 'pt-br', 'nl'].filter((l, i, a) => a.indexOf(l) === i).join(',');
        const found = await searchSubtitles({ ...p, langs, limit: 5 });
        if (!found.success) throw new Error(found.error || 'Subtitle search failed');
        const src = pickCatalogSource(found.results, target);
        if (!src) throw new Error('No subtitles found for this title to translate.');
        entry.status = { state: 'working', step: 'downloading', done: 0, total: 0 };
        const got = await downloadTrack(src.fileId);
        if (!got.success) throw new Error(got.error || 'Subtitle download failed');
        const from = baseLang(src.lang);
        const base = { lang: target, from, release: src.release || null };
        if (from === target) {
            entry.result = { state: 'ready', path: got.path, translated: false, cues: null, ...base };
            entry.state = 'ready';
            return;
        }
        const safe = String(src.fileId).replace(/[^A-Za-z0-9._-]+/g, '_').slice(-120);
        const out = path.join(subtitleCacheDir(), `ai-catalog-${target}-${safe}.vtt`);
        const cues = vttToCues(fs.readFileSync(got.path, 'utf8'));
        if (!cues.length) throw new Error('The downloaded subtitle file has no lines.');
        if (!fs.existsSync(out)) {
            entry.status = { state: 'working', step: 'translating', done: 0, total: cues.length };
            const translated = await translateCues(cues, from, target, runTranslateScript, (done, total) => {
                entry.status = { state: 'working', step: 'translating', done, total };
            });
            fs.writeFileSync(out, cuesToVtt(translated), 'utf8');
        }
        entry.result = { state: 'ready', path: out, translated: true, cues: cues.length, ...base };
        entry.state = 'ready';
    }

    console.log('[subtitles] IPC handlers registered (find-subtitles, subtitles:search, subtitles:transcript, subtitles:ai-translated, subtitles:ai-from-catalog, download-subtitle-track).');
}

module.exports = { registerSubtitlesIpc, _decodeSubtitle: decodeSubtitle, _cuesToVtt: cuesToVtt, _translateCues: translateCues, _searchSubtitleSource: searchSubtitleSource, _episodeImdbIdIfLocked: episodeImdbIdIfLocked,
                   _withBackupSubtitles: withBackupSubtitles, _capPerLanguage: capPerLanguage,
                   _vttToCues: vttToCues, _pickCatalogSource: pickCatalogSource };
