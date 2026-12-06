#!/usr/bin/env python3
"""A stand-in Pi-hole v6 API that serves made-up data.

The README's screenshots are taken against it, and tests/test_isolation.py
runs the helper against it end to end. Everything it serves is invented:
a fixed 24-hour curve, three example.* domains, versions that are up to
date and no warnings. It answers only on this computer and needs no
password, so a widget pointed at it never sends one.

    python3 tests/tools/demo_pihole.py --localhost --port 8080
    omarchy bar set bvisagie.omapihole url 'http://pihole.localhost:8080'

--localhost listens on both 127.0.0.1 and ::1, so pihole.localhost works
whichever address it resolves to first. Blocking can be paused, resumed
and disabled; it lives only as long as the server does.
"""

from __future__ import annotations

import argparse
import http.server
import ipaddress
import json
import math
import socket
import sys
import threading
import time
from urllib.parse import urlsplit

SLOT_SECONDS = 600
SLOTS = 144  # 24 hours of 10-minute slots: the panel's 48 bars.
BLOCKED_DOMAINS = ["telemetry.example.com", "ads.example.net", "metrics.example.org"]
BLOCKLIST_DOMAINS = 245812
UNIQUE_DOMAINS = 2187


def history(now: float) -> list[dict]:
    """A quiet night and a busier day, the same shape on every run."""
    end = int(now // SLOT_SECONDS) * SLOT_SECONDS
    rows = []
    for i in range(SLOTS):
        day = 0.5 - 0.5 * math.cos(2 * math.pi * (i / SLOTS - 0.15))
        jitter = ((i * 7919) % 23) / 23
        total = int(60 + 340 * day + 70 * jitter)
        share = 0.30 + 0.08 * (((i * 31) % 7) / 6)
        rows.append({
            "timestamp": end - (SLOTS - 1 - i) * SLOT_SECONDS,
            "total": total,
            "blocked": int(total * share),
            "cached": total // 5,
            "forwarded": total - int(total * share) - total // 5,
        })
    return rows


class Demo:
    """The served state: blocking, and what the server was asked."""

    def __init__(self, update_available: bool = False, warnings: int = 0, clock=time.time):
        self.update_available = update_available
        self.warnings = max(0, int(warnings))
        self.clock = clock
        self.lock = threading.Lock()
        self.blocking = True
        self.paused_until: float | None = None
        self.requests: list[tuple[str, str]] = []

    def blocking_status(self) -> dict:
        with self.lock:
            now = self.clock()
            # A pause that has run out ends enabled, as on a real Pi-hole.
            if self.paused_until is not None and now >= self.paused_until:
                self.blocking = True
                self.paused_until = None
            if self.paused_until is not None:
                return {"blocking": "disabled", "timer": max(1, int(self.paused_until - now)), "took": 0.0001}
            return {"blocking": "enabled" if self.blocking else "disabled", "timer": None, "took": 0.0001}

    def set_blocking(self, body: dict) -> dict:
        with self.lock:
            timer = body.get("timer")
            if body.get("blocking") is True:
                self.blocking, self.paused_until = True, None
            elif isinstance(timer, (int, float)) and not isinstance(timer, bool) and timer > 0:
                self.blocking, self.paused_until = False, self.clock() + timer
            else:
                self.blocking, self.paused_until = False, None
        return self.blocking_status()

    def summary(self) -> dict:
        rows = history(self.clock())
        total = sum(r["total"] for r in rows)
        blocked = sum(r["blocked"] for r in rows)
        return {
            "queries": {
                "total": total,
                "blocked": blocked,
                "percent_blocked": round(100 * blocked / total, 2),
                "unique_domains": UNIQUE_DOMAINS,
                "frequency": round(total / 86400, 2),
                "forwarded": sum(r["forwarded"] for r in rows),
                "cached": sum(r["cached"] for r in rows),
            },
            "gravity": {"domains_being_blocked": BLOCKLIST_DOMAINS, "last_update": int(self.clock()) - 3 * 86400},
            "took": 0.0003,
        }

    def version(self) -> dict:
        def part(local: str, remote: str) -> dict:
            return {"local": {"version": local, "branch": "master"}, "remote": {"version": remote}}
        latest = "v6.2" if self.update_available else "v6.1"
        return {"version": {"core": part("v6.1", latest), "web": part("v6.1", "v6.1"),
                            "ftl": part("v6.1", "v6.1")}, "took": 0.0001}


PASSWORDLESS = {"session": {"valid": True, "totp": False, "sid": None, "csrf": None,
                            "validity": -1, "message": "no password set"}, "took": 0.001}


def handler_for(demo: Demo):
    class Handler(http.server.BaseHTTPRequestHandler):
        server_version = "demo-pihole"

        def log_message(self, *args):
            pass

        def body(self) -> dict:
            length = int(self.headers.get("Content-Length") or 0)
            raw = self.rfile.read(length) if length > 0 else b""
            try:
                value = json.loads(raw or b"{}")
            except ValueError:
                return {}
            return value if isinstance(value, dict) else {}

        def send(self, status: int, payload: dict | None = None):
            data = b"" if payload is None else json.dumps(payload).encode()
            self.send_response(status)
            if payload is not None:
                self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def route(self, method: str):
            path = urlsplit(self.path).path
            with demo.lock:
                demo.requests.append((method, path))
            body = self.body() if method in ("POST", "DELETE") else {}
            if path == "/api/auth":
                return self.send(204) if method == "DELETE" else self.send(200, PASSWORDLESS)
            if method == "GET" and path == "/api/dns/blocking":
                return self.send(200, demo.blocking_status())
            if method == "POST" and path == "/api/dns/blocking":
                return self.send(200, demo.set_blocking(body))
            if method == "GET" and path == "/api/stats/summary":
                return self.send(200, demo.summary())
            if method == "GET" and path == "/api/history":
                return self.send(200, {"history": history(demo.clock()), "took": 0.002})
            if method == "GET" and path == "/api/info/client":
                return self.send(200, {"remote_addr": self.client_address[0], "took": 0.0001})
            if method == "GET" and path == "/api/queries":
                rows = [{"domain": d, "status": "GRAVITY", "type": "A"} for d in BLOCKED_DOMAINS]
                return self.send(200, {"queries": rows, "took": 0.001})
            if method == "GET" and path == "/api/stats/recent_blocked":
                return self.send(200, {"blocked": BLOCKED_DOMAINS, "took": 0.0002})
            if method == "GET" and path == "/api/info/version":
                return self.send(200, demo.version())
            if method == "GET" and path == "/api/info/messages/count":
                return self.send(200, {"count": demo.warnings, "took": 0.0001})
            if method == "POST" and path == "/api/domains/allow/exact":
                domain = str(body.get("domain") or "")
                return self.send(201, {"processed": {"success": [{"item": domain}], "errors": []}, "took": 0.004})
            return self.send(404, {"error": {"key": "not_found", "message": "Not found", "hint": path}})

        def do_GET(self):
            self.route("GET")

        def do_POST(self):
            self.route("POST")

        def do_DELETE(self):
            self.route("DELETE")

    return Handler


class Server(http.server.ThreadingHTTPServer):
    daemon_threads = True


class Server6(Server):
    address_family = socket.AF_INET6


def loopback(host: str) -> bool:
    if host == "localhost":
        return True
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


def serve(demo: Demo, host: str = "127.0.0.1", port: int = 0) -> Server:
    """A server for demo on a loopback host; port 0 picks a free one."""
    if not loopback(host):
        raise ValueError("the demo Pi-hole answers only on this computer, not on %s" % host)
    cls = Server6 if ":" in host else Server
    return cls((host, port), handler_for(demo))


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="A stand-in Pi-hole that serves made-up data.")
    parser.add_argument("--host", default="127.0.0.1", help="a loopback address (default 127.0.0.1)")
    parser.add_argument("--port", type=int, default=8080)
    parser.add_argument("--localhost", action="store_true", help="listen on 127.0.0.1 and ::1, for pihole.localhost")
    parser.add_argument("--update-available", action="store_true", help="report a newer Core version")
    parser.add_argument("--warnings", type=int, default=0, help="the warning count to report")
    args = parser.parse_args(argv)

    demo = Demo(update_available=args.update_available, warnings=args.warnings)
    servers = []
    try:
        servers.append(serve(demo, "127.0.0.1" if args.localhost else args.host, args.port))
        if args.localhost:
            servers.append(serve(demo, "::1", servers[0].server_address[1]))
    except (OSError, ValueError) as exc:
        for server in servers:
            server.server_close()
        print("demo_pihole: %s" % exc, file=sys.stderr)
        return 1
    port = servers[0].server_address[1]
    for server in servers[1:]:
        threading.Thread(target=server.serve_forever, daemon=True).start()
    name = "pihole.localhost" if args.localhost else (
        "[%s]" % args.host if ":" in args.host else args.host)
    print("Demo Pi-hole at http://%s:%d (no password). Ctrl+C stops it." % (name, port), file=sys.stderr)
    try:
        servers[0].serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        for server in servers:
            server.server_close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
