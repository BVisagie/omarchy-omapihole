// OmaPihole presentation model — pure functions only.
//
// Loaded two ways:
//   QML:  import "Model.js" as Model
//   Node: const Model = require("./Model.js")
//
// The helper owns SID, retries, and the canonical `state`. This file formats
// numbers, coerces shell.json strings, buckets the sparkline, and does the
// local countdown math so the bar never sits on 0:00.

var DEFAULT_PASSWORD_FILE = "~/.config/omapihole/password"
var REFRESH_MIN = 10
var REFRESH_MAX = 120
var DEFAULT_REFRESH = 20
var BAR_METRICS = ["percent", "rate", "queries"]
var RIGHT_CLICKS = ["dashboard", "pause"]
var QUICK_PAUSE_SECONDS = 300
var PAUSE_SECONDS = [30, 300, 900, 3600]
var ALLOW_CONFIRM_MS = 4000

// Text for people goes through `loc`, which the QML passes in:
//   loc.tr(key, english)  -> the plugin's catalog (Commons.Translations)
//   loc.num(value, places) -> Commons.I18n.formatNumber
// Without it every function answers in English, which the tests check.
function say(loc, key, english) {
    return loc && typeof loc.tr === "function" ? loc.tr(key, english) : english
}

// A string that counts: loc.tn picks the language's plural form; English
// has one and other.
function sayN(loc, key, count, one, other) {
    var english = Number(count) === 1 ? one : other
    return loc && typeof loc.tn === "function" ? loc.tn(key, count, english) : english
}

function num(loc, value, places) {
    if (loc && typeof loc.num === "function") return loc.num(value, places)
    var n = Number(value)
    if (!isFinite(n)) return String(value)
    return places === undefined ? String(n) : n.toFixed(places)
}

// "%1 blocked" with its arguments filled in; QML's arg() is not in Node.
function fill(template) {
    var args = arguments
    return String(template).replace(/%(\d)/g, function (m, i) {
        var k = Number(i)
        return k < args.length ? String(args[k]) : m
    })
}

function trim(value) {
    return String(value === null || value === undefined ? "" : value).replace(/^\s+|\s+$/g, "")
}

function clamp(value, lo, hi) {
    var n = Number(value)
    if (!isFinite(n)) return lo
    if (n < lo) return lo
    if (n > hi) return hi
    return n
}

function parseBool(value, fallback) {
    if (value === true || value === false) return value
    var s = trim(value).toLowerCase()
    if (s === "true" || s === "1" || s === "yes") return true
    if (s === "false" || s === "0" || s === "no") return false
    return fallback
}

function parseNumber(value, fallback) {
    if (typeof value === "number" && isFinite(value)) return value
    var s = trim(value)
    if (s === "") return fallback
    var n = Number(s)
    return isFinite(n) ? n : fallback
}

function apiOrigin(url) {
    var s = trim(url)
    if (!s) return ""
    s = s.replace(/\/+$/, "")
    var lower = s.toLowerCase()
    if (lower.length >= 6 && lower.substring(lower.length - 6) === "/admin")
        s = s.substring(0, s.length - 6).replace(/\/+$/, "")
    lower = s.toLowerCase()
    if (lower.length >= 4 && lower.substring(lower.length - 4) === "/api")
        s = s.substring(0, s.length - 4).replace(/\/+$/, "")
    return s
}

// A private IP literal is deliberately treated differently from a hostname:
// it is the usual configuration for a Pi-hole that is only reachable at home.
// Keep this parser small and URL-independent so it works in both QML and Node.
function isPrivateIPv4ApiOrigin(url) {
    var origin = apiOrigin(url)
    var match = origin.match(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/([0-9]+\.[0-9]+\.[0-9]+\.[0-9]+)(?::[0-9]+)?$/)
    if (!match) return false
    var octets = match[1].split(".")
    var values = []
    var i
    for (i = 0; i < octets.length; i++) {
        if (!/^[0-9]+$/.test(octets[i])) return false
        var value = Number(octets[i])
        if (!isFinite(value) || value < 0 || value > 255) return false
        values.push(value)
    }
    return values[0] === 10
        || (values[0] === 172 && values[1] >= 16 && values[1] <= 31)
        || (values[0] === 192 && values[1] === 168)
}

