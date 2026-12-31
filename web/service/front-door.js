// web/service/front-door.js — this PC's own front door: https for the names it serves (Wed, 30 Dec 2026).
//
// streaming.vaultwares.ca used to be answered by greencloud's nginx, which passed every byte back and forth to this PC.
// Tailnet devices now get this PC's address for the name, and this program does what nginx did:
//   - https (HTTP/2, or 1.1) on 443 with the name's own certificate;
//   - tailnet devices and this PC only: any other connection is dropped before TLS (and by the firewall rule);
//   - adds the app's token, so no viewer handles it, and the viewer's address as X-Real-IP (the app trusts that header
//     from loopback only: web/devices.js). What a viewer sends under those names is removed.
//
// nginx also let every website read the answers (CORS *). Only a Cast receiver needs that: /cast/ keeps it, nothing else.
//
// The certificate is renewed on greencloud, where the public name points (Let's Encrypt checks it there, port 80). It is
// fetched over ssh once a day and used without a restart. When greencloud does not answer, the one on disk goes on.
//
// It also hands Comet (web/service/comet, which answers this PC only) to the tailnet as plain http on 5173, as OVH did: the
// TV plays those links itself.
//
// Another program of this PC: its name in VW_FRONT_SITES (.env), a certificate of its own on greencloud, and this PC's address
// for it in the tailnet's names (dnsmasq). Its trouble never stops the first name. Runs as the "Home Front Door" runnable.

