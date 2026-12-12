// tests/test_transcode_mse.js — the transcode player's buffer decisions (js/player/transcode-buffer.js): chunk
// slicing, the backpressure watermarks, pruning behind the playhead, and a full SourceBuffer that keeps its chunk.
// Run: node tests/test_transcode_mse.js

const assert = require('assert');
const B = require('../js/player/transcode-buffer');

// 1. A chunk sliced out of a pooled Buffer keeps only its own bytes
const pool = Buffer.alloc(100, 0xAA);
const slice = pool.subarray(20, 30);
slice.fill(0x55);
const ab = B.toArrayBuffer(slice);
assert.strictEqual(ab.byteLength, 10);
assert.ok(new Uint8Array(ab).every((b) => b === 0x55));
assert.strictEqual(B.toArrayBuffer({ data: [1, 2, 3] }).byteLength, 3);
const raw = new ArrayBuffer(4);
assert.strictEqual(B.toArrayBuffer(raw), raw);
assert.strictEqual(B.toArrayBuffer(null), null);
console.log('ok 1 chunk slicing');

// 2. Forward buffer: inside a range, before the first range (a session's start), in a gap
assert.strictEqual(B.forwardSeconds([[100, 140]], 110), 30);
assert.strictEqual(B.forwardSeconds([[100, 140]], 99.5), 40);
assert.strictEqual(B.forwardSeconds([[100, 140], [200, 210]], 150), 0);
assert.strictEqual(B.forwardSeconds([], 10), 0);
// a TimeRanges-like object works too
const tr = { length: 1, start: () => 0, end: () => 50 };
assert.strictEqual(B.forwardSeconds(tr, 20), 30);
console.log('ok 2 forward buffer');

// 3. Watermarks with hysteresis: pause above 35 s or 30 chunks, resume under 18 s and 15 chunks, else stay
assert.strictEqual(B.watermark(40, 5, false), 'pause');
assert.strictEqual(B.watermark(10, 35, false), 'pause');
assert.strictEqual(B.watermark(25, 10, false), null);
assert.strictEqual(B.watermark(25, 10, true), null);
assert.strictEqual(B.watermark(10, 5, true), 'resume');
assert.strictEqual(B.watermark(10, 20, true), null);
assert.strictEqual(B.watermark(10, 5, false), null);   // running already: nothing to do
console.log('ok 3 watermarks');

// 4. Pruning keeps 20 s behind the playhead and waits until 15 s can go
assert.deepStrictEqual(B.pruneRange([[0, 300]], 100), [0, 80]);
assert.strictEqual(B.pruneRange([[0, 300]], 30), null);         // only 10 s behind the 20 s kept
assert.strictEqual(B.pruneRange([[3000, 3040]], 0), null);      // a session starting late, playhead not there yet
assert.strictEqual(B.pruneRange([], 100), null);
// a full buffer frees down to 5 s behind, and nothing when it is all ahead
assert.deepStrictEqual(B.quotaEvictRange([[0, 300]], 100), [0, 95]);
assert.strictEqual(B.quotaEvictRange([[98, 300]], 100), null);
console.log('ok 4 pruning');

// 5. The flush loop of js/player/transcode.js: a chunk leaves the queue only once appendBuffer takes it
class MockSourceBuffer {
    constructor() { this.appends = []; this.full = false; }
    appendBuffer(c) {
        if (this.full) { const e = new Error('full'); e.name = 'QuotaExceededError'; throw e; }
        this.appends.push(c);
    }
}
const sb = new MockSourceBuffer();
const queue = ['c1', 'c2', 'c3'];
function flush() {
    if (!queue.length) return;
    try { sb.appendBuffer(queue[0]); queue.shift(); } catch (e) { if (e.name !== 'QuotaExceededError') throw e; }
}
flush();
sb.full = true; flush();
assert.deepStrictEqual(queue, ['c2', 'c3'], 'a refused chunk stays at the head');
sb.full = false; flush(); flush();
assert.deepStrictEqual(sb.appends, ['c1', 'c2', 'c3']);

// and transcode.js really is written that way (shift after appendBuffer, no drop on QuotaExceeded)
const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'js', 'player', 'transcode.js'), 'utf8');
assert.ok(/sb\.appendBuffer\(queue\[0\]\);\s*\n\s*queue\.shift\(\);/.test(src), 'transcode.js shifts only after appendBuffer');
assert.ok(!/appendBuffer\(queue\.shift\(\)\)/.test(src), 'transcode.js no longer drops the chunk on a refused append');
console.log('ok 5 no dropped chunks');

console.log('ALL TRANSCODE MSE TESTS PASSED');
