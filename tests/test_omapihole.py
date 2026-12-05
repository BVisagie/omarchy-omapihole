"""Helper contract tests: fixtures, pause payload, 401 once, 429, totp, mode."""

from __future__ import annotations

import importlib.machinery
import importlib.util
import io
import json
import os
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
FIXTURES = Path(__file__).resolve().parent / "fixtures"


def load_helper():
    path = ROOT / "scripts" / "omapihole"
    loader = importlib.machinery.SourceFileLoader("omapihole", str(path))
    spec = importlib.util.spec_from_loader("omapihole", loader)
    mod = importlib.util.module_from_spec(spec)
    loader.exec_module(mod)
    return mod


def fixture(name):
    return json.loads((FIXTURES / name).read_text(encoding="utf-8"))


def panel_extras():
    """The version and warning calls that end every full status."""
    return [
        {"status": 200, "json": fixture("info_version.json"), "expect": {"path": "/api/info/version"}},
        {"status": 200, "json": fixture("info_messages_count.json"), "expect": {"path": "/api/info/messages/count"}},
    ]


class FakeHttp:
    def __init__(self, script):
        self.script = list(script)
        self.calls = []

    def __call__(self, method, url, headers, body, insecure, ca_file=None):
        self.calls.append(
            {
                "method": method,
                "url": url,
                "headers": dict(headers),
                "body": body,
                "insecure": insecure,
                "ca_file": ca_file,
            }
        )
        if not self.script:
            raise AssertionError("unexpected request %s %s" % (method, url))
        step = self.script.pop(0)
        expect = step.get("expect")
        if expect:
            if "method" in expect:
                assert method == expect["method"], (method, expect["method"])
            if "path" in expect:
                assert url.endswith(expect["path"]), url
            if "body" in expect:
                got = body if not isinstance(body, str) else json.loads(body)
                assert got == expect["body"], got
            if "has_sid" in expect:
                has = "X-FTL-SID" in headers
                assert has is expect["has_sid"], headers
            if "no_password" in expect and expect["no_password"] and body:
                payload = body if not isinstance(body, str) else json.loads(body)
                assert "password" not in payload
        if step.get("error"):
            return None, "", step["error"]
        if "text" in step:
            return step.get("status", 200), step["text"], None
        body_obj = step.get("json")
        text = "" if body_obj is None else json.dumps(body_obj)
        return step.get("status", 200), text, None

    def path_calls(self):
        return [(c["method"], c["url"].split("://", 1)[-1].split("/", 1)[-1] if "://" in c["url"] else c["url"]) for c in self.calls]

    def bodies(self):
        out = []
        for call in self.calls:
            body = call["body"]
            if body is None:
                out.append(None)
            elif isinstance(body, str):
                out.append(json.loads(body))
            else:
                out.append(body)
        return out


