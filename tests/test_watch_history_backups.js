// tests/test_watch_history_backups.js — atomic writes, staggered .bak.json, daily snapshots, and corrupt recovery.
//
//   node tests/test_watch_history_backups.js

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

function freshHistoryModule(userDataDir) {
    const modPath = require.resolve('../src/watch-history');
    delete require.cache[modPath];
    const mod = require(modPath);
    const handlers = {};
    mod.registerWatchHistoryHandlers(
        { handle: (ch, fn) => { handlers[ch] = fn; } },
        { getPath: () => userDataDir }
    );
    return { mod, handlers };
}

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

test('atomic primary write, staggered .bak.json, and daily snapshot', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vs-wh-1-'));
    try {
        const { mod, handlers } = freshHistoryModule(dir);
        await handlers['watch-history:set-progress']({}, {
            mediaType: 'movie', tmdbId: 603, title: 'The Matrix',
            positionSec: 120, durationSec: 7200
        });
        mod.flushNow();
        assert.ok(fs.existsSync(path.join(dir, 'vault-watch-history.json')), 'primary written');
        mod._internals.flushBackupNow();
        assert.ok(fs.existsSync(path.join(dir, 'vault-watch-history.bak.json')), 'bak written');
        const day = new Date().toISOString().slice(0, 10);
        assert.ok(fs.existsSync(path.join(dir, 'backups', `vault-watch-history-${day}.json`)), 'daily snapshot written');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('corrupt primary recovers from .bak.json and preserves .corrupt.*', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vs-wh-2-'));
    try {
        const sample = { items: { 'movie:603': { key: 'movie:603', title: 'The Matrix', positionSec: 300, lastWatched: '2026-12-03T12:00:00.000Z' } } };
        fs.writeFileSync(path.join(dir, 'vault-watch-history.json'), '{"items":{"movie:603":', 'utf8');
        fs.writeFileSync(path.join(dir, 'vault-watch-history.bak.json'), JSON.stringify(sample), 'utf8');

        const { handlers } = freshHistoryModule(dir);
        const res = await handlers['watch-history:get-all']({}, {});
        assert.strictEqual(res.items.length, 1);
        assert.strictEqual(res.items[0].title, 'The Matrix');
        const files = fs.readdirSync(dir);
        assert.ok(files.some(f => f.startsWith('vault-watch-history.json.corrupt.')), 'corrupt primary preserved');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('corrupt primary + corrupt .bak.json recovers from daily snapshot', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vs-wh-3-'));
    try {
        const sample = { items: { 'tv:1433:s12e1': { key: 'tv:1433:s12e1', title: 'American Dad!', positionSec: 400, lastWatched: '2026-12-02T12:00:00.000Z' } } };
        fs.writeFileSync(path.join(dir, 'vault-watch-history.json'), 'CORRUPT', 'utf8');
        fs.writeFileSync(path.join(dir, 'vault-watch-history.bak.json'), 'ALSO_CORRUPT', 'utf8');
        fs.mkdirSync(path.join(dir, 'backups'), { recursive: true });
        fs.writeFileSync(path.join(dir, 'backups', 'vault-watch-history-2026-12-02.json'), JSON.stringify(sample), 'utf8');

        const { handlers } = freshHistoryModule(dir);
        const res = await handlers['watch-history:get-all']({}, {});
        assert.strictEqual(res.items.length, 1);
        assert.strictEqual(res.items[0].title, 'American Dad!');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('empty flush does not overwrite non-empty .bak.json unless allowEmptyBackup', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vs-wh-4-'));
    try {
        const sample = { items: { 'movie:603': { key: 'movie:603', title: 'The Matrix', positionSec: 300 } } };
        fs.writeFileSync(path.join(dir, 'vault-watch-history.bak.json'), JSON.stringify(sample), 'utf8');

        const { mod, handlers } = freshHistoryModule(dir);
        mod.loadHistory();
        mod._internals.flushBackupNow();
        const bakStill = JSON.parse(fs.readFileSync(path.join(dir, 'vault-watch-history.bak.json'), 'utf8'));
        assert.strictEqual(Object.keys(bakStill.items).length, 1, 'non-empty bak preserved');

        await handlers['watch-history:clear']({});
        mod.flushNow();
        mod._internals.flushBackupNow();
        const bakCleared = JSON.parse(fs.readFileSync(path.join(dir, 'vault-watch-history.bak.json'), 'utf8'));
        assert.strictEqual(Object.keys(bakCleared.items).length, 0, 'explicit clear updates bak');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

(async () => {
    let failed = 0;
    for (const [name, fn] of tests) {
        try { await fn(); console.log(`ok   ${name}`); }
        catch (e) { failed++; console.log(`FAIL ${name}\n     ${e.stack}`); }
    }
    console.log(`${tests.length - failed}/${tests.length} passed`);
    process.exit(failed ? 1 : 0);
})();
