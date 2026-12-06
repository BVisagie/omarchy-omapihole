"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const Model = require("../Model.js");

function fixture(name) {
  return fs.readFileSync(path.join(__dirname, "fixtures", name), "utf8");
}

function historyPoints(n) {
  const rows = [];
  for (let i = 0; i < n; i++) {
    rows.push({ t: 1770000000 + i * 600, total: i + 1, blocked: i % 3 });
  }
  return rows;
}

test("compactNumber three significant digits then drop trailing zeros", () => {
  assert.equal(Model.compactNumber(999), "999");
  assert.equal(Model.compactNumber(2104), "2.1k");
  assert.equal(Model.compactNumber(48213), "48.2k");
  assert.equal(Model.compactNumber(187432), "187k");
  assert.equal(Model.compactNumber(12), "12");
  assert.equal(Model.compactNumber(1000), "1k");
});

test("formatPercent keeps one decimal for the hero", () => {
  assert.equal(Model.formatPercent(34.02, 1), "34.0%");
  assert.equal(Model.formatBarPercent(34.02), "34%");
});

test("formatRate multiplies frequency by 60", () => {
  assert.equal(Model.formatRate(1.1), "66/m");
  assert.equal(Model.formatRate(0.2), "12/m");
  assert.equal(Model.formatRate(0.05), "3/m");
});

test("formatCountdown is M:SS", () => {
  assert.equal(Model.formatCountdown(272), "4:32");
  assert.equal(Model.formatCountdown(30), "0:30");
  assert.equal(Model.formatCountdown(900), "15:00");
  assert.equal(Model.formatCountdown(0), "0:00");
});

test("settings coercion: strings, range, metric", () => {
  const c = Model.coerceSettings({
    url: " https://192.168.1.2/admin/ ",
    dashboardUrl: " https://pi.ts.net ",
    passwordFile: "",
    allowInsecure: "true",
    refreshSeconds: "5",
    barMetric: "rate"
  });
  assert.equal(c.url, "https://192.168.1.2");
  assert.equal(c.dashboardUrl, "https://pi.ts.net");
  assert.equal(c.passwordFile, "~/.config/omapihole/password");
  assert.equal(c.allowInsecure, true);
  assert.equal(c.refreshSeconds, 10);
  assert.equal(Model.refreshSeconds(0), 0);
  assert.equal(Model.refreshSeconds("0"), 0);
  assert.equal(Model.refreshSeconds(0.5), 10);
  assert.equal(c.barMetric, "rate");

  const d = Model.coerceSettings({
    allowInsecure: "false",
    refreshSeconds: "900",
    barMetric: "nope"
  });
  assert.equal(d.allowInsecure, false);
  assert.equal(d.refreshSeconds, 120);
  assert.equal(d.barMetric, "percent");

  assert.equal(Model.parseBool(true, false), true);
  assert.equal(Model.refreshSeconds(20), 20);
});

test("dashboardUrl falls back to origin + /admin/", () => {
  assert.equal(Model.dashboardUrl({ url: "http://pi.hole" }), "http://pi.hole/admin/");
  assert.equal(
    Model.dashboardUrl({ url: "http://192.168.1.2", dashboardUrl: "https://pi.ts.net" }),
    "https://pi.ts.net"
  );
  assert.equal(Model.hostLabel("http://pi.hole:8080/admin"), "pi.hole:8080");
});

test("isPrivateIPv4ApiOrigin recognizes only RFC1918 IPv4 API origins", () => {
  for (const origin of [
    "http://10.0.0.1",
    "https://10.255.255.255:8443",
    "http://172.16.0.1",
    "http://172.31.255.255",
    "https://192.168.0.1",
    "https://192.168.255.255/admin/"
  ]) assert.equal(Model.isPrivateIPv4ApiOrigin(origin), true, origin);

  for (const origin of [
    "http://9.255.255.255",
    "http://11.0.0.0",
    "http://172.15.255.255",
    "http://172.32.0.0",
    "http://192.167.255.255",
    "http://192.169.0.0",
    "http://192.168.1.256",
    "https://pi.hole",
    "https://100.64.0.1",
    "https://pi.tailnet.ts.net"
  ]) assert.equal(Model.isPrivateIPv4ApiOrigin(origin), false, origin);
});