// Same shape the helper accepts for `allow`: plain DNS labels, no scheme,
// path, wildcard, or regex. The helper re-checks; this keeps junk out of argv.
function normalizeDomain(value) {
    var s = trim(value).toLowerCase().replace(/\.+$/, "")
    if (s.length < 1 || s.length > 253) return ""
    var labels = s.split(".")
    var i
    for (i = 0; i < labels.length; i++) {
        if (!/^[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?$/.test(labels[i])) return ""
    }
    return s
}

function passwordFile(value) {
    var s = trim(value)
    return s === "" ? DEFAULT_PASSWORD_FILE : s
}

// 0 turns timed polling off; anything else is held to 10-120 seconds.
function refreshSeconds(value) {
    var n = parseNumber(value, DEFAULT_REFRESH)
    if (n === 0) return 0
    return Math.round(clamp(n, REFRESH_MIN, REFRESH_MAX))
}

function barMetric(value) {
    var s = trim(value).toLowerCase()
    return BAR_METRICS.indexOf(s) >= 0 ? s : "percent"
}

function rightClick(value) {
    var s = trim(value).toLowerCase()
    return RIGHT_CLICKS.indexOf(s) >= 0 ? s : "dashboard"
}

// What a right click does: open the dashboard, or with rightClick "pause",
// pause for five minutes while blocking is on and resume while it is not.
function rightClickAction(snapshot, settings, nowSec) {
    if (coerceSettings(settings).rightClick !== "pause") return { type: "dashboard" }
    var s = displayState(snapshot, nowSec)
    if (s === "enabled") return { type: "pause", seconds: QUICK_PAUSE_SECONDS }
    if (s === "paused" || s === "disabled") return { type: "resume" }
    return { type: "dashboard" }
}

function coerceSettings(raw) {
    var src = raw && typeof raw === "object" ? raw : {}
    return {
        url: apiOrigin(src.url),
        dashboardUrl: trim(src.dashboardUrl),
        passwordFile: passwordFile(src.passwordFile),
        allowInsecure: parseBool(src.allowInsecure, false),
        refreshSeconds: refreshSeconds(src.refreshSeconds),
        barMetric: barMetric(src.barMetric),
        caFile: trim(src.caFile),
        rightClick: rightClick(src.rightClick)
    }
}

function hostLabel(url) {
    var s = apiOrigin(url)
    if (!s) return ""
    var withoutScheme = s.replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//, "")
    var host = withoutScheme.split("/")[0]
    return host || s
}

// Only an http(s) URL with a host and no user name or password reaches the
// browser: anything else could be read as a browser option, or put a
// password on its command line.
var WEB_URL_RE = /^https?:\/\/[^\/?#\s@]+([\/?#][^\s]*)?$/i

function dashboardUrl(settings, page) {
    var cfg = coerceSettings(settings)
    var base = cfg.dashboardUrl || (cfg.url ? cfg.url + "/admin/" : "")
    if (!WEB_URL_RE.test(base)) return ""
    if (!page) return base
    return base.replace(/\/*$/, "/") + page
}

function compactNumber(value, loc) {
    var n = Number(value)
    if (!isFinite(n)) return "—"
    var sign = n < 0 ? "-" : ""
    n = Math.abs(n)
    if (n < 1000) return sign + num(loc, Math.round(n))
    var units = ["", "k", "M", "B", "T"]
    var unit = 0
    var v = n
    while (v >= 1000 && unit < units.length - 1) {
        v /= 1000
        unit++
    }
    var digits = v >= 100 ? 0 : (v >= 10 ? 1 : 2)
    // Trim trailing zeros before localizing, so it works for any separator.
    var trimmed = Number(v.toFixed(digits))
    var places = String(trimmed).indexOf(".") >= 0 ? String(trimmed).split(".")[1].length : 0
    return sign + num(loc, trimmed, places) + units[unit]
}

function formatPercent(value, decimals, loc) {
    var n = Number(value)
    if (!isFinite(n)) return "—"
    var places = decimals === undefined ? 1 : decimals
    return num(loc, n, places) + "%"
}

function formatBarPercent(value, loc) {
    var n = Number(value)
    if (!isFinite(n)) return "—"
    return num(loc, Math.round(n)) + "%"
}

function formatRate(frequency, loc) {
    var n = Number(frequency)
    if (!isFinite(n)) return "—"
    var perMin = n * 60
    if (perMin >= 10) return num(loc, Math.round(perMin)) + "/m"
    var rounded = Number(perMin.toFixed(1))
    return num(loc, rounded, rounded % 1 === 0 ? 0 : 1) + "/m"
}

// "just now", "42s ago", "5m ago", "3h ago", "2d ago" for the freshness line.
function formatAge(seconds, loc) {
    var s = Math.floor(Number(seconds))
    if (!isFinite(s)) return ""
    if (s < 5) return say(loc, "age.now", "just now")
    if (s < 60) return fill(say(loc, "age.seconds", "%1s ago"), num(loc, s))
    if (s < 3600) return fill(say(loc, "age.minutes", "%1m ago"), num(loc, Math.floor(s / 60)))
    if (s < 86400) return fill(say(loc, "age.hours", "%1h ago"), num(loc, Math.floor(s / 3600)))
    return fill(say(loc, "age.days", "%1d ago"), num(loc, Math.floor(s / 86400)))
}

// Helper errors are terse lowercase fragments; the panel shows them as text.
function sentence(text) {
    var s = trim(text)
    if (!s) return ""
    return s.charAt(0).toUpperCase() + s.substring(1)
}

function formatCountdown(seconds, loc) {
    var s = Math.floor(Number(seconds))
    if (!isFinite(s) || s < 0) s = 0
    var m = Math.floor(s / 60)
    var r = s % 60
    return num(loc, m) + ":" + num(loc, Math.floor(r / 10)) + num(loc, r % 10)
}

function remainingSeconds(snapshot, nowSec) {
    if (!snapshot) return null
    var timer = snapshot.timer
    if (timer === null || timer === undefined) return null
    var t = Number(timer)
    var fetched = Number(snapshot.fetched_at)
    if (!isFinite(t) || !isFinite(fetched)) return null
    return t - (Number(nowSec) - fetched)
}

function canonicalState(snapshot) {
    if (!snapshot || typeof snapshot !== "object") return "unconfigured"
    var s = String(snapshot.state || "")
    if (s === "unconfigured" || s === "enabled" || s === "paused" || s === "disabled"
        || s === "offline" || s === "auth" || s === "failed" || s === "connecting")
        return s
    return "failed"
}

// Local clock overlay: a paused timer that has reached 0 is shown as enabled
// (last snapshot %) until the immediate re-poll returns. Not a new enum.
function displayState(snapshot, nowSec) {
    var s = canonicalState(snapshot)
    if (s !== "paused") return s
    var rem = remainingSeconds(snapshot, nowSec)
    if (rem !== null && rem <= 0) return "enabled"
    return "paused"
}

function isAway(snapshot, origin) {
    return canonicalState(snapshot) === "offline" && isPrivateIPv4ApiOrigin(origin)
}

function barLabel(snapshot, settings, nowSec, loc) {
    var s = displayState(snapshot, nowSec)
    if (s === "unconfigured") return ""
    if (s === "auth") return say(loc, "bar.auth", "auth")
    // Away from home is expected, not an alarm: the muted mark says enough.
    if (isAway(snapshot, coerceSettings(settings).url)) return ""
    if (s === "offline" || s === "failed" || s === "connecting") return "—"
    if (s === "disabled") return say(loc, "bar.off", "off")
    if (s === "paused") {
        var rem = remainingSeconds(snapshot, nowSec)
        return formatCountdown(Math.max(0, rem || 0), loc)
    }
    var metric = coerceSettings(settings).barMetric
    var queries = snapshot && snapshot.queries ? snapshot.queries : null
    if (!queries) return "—"
    if (metric === "rate") return formatRate(queries.frequency, loc)
    if (metric === "queries") return compactNumber(queries.total, loc)
    return formatBarPercent(queries.percent_blocked, loc)
}

function barColorRole(snapshot, nowSec) {
    var s = displayState(snapshot, nowSec)
    if (s === "paused" || s === "disabled") return "urgent"
    if (s === "enabled") return "foreground"
    return "muted"
}

function headerStatus(snapshot, nowSec, origin, loc) {
    var s = displayState(snapshot, nowSec)
    if (s === "enabled") return say(loc, "status.enabled", "Blocking on")
    if (s === "paused") return say(loc, "status.paused", "Paused")
    if (s === "disabled") return say(loc, "status.disabled", "Blocking off")
    if (s === "auth") return say(loc, "status.auth", "Auth failed")
    if (s === "offline")
        return isPrivateIPv4ApiOrigin(origin)
            ? say(loc, "status.away", "Away from home")
            : say(loc, "status.offline", "Offline")
    if (s === "failed") return say(loc, "status.failed", "Failed")
    if (s === "connecting") return say(loc, "status.connecting", "Connecting…")
    return say(loc, "status.unconfigured", "Not configured")
}

function tooltipText(snapshot, settings, nowSec, loc) {
    var s = canonicalState(snapshot)
    var cfg = coerceSettings(settings)
    if (s === "unconfigured")
        return say(loc, "tooltip.unconfigured", "OmaPihole: not configured. Click to set up.")
    if (isAway(snapshot, cfg.url))
        return say(loc, "tooltip.away", "Home Pi-hole is not reachable from this network")
    if (snapshot && snapshot.error && (s === "offline" || s === "auth" || s === "failed"))
        return sentence(snapshot.error)
    var host = hostLabel(cfg.url)
    var queries = snapshot && snapshot.queries ? snapshot.queries : null
    var lines = []
    if (host) lines.push(host)
    if (queries) {
        lines.push(fill(say(loc, "tooltip.queries", "%1 queries (24h)"), compactNumber(queries.total, loc)))
        lines.push(fill(say(loc, "tooltip.blocked", "%1 blocked (24h)"), compactNumber(queries.blocked, loc)))
    }
    var recent = snapshot && snapshot.recent_blocked ? snapshot.recent_blocked : []
    if (recent && recent.length > 0) lines.push(fill(say(loc, "tooltip.last", "last %1"), String(recent[0])))
    var shown = displayState(snapshot, nowSec)
    if (shown === "paused") {
        var rem = remainingSeconds(snapshot, nowSec)
        lines.push(fill(say(loc, "tooltip.resumes", "resumes in %1"), formatCountdown(Math.max(0, rem || 0), loc)))
    }
    if (shown === "disabled") lines.push(say(loc, "tooltip.off", "blocking off"))
    return lines.join("\n")
}

// The notice after Allow. The helper sends a code so the words can be
// translated; its own message stays as the English diagnostic.
function allowNotice(action, loc) {
    if (!action) return ""
    var domain = String(action.domain || "")
    if (action.code === "allowed") return fill(say(loc, "notice.allowed", "Allowed %1"), domain)
    if (action.code === "already") return fill(say(loc, "notice.alreadyAllowed", "%1 is already allowed"), domain)
    if (action.code === "failed")
        return fill(say(loc, "notice.allowFailed", "Could not allow %1: %2"), domain, String(action.message || ""))
    return sentence(action.message)
}

function bucketHistory(history) {
    var rows = Array.isArray(history) ? history : []
    var bars = []
    var i
    for (i = 0; i < rows.length; i += 3) {
        var total = 0
        var blocked = 0
        var j
        for (j = 0; j < 3 && i + j < rows.length; j++) {
            var row = rows[i + j] || {}
            var t = Number(row.total)
            var b = Number(row.blocked)
            if (isFinite(t)) total += t
            if (isFinite(b)) blocked += b
        }
        bars.push({ total: total, blocked: blocked })
    }
    return bars
}

// "Pi-hole update available: Core v6.5 → v6.6", or "" when up to date or
// unknown. The helper only reports pairs it could compare.
function updateLine(snapshot, loc) {
    var rows = snapshot && Array.isArray(snapshot.updates) ? snapshot.updates : []
    var parts = []
    for (var i = 0; i < rows.length && i < 4; i++) {
        var r = rows[i] || {}
        if (!r.name || !r.local || !r.remote) continue
        parts.push(fill(say(loc, "update.part", "%1 %2 → %3"), r.name, r.local, r.remote))
    }
    if (parts.length === 0) return ""
    return fill(say(loc, "update.available", "Pi-hole update available: %1"), parts.join(", "))
}

function warningsLine(snapshot, loc) {
    var n = snapshot ? Number(snapshot.warnings) : 0
    if (!isFinite(n) || n < 1) return ""
    return fill(sayN(loc, "warnings.count", n, "%1 Pi-hole warning", "%1 Pi-hole warnings"), num(loc, n))
}

// Whose blocks the panel lists: this computer's when the Pi-hole had any.
function blockedHeading(snapshot, loc) {
    return snapshot && snapshot.recent_scope === "here"
        ? say(loc, "panel.blockedHere", "blocked on this computer · click to copy")
        : say(loc, "panel.blockedNetwork", "blocked on the network · click to copy")
}

function recentBlocked(snapshot) {
    var rows = snapshot && snapshot.recent_blocked ? snapshot.recent_blocked : []
    if (!Array.isArray(rows)) return []
    var out = []
    var i
    for (i = 0; i < rows.length && out.length < 3; i++) {
        var s = trim(rows[i])
        if (s) out.push(s)
    }
    return out
}

function unconfiguredSnapshot() {
    return {
        ok: false,
        state: "unconfigured",
        error: null,
        blocking: false,
        timer: null,
        queries: null,
        gravity: null,
        history: null,
        recent_blocked: [],
        fetched_at: 0
    }
}

// Everything a result depends on: which Pi-hole, how it is trusted, and
// with which password. A result for another key belongs to other settings.
function connectionKey(env) {
    var e = env || {}
    return JSON.stringify([String(e.OMAPIHOLE_URL || ""), String(e.OMAPIHOLE_ALLOW_INSECURE || "0"),
        String(e.OMAPIHOLE_CA_FILE || ""), String(e.OMAPIHOLE_PASSWORD_FILE || "")])
}

// What the widget shows right after the settings change: nothing from the
// previous connection, until the first answer under the new one.
function connectingSnapshot(key) {
    var snap = unconfiguredSnapshot()
    snap.state = "connecting"
    snap.key = key
    return snap
}

function parseHelperJson(raw) {
    var s = trim(raw)
    if (!s) return null
    try {
        var data = JSON.parse(s)
        if (!data || typeof data !== "object") return null
        if (typeof data.state !== "string") return null
        return data
    } catch (e) {
        return null
    }
}

function mergeSnapshot(previous, incoming) {
    if (!incoming) return previous || unconfiguredSnapshot()
    var state = canonicalState(incoming)
    if (state === "unconfigured") return incoming
    var keep = state === "offline" || state === "auth" || state === "failed"
    if (!keep || !previous || canonicalState(previous) === "unconfigured") return incoming
    // Never carry another connection's numbers forward.
    if (previous.key !== incoming.key) return incoming
    var merged = {}
    var key
    for (key in previous) merged[key] = previous[key]
    merged.ok = incoming.ok === true
    merged.state = incoming.state
    merged.error = incoming.error
    merged.fetched_at = incoming.fetched_at
    if (incoming.origin !== undefined) merged.origin = incoming.origin
    // Keep when the numbers were actually fetched, so the panel can say how
    // old the last-known data is.
    merged.data_at = previous.data_at !== undefined ? previous.data_at : previous.fetched_at
    merged.stale = true
    if (incoming.blocking !== undefined) merged.blocking = incoming.blocking
    if (incoming.timer !== undefined) merged.timer = incoming.timer
    return merged
}

// A bar poll (`status --bar`) does not fetch history or recent blocks. Carry
// the previous ones forward so the open panel does not lose its sparkline
// and list between full refreshes.
function applySuccessfulSnapshot(incoming, previous) {
    if (!incoming) return unconfiguredSnapshot()
    var copy = {}
    var key
    for (key in incoming) copy[key] = incoming[key]
    copy.stale = false
    copy.data_at = incoming.fetched_at
    var prior = previous && canonicalState(previous) !== "unconfigured" ? previous : null
    // Never carry another connection's history or blocked domains forward.
    if (prior && (prior.origin !== copy.origin || prior.key !== copy.key)) prior = null
    if (prior && (copy.history === null || copy.history === undefined)) {
        copy.history = prior.history === undefined ? null : prior.history
        if (copy.updates === null || copy.updates === undefined)
            copy.updates = prior.updates === undefined ? null : prior.updates
        if (copy.warnings === null || copy.warnings === undefined)
            copy.warnings = prior.warnings === undefined ? null : prior.warnings
        if (!copy.recent_blocked || copy.recent_blocked.length === 0) {
            copy.recent_blocked = prior.recent_blocked || []
            copy.recent_scope = prior.recent_scope === undefined ? null : prior.recent_scope
        }
    }
    return copy
}

function dataAge(snapshot, nowSec) {
    if (!snapshot) return null
    var at = Number(snapshot.data_at !== undefined ? snapshot.data_at : snapshot.fetched_at)
    if (!isFinite(at) || at <= 0) return null
    return Math.max(0, Number(nowSec) - at)
}

// Fold one helper result into the snapshot. `requestKey` is the connection
// key the request was started under; a response for settings that are no
// longer in force is discarded, so a slow request to the old host, or one
// made with other TLS settings, cannot repaint the widget under the new ones.
function applyHelperResult(previous, incoming, requestKey, currentKey, origin) {
    if (!incoming || requestKey !== currentKey) return previous
    var tagged = {}
    var key
    for (key in incoming) tagged[key] = incoming[key]
    tagged.origin = origin
    tagged.key = requestKey
    if (tagged.ok === true) return applySuccessfulSnapshot(tagged, previous)
    return mergeSnapshot(previous, tagged)
}

var READ_ACTIONS = { bar: 1, full: 2 }

function isWriteAction(action) {
    return !!action && !READ_ACTIONS[action.type]
}

// Actions of the same kind where only the latest one matters.
// Writes bound to different hosts are independent.
function supersedes(a, b) {
    var blocking = { pause: 1, resume: 1 }
    if (a.type === "ping" && b.type === "ping") return true
    if (boundOrigin(a) !== boundOrigin(b)) return false
    if (blocking[a.type] && blocking[b.type]) return true
    return a.type === "allow" && b.type === "allow" && a.domain === b.domain
}

function boundOrigin(action) {
    return action.boundEnv ? String(action.boundEnv.OMAPIHOLE_URL || "") : ""
}

// Writes waiting behind a slow helper: at most this many, for at most this
// long. A write past either limit is refused or dropped, with a notice.
var MAX_QUEUED_WRITES = 8
var WRITE_EXPIRY_MS = 60000

function isPiholeWrite(action) {
    return !!action && (action.type === "pause" || action.type === "resume" || action.type === "allow")
}

function reuseSessionOnly(action) {
    return isPiholeWrite(action) && action.queued === true
}

// The queue without writes asked for more than WRITE_EXPIRY_MS ago.
function dropExpired(queue, nowMs) {
    var out = []
    var list = Array.isArray(queue) ? queue : []
    for (var i = 0; i < list.length; i++) {
        var a = list[i]
        if (isPiholeWrite(a) && typeof a.at === "number" && nowMs - a.at > WRITE_EXPIRY_MS) continue
        out.push(a)
    }
    return out
}

// The helper runs one action at a time; the rest wait here, in order.
// Pause/resume and ping are latest-intent, so a new one replaces a waiting
// one of its kind. Allows are independent and all run (a repeat of the same
// domain is dropped). At most one read waits, after the writes, and the
// fuller read wins. Returns a new array.
function queueAction(queue, incoming) {
    var writes = []
    var read = null
    var list = Array.isArray(queue) ? queue : []
    var i
    for (i = 0; i < list.length; i++) {
        if (!list[i]) continue
        if (isWriteAction(list[i])) writes.push(list[i])
        else read = list[i]
    }
    if (incoming) {
        if (isWriteAction(incoming)) {
            var kept = []
            for (i = 0; i < writes.length; i++) {
                if (!supersedes(incoming, writes[i])) kept.push(writes[i])
            }
            // Full: the new write is refused (the caller sees it missing).
            if (kept.length >= MAX_QUEUED_WRITES) return list.slice()
            kept.push(incoming)
            writes = kept
        } else if (!read || READ_ACTIONS[incoming.type] >= READ_ACTIONS[read.type]) {
            // A manual refresh merged with a timed one stays manual, so the
            // 429 backoff never swallows what the user asked for.
            read = read && read.timed !== true && incoming.timed === true ? { type: incoming.type } : incoming
        } else if (read.timed === true && incoming.timed !== true) {
            read = { type: read.type }
        }
    }
    return read ? writes.concat([read]) : writes
}

function isStale(snapshot) {
    return !!(snapshot && snapshot.stale)
}

// Seconds to wait after a rate-limited answer: 60, 120, then 300 at most.
var BACKOFF_STEPS = [60, 120, 300]

function nextBackoff(previousSeconds) {
    var prev = Number(previousSeconds) || 0
    for (var i = 0; i < BACKOFF_STEPS.length; i++) {
        if (BACKOFF_STEPS[i] > prev) return BACKOFF_STEPS[i]
    }
    return BACKOFF_STEPS[BACKOFF_STEPS.length - 1]
}

function shouldPollZero(snapshot, nowSec, alreadyPolled) {
    if (alreadyPolled) return false
    if (canonicalState(snapshot) !== "paused") return false
    var rem = remainingSeconds(snapshot, nowSec)
    return rem !== null && rem <= 0
}

// The panel's footer: the keys that work in this state, main action first.
// Whole lines, so a translation can order them as its language needs.
function keysLine(shownState, loc) {
    if (shownState === "enabled")
        return say(loc, "keys.enabled", "1–4 pause · r refresh · o dashboard · s settings")
    if (shownState === "paused")
        return say(loc, "keys.paused", "e resume · r refresh · o dashboard · s settings")
    if (shownState === "disabled")
        return say(loc, "keys.disabled", "e enable · r refresh · o dashboard · s settings")
    return say(loc, "keys.other", "r refresh · o dashboard · s settings")
}

// Keys 1–4 pick PAUSE_SECONDS in order.
function pauseSecondsForKey(text) {
    var i = ["1", "2", "3", "4"].indexOf(text)
    return i >= 0 && i < PAUSE_SECONDS.length ? PAUSE_SECONDS[i] : 0
}

if (typeof module !== "undefined") {
    module.exports = {
        DEFAULT_PASSWORD_FILE: DEFAULT_PASSWORD_FILE,
        REFRESH_MIN: REFRESH_MIN,
        REFRESH_MAX: REFRESH_MAX,
        PAUSE_SECONDS: PAUSE_SECONDS,
        ALLOW_CONFIRM_MS: ALLOW_CONFIRM_MS,
        MAX_QUEUED_WRITES: MAX_QUEUED_WRITES,
        WRITE_EXPIRY_MS: WRITE_EXPIRY_MS,
        connectionKey: connectionKey,
        connectingSnapshot: connectingSnapshot,
        dropExpired: dropExpired,
        normalizeDomain: normalizeDomain,
        formatAge: formatAge,
        sentence: sentence,
        isAway: isAway,
        dataAge: dataAge,
        isWriteAction: isWriteAction,
        reuseSessionOnly: reuseSessionOnly,
        queueAction: queueAction,
        applyHelperResult: applyHelperResult,
        trim: trim,
        clamp: clamp,
        parseBool: parseBool,
        parseNumber: parseNumber,
        apiOrigin: apiOrigin,
        isPrivateIPv4ApiOrigin: isPrivateIPv4ApiOrigin,
        passwordFile: passwordFile,
        refreshSeconds: refreshSeconds,
        barMetric: barMetric,
        coerceSettings: coerceSettings,
        rightClickAction: rightClickAction,
        hostLabel: hostLabel,
        dashboardUrl: dashboardUrl,
        compactNumber: compactNumber,
        formatPercent: formatPercent,
        formatBarPercent: formatBarPercent,
        formatRate: formatRate,
        formatCountdown: formatCountdown,
        remainingSeconds: remainingSeconds,
        canonicalState: canonicalState,
        displayState: displayState,
        barLabel: barLabel,
        barColorRole: barColorRole,
        headerStatus: headerStatus,
        tooltipText: tooltipText,
        allowNotice: allowNotice,
        fill: fill,
        bucketHistory: bucketHistory,
        recentBlocked: recentBlocked,
        blockedHeading: blockedHeading,
        updateLine: updateLine,
        warningsLine: warningsLine,
        unconfiguredSnapshot: unconfiguredSnapshot,
        parseHelperJson: parseHelperJson,
        mergeSnapshot: mergeSnapshot,
        applySuccessfulSnapshot: applySuccessfulSnapshot,
        isStale: isStale,
        shouldPollZero: shouldPollZero,
        nextBackoff: nextBackoff,
        pauseSecondsForKey: pauseSecondsForKey,
        keysLine: keysLine
    }
}
