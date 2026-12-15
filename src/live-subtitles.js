const path = require('path');
const os = require('os');
const { spawn } = require('child_process');
const readline = require('readline');
const fs = require('fs');
const { app } = require('electron');
const { pipeline } = require('stream/promises');
const { Transform } = require('stream');
const utils = require('./utils');

// The streaming ASR model (~2.5 GB) is NOT shipped in the installer. It's fetched
// on first use into userData/models/ (writable), the way apps download large
// runtime components after install. Dev machines may have it extracted in the repo.
//
// Engine: nvidia/nemotron-3.5-asr-streaming-0.6b (cache-aware streaming RNNT).
// The direct .nemo download below is only a *fast path* with a progress bar — if
// it fails (e.g. the asset is named differently in the repo), we fall through and
// let NeMo's from_pretrained() pull it from HF on the Python side instead.
const MODEL_REPO = 'nvidia/nemotron-3.5-asr-streaming-0.6b';
const TDT_NEMO_NAME = 'nemotron-3.5-asr-streaming-0.6b.nemo';
const TDT_URL = `https://huggingface.co/${MODEL_REPO}/resolve/main/${TDT_NEMO_NAME}?download=true`;

function userModelsDir() {
    return path.join(app.getPath('userData'), 'models');
}
function userNemoPath() {
    return path.join(userModelsDir(), TDT_NEMO_NAME);
}
function devExtractedDir() {
    const cfgNemotron = utils.resolveToolsDir('models', 'nemotron-3.5-asr-streaming-0.6b', 'model_config.yaml');
    if (fs.existsSync(cfgNemotron)) return path.dirname(cfgNemotron);
    const cfgParakeet = utils.resolveToolsDir('models', 'parakeet-tdt-0.6b-v3', 'model_config.yaml');
    if (fs.existsSync(cfgParakeet)) return path.dirname(cfgParakeet);
    return null;
}
function hfCacheNemo() {
    const base = path.join(os.homedir(), '.cache', 'huggingface', 'hub',
        `models--${MODEL_REPO.replace('/', '--')}`, 'snapshots');
    if (!fs.existsSync(base)) return null;
    for (const snap of fs.readdirSync(base)) {
        const dir = path.join(base, snap);
        try {
            for (const f of fs.readdirSync(dir)) if (f.endsWith('.nemo')) return path.join(dir, f);
        } catch (e) { /* ignore */ }
    }
    return null;
}
// True when the model is available somewhere the Python wrapper can load it.
function modelPresent() {
    return !!(devExtractedDir() || fs.existsSync(userNemoPath()) || hfCacheNemo());
}

let downloadPromise = null;
async function downloadModel() {
    const dest = userNemoPath();
    const tmp = dest + '.part';
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch (e) { /* ignore */ }

    console.log('[main:live-subs] downloading TDT model ->', dest);
    forward('live-subtitle-status', { status: 'downloading', percent: 0, receivedMB: 0, totalMB: 0 });

    const fetch = (await import('node-fetch')).default;
    const res = await fetch(TDT_URL, { redirect: 'follow' });
    if (!res.ok) throw new Error(`HTTP ${res.status} fetching model`);
    const total = Number(res.headers.get('content-length')) || 0;
    let received = 0;
    let lastPct = -1;
    const counter = new Transform({
        transform(chunk, enc, cb) {
            received += chunk.length;
            const pct = total ? Math.floor((received / total) * 100) : 0;
            if (pct !== lastPct) {
                lastPct = pct;
                forward('live-subtitle-status', {
                    status: 'downloading', percent: pct,
                    receivedMB: Math.floor(received / 1e6), totalMB: Math.floor(total / 1e6),
                });
            }
            cb(null, chunk);
        },
    });
    await pipeline(res.body, counter, fs.createWriteStream(tmp));
    fs.renameSync(tmp, dest);
    console.log('[main:live-subs] model download complete');
    forward('live-subtitle-status', { status: 'downloaded' });
}

