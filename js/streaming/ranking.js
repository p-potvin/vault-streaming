// js/streaming/ranking.js — quality/language preferences + debrid cache check + torrent scoring
// Part of the streaming feature, split out of the former monolithic js/streaming.js.

// ─── Stream preference getters ───────────────────────────────────────────────
/**
 * Read the user's stream quality preference from settings.
 * Returns one of: '2160p', '1080p', '720p'
 */
function getPreferredQuality() {
    const sel = el('settings-stream-quality');
    return sel ? sel.value : '1080p';
}

/**
 * Read the user's preferred stream language from settings.
 * Returns one of: 'en', 'fr', 'multi'
 *
 * Reads the SAVED setting, not the live dropdown. player.js passes
 * `window.appSettings.streamLang` to the ffprobe audio-track probe, and that only
 * updates when the settings modal is saved. Reading the DOM here instead meant an
 * unsaved dropdown change ranked sources by the new language while the audio
 * track was still picked by the old one. Falls back to the dropdown only before
 * appSettings has been populated.
 */
function getPreferredLang() {
    const saved = window.appSettings && window.appSettings.streamLang;
    if (saved) return saved;
    const sel = el('settings-stream-lang');
    return sel ? sel.value : 'en';
}

// Quality hierarchy: higher index = better quality
const QUALITY_RANK = { 'source': 5, 'remux': 5, '2160p': 4, '4k': 4, '1080p': 3, '720p': 2, '480p': 1, 'sd': 0 };

// Bad release types — strict word boundaries so "DTS" audio is NOT matched as "ts" telesync,
// and "camera/campaign/webcam" don't trigger the "cam" rule.
//
// A bare \bcam\b cannot match the glued spellings scene groups actually ship:
// HQCAM, CAMHD and HDCAMRIP have no word boundary before "cam". The optional
// prefix/suffix closes that without loosening the boundary discipline — "cam"
// must still END on a boundary, so "camera" (cam + "era") stays unmatched and
// "webcam" has no leading boundary to start from.
// Kept in sync with vault-tv's `src/streaming/ranking.ts`.
const BAD_RELEASE_RE = /\b(camrip|hdcam|hdts|hdtc|telesync|telecine|screener|workprint|r5|dvdscr|predvd)\b|\b(?:hd|hq|ts|uhd|new)?cam(?:rip|hd)?\b|\bts(?:rip)?\b/;

// Promo material masquerading as the feature (teasers, trailers, samples,
// featurettes). These are penalised rather than removed: if a title legitimately
// contains the word (e.g. "Trailer Park Boys") every result takes the same hit,
// so their relative order — and the movie — stays watchable.
const PROMO_RE = /\b(teaser|trailer|sample|featurette|promo|clip|behind[\s.\-]the[\s.\-]scenes|bts)\b/;

// 3D / half-SBS / half-OU prints — the "duplicated screen" side-by-side or
// over-under releases. Useless in a normal 2D player, so heavily penalized;
// they stay manually selectable but never auto-win over a flat print.
const THREE_D_RE = /\b(3d|hsbs|sbs|half-?sbs|h-?sbs|hou|h-?ou)\b/;

// Single foreign-language dubs (e.g. Russian). Penalized only under an English
// preference and only when the release isn't multi/dual audio, so a lone
// Russian 4K can't outrank an English UHD on the 4K bonus alone.
const FOREIGN_DUB_RE = /\b(rus|russian|ita|italian|spanish|espanol|castellano|latino|hindi|tamil|telugu|korean|kor|german|deu|ger|dublado|dubbed|hun|hungarian|pol|polish|ukr|ukrainian|cz|czech|tur|turkish)\b/;

function _parseSize(sizeStr) {
    if (!sizeStr) return 0;
    const m = String(sizeStr).match(/([\d.]+)\s*(B|KB|MB|GB|TB)/i);
    if (!m) return 0;
    const mult = { B: 1, KB: 1024, MB: 1024 ** 2, GB: 1024 ** 3, TB: 1024 ** 4 };
    return parseFloat(m[1]) * (mult[m[2].toUpperCase()] || 0);
}