test("private offline snapshots use away-from-home copy only", () => {
  const offline = { state: "offline", error: "Connection timed out" };
  assert.equal(
    Model.headerStatus(offline, 0, "https://192.168.1.2"),
    "Away from home"
  );
  for (const origin of ["https://pi.hole", "https://203.0.113.10", "https://pi.tailnet.ts.net"]) {
    assert.equal(Model.headerStatus(offline, 0, origin), "Offline", origin);
  }
  assert.equal(Model.headerStatus({ state: "auth" }, 0, "https://192.168.1.2"), "Auth failed");
  assert.equal(Model.headerStatus({ state: "failed" }, 0, "https://192.168.1.2"), "Failed");
});

test("sparkline buckets groups of three for 144 and 145 points", () => {
  const bars144 = Model.bucketHistory(historyPoints(144));
  assert.equal(bars144.length, 48);
  assert.equal(bars144[0].total, 1 + 2 + 3);
  assert.equal(bars144[0].blocked, (0 % 3) + (1 % 3) + (2 % 3));

  const bars145 = Model.bucketHistory(historyPoints(145));
  assert.equal(bars145.length, 49);
  assert.equal(bars145[48].total, 145)
  assert.equal(bars145[48].blocked, 144 % 3)

  const parsed = JSON.parse(fixture("history.json"));
  const fromFixture = Model.bucketHistory(parsed.history.map(function (row) {
    return { t: row.timestamp, total: row.total, blocked: row.blocked };
  }));
  assert.equal(fromFixture.length, 2);
  assert.equal(fromFixture[0].total, 10 + 20 + 12);
  assert.equal(fromFixture[0].blocked, 3 + 6 + 4);
});

test("displayState treats an elapsed pause timer as enabled, never 0:00", () => {
  const paused = {
    ok: true,
    state: "paused",
    blocking: false,
    timer: 30,
    fetched_at: 1000,
    queries: { total: 48213, blocked: 16402, percent_blocked: 34.02, unique_domains: 2104, frequency: 1.1 }
  };
  assert.equal(Model.displayState(paused, 1010), "paused");
  assert.equal(Model.barLabel(paused, {}, 1010), "0:20");
  assert.equal(Model.barColorRole(paused, 1010), "urgent");

  assert.equal(Model.displayState(paused, 1030), "enabled");
  assert.equal(Model.barLabel(paused, {}, 1030), "34%");
  assert.equal(Model.barColorRole(paused, 1030), "foreground");
  assert.equal(Model.shouldPollZero(paused, 1030, false), true);
  assert.equal(Model.shouldPollZero(paused, 1030, true), false);
});

test("bar labels follow canonical states", () => {
  assert.equal(Model.barLabel({ state: "unconfigured" }, {}, 0), "");
  assert.equal(Model.barLabel({ state: "auth", error: "x" }, {}, 0), "auth");
  assert.equal(Model.barLabel({ state: "offline", error: "x" }, {}, 0), "—");
  assert.equal(Model.barLabel({ state: "failed" }, {}, 0), "—");
  assert.equal(Model.barLabel({ state: "disabled" }, {}, 0), "off");
  assert.equal(Model.barColorRole({ state: "disabled" }, 0), "urgent");
  assert.equal(Model.barColorRole({ state: "auth" }, 0), "muted");
  assert.equal(Model.barColorRole({ state: "unconfigured" }, 0), "muted");

  const enabled = {
    state: "enabled",
    queries: { total: 48213, blocked: 16402, percent_blocked: 34.02, frequency: 0.2 }
  };
  assert.equal(Model.barLabel(enabled, { barMetric: "percent" }, 0), "34%");
  assert.equal(Model.barLabel(enabled, { barMetric: "rate" }, 0), "12/m");
  assert.equal(Model.barLabel(enabled, { barMetric: "queries" }, 0), "48.2k");
});