// Resolves once the model exists locally; downloads it (once) if missing.
// A failed direct download is NOT fatal: NeMo's from_pretrained() on the Python
// side can fetch the model from Hugging Face itself. We just lose the progress
// bar, so we report it as a warning and let the daemon proceed.
function ensureModel() {
    if (modelPresent()) return Promise.resolve(true);
    if (!downloadPromise) {
        downloadPromise = downloadModel().then(() => true).catch((e) => {
            downloadPromise = null;
            console.warn('[main:live-subs] direct model download failed; falling back to NeMo/HF:', e.message);
            forward('live-subtitle-status', {
                status: 'warn',
                message: 'Fetching the model via NeMo instead (first run may take a few minutes).',
            });
            return true;
        });
    }
    return downloadPromise;
}

// A single long-lived Python daemon holds the (slow-loading) ASR model warm for
// the whole app session. We spawn it once — ideally ~3s after the UI loads via
// warm-live-subtitles — then drive it with start/stop JSON commands over stdin.
let daemon = null;
let daemonReady = false;

// The daemon holds the ASR model resident (~0.9 GB RSS plus VRAM). It used to be
// spawned at app start and only ever reaped on quit, so an idle app — and worse,
// the desktop app and the web server together — sat on two copies of it with
// nothing playing. Release it after a spell with no session; the next start pays
// the model load again, which is the right trade for an idle machine.
const IDLE_SHUTDOWN_MS = Number(process.env.VAULT_ASR_IDLE_MS) || 10 * 60 * 1000;
let idleTimer = null;

function cancelIdleShutdown() {
    if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
}

function armIdleShutdown() {
    cancelIdleShutdown();
    idleTimer = setTimeout(() => {
        idleTimer = null;
        if (!daemon) return;
        console.log(`[main:live-subs] idle for ${Math.round(IDLE_SHUTDOWN_MS / 60000)} min — releasing the ASR model`);
        shutdownLiveSubtitles();
    }, IDLE_SHUTDOWN_MS);
    if (idleTimer.unref) idleTimer.unref();
}
let lastSender = null;      // renderer to route cues/status to
let cueCount = 0;

function getPythonExe() {
    return utils.getRobustPythonExe();
}

function forward(channel, payload) {
    if (lastSender && !lastSender.isDestroyed()) {
        lastSender.send(channel, payload);
    }
}

function handleLine(line) {
    const marks = {
        cue: 'SUBTITLE_CUE:',
        status: 'LIVE_STATUS:',
        done: 'JSON_STATUS:',
        daemon: 'DAEMON:',
    };
    if (line.includes(marks.cue)) {
        try {
            const cue = JSON.parse(line.slice(line.indexOf(marks.cue) + marks.cue.length).trim());
            cueCount++;
            if (!cue.partial) {
                console.log(`[live-subs] FINAL #${cue.index} [${cue.start}-${cue.end}] ${JSON.stringify(cue.text)}`);
            }
            forward('live-subtitle-cue', cue);
        } catch (e) { /* ignore */ }
        return;
    }
    if (line.includes(marks.status)) {
        try {
            const data = JSON.parse(line.slice(line.indexOf(marks.status) + marks.status.length).trim());
            console.log(`[live-subs] status: ${data.status} — ${data.message || ''}`);
            forward('live-subtitle-status', data);
        } catch (e) { /* ignore */ }
        return;
    }
    if (line.includes(marks.done)) {
        try {
            const data = JSON.parse(line.slice(line.indexOf(marks.done) + marks.done.length).trim());
            console.log(`[live-subs] final: ${data.status} (cues: ${data.cues})`);
            forward('live-subtitle-status', { final: true, ...data });
        } catch (e) { /* ignore */ }
        return;
    }
    if (line.includes(marks.daemon)) {
        try {
            const data = JSON.parse(line.slice(line.indexOf(marks.daemon) + marks.daemon.length).trim());
            daemonReady = !!data.ready;
            console.log(`[live-subs] daemon ready=${daemonReady}`);
        } catch (e) { /* ignore */ }
        return;
    }
}