/** The web client's source ceiling (web/public/web-overrides.js sets window.__vwSourceCeiling = 1080): 0 = none. */
function _webSourceCeiling() {
    const v = typeof window !== 'undefined' && window ? Number(window.__vwSourceCeiling) : NaN;
    return Number.isFinite(v) && v > 0 ? v : 0;
}

/** Picture height named in a release (2160, 1080, 720, 480), or null when it names none. */
function _detectHeight(text) {
    if (/\b(2160p?|4k|uhd)\b/.test(text)) return 2160;
    if (/\b1080p?\b/.test(text)) return 1080;
    if (/\b720p?\b/.test(text)) return 720;
    if (/\b480p?\b/.test(text)) return 480;
    return null;
}

function _detectQualityRank(text) {
    if (/\bremux\b/.test(text)) return 5;
    if (/\b(2160p?|4k|uhd)\b/.test(text)) return 4;
    if (/\b1080p?\b/.test(text)) return 3;
    if (/\b720p?\b/.test(text)) return 2;
    if (/\b480p?\b/.test(text)) return 1;
    return 0;
}

/**
 * DISABLED (VaultWares single-IP / Resolver-only policy).
 *
 * This used to call api.real-debrid.com/torrents/instantAvailability directly
 * from the account's own IP — a ban risk, and pointless now that the debrid service
 * removed that endpoint (it always returns empty / triggers a grab). The stream resolver
 * already flags cached streams server-side: search.js sets `cached:true` on any
 * result the stream resolver returned a resolved `url` for. stream-flow.js reads that flag instead
 * of calling this. Kept as a no-op for signature compatibility.
 *
 * Do NOT restore a direct the debrid service call here.
 */
async function checkDebridCachedBatch(hashes, apiKey) {
    return new Set();
}

// ── Language scoring (regex with boundaries — no "vf"-in-"flavor" hits) ─────
// (plus the stream resolver's language flags, src/debrid/search.js streamLanguages: "Intouchables FR" names no "french")
function _langScore(torrent, text, preferredLang) {
    let score = 0;
    const langs = Array.isArray(torrent.languages) ? torrent.languages : [];
    const isFR    = /\b(vf|vff|vfq|vfi|french|truefrench)\b/.test(text) || (langs.includes('fr') && !langs.includes('multi'));
    const isMulti = /\b(multi|dual|vostfr)\b/.test(text) || langs.includes('multi');

    if (preferredLang === 'fr') {
        if (isFR)               score += 40;
        if (isMulti)            score += 20;
        if (!isFR && !isMulti)  score -= 25;                  // English-only release
    } else if (preferredLang === 'multi') {
        if (isMulti) score += 35;
        if (isFR)    score += 10;
    } else { // English
        if (/\btruefrench\b/.test(text)) score -= 30;
        if (isFR && !isMulti)            score -= 20;
        // A lone non-English dub (Russian, etc.) shouldn't ride the 4K bonus to
        // the top; only penalize when it isn't a multi/dual-audio release.
        if (FOREIGN_DUB_RE.test(text) && !isMulti && !isFR) score -= 60;
    }
    return score;
}

/**
 * Score a torrent entry by how well it matches the user's quality & language preferences.
 * Higher score = better match.
 */