class HelperTests(unittest.TestCase):
    def setUp(self):
        self.mod = load_helper()
        self.tmpdir = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmpdir.cleanup)
        self.state = Path(self.tmpdir.name) / "state"
        self.state.mkdir()
        self.password_path = Path(self.tmpdir.name) / "password"
        self.env = {
            "HOME": self.tmpdir.name,
            "XDG_STATE_HOME": str(self.state),
            "OMAPIHOLE_URL": "http://pi.hole",
            "OMAPIHOLE_PASSWORD_FILE": str(self.password_path),
            "OMAPIHOLE_ALLOW_INSECURE": "0",
        }

    def write_password(self, text="secret", mode=0o600):
        self.password_path.write_text(text + "\n", encoding="utf-8")
        os.chmod(self.password_path, mode)

    @property
    def session_path(self):
        return self.state / "omapihole" / "session"

    def write_session(self, origin, sid, insecure=False, ca_file="", trust=True):
        """trust=False writes the older format, without TLS settings."""
        record = {"origin": origin, "sid": sid}
        if trust:
            record.update(insecure=insecure, ca_file=ca_file)
        self.session_path.parent.mkdir(parents=True, exist_ok=True)
        self.session_path.write_text(json.dumps(record) + "\n", encoding="utf-8")
        os.chmod(self.session_path, 0o600)

    def run_allow(self, domain, http):
        self.env["OMAPIHOLE_DOMAIN"] = domain
        return self.run_cmd("allow", http=http)

    def read_session(self):
        return json.loads(self.session_path.read_text(encoding="utf-8"))

    def run_cmd(self, *argv, http=None):
        if http is not None:
            self.mod.http_exchange = http
        buf = io.StringIO()
        with mock.patch("sys.stdout", buf):
            code = self.mod.run(["omapihole", *argv], self.env)
        self.assertEqual(code, 0)
        return json.loads(buf.getvalue())

    def test_unconfigured_empty_url(self):
        self.env["OMAPIHOLE_URL"] = ""
        result = self.run_cmd("status", "--bar")
        self.assertEqual(result["state"], "unconfigured")
        self.assertFalse(result["ok"])

    def test_passwordless_missing_file(self):
        http = FakeHttp(
            [
                {"status": 200, "json": fixture("auth_valid_passwordless.json")},
                {"status": 200, "json": fixture("summary.json")},
                {"status": 200, "json": fixture("blocking_enabled.json")},
            ]
        )
        result = self.run_cmd("status", "--bar", http=http)
        self.assertTrue(result["ok"])
        self.assertEqual(result["state"], "enabled")
        self.assertEqual(result["queries"]["total"], 48213)
        self.assertIsNone(result["history"])
        self.assertEqual(result["recent_blocked"], [])
        self.assertFalse(any(c["method"] == "POST" for c in http.calls))

    def test_maps_paused_and_failed_blocking(self):
        self.write_password()
        login = fixture("auth_login_ok.json")
        http = FakeHttp(
            [
                {"status": 401, "json": fixture("auth_required.json")},
                {"status": 200, "json": login},
                {"status": 200, "json": fixture("summary.json")},
                {"status": 200, "json": fixture("blocking_paused.json")},
            ]
        )
        result = self.run_cmd("status", "--bar", http=http)
        self.assertEqual(result["state"], "paused")
        self.assertEqual(result["timer"], 272)
        self.assertFalse(result["blocking"])

        http2 = FakeHttp(
            [
                {"status": 200, "json": fixture("summary.json")},
                {"status": 200, "json": fixture("blocking_failed.json")},
            ]
        )
        self.mod.http_exchange = http2
        # leftover session from previous login
        failed = self.run_cmd("status", "--bar")
        self.assertEqual(failed["state"], "failed")
        self.assertFalse(failed["ok"])

    def test_full_status_fetches_history(self):
        http = FakeHttp(
            [
                {"status": 200, "json": fixture("auth_valid_passwordless.json")},
                {"status": 200, "json": fixture("summary.json")},
                {"status": 200, "json": fixture("blocking_enabled.json")},
                {"status": 200, "json": fixture("history.json")},
                {"status": 200, "json": fixture("info_client.json"), "expect": {"path": "/api/info/client"}},
                {"status": 200, "json": fixture("queries_blocked.json")},
                *panel_extras(),
            ]
        )
        result = self.run_cmd("status", http=http)
        self.assertEqual(result["state"], "enabled")
        self.assertEqual(len(result["history"]), 6)
        self.assertEqual(result["history"][0]["t"], 1770000000)
        self.assertEqual(result["recent_blocked"], ["metrics.example.net", "ads.example.org"])
        self.assertEqual(result["recent_scope"], "here")
        self.assertTrue(
            http.calls[-3]["url"].endswith("/api/queries?upstream=blocklist&length=50&client_ip=192.168.1.50")
        )

    def test_blocks_fall_back_to_the_network_when_none_are_from_here(self):
        # Behind a proxy the Pi-hole sees the proxy, which sends few queries.
        http = FakeHttp(
            [
                {"status": 200, "json": fixture("auth_valid_passwordless.json")},
                {"status": 200, "json": fixture("summary.json")},
                {"status": 200, "json": fixture("blocking_enabled.json")},
                {"status": 200, "json": fixture("history.json")},
                {"status": 200, "json": {"remote_addr": "172.17.0.1"}},
                {"status": 200, "json": {"queries": []}},
                {"status": 200, "json": fixture("recent_blocked.json"), "expect": {"path": "/api/stats/recent_blocked?count=10"}},
                *panel_extras(),
            ]
        )
        result = self.run_cmd("status", http=http)
        self.assertEqual(result["recent_blocked"][0], "tracker.example.com")
        self.assertEqual(result["recent_scope"], "network")

    def test_an_odd_client_address_is_never_put_in_a_url(self):
        http = FakeHttp(
            [
                {"status": 200, "json": fixture("auth_valid_passwordless.json")},
                {"status": 200, "json": fixture("summary.json")},
                {"status": 200, "json": fixture("blocking_enabled.json")},
                {"status": 200, "json": fixture("history.json")},
                {"status": 200, "json": {"remote_addr": "1.2.3.4&length=99999"}},
                {"status": 200, "json": fixture("recent_blocked.json")},
                *panel_extras(),
            ]
        )
        result = self.run_cmd("status", http=http)
        self.assertEqual(result["recent_scope"], "network")
        self.assertFalse(any("/api/queries" in c["url"] for c in http.calls))

    def test_bar_poll_skips_the_blocked_lists(self):
        http = FakeHttp(
            [
                {"status": 200, "json": fixture("auth_valid_passwordless.json")},
                {"status": 200, "json": fixture("summary.json")},
                {"status": 200, "json": fixture("blocking_enabled.json")},
            ]
        )
        result = self.run_cmd("status", "--bar", http=http)
        self.assertIsNone(result["recent_scope"])

    def test_ping_fails_when_blocking_endpoint_is_unavailable(self):
        http = FakeHttp(
            [
                {"status": 200, "json": fixture("auth_valid_passwordless.json")},
                {"status": 200, "json": fixture("summary.json")},
                {"status": 500, "json": {"error": {"message": "blocking unavailable"}}},
            ]
        )
        result = self.run_cmd("ping", http=http)
        self.assertFalse(result["ok"])
        self.assertEqual(result["state"], "failed")
        self.assertEqual(result["error"], "blocking unavailable")

    def test_pause_payload_and_bar_shape(self):
        self.write_password()
        http = FakeHttp(
            [
                {"status": 401, "json": fixture("auth_required.json")},
                {"status": 200, "json": fixture("auth_login_ok.json")},
                {
                    "status": 200,
                    "json": fixture("blocking_paused.json"),
                    "expect": {
                        "method": "POST",
                        "path": "/api/dns/blocking",
                        "body": {"blocking": False, "timer": 30},
                    },
                },
                {"status": 200, "json": fixture("summary.json")},
                {"status": 200, "json": fixture("blocking_paused.json")},
            ]
        )
        result = self.run_cmd("pause", "30", http=http)
        self.assertEqual(result["state"], "paused")
        self.assertIsNone(result["history"])
        posts = [c for c in http.calls if c["method"] == "POST"]
        self.assertEqual(len(posts), 2)  # login + pause
        pause_body = posts[1]["body"]
        if isinstance(pause_body, str):
            pause_body = json.loads(pause_body)
        self.assertEqual(pause_body, {"blocking": False, "timer": 30})

    def test_resume_payload(self):
        self.write_password()
        http = FakeHttp(
            [
                {"status": 401, "json": fixture("auth_required.json")},
                {"status": 200, "json": fixture("auth_login_ok.json")},
                {
                    "status": 200,
                    "json": fixture("blocking_enabled.json"),
                    "expect": {"body": {"blocking": True, "timer": None}},
                },
                {"status": 200, "json": fixture("summary.json")},
                {"status": 200, "json": fixture("blocking_enabled.json")},
            ]
        )
        result = self.run_cmd("resume", http=http)
        self.assertEqual(result["state"], "enabled")
        self.assertTrue(result["blocking"])

    def test_waiting_pause_uses_the_saved_session_without_reading_the_password(self):
        self.env["OMAPIHOLE_REUSE_ONLY"] = "1"
        self.write_password()
        self.write_session("http://pi.hole", "live-sid")
        http = FakeHttp([
            {"status": 200, "json": fixture("blocking_paused.json"),
             "expect": {"method": "POST", "path": "/api/dns/blocking"}},
            {"status": 200, "json": fixture("summary.json"), "expect": {"path": "/api/stats/summary"}},
            {"status": 200, "json": fixture("blocking_paused.json"), "expect": {"path": "/api/dns/blocking"}},
        ])
        with mock.patch.object(self.mod, "read_password_file", side_effect=AssertionError("password read")):
            result = self.run_cmd("pause", "30", http=http)
        self.assertEqual(result["state"], "paused")
        self.assertEqual([call["headers"].get("X-FTL-SID") for call in http.calls], ["live-sid"] * 3)

    def test_waiting_pause_can_use_a_passwordless_pihole_without_a_session_file(self):
        self.env["OMAPIHOLE_REUSE_ONLY"] = "1"
        http = FakeHttp([
            {"status": 200, "json": fixture("auth_valid_passwordless.json"),
             "expect": {"method": "GET", "path": "/api/auth", "has_sid": False}},
            {"status": 200, "json": fixture("blocking_paused.json"),
             "expect": {"method": "POST", "path": "/api/dns/blocking", "has_sid": False}},
            {"status": 200, "json": fixture("summary.json"), "expect": {"has_sid": False}},
            {"status": 200, "json": fixture("blocking_paused.json"), "expect": {"has_sid": False}},
        ])
        with mock.patch.object(self.mod, "read_password_file", side_effect=AssertionError("password read")):
            result = self.run_cmd("pause", "30", http=http)
        self.assertEqual(result["state"], "paused")
        self.assertIsNone(http.bodies()[0])
        self.assertFalse(self.session_path.exists())

    def test_waiting_pause_leaves_other_hosts_and_tls_sessions_untouched(self):
        self.env["OMAPIHOLE_REUSE_ONLY"] = "1"
        self.env["OMAPIHOLE_URL"] = "https://pi.hole"
        for origin, insecure in (("https://other.hole", False), ("https://pi.hole", True)):
            with self.subTest(origin=origin, insecure=insecure):
                self.write_session(origin, "other-sid", insecure=insecure)
                before = self.session_path.read_bytes()
                http = FakeHttp([])
                result = self.run_cmd("pause", "30", http=http)
                self.assertEqual(result.get("refused"), "session")
                self.assertEqual(http.calls, [])
                self.assertEqual(self.session_path.read_bytes(), before)

    def test_waiting_pause_leaves_an_unusable_session_file_untouched(self):
        self.env["OMAPIHOLE_REUSE_ONLY"] = "1"
        self.write_session("http://other.hole", "other-sid")
        for record, mode in ((self.session_path.read_bytes(), 0o644), (b'{"sid":"old-sid"}', 0o600)):
            with self.subTest(record=record, mode=mode):
                self.session_path.write_bytes(record)
                self.session_path.chmod(mode)
                http = FakeHttp([])
                result = self.run_cmd("pause", "30", http=http)
                self.assertEqual(result.get("refused"), "session")
                self.assertEqual(http.calls, [])
                self.assertEqual(self.session_path.read_bytes(), record)

    def test_waiting_pause_refuses_after_a_passwordless_probe_if_a_password_is_needed(self):
        self.env["OMAPIHOLE_REUSE_ONLY"] = "1"
        self.write_password()
        http = FakeHttp([
            {"status": 401, "json": fixture("auth_required.json"),
             "expect": {"method": "GET", "path": "/api/auth", "has_sid": False}},
        ])
        with mock.patch.object(self.mod, "read_password_file", side_effect=AssertionError("password read")):
            result = self.run_cmd("pause", "30", http=http)
        self.assertEqual(result.get("refused"), "session")
        self.assertEqual(result["error"], "not sent: the Pi-hole session ended while this waited; try again")
        self.assertEqual(http.bodies(), [None])

    def test_waiting_pause_drops_a_rejected_sid_without_using_the_replaced_password(self):
        self.env["OMAPIHOLE_REUSE_ONLY"] = "1"
        self.write_password("password-for-a")
        self.write_session("http://pi.hole", "stale-sid")
        self.write_password("password-for-b")
        http = FakeHttp([
            {"status": 401, "json": fixture("auth_401_stale_sid.json"),
             "expect": {"method": "POST", "path": "/api/dns/blocking"}},
        ])
        with mock.patch.object(self.mod, "read_password_file", side_effect=AssertionError("password read")):
            result = self.run_cmd("pause", "30", http=http)
        self.assertEqual(result.get("refused"), "session")
        self.assertNotIn("sent", result)
        self.assertFalse(self.session_path.exists())
        self.assertEqual(http.calls[0]["headers"].get("X-FTL-SID"), "stale-sid")
        self.assertNotIn("password-for-b", json.dumps(http.calls))

    def test_waiting_allow_refusal_skips_status_and_returns_no_allow_action(self):
        self.env["OMAPIHOLE_REUSE_ONLY"] = "1"
        self.write_session("http://pi.hole", "stale-sid")
        http = FakeHttp([
            {"status": 401, "json": fixture("auth_401_stale_sid.json"),
             "expect": {"method": "POST", "path": "/api/domains/allow/exact"}},
        ])
        with mock.patch.object(self.mod, "collect_status", side_effect=AssertionError("status collected")):
            result = self.run_allow("example.com", http)
        self.assertEqual(result.get("refused"), "session")
        self.assertNotIn("action", result)

    def test_waiting_pause_reports_that_it_was_sent_if_status_gets_a_401(self):
        self.env["OMAPIHOLE_REUSE_ONLY"] = "1"
        self.write_session("http://pi.hole", "live-sid")
        http = FakeHttp([
            {"status": 200, "json": fixture("blocking_paused.json"),
             "expect": {"method": "POST", "path": "/api/dns/blocking"}},
            {"status": 401, "json": fixture("auth_401_stale_sid.json"),
             "expect": {"method": "GET", "path": "/api/stats/summary"}},
        ])
        result = self.run_cmd("pause", "30", http=http)
        self.assertEqual(result.get("refused"), "session")
        self.assertIs(result.get("sent"), True)
        self.assertEqual(result["error"], "done, but the Pi-hole session ended before the new status was read")
        self.assertFalse(self.session_path.exists())

    def test_waiting_allow_marks_only_accepted_writes_sent_when_a_panel_extra_gets_a_401(self):
        self.env["OMAPIHOLE_REUSE_ONLY"] = "1"
        for processed, sent in (
            ({"success": [{"item": "example.com"}]}, True),
            ({"errors": [{"error": "UNIQUE constraint failed"}]}, True),
            ({"errors": [{"error": "rejected"}]}, None),
        ):
            with self.subTest(processed=processed):
                self.write_session("http://pi.hole", "live-sid")
                http = FakeHttp([
                    {"status": 200, "json": {"processed": processed},
                     "expect": {"method": "POST", "path": "/api/domains/allow/exact"}},
                    {"status": 200, "json": fixture("summary.json"), "expect": {"path": "/api/stats/summary"}},
                    {"status": 200, "json": fixture("blocking_enabled.json"), "expect": {"path": "/api/dns/blocking"}},
                    {"status": 401, "json": fixture("auth_401_stale_sid.json"), "expect": {"path": "/api/history"}},
                ])
                result = self.run_allow("example.com", http)
                self.assertEqual(result.get("refused"), "session")
                self.assertIs(result.get("sent"), sent)

    def test_waiting_resume_ignores_a_password_file_with_bad_permissions(self):
        self.env["OMAPIHOLE_REUSE_ONLY"] = "1"
        self.write_password(mode=0o644)
        self.write_session("http://pi.hole", "live-sid")
        http = FakeHttp([
            {"status": 200, "json": fixture("blocking_enabled.json"),
             "expect": {"method": "POST", "path": "/api/dns/blocking"}},
            {"status": 200, "json": fixture("summary.json")},
            {"status": 200, "json": fixture("blocking_enabled.json")},
        ])
        self.assertEqual(self.run_cmd("resume", http=http)["state"], "enabled")
        self.session_path.unlink()
        http = FakeHttp([
            {"status": 401, "json": fixture("auth_required.json"),
             "expect": {"method": "GET", "path": "/api/auth", "has_sid": False}},
        ])
        result = self.run_cmd("resume", http=http)
        self.assertEqual(result["state"], "failed")
        self.assertEqual(result.get("refused"), "session")

    def test_reuse_only_validation_precedes_clipboard_and_url_checks(self):
        for entry in ("run", "dispatch"):
            for value, command in (("1", "status"), ("1", "ping"), ("1", "clipboard"), ("0", "pause")):
                with self.subTest(entry=entry, value=value, command=command):
                    env = dict(self.env, OMAPIHOLE_REUSE_ONLY=value, OMAPIHOLE_URL="")
                    stderr = io.StringIO()
                    with mock.patch("sys.stderr", stderr), self.assertRaises(SystemExit) as raised:
                        getattr(self.mod, entry)(["omapihole", command], env)
                    self.assertEqual(raised.exception.code, 2)
                    self.assertIn("OMAPIHOLE_REUSE_ONLY", stderr.getvalue())

    def test_401_reauth_once_then_retry(self):
        self.write_password()
        self.write_session("http://pi.hole", "stale-sid")
        http = FakeHttp(
            [
                {"status": 401, "json": fixture("auth_401_stale_sid.json")},
                {"status": 401, "json": fixture("auth_required.json")},
                {"status": 200, "json": fixture("auth_login_ok.json")},
                {"status": 200, "json": fixture("summary.json")},
                {"status": 200, "json": fixture("blocking_enabled.json")},
            ]
        )
        result = self.run_cmd("status", "--bar", http=http)
        self.assertEqual(result["state"], "enabled")
        summary_gets = [
            c for c in http.calls if c["method"] == "GET" and c["url"].endswith("/api/stats/summary")
        ]
        self.assertEqual(len(summary_gets), 2)
        self.assertEqual(summary_gets[0]["headers"].get("X-FTL-SID"), "stale-sid")
        self.assertEqual(
            summary_gets[1]["headers"].get("X-FTL-SID"),
            "vFA+EP4MQ5JJvJg+3Q2Jnw=",
        )

    def test_401_retry_exhausted_is_auth(self):
        self.write_password()
        self.write_session("http://pi.hole", "stale-sid")
        http = FakeHttp(
            [
                {"status": 401, "json": fixture("auth_401_stale_sid.json")},
                {"status": 401, "json": fixture("auth_required.json")},
                {"status": 200, "json": fixture("auth_login_ok.json")},
                {"status": 401, "json": fixture("auth_401_stale_sid.json")},
            ]
        )
        result = self.run_cmd("status", "--bar", http=http)
        self.assertEqual(result["state"], "auth")
        self.assertFalse(result["ok"])

    def test_429_seats_no_reauth(self):
        self.write_password()
        self.write_session("http://pi.hole", "live-sid")
        http = FakeHttp(
            [
                {"status": 429, "json": fixture("auth_429_seats.json")},
            ]
        )
        result = self.run_cmd("status", "--bar", http=http)
        # Rate limits are retryable failures, not a reason to show setup.
        self.assertEqual(result["state"], "failed")
        self.assertEqual(
            result["error"], "Pi-hole is rate-limiting: increase webserver.api.max_sessions"
        )
        self.assertEqual(len(http.calls), 1)
        self.assertFalse(any(c["method"] == "POST" for c in http.calls))
        self.assertTrue(result["rate_limited"])

    def test_429_rate_limit_on_login(self):
        self.write_password()
        http = FakeHttp(
            [
                {"status": 401, "json": fixture("auth_required.json")},
                {"status": 429, "json": fixture("auth_429_rate_limit.json")},
            ]
        )
        result = self.run_cmd("ping", http=http)
        self.assertEqual(result["state"], "failed")
        self.assertEqual(result["error"], "Pi-hole is rate-limiting: Rate-limiting login attempts")

    def test_totp_web_password_uses_app_password_copy(self):
        self.write_password("web-password")
        http = FakeHttp(
            [
                {"status": 401, "json": fixture("auth_required_2fa.json")},
                {"status": 400, "json": fixture("auth_totp_missing.json")},
            ]
        )
        result = self.run_cmd("status", "--bar", http=http)
        self.assertEqual(result["state"], "auth")
        self.assertIn("app password", result["error"])
        posts = [c for c in http.calls if c["method"] == "POST"]
        self.assertEqual(len(posts), 1)
        body = posts[0]["body"]
        if isinstance(body, str):
            body = json.loads(body)
        self.assertEqual(body, {"password": "web-password"})
        self.assertNotIn("totp", body)

    def test_totp_plus_app_password_succeeds(self):
        self.write_password("app-password")
        login = fixture("auth_login_ok.json")
        login["session"]["totp"] = True
        http = FakeHttp(
            [
                {"status": 401, "json": fixture("auth_required_2fa.json")},
                {"status": 200, "json": login},
                {"status": 200, "json": fixture("summary.json")},
                {"status": 200, "json": fixture("blocking_enabled.json")},
            ]
        )
        result = self.run_cmd("status", "--bar", http=http)
        self.assertEqual(result["state"], "enabled")

    def test_password_rejected_when_2fa_off(self):
        self.write_password("wrong")
        http = FakeHttp(
            [
                {"status": 401, "json": fixture("auth_required.json")},
                {"status": 401, "json": fixture("auth_401_stale_sid.json")},
            ]
        )
        result = self.run_cmd("status", "--bar", http=http)
        self.assertEqual(result["state"], "auth")
        self.assertEqual(result["error"], "password rejected")

    def test_world_readable_file_never_sends_password(self):
        self.write_password("leaked", mode=0o644)
        http = FakeHttp([])
        result = self.run_cmd("status", "--bar", http=http)
        self.assertEqual(result["state"], "auth")
        self.assertIn("chmod 600", result["error"])
        self.assertEqual(http.calls, [])

    def test_symlinked_password_file_is_rejected(self):
        target = Path(self.tmpdir.name) / "real-password"
        target.write_text("leaked\n", encoding="utf-8")
        os.chmod(target, 0o600)
        self.password_path.symlink_to(target)
        http = FakeHttp([])
        result = self.run_cmd("status", "--bar", http=http)
        self.assertEqual(result["state"], "auth")
        self.assertIn("cannot read password file", result["error"])
        self.assertEqual(http.calls, [])

    def test_oversized_password_file_is_rejected(self):
        self.write_password("x" * (self.mod.MAX_SECRET_BYTES + 1))
        http = FakeHttp([])
        result = self.run_cmd("status", "--bar", http=http)
        self.assertEqual(result["state"], "auth")
        self.assertIn("cannot read password file", result["error"])
        self.assertEqual(http.calls, [])

    def test_missing_file_when_password_required(self):
        http = FakeHttp(
            [
                {"status": 401, "json": fixture("auth_required.json")},
            ]
        )
        result = self.run_cmd("status", "--bar", http=http)
        self.assertEqual(result["state"], "auth")
        self.assertTrue(result["error"].startswith("no password file at "))

    def test_offline_timeout(self):
        http = FakeHttp([{"error": "connection timed out"}])
        result = self.run_cmd("status", "--bar", http=http)
        self.assertEqual(result["state"], "offline")
        self.assertEqual(result["error"], "connection timed out")

    def test_allow_insecure_flag_reaches_http(self):
        self.env["OMAPIHOLE_ALLOW_INSECURE"] = "1"
        http = FakeHttp(
            [
                {"status": 200, "json": fixture("auth_valid_passwordless.json")},
                {"status": 200, "json": fixture("summary.json")},
                {"status": 200, "json": fixture("blocking_enabled.json")},
            ]
        )
        self.run_cmd("status", "--bar", http=http)
        self.assertTrue(all(c["insecure"] for c in http.calls))

    def test_ca_file_reaches_curl(self):
        ca = Path(self.tmpdir.name) / "pihole-ca.crt"
        ca.write_text("-----BEGIN CERTIFICATE-----\n", encoding="utf-8")
        self.env["OMAPIHOLE_CA_FILE"] = str(ca)
        http = FakeHttp(
            [
                {"status": 200, "json": fixture("auth_valid_passwordless.json")},
                {"status": 200, "json": fixture("summary.json")},
                {"status": 200, "json": fixture("blocking_enabled.json")},
            ]
        )
        self.run_cmd("status", "--bar", http=http)
        self.assertTrue(all(c["ca_file"] == str(ca) for c in http.calls))

        seen = {}

        def fake_run(cmd, payload, timeout, pass_fds):
            seen["cmd"] = list(cmd)
            return 0, b"{}\n200", b""

        fresh = load_helper()  # run_cmd swapped this module's http_exchange
        with mock.patch.object(fresh, "run_child", side_effect=fake_run):
            fresh.http_exchange("GET", "https://pi.hole/api/x", {}, None, False, str(ca))
        self.assertEqual(seen["cmd"][seen["cmd"].index("--cacert") + 1], str(ca))
        self.assertNotIn("-k", seen["cmd"])

    def test_missing_ca_file_is_reported_before_a_request(self):
        self.env["OMAPIHOLE_URL"] = "https://pi.hole"
        self.env["OMAPIHOLE_CA_FILE"] = str(Path(self.tmpdir.name) / "missing.crt")
        http = FakeHttp([])
        result = self.run_cmd("status", "--bar", http=http)
        self.assertEqual(result["state"], "failed")
        self.assertIn("no CA certificate file", result["error"])
        self.assertEqual(http.calls, [])

    def allow_script(self, post_status, post_json):
        return [
            {"status": 200, "json": fixture("auth_valid_passwordless.json")},
            {
                "status": post_status,
                "json": post_json,
                "expect": {
                    "method": "POST",
                    "path": "/api/domains/allow/exact",
                    "body": {
                        "domain": "ads.example.com",
                        "comment": "Allowed from OmaPihole",
                        "enabled": True,
                    },
                },
            },
            {"status": 200, "json": fixture("summary.json")},
            {"status": 200, "json": fixture("blocking_enabled.json")},
            {"status": 200, "json": fixture("history.json")},
            {"status": 200, "json": fixture("info_client.json")},
            {"status": 200, "json": fixture("queries_blocked.json")},
            *panel_extras(),
        ]

    def test_allow_adds_exact_domain_and_returns_full_status(self):
        created = {"processed": {"success": [{"item": "ads.example.com"}], "errors": []}}
        http = FakeHttp(self.allow_script(201, created))
        result = self.run_allow("Ads.Example.com.", http)
        self.assertEqual(result["state"], "enabled")
        self.assertEqual(
            result["action"],
            {"ok": True, "code": "allowed", "domain": "ads.example.com", "message": None},
        )
        self.assertEqual(len(result["history"]), 6)

    def test_allow_duplicate_is_reported_not_failed(self):
        dup = {
            "processed": {
                "success": [],
                "errors": [
                    {
                        "item": "ads.example.com",
                        "error": "UNIQUE constraint failed: domainlist.domain, domainlist.type",
                    }
                ],
            }
        }
        http = FakeHttp(self.allow_script(201, dup))
        result = self.run_allow("ads.example.com", http)
        self.assertEqual(result["state"], "enabled")
        self.assertEqual(result["action"]["code"], "already")
        self.assertTrue(result["action"]["ok"])

    def test_allow_rejection_keeps_state(self):
        http = FakeHttp(self.allow_script(400, {"error": {"message": "Invalid domain"}}))
        result = self.run_allow("ads.example.com", http)
        self.assertEqual(result["state"], "enabled")
        self.assertFalse(result["action"]["ok"])
        self.assertEqual(result["action"]["code"], "failed")
        self.assertEqual(result["action"]["message"], "Invalid domain")

    def test_allow_refuses_non_domains(self):
        for bad in ("", "ads example.com", "-ads.example.com", "a/b", "x" * 254):
            buf = io.StringIO()
            with mock.patch("sys.stderr", buf), self.assertRaises(SystemExit) as raised:
                self.mod.dispatch(["omapihole", "allow"], dict(self.env, OMAPIHOLE_DOMAIN=bad))
            self.assertEqual(raised.exception.code, 2, bad)

    def test_sid_never_appears_on_curl_argv(self):
        seen = {}

        def fake_run(cmd, payload, timeout, pass_fds):
            seen["cmd"] = list(cmd)
            header_arg = cmd[cmd.index("-H") + 1]
            self.assertTrue(header_arg.startswith("@/dev/fd/"))
            fd = int(header_arg.rsplit("/", 1)[1])
            self.assertIn(fd, pass_fds)
            seen["headers"] = os.read(fd, 4096).decode("utf-8")
            return 0, b'{"ok":1}\n200', b""

        with mock.patch.object(self.mod, "run_child", side_effect=fake_run):
            status, text, err = self.mod.http_exchange(
                "GET", "http://pi.hole/api/x", {"X-FTL-SID": "secret-sid"}, None, False
            )
        self.assertEqual((status, text, err), (200, '{"ok":1}', None))
        self.assertNotIn("secret-sid", " ".join(seen["cmd"]))
        self.assertIn("X-FTL-SID: secret-sid", seen["headers"])

    def test_session_for_another_host_is_logged_out_there_not_sent_here(self):
        self.write_session("http://old.lan", "old-sid")
        http = FakeHttp(
            [
                {"status": 200, "json": {}, "expect": {"method": "DELETE", "path": "/api/auth"}},
                {"status": 200, "json": fixture("auth_valid_passwordless.json"), "expect": {"has_sid": False}},
                {"status": 200, "json": fixture("summary.json")},
                {"status": 200, "json": fixture("blocking_enabled.json")},
            ]
        )
        result = self.run_cmd("status", "--bar", http=http)
        self.assertEqual(result["state"], "enabled")
        self.assertEqual(http.calls[0]["url"], "http://old.lan/api/auth")
        self.assertEqual(http.calls[0]["headers"].get("X-FTL-SID"), "old-sid")
        for call in http.calls[1:]:
            self.assertTrue(call["url"].startswith("http://pi.hole/"), call["url"])
            self.assertNotEqual(call["headers"].get("X-FTL-SID"), "old-sid")
        self.assertFalse(self.session_path.exists())

    def foreign_session_script(self, logout=True):
        """Status on http://pi.hole after a session saved elsewhere."""
        steps = [{"status": 200, "json": {}, "expect": {"method": "DELETE", "path": "/api/auth"}}] if logout else []
        return steps + [
            {"status": 200, "json": fixture("auth_valid_passwordless.json"), "expect": {"has_sid": False}},
            {"status": 200, "json": fixture("summary.json")},
            {"status": 200, "json": fixture("blocking_enabled.json")},
        ]

    def test_another_hosts_session_is_logged_out_with_its_own_tls_settings(self):
        # Verified there; insecure TLS here must not reach the old session.
        self.env["OMAPIHOLE_URL"] = "https://pi.hole"
        self.env["OMAPIHOLE_ALLOW_INSECURE"] = "1"
        self.write_session("https://old.lan", "old-sid", insecure=False)
        http = FakeHttp(self.foreign_session_script())
        result = self.run_cmd("status", "--bar", http=http)
        self.assertEqual(result["state"], "enabled")
        self.assertEqual(http.calls[0]["url"], "https://old.lan/api/auth")
        self.assertEqual(http.calls[0]["headers"].get("X-FTL-SID"), "old-sid")
        self.assertFalse(http.calls[0]["insecure"])
        self.assertEqual(http.calls[0]["ca_file"], "")
        self.assertTrue(all(c["insecure"] for c in http.calls[1:]))

    def test_another_hosts_session_is_logged_out_with_its_ca_file(self):
        ca = Path(self.tmpdir.name) / "old-ca.crt"
        ca.write_text("-----BEGIN CERTIFICATE-----\n", encoding="utf-8")
        self.env["OMAPIHOLE_URL"] = "https://pi.hole"
        self.env["OMAPIHOLE_ALLOW_INSECURE"] = "1"
        self.write_session("https://old.lan", "old-sid", ca_file=str(ca))
        http = FakeHttp(self.foreign_session_script())
        self.run_cmd("status", "--bar", http=http)
        self.assertEqual(http.calls[0]["url"], "https://old.lan/api/auth")
        self.assertFalse(http.calls[0]["insecure"])
        self.assertEqual(http.calls[0]["ca_file"], str(ca))

    def test_a_session_whose_ca_file_is_gone_is_dropped_unsent(self):
        self.write_session("https://old.lan", "old-sid", ca_file=str(Path(self.tmpdir.name) / "gone.crt"))
        http = FakeHttp(self.foreign_session_script(logout=False))
        self.run_cmd("status", "--bar", http=http)
        self.assertTrue(all(c["headers"].get("X-FTL-SID") != "old-sid" for c in http.calls))
        self.assertFalse(self.session_path.exists())

    def test_a_session_without_tls_settings_is_dropped_unsent(self):
        self.write_session("https://old.lan", "old-sid", trust=False)
        http = FakeHttp(self.foreign_session_script(logout=False))
        result = self.run_cmd("status", "--bar", http=http)
        self.assertEqual(result["state"], "enabled")
        self.assertTrue(all(c["headers"].get("X-FTL-SID") != "old-sid" for c in http.calls))
        self.assertFalse(self.session_path.exists())

    def test_a_session_from_before_tls_changed_is_not_reused_here(self):
        # Same host, but verification turned off since the session was made.
        self.env["OMAPIHOLE_URL"] = "https://pi.hole"
        self.write_session("https://pi.hole", "old-sid", insecure=False)
        self.env["OMAPIHOLE_ALLOW_INSECURE"] = "1"
        http = FakeHttp(self.foreign_session_script())
        self.run_cmd("status", "--bar", http=http)
        self.assertEqual(http.calls[0]["headers"].get("X-FTL-SID"), "old-sid")
        self.assertFalse(http.calls[0]["insecure"])
        for call in http.calls[1:]:
            self.assertNotEqual(call["headers"].get("X-FTL-SID"), "old-sid")

    def test_a_saved_session_records_its_tls_settings(self):
        self.env["OMAPIHOLE_URL"] = "https://pi.hole"
        self.env["OMAPIHOLE_ALLOW_INSECURE"] = "1"
        self.write_password()
        http = FakeHttp(
            [
                {"status": 401, "json": fixture("auth_required.json")},
                {"status": 200, "json": fixture("auth_login_ok.json")},
                {"status": 200, "json": fixture("summary.json")},
                {"status": 200, "json": fixture("blocking_enabled.json")},
            ]
        )
        self.run_cmd("status", "--bar", http=http)
        self.assertEqual(
            self.read_session(),
            {"origin": "https://pi.hole", "sid": "vFA+EP4MQ5JJvJg+3Q2Jnw=", "insecure": True, "ca_file": ""},
        )

    def test_session_without_origin_is_never_sent(self):
        self.session_path.parent.mkdir(parents=True, exist_ok=True)
        self.session_path.write_text("legacy-sid\n", encoding="utf-8")
        os.chmod(self.session_path, 0o600)
        self.write_password()
        http = FakeHttp(
            [
                {"status": 401, "json": fixture("auth_required.json"), "expect": {"has_sid": False}},
                {"status": 200, "json": fixture("auth_login_ok.json")},
                {"status": 200, "json": fixture("summary.json")},
                {"status": 200, "json": fixture("blocking_enabled.json")},
            ]
        )
        result = self.run_cmd("status", "--bar", http=http)
        self.assertEqual(result["state"], "enabled")
        self.assertTrue(all(c["headers"].get("X-FTL-SID") != "legacy-sid" for c in http.calls))
        self.assertEqual(
            self.read_session(),
            {"origin": "http://pi.hole", "sid": "vFA+EP4MQ5JJvJg+3Q2Jnw=", "insecure": False, "ca_file": ""},
        )

    def ping_script(self):
        return [
            {"status": 401, "json": fixture("auth_required.json"), "expect": {"method": "GET", "has_sid": False}},
            {"status": 200, "json": fixture("auth_login_ok.json"), "expect": {"method": "POST"}},
            {"status": 200, "json": fixture("summary.json")},
            {"status": 200, "json": fixture("blocking_enabled.json")},
            {"status": 204, "json": None, "expect": {"method": "DELETE", "path": "/api/auth"}},
        ]

    def test_ping_logs_in_on_a_throwaway_session(self):
        # A valid stored session must not let a wrong password file pass.
        self.write_password()
        self.write_session("http://pi.hole", "live-sid")
        http = FakeHttp(self.ping_script())
        result = self.run_cmd("ping", http=http)
        self.assertTrue(result["ok"])
        self.assertTrue(all(c["headers"].get("X-FTL-SID") != "live-sid" for c in http.calls))
        self.assertEqual(http.calls[-1]["headers"].get("X-FTL-SID"), "vFA+EP4MQ5JJvJg+3Q2Jnw=")
        self.assertEqual(
            self.read_session(), {"origin": "http://pi.hole", "sid": "live-sid", "insecure": False, "ca_file": ""}
        )

    def test_ping_to_a_draft_host_leaves_the_stored_session_alone(self):
        self.write_password()
        self.write_session("http://pi.hole", "live-sid")
        self.env["OMAPIHOLE_URL"] = "http://typo.example"
        http = FakeHttp(self.ping_script())
        result = self.run_cmd("ping", http=http)
        self.assertTrue(result["ok"])
        self.assertTrue(all(c["url"].startswith("http://typo.example/") for c in http.calls))
        self.assertTrue(all(c["headers"].get("X-FTL-SID") != "live-sid" for c in http.calls))
        self.assertEqual(
            self.read_session(), {"origin": "http://pi.hole", "sid": "live-sid", "insecure": False, "ca_file": ""}
        )

    def test_blocked_list_keeps_plain_domains_only(self):
        http = FakeHttp(
            [
                {"status": 200, "json": fixture("auth_valid_passwordless.json")},
                {"status": 200, "json": fixture("summary.json")},
                {"status": 200, "json": fixture("blocking_enabled.json")},
                {"status": 200, "json": fixture("history.json")},
                {"status": 200, "json": fixture("info_client.json")},
                {"status": 200, "json": {"queries": [{"domain": "<b>x</b>"}, {"domain": 7}]}},
                {
                    "status": 200,
                    "json": {
                        "blocked": [
                            '<img src="https://example.invalid/tracker">',
                            "Ads.Example.com.",
                            "ads.example.com",
                            "x" * 300,
                            42,
                        ]
                    },
                },
                *panel_extras(),
            ]
        )
        result = self.run_cmd("status", http=http)
        self.assertEqual(result["recent_blocked"], ["ads.example.com"])

    def test_error_text_from_pi_hole_is_bounded(self):
        hint = "<b>bad</b>\n\x1b[31m" + "y" * 500
        http = FakeHttp(
            [
                {"status": 200, "json": fixture("auth_valid_passwordless.json")},
                {"status": 500, "json": {"error": {"message": hint}}},
            ]
        )
        result = self.run_cmd("status", "--bar", http=http)
        self.assertEqual(result["state"], "failed")
        self.assertLessEqual(len(result["error"]), self.mod.MAX_TEXT_CHARS)
        self.assertTrue(result["error"].startswith("<b>bad</b> [31m"))
        self.assertNotIn("\n", result["error"])

    def test_history_rows_are_capped(self):
        rows = [{"t": 1770000000 + i, "total": 1, "blocked": 0} for i in range(1000)]
        mapped = self.mod.map_history({"history": rows})
        self.assertEqual(len(mapped), self.mod.MAX_HISTORY_ROWS)
        self.assertEqual(mapped[-1]["t"], 1770000999)

    def test_non_http_url_is_refused_without_a_request(self):
        for url in ("file:///etc/passwd", "gopher://pi.hole", "pi.hole"):
            self.env["OMAPIHOLE_URL"] = url
            http = FakeHttp([])
            result = self.run_cmd("status", "--bar", http=http)
            self.assertEqual(result["state"], "failed", url)
            self.assertEqual(http.calls, [])

    def test_curl_is_limited_to_http_and_bounded_size(self):
        seen = {}

        def fake_run(cmd, payload, timeout, pass_fds):
            seen["cmd"] = list(cmd)
            return 0, b"x" * (self.mod.MAX_RESPONSE_BYTES + 100) + b"\n200", b""

        with mock.patch.object(self.mod, "run_child", side_effect=fake_run):
            status, _text, err = self.mod.http_exchange("GET", "http://pi.hole/api/x", {}, None, False)
        cmd = seen["cmd"]
        self.assertEqual(cmd[cmd.index("--proto") + 1], "=http,https")
        self.assertEqual(cmd[cmd.index("--max-filesize") + 1], str(self.mod.MAX_RESPONSE_BYTES))
        self.assertEqual((status, err), (None, "response too large"))

    def test_full_status_reports_updates_and_warnings(self):
        http = FakeHttp(
            [
                {"status": 200, "json": fixture("auth_valid_passwordless.json")},
                {"status": 200, "json": fixture("summary.json")},
                {"status": 200, "json": fixture("blocking_enabled.json")},
                {"status": 200, "json": fixture("history.json")},
                {"status": 200, "json": fixture("info_client.json")},
                {"status": 200, "json": fixture("queries_blocked.json")},
                *panel_extras(),
            ]
        )
        result = self.run_cmd("status", http=http)
        self.assertEqual(
            result["updates"],
            [
                {"name": "Core", "local": "v6.5", "remote": "v6.6"},
                {"name": "FTL", "local": "v6.8", "remote": "v6.9"},
            ],
        )
        self.assertEqual(result["warnings"], 2)

    def test_docker_installs_compare_the_image_only(self):
        self.assertEqual(
            self.mod.map_updates(fixture("info_version_docker.json")),
            [{"name": "Docker image", "local": "2026.10.0", "remote": "2026.11.0"}],
        )

    def test_unknown_or_odd_versions_are_not_an_update(self):
        payload = fixture("info_version.json")
        payload["version"]["core"]["remote"]["version"] = None
        payload["version"]["ftl"]["remote"]["version"] = "<b>v9</b>"
        self.assertEqual(self.mod.map_updates(payload), [])
        self.assertIsNone(self.mod.map_warning_count({"count": "3"}))
        self.assertIsNone(self.mod.map_warning_count({"count": True}))

    def test_panel_extras_failing_do_not_fail_the_status(self):
        http = FakeHttp(
            [
                {"status": 200, "json": fixture("auth_valid_passwordless.json")},
                {"status": 200, "json": fixture("summary.json")},
                {"status": 200, "json": fixture("blocking_enabled.json")},
                {"status": 200, "json": fixture("history.json")},
                {"status": 200, "json": fixture("info_client.json")},
                {"status": 200, "json": fixture("queries_blocked.json")},
                {"status": 404, "json": {"error": {"message": "not found"}}},
                {"status": 500, "json": {}},
            ]
        )
        result = self.run_cmd("status", http=http)
        self.assertTrue(result["ok"])
        self.assertIsNone(result["updates"])
        self.assertIsNone(result["warnings"])

    def test_a_transport_failure_skips_the_remaining_extras(self):
        # Each extra would otherwise wait out its own timeout.
        http = FakeHttp(
            [
                {"status": 200, "json": fixture("auth_valid_passwordless.json")},
                {"status": 200, "json": fixture("summary.json")},
                {"status": 200, "json": fixture("blocking_enabled.json")},
                {"error": "connection timed out"},
            ]
        )
        result = self.run_cmd("status", http=http)
        self.assertTrue(result["ok"])
        self.assertEqual(result["state"], "enabled")
        self.assertIsNone(result["history"])
        self.assertEqual(result["recent_blocked"], [])
        self.assertEqual(len(http.calls), 4)

    def test_deeply_nested_json_is_a_failed_status_not_a_crash(self):
        http = FakeHttp([{"status": 200, "text": "[" * 100000}])
        result = self.run_cmd("status", "--bar", http=http)
        self.assertEqual(result["state"], "failed")
        self.assertEqual(result["error"], "malformed JSON from Pi-hole")

    def test_a_session_that_cannot_be_written_is_a_failed_status(self):
        self.write_password()
        http = FakeHttp(
            [
                {"status": 401, "json": fixture("auth_required.json")},
                {"status": 200, "json": fixture("auth_login_ok.json")},
            ]
        )
        with mock.patch.object(self.mod.os, "rename", side_effect=OSError(28, "No space left on device")):
            result = self.run_cmd("status", "--bar", http=http)
        self.assertEqual(result["state"], "failed")
        self.assertTrue(result["error"].startswith("cannot write session state"))
        self.assertEqual([p.name for p in (self.state / "omapihole").iterdir()], ["lock"])

    def test_an_unexpected_error_still_answers_in_json(self):
        with mock.patch.object(self.mod, "dispatch", side_effect=RuntimeError("boom")), \
                mock.patch("sys.stderr", io.StringIO()):
            result = self.run_cmd("status", "--bar")
        self.assertEqual(result["state"], "failed")

    def test_urls_with_a_user_name_or_password_are_refused(self):
        for url in ("https://admin:secret@pi.hole", "http://admin@pi.hole/admin"):
            self.env["OMAPIHOLE_URL"] = url
            http = FakeHttp([])
            result = self.run_cmd("status", "--bar", http=http)
            self.assertEqual(result["state"], "failed", url)
            self.assertEqual(http.calls, [])
        self.assertTrue(self.mod.valid_origin("https://[fd00::1]/pihole"))
        self.assertTrue(self.mod.valid_origin("http://pi.hole:8080"))

    def test_an_unsafe_session_file_is_removed_unsent(self):
        self.write_session("http://pi.hole", "stolen-sid")
        os.chmod(self.session_path, 0o666)
        http = FakeHttp(
            [
                {"status": 200, "json": fixture("auth_valid_passwordless.json"), "expect": {"has_sid": False}},
                {"status": 200, "json": fixture("summary.json")},
                {"status": 200, "json": fixture("blocking_enabled.json")},
            ]
        )
        self.run_cmd("status", "--bar", http=http)
        self.assertTrue(all("stolen-sid" not in json.dumps(c["headers"]) for c in http.calls))
        self.assertFalse(self.session_path.exists())

    def test_a_session_with_an_option_like_origin_is_never_sent(self):
        self.write_session("--config=/nonexistent/curlrc", "sid-x")
        http = FakeHttp(
            [
                {"status": 200, "json": fixture("auth_valid_passwordless.json"), "expect": {"has_sid": False}},
                {"status": 200, "json": fixture("summary.json")},
                {"status": 200, "json": fixture("blocking_enabled.json")},
            ]
        )
        self.run_cmd("status", "--bar", http=http)
        self.assertTrue(all(c["url"].startswith("http://pi.hole/") for c in http.calls))
        self.assertFalse(self.session_path.exists())

    def test_an_oversized_or_odd_sid_is_never_stored_or_sent(self):
        self.write_password()
        login = fixture("auth_login_ok.json")
        login["session"]["sid"] = "x" * 100000
        http = FakeHttp(
            [
                {"status": 401, "json": fixture("auth_required.json")},
                {"status": 200, "json": login},
                {"status": 401, "json": fixture("auth_401_stale_sid.json")},
                {"status": 401, "json": fixture("auth_required.json")},
                {"status": 200, "json": login},
                {"status": 401, "json": fixture("auth_401_stale_sid.json")},
            ]
        )
        result = self.run_cmd("status", "--bar", http=http)
        self.assertEqual(result["state"], "auth")
        self.assertTrue(all("X-FTL-SID" not in c["headers"] for c in http.calls))
        self.assertFalse(self.session_path.exists())

    def test_non_finite_numbers_fall_back_instead_of_crashing(self):
        inf = float("inf")
        self.assertEqual(
            self.mod.map_history({"history": [{"t": inf, "total": 1}, {"t": 5, "total": inf, "blocked": float("nan")}]}),
            [{"t": 5, "total": 0, "blocked": 0}],
        )
        self.assertEqual(self.mod.map_gravity({"gravity": {"domains_being_blocked": inf, "last_update": -3}}),
                         {"domains_being_blocked": 0, "last_update": 0})
        self.assertEqual(self.mod.map_queries({"queries": {"total": inf, "percent_blocked": "nan"}})["total"], 0)
        self.assertEqual(self.mod.map_blocking({"blocking": "disabled", "timer": inf}), ("disabled", False, None))
        self.assertEqual(self.mod.map_blocking({"blocking": "disabled", "timer": 30.7}), ("paused", False, 30))

    def test_a_rate_limit_on_a_panel_extra_stops_the_status(self):
        http = FakeHttp(
            [
                {"status": 200, "json": fixture("auth_valid_passwordless.json")},
                {"status": 200, "json": fixture("summary.json")},
                {"status": 200, "json": fixture("blocking_enabled.json")},
                {"status": 429, "json": fixture("auth_429_rate_limit.json")},
            ]
        )
        result = self.run_cmd("status", http=http)
        self.assertEqual(result["state"], "failed")
        self.assertTrue(result["rate_limited"])
        self.assertEqual(len(http.calls), 4)

    def test_huge_json_integers_fall_back(self):
        big = 10**400
        self.assertEqual(self.mod.whole(big), 0)
        self.assertEqual(self.mod.map_queries({"queries": {"total": big}})["total"], 0)

    def test_a_429_without_json_is_still_a_rate_limit(self):
        self.mod.http_exchange = lambda *a, **k: (429, "<html>Too Many Requests</html>", None)
        buf = io.StringIO()
        with mock.patch("sys.stdout", buf):
            self.mod.run(["omapihole", "status", "--bar"], self.env)
        result = json.loads(buf.getvalue())
        self.assertEqual(result["state"], "failed")
        self.assertTrue(result["rate_limited"])

    def test_allow_rate_limited_stops_instead_of_reporting_a_refusal(self):
        http = FakeHttp(
            [
                {"status": 200, "json": fixture("auth_valid_passwordless.json")},
                {"status": 429, "json": fixture("auth_429_rate_limit.json")},
            ]
        )
        result = self.run_allow("ads.example.com", http)
        self.assertEqual(result["state"], "failed")
        self.assertTrue(result["rate_limited"])
        self.assertEqual(len(http.calls), 2)

    def test_a_missing_ca_file_is_ignored_for_http(self):
        self.env["OMAPIHOLE_CA_FILE"] = str(Path(self.tmpdir.name) / "missing.crt")
        http = FakeHttp(
            [
                {"status": 200, "json": fixture("auth_valid_passwordless.json")},
                {"status": 200, "json": fixture("summary.json")},
                {"status": 200, "json": fixture("blocking_enabled.json")},
            ]
        )
        self.assertEqual(self.run_cmd("status", "--bar", http=http)["state"], "enabled")

    def test_a_missing_ca_file_is_ignored_when_verification_is_off(self):
        self.env["OMAPIHOLE_URL"] = "https://pi.hole"
        self.env["OMAPIHOLE_CA_FILE"] = str(Path(self.tmpdir.name) / "missing.crt")
        self.env["OMAPIHOLE_ALLOW_INSECURE"] = "1"
        http = FakeHttp(
            [
                {"status": 200, "json": fixture("auth_valid_passwordless.json")},
                {"status": 200, "json": fixture("summary.json")},
                {"status": 200, "json": fixture("blocking_enabled.json")},
            ]
        )
        result = self.run_cmd("status", "--bar", http=http)
        self.assertEqual(result["state"], "enabled")

    def test_usage_error_nonzero(self):
        buf = io.StringIO()
        with mock.patch("sys.stderr", buf), self.assertRaises(SystemExit) as raised:
            self.mod.dispatch(["omapihole", "pause"], self.env)
        self.assertEqual(raised.exception.code, 2)


