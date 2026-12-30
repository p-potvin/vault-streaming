# Streaming served from this PC alone

Written Wed, 30 Dec 2026. michael: "it shouldnt ever need greencloud. only comet, which is on OVH, is external and we
should definitely bring it here since double IPs are not a concern anymore".

| Piece | Before | Now |
|---|---|---|
| `https://streaming.vaultwares.ca` | greencloud's nginx, every byte twice over the internet | **Home Front Door** runnable, `web/service/front-door.js`, 443 on this PC |
| Comet and StremThru | containers on OVH behind a VPN, Postgres, the Debrid Egress Proxy for AllDebrid | **Comet** runnable, `web/service/start-comet.ps1`, in the small `vw-comet` WSL system, one SQLite file, home connection |
| Comet for the TV | `http://100.67.25.118:5173` | `http://100.71.101.21:5173` (the front door passes it on; tailnet only) |

What still involves greencloud: the tailnet's names (dnsmasq), and the certificate's renewal, because the public name points
there. The front door fetches the certificate over ssh once a day; when greencloud does not answer, the one on disk goes on.

## The `vw-comet` system

`E:\VaultWares\comet\wsl` (WSL 2, about 1.3 GB of memory with both programs). It is an export of the container that ran on OVH, same
version. Inside, root only: `/opt/vw/comet.env` (the settings with the keys: never print it, never copy it into a repository),
`/opt/vw/stremthru`, `/opt/vw/data`. `/opt/vw/run.py` is copied from `web/service/comet/run.py` at each start; it hides links and keys in the log.

To make it again: `docker export` of an image of Comet, `wsl --import vw-comet <folder> <file> --version 2`, then the three files above.

Checked on Wed, 30 Dec 2026 against the one on OVH: the same results for six titles, and three real films opened
(63, 34 and 6 GB files) in under 3 s. Prowlarr did not come along: its server had been off for ten days.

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