const { execFile, execFileSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const http2 = require('http2');
const path = require('path');
const { pipeline } = require('stream');
const tls = require('tls');

const TAILNET = /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}$/;
const LOOPBACK = new Set(['127.0.0.1', '::1']);
const HOP = new Set(['connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'upgrade', 'te', 'trailer', 'http2-settings']);
const OURS = new Set(['host', 'x-real-ip', 'x-forwarded-for', 'x-forwarded-proto', 'x-forwarded-host', 'x-vw-token']);
const DAY_MS = 24 * 60 * 60 * 1000;

const peerOf = (socket) => String((socket && socket.remoteAddress) || '').replace(/^::ffff:/, '');
const allowed = (peer) => TAILNET.test(peer) || LOOPBACK.has(peer);

/** Passes a request on to a program of this PC and its answer back. */
function forward(req, res, { host, to = '127.0.0.1', port, headers: extra = {}, proto, cors, agent, log }) {
    const peer = peerOf(req.socket || (req.stream && req.stream.session.socket));
    const headers = {};
    for (const [k, v] of Object.entries(req.headers)) if (k[0] !== ':' && !HOP.has(k) && !OURS.has(k)) headers[k] = v;
    Object.assign(headers, { host, 'x-real-ip': peer, 'x-forwarded-for': peer, 'x-forwarded-proto': proto }, extra);

    const up = http.request({ host: to, port, method: req.method, path: req.url, headers, agent });
    up.on('response', (answer) => {
        const out = {};
        for (const [k, v] of Object.entries(answer.headers)) if (!HOP.has(k)) out[k] = v;
        if (cors) {
            out['access-control-allow-origin'] = '*';
            out['access-control-expose-headers'] = 'Content-Length, Content-Range';
        }
        if (res.destroyed || res.writableEnded) return answer.destroy();
        res.writeHead(answer.statusCode, out);
        if (req.method === 'HEAD') { answer.resume(); return res.end(); }
        pipeline(answer, res, () => { });
    });
    up.on('error', (e) => {
        if (res.destroyed) return;
        if (res.headersSent) return res.destroy ? res.destroy() : res.stream.close();
        log(`[front-door] ${host}: ${e.code || e.message}`);   // never the address asked for: Comet's carry keys
        res.writeHead(502, { 'content-type': 'text/plain' });
        res.end('The program behind this address is not answering');
    });
    res.on('close', () => { if (!up.destroyed && !res.writableFinished) up.destroy(); });   // the viewer left
    pipeline(req, up, () => { });
}

/** Plain http for the tailnet, passed on to `port` of this PC. */
function createPlainDoor({ port, name, log = console.log }) {
    const agent = new http.Agent({ keepAlive: true });
    const server = http.createServer((req, res) => forward(req, res, { host: req.headers.host || name, port, proto: 'http', agent, log }));
    server.on('connection', (socket) => { if (!allowed(peerOf(socket))) socket.destroy(); });
    server.requestTimeout = 0;
    return server;
}

/** `sites`: { name: { port, to (127.0.0.1), headers } }; `certs`: { name: { cert, key } } (PEM). */
function createFrontDoor({ sites, certs, log = console.log }) {
    const contexts = new Map();
    const setCert = (name, pem) => contexts.set(name, tls.createSecureContext(pem));
    for (const [name, pem] of Object.entries(certs)) setCert(name, pem);
    const agent = new http.Agent({ keepAlive: true });

    const server = http2.createSecureServer({
        allowHTTP1: true,
        SNICallback: (name, done) => {
            const ctx = contexts.get(String(name).toLowerCase());
            done(ctx ? null : new Error('unknown name'), ctx);
        },
    });
    server.on('connection', (socket) => { if (!allowed(peerOf(socket))) socket.destroy(); });
    server.on('tlsClientError', () => { });   // a scanner, or a client that left
    server.on('sessionError', () => { });
    server.setTimeout(0);                     // subtitles and events stay open and silent through a film
    server.requestTimeout = 0;

    server.on('request', (req, res) => {
        const host = String(req.headers[':authority'] || req.headers.host || '').toLowerCase().replace(/:\d+$/, '');
        const site = Object.prototype.hasOwnProperty.call(sites, host) ? sites[host] : null;
        if (!site) { res.writeHead(421, { 'content-type': 'text/plain' }); return res.end('Not served here'); }
        forward(req, res, { host, to: site.to, port: site.port, headers: site.headers, proto: 'https', cors: req.url.startsWith('/cast/'), agent, log });
    });
    return { server, setCert, hasCert: (name) => contexts.has(name) };
}

/** A usable certificate for `name` in PEM text (the chain, then its key): { cert, key, until }, or throws. */
function readPem(text, name) {
    const cert = (text.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) || []).join('\n');
    const key = (text.match(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]+?-----END [A-Z ]*PRIVATE KEY-----/) || [''])[0];
    if (!cert || !key) throw new Error('no certificate and key in it');
    const x = new crypto.X509Certificate(cert);
    if (!x.checkHost(name)) throw new Error(`it is not for ${name}`);
    if (!x.checkPrivateKey(crypto.createPrivateKey(key))) throw new Error('the key does not belong to it');
    const until = new Date(x.validTo);
    if (until < new Date()) throw new Error('it has expired');
    return { cert: `${cert}\n`, key: `${key}\n`, until };
}

/**
 * VW_FRONT_SITES: `name=port` or `name=address:port`, separated by commas. The address is for a program that listens on this
 * PC's tailnet address only. Addresses outside loopback and the tailnet are refused.
 */
function readSites(text) {
    const sites = {};
    for (const part of String(text || '').split(',').map((x) => x.trim()).filter(Boolean)) {
        const m = /^([a-z0-9-]+(?:\.[a-z0-9-]+)+)=(?:(\d{1,3}(?:\.\d{1,3}){3}):)?(\d{1,5})$/i.exec(part);
        const port = m && Number(m[3]);
        if (!m || port < 1 || port > 65535 || (m[2] && !allowed(m[2]))) throw new Error(`VW_FRONT_SITES: "${part}" is not name=port or name=address:port`);
        sites[m[1].toLowerCase()] = { to: m[2] || '127.0.0.1', port, headers: {} };
    }
    return sites;
}

