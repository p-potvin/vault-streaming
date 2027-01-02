// web/server.js — Vault Streaming, served to a browser.
//
// Boots the existing src/ IPC handlers headlessly (see electron-shim.js), serves
// the existing index.html / js / css untouched, and exposes the IPC surface as
// POST /api/invoke + an SSE event stream. The renderer is not modified: a small
// client-side shim (public/electron-api-shim.js) recreates `window.electronAPI`
// on top of those two endpoints.
//
//   npm run web            → http://127.0.0.1:8722
//   VW_WEB_HOST=0.0.0.0 VW_WEB_TOKEN=<secret> npm run web   → LAN, token-gated

const path = require('path');
const fs = require('fs');
const os = require('os');
const child_process = require('child_process');
const express = require('express');
const utils = require('../src/utils');

const serverLog = require('./server-log');
serverLog.install();

const ROOT = path.join(__dirname, '..');

// ── .env (mirrors main.js loadEnv) ──────────────────────────────────────────
function loadEnv() {
    const candidates = [
        path.join(process.cwd(), '.env'),
        path.join(ROOT, '.env'),
        path.join(ROOT, '..', '.env'),
    ];
    for (const envPath of candidates) {
        try {
            if (!fs.existsSync(envPath)) continue;
            console.log('[web:env] Loading environment variables from:', envPath);
            for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
                const trimmed = line.trim();
                if (!trimmed || trimmed.startsWith('#')) continue;
                const idx = line.indexOf('=');
                if (idx < 1) continue;
                const key = line.slice(0, idx).trim();
                const value = line.slice(idx + 1).trim();
                if (key && !process.env[key]) process.env[key] = value;
            }
            return;
        } catch (e) {
            console.error('[web:env] Failed to load .env from:', envPath, e.message);
        }
    }
}
loadEnv();

// Must happen before anything under src/ is required.
const { install: installElectronShim, USER_DATA } = require('./electron-shim');
installElectronShim();

const { IpcBridge, encode } = require('./ipc-bridge');
const { limitSearchResult, maxGB, maxHeight } = require('./source-limits');

// ── Settings (mirrors main.js; same file as the desktop app) ────────────────
const userStateSync = require('../src/user-state-sync');
const settingsPath = path.join(USER_DATA, 'vault-settings.json');
function loadSettings() {
    let settings = { folders: [], mutePreviews: false, tmdbBearerToken: process.env.TMDB_BEARER_TOKEN };
    try {
        if (fs.existsSync(settingsPath)) {
            settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
            if (settings.mutePreviews === undefined) settings.mutePreviews = false;
            settings.tmdbBearerToken = process.env.TMDB_BEARER_TOKEN;
        }
    } catch (e) {
        console.warn('[web:settings] Could not read settings:', e.message);
    }
    try { userStateSync.mergeIntoSettings(settings); } catch (e) { console.warn('[web:settings] user-state merge failed:', e.message); }
    return settings;
}
async function saveSettings(settings) {
    try {
        await fs.promises.mkdir(USER_DATA, { recursive: true });
        await fs.promises.writeFile(settingsPath, JSON.stringify(settings, null, 2), 'utf8');
        userStateSync.pushFromSettings(settings).catch((e) => console.warn('[web:settings] user-state push failed:', e.message));
        return true;
    } catch (e) {
        console.error('[web:settings] Failed to save settings:', e.message);
        return false;
    }
}

// ── Register the real handlers, unmodified ──────────────────────────────────
const bridge = new IpcBridge();
const ipcMain = bridge.ipcMain;

const { registerSystemIpc } = require('../src/ipc/system.ipc');
const { registerMediaIpc } = require('../src/ipc/media.ipc');
const { registerSubtitlesIpc } = require('../src/ipc/subtitles.ipc');
const { registerTranscodeIpc } = require('../src/ipc/transcode.ipc');
const { registerClipIpc } = require('../src/ipc/clip.ipc');
const { registerTrailerCacheIpc } = require('../src/ipc/trailer-cache.ipc');
const { registerAudioTracksIpc } = require('../src/ipc/audio-tracks.ipc');
const { registerMomentsIpc } = require('../src/ipc/moments.ipc');
const { registerDebridStatsIpc } = require('../src/telemetry/debrid-stats');
const { registerNormalizationHandlers } = require('../src/normalization');
const catalogHandlers = require('../src/catalog');
const debridHandlers = require('../src/debrid');
const watchHistoryHandlers = require('../src/watch-history');
const liveSubtitlesHandlers = require('../src/live-subtitles');
const { electronShim } = require('./electron-shim');

