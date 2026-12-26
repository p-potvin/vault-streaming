// taste-history.js: the app's taste history, following the VaultWares Taste Profile template (template v1:
// vaultwares-docs docs-content/software/taste-profile-template.mdx). One SQLite file per app in userData,
// `<app>-taste.db`: raw events (everything the player sees), rollups per playback (`plays`) and per day (`daily`),
// explicit marks, items. Profiles are built from it by whoever reads it (read-only) or later by the app itself.
//
// The renderer's taste-tracker.js sends batches of events over `taste:events`; each batch may carry the playback's
// current rollup (`play`) and the item's description (`item`). Writes are synchronous and small (node:sqlite, WAL).

const path = require('path');
const crypto = require('crypto');

const TEMPLATE_VERSION = '1';
const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS items (
  item_id TEXT PRIMARY KEY, kind TEXT NOT NULL, title TEXT, path TEXT, duration_s REAL, size_bytes INTEGER,
  ext_ids TEXT, attrs TEXT, first_seen TEXT, last_seen TEXT);
CREATE TABLE IF NOT EXISTS sessions (session TEXT PRIMARY KEY, started_at TEXT, ended_at TEXT, app_version TEXT, device TEXT);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY, at TEXT NOT NULL, session TEXT, play_id TEXT, item_id TEXT, kind TEXT NOT NULL, context TEXT,
  target TEXT, value TEXT, pos_s REAL, from_s REAL, to_s REAL, played_s REAL, length_s REAL, rate REAL, volume REAL,
  muted INTEGER, fullscreen INTEGER, pip INTEGER, source TEXT NOT NULL, ext_id TEXT, extra TEXT);
CREATE UNIQUE INDEX IF NOT EXISTS events_ext ON events(source, ext_id) WHERE ext_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS events_item ON events(item_id, at);
CREATE INDEX IF NOT EXISTS events_play ON events(play_id);
CREATE INDEX IF NOT EXISTS events_at ON events(at);
CREATE TABLE IF NOT EXISTS plays (
  play_id TEXT PRIMARY KEY, item_id TEXT, session TEXT, context TEXT, started_at TEXT, ended_at TEXT,
  start_pos_s REAL, end_pos_s REAL, max_pos_s REAL, length_s REAL, played_s REAL, coverage REAL, segments TEXT,
  seeks INTEGER, seek_back_s REAL, seek_fwd_s REAL, pauses INTEGER, rate_max REAL, muted_s REAL, fullscreen INTEGER,
  end_reason TEXT, replays INTEGER);
CREATE INDEX IF NOT EXISTS plays_item ON plays(item_id, started_at);
CREATE TABLE IF NOT EXISTS marks (
  target TEXT NOT NULL, value TEXT NOT NULL, mark TEXT NOT NULL, score REAL, at TEXT, cleared_at TEXT,
  PRIMARY KEY (target, value, mark));
