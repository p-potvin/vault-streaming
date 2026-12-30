// web/devices.js — per-device settings and watch history for the web client (operator, Sat 21 Nov 2026).
//
// A device is its tailnet address. The web client is reached through greencloud's nginx, which admits only the
// tailnet (100.64.0.0/10) and passes the viewer's address as X-Real-IP; that header is trusted only when the request
// itself comes from greencloud or this machine. Requests from this machine without it (the desktop app's own data,
// a local browser) keep the shared files.
//
// Per device: the settings (get-settings / save-settings: language, subtitles, the Library…), the watch history
// (watch-history:*) and the taste history (taste:*, written by web/device-taste.js), kept in
// <userData>/devices/<address>/ — the same file names as the shared ones, served by their own copies of
// src/watch-history.js and src/taste-history.js. A device seen for the first time starts with a copy of the shared
// settings (they carry the service keys) without the PC's Library and ratings, and an empty history. Everything else (catalog, Moments, debrid, subtitles
// cache) stays shared.
//
// The iOS app names its device itself (X-VW-Device: its install id, operator Wed 16 Dec 2026: "the library/settings/
// history needs to be separated by device"): a phone that does not come through the tailnet (or shares an address)
// still gets its own history. The first time an app device is seen, it starts from the history its address had.

const child_process = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { IpcBridge } = require('./ipc-bridge');
const { attachTaste } = require('./device-taste');

const TRUSTED_PROXIES = new Set(['100.73.93.84', '127.0.0.1', '::1', '::ffff:127.0.0.1']);   // greencloud, loopback
const TAILNET = /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}$/;              // 100.64.0.0/10
const PER_DEVICE = new Set(['get-settings', 'save-settings']);
// what the PC's viewer likes and watches: never the start of another device, whose taste is read from these
const PERSONAL = ['library', 'myRatings', 'myEpisodeRatings', 'followedShows', 'people', 'seriesSkip', 'playbackPositions', 'tvFollowing', 'tvPreferences'];
const isPerDevice = (channel) => PER_DEVICE.has(channel) || channel.startsWith('watch-history:') || channel.startsWith('taste:');
const APP_DEVICE = /^[A-Za-z0-9][A-Za-z0-9_-]{5,63}$/;

const appVersion = () => { try { return require('../package.json').version; } catch (_) { return '0'; } };

function localTailnetIps() {
    const out = new Set();
    try {
        for (const ifaces of Object.values(os.networkInterfaces())) {
            for (const iface of ifaces || []) {
                if (iface && iface.family === 'IPv4' && !iface.internal && TAILNET.test(iface.address)) {
                    out.add(iface.address);
                }
            }
        }
    } catch (_) { /* ignore */ }
    return out;
}

/**
 * The device a request comes from ('' = this machine / shared data): the app's own device id, else its address.
 * '' is only for a request that is surely from this machine. Anything that can't be told (not a tailnet address, a
 * malformed device id) is another device, `other-<address>`: some devices are not the operator's, and '' would hand
 * them the PC's history and taste, and write theirs into it (michael, Thu, 24 Dec 2026).
 */
function deviceOf(req, selfIps = localTailnetIps()) {
    const named = String(req.get('x-vw-device') || '').trim();
    if (APP_DEVICE.test(named)) return `app-${named}`;
    const address = addressOf(req, selfIps);
    if (address) return address;
    const { peer, forwarded } = cameFrom(req);
    const from = forwarded || peer;
    const here = selfIps.has(from) || (!forwarded && (peer === '127.0.0.1' || peer === '::1'));
    return here && !named ? '' : `other-${from.replace(/[^A-Za-z0-9._-]/g, '_') || 'unknown'}`;
}

function cameFrom(req) {
    const peer = String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');
    const forwarded = TRUSTED_PROXIES.has(peer) ? String(req.get('x-real-ip') || '').trim() : '';
    return { peer, forwarded };
}

/** The tailnet address a request comes from ('' = this machine / not the tailnet). */
function addressOf(req, selfIps = localTailnetIps()) {
    const peer = String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');
    const forwarded = TRUSTED_PROXIES.has(peer) || TRUSTED_PROXIES.has(req.socket.remoteAddress)
        ? String(req.get('x-real-ip') || '').trim() : '';
    const ip = forwarded || peer;
    return TAILNET.test(ip) && !selfIps.has(ip) ? ip : '';
}

/** A request greencloud's nginx passed on (streaming.vaultwares.ca), which adds its own CORS headers. */
function viaProxy(req) {
    const peer = String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');
    return (TRUSTED_PROXIES.has(peer) || TRUSTED_PROXIES.has(req.socket.remoteAddress)) && !!req.get('x-real-ip');
}

/** A second copy of a module that keeps its file and cache in module state (the watch history, the taste history). */
function ownCopy(name) {
    const modPath = require.resolve(name);
    const shared = require.cache[modPath];
    delete require.cache[modPath];
    const copy = require(modPath);
    if (shared) require.cache[modPath] = shared; else delete require.cache[modPath];
    return copy;
}

