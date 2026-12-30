// tests/test_comet_home.js — Comet on this PC (web/service/comet): nothing secret in its log, its settings, its file lock.
//
//   node tests/test_comet_home.js      (needs Python; the lock part needs Windows)

const assert = require('assert');
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const python = ['python', 'python3'].find((p) => spawnSync(p, ['--version']).status === 0);
if (!python) { console.log('skipped: no Python here'); process.exit(0); }
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vw-comet-'));
fs.writeFileSync(path.join(dir, 'comet.env'), '# a note\nZILEAN_URL=https://z.example.test\nSOME_API_KEY=sekret99\nSCRAPE_PROWLARR=live\nDATABASE_TYPE=postgresql\nDATABASE_URL=u:p@h\n');
const code = `
import json, os, sys
sys.path.insert(0, sys.argv[1])
import run
env, st = run.environments()
lines = ["=   st-abc:RANDOMpw12", "GET /eyJhIjoiYiIsImMiOiJkIn0=/stream/movie/tt1.json", "see https://x.example.test/z?apikey=1 now",
         "api_key: 'abcd' ok", "using sekret99", "using \\x1b[36msek\\x1b[0mret99", "Authorization: Bearer abc.def", "Found 12 torrents: tt0133093"]
lock = None
if sys.platform == "win32":
    src = open(os.path.join(sys.argv[1], "windows.py"), encoding="utf-8").read().split('if sys.platform == "win32":')[0]
    w = {}; exec(src, w)
    p = os.path.join(sys.argv[2], "lock"); a = open(p, "w"); b = open(p, "w")
    w["_flock"](a.fileno(), 6)
    try: w["_flock"](b.fileno(), 6); lock = "taken twice"
    except BlockingIOError: w["_flock"](a.fileno(), 8); w["_flock"](b.fileno(), 6); lock = "ok"
print(json.dumps({"env": {k: env.get(k) for k in ("ZILEAN_URL", "DATABASE_TYPE", "DATABASE_URL", "SCRAPE_PROWLARR", "FASTAPI_HOST", "OTHER_TOKEN")},
                  "peer": st["STREMTHRU_PEER_URI"], "listen": st["STREMTHRU_LISTEN_ADDR"], "key": st.get("SOME_API_KEY"), "log": [run.clean(l) for l in lines], "lock": lock}))
`;
const r = spawnSync(python, ['-c', code, path.join(__dirname, '..', 'web', 'service', 'comet'), dir],
    { encoding: 'utf8', env: { ...process.env, VW_COMET_HOME: dir, VW_COMET_DATA: '', OTHER_TOKEN: 'x', PYTHONDONTWRITEBYTECODE: '1' } });
assert.strictEqual(r.status, 0, r.stderr);
const o = JSON.parse(r.stdout);
assert.deepStrictEqual(o.env, { ZILEAN_URL: 'https://z.example.test', DATABASE_TYPE: 'sqlite', DATABASE_URL: null, SCRAPE_PROWLARR: 'False', FASTAPI_HOST: '127.0.0.1', OTHER_TOKEN: null });
assert.strictEqual(o.peer, '-', 'the public instance would receive every debrid key');
assert.match(o.listen, /^127\.0\.0\.1:/);
assert.strictEqual(o.key, null);
assert.deepStrictEqual(o.log, ['=   st-abc:(hidden)', 'GET /(config).json', 'see (link) now', "api_key: '(hidden)' ok", 'using (hidden)', 'using (hidden)',
    'Authorization: (hidden)', 'Found 12 torrents: tt0133093']);
if (process.platform === 'win32') assert.strictEqual(o.lock, 'ok');
fs.rmSync(dir, { recursive: true, force: true });
console.log('ok: nothing secret in the log, the settings, the file lock');