function scoreTorrent(torrent, preferredLang) {
    let score = 0;

    const text = `${torrent.quality || ''} ${torrent.desc || ''} ${torrent.type || ''}`.toLowerCase();

    // ── Usenet / the debrid service verified cache (HIGHEST priority) ──────────────
    if (torrent.isUsenet) {
        if (torrent.health === 'healthy') {
            score += 10000;
        } else if (torrent.cached) {
            score += 1000;
        } else if (torrent.health === 'unhealthy' || torrent.isPassworded) {
            score -= 100000;
        }
    } else {
        if (torrent.isDebridCached)   score += 10000;
        else if (torrent.cached)  score += 1000;
    }

    // ── Reject bad release types (HEAVY penalty) ────────────────────────────
    // Uses -100000 (matching vault-tv) so the +10000 cache bonus can never offset
    // a CAM/telesync release and allow it to outrank a clean stream.
    if (BAD_RELEASE_RE.test(text)) score -= 100000;

    // ── Reject 3D / half-SBS "duplicated screen" prints ─────────────────────
    if (THREE_D_RE.test(text)) score -= 50000;

    // ── Reject promo material (teaser/trailer/sample/featurette) ────────────
    if (PROMO_RE.test(text)) score -= 20000;

    // A "movie" of a few hundred MB is a trailer or sample, whatever it's named.
    // Episodes are legitimately small, so only apply this to non-episodic results.
    const promoBytes = _parseSize(torrent.size);
    if (promoBytes > 0 && promoBytes < 300 * 1024 ** 2 && !/\bs\d{1,2}e\d{1,2}\b/i.test(text)) {
        score -= 20000;
    }

    // ── Quality scoring ─────────────────────────────────────────────────────
    // The user's "Max Stream Quality" is now enforced at PLAYBACK by transcoding,
    // NOT by torrent selection. So we simply prefer the highest available quality:
    // the best cached UHD is the ideal source, and we downscale it on play if it
    // exceeds the ceiling. (preferredQuality is intentionally no longer consulted.)
    //
    // The web client is the exception (Mon, 14 Dec 2026): it transcodes every source to 1080p H.264 on the PC, so a
    // 4K remux (50-80 Mbps, pulled through the stream resolver's VPN) buys nothing on an iPad but a source path too slow to keep
    // up, which stuttered. There a source above the ceiling ranks after the ones at it (it stays a fallback, about
    // level with a 720p encode), a remux loses its tier bonus, and HDR / Dolby Vision count for nothing (the transcode
    // does not tone-map). Cached still outranks everything, so this never trades a cached source for an uncached one.
    const ceiling = _webSourceCeiling();
    const tq = _detectQualityRank(text);
    if (tq === 0) score -= 5;                                 // unknown / unparseable
    else if (ceiling) {
        const h = _detectHeight(text);
        score += h && h > ceiling ? 60 : Math.min(tq, 3) * 25; // 480→25 · 720→50 · 1080→75 · above the ceiling→60
    }
    else score += tq * 25;                                    // 480→25 · 720→50 · 1080→75 · 4K→100

    // ── Source tier ─────────────────────────────────────────────────────────
    if      (/\bremux\b/.test(text))       score += ceiling ? -10 : 18;
    else if (/\bblu-?ray\b/.test(text))    score += 12;
    else if (/\bweb-?dl\b/.test(text))     score += 9;
    else if (/\bwebrip\b/.test(text))      score += 5;
    else if (/\bhdtv\b/.test(text))        score += 2;
    else if (/\bdvdrip\b/.test(text))      score -= 5;

    // ── Codec (HEVC/AV1 compress better at same quality) ────────────────────
    if      (/\bav1\b/.test(text))                  score += 7;
    else if (/\b(x ?265|h\.?265|hevc)\b/.test(text)) score += 6;
    else if (/\b(x ?264|h\.?264|avc)\b/.test(text)) score += 2;

    // ── HDR / Dolby Vision tier ─────────────────────────────────────────────
    if (!ceiling) {
        if      (/\b(dolby[\s.\-]?vision|dovi)\b/.test(text) || /\bdv\b/.test(text)) score += 6;
        if      (/\bhdr10\+/.test(text)) score += 5;
        else if (/\bhdr\b/.test(text))   score += 3;
    }

    // ── Premium audio (small bonus) ─────────────────────────────────────────
    if (/\b(atmos|truehd|dts-?hd|dts-?x)\b/.test(text)) score += 3;

    score += _langScore(torrent, text, preferredLang);

    // ── Episode fit (TV): the episode itself beats a season pack ────────────
    // search.js tags `fit`. A pack that is not cached means the debrid service
    // has to fetch tens of GB first; the single episode is far likelier to play.
    if (torrent.fit === 'pack')       score -= torrent.isDebridCached ? 10 : 60;
    else if (torrent.fit === 'other') score -= 100000;   // a different episode

    // ── Seeder health (log curve, sharp penalty for dead torrents) ──────────
    // The stream resolver's description often carries no seeder count ("—"): unknown is
    // neutral, not dead — it used to cost every entry 30 points.
    const seedsKnown = /^\d+$/.test(String(torrent.seeds == null ? '' : torrent.seeds).trim());
    if (!torrent.isUsenet && seedsKnown) {
        const seeds = parseInt(torrent.seeds, 10) || 0;
        if      (seeds === 0) score -= 30;
        else if (seeds < 5)   score -= 10;
        else                  score += Math.min(15, Math.log2(seeds + 1) * 2);
    }

    // ── Size sanity (quality integrity only) ────────────────────────────────
    // Large files are not penalized in the score; rankTorrents' size-ratio pass (SMALLER_COPY_RATIO) moves a much
    // lighter copy ahead of them instead. This check only flags suspiciously *tiny* "4K"/"1080p" files that are almost
    // certainly mislabeled upscales — a quality signal, not a cap.
    const bytes = _parseSize(torrent.size);
    if (bytes > 0) {
        const GB = 1024 ** 3;
        if (tq === 4 && bytes < 6 * GB)        score -= 8;    // probable fake 4K upscale
        else if (tq === 3 && bytes < 1.2 * GB) score -= 6;    // suspiciously small "1080p"
    }

    // ── Encoder reputation (small touch) ────────────────────────────────────
    if (/\b(yify|yts)\b/.test(text)) score -= 4;              // over-compressed
    if (/-(framestor|hdb|don|cmrg|kralimarko|tigole|qxr|psa|ntb|ggez|hone)\b/.test(text)) score += 3;

    return score;
}

