"""Home egress for one debrid service: an HTTPS CONNECT proxy on the tailnet, for StremThru on OVH.

The debrid service refuses link generation from VPN and server addresses ("Servers are not allowed to use this
feature"), and the stream resolver's own StremThru leaves through comet-vpn. StremThru sends only that service's API calls here
(STREMTHRU_HTTP_PROXY with STREMTHRU_STORE_TUNNEL), so they leave from this PC's connection.

Locked down on purpose:
  - listens on this PC's tailnet address only;
  - accepts connections from the allowed tailnet peers only (OVH);
  - CONNECT to port 443 of the allowed host suffixes only, nothing else (no plain HTTP, no other hosts);
  - logs host and byte counts, never request contents (CONNECT carries TLS, so it cannot see keys anyway).

Settings (environment): EGRESS_LISTEN (default 100.71.101.21:8796), EGRESS_ALLOW_PEERS (default 100.67.25.118),
EGRESS_ALLOW_HOSTS (default alldebrid.com,debrid.it,checkip.amazonaws.com). Runs as a vault-runnables server.
"""
import asyncio
import os
import sys
import time

LISTEN = os.environ.get("EGRESS_LISTEN", "100.71.101.21:8796")
ALLOW_PEERS = {p.strip() for p in os.environ.get("EGRESS_ALLOW_PEERS", "100.67.25.118").split(",") if p.strip()}
# checkip.amazonaws.com: StremThru checks the proxy's public IP at startup and exits if it cannot (an IP echo, no data)
ALLOW_HOSTS = [h.strip().lower().lstrip(".") for h in os.environ.get(
    "EGRESS_ALLOW_HOSTS", "alldebrid.com,debrid.it,checkip.amazonaws.com").split(",") if h.strip()]
CONNECT_TIMEOUT_S = 15
HEADER_LIMIT = 8192


def log(msg: str) -> None:
    print(f"{time.strftime('%a, %d %b %Y %H:%M:%S')} {msg}", flush=True)


def host_allowed(host: str) -> bool:
    host = host.lower().rstrip(".")
    return any(host == h or host.endswith("." + h) for h in ALLOW_HOSTS)


async def pipe(reader: asyncio.StreamReader, writer: asyncio.StreamWriter, counter: list) -> None:
    try:
        while True:
            chunk = await reader.read(65536)
            if not chunk:
                break
            counter[0] += len(chunk)
            writer.write(chunk)
            await writer.drain()
    except (ConnectionError, asyncio.CancelledError, OSError):
        pass
    finally:
        try:
            writer.close()
        except Exception:
            pass


async def reply(writer: asyncio.StreamWriter, status: str) -> None:
    writer.write(f"HTTP/1.1 {status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n".encode())
    try:
        await writer.drain()
    finally:
        writer.close()


async def handle(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
    peer = (writer.get_extra_info("peername") or ("?", 0))[0]
    if peer not in ALLOW_PEERS:
        log(f"refused peer {peer}")
        writer.close()
        return
    try:
        head = await asyncio.wait_for(reader.readuntil(b"\r\n\r\n"), timeout=10)
    except (asyncio.TimeoutError, asyncio.IncompleteReadError, asyncio.LimitOverrunError, ConnectionError):
        writer.close()
        return
    if len(head) > HEADER_LIMIT:
        return await reply(writer, "431 Request Header Fields Too Large")
    parts = head.split(b"\r\n", 1)[0].decode("latin-1").split()
    if len(parts) != 3 or parts[0].upper() != "CONNECT":
        log(f"refused {parts[0] if parts else '?'} from {peer} (CONNECT only)")
        return await reply(writer, "405 Method Not Allowed")
    host, _, port = parts[1].rpartition(":")
    if port != "443" or not host_allowed(host):
        log(f"refused CONNECT {parts[1]} from {peer}")
        return await reply(writer, "403 Forbidden")
    try:
        up_r, up_w = await asyncio.wait_for(asyncio.open_connection(host, 443), timeout=CONNECT_TIMEOUT_S)
    except Exception as e:
        log(f"upstream {host} failed: {e.__class__.__name__}")
        return await reply(writer, "502 Bad Gateway")
    writer.write(b"HTTP/1.1 200 Connection Established\r\n\r\n")
    await writer.drain()
    sent, received, started = [0], [0], time.monotonic()
    await asyncio.gather(pipe(reader, up_w, sent), pipe(up_r, writer, received))
    log(f"{host} from {peer}: {sent[0]} B up, {received[0]} B down, {time.monotonic() - started:.1f} s")


async def main() -> None:
    host, _, port = LISTEN.rpartition(":")
    server = await asyncio.start_server(handle, host, int(port), limit=HEADER_LIMIT * 2)
    log(f"listening on {LISTEN}; peers {sorted(ALLOW_PEERS)}; hosts {ALLOW_HOSTS}")
    async with server:
        await server.serve_forever()


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        sys.exit(0)