registerSystemIpc(ipcMain, settingsPath, loadSettings, saveSettings);
registerMediaIpc(ipcMain);
registerSubtitlesIpc(ipcMain, settingsPath, loadSettings);
registerTranscodeIpc(ipcMain);
registerClipIpc(ipcMain);
registerTrailerCacheIpc(ipcMain);
registerAudioTracksIpc(ipcMain);
registerMomentsIpc(ipcMain);
registerDebridStatsIpc(ipcMain);
registerNormalizationHandlers(ipcMain);
catalogHandlers.registerCatalogHandlers(ipcMain);
require('../src/people').registerPeopleHandlers(ipcMain);     // person pages, a title's people, people search
require('../src/for-you').registerForYouHandlers(ipcMain);   // Discover's For You rows (the iOS app)
debridHandlers.registerDebridHandlers(ipcMain);
watchHistoryHandlers.registerWatchHistoryHandlers(ipcMain, electronShim.app);
liveSubtitlesHandlers.registerLiveSubtitlesHandlers(ipcMain);

// Taste history (the desktop app's own file) and the profile built from it, sent to the shared store (src/taste-profile.js).
// This server is always on, so it is the one that sends; never from scratch data (tests).
const tasteHistory = require('../src/taste-history');
tasteHistory.registerTasteHandlers(ipcMain, electronShim.app, 'vault-streaming');
const closeTaste = require('./device-taste').attachTaste(bridge, tasteHistory);   // a browser on this PC
if (!process.env.VW_WEB_USERDATA && process.env.VW_TASTE_PUBLISH !== '0') {
    require('../src/taste-profile').startPublisher({ history: tasteHistory, loadSettings });
}

console.log(`[web:bridge] ${bridge.channels().length} IPC channels registered`);

// Per-device settings and watch history (web/devices.js): each tailnet device its own, this machine the shared ones
const devices = require('./devices').createDevices({
    userData: USER_DATA,
    loadSharedSettings: loadSettings,
    envExtras: () => ({ tmdbBearerToken: process.env.TMDB_BEARER_TOKEN }),
});

// the audio language each device last asked to play in: the iPhone and iPad apps do not send theirs with a search
require('../src/debrid/search').offerOnly(require('./source-limits').allows);
const audioLangs = new Map();    // device -> 'en' | 'fr' | 'multi'
const shownLangs = new Map();    // device -> the language its app is shown in ('fr-CA', 'en-US'), as its last requests said
async function audioLangOf(req) {
    const device = devices.deviceOf(req);
    if (audioLangs.has(device)) return audioLangs.get(device);
    const own = devices.route(req, 'get-settings');
    const settings = own ? (await own.invoke('get-settings', [], 'server')).result : loadSettings();
    return (settings && settings.streamLang) || 'en';
}
const deviceName = (req) => devices.nameOf(devices.deviceOf(req) || 'this PC');

// Moments off while another device watches (web/moments-guard.js)
const momentsGuard = require('./moments-guard').createMomentsGuard();
setInterval(() => { momentsGuard.tick(); }, 15000).unref();

// ── App ─────────────────────────────────────────────────────────────────────
const app = express();
app.disable('x-powered-by');

const HOST = process.env.VW_WEB_HOST || '127.0.0.1';
const PORT = parseInt(process.env.VW_WEB_PORT || '8722', 10);
const TOKEN = process.env.VW_WEB_TOKEN || '';

// Token gate. Off when unset AND bound to loopback; refuses to start wide open.
if (!TOKEN && HOST !== '127.0.0.1' && HOST !== 'localhost') {
    console.error('[web:auth] VW_WEB_HOST is not loopback and VW_WEB_TOKEN is unset.');
    console.error('[web:auth] Refusing to expose the client (and your service keys) unauthenticated.');
    process.exit(1);
}

// a Google Cast device playing what the iOS app sent it: a ticket in the path, HLS and its subtitles only (web/cast-tickets.js)
const castTickets = require('./cast-tickets');
app.use(castTickets.middleware);

// the iOS app's video straight from this PC, not through greencloud (web/direct-video.js)
const directVideo = require('./direct-video');
const direct = directVideo.createDirectVideo({ baseUrl: directVideo.ownBaseUrl(HOST, PORT) });
app.use(direct.open);

