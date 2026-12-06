"""The helper against real curl, real processes and the real filesystem.

Nothing from the shell's environment may configure it: not ~/.curlrc, curl's
environment variables or PATH. Children die with it, a run has a deadline,
and the state folder and secret files are checked before use.
"""

from __future__ import annotations

import fcntl
import http.server
import importlib.util
import io
import json
import os
import shutil
import signal
import socket
import ssl
import subprocess
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest import mock

from test_omapihole import ROOT, fixture, load_helper

HELPER = ROOT / "scripts" / "omapihole"
CURL = shutil.which("curl", path="/usr/bin:/bin")
OPENSSL = shutil.which("openssl")


class Server:
    """A local HTTP(S) server that records requests; `handle` answers them."""

    def __init__(self, handle, tls=None):
        self.requests = []
        outer = self

        class Handler(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                outer.requests.append({"path": self.path, "headers": dict(self.headers)})
                handle(self)

            do_POST = do_DELETE = do_GET

            def log_message(self, *args):
                pass

        class Quiet(http.server.ThreadingHTTPServer):
            def handle_error(self, request, client_address):
                pass  # a client that gave up (bad certificate, cut-off body)

        self.httpd = Quiet(("127.0.0.1", 0), Handler)
        if tls:
            self.httpd.socket = tls.wrap_socket(self.httpd.socket, server_side=True)
        self.port = self.httpd.server_address[1]
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self.thread.start()

    def url(self, scheme="http"):
        return "%s://127.0.0.1:%d" % (scheme, self.port)

    def close(self):
        self.httpd.shutdown()
        self.httpd.server_close()


def answer(status, body=b"{}", headers=None):
    def handle(req):
        req.send_response(status)
        for key, value in (headers or {}).items():
            req.send_header(key, value)
        req.send_header("Content-Length", str(len(body)))
        req.end_headers()
        req.wfile.write(body)
    return handle


def silent_port(test):
    """A port that accepts connections and never answers."""
    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    sock.listen(16)
    test.addCleanup(sock.close)
    return sock.getsockname()[1]


@unittest.skipUnless(CURL, "needs curl")
class CurlIsolationTests(unittest.TestCase):
    def setUp(self):
        self.mod = load_helper()
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp, True)
        # What a user's shell may carry. None of it may reach curl.
        self.home = self.tmp / "home"
        self.home.mkdir()
        patcher = mock.patch.dict(os.environ, {"HOME": str(self.home), "CURL_HOME": str(self.home)})
        patcher.start()
        self.addCleanup(patcher.stop)

    def curlrc(self, text):
        (self.home / ".curlrc").write_text(text, encoding="utf-8")

    def serve(self, handle, tls=None):
        server = Server(handle, tls)
        self.addCleanup(server.close)
        return server

    def cert(self):
        if not OPENSSL:
            self.skipTest("needs openssl")
        key, crt = self.tmp / "key.pem", self.tmp / "crt.pem"
        subprocess.run(
            [OPENSSL, "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
             "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1",
             "-keyout", str(key), "-out", str(crt)],
            check=True, capture_output=True,
        )
        tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        tls.load_cert_chain(crt, key)
        return tls, str(crt)

    def test_a_curlrc_redirect_never_carries_the_session(self):
        other = self.serve(answer(200))
        first = self.serve(answer(302, headers={"Location": other.url() + "/stolen"}))
        self.curlrc("location\n")
        status, _text, err = self.mod.http_exchange(
            "GET", first.url() + "/api/x", {"X-FTL-SID": "secret-sid"}, None, False)
        self.assertEqual((status, err), (302, None))
        self.assertEqual(other.requests, [])

    def test_a_curlrc_cannot_turn_off_certificate_checks(self):
        tls, _crt = self.cert()
        server = self.serve(answer(200), tls)
        self.curlrc("insecure\n")
        status, _text, err = self.mod.http_exchange("GET", server.url("https") + "/api/x", {}, None, False)
        self.assertIsNone(status)
        self.assertEqual(err, "TLS verification failed")
        self.assertEqual(server.requests, [])

    def test_no_tls_keys_are_logged(self):
        tls, crt = self.cert()
        server = self.serve(answer(200), tls)
        keys = self.tmp / "keys.log"
        with mock.patch.dict(os.environ, {"SSLKEYLOGFILE": str(keys)}):
            status, _text, err = self.mod.http_exchange(
                "GET", server.url("https") + "/api/x", {}, None, False, crt)
        self.assertEqual((status, err), (200, None))
        self.assertFalse(keys.exists())

    def test_a_proxy_in_the_environment_is_not_used(self):
        proxy = self.serve(answer(200))
        server = self.serve(answer(200))
        with mock.patch.dict(os.environ, {"http_proxy": proxy.url(), "ALL_PROXY": proxy.url()}):
            status, _text, _err = self.mod.http_exchange("GET", server.url() + "/api/x", {}, None, False)
        self.assertEqual(status, 200)
        self.assertEqual(proxy.requests, [])
        self.assertEqual(len(server.requests), 1)

    def test_brackets_in_a_url_make_one_request(self):
        server = self.serve(answer(200))
        self.mod.http_exchange("GET", server.url() + "/[1-3]/api/x", {}, None, False)
        self.assertEqual(len(server.requests), 1)

    def test_a_transfer_cut_short_is_a_failure_whatever_its_status(self):
        def short(req):
            req.send_response(200)
            req.send_header("Content-Length", "100")
            req.end_headers()
            req.wfile.write(b'{"ok":1}')
            req.close_connection = True
        server = self.serve(short)
        status, _text, err = self.mod.http_exchange("GET", server.url() + "/api/x", {}, None, False)
        self.assertIsNone(status)
        self.assertIsNotNone(err)

    def test_curl_is_never_found_on_the_shells_path(self):
        fake = self.tmp / "bin"
        fake.mkdir()
        marker = self.tmp / "ran"
        (fake / "curl").write_text("#!/bin/sh\n: > %s\n" % marker, encoding="utf-8")
        os.chmod(fake / "curl", 0o755)
        server = self.serve(answer(200))
        with mock.patch.dict(os.environ, {"PATH": "%s:%s" % (fake, os.environ.get("PATH", ""))}):
            status, _text, _err = self.mod.http_exchange("GET", server.url() + "/api/x", {}, None, False)
        self.assertEqual(status, 200)
        self.assertFalse(marker.exists())

    def test_invalid_utf8_from_a_pi_hole_is_an_answer_not_a_crash(self):
        server = self.serve(answer(200, b'{"session":{"valid":"\xff\xfe"}}'))
        status, text, err = self.mod.http_exchange("GET", server.url() + "/api/auth", {}, None, False)
        self.assertEqual((status, err), (200, None))
        self.assertIn("\ufffd", text)