function main() {
    const ROOT = path.join(__dirname, '..', '..');
    try { process.loadEnvFile(path.join(ROOT, '.env')); } catch (_) { /* the environment has it, or the check below says so */ }
    if (!process.env.VW_WEB_TOKEN) { console.error('[front-door] VW_WEB_TOKEN is not set'); process.exit(1); }
    const FIRST = 'streaming.vaultwares.ca';
    let more = {};
    try { more = readSites(process.env.VW_FRONT_SITES); } catch (e) { console.error(`[front-door] ${e.message}: none of them is served`); }
    const SITES = {
        ...more,
        [FIRST]: { port: Number(process.env.VW_WEB_PORT || 8722), headers: { 'x-vw-token': process.env.VW_WEB_TOKEN } },
    };
    const CERT_HOST = process.env.VW_FRONT_CERT_HOST || 'root@100.73.93.84';
    const DIR = process.env.VW_FRONT_CERT_DIR || path.join(process.env.ProgramData || ROOT, 'VaultWares', 'front-door');
    const PORT = Number(process.env.VW_FRONT_PORT || 443);
    const when = () => new Date().toLocaleString('en-GB', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
    const log = (m) => console.log(`${when()} ${m}`);

    if (!fs.existsSync(DIR)) {
        fs.mkdirSync(DIR, { recursive: true });   // it holds private keys: administrators and the system only
        if (process.platform === 'win32') execFileSync('icacls', [DIR, '/inheritance:r', '/grant:r', '*S-1-5-18:(OI)(CI)F', '*S-1-5-32-544:(OI)(CI)F'], { windowsHide: true });
    }
    const fileOf = (name) => path.join(DIR, `${name}.pem`);
    const fetchCert = (name) => new Promise((resolve, reject) => {
        const dir = `/etc/letsencrypt/live/${name}`;
        execFile('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', CERT_HOST, `cat ${dir}/fullchain.pem ${dir}/privkey.pem`],
            { windowsHide: true, timeout: 40000 }, (err, stdout) => {
                if (err) return reject(new Error(err.killed ? 'greencloud did not answer' : `ssh ended with ${err.code}`));
                try {
                    const pem = readPem(stdout, name);
                    fs.writeFileSync(`${fileOf(name)}.new`, pem.cert + pem.key);
                    fs.renameSync(`${fileOf(name)}.new`, fileOf(name));
                    resolve(pem);
                } catch (e) { reject(e); }
            });
    });

    (async () => {
        const certs = {};
        for (const name of Object.keys(SITES)) {
            try { certs[name] = readPem(fs.readFileSync(fileOf(name), 'utf8'), name); }
            catch (_) {
                if (name === FIRST) certs[name] = await fetchCert(name);   // the others get theirs from refresh(), below
            }
        }
        const door = createFrontDoor({ sites: SITES, certs, log });
        door.server.on('error', (e) => { log(`[front-door] ${e.message}`); process.exit(1); });
        door.server.listen(PORT, '0.0.0.0', () => log(`[front-door] https on ${PORT} for ${Object.keys(SITES).join(', ')}`));
        const COMET = Number(process.env.VW_FRONT_COMET_PORT || 5173);
        const comet = createPlainDoor({ port: 5170, name: 'comet', log });
        comet.on('error', (e) => { log(`[front-door] ${e.message}`); process.exit(1); });
        comet.listen(COMET, '0.0.0.0', () => log(`[front-door] http on ${COMET} for Comet`));
        const refresh = async () => {
            for (const name of Object.keys(SITES)) {
                try {
                    const pem = await fetchCert(name);
                    door.setCert(name, pem);
                    log(`[front-door] ${name}: certificate good until ${pem.until.toDateString()}`);
                } catch (e) { log(`[front-door] ${name}: certificate not refreshed (${e.message})${door.hasCert(name) ? ', the one in use goes on' : ': not served yet'}`); }
            }
        };
        refresh();
        setInterval(refresh, DAY_MS);
    })().catch((e) => { log(`[front-door] cannot start: ${e.message}`); process.exit(1); });
}

if (require.main === module) main();
module.exports = { createFrontDoor, createPlainDoor, readPem, readSites, allowed };