app.use((req, res, next) => {
    if (!TOKEN || req.vwCast) return next();
    const supplied = req.get('x-vw-token')
        || req.query.token
        || (req.headers.cookie || '').match(/(?:^|;\s*)vw_token=([^;]+)/)?.[1];
    if (supplied === TOKEN) {
        if (req.query.token) res.setHeader('Set-Cookie', `vw_token=${TOKEN}; Path=/; HttpOnly; SameSite=Lax`);
        return next();
    }
    res.status(401).type('text/plain').send('Unauthorized — append ?token=<VW_WEB_TOKEN> to the URL once.');
});

app.use(direct.playlist);

app.use(express.json({ limit: '64mb' }));

// ── index.html, with the shim injected ──────────────────────────────────────
// Served from the repo's own index.html so the desktop and web clients can
// never drift apart. Two scripts are spliced in: the electronAPI shim (before
// the first renderer script, since the renderer reads it at load) and the web
// overrides (after the last, so it can patch what the renderer defined).
//
// The renderer's own js/ and css/ links carry ?v=<version> here: a Safari tab on the iPad kept an older player bar
// (Mon, 14 Dec 2026) while the home-screen app had the new one, so each release changes the URLs it loads.
const SHIM_TAG = '<script src="/__vw/electron-api-shim.js"></script>\n  ';
const OVERRIDES_TAG = '\n  <script src="/__vw/web-overrides.js" defer></script>';
// another tailnet device (not this PC): web-overrides.js turns Moments off for the page (web/moments-guard.js)
const REMOTE_TAG = '<script>window.__vwRemoteDevice = true;</script>\n  ';

function appVersion() {
    try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version || '0'; }
    catch (_) { return '0'; }
}

function renderIndex({ remote = false } = {}) {
    let html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    const v = encodeURIComponent(appVersion());
    html = html.replace(/(<script\s[^>]*src="(?:js|css)\/[^"?]+)"/g, `$1?v=${v}"`)
        .replace(/(<link\s[^>]*href="(?:js|css)\/[^"?]+)"/g, `$1?v=${v}"`);
    const first = html.indexOf('<script src="js/');
    const lastOpen = html.lastIndexOf('<script src="js/');
    if (first === -1 || lastOpen === -1) {
        throw new Error('[web] Could not locate renderer <script src="js/..."> tags in index.html');
    }
    const lastEnd = html.indexOf('</script>', lastOpen) + '</script>'.length;
    // Splice back-to-front so the first offset stays valid.
    html = html.slice(0, lastEnd) + OVERRIDES_TAG + html.slice(lastEnd);
    html = html.slice(0, first) + (remote ? REMOTE_TAG : '') + SHIM_TAG + html.slice(first);
    return html;
}

app.get(['/', '/index.html'], (req, res) => {
    try {
        res.setHeader('Cache-Control', 'no-cache');
        res.type('html').send(renderIndex({ remote: momentsGuard.isRemote(req) }));
    } catch (e) {
        console.error('[web] index render failed:', e);
        res.status(500).type('text/plain').send(e.message);
    }
});

// ── Static assets, straight off the repo ────────────────────────────────────
app.use('/__vw', express.static(path.join(__dirname, 'public')));
app.use('/js', express.static(path.join(ROOT, 'js')));
app.use('/css', express.static(path.join(ROOT, 'css')));
app.use('/public', express.static(path.join(ROOT, 'public')));
app.use('/build', express.static(path.join(ROOT, 'build')));
app.use('/vaultwares-themes', express.static(path.join(ROOT, 'vaultwares-themes')));
// index.html pulls flag-icons from node_modules; expose only that package.
app.use('/node_modules/flag-icons', express.static(path.join(ROOT, 'node_modules', 'flag-icons')));
// Cached trailers (src/trailers.js): <id>.h264.mp4 for clients without AV1 (web/trailer-h264-route.js), then the .mp4
// files only, with Range support for <video> seeking.
require('./trailer-h264-route').registerTrailerH264Route(app);
app.use('/trailers', (req, res, next) => (/^\/[A-Za-z0-9_-]{6,20}\.mp4$/.test(req.path) ? next() : res.status(404).end()),
    express.static(require('../src/trailers').cacheDir(), { index: false, dotfiles: 'deny', fallthrough: false, maxAge: '30d' }));

