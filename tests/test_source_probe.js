// tests/test_source_probe.js — one ffprobe and one index read per source link (Sun, 20 Dec 2026).
//
//   node tests/test_source_probe.js
//
// Opening a stream on the iPad probed the same debrid link twice (audio probe, HLS route) and read the MKV index
// after the probe; opening again with the chosen audio track did it all again.

const assert = require('assert');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const sp = require(path.join(ROOT, 'src', 'source-probe.js'));

const tests = [];
const test = (name, fn) => tests.push([name, fn]);
const reset = () => { sp._probes.clear(); sp._indexes.clear(); };

test('callers at the same time share one probe, and a later one reuses it', async () => {
    reset();
    let runs = 0;
    const run = () => { runs++; return new Promise(r => setTimeout(() => r('{"format":{}}'), 20)); };
    const [a, b] = await Promise.all([sp.probeSource('https://x/1', { run }), sp.probeSource('https://x/1', { run })]);
    assert.strictEqual(a, b);
    await sp.probeSource('https://x/1', { run });
    assert.strictEqual(runs, 1);
    await sp.probeSource('https://x/2', { run });
    assert.strictEqual(runs, 2);
});

test('a failed probe is not kept: the next caller probes again', async () => {
    reset();
    let runs = 0;
    const bad = () => { runs++; return Promise.reject(new Error('timed out')); };
    await assert.rejects(sp.probeSource('https://x/3', { run: bad }));
    await new Promise(r => setImmediate(r));
    const ok = () => { runs++; return Promise.resolve('{}'); };
    assert.strictEqual(await sp.probeSource('https://x/3', { run: ok }), '{}');
    assert.strictEqual(runs, 2);
});

test('a probe through a proxy is not shared', async () => {
    reset();
    let runs = 0;
    const run = () => { runs++; return Promise.resolve('{}'); };
    await sp.probeSource('https://x/4', { run, proxyEnv: { http_proxy: 'http://p' } });
    await sp.probeSource('https://x/4', { run, proxyEnv: { http_proxy: 'http://p' } });
    assert.strictEqual(runs, 2);
    assert.strictEqual(sp._probes.size, 0);
});

test('the index is read once per link', async () => {
    reset();
    let reads = 0;
    // not an MKV: readCues answers null after reading the head, once
    const read = async (start, end) => { reads++; return Buffer.alloc(Math.min(64, end - start + 1)); };
    const a = await sp.sourceIndex('https://x/5', { read }).catch(e => e);
    const n = reads;
    const b = await sp.sourceIndex('https://x/5', { read }).catch(e => e);
    assert.strictEqual(reads, n, 'the second call read nothing');
    assert.strictEqual(String(a), String(b));
});

test('the probe asks for what the HLS route and the audio probe both need', () => {
    const args = sp.probeArgs('https://x/6').join(' ');
    for (const k of ['format_name', 'height', 'pix_fmt', 'dv_profile', 'stream_tags=language', 'channels', 'format=duration']) {
        assert.ok(args.includes(k), k);
    }
});

(async () => {
    let failed = 0;
    for (const [name, fn] of tests) {
        try { await fn(); console.log(`ok   ${name}`); } catch (e) { failed++; console.log(`FAIL ${name}\n     ${e.stack}`); }
    }
    console.log(`${tests.length - failed}/${tests.length} passed`);
    process.exit(failed ? 1 : 0);
})();
