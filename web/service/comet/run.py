"""Comet and StremThru on this PC, natively on Windows (Wed, 30 Dec 2026).

Moved from OVH the same day: same version of both, same settings. What differs is set below, on top of comet.env (the
settings file with the keys, administrators only, never in this repository):
  - the database is a file (SQLite) instead of a Postgres server: one household uses it;
  - everything leaves from the home connection, so the debrid services see one address: no VPN, no egress proxy;
  - Prowlarr is off: its server went with the old media stack.

Everything is in VW_COMET_HOME (E:/VaultWares/comet/native): .venv, app (Comet's source), stremthru.exe, comet.env,
data. How each was made: docs/COMET-AT-HOME.md. Comet answers on 127.0.0.1:5170 only; the front door
(web/service/front-door.js) hands it to the tailnet on 5173. Ends when either program ends, so the runnable starts both again.
"""
import os
import re
import signal
import subprocess
import sys
import threading
import time
from pathlib import Path

HOME = Path(os.environ.get("VW_COMET_HOME", "E:/VaultWares/comet/native"))
PORT = os.environ.get("VW_COMET_PORT", "5170")
STREMTHRU_PORT = os.environ.get("VW_STREMTHRU_PORT", "8090")
DATA = Path(os.environ.get("VW_COMET_DATA") or HOME / "data")

SECRETS = []
programs = []


def environments():
    """(Comet's environment, StremThru's), from comet.env and what differs here."""
    settings = {}
    # no TZ: Windows does not know the names Linux uses, and the times came out in UTC
    base = {k: v for k, v in os.environ.items()
            if not re.search(r"KEY|TOKEN|SECRET|PASSWORD|^PYTHON|^STREMTHRU|_URL$|^TZ$", k, re.I)}
    env = {**base, "PYTHONUNBUFFERED": "1", "PYTHONUTF8": "1"}
    for line in (HOME / "comet.env").read_text(encoding="utf-8").splitlines():
        key, sep, value = line.strip().partition("=")
        if sep and key and not key.startswith("#"):
            settings[key] = value
    settings.pop("DATABASE_URL", None)
    env.update(settings)
    env.update({
        "DATABASE_TYPE": "sqlite",
        "DATABASE_PATH": str(DATA / "comet.db"),
        "FASTAPI_HOST": "127.0.0.1",
        "FASTAPI_PORT": PORT,
        "FASTAPI_WORKERS": "1",
        "PUBLIC_BASE_URL": os.environ.get("VW_COMET_PUBLIC", "http://100.71.101.21:5173"),
        "STREMTHRU_URL": f"http://127.0.0.1:{STREMTHRU_PORT}",
        "SCRAPE_PROWLARR": "False",
        "SCRAPE_JACKETT": "False",
    })
    stremthru_env = {
        **base, "STREMTHRU_ENV": "prod",
        "STREMTHRU_LISTEN_ADDR": f"127.0.0.1:{STREMTHRU_PORT}",
        "STREMTHRU_PEER_URI": "-",
        "GOMEMLIMIT": "80MiB",
        "STREMTHRU_FEATURE": "-dmm_hashlist,-imdb_title,-stremio_list,-stremio_sidekick,-stremio_store,-stremio_torz,"
                             "-stremio_wrap,-stremio_newz,-newz,-probe_media_info",
    }
    (DATA / "stremthru" / "data").mkdir(parents=True, exist_ok=True)
    SECRETS.extend(v for k, v in settings.items() if re.search(r"KEY|TOKEN|PASSWORD|SECRET", k) and len(v) > 5)
    return env, stremthru_env


# SECRETS, clean(): what must never reach a log. Links and their config part (they carry the debrid keys), the keys
# themselves, and the administrator password StremThru makes up and prints at each start.
def clean(line):
    line = re.sub(r"\x1b\[[0-9;]*m", "", line)          # colours: they would also split what is looked for below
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
    os._exit(1)


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    env, stremthru_env = environments()
    pipe = {"stdout": subprocess.PIPE, "stderr": subprocess.STDOUT, "text": True, "encoding": "utf-8", "errors": "replace"}
    programs.append(subprocess.Popen([str(HOME / "stremthru.exe")], cwd=DATA / "stremthru", env=stremthru_env, **pipe))
    programs.append(subprocess.Popen([str(HOME / ".venv/Scripts/python.exe"), str(Path(__file__).with_name("windows.py"))],
                                     cwd=HOME / "app", env={**env, "PYTHONPATH": str(HOME / "app")}, **pipe))
    for p in programs:
        threading.Thread(target=copy_log, args=(p,), daemon=True).start()
    for s in (signal.SIGTERM, signal.SIGINT):
        signal.signal(s, stop)
    while all(p.poll() is None for p in programs):
        time.sleep(1)
    print("[comet] one of the two programs ended: stopping the other", flush=True)
    stop()
