// tests/helpers/live-server.js — the verify_* scripts check the real web server (web/server.js on 127.0.0.1:8722) in a
// real browser; they need it running and its token (VW_WEB_TOKEN, never in the repo). Without either they say so
// and stop with success: they are checks run by hand on the PC, not unit tests.
//
//   await require('./helpers/live-server').requireLiveServer('verify_live_player');

async function requireLiveServer(name, { port = 8722 } = {}) {
    const token = process.env.VW_WEB_TOKEN || '';
    let why = null;
    if (!token) {
        why = 'VW_WEB_TOKEN is not set';
    } else {
        try {
            const r = await fetch(`http://127.0.0.1:${port}/api/health`, { headers: { 'x-vw-token': token }, signal: AbortSignal.timeout(3000) });
            if (!r.ok) why = `the web server answered HTTP ${r.status}`;
        } catch (e) {
            why = `no web server on 127.0.0.1:${port} (${e.cause && e.cause.code || e.message})`;
        }
    }
    if (why) {
        console.log(`SKIPPED ${name}: ${why}. Run it on the PC with the app running and VW_WEB_TOKEN set.`);
        process.exit(0);
    }
    return token;
}

module.exports = { requireLiveServer };