// ── IPC over HTTP ───────────────────────────────────────────────────────────
// ── pictures from the gateway's local copies (src/image-links.js): clients never reach the gateway themselves ──
const imageLinks = require('../src/image-links');
const { RAGGAE_URL } = require('../src/raggae');

async function proxyGatewayImage(gatewayPath, res) {
    try {
        const r = await fetch(`${RAGGAE_URL}${gatewayPath}`, {
            headers: { 'X-VW-Project': 'vault-streaming' }, signal: AbortSignal.timeout(30000),
        });
        res.status(r.status);
        for (const h of ['content-type', 'cache-control', 'x-content-type-options', 'content-security-policy']) {
            const v = r.headers.get(h);
            if (v) res.setHeader(h, v);
        }
        res.send(Buffer.from(await r.arrayBuffer()));
    } catch (_) {
        res.status(502).end();
    }
}

app.get('/api/img', (req, res) => {
    const u = String(req.query.u || '');
    if (!imageLinks.CATALOG_PICTURE.test(u)) return res.status(400).end('Only catalog pictures');
    const w = parseInt(req.query.w, 10);
    proxyGatewayImage(`/v1/img?u=${encodeURIComponent(u)}${w > 0 && w <= 2000 ? `&w=${w}` : ''}`, res);
});

app.get(/^\/api\/artwork\/([A-Za-z0-9:._-]{1,120})$/, (req, res) => proxyGatewayImage(`/v1/artwork/${req.params[0]}`, res));

app.post('/api/invoke', async (req, res) => {
    const { channel } = req.body || {};
    // picture links come back from clients as this server's routes: stored data keeps the canonical URLs
    let args = (req.body || {}).args;
    if (Array.isArray(args)) {
        try { args = JSON.parse(imageLinks.fromWebLinks(JSON.stringify(args))); } catch (_) { /* sent as is */ }
    }
    if (typeof channel !== 'string') {
        return res.status(400).json({ ok: false, error: 'Missing channel' });
    }
    if (channel === 'cast:ticket') return res.json({ ok: true, result: castTickets.issue() });
    if (channel === 'cast:subtitles') {
        const [{ ticket, vtt } = {}] = Array.isArray(args) ? args : [];
        try { return res.json({ ok: true, result: castTickets.addSubtitles(ticket, vtt) }); }
        catch (e) { return res.json({ ok: false, error: e.message }); }
    }
    const clientId = req.get('x-vw-client') || 'anonymous';
    const skipped = momentsGuard.skipIndexing(req, channel);
    if (skipped) return res.type('application/json').send(encode({ ok: true, result: skipped }));
    if (channel === 'for-you:rows') {
        // the asking device's own "not for me" marks, never another's and never the client's word for them
        const [asked] = Array.isArray(args) ? args : [];
        // nor its word for being the PC: only the PC's rows follow the taste shared between the PC's apps
        const device = devices.deviceOf(req);
        args = [{ ...(asked && typeof asked === 'object' ? asked : {}), device,
            sharedTaste: device === '' && require('../src/raggae').gatewayIsLocal(),
            notForMe: devices.notForMe(req) || tasteHistory.notForMe() }];
    }
    const asked = Array.isArray(args) ? args[0] : null;
    if (asked && typeof asked === 'object') {
        const named = channel === 'probe-audio-tracks' ? asked.preferredLang : /^(debrid|rd)-stream-torrent$/.test(channel) ? asked.lang : null;
        if (['en', 'fr', 'multi'].includes(named)) audioLangs.set(devices.deviceOf(req), named);
        if (/^(en|fr)\b/.test(asked.language || '')) shownLangs.set(devices.deviceOf(req), asked.language);
        if (channel === 'search-torrents' && !asked.lang) args = [{ ...asked, lang: await audioLangOf(req) }];
    }
    const startedAt = Date.now();
    const payload = await (devices.route(req, channel) || bridge).invoke(channel, Array.isArray(args) ? args : [], clientId);
    serverLog.noteRequest({ device: deviceName(req), channel, args, ms: Date.now() - startedAt, payload });

    // Web-only playback limits. Applied to the result rather than inside the
    // handler so src/ stays shared with the desktop app, which has no such cap.
    if (payload.ok && channel === 'search-torrents') {
        payload.result = limitSearchResult(payload.result);
        // the iPhone and iPad apps show why only when the request itself fails; else "No media sources found"
        const r = payload.result;
        if (r && r.unaired && /^VaultStreaming-iOS\//.test(req.get('user-agent') || '')) {
            return res.json({ ok: false, error: /^fr/.test(shownLangs.get(devices.deviceOf(req)) || '') ? r.errorFr : r.error });
        }
    }

    res.type('application/json').send(imageLinks.toWebLinks(encode(payload)));
});