/**
 * Sort and optionally filter a torrent list by user preferences.
 * Returns a new sorted array.
 */
function rankTorrents(torrents) {
    const lang = getPreferredLang();
    const scores = new Map(torrents.map(t => [t, scoreTorrent(t, lang)]));
    const sorted = [...torrents].sort((a, b) => scores.get(b) - scores.get(a));
    return preferSmallerCopies(sorted, lang, scores);
}

// A source more than this many times the size of an acceptable lower-quality copy gives way to that copy
// (operator, Wed 16 Dec 2026: three debrid services offer plenty of choice; a 43 GB 4K remux against a 1.4 GB 720p
// is a lot of download for the difference, on the PC's line and on every device it transcodes for).
const SMALLER_COPY_RATIO = 5;
const SMALLER_COPY_MIN_HEIGHT = 720;

/**
 * Size-ratio pass over a ranked list: whenever the next source is more than SMALLER_COPY_RATIO times the size of a
 * later one, that lighter copy goes first — if it is at least 720p, no less cached, no worse for the preferred
 * language, no worse a fit (not a season pack where the other is the episode), and never rejected for autoplay.
 * The heavy source stays in the list right after, as the fallback. Sources without a known size are left as ranked.
 */
function preferSmallerCopies(sorted, lang, scores = null) {
    const textOf = (t) => `${t.quality || ''} ${t.desc || ''} ${t.type || ''}`.toLowerCase();
    const cacheRank = (t) => (t.isDebridCached ? 2 : t.cached ? 1 : 0);
    const fitRank = (t) => (t.fit === 'other' ? 0 : t.fit === 'pack' ? 1 : 2);
    const score = (t) => (scores && scores.has(t) ? scores.get(t) : scoreTorrent(t, lang));
    const lighterFor = (heavy, rest) => {
        const heavyBytes = _parseSize(heavy.size);
        if (!heavyBytes) return null;
        return rest.find((t) => {
            const bytes = _parseSize(t.size);
            const h = _detectHeight(textOf(t));
            return bytes > 0 && heavyBytes > bytes * SMALLER_COPY_RATIO
                && h != null && h >= SMALLER_COPY_MIN_HEIGHT
                && cacheRank(t) >= cacheRank(heavy) && fitRank(t) >= fitRank(heavy)
                && !isRejectedForAutoPlay(t) && score(t) > -1000
                && _langScore(t, textOf(t), lang) >= _langScore(heavy, textOf(heavy), lang);
        }) || null;
    };
    const rest = [...sorted];
    const out = [];
    while (rest.length) {
        let pick = rest[0];
        for (let guard = 0; guard < rest.length; guard++) {      // a lighter copy can itself have a lighter one
            const lighter = lighterFor(pick, rest.filter(t => t !== pick && !out.includes(t)));
            if (!lighter) break;
            pick = lighter;
        }
        out.push(pick);
        rest.splice(rest.indexOf(pick), 1);
    }
    return out;
}

