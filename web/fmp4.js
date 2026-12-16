// web/fmp4.js — the little of the ISO BMFF (MP4) box format web/hls-route.js's copy mode needs (Wed, 16 Dec 2026):
// the video track's timescale in an init segment, and the decode time a fragment starts at (its tfdt). The copy mode
// places ffmpeg's fragments on the playlist by these times, not by their numbers, because a run asked to start at a
// keyframe can start one keyframe earlier.

const CONTAINERS = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl', 'mvex', 'moof', 'traf', 'edts', 'dinf']);

/** Top-level (or child) boxes of buf[start, end): { type, start, dataStart, end }. */
function* boxes(buf, start = 0, end = buf.length) {
    let p = start;
    while (p + 8 <= end) {
        let size = buf.readUInt32BE(p);
        const type = buf.toString('latin1', p + 4, p + 8);
        let head = 8;
        if (size === 1) {
            if (p + 16 > end) return;
            size = Number(buf.readBigUInt64BE(p + 8));
            head = 16;
        } else if (size === 0) {
            size = end - p;
        }
        if (size < head || p + size > end) return;
        yield { type, start: p, dataStart: p + head, end: p + size };
        p += size;
    }
}

function find(buf, path, start = 0, end = buf.length) {
    const [first, ...rest] = path;
    for (const b of boxes(buf, start, end)) {
        if (b.type !== first) continue;
        if (!rest.length) return b;
        if (!CONTAINERS.has(b.type)) continue;
        const hit = find(buf, rest, b.dataStart, b.end);
        if (hit) return hit;
    }
    return null;
}

/** { trackId, timescale } of the init segment's first video track ('vide' handler), or null. */
function videoTrack(init) {
    const moov = find(init, ['moov']);
    if (!moov) return null;
    for (const trak of boxes(init, moov.dataStart, moov.end)) {
        if (trak.type !== 'trak') continue;
        const hdlr = find(init, ['mdia', 'hdlr'], trak.dataStart, trak.end);
        if (!hdlr || init.toString('latin1', hdlr.dataStart + 8, hdlr.dataStart + 12) !== 'vide') continue;
        const tkhd = find(init, ['tkhd'], trak.dataStart, trak.end);
        const mdhd = find(init, ['mdia', 'mdhd'], trak.dataStart, trak.end);
        if (!tkhd || !mdhd) return null;
        const tv = init[tkhd.dataStart];
        const trackId = init.readUInt32BE(tkhd.dataStart + (tv === 1 ? 20 : 12));
        const mv = init[mdhd.dataStart];
        const timescale = init.readUInt32BE(mdhd.dataStart + (mv === 1 ? 20 : 12));
        return { trackId, timescale };
    }
    return null;
}

/** The decode time (seconds) the first fragment of `frag` starts at for `track`, or null. */
function fragmentTime(frag, track) {
    for (const moof of boxes(frag)) {
        if (moof.type !== 'moof') continue;
        for (const traf of boxes(frag, moof.dataStart, moof.end)) {
            if (traf.type !== 'traf') continue;
            const tfhd = find(frag, ['tfhd'], traf.dataStart, traf.end);
            if (!tfhd || frag.readUInt32BE(tfhd.dataStart + 4) !== track.trackId) continue;
            const tfdt = find(frag, ['tfdt'], traf.dataStart, traf.end);
            if (!tfdt) return null;
            const v = frag[tfdt.dataStart];
            const t = v === 1 ? Number(frag.readBigUInt64BE(tfdt.dataStart + 4)) : frag.readUInt32BE(tfdt.dataStart + 4);
            return t / track.timescale;
        }
        return null;
    }
    return null;
}

module.exports = { boxes, find, videoTrack, fragmentTime };