app.get('/api/channels', (_req, res) => res.json(bridge.channels()));

// ── Push channels over SSE ──────────────────────────────────────────────────
app.get('/api/events', (req, res) => {
    const clientId = req.query.client;
    if (!clientId) return res.status(400).end('Missing client id');

    res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
    });
    res.write('retry: 2000\n\n');

    const detach = bridge.subscribe(clientId, res);
    // Comment frames keep proxies and idle-timeout logic from closing the stream.
    const keepAlive = setInterval(() => { try { res.write(': ping\n\n'); } catch (_) { } }, 20000);

    req.on('close', () => {
        clearInterval(keepAlive);
        detach();
    });
});

// ── Local library media, with byte ranges ───────────────────────────────────
// The desktop build plays local files via file:///. A browser cannot, so the
// renderer's sanitizePath() is repointed here (see web-overrides.js) and this
// route streams the bytes — scoped to the vault roots so an open port can't be
// walked into an arbitrary-file read.
function allowedRoots() {
    const roots = (loadSettings().folders || []).map(f => f && f.path).filter(Boolean);
    const extra = (process.env.VW_WEB_MEDIA_ROOTS || '').split(/[;,]/).map(s => s.trim()).filter(Boolean);
    const subRoots = [
        path.join(USER_DATA, 'subtitles'),
        path.join(os.homedir(), 'Videos', 'Subtitles'),
        path.join(os.tmpdir(), 'vault-streaming'),
        os.tmpdir()
    ];
    return [...roots, ...extra, ...subRoots].map(r => path.resolve(r));
}

function isInsideAllowedRoot(target) {
    const resolved = path.resolve(target);
    return allowedRoots().some(root => {
        const rel = path.relative(root, resolved);
        return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
    });
}

const MIME = {
    '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mkv': 'video/x-matroska',
    '.webm': 'video/webm', '.avi': 'video/x-msvideo', '.mov': 'video/quicktime',
    '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.flac': 'audio/flac', '.opus': 'audio/opus',
    '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png',
    '.webp': 'image/webp', '.gif': 'image/gif', '.svg': 'image/svg+xml',
    '.vtt': 'text/vtt', '.srt': 'application/x-subrip', '.ass': 'text/plain',
};

// ── Direct-Stream Transmuxer for iOS / Apple Devices ──────────────────────────
// Repackages MKV streams with DTS/TrueHD audio into fragmented MP4 over HTTP
// with -c:v copy (zero video re-encoding, near-zero CPU load).
app.get('/api/stream/remux', (req, res) => {
    const streamUrl = req.query.url;
    if (!streamUrl) return res.status(400).send('Missing url parameter');

    const startTime = parseFloat(req.query.startTime || 0);
    const ffmpegPath = utils.getFFmpegPath ? utils.getFFmpegPath() : 'ffmpeg';

    const args = [];
    if (startTime > 0) {
        args.push('-ss', String(startTime));
    }
    args.push(
        '-i', streamUrl,
        '-map', '0:v:0',
        '-map', '0:a:0?',
        '-c:v', 'copy',
        '-c:a', 'aac',
        '-b:a', '256k',
        '-movflags', 'frag_keyframe+empty_moov+default_base_moof',
        '-f', 'mp4',
        'pipe:1'
    );

    res.writeHead(200, {
        'Content-Type': 'video/mp4',
        'Transfer-Encoding': 'chunked',
        'Accept-Ranges': 'none',
        'Cache-Control': 'no-cache'
    });

    const proc = child_process.spawn(ffmpegPath, args, { windowsHide: true });
    proc.stdout.pipe(res);
    proc.stderr.on('data', () => {});

    req.on('close', () => {
        try { proc.kill('SIGKILL'); } catch (_) { try { proc.kill(); } catch (__) {} }
    });
});

