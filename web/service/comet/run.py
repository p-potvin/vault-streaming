"""Comet and StremThru on this PC, inside the small `vw-comet` WSL system (Wed, 30 Dec 2026).

Moved from OVH: same program files, same settings. What differs is set below, on top of /opt/vw/comet.env (the settings
file with the keys, root only, never in this repository):
  - the database is a file (SQLite) instead of a Postgres server: one household uses it;
  - everything leaves from the home connection, so the debrid services see one address: no VPN, no egress proxy;
  - Prowlarr is off: its server went with the old media stack.

Windows reaches it on 127.0.0.1:5170; the front door (web/service/front-door.js) hands it to the tailnet on 5173.
Ends when either program ends, so the runnable starts both again.
"""
import os
import re
import signal
import subprocess
import sys
import threading
import time

ENV_FILE = "/opt/vw/comet.env"
DATA = "/opt/vw/data"

env = {"PATH": "/app/.venv/bin:/usr/local/bin:/usr/bin:/bin", "HOME": "/root", "TZ": "America/Toronto", "PYTHONUNBUFFERED": "1"}
with open(ENV_FILE, encoding="utf-8") as f:
    for line in f:
        key, sep, value = line.strip().partition("=")
        if sep and key and not key.startswith("#"):
            env[key] = value
env.update({
    "DATABASE_TYPE": "sqlite",
    "DATABASE_PATH": f"{DATA}/comet.db",
    "FASTAPI_HOST": "0.0.0.0",
    "FASTAPI_PORT": "5170",
    "PUBLIC_BASE_URL": os.environ.get("VW_COMET_PUBLIC", "http://100.71.101.21:5173"),
    "STREMTHRU_URL": "http://127.0.0.1:8090",
    "SCRAPE_PROWLARR": "False",
    "SCRAPE_JACKETT": "False",
})
env.pop("DATABASE_URL", None)
stremthru_env = {
    "PATH": env["PATH"], "HOME": "/root", "TZ": env["TZ"], "STREMTHRU_ENV": "prod",
    "STREMTHRU_LISTEN_ADDR": "127.0.0.1:8090",
    "STREMTHRU_PEER_URI": "-",
    "STREMTHRU_FEATURE": "-dmm_hashlist,-imdb_title,-stremio_list,-stremio_sidekick,-stremio_store,-stremio_torz,"
                         "-stremio_wrap,-stremio_newz,-newz,-probe_media_info",
}
os.makedirs(f"{DATA}/stremthru/data", exist_ok=True)
PIPE = {"stdout": subprocess.PIPE, "stderr": subprocess.STDOUT, "text": True, "encoding": "utf-8", "errors": "replace"}
programs = [
    subprocess.Popen(["/opt/vw/stremthru"], cwd=f"{DATA}/stremthru", env=stremthru_env, **PIPE),
    subprocess.Popen(["/app/.venv/bin/python", "-m", "comet.main"], cwd="/app", env=env, **PIPE),
]
# What must never reach a log: links and their config part (they carry the debrid keys), the keys themselves, and the
# administrator password StremThru makes up and prints at each start.
SECRETS = [v for k, v in env.items() if re.search(r"KEY|TOKEN|PASSWORD|SECRET", k) and len(v) > 5]


def clean(line):
    for s in SECRETS:
        line = line.replace(s, "(hidden)")
    line = re.sub(r"\b(?:https?|socks5?)://\S+", "(link)", line)
    line = re.sub(r"eyJ[A-Za-z0-9_=+/%-]{12,}", "(config)", line)
    line = re.sub(r"(st-\w+):\S+", r"\1:(hidden)", line)
    return re.sub(r"(?i)((?:api_?key|token|password|authorization)[\"']?\s*[=:]\s*[\"']?)(?:Bearer\s+)?[^\s\"',&]+", r"\1(hidden)", line)


def copy_log(program):
    for line in program.stdout:
        sys.stdout.write(clean(line))
        sys.stdout.flush()


for p in programs:
    threading.Thread(target=copy_log, args=(p,), daemon=True).start()


def stop(*_):
    for p in programs:
        if p.poll() is None:
            p.terminate()
    end = time.time() + 10
    for p in programs:
        try:
            p.wait(max(0.1, end - time.time()))
        except subprocess.TimeoutExpired:
            p.kill()
    sys.exit(1)


for s in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
    signal.signal(s, stop)
while all(p.poll() is None for p in programs):
    time.sleep(2)
print("[comet] one of the two programs ended: stopping the other", flush=True)
stop()
