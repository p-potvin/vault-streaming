// web/server-log.js — every line the web server prints: when, and without secrets.
//
// web/service/start-web.ps1 sends the output to logs/web-server.log. Until Fri, 01 Jan 2027 its lines had no time, so
// what a device's viewer saw could not be matched with what the server did. Keys and playable addresses are cut out as in
// the desktop app's log (src/app-log.js).

const util = require('util');
const { redact } = require('../src/app-log');

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const two = (n) => String(n).padStart(2, '0');

/** "Fri, 01 Jan 2027 19:20:03", this PC's time. */
function stamp(d = new Date()) {
    return `${DAYS[d.getDay()]}, ${two(d.getDate())} ${MONTHS[d.getMonth()]} ${d.getFullYear()} ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
}

function install(target = console) {
    if (target.__vwStamped) return;
    Object.defineProperty(target, '__vwStamped', { value: true });
    for (const level of ['log', 'info', 'warn', 'error']) {
        const original = target[level].bind(target);
        target[level] = (...args) => original(`${stamp()} ${level === 'warn' || level === 'error' ? `${level.toUpperCase()} ` : ''}${redact(util.format(...args)).replace(/^\n+/, '')}`);
    }
}

const SLOW_MS = 3000;
const SAID = new Set(['search-torrents', 'debrid-stream-torrent', 'backup-debrid-stream', 'probe-audio-tracks']);

/** A request worth a line: finding and opening sources always, anything else when it was slow or failed. */
function noteRequest({ device, channel, args, ms, payload }) {
    const r = payload && payload.result;
    const failed = !payload || !payload.ok || (SAID.has(channel) && r && r.success === false);
    if (!SAID.has(channel) && ms < SLOW_MS && !failed) return;
    const a = (Array.isArray(args) && args[0]) || {};
    const what = channel === 'search-torrents'
        ? ` "${a.movieTitle || ''}"${a.season && a.mediaType !== 'movie' ? ` S${a.season}E${a.episode}` : ''} -> ${(r && r.torrents || []).length} sources${r && r.partial ? ' so far' : ''}` : '';
    const why = failed ? ` FAILED: ${String((payload && payload.error) || (r && r.error) || 'no answer').slice(0, 200)}` : '';
    console[failed || ms >= SLOW_MS ? 'warn' : 'log'](`[web:request] ${device} ${channel}${what} in ${(ms / 1000).toFixed(1)} s${why}`);
}

module.exports = { install, stamp, noteRequest, SLOW_MS };