class ArgvTests(unittest.TestCase):
    def setUp(self):
        self.mod = load_helper()

    def exchange(self, url="http://pi.hole/api/x", insecure=False):
        seen = {}

        class Proc:
            pid = 0
            returncode = None

            def communicate(self, input=None, timeout=None):
                self.returncode = 0
                return b"{}\n200", b""

        def popen(cmd, **kwargs):
            seen["cmd"], seen["kwargs"] = list(cmd), kwargs
            return Proc()

        with mock.patch.object(self.mod.subprocess, "Popen", side_effect=popen), \
                mock.patch.dict(os.environ, {"SSLKEYLOGFILE": "/tmp/k", "https_proxy": "http://p:1",
                                             "CURL_CA_BUNDLE": "/tmp/ca", "SSL_CERT_FILE": "/tmp/ca",
                                             "CURL_HOME": "/tmp", "PYTHONPATH": "/tmp"}):
            self.mod.http_exchange("GET", url, {}, None, insecure)
        return seen

    def test_curl_ignores_its_config_and_takes_the_url_as_data(self):
        seen = self.exchange("https://[fd00::1]/pihole/api/x")
        cmd = seen["cmd"]
        self.assertTrue(cmd[0].startswith(("/usr/bin/", "/bin/")))
        self.assertEqual(cmd[1], "-q")
        for flag in ("--globoff", "-sS"):
            self.assertIn(flag, cmd)
        self.assertEqual(cmd[cmd.index("--max-redirs") + 1], "0")
        self.assertEqual(cmd[cmd.index("--noproxy") + 1], "*")
        self.assertEqual(cmd[-2:], ["--url", "https://[fd00::1]/pihole/api/x"])
        self.assertNotIn("-k", cmd)
        self.assertIn("-k", self.exchange(insecure=True)["cmd"])

    def test_curl_gets_none_of_the_shells_environment(self):
        kwargs = self.exchange()["kwargs"]
        self.assertEqual(kwargs["env"], {"PATH": "/usr/bin:/bin", "LC_ALL": "C.UTF-8"})
        self.assertTrue(kwargs["start_new_session"])
        self.assertTrue(callable(kwargs["preexec_fn"]))

    def test_the_helper_runs_in_isolated_system_python(self):
        first = HELPER.read_text(encoding="utf-8").splitlines()[0]
        self.assertEqual(first, "#!/usr/bin/python3 -I")