function ensureDaemon() {
    if (daemon) return;
    const script = utils.resolveScriptPath('live_subtitles.py');
    const pythonExe = getPythonExe();
    const env = utils.getPythonEnv({
        VAULT_MODEL_DIR: userModelsDir(),
    });

    console.log('[main:live-subs] warming daemon (loading model)...');
    daemon = spawn(pythonExe, ['-u', script, '--daemon'], { env, windowsHide: true });
    daemonReady = false;

    const rlOut = readline.createInterface({ input: daemon.stdout, terminal: false });
    const rlErr = readline.createInterface({ input: daemon.stderr, terminal: false });
    rlOut.on('line', handleLine);
    rlErr.on('line', (line) => { if (line.trim()) console.log(`[live-subs:stderr] ${line.trim()}`); });

    daemon.on('error', (err) => {
        console.error('[main:live-subs] daemon spawn error:', err);
        forward('live-subtitle-status', { final: true, status: 'FAILED', error: err.message });
    });
    daemon.on('close', (code) => {
        console.log(`[main:live-subs] daemon exited (code ${code})`);
        daemon = null;
        daemonReady = false;
    });
}

function sendCmd(obj) {
    ensureDaemon();
    try {
        if (daemon && daemon.stdin.writable) {
            daemon.stdin.write(JSON.stringify(obj) + '\n');
            return true;
        }
    } catch (e) {
        console.error('[main:live-subs] sendCmd failed:', e.message);
    }
    return false;
}

const aiSubtitles = require('./ai-subtitles');

function registerLiveSubtitlesHandlers(ipcMain) {
    ipcMain.handle('warm-live-subtitles', async (event) => {
        lastSender = event.sender;
        return { success: true, ready: true, modelPresent: true };
    });

    ipcMain.handle('start-live-subtitles', async (event, { videoPath, langs, volumeBoost, startTime, translateTo, translateFrom = 'en', translateEngine = 'hf', writeSrt, audioIndex, separate } = {}) => {
        if (!videoPath) {
            return { success: false, error: 'No playback source for live subtitles.' };
        }
        lastSender = event.sender;

        // Check settings for permanent subtitle storage
        let savePermanently = false;
        try {
            const settingsFile = path.join(app.getPath('userData'), 'vault-settings.json');
            if (fs.existsSync(settingsFile)) {
                const s = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
                savePermanently = !!s.saveAiSubtitles;
            }
        } catch (_) {}

        forward('live-subtitle-status', { status: 'started', videoPath });

        // Dispatch asynchronous vw better-subtitles job
        aiSubtitles.runBetterSubtitles({
            videoPath,
            savePermanently,
            translateTo: translateTo || (Array.isArray(langs) ? langs[0] : null),
            translateFrom,
            translateEngine,
            audioIndex: Number.isInteger(audioIndex) ? audioIndex : null,
            onProgress: (statusData) => {
                forward('live-subtitle-status', { videoPath, ...statusData });
            },
            onCue: (cue) => {
                forward('live-subtitle-cue', { videoPath, ...cue });
            }
        }).then(result => {
            console.log('[live-subs] vw better-subtitles finished:', result);
            forward('live-subtitle-status', {
                final: true,
                status: 'SUCCESS',
                videoPath,
                cues: result.cuesCount,
                path: result.path,
                srtPath: result.srtPath
            });
        }).catch(err => {
            console.error('[live-subs] vw better-subtitles error:', err);
            forward('live-subtitle-status', {
                final: true,
                status: 'FAILED',
                videoPath,
                error: err.message
            });
        });

        return { success: true, ready: true };
    });

    ipcMain.handle('stop-live-subtitles', async () => {
        try { aiSubtitles.cleanupAllAiSubtitles(); } catch (_) {}
        return { success: true };
    });
}

// Cleanly shut down subtitle processes and purge temp files on app quit
function shutdownLiveSubtitles() {
    cancelIdleShutdown();
    try { aiSubtitles.cleanupAllAiSubtitles(); } catch (_) {}
    if (daemon) {
        try { daemon.stdin.write(JSON.stringify({ cmd: 'quit' }) + '\n'); } catch (e) { /* noop */ }
        try { daemon.kill(); } catch (e) { /* noop */ }
        daemon = null;
    }
}

module.exports = { registerLiveSubtitlesHandlers, shutdownLiveSubtitles };
