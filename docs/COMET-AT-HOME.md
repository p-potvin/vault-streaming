# Streaming served from this PC alone

**No app uses Comet any more since 2.48.0 (Wed, 30 Dec 2026): vault-debrid took its place. What is described here is kept,
unused, for about a week as a way back.**

Written Wed, 30 Dec 2026. michael: "it shouldnt ever need greencloud. only comet, which is on OVH, is external and we
should definitely bring it here since double IPs are not a concern anymore".

| Piece | Before | Now |
|---|---|---|
| `https://streaming.vaultwares.ca` | greencloud's nginx, every byte twice over the internet | **Home Front Door** runnable, `web/service/front-door.js`, 443 on this PC |
| Comet and StremThru | containers on OVH behind a VPN, Postgres, the Debrid Egress Proxy for AllDebrid | **Comet** runnable, `web/service/start-comet.ps1`, natively on Windows, one SQLite file, home connection |
| Comet for the TV | `http://100.67.25.118:5173` | `http://100.71.101.21:5173` (the front door passes it on; tailnet only) |

What still involves greencloud: the tailnet's names (dnsmasq), and the certificate's renewal, because the public name points
there. The front door fetches the certificate over ssh once a day; when greencloud does not answer, the one on disk goes on.

## Comet and StremThru, natively on Windows

`E:\VaultWares\comet\native` (administrators only; about 450 MB of memory for both programs):

| What | How it was made (Wed, 30 Dec 2026) |
|---|---|
| `app\comet` | Comet's source at `f56677f`, the version that ran on OVH, unchanged |
| `.venv` | `uv sync --frozen --no-dev --no-install-project --python 3.13` in that source, with `UV_PROJECT_ENVIRONMENT` set to this folder (the title parser is compiled: needs Rust and Visual Studio's build tools) |
| `stremthru.exe` | StremThru 0.106.0. No Windows build is published. Go 1.26 with Zig as the C compiler: `CGO_ENABLED=1`, `CC="zig cc -target x86_64-windows-gnu"`, `go build -trimpath --tags sqlite_fts5,sqlite_stat4 -ldflags="-s -w" -o stremthru.exe .` (without its dashboard, unused here) |
| `comet.env` | the settings with the keys: never print it, never copy it into a repository |
| `data` | both databases |

`web/service/comet/run.py` starts both and hides links and keys in the log; `web/service/comet/windows.py` starts Comet itself and gives
one of its libraries the file lock Windows lacks. StremThru has a memory ceiling (`GOMEMLIMIT`).

For a few hours that day the same programs ran in a small WSL system, `vw-comet` (`E:\VaultWares\comet\wsl`, 1.1 GB of memory), and from
OVH before that. The WSL system is kept, stopped, as a way back: `wsl -d vw-comet -u root -- python3 /opt/vw/run.py` with the Comet runnable stopped.

Checked: the same results as the other two for the same titles, and three real films opened (63, 34 and 6 GB files) in under 3 s.
Prowlarr did not come along: its server had been off for ten days.

## The switch, and the way back

Done on Wed, 30 Dec 2026, 07:51 to 07:56:

1. The `tailscale serve` page on 443 (to `127.0.0.1:9999`, where nothing ran) was removed; its settings are in
   `E:\VaultWares\comet\tailscale-serve-before.json`.
2. Runnables **Comet** (115) and **Home Front Door** (116) added, both started at login.
3. `COMET_STREAM_BASE` points at `http://100.71.101.21:5173` in `.env` and in the installed desktop app's `resources\.env`.
4. greencloud, `/etc/dnsmasq.d/vaultwares-tailnet.conf`: `host-record=streaming.vaultwares.ca,100.71.101.21`.

Checked after it, from another tailnet device: a film searched, started, and its first pieces fetched, all from this PC; the page in
Chrome, 190 files, none failed. Plain `http://` is not answered (port 80 here belongs to Windows): use https.

Back: 4 with `100.73.93.84` and restart dnsmasq; 3 with `100.67.25.118` and restart the web server.