class ClipboardTests(unittest.TestCase):
    """`clipboard` reads at most MAX_PASTE_BYTES within PASTE_SECONDS, or nothing."""

    def setUp(self):
        self.mod = load_helper()
        self.mod.PASTE_SECONDS = 0.5
        self.tmpdir = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmpdir.cleanup)
        self.bin = Path(self.tmpdir.name) / "bin"
        self.bin.mkdir()
        # The helper looks only in its tool folders; here that is the fake,
        # so its scripts name other tools in full. No OMAPIHOLE_URL: a paste
        # works before setup.
        self.mod.TOOL_PATH = str(self.bin)
        self.env = {}

    def fake_wl_paste(self, body):
        path = self.bin / "wl-paste"
        path.write_text("#!/bin/sh\n" + body + "\n", encoding="utf-8")
        os.chmod(path, 0o755)

    def paste(self):
        buf = io.StringIO()
        started = time.monotonic()
        with mock.patch("sys.stdout", buf):
            code = self.mod.run(["omapihole", "clipboard"], self.env)
        elapsed = time.monotonic() - started
        self.assertEqual(code, 0)
        self.assertLess(elapsed, self.mod.PASTE_SECONDS + 1.0)
        return json.loads(buf.getvalue())

    def test_returns_text(self):
        self.fake_wl_paste('printf "%s" "https://pi.hole:8080 ü"')
        self.assertEqual(self.paste(), {"ok": True, "text": "https://pi.hole:8080 ü"})

    def test_asks_for_text_without_a_trailing_newline(self):
        self.fake_wl_paste('printf "%s" "$*"')
        self.assertEqual(self.paste()["text"], "--no-newline --type text")

    def test_exactly_the_limit_is_kept(self):
        self.fake_wl_paste('/usr/bin/head -c %d /dev/zero | /usr/bin/tr "\\0" a' % self.mod.MAX_PASTE_BYTES)
        self.assertEqual(len(self.paste()["text"]), self.mod.MAX_PASTE_BYTES)

    def test_over_the_limit_is_refused_whole(self):
        self.fake_wl_paste('/usr/bin/head -c %d /dev/zero | /usr/bin/tr "\\0" a' % (self.mod.MAX_PASTE_BYTES + 1))
        self.assertEqual(self.paste(), {"ok": False, "error": "too-long"})

    def test_a_copy_that_never_ends_is_cut_off(self):
        self.fake_wl_paste("exec /usr/bin/yes")
        self.assertEqual(self.paste(), {"ok": False, "error": "too-long"})

    def test_reads_no_more_than_one_byte_past_the_limit(self):
        # Popen's own read of its error pipe returns nothing when wl-paste starts.
        real_read, got = os.read, []

        def read(fd, n):
            data = real_read(fd, n)
            got.append(len(data))
            return data

        self.fake_wl_paste("exec /usr/bin/yes")
        with mock.patch.object(self.mod.os, "read", read):
            self.assertEqual(self.paste(), {"ok": False, "error": "too-long"})
        self.assertEqual(sum(got), self.mod.MAX_PASTE_BYTES + 1)

    def test_a_copy_that_stalls_times_out(self):
        self.fake_wl_paste('printf abc; exec /usr/bin/sleep 30')
        self.assertEqual(self.paste(), {"ok": False, "error": "timeout"})

    def test_a_silent_copy_times_out(self):
        self.fake_wl_paste("exec /usr/bin/sleep 30")
        self.assertEqual(self.paste(), {"ok": False, "error": "timeout"})

    def test_output_held_open_by_a_child_times_out(self):
        self.fake_wl_paste('printf abc; /usr/bin/sleep 30 & exit 0')
        self.assertEqual(self.paste(), {"ok": False, "error": "timeout"})

    def test_nothing_copied_is_empty(self):
        self.fake_wl_paste('echo "Nothing is copied" >&2; exit 1')
        self.assertEqual(self.paste(), {"ok": False, "error": "empty"})

    def test_invalid_utf8_is_not_text(self):
        self.fake_wl_paste("printf '\\377\\376'")
        self.assertEqual(self.paste(), {"ok": False, "error": "not-text"})

    def test_missing_wl_paste_is_unavailable(self):
        self.assertEqual(self.paste(), {"ok": False, "error": "unavailable"})

    def test_takes_no_arguments(self):
        buf = io.StringIO()
        with mock.patch("sys.stderr", buf), self.assertRaises(SystemExit) as raised:
            self.mod.run(["omapihole", "clipboard", "x"], self.env)
        self.assertEqual(raised.exception.code, 2)


if __name__ == "__main__":
    unittest.main()
