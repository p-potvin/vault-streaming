// js/player/transcode-buffer.js — the buffer decisions of the transcode player (js/player/transcode.js), kept free
// of the DOM so tests/test_transcode_mse.js can run them under Node.
//
// Backpressure: ffmpeg is paused (its stdout stops being read, so its pipe fills and it blocks) when the player has
// more than PAUSE_AHEAD_S seconds buffered ahead of the playhead or more than PAUSE_QUEUE chunks waiting, and resumed
// under RESUME_AHEAD_S and RESUME_QUEUE. Before this, a full SourceBuffer threw QuotaExceededError and the chunk was
// dropped, which corrupts a sequence-mode stream.
//
// Pruning: KEEP_BEHIND_S seconds stay behind the playhead for a short rewind; older media is removed once at least
// PRUNE_MIN_S seconds can go. On QuotaExceededError the player evicts down to QUOTA_KEEP_BEHIND_S and retries the
// same chunk.

(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.VWTranscodeBuffer = api;
})(typeof self !== 'undefined' ? self : this, function () {
    const PAUSE_AHEAD_S = 35;
    const PAUSE_QUEUE = 30;
    const RESUME_AHEAD_S = 18;
    const RESUME_QUEUE = 15;
    const KEEP_BEHIND_S = 20;
    const PRUNE_MIN_S = 15;
    const QUOTA_KEEP_BEHIND_S = 5;

    /** A chunk as it arrives (ArrayBuffer, Buffer / Uint8Array view, or {data:[...]}) as an ArrayBuffer holding only
     *  its own bytes: `view.buffer` alone can carry a whole pooled Buffer around it. */
    function toArrayBuffer(buf) {
        if (!buf) return null;
        if (buf instanceof ArrayBuffer) return buf;
        if (ArrayBuffer.isView(buf)) return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
        if (buf.data && Array.isArray(buf.data)) return new Uint8Array(buf.data).buffer;
        try { return new Uint8Array(buf).buffer; } catch (_) { return null; }
    }

    /** `buffered` as a plain array of [start, end] (a TimeRanges, or an array already). */
    function ranges(buffered) {
        if (!buffered) return [];
        if (Array.isArray(buffered)) return buffered;
        const out = [];
        for (let i = 0; i < buffered.length; i++) out.push([buffered.start(i), buffered.end(i)]);
        return out;
    }

    /** Seconds buffered ahead of `cur` in the range that holds it (0 when `cur` is in none). A playhead up to a
     *  second before the first range (the start of a session) counts as in it. */
    function forwardSeconds(buffered, cur) {
        const r = ranges(buffered);
        for (const [s, e] of r) if (cur >= s - 0.5 && cur <= e) return Math.max(0, e - Math.max(cur, s));
        if (r.length && cur < r[0][0] && cur >= r[0][0] - 1) return r[0][1] - r[0][0];
        return 0;
    }

    /** 'pause', 'resume' or null (stay as it is) for the current forward buffer, queue length and paused state. */
    function watermark(aheadS, queueLen, paused) {
        if (!paused && (aheadS > PAUSE_AHEAD_S || queueLen > PAUSE_QUEUE)) return 'pause';
        if (paused && aheadS < RESUME_AHEAD_S && queueLen < RESUME_QUEUE) return 'resume';
        return null;
    }

    /** [start, end] to remove behind the playhead, or null when less than PRUNE_MIN_S could go. */
    function pruneRange(buffered, cur, keepBehind = KEEP_BEHIND_S, minFree = PRUNE_MIN_S) {
        const r = ranges(buffered);
        if (!r.length || !Number.isFinite(cur)) return null;
        const start = r[0][0];
        const end = cur - keepBehind;
        return end - start >= minFree ? [start, end] : null;
    }

    /** [start, end] to remove when the SourceBuffer is full: everything but QUOTA_KEEP_BEHIND_S behind the playhead,
     *  or null when there is less than 2 s to free (the buffer is all ahead: wait for playback to use it). */
    function quotaEvictRange(buffered, cur) {
        return pruneRange(buffered, cur, QUOTA_KEEP_BEHIND_S, 2);
    }

    return {
        PAUSE_AHEAD_S, PAUSE_QUEUE, RESUME_AHEAD_S, RESUME_QUEUE, KEEP_BEHIND_S, PRUNE_MIN_S, QUOTA_KEEP_BEHIND_S,
        toArrayBuffer, forwardSeconds, watermark, pruneRange, quotaEvictRange,
    };
});