CREATE TABLE IF NOT EXISTS daily (
  day TEXT NOT NULL, item_id TEXT NOT NULL, starts INTEGER DEFAULT 0, completes INTEGER DEFAULT 0,
  early_closes INTEGER DEFAULT 0, played_s REAL DEFAULT 0, seeks INTEGER DEFAULT 0, replays INTEGER DEFAULT 0,
  PRIMARY KEY (day, item_id)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS profiles (
  id INTEGER PRIMARY KEY, profile TEXT NOT NULL DEFAULT 'default', built_at TEXT NOT NULL, template_version TEXT NOT NULL,
  params TEXT, profile_json TEXT NOT NULL);
`;
const EVENT_COLS = ['at', 'session', 'play_id', 'item_id', 'kind', 'context', 'target', 'value', 'pos_s', 'from_s', 'to_s',
    'played_s', 'length_s', 'rate', 'volume', 'muted', 'fullscreen', 'pip', 'source', 'ext_id', 'extra'];
const PLAY_COLS = ['play_id', 'item_id', 'session', 'context', 'started_at', 'ended_at', 'start_pos_s', 'end_pos_s',
    'max_pos_s', 'length_s', 'played_s', 'coverage', 'segments', 'seeks', 'seek_back_s', 'seek_fwd_s', 'pauses',
    'rate_max', 'muted_s', 'fullscreen', 'end_reason', 'replays'];
const MARK_KINDS = { favorite: ['favorite', false], unfavorite: ['favorite', true], like: ['like', false],
    dislike: ['dislike', false], rating: ['rating', false], rating_clear: ['rating', true], not_for_me: ['not_for_me', false],
    not_for_me_clear: ['not_for_me', true],
    // taken off a list the save had liked (vault-streaming's library): the like is cleared; the event stays
    removed: ['like', true] };
// an early close (template: "Signals"): closed / skipped within 30 s having seen under a tenth of it
const EARLY_S = 30;
const EARLY_COVERAGE = 0.1;

let db = null;
let source = 'app';
let session = null;
let stmts = null;

const num = (v) => (typeof v === 'number' && isFinite(v) ? v : null);
const str = (v) => (v === undefined || v === null || v === '' ? null : String(v));
const json = (v) => (v === undefined || v === null ? null : typeof v === 'string' ? v : JSON.stringify(v));
const nowIso = () => new Date().toISOString();

function open(app, appName) {
    if (db) return db;
    const { DatabaseSync } = require('node:sqlite');
    source = appName;
    db = new DatabaseSync(path.join(app.getPath('userData'), `${appName}-taste.db`));
    db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;');
    db.exec(SCHEMA);
    if (!db.prepare('PRAGMA table_info(plays)').all().some((c) => c.name === 'replays')) {
        db.exec('ALTER TABLE plays ADD COLUMN replays INTEGER');
    }
    const setMeta = db.prepare('INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)');
    setMeta.run('template_version', TEMPLATE_VERSION);
    setMeta.run('app', appName);
    setMeta.run('created_at', nowIso());
    stmts = {
        event: db.prepare(`INSERT OR IGNORE INTO events (${EVENT_COLS.join(', ')}) VALUES (${EVENT_COLS.map(() => '?').join(', ')})`),
        item: db.prepare(`INSERT INTO items (item_id, kind, title, path, duration_s, size_bytes, ext_ids, attrs, first_seen, last_seen)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(item_id) DO UPDATE SET
            kind = excluded.kind, title = coalesce(excluded.title, title), path = coalesce(excluded.path, path),
            duration_s = coalesce(excluded.duration_s, duration_s), size_bytes = coalesce(excluded.size_bytes, size_bytes),
            ext_ids = coalesce(excluded.ext_ids, ext_ids), attrs = coalesce(excluded.attrs, attrs), last_seen = excluded.last_seen`),
        play: db.prepare(`INSERT OR REPLACE INTO plays (${PLAY_COLS.join(', ')}) VALUES (${PLAY_COLS.map(() => '?').join(', ')})`),
        mark: db.prepare(`INSERT INTO marks (target, value, mark, score, at, cleared_at) VALUES (?, ?, ?, ?, ?, NULL)
            ON CONFLICT(target, value, mark) DO UPDATE SET score = excluded.score, at = excluded.at, cleared_at = NULL`),
        unmark: db.prepare('UPDATE marks SET cleared_at = ? WHERE target = ? AND value = ? AND mark = ? AND cleared_at IS NULL'),
        daily: db.prepare(`INSERT INTO daily (day, item_id, starts, completes, early_closes, played_s, seeks, replays)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(day, item_id) DO UPDATE SET starts = starts + excluded.starts,
            completes = completes + excluded.completes, early_closes = early_closes + excluded.early_closes,
            played_s = played_s + excluded.played_s, seeks = seeks + excluded.seeks, replays = replays + excluded.replays`),
        endSession: db.prepare('UPDATE sessions SET ended_at = ? WHERE session = ?'),
        playEnded: db.prepare('SELECT ended_at FROM plays WHERE play_id = ?'),
    };
    session = crypto.randomUUID();
    db.prepare('INSERT INTO sessions (session, started_at, app_version, device) VALUES (?, ?, ?, ?)')
        .run(session, nowIso(), app.getVersion(), process.platform);
    return db;
}

function upsertItem(it) {
    if (!it || !it.item_id) return;
    const t = nowIso();
    stmts.item.run(String(it.item_id), str(it.kind) || 'video', str(it.title), str(it.path), num(it.duration_s),
        num(it.size_bytes), json(it.ext_ids), json(it.attrs), t, t);
}

function insertEvent(e) {
    const row = {
        ...e, at: str(e.at) || nowIso(), session: str(e.session) || session, source: str(e.source) || source,
        extra: json(e.extra), muted: e.muted == null ? null : (e.muted ? 1 : 0),
        fullscreen: e.fullscreen == null ? null : (e.fullscreen ? 1 : 0), pip: e.pip == null ? null : (e.pip ? 1 : 0),
    };
    const vals = EVENT_COLS.map((c) => {
        const v = row[c];
        if (['pos_s', 'from_s', 'to_s', 'played_s', 'length_s', 'rate', 'volume'].includes(c)) return num(v);
        if (['muted', 'fullscreen', 'pip'].includes(c)) return v;
        return str(v);
    });
    const r = stmts.event.run(...vals);
    const m = MARK_KINDS[e.kind];
    if (m && r.changes) {
        const target = str(e.target) || 'item';
        const value = str(e.value) || str(e.item_id);
        if (value) {
            if (m[1]) stmts.unmark.run(row.at, target, value, m[0]);
            else stmts.mark.run(target, value, m[0], num(e.extra && e.extra.score), row.at);
        }
    }
    return r.changes;
}

// The playback's rollup, as the tracker sees it; on its last snapshot (ended_at set) the day's rollup is counted.
function upsertPlay(p) {
    if (!p || !p.play_id) return;
    const prev = stmts.playEnded.get(String(p.play_id));
    stmts.play.run(...PLAY_COLS.map((c) => {
        const v = c === 'session' ? (p.session || session) : p[c];
        if (c === 'segments') return json(v);
        if (['play_id', 'item_id', 'session', 'context', 'started_at', 'ended_at', 'end_reason'].includes(c)) return str(v);
        if (c === 'fullscreen') return v ? 1 : 0;
        if (c === 'replays') return num(v) || 0;
        return num(v);
    }));
    if (p.ended_at && !(prev && prev.ended_at)) {
        const played = num(p.played_s) || 0;
        const completed = p.end_reason === 'ended' || (num(p.coverage) || 0) >= 0.7;
        const early = !completed && p.end_reason !== 'error' && played < EARLY_S && (num(p.coverage) || 0) < EARLY_COVERAGE;
        stmts.daily.run(String(p.ended_at).slice(0, 10), String(p.item_id), 1, completed ? 1 : 0, early ? 1 : 0, played,
            num(p.seeks) || 0, num(p.replays) || 0);
    }
}

function write(batch) {
    let stored = 0;
    for (const it of [].concat(batch.items || [], batch.item ? [batch.item] : [])) upsertItem(it);
    for (const e of batch.events || []) if (e && e.kind) stored += insertEvent(e);
    for (const p of [].concat(batch.plays || [], batch.play ? [batch.play] : [])) upsertPlay(p);
    return stored;
}

function record(batch = {}) {
    if (!db) return { success: false, error: 'taste history not open' };
    let stored = 0;
    try {
        db.exec('BEGIN');
        stored = write(batch);
        db.exec('COMMIT');
    } catch (err) {
        try { db.exec('ROLLBACK'); } catch { /* not in a transaction */ }
        console.error('[taste-history] write failed:', err.message);
        return { success: false, error: err.message };
    }
    return { success: true, stored };
}

// The viewer's ratings (0-10) and watchlist live in the settings, not here: this brings the marks in line with them.
// Only what differs is recorded, so it can run on every save. A list that is missing (settings not read) changes
// nothing; the template's rating is 1-5, so a score is halved (extra.of10 keeps the original).
// An episode's rating (`episodeRatings`) is a mark of its own under the episode's item id, beside its series' rating.
const TITLE_KEY = /^(movie|tv):\d+$/;
const EPISODE_KEY = /^tv:\d+:\d+:\d+$/;
function syncMarks({ ratings, library, episodeRatings } = {}) {
    if (!db) return { changed: 0 };
    const live = db.prepare("SELECT value, score FROM marks WHERE target = 'item' AND mark = ? AND cleared_at IS NULL");
    const known = db.prepare('SELECT 1 FROM items WHERE item_id = ?');
    const current = (mark, keys = TITLE_KEY) => new Map(live.all(mark).filter((m) => keys.test(m.value)).map((m) => [m.value, m.score]));
    const events = [];
    const items = [];
    const mark = (kind, key, extra) => events.push({ kind, target: 'item', value: key, item_id: key, extra });
    for (const [list, keys] of [[ratings, TITLE_KEY], [episodeRatings, EPISODE_KEY]]) {
        if (!list || typeof list !== 'object' || Array.isArray(list)) continue;
        const now = current('rating', keys);
        const want = new Map(Object.entries(list).filter(([k, v]) => keys.test(k) && Number.isInteger(v) && v >= 0 && v <= 10));
        for (const [k, v] of want) if (now.get(k) !== v / 2) mark('rating', k, { score: v / 2, of10: v });
        for (const k of now.keys()) if (!want.has(k)) mark('rating_clear', k, { from: 'ratings' });
    }
    if (Array.isArray(library)) {
        const now = current('like');
        const want = new Set();
        for (const m of library) {
            const id = m && [m.id, m.tmdb_id].find((x) => /^\d+$/.test(String(x)));
            if (!id) continue;
            const type = m.media_type === 'tv' ? 'tv' : 'movie';
            const key = `${type}:${id}`;
            if (want.has(key)) continue;
            want.add(key);
            if (!known.get(key)) items.push({ item_id: key, kind: type === 'tv' ? 'series' : 'movie', title: m.title || m.name,
                ext_ids: { tmdb: Number(id) }, attrs: { year: m.year || null } });
            if (!now.has(key)) mark('like', key, { from: 'library', how: 'settings' });
        }
        for (const k of now.keys()) if (!want.has(k)) mark('removed', k, { from: 'library', how: 'settings' });
    }
    if (events.length || items.length) record({ events, items });
    return { changed: events.length };
}

// One-time import of the older JSON watch history; `toRows(entry)` maps one entry to {item, events, play} (or null).
// Rows carry ext_id, so running it again adds nothing.
function importLegacy(entries, toRows) {
    if (!db) return { imported: 0 };
    const done = db.prepare("SELECT value FROM meta WHERE key = 'legacy_import_at'").get();
    if (done) return { imported: 0, already: done.value };
    let imported = 0;
    db.exec('BEGIN');
    try {
        for (const entry of entries) {
            const rows = toRows(entry);
            if (!rows) continue;
            const stored = write({ item: rows.item,
                events: rows.events.map((e) => ({ ...e, source: 'legacy-import', session: 'legacy' })),
                play: rows.play && { ...rows.play, session: 'legacy' } });
            if (stored) imported += 1;
        }
        db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run('legacy_import_at', nowIso());
        db.exec('COMMIT');
    } catch (err) {
        try { db.exec('ROLLBACK'); } catch { /* not in a transaction */ }
        throw err;
    }
    console.log(`[taste-history] imported ${imported} entries from the older watch history`);
    return { imported };
}

// The older JSON watch history (src/watch-history.js: {items: {key: entry}}) as template rows. Local files were
// kept by file name only: their item is 'name:<file name>' (readers match it to files by name); titles are
// 'movie:<catalog>' / 'tv:<catalog>:<season>:<episode>' as the tracker records them.
function itemIdOf(m) {
    if (m.mediaType === 'tv' && m.tmdbId) return `tv:${m.tmdbId}:${m.season || 1}:${m.episode || 1}`;
    if (m.mediaType === 'movie' && m.tmdbId) return `movie:${m.tmdbId}`;
    return `name:${m.title || 'Unknown'}`;
}

function legacyRows(e) {
    if (!e || !e.title) return null;
    const item_id = itemIdOf(e);
    const isTv = e.mediaType === 'tv' && e.tmdbId;
    const len = num(e.durationSec);
    const pos = num(e.positionSec) || 0;
    const at = str(e.lastWatched) || nowIso();
    const ext = str(e.key) || item_id;
    const done = !!e.completed;
    const item = { item_id, kind: isTv ? 'episode' : (e.mediaType === 'movie' ? 'movie' : 'video'), title: e.title,
        duration_s: len, ext_ids: e.tmdbId ? { tmdb: e.tmdbId } : null,
        attrs: { year: e.year || null, series: isTv ? `tv:${e.tmdbId}` : null, episode_name: e.episodeName || null,
            quality: e.quality || null, legacy_key: e.key || null } };
    const events = [{ kind: 'progress', item_id, at, pos_s: pos, length_s: len, ext_id: `${ext}#progress`,
        extra: { first_watched: e.firstWatched || null, completed: done } }];
    if (done) events.push({ kind: 'end', item_id, at, pos_s: len || pos, length_s: len, ext_id: `${ext}#end` });
    const cov = len ? Math.min(1, (done ? len : pos) / len) : null;
    const play = { play_id: `legacy:${ext}`, item_id, context: 'legacy', started_at: str(e.firstWatched) || at, ended_at: at,
        end_pos_s: pos, max_pos_s: pos, length_s: len, played_s: done ? len : pos, coverage: cov, segments: null,
        seeks: 0, end_reason: done ? 'ended' : 'closed' };
    return { item, events, play };
}