class StateTests(unittest.TestCase):
    """The state folder, the lock and secret files, checked before use."""

    def setUp(self):
        self.mod = load_helper()
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.state = self.tmp / "state"
        self.state.mkdir()
        self.password = self.tmp / "password"
        self.env = {
            "HOME": str(self.tmp),
            "XDG_STATE_HOME": str(self.state),
            "OMAPIHOLE_URL": "http://pi.hole",
            "OMAPIHOLE_PASSWORD_FILE": str(self.password),
        }

    def run_cmd(self, *argv, script=()):
        steps = list(script)

        def fake(method, url, headers, body, insecure, ca_file=None):
            if not steps:
                raise AssertionError("unexpected request %s %s" % (method, url))
            step = steps.pop(0)
            return step.get("status", 200), json.dumps(step["json"]), None

        self.mod.http_exchange = fake
        buf = io.StringIO()
        started = time.monotonic()
        with mock.patch("sys.stdout", buf):
            self.assertEqual(self.mod.run(["omapihole", *argv], self.env), 0)
        return json.loads(buf.getvalue()), time.monotonic() - started

    def passwordless(self):
        return [
            {"json": fixture("auth_valid_passwordless.json")},
            {"json": fixture("summary.json")},
            {"json": fixture("blocking_enabled.json")},
        ]

    def test_a_symlinked_state_folder_is_refused(self):
        elsewhere = self.tmp / "elsewhere"
        elsewhere.mkdir()
        (self.state / "omapihole").symlink_to(elsewhere)
        result, _ = self.run_cmd("status", "--bar")
        self.assertEqual(result["state"], "failed")
        self.assertEqual(list(elsewhere.iterdir()), [])

    def test_a_state_folder_others_can_write_is_refused(self):
        folder = self.state / "omapihole"
        folder.mkdir()
        os.chmod(folder, 0o777)
        result, _ = self.run_cmd("status", "--bar")
        self.assertEqual(result["state"], "failed")
        self.assertEqual(list(folder.iterdir()), [])

    def test_a_password_fifo_fails_at_once(self):
        os.mkfifo(self.password, 0o600)
        result, elapsed = self.run_cmd("status", "--bar")
        self.assertEqual(result["state"], "auth")
        self.assertLess(elapsed, 2)

    def test_a_session_fifo_is_removed_at_once(self):
        folder = self.state / "omapihole"
        folder.mkdir(mode=0o700)
        os.mkfifo(folder / "session", 0o600)
        result, elapsed = self.run_cmd("status", "--bar", script=self.passwordless())
        self.assertEqual(result["state"], "enabled")
        self.assertLess(elapsed, 2)
        self.assertFalse((folder / "session").is_fifo())

    def test_a_held_lock_gives_up_at_the_deadline(self):
        self.mod.BAR_SECONDS = 0.6
        folder = self.state / "omapihole"
        folder.mkdir(mode=0o700)
        fd = os.open(folder / "lock", os.O_CREAT | os.O_RDWR, 0o600)
        self.addCleanup(os.close, fd)
        fcntl.flock(fd, fcntl.LOCK_EX)
        result, elapsed = self.run_cmd("status", "--bar")
        self.assertEqual(result["state"], "failed")
        self.assertTrue(result["error"].startswith("busy"))
        self.assertLess(elapsed, 2)

    @unittest.skipUnless(CURL, "needs curl")
    def test_a_pi_hole_that_never_answers_ends_at_the_deadline(self):
        self.env["OMAPIHOLE_URL"] = "http://127.0.0.1:%d" % silent_port(self)
        self.mod.BAR_SECONDS = 1.5
        buf = io.StringIO()
        started = time.monotonic()
        with mock.patch("sys.stdout", buf):
            self.mod.run(["omapihole", "status", "--bar"], self.env)
        elapsed = time.monotonic() - started
        self.assertEqual(json.loads(buf.getvalue())["state"], "offline")
        self.assertLess(elapsed, 3.5)