test("mergeSnapshot keeps last-good numbers on failure", () => {
  const good = Model.applySuccessfulSnapshot({
    ok: true,
    state: "enabled",
    queries: { total: 10, blocked: 2, percent_blocked: 20, unique_domains: 3, frequency: 1 },
    history: [{ t: 1, total: 1, blocked: 0 }],
    recent_blocked: ["ads.example"]
  });
  const failed = {
    ok: false,
    state: "offline",
    error: "connection timed out",
    fetched_at: 99
  };
  const merged = Model.mergeSnapshot(good, failed);
  assert.equal(merged.state, "offline");
  assert.equal(merged.stale, true);
  assert.equal(merged.queries.total, 10);
  assert.equal(merged.error, "connection timed out");
  assert.equal(merged.recent_blocked[0], "ads.example");
});

test("tooltip prefers the error string on failure", () => {
  assert.equal(
    Model.tooltipText({ state: "offline", error: "TLS verification failed" }, {}, 0),
    "TLS verification failed"
  );
  const text = Model.tooltipText({
    state: "enabled",
    queries: { total: 48213, blocked: 16402, percent_blocked: 34, unique_domains: 1, frequency: 1 },
    recent_blocked: ["tracker.example.com"]
  }, { url: "http://pi.hole" }, 0);
  assert.match(text, /pi\.hole/);
  assert.match(text, /48\.2k queries \(24h\)/);
  assert.match(text, /last tracker\.example\.com/);
});

test("pauseSecondsForKey maps 1/2/3/4 onto PAUSE_SECONDS", () => {
  assert.deepEqual(Model.PAUSE_SECONDS, [30, 300, 900, 3600]);
  ["1", "2", "3", "4"].forEach((key, i) => assert.equal(Model.pauseSecondsForKey(key), Model.PAUSE_SECONDS[i]));
  assert.equal(Model.pauseSecondsForKey("5"), 0);
  assert.equal(Model.pauseSecondsForKey("0"), 0);
  assert.equal(Model.pauseSecondsForKey(""), 0);
});

test("a bar poll keeps the open panel's history and recent blocks", () => {
  const full = Model.applySuccessfulSnapshot({
    ok: true,
    state: "enabled",
    queries: { total: 10, blocked: 2, percent_blocked: 20 },
    history: historyPoints(6),
    recent_blocked: ["ads.example"],
    fetched_at: 100
  });
  const bar = Model.applySuccessfulSnapshot({
    ok: true,
    state: "paused",
    timer: 30,
    queries: { total: 11, blocked: 3, percent_blocked: 27 },
    history: null,
    recent_blocked: [],
    fetched_at: 120
  }, full);
  assert.equal(bar.state, "paused");
  assert.equal(bar.queries.total, 11);
  assert.equal(Model.bucketHistory(bar.history).length, 2);
  assert.deepEqual(Model.recentBlocked(bar), ["ads.example"]);
  assert.equal(bar.data_at, 120);

  // A later full fetch replaces them.
  const fresh = Model.applySuccessfulSnapshot({
    ok: true, state: "enabled", history: [], recent_blocked: ["b.example"], fetched_at: 180
  }, bar);
  assert.deepEqual(fresh.history, []);
  assert.deepEqual(fresh.recent_blocked, ["b.example"]);

  // Nothing is carried over from an unconfigured snapshot or after a host change.
  const first = Model.applySuccessfulSnapshot({ ok: true, state: "enabled", history: null, recent_blocked: [] },
    Model.unconfiguredSnapshot());
  assert.equal(first.history, null);
  const cleared = Model.connectingSnapshot("other");
  assert.equal(cleared.history, null);
  assert.deepEqual(cleared.recent_blocked, []);
  assert.equal(full.history.length, 6);
});

