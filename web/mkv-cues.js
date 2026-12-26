// web/mkv-cues.js — the keyframe times of a Matroska file, read from its index (Cues) with a few byte-range reads
// (Wed, 16 Dec 2026). Used by web/hls-route.js's copy mode: the video is copied, not encoded, so segments can only
// start on the source's own keyframes, and the playlist has to know where they are before anything is made.
//
// Reads: the first 256 KB (EBML header, Segment, SeekHead, Info, Tracks), then the Cues element where the SeekHead
// says it is (usually at the end of the file, a few hundred KB). Nothing else of the film is downloaded.
//
// readCues(readRange) -> { duration, keyframes: [seconds...], videoTrack, codecId } or null when the file has no
// usable index (no Cues listed in the SeekHead, no video cue points): the caller falls back to encoding.
// readRange(start, endInclusive) -> Promise<Buffer>.

const ID = {
    EBML: 0x1A45DFA3, Segment: 0x18538067, SeekHead: 0x114D9B74, Seek: 0x4DBB, SeekID: 0x53AB, SeekPosition: 0x53AC,
    Info: 0x1549A966, TimecodeScale: 0x2AD7B1, Duration: 0x4489, Tracks: 0x1654AE6B, TrackEntry: 0xAE,
    TrackNumber: 0xD7, TrackType: 0x83, CodecID: 0x86, Cues: 0x1C53BB6B, CuePoint: 0xBB, CueTime: 0xB3,
    CueTrackPositions: 0xB7, CueTrack: 0xF7, Cluster: 0x1F43B675,
};
const HEAD_BYTES = 256 * 1024;
const MAX_CUES_BYTES = 32 * 1024 * 1024;
const UNKNOWN = -1;

/** An element ID at `p` (its marker bits kept, as IDs are written): { id, len } or null. */
function readId(buf, p) {
    if (p >= buf.length) return null;
    const b = buf[p];
    const len = b & 0x80 ? 1 : b & 0x40 ? 2 : b & 0x20 ? 3 : b & 0x10 ? 4 : 0;
    if (!len || p + len > buf.length) return null;
    let id = 0;
    for (let i = 0; i < len; i++) id = id * 256 + buf[p + i];
    return { id, len };
}

/** A size (vint) at `p`: { size, len }; size UNKNOWN for "unknown size" (all ones). */
function readSize(buf, p) {
    if (p >= buf.length) return null;
    const b = buf[p];
    let len = 1;
    while (len <= 8 && !(b & (0x80 >> (len - 1)))) len++;
    if (len > 8 || p + len > buf.length) return null;
    let v = b & (0xFF >> len);
    let allOnes = v === (0xFF >> len);
    for (let i = 1; i < len; i++) {
        v = v * 256 + buf[p + i];
        if (buf[p + i] !== 0xFF) allOnes = false;
    }
    return { size: allOnes ? UNKNOWN : v, len };
}

/** The element header at `p`: { id, size, dataStart, end } (end null for an unknown size) or null. */
function header(buf, p) {
    const i = readId(buf, p);
    if (!i) return null;
    const s = readSize(buf, p + i.len);
    if (!s) return null;
    const dataStart = p + i.len + s.len;
    return { id: i.id, size: s.size, dataStart, end: s.size === UNKNOWN ? null : dataStart + s.size };
}

/** Child elements of [start, end) in buf (stops at what is cut off). */
function* children(buf, start, end) {
    let p = start;
    const stop = Math.min(end, buf.length);
    while (p < stop) {
        const h = header(buf, p);
        if (!h || h.end === null || h.end > stop) {
            if (h) yield { ...h, truncated: true };
            return;
        }
        yield h;
        p = h.end;
    }
}

function uint(buf, h) {
    let v = 0;
    for (let i = h.dataStart; i < h.end; i++) v = v * 256 + buf[i];
    return v;
}

function float(buf, h) {
    const n = h.end - h.dataStart;
    if (n === 4) return buf.readFloatBE(h.dataStart);
    if (n === 8) return buf.readDoubleBE(h.dataStart);
    return null;
}