/**
 * True for a release that must never be selected automatically: cam/telesync
 * captures, 3D side-by-side prints, and promo material.
 * Ported from vault-tv's ranking.ts.
 */
function isRejectedForAutoPlay(torrent) {
    if (!torrent) return false;
    const text = `${torrent.quality || ''} ${torrent.desc || ''} ${torrent.type || ''} ${torrent.name || ''} ${torrent.title || ''}`.toLowerCase();
    return BAD_RELEASE_RE.test(text) || THREE_D_RE.test(text) || PROMO_RE.test(text);
}

// How many distinct sources one play tries before giving up, and for how long.
// Each try is one stream resolver resolve (+ one tiny size probe); a source the stream resolver has to
// fetch first fails its probe within ~12 s.
const PLAY_QUEUE_MAX = 8;
const PLAY_QUEUE_BUDGET_MS = 120 * 1000;

/**
 * The sources to try, in order, for one play.
 *
 *   1. Only entries with a stream resolver link (a bare magnet can't play through the stream resolver)
 *      and never a CAM / 3D / promo release or a different episode.
 *   2. Cached (⚡) first — then the single episode / film not marked cached
 *      (the stream resolver's cache list is very incomplete; the debrid service often has it), then
 *      uncached season packs last.
 *   3. Within a tier, the ranked order (`ranked` is already rankTorrents' output).
 *   4. A manual pick goes first whatever it is; the rest follow.
 *
 * search.js has already removed sync entries, lapsed services and duplicate hashes.
 */
function buildPlayQueue(ranked, { pick = null, max = PLAY_QUEUE_MAX } = {}) {
    const list = Array.isArray(ranked) ? ranked : [];
    const tier = (t) => {
        if (t.isDebridCached || t.cached) return 0;
        if (t.fit === 'pack') return 2;
        return 1;
    };
    const auto = list
        .map((t, i) => ({ t, i }))
        .filter(({ t }) => t && t.url && t.fit !== 'other' && !isRejectedForAutoPlay(t))
        .sort((a, b) => (tier(a.t) - tier(b.t)) || (a.i - b.i))
        .map(({ t }) => t);
    const same = (a, b) => a === b || (a.hash && a.hash === b.hash) || (a.url && a.url === b.url);
    const queue = pick ? [pick, ...auto.filter(t => !same(t, pick))] : auto;
    return queue.slice(0, Math.max(1, max));
}

/** The sources of one quality ("720p", as `labelOf` names it) in the order a play tries them ([] = none). */
function sourcesOfQuality(ranked, label, labelOf, max = 4) {
    return buildPlayQueue(ranked, { max: Infinity })
        .filter(t => t && t.url && t.fit !== 'other' && !isRejectedForAutoPlay(t) && labelOf(t) === label).slice(0, max);
}

/**
 * The one magnet handed to the backup debrid when nothing played through the debrid service.
 * The backup debrid has no cache check and waits ~16 s, so prefer what is most likely
 * to be there and small enough to finish: a manual pick that had no stream resolver link,
 * else the best-ranked single episode / film, else any acceptable magnet.
 */
function pickBackupDebridSource(ranked, { pick = null } = {}) {
    if (pick && pick.magnet && !pick.url) return pick;
    const ok = (Array.isArray(ranked) ? ranked : [])
        .filter(t => t && t.magnet && t.fit !== 'other' && !isRejectedForAutoPlay(t));
    return ok.find(t => t.fit !== 'pack') || ok[0] || null;
}