test("failure merges remember when the numbers were fetched", () => {
  const good = Model.applySuccessfulSnapshot({ ok: true, state: "enabled", queries: {}, fetched_at: 100 });
  const once = Model.mergeSnapshot(good, { ok: false, state: "offline", error: "x", fetched_at: 400 });
  const twice = Model.mergeSnapshot(once, { ok: false, state: "offline", error: "x", fetched_at: 700 });
  assert.equal(twice.fetched_at, 700);
  assert.equal(twice.data_at, 100);
  assert.equal(Model.dataAge(twice, 7300), 7200);
  assert.equal(Model.formatAge(Model.dataAge(twice, 7300)), "2h ago");
  assert.equal(Model.dataAge(Model.unconfiguredSnapshot(), 10), null);
});

test("formatAge and sentence", () => {
  assert.equal(Model.formatAge(2), "just now");
  assert.equal(Model.formatAge(42), "42s ago");
  assert.equal(Model.formatAge(300), "5m ago");
  assert.equal(Model.formatAge(90000), "1d ago");
  assert.equal(Model.sentence("connection refused"), "Connection refused");
  assert.equal(Model.sentence(""), "");
});

test("only queued Pi-hole writes reuse a session without the password", () => {
  for (const type of ["pause", "resume", "allow"]) {
    assert.equal(Model.reuseSessionOnly({ type, queued: true }), true);
    assert.equal(Model.reuseSessionOnly({ type }), false);
    assert.equal(Model.reuseSessionOnly({ type, queued: false }), false);
    assert.equal(Model.reuseSessionOnly({ type, queued: "true" }), false);
  }
  for (const type of ["ping", "bar", "full"]) {
    assert.equal(Model.reuseSessionOnly({ type, queued: true }), false);
  }
});

test("queueAction never lets a read displace a waiting write", () => {
  const bar = { type: "bar" };
  const full = { type: "full" };
  const pause = { type: "pause", seconds: 30 };
  const resume = { type: "resume" };
  assert.deepEqual(Model.queueAction([], bar), [bar]);
  assert.deepEqual(Model.queueAction(null, bar), [bar]);
  assert.deepEqual(Model.queueAction([bar], full), [full]);
  assert.deepEqual(Model.queueAction([full], bar), [full]);
  assert.deepEqual(Model.queueAction([full], pause), [pause, full]);
  assert.deepEqual(Model.queueAction([pause], full), [pause, full]);
  assert.deepEqual(Model.queueAction([pause, full], bar), [pause, full]);
  // Pause/resume are latest-intent.
  assert.deepEqual(Model.queueAction([pause], resume), [resume]);
  assert.deepEqual(Model.queueAction([pause, full], null), [pause, full]);
  assert.equal(Model.isWriteAction({ type: "allow", domain: "a.b" }), true);
  assert.equal(Model.isWriteAction({ type: "ping" }), true);
});

test("queued writes for different hosts never replace each other", () => {
  const envA = { OMAPIHOLE_URL: "http://a.lan" };
  const envB = { OMAPIHOLE_URL: "http://b.lan" };
  const pauseA = { type: "pause", seconds: 30, boundEnv: envA };
  const pauseB = { type: "pause", seconds: 60, boundEnv: envB };
  const resumeA = { type: "resume", boundEnv: envA };
  const allowA = { type: "allow", domain: "x.example", boundEnv: envA };
  const allowB = { type: "allow", domain: "x.example", boundEnv: envB };
  // Review of 499bdac: a pause for A waiting while B is saved still goes to A.
  assert.deepEqual(Model.queueAction([pauseA], pauseB), [pauseA, pauseB]);
  assert.deepEqual(Model.queueAction([pauseA, pauseB], resumeA), [pauseB, resumeA]);
  assert.deepEqual(Model.queueAction([allowA], allowB), [allowA, allowB]);
  assert.deepEqual(Model.queueAction([allowA], { ...allowA }), [{ ...allowA }]);
});