function createDevices({ userData, loadSharedSettings, envExtras }) {
    const root = path.join(userData, 'devices');
    const bridges = new Map();   // ip -> IpcBridge
    const names = new Map();     // ip -> tailnet machine name (for the log)

    function nameOf(ip) {
        if (names.has(ip)) return names.get(ip);
        names.set(ip, ip);
        if (!TAILNET.test(ip)) return ip;   // an app device: its id is its name
        try {
            const exe = process.platform === 'win32' ? 'C:\\Program Files\\Tailscale\\tailscale.exe' : 'tailscale';
            const out = child_process.execFileSync(exe, ['whois', '--json', ip], { timeout: 5000, windowsHide: true });
            const who = JSON.parse(String(out));
            const n = (who.Node && (who.Node.ComputedName || who.Node.Name)) || ip;
            names.set(ip, String(n).replace(/\.$/, ''));
        } catch (_) { /* tailscale not answering: the address is the name */ }
        return names.get(ip);
    }

    const dirOf = (key) => path.join(root, key.replace(/[^A-Za-z0-9._-]/g, '_'));

    function bridgeFor(ip, seedFrom = '') {
        if (bridges.has(ip)) return bridges.get(ip);
        const dir = dirOf(ip);
        const settingsPath = path.join(dir, 'vault-settings.json');
        const seedDir = seedFrom ? dirOf(seedFrom) : '';
        if (seedDir && !fs.existsSync(dir) && fs.existsSync(path.join(seedDir, 'vault-settings.json'))) {
            // an app device seen for the first time: it keeps what its address had (settings, history)
            // (its taste history is made from those: that database may be open)
            fs.cpSync(seedDir, dir, { recursive: true, filter: (f) => !/-taste\.db/.test(path.basename(f)) });
            console.log(`[web:devices] new device ${ip}: started from ${nameOf(seedFrom)} (${seedFrom})`);
        }
        fs.mkdirSync(dir, { recursive: true });
        if (!fs.existsSync(settingsPath)) {
            // a new device: the shared settings (service keys, language), its own history from now on
            const shared = { ...loadSharedSettings() };
            delete shared.tmdbBearerToken;   // from the environment, re-added on every load
            for (const key of PERSONAL) delete shared[key];
            fs.writeFileSync(settingsPath, JSON.stringify(shared, null, 2), 'utf8');
            console.log(`[web:devices] new device ${nameOf(ip)} (${ip}): settings copied, history starts empty`);
        }
        const loadSettings = () => {
            try { return { ...JSON.parse(fs.readFileSync(settingsPath, 'utf8')), ...envExtras() }; }
            catch (_) { return { folders: [], ...envExtras() }; }
        };
        const saveSettings = async (s) => {
            try {
                const out = { ...s };
                delete out.tmdbBearerToken;
                await fs.promises.writeFile(settingsPath, JSON.stringify(out, null, 2), 'utf8');
                return true;
            } catch (e) { console.error(`[web:devices] ${ip}: settings not saved:`, e.message); return false; }
        };
        const bridge = new IpcBridge();
        bridge.ipcMain.handle('get-settings', () => loadSettings());
        bridge.ipcMain.handle('save-settings', async (_e, s) => saveSettings(s));
        const history = ownCopy('../src/watch-history');
        history.registerWatchHistoryHandlers(bridge.ipcMain, { getPath: () => dir });
        bridge.flushHistory = history.flushNow;
        try {
            // the first time, what this device already watched, rated and listed; from then on, what it reports
            const taste = ownCopy('../src/taste-history');
            taste.registerTasteHandlers(bridge.ipcMain, { getPath: () => dir, getVersion: appVersion, on: () => { } }, 'vault-streaming');
            if (taste.database()) {
                bridge.notForMe = taste.notForMe;
                taste.importWatchHistory(history.loadHistory);
                const s = loadSettings();
                taste.syncMarks({ ratings: s.myRatings, library: s.library, episodeRatings: s.myEpisodeRatings });
                const finish = attachTaste(bridge, taste);
                bridge.closeTaste = () => { finish(); taste.close(); };
            }
        } catch (e) { console.warn(`[web:devices] ${nameOf(ip)}: no taste history (${e.message})`); }
        bridges.set(ip, bridge);
        console.log(`[web:devices] ${nameOf(ip)} (${ip}): ${dir}`);
        return bridge;
    }

    /** The bridge to run `channel` on for this request, or null for the shared one. */
    function route(req, channel) {
        if (!isPerDevice(channel)) return null;
        const key = deviceOf(req);
        return key ? bridgeFor(key, key.startsWith('app-') ? addressOf(req) : '') : null;
    }

    /** What the asking device marked "not for me", from its own taste history (null = this machine: the shared one). */
    function notForMe(req) {
        const own = route(req, 'taste:events');
        return own ? (own.notForMe ? own.notForMe() : []) : null;
    }

    function flushAll() {
        for (const b of bridges.values()) {
            try { b.flushHistory && b.flushHistory(); } catch (_) { }
            try { b.closeTaste && b.closeTaste(); } catch (_) { }
        }
    }

    return { route, notForMe, deviceOf, nameOf, flushAll };
}

module.exports = { createDevices, deviceOf, addressOf, isPerDevice, viaProxy, localTailnetIps };