function importWatchHistory(loadHistory) {
    try {
        const h = loadHistory() || {};
        return importLegacy(Object.values(h.items || {}), legacyRows);
    } catch (err) {
        console.error('[taste-history] legacy import failed:', err.message);
        return { imported: 0, error: err.message };
    }
}

/** What this history marked "not for me" and did not take back, newest first: [{ target, value }]. */
function notForMe() {
    if (!db) return [];
    try {
        return db.prepare("SELECT target, value FROM marks WHERE mark = 'not_for_me' AND cleared_at IS NULL ORDER BY at DESC").all()
            .map((m) => ({ target: m.target, value: m.value }));
    } catch (err) {
        console.error('[taste-history] marks not read:', err.message);
        return [];
    }
}

function summary(days = 30) {
    if (!db) return { success: false };
    const since = new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
    const tot = db.prepare(`SELECT count(DISTINCT item_id) AS items, sum(starts) AS starts, sum(completes) AS completes,
        sum(early_closes) AS early_closes, round(sum(played_s) / 3600.0, 1) AS hours FROM daily WHERE day >= ?`).get(since);
    const marks = db.prepare('SELECT mark, count(*) AS n FROM marks WHERE cleared_at IS NULL GROUP BY mark').all();
    return { success: true, days, ...tot, marks: Object.fromEntries(marks.map((m) => [m.mark, m.n])),
        notForMe: notForMe().filter((m) => m.target === 'item').map((m) => m.value),
        events: db.prepare('SELECT count(*) AS n FROM events').get().n };
}

function close() {
    if (!db) return;
    try { stmts.endSession.run(nowIso(), session); db.close(); } catch { /* closing anyway */ }
    db = null;
}

function registerTasteHandlers(ipcMain, app, appName) {
    try { open(app, appName); } catch (err) { console.error('[taste-history] cannot open:', err.message); }
    ipcMain.handle('taste:events', (_e, batch) => record(batch));
    ipcMain.handle('taste:summary', (_e, { days = 30 } = {}) => summary(days));
    app.on('will-quit', close);
}

module.exports = { registerTasteHandlers, record, syncMarks, database: () => db, importLegacy, importWatchHistory, legacyRows, itemIdOf, notForMe, summary, open, close,
    TEMPLATE_VERSION };