app.get('/api/media', (req, res) => {
    const target = req.query.path;
    if (!target) return res.status(400).end('Missing path');
    if (!isInsideAllowedRoot(target)) {
        console.warn('[web:media] Refused out-of-root read:', target);
        return res.status(403).end('Path is outside the configured vault roots');
    }

    let stat;
    try {
        stat = fs.statSync(target);
        if (!stat.isFile()) return res.status(404).end('Not a file');
    } catch (_) {
        return res.status(404).end('Not found');
    }

    const type = MIME[path.extname(target).toLowerCase()] || 'application/octet-stream';
    const range = req.get('range');

    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Type', type);
    // added by greencloud's nginx already when the request came through it (twice, browsers refuse the file)
    if (!require('./devices').viaProxy(req)) res.setHeader('Access-Control-Allow-Origin', '*');

    if (req.method === 'HEAD') {
        res.setHeader('Content-Length', stat.size);
        return res.status(200).end();
    }

    if (!range) {
        res.setHeader('Content-Length', stat.size);
        return fs.createReadStream(target).on('error', () => res.destroy()).pipe(res);
    }

    const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    if (!match) {
        res.setHeader('Content-Range', `bytes */${stat.size}`);
        return res.status(416).end();
    }
    let [, startRaw, endRaw] = match;
    let start, end;
    if (startRaw === '') {
        // Suffix range: "bytes=-N" means the LAST N bytes.
        const suffix = parseInt(endRaw, 10);
        if (!Number.isFinite(suffix) || suffix <= 0) {
            res.setHeader('Content-Range', `bytes */${stat.size}`);
            return res.status(416).end();
        }
        start = Math.max(0, stat.size - suffix);
        end = stat.size - 1;
    } else {
        start = parseInt(startRaw, 10);
        end = endRaw === '' ? stat.size - 1 : parseInt(endRaw, 10);
    }
    if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= stat.size) {
        res.setHeader('Content-Range', `bytes */${stat.size}`);
        return res.status(416).end();
    }
    end = Math.min(end, stat.size - 1);

    res.status(206);
    res.setHeader('Content-Range', `bytes ${start}-${end}/${stat.size}`);
    res.setHeader('Content-Length', end - start + 1);
    fs.createReadStream(target, { start, end }).on('error', () => res.destroy()).pipe(res);
});

// On-the-fly remux/transcode so browsers can play MKV/HEVC/lossless-audio sources.
require('./transcode-route').registerTranscodeRoute(app, { onPlayback: momentsGuard.notePlayback });
// Safari on iPhone / iPad: HLS (web/hls-route.js)
require('./hls-route').registerHlsRoute(app, { onPlayback: momentsGuard.notePlayback, deviceName });

app.get('/api/health', (_req, res) => res.json({
    ok: true,
    channels: bridge.channels().length,
    userData: USER_DATA,
    mediaRoots: allowedRoots(),
}));

// ── Boot ────────────────────────────────────────────────────────────────────
const server = app.listen(PORT, HOST, () => {
    const shown = HOST === '0.0.0.0' ? firstLanAddress() : HOST;
    console.log(`[web] Vault Streaming web client → http://${shown}:${PORT}${TOKEN ? '?token=<VW_WEB_TOKEN>' : ''}`);
    console.log(`[web] userData: ${USER_DATA}`);
    console.log(`[web] media roots: ${allowedRoots().join(' | ') || '(none configured)'}`);
});

function firstLanAddress() {
    for (const list of Object.values(os.networkInterfaces())) {
        for (const net of list || []) {
            if (net.family === 'IPv4' && !net.internal) return net.address;
        }
    }
    return 'localhost';
}

function cleanupVwTempFiles() {
    try {
        const tmp = os.tmpdir();
        const entries = fs.readdirSync(tmp);
        for (const entry of entries) {
            if (entry.startsWith('vw-') || entry.startsWith('vault-streaming')) {
                const full = path.join(tmp, entry);
                try {
                    fs.rmSync(full, { recursive: true, force: true });
                } catch (_) {}
            }
        }
    } catch (_) {}
}

function shutdown() {
    console.log('\n[web] Shutting down…');
    try { liveSubtitlesHandlers.shutdownLiveSubtitles(); } catch (_) { }
    try { watchHistoryHandlers.flushNow(); } catch (_) { }
    try { devices.flushAll(); } catch (_) { }
    try { closeTaste(); tasteHistory.close(); } catch (_) { }
    try { cleanupVwTempFiles(); } catch (_) { }
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.on('exit', () => { try { cleanupVwTempFiles(); } catch (_) {} });