/**
 * Waiting for the debrid service. The debrid service no longer says what it has cached, so the stream resolver marks almost nothing ⚡; a source
 * that is not on the debrid service yet answers its first try with a placeholder, and that try is what makes the stream resolver add it to
 * The debrid service. Popular episodes then finish within a minute or two, so the flow asks again for the likeliest of those
 * sources before giving up: single episodes / films before packs (a pack is a far longer download), at most
 * DEBRID_WAIT_SOURCES of them, every DEBRID_WAIT_INTERVAL_MS for DEBRID_WAIT_ROUNDS rounds (≤ 12 requests to our stream resolver).
 */
const DEBRID_WAIT_SOURCES = 2;
const DEBRID_WAIT_ROUNDS = 6;
const DEBRID_WAIT_INTERVAL_MS = 15000;

function pickWaitSources(placeholderSources, max = DEBRID_WAIT_SOURCES) {
    const list = (Array.isArray(placeholderSources) ? placeholderSources : []).filter(t => t && t.url && t.fit !== 'other');
    const singles = list.filter(t => t.fit !== 'pack');
    return [...singles, ...list.filter(t => t.fit === 'pack')].slice(0, Math.max(0, max));
}

/**
 * Moments (vault-raggae) reads the whole stream once for its transcript and search vectors: a 4K remux means tens of
 * GB downloaded a second time and a heavy decode. Above 1080p it reads a 720p / 480p copy instead (operator, Fri 20
 * Nov 2026): the same release group first (closest timing to what plays, since the transcript doubles as subtitles),
 * then the best-ranked 720p, then 480p. Only entries with a stream resolver link, of the requested episode, never CAM/3D/promo.
 * Returns the candidates in order ([] = read the played stream itself).
 */
function momentsCopyCandidates(list, playedLabel, playedRelease) {
    const label = String(playedLabel || '').toLowerCase();
    if (!/^(2160p|4k|uhd|source|remux)$/.test(label)) return [];
    const qual = (t) => {
        const text = `${t.quality || ''} ${t.desc || ''} ${t.name || ''}`.toLowerCase();
        if (/\b720p?\b/.test(text)) return 720;
        if (/\b480p?\b/.test(text)) return 480;
        return 0;
    };
    const groupOf = (s) => ((String(s || '').replace(/\.(mkv|mp4|avi|m4v)$/i, '').match(/-([A-Za-z0-9]+)\s*$/) || [])[1] || '').toLowerCase();
    const group = groupOf(playedRelease);
    return (Array.isArray(list) ? list : [])
        .map((t, i) => ({ t, i, q: qual(t), same: !!group && groupOf(t.desc) === group }))
        .filter(x => x.q && x.t.url && x.t.fit !== 'other' && !isRejectedForAutoPlay(x.t))
        .sort((a, b) => (b.same - a.same) || (b.q - a.q) || (a.i - b.i))
        .map(x => x.t);
}

window.momentsCopyCandidates = momentsCopyCandidates;
window.isRejectedForAutoPlay = isRejectedForAutoPlay;
window.scoreTorrent = scoreTorrent;
window.rankTorrents = rankTorrents;
window.preferSmallerCopies = preferSmallerCopies;
window.buildPlayQueue = buildPlayQueue;
window.sourcesOfQuality = sourcesOfQuality;
window.pickBackupDebridSource = pickBackupDebridSource;
window.PLAY_QUEUE_BUDGET_MS = PLAY_QUEUE_BUDGET_MS;
window.pickWaitSources = pickWaitSources;
window.DEBRID_WAIT = { rounds: DEBRID_WAIT_ROUNDS, intervalMs: DEBRID_WAIT_INTERVAL_MS };

// Node (tests): the same functions without a browser.
if (typeof module !== 'undefined' && module.exports) {
    module.exports = { scoreTorrent, rankTorrents, preferSmallerCopies, SMALLER_COPY_RATIO, isRejectedForAutoPlay, buildPlayQueue, sourcesOfQuality, pickBackupDebridSource, momentsCopyCandidates,
                       pickWaitSources, PLAY_QUEUE_MAX, PLAY_QUEUE_BUDGET_MS, DEBRID_WAIT_ROUNDS, DEBRID_WAIT_INTERVAL_MS };
}