def children(pid):
    try:
        text = Path("/proc/%d/task/%d/children" % (pid, pid)).read_text()
    except OSError:
        return []
    return [int(p) for p in text.split()]


def alive(pid):
    try:
        fields = Path("/proc/%d/stat" % pid).read_text().rsplit(")", 1)[1].split()
    except OSError:
        return False
    return fields[0] != "Z"


@unittest.skipUnless(CURL and Path("/usr/bin/python3").exists(), "needs curl and /usr/bin/python3")
class ChildCleanupTests(unittest.TestCase):
    """curl never outlives the helper, however the widget stops it."""

    def start(self):
        tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, tmp, True)
        (tmp / "state").mkdir()
        env = {
            "HOME": str(tmp),
            "XDG_STATE_HOME": str(tmp / "state"),
            "OMAPIHOLE_URL": "http://127.0.0.1:%d" % silent_port(self),
            "OMAPIHOLE_PASSWORD_FILE": str(tmp / "password"),
        }
        helper = subprocess.Popen([str(HELPER), "status", "--bar"], env=env,
                                  stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        self.addCleanup(lambda: helper.poll() is None and helper.kill())
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline and not children(helper.pid):
            time.sleep(0.02)
        kids = children(helper.pid)
        self.assertEqual(len(kids), 1, "curl did not start")
        return helper, kids[0]

    def assert_gone(self, pid):
        deadline = time.monotonic() + 3
        while time.monotonic() < deadline and alive(pid):
            time.sleep(0.02)
        self.assertFalse(alive(pid), "curl outlived the helper")

    def test_sigterm_takes_curl_down(self):
        helper, curl = self.start()
        helper.send_signal(signal.SIGTERM)
        helper.wait(timeout=3)
        self.assert_gone(curl)

    def test_sigkill_takes_curl_down(self):
        helper, curl = self.start()
        helper.kill()
        helper.wait(timeout=3)
        self.assert_gone(curl)


def load_demo():
    spec = importlib.util.spec_from_file_location("demo_pihole", ROOT / "tests" / "tools" / "demo_pihole.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class DemoPiholeStateTests(unittest.TestCase):
    """The screenshot Pi-hole's own rules, without a network."""

    def test_it_answers_only_on_this_computer(self):
        demo = load_demo()
        for host in ("0.0.0.0", "::", "192.168.1.2", "example.com"):
            with self.assertRaises(ValueError):
                demo.serve(demo.Demo(), host)

    def test_a_pause_that_runs_out_ends_enabled(self):
        demo = load_demo()
        now = [1000.0]
        state = demo.Demo(clock=lambda: now[0])
        self.assertEqual(state.set_blocking({"blocking": False, "timer": 30})["timer"], 30)
        now[0] += 31
        self.assertEqual(state.blocking_status(), {"blocking": "enabled", "timer": None, "took": 0.0001})
        state.set_blocking({"blocking": False, "timer": None})
        now[0] += 3600
        self.assertEqual(state.blocking_status()["blocking"], "disabled")

    def test_its_data_is_generic_and_fills_the_chart(self):
        demo = load_demo()
        state = demo.Demo()
        rows = demo.history(state.clock())
        self.assertEqual(len(rows), 144)
        queries = state.summary()["queries"]
        self.assertEqual(queries["total"], sum(r["total"] for r in rows))
        self.assertTrue(30 <= queries["percent_blocked"] <= 38, queries)
        self.assertTrue(all(d.endswith((".example.com", ".example.net", ".example.org"))
                            for d in demo.BLOCKED_DOMAINS))


@unittest.skipUnless(CURL and Path("/usr/bin/python3").exists(), "needs curl and /usr/bin/python3")
class DemoPiholeEndToEndTests(unittest.TestCase):
    """The helper, as the widget runs it, against the screenshot Pi-hole."""

    def setUp(self):
        demo = load_demo()
        self.demo = demo.Demo()
        self.server = demo.serve(self.demo, "127.0.0.1", 0)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, tmp, True)
        (tmp / "state").mkdir(mode=0o700)
        # Nothing of the developer's: no real password file or session.
        self.env = {
            "HOME": str(tmp),
            "XDG_STATE_HOME": str(tmp / "state"),
            "OMAPIHOLE_URL": "http://127.0.0.1:%d" % self.server.server_address[1],
            "OMAPIHOLE_PASSWORD_FILE": str(tmp / "password"),
        }

    def helper(self, *args, **env):
        done = subprocess.run([str(HELPER), *args], env=dict(self.env, **env),
                              capture_output=True, text=True, timeout=30, check=True)
        return json.loads(done.stdout)

    def test_every_command_the_widget_runs(self):
        bar = self.helper("status", "--bar")
        self.assertEqual(bar["state"], "enabled", bar)
        self.assertTrue(30 <= bar["queries"]["percent_blocked"] <= 38)
        self.assertIsNone(bar["history"])

        full = self.helper("status")
        self.assertEqual(full["state"], "enabled", full)
        self.assertEqual(len(full["history"]), 144)
        self.assertEqual(full["queries"]["total"], sum(r["total"] for r in full["history"]))
        self.assertEqual(full["recent_blocked"], ["telemetry.example.com", "ads.example.net", "metrics.example.org"])
        self.assertEqual(full["recent_scope"], "here")
        self.assertEqual(full["updates"], [])
        self.assertEqual(full["warnings"], 0)

        paused = self.helper("pause", "300")
        self.assertEqual(paused["state"], "paused", paused)
        self.assertTrue(290 <= paused["timer"] <= 300, paused["timer"])

        self.assertEqual(self.helper("resume")["state"], "enabled")

        allowed = self.helper("allow", OMAPIHOLE_DOMAIN="ads.example.net")
        self.assertEqual(allowed["action"], {"ok": True, "code": "allowed", "domain": "ads.example.net", "message": None})

        ping = self.helper("ping")
        self.assertTrue(ping["ok"], ping)
        self.assertEqual(ping["state"], "enabled")

        # A passwordless Pi-hole gives no session, so nothing logs out.
        self.assertNotIn(("DELETE", "/api/auth"), self.demo.requests)
        self.assertIn(("POST", "/api/domains/allow/exact"), self.demo.requests)


class WlPasteEnvTests(unittest.TestCase):
    def test_wl_paste_gets_only_what_reaching_the_compositor_takes(self):
        mod = load_helper()
        tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, tmp, True)
        fake = tmp / "wl-paste"
        fake.write_text("#!/bin/sh\nexec /usr/bin/env\n", encoding="utf-8")
        os.chmod(fake, 0o755)
        mod.TOOL_PATH = str(tmp)
        env = {"WAYLAND_DISPLAY": "wayland-9", "XDG_RUNTIME_DIR": "/run/user/9",
               "PATH": "/home/me/bin", "SECRET": "x"}
        result = mod.read_clipboard(env)
        self.assertTrue(result["ok"], result)
        lines = set(result["text"].splitlines())
        self.assertIn("WAYLAND_DISPLAY=wayland-9", lines)
        self.assertIn("PATH=%s" % tmp, lines)
        self.assertFalse(any(line.startswith("SECRET=") for line in lines))


if __name__ == "__main__":
    unittest.main()
