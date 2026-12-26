// web/moments-guard.js — Moments (vault-raggae's transcript and search vectors) stays off while another device watches
// (operator, Mon 14 Dec 2026: "we can stop embedding completely whenever the device is not the PC itself").
//
// Why: a play on the iPad stuttered. Every web play is transcoded on this PC from a source pulled through the stream resolver's VPN,
// and Moments read the same title a second time (or a lighter copy) through that same path, with its models on the
// same GPU, after 15 s of playback. Two parts:
//
//   * a play on another device is never handed to Moments: skipIndexing() answers moments:index-playback with a
//     skip, and the page itself drops electronAPI.indexPlayback (the remote-device flag server.js puts in the page),
//     so the client does not resolve a lighter copy through the stream resolver either;
//   * while another device plays (an HLS segment or a transcode request in the last ACTIVE_MS), Moments reads already
//     running (a play on this PC queued them) are paused, through the same checkpointed pause the desktop app sends
//     when it closes. They are resumed once nothing has played elsewhere for ACTIVE_MS, and only if this server paused
//     some: what the desktop app paused on its own close stays paused until it starts again.
//
// A play from this machine (the desktop app, or a browser on this PC) is untouched.

const { deviceOf } = require('./devices');

const ACTIVE_MS = 2 * 60 * 1000;       // a device that asked for video this recently is watching
const REPAUSE_MS = 60 * 1000;          // while it watches, pause again this often (a read started meanwhile)

function createMomentsGuard({ raggae = require('../src/raggae'), now = () => Date.now(), deviceOfReq = deviceOf } = {}) {
    let lastRemotePlay = 0;
    let lastPause = 0;
    let pausing = null;
    const pausedByUs = new Set();

    /** The answer to moments:index-playback for this request, or null to let it through. */
    function skipIndexing(req, channel) {
        if (channel !== 'moments:index-playback') return null;
        const ip = deviceOfReq(req);
        if (!ip) return null;
        return { success: false, skipped: 'played on another device: Moments reads what plays on this PC only' };
    }

    /** True when the page is loaded by another device (server.js marks the page, web-overrides.js reads the mark). */
    function isRemote(req) {
        return !!deviceOfReq(req);
    }

    /** A video request (HLS segment, transcode): from another device, Moments reads running here are paused. */
    function notePlayback(req) {
        if (!deviceOfReq(req)) return;
        const t = now();
        lastRemotePlay = t;
        if (pausing || t - lastPause < REPAUSE_MS) return;
        lastPause = t;
        pausing = Promise.resolve(raggae.pauseStreams())
            .then((r) => {
                const paused = r && Array.isArray(r.paused) ? r.paused : [];
                for (const k of paused) pausedByUs.add(k);
                if (paused.length) console.log(`[web:moments] another device is playing: paused ${paused.join(', ')}`);
            })
            .catch(() => { })
            .finally(() => { pausing = null; });
    }

    /** Called every few seconds: resume what was paused here once no other device has played for ACTIVE_MS. */
    async function tick() {
        if (!pausedByUs.size || pausing || now() - lastRemotePlay < ACTIVE_MS) return;
        const keys = [...pausedByUs];
        pausedByUs.clear();
        lastPause = 0;
        try {
            const r = await raggae.resumeStreams();
            const resumed = r && Array.isArray(r.resumed) ? r.resumed : [];
            console.log(`[web:moments] nothing playing elsewhere: resumed ${resumed.length ? resumed.join(', ') : '(none)'}` +
                ` (paused here: ${keys.join(', ')})`);
        } catch (_) { /* gateway down: its reads stay checkpointed */ }
    }

    return { skipIndexing, isRemote, notePlayback, tick, _state: () => ({ lastRemotePlay, pausedByUs: [...pausedByUs] }) };
}

module.exports = { createMomentsGuard, ACTIVE_MS, REPAUSE_MS };