test("confirmed allows are independent and never coalesced away", () => {
  const a = { type: "allow", domain: "a.example" };
  const b = { type: "allow", domain: "b.example" };
  const pause = { type: "pause", seconds: 30 };
  // PR #7 review: allow A then allow B while busy must send both.
  let q = Model.queueAction([], a);
  q = Model.queueAction(q, b);
  assert.deepEqual(q, [a, b]);
  // A later pause or read does not displace them either.
  q = Model.queueAction(q, { type: "full" });
  q = Model.queueAction(q, pause);
  assert.deepEqual(q, [a, b, pause, { type: "full" }]);
  // Confirming the same domain twice queues it once.
  assert.deepEqual(Model.queueAction([a], { type: "allow", domain: "a.example" }), [{ type: "allow", domain: "a.example" }]);
  // A newer ping replaces a waiting one but leaves allows alone.
  assert.deepEqual(Model.queueAction([{ type: "ping" }, a], { type: "ping", env: 1 }), [a, { type: "ping", env: 1 }]);
});

test("responses from a previous API origin are discarded", () => {
  const oldHost = "http://192.168.1.2";
  const newHost = "http://192.168.1.3";
  let snap = Model.applyHelperResult(Model.unconfiguredSnapshot(), {
    ok: true, state: "enabled", queries: { total: 1 }, history: historyPoints(6),
    recent_blocked: ["old.example"], fetched_at: 100
  }, oldHost, oldHost, oldHost);
  assert.equal(snap.origin, oldHost);
  assert.deepEqual(snap.recent_blocked, ["old.example"]);

  // PR #7 review sequence: URL changes, the old host's full response lands
  // late, then the new host's bar poll arrives.
  snap = Model.connectingSnapshot(newHost);
  const late = { ok: true, state: "enabled", history: historyPoints(6), recent_blocked: ["old.example"], fetched_at: 110 };
  assert.equal(Model.applyHelperResult(snap, late, oldHost, newHost, oldHost), snap);
  snap = Model.applyHelperResult(snap, {
    ok: true, state: "enabled", queries: { total: 2 }, history: null, recent_blocked: [], fetched_at: 120
  }, newHost, newHost, newHost);
  assert.equal(snap.origin, newHost);
  assert.deepEqual(snap.recent_blocked, []);
  assert.equal(snap.history, null);

  // Even without the discard, extras never carry across origins.
  const carried = Model.applySuccessfulSnapshot(
    { ok: true, state: "enabled", history: null, recent_blocked: [], origin: newHost },
    { state: "enabled", history: historyPoints(3), recent_blocked: ["old.example"], origin: oldHost });
  assert.deepEqual(carried.recent_blocked, []);

  // Failures are tagged too, and an old-origin failure is ignored.
  assert.equal(Model.applyHelperResult(snap, { ok: false, state: "offline", error: "x" }, oldHost, newHost, oldHost), snap);
  const failed = Model.applyHelperResult(snap, { ok: false, state: "offline", error: "x", fetched_at: 130 }, newHost, newHost, newHost);
  assert.equal(failed.state, "offline");
  assert.equal(failed.origin, newHost);
});

