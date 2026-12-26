// tests/test_old_channel_names.js — the iPhone and TV apps already installed keep working: the names their channels had
// before Sat, 26 Dec 2026 still answer, and every one of them leads to a channel that exists.
//
//   node tests/test_old_channel_names.js

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { IpcBridge, OLD_CHANNELS } = require('../web/ipc-bridge');

const root = path.join(__dirname, '..');
const sources = fs.readdirSync(path.join(root, 'src'), { recursive: true }).filter(f => f.endsWith('.js'))
    .map(f => fs.readFileSync(path.join(root, 'src', f), 'utf8')).join('\n');
for (const [old, now] of Object.entries(OLD_CHANNELS)) {
    assert.ok(sources.includes(`ipcMain.handle('${now}'`), `${old} -> ${now}: no such channel`);
    assert.ok(!sources.includes(`ipcMain.handle('${old}'`), `${old} is still registered`);
}
// what the installed apps ask for by an old name (vault-tv src/api, ios/VaultStreaming)
for (const name of ['search-tmdb', 'discover-tmdb', 'get-tmdb-movie', 'get-tmdb-tv', 'get-tmdb-tv-season', 'tmdb-person-credits',
    'get-kinocheck-trailer', 'deepbrid-stream', 'rd-stream-torrent']) assert.ok(OLD_CHANNELS[name], name);

(async () => {
    const bridge = new IpcBridge();
    bridge.ipcMain.handle('search-catalog', (_e, q) => `found ${q}`);
    assert.deepStrictEqual(await bridge.invoke('search-tmdb', ['dune'], 'tv'), { ok: true, result: 'found dune' });
    assert.deepStrictEqual(await bridge.invoke('search-catalog', ['dune'], 'tv'), { ok: true, result: 'found dune' });
    assert.strictEqual((await bridge.invoke('toString', [], 'tv')).ok, false);
    console.log('old channel names: all checks pass');
})().catch((e) => { console.error(e); process.exit(1); });