/** Parse the head: segment data start, Cues position (absolute), timecode scale, duration, video track. */
function parseHead(buf) {
    const ebml = header(buf, 0);
    if (!ebml || ebml.id !== ID.EBML || ebml.end === null) return null;
    const seg = header(buf, ebml.end);
    if (!seg || seg.id !== ID.Segment) return null;
    const out = { segmentStart: seg.dataStart, cuesPos: null, timecodeScale: 1000000, duration: null, videoTrack: null, codecId: null };
    for (const el of children(buf, seg.dataStart, seg.end === null ? buf.length : seg.end)) {
        if (el.truncated) break;
        if (el.id === ID.SeekHead) {
            for (const seek of children(buf, el.dataStart, el.end)) {
                if (seek.id !== ID.Seek) continue;
                let sid = null, pos = null;
                for (const f of children(buf, seek.dataStart, seek.end)) {
                    if (f.id === ID.SeekID) sid = uint(buf, f);
                    if (f.id === ID.SeekPosition) pos = uint(buf, f);
                }
                if (sid === ID.Cues && pos !== null && out.cuesPos === null) out.cuesPos = seg.dataStart + pos;
            }
        } else if (el.id === ID.Info) {
            for (const f of children(buf, el.dataStart, el.end)) {
                if (f.id === ID.TimecodeScale) out.timecodeScale = uint(buf, f);
                if (f.id === ID.Duration) out.duration = float(buf, f);
            }
        } else if (el.id === ID.Tracks) {
            for (const te of children(buf, el.dataStart, el.end)) {
                if (te.id !== ID.TrackEntry) continue;
                let num = null, type = null, codec = null;
                for (const f of children(buf, te.dataStart, te.end)) {
                    if (f.id === ID.TrackNumber) num = uint(buf, f);
                    if (f.id === ID.TrackType) type = uint(buf, f);
                    if (f.id === ID.CodecID) codec = buf.toString('latin1', f.dataStart, f.end).replace(/\0+$/, '');
                }
                if (type === 1 && out.videoTrack === null) { out.videoTrack = num; out.codecId = codec; }
            }
        } else if (el.id === ID.Cluster) {
            break;   // media starts: whatever the head holds is read
        }
    }
    if (out.duration !== null) out.duration = out.duration * out.timecodeScale / 1e9;
    return out;
}

/** Keyframe times (seconds, sorted, unique) of `track` from a Cues element's bytes. */
function parseCues(buf, cues, track, timecodeScale) {
    const times = [];
    for (const cp of children(buf, cues.dataStart, cues.end)) {
        if (cp.id !== ID.CuePoint || cp.truncated) continue;
        let time = null, forTrack = false;
        for (const f of children(buf, cp.dataStart, cp.end)) {
            if (f.id === ID.CueTime) time = uint(buf, f);
            if (f.id === ID.CueTrackPositions) {
                for (const g of children(buf, f.dataStart, f.end)) if (g.id === ID.CueTrack && uint(buf, g) === track) forTrack = true;
            }
        }
        if (time !== null && forTrack) times.push(time * timecodeScale / 1e9);
    }
    times.sort((a, b) => a - b);
    return times.filter((t, i) => i === 0 || t - times[i - 1] > 1e-6);
}

async function readCues(readRange) {
    const head = await readRange(0, HEAD_BYTES - 1);
    const h = parseHead(head);
    if (!h || h.cuesPos === null || h.videoTrack === null) return null;
    const first = await readRange(h.cuesPos, h.cuesPos + 15);
    const ch = header(first, 0);
    if (!ch || ch.id !== ID.Cues || ch.end === null || ch.end > MAX_CUES_BYTES) return null;
    const cuesBuf = await readRange(h.cuesPos, h.cuesPos + ch.end - 1);
    const keyframes = parseCues(cuesBuf, header(cuesBuf, 0), h.videoTrack, h.timecodeScale);
    if (keyframes.length < 2) return null;
    return { duration: h.duration, keyframes, videoTrack: h.videoTrack, codecId: h.codecId };
}

/** readRange over HTTP (Range requests; redirects followed, as stream resolver answers with the debrid link). */
function httpRangeReader(url, { timeoutMs = 20000 } = {}) {
    return async (start, end) => {
        const res = await fetch(url, { headers: { Range: `bytes=${start}-${end}` }, redirect: 'follow', signal: AbortSignal.timeout(timeoutMs) });
        if (res.status !== 206) {
            try { res.body && res.body.cancel(); } catch (_) { /* nothing to cancel */ }
            throw new Error(`range ${start}-${end}: HTTP ${res.status}`);
        }
        return Buffer.from(await res.arrayBuffer());
    };
}

/** readRange over a local file (tests). */
function fileRangeReader(file) {
    const fs = require('fs');
    return async (start, end) => {
        const fd = await fs.promises.open(file, 'r');
        try {
            const len = end - start + 1;
            const buf = Buffer.alloc(len);
            const { bytesRead } = await fd.read(buf, 0, len, start);
            return buf.subarray(0, bytesRead);
        } finally {
            await fd.close();
        }
    };
}

module.exports = { readCues, httpRangeReader, fileRangeReader, _parseHead: parseHead, _header: header };