test("a result is tied to every setting it was fetched with", () => {
  const env = { OMAPIHOLE_URL: "https://pi.hole", OMAPIHOLE_ALLOW_INSECURE: "0", OMAPIHOLE_CA_FILE: "", OMAPIHOLE_PASSWORD_FILE: "/p" };
  const keyA = Model.connectionKey(env);
  for (const field of Object.keys(env)) {
    assert.notEqual(Model.connectionKey({ ...env, [field]: env[field] + "1" }), keyA, field);
  }
  assert.equal(Model.connectionKey({ ...env, OMAPIHOLE_DOMAIN: "x.example" }), keyA);

  // Host A's numbers, then the settings change to B.
  let snap = Model.applyHelperResult(Model.unconfiguredSnapshot(), {
    ok: true, state: "enabled", queries: { total: 9 }, fetched_at: 100
  }, keyA, keyA, "https://pi.hole");
  const keyB = Model.connectionKey({ ...env, OMAPIHOLE_URL: "https://other.lan" });
  snap = Model.connectingSnapshot(keyB);
  assert.equal(Model.headerStatus(snap, 0, "https://other.lan"), "Connecting…");
  assert.equal(Model.barLabel(snap, {}, 0), "—");
  assert.equal(snap.queries, null);

  // A late answer from A is dropped; B failing shows nothing of A's.
  assert.equal(Model.applyHelperResult(snap, { ok: true, state: "disabled", fetched_at: 110 }, keyA, keyB, "https://pi.hole"), snap);
  const failed = Model.applyHelperResult(snap, { ok: false, state: "offline", error: "x", fetched_at: 120 }, keyB, keyB, "https://other.lan");
  assert.equal(failed.state, "offline");
  assert.equal(failed.queries, null);
  assert.equal(failed.blocking, false);

  // The same URL with insecure TLS turned on is another connection.
  const insecure = Model.connectionKey({ ...env, OMAPIHOLE_ALLOW_INSECURE: "1" });
  assert.equal(Model.applyHelperResult(snap, { ok: true, state: "enabled" }, insecure, keyA, "https://pi.hole"), snap);

  // A failure never keeps another connection's numbers, whatever the caller did.
  const carried = Model.mergeSnapshot({ state: "enabled", queries: { total: 9 }, key: keyA },
    { ok: false, state: "offline", key: keyB });
  assert.equal(carried.queries, undefined);
});

test("waiting writes are capped and expire", () => {
  let queue = [];
  for (let i = 0; i < Model.MAX_QUEUED_WRITES; i++) {
    queue = Model.queueAction(queue, { type: "allow", domain: "d" + i + ".example", at: 0 });
  }
  assert.equal(queue.length, Model.MAX_QUEUED_WRITES);
  const refused = { type: "allow", domain: "late.example", at: 0 };
  const full = Model.queueAction(queue, refused);
  assert.equal(full.indexOf(refused), -1);
  assert.equal(full.length, Model.MAX_QUEUED_WRITES);
  // A read still queues behind them.
  assert.equal(Model.queueAction(queue, { type: "bar" }).length, Model.MAX_QUEUED_WRITES + 1);

  const old = { type: "pause", seconds: 30, at: 0 };
  const fresh = { type: "allow", domain: "a.example", at: Model.WRITE_EXPIRY_MS };
  const read = { type: "bar" };
  assert.deepEqual(Model.dropExpired([old, fresh, read], Model.WRITE_EXPIRY_MS + 1), [fresh, read]);
});

test("only plain http(s) dashboard URLs reach the browser", () => {
  assert.equal(Model.dashboardUrl({ dashboardUrl: "https://pi.hole/admin/" }), "https://pi.hole/admin/");
  assert.equal(Model.dashboardUrl({ url: "http://pi.hole" }, "messages"), "http://pi.hole/admin/messages");
  for (const bad of ["--remote-debugging-port=9222", "file:///etc/passwd", "javascript:alert(1)",
    "https://admin:secret@pi.hole/admin/", "https:///admin"]) {
    assert.equal(Model.dashboardUrl({ dashboardUrl: bad }), "", bad);
  }
  assert.equal(Model.dashboardUrl({ url: "https://admin:pw@pi.hole" }), "");
});

test("away from home hides the bar label and explains the tooltip", () => {
  const away = { state: "offline", error: "connection timed out" };
  assert.equal(Model.barLabel(away, { url: "http://192.168.1.210" }, 0), "");
  assert.equal(Model.barLabel(away, { url: "https://pi.hole" }, 0), "—");
  assert.match(Model.tooltipText(away, { url: "http://192.168.1.210" }, 0), /not reachable from this network/);
  assert.equal(Model.tooltipText(away, { url: "https://pi.hole" }, 0), "Connection timed out");
  assert.match(Model.tooltipText(Model.unconfiguredSnapshot(), {}, 0), /Click to set up/);
});

test("normalizeDomain accepts plain names only", () => {
  assert.equal(Model.normalizeDomain(" Ads.Example.COM. "), "ads.example.com");
  assert.equal(Model.normalizeDomain("_dmarc.example.com"), "_dmarc.example.com");
  for (const bad of ["", "ads example.com", "-a.example", "a/b", "*.example.com", "x".repeat(254), "a..b"])
    assert.equal(Model.normalizeDomain(bad), "", bad);
});

test("markup-shaped text stays literal on its way to every text sink", () => {
  const markup = '<img src="https://example.invalid/tracker">';
  const failed = { state: "failed", error: markup, fetched_at: 1 };
  assert.equal(Model.tooltipText(failed, { url: "http://pi.hole" }, 2), markup);
  assert.equal(Model.sentence(markup), markup);
  const enabled = {
    state: "enabled",
    queries: { total: 1, blocked: 0, percent_blocked: 0 },
    recent_blocked: [markup],
    fetched_at: 1
  };
  assert.ok(Model.tooltipText(enabled, { url: "http://pi.hole" }, 2).includes("last " + markup));
  assert.deepEqual(Model.recentBlocked(enabled), [markup]);
  assert.equal(Model.normalizeDomain(markup), "");
});

test("rate-limit backoff steps 60, 120, then holds at 300", () => {
  assert.equal(Model.nextBackoff(0), 60);
  assert.equal(Model.nextBackoff(60), 120);
  assert.equal(Model.nextBackoff(120), 300);
  assert.equal(Model.nextBackoff(300), 300);
});

test("text and numbers go through loc when the QML passes one", () => {
  const loc = {
    tr: (key, english) => (key === "status.enabled" ? "Blokering til" : english),
    num: (value, places) => (places === undefined ? String(value) : Number(value).toFixed(places)).replace(".", ",")
  };
  assert.equal(Model.headerStatus({ state: "enabled" }, 0, "", loc), "Blokering til");
  assert.equal(Model.formatPercent(34.02, 1, loc), "34,0%");
  assert.equal(Model.compactNumber(2104, loc), "2,1k");
  assert.equal(Model.formatAge(300, loc), "5m ago");
  assert.equal(Model.formatCountdown(65, loc), "1:05");
});

test("allow notices are worded from the helper's code", () => {
  assert.equal(Model.allowNotice({ ok: true, code: "allowed", domain: "a.example" }), "Allowed a.example");
  assert.equal(Model.allowNotice({ ok: true, code: "already", domain: "a.example" }), "a.example is already allowed");
  assert.equal(
    Model.allowNotice({ ok: false, code: "failed", domain: "a.example", message: "Invalid domain" }),
    "Could not allow a.example: Invalid domain"
  );
});

test("the blocked list says whose blocks it shows, and keeps that across bar polls", () => {
  assert.equal(Model.blockedHeading({ recent_scope: "here" }), "blocked on this computer · click to copy");
  assert.equal(Model.blockedHeading({ recent_scope: "network" }), "blocked on the network · click to copy");
  const full = Model.applyHelperResult(null, {
    ok: true, state: "enabled", history: [], recent_blocked: ["a.example"], recent_scope: "here", fetched_at: 1
  }, "http://pi.hole", "http://pi.hole", "http://pi.hole");
  const bar = Model.applyHelperResult(full, {
    ok: true, state: "enabled", history: null, recent_blocked: [], recent_scope: null, fetched_at: 2
  }, "http://pi.hole", "http://pi.hole", "http://pi.hole");
  assert.equal(bar.recent_scope, "here");
});

test("update and warning lines appear only when there is something to say", () => {
  assert.equal(Model.updateLine({ updates: [] }), "");
  assert.equal(Model.updateLine({ updates: null }), "");
  assert.equal(
    Model.updateLine({ updates: [{ name: "Core", local: "v6.5", remote: "v6.6" }, { name: "FTL", local: "v6.8", remote: "v6.9" }] }),
    "Pi-hole update available: Core v6.5 → v6.6, FTL v6.8 → v6.9"
  );
  assert.equal(Model.warningsLine({ warnings: 0 }), "");
  assert.equal(Model.warningsLine({ warnings: 1 }), "1 Pi-hole warning");
  assert.equal(Model.warningsLine({ warnings: 3 }), "3 Pi-hole warnings");
  assert.equal(Model.dashboardUrl({ url: "http://pi.hole" }, "messages"), "http://pi.hole/admin/messages");
  assert.equal(Model.dashboardUrl({ url: "http://pi.hole", dashboardUrl: "https://d.lan/admin" }, "messages"), "https://d.lan/admin/messages");
});

test("a bar poll keeps the panel's update and warning extras", () => {
  const full = Model.applyHelperResult(null, {
    ok: true, state: "enabled", history: [], recent_blocked: [], updates: [{ name: "Core", local: "a", remote: "b" }], warnings: 2, fetched_at: 1
  }, "o", "o");
  const bar = Model.applyHelperResult(full, { ok: true, state: "enabled", history: null, updates: null, warnings: null, fetched_at: 2 }, "o", "o");
  assert.equal(bar.warnings, 2);
  assert.equal(bar.updates.length, 1);
});

test("right click opens the dashboard unless set to pause", () => {
  const on = { state: "enabled" };
  assert.deepEqual(Model.rightClickAction(on, {}, 0), { type: "dashboard" });
  assert.deepEqual(Model.rightClickAction(on, { rightClick: "pause" }, 0), { type: "pause", seconds: 300 });
  assert.deepEqual(Model.rightClickAction({ state: "disabled" }, { rightClick: "pause" }, 0), { type: "resume" });
  assert.deepEqual(Model.rightClickAction({ state: "offline" }, { rightClick: "pause" }, 0), { type: "dashboard" });
  assert.equal(Model.coerceSettings({ rightClick: "bogus" }).rightClick, "dashboard");
  assert.equal(Model.coerceSettings({ caFile: "  ~/ca.pem " }).caFile, "~/ca.pem");
});

test("merging a manual and a timed read keeps it manual", () => {
  let q = Model.queueAction([], { type: "bar" });
  q = Model.queueAction(q, { type: "full", timed: true });
  assert.deepEqual(q, [{ type: "full" }]);
  q = Model.queueAction([], { type: "full", timed: true });
  q = Model.queueAction(q, { type: "bar" });
  assert.deepEqual(q, [{ type: "full" }]);
  q = Model.queueAction([], { type: "bar", timed: true });
  q = Model.queueAction(q, { type: "full", timed: true });
  assert.deepEqual(q, [{ type: "full", timed: true }]);
});

test("the key line names only keys that work in that state", () => {
  const states = ["enabled", "paused", "disabled", "offline", "failed", "unconfigured", "auth", "connecting"];
  const canControl = (s) => s === "enabled" || s === "paused" || s === "disabled";
  const holeOpen = (s) => s === "paused" || s === "disabled";
  for (const state of states) {
    const line = Model.keysLine(state, null);
    assert.ok(line.length > 0);
    for (const part of line.split(" · ")) {
      const key = part.split(" ")[0];
      if (key === "1–4") {
        assert.ok(canControl(state), `${state} offers 1–4`);
        for (const k of ["1", "2", "3", "4"]) assert.ok(Model.pauseSecondsForKey(k) > 0);
      } else if (key === "e") {
        assert.ok(holeOpen(state), `${state} offers e`);
      } else {
        assert.ok(["r", "o", "s"].includes(key), `${state} offers an unknown key ${key}`);
      }
    }
  }
  assert.match(Model.keysLine("enabled", null), /^1–4 pause/);
  assert.match(Model.keysLine("paused", null), /^e resume/);
  assert.match(Model.keysLine("disabled", null), /^e enable/);
  assert.equal(Model.keysLine("offline", { tr: (k) => k }), "keys.other");
});
