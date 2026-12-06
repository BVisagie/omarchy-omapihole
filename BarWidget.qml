import QtQuick
import Quickshell
import Quickshell.Io
import qs.Commons
import qs.Commons as Commons
import qs.Ui
import "Model.js" as Model

// OmaPihole bar slot. Owns the helper process, the poll loop, and the live
// pause countdown. Panel.qml is presentation on top of this snapshot.
BarWidget {
    id: root
    moduleName: "bvisagie.omapihole"

    function localPath(rel) {
        return decodeURIComponent(String(Qt.resolvedUrl(rel)).replace(/^file:\/\//, ""))
    }

    readonly property string helperPath: localPath("scripts/omapihole")

    // The plugin's own strings, following Setup > Language live.
    readonly property QtObject strings: Commons.Translations { directory: Qt.resolvedUrl("i18n") }
    function tr(key, english) { return root.strings.t(key, english) }
    // What Model.js takes to word and number things in the current language.
    readonly property var loc: ({
        tr: function (key, english) { return root.strings.t(key, english) },
        tn: function (key, count, english) { return root.strings.tn(key, count, english) },
        num: function (value, places) { return Commons.I18n.formatNumber(value, places) }
    })
    readonly property var coerced: Model.coerceSettings(root.settings)
    readonly property string apiOrigin: coerced.url
    readonly property string passwordFile: coerced.passwordFile
    readonly property bool allowInsecure: coerced.allowInsecure
    readonly property string caFile: coerced.caFile
    readonly property int refreshSeconds: coerced.refreshSeconds
    readonly property string dashboardTarget: Model.dashboardUrl(root.settings)
    readonly property string hostName: Model.hostLabel(apiOrigin)
    // Which Pi-hole, how it is trusted, with which password. A result or a
    // confirmation under another key belongs to other settings.
    readonly property string connectionKey: Model.connectionKey(helperEnv(null))

    property var snapshot: Model.unconfiguredSnapshot()
    property double nowSec: Date.now() / 1000
    property var pendingActions: []
    property string inFlight: ""
    // The settings the running request was started under; see applyHelperResult.
    property string inFlightOrigin: ""
    property string inFlightKey: ""
    property int runSeq: 0
    property bool runFinished: true
    property bool helperStarted: false
    property bool helperAnswered: false
    property string helperFailure: ""
    // The watchdog stopped the running helper.
    property bool helperTimedOut: false
    property int pingSeq: 0
    property bool zeroPollSent: false
    property var lastPing: null
    property bool pinging: false
    // Short-lived feedback for one-shot actions (copy, allow) shown in the panel.
    property var notice: null
    // After a 429, timed polls wait until backoffUntil; manual refreshes don't.
    property int backoffSeconds: 0
    property double backoffUntil: 0

    function timedPollAllowed() {
        return Date.now() / 1000 >= backoffUntil
    }

    readonly property string shownState: Model.displayState(snapshot, nowSec)
    readonly property string pillLabel: Model.barLabel(snapshot, root.settings, nowSec, root.loc)
    // The mark's knob sits right only while blocking is known to be on.
    // Paused/off slide it left (urgent); every "don't know" state is muted
    // and also left, since nothing is vouching for the hole.
    readonly property bool markOn: shownState === "enabled"
    readonly property string colorRole: Model.barColorRole(snapshot, nowSec)
    readonly property color pillColor: {
        if (colorRole === "urgent") return root.bar ? root.bar.urgent : Commons.Color.urgent
        if (colorRole === "muted") return Commons.Color.muted
        return root.bar ? root.bar.barForeground : Commons.Color.foreground
    }
    readonly property string tooltipBody: Model.tooltipText(snapshot, root.settings, nowSec, root.loc)
    readonly property bool stale: Model.isStale(snapshot)
    readonly property bool helperBusy: helperProc.running
    readonly property bool configured: apiOrigin !== ""

    function injectPanel() {
        var target = panelLoader.item
        if (!target) return
        if ("bar" in target) target.bar = root.bar
        if ("settings" in target) target.settings = root.settings
        if ("anchorItem" in target) target.anchorItem = button
        if ("hostWidget" in target) target.hostWidget = root
    }

    readonly property bool opened: panelLoader.item ? panelLoader.item.opened === true : false
    readonly property bool popoutSwitchClosing: panelLoader.item ? panelLoader.item.popoutSwitchClosing === true : false

    // Bar.panelIndicatorExtent reads these so the open-panel mark tracks the
    // painted mark + label instead of a fraction of the slot.
    readonly property real openPanelIndicatorWidth: pill.implicitWidth
    readonly property real openPanelIndicatorHeight: pill.implicitHeight

    function open() {
        if (panelLoader.item && panelLoader.item.openFromHotkey) panelLoader.item.openFromHotkey()
        else if (panelLoader.item) panelLoader.item.open()
    }

    function close() {
        if (panelLoader.item && panelLoader.item.close) panelLoader.item.close()
    }

    function closeForPopoutSwitch() {
        if (panelLoader.item) panelLoader.item.closeForPopoutSwitch()
    }

    function togglePanel() {
        if (panelLoader.item && panelLoader.item.toggle) panelLoader.item.toggle()
    }

    function refresh() {
        enqueue({ type: configured ? "bar" : "idle" })
    }

    function refreshFull() {
        if (!configured) return
        enqueue({ type: "full" })
    }

    function pause(seconds) {
        if (!configured) return
        enqueue({ type: "pause", seconds: seconds, boundEnv: helperEnv(null) })
    }

    function resume() {
        if (!configured) return
        enqueue({ type: "resume", boundEnv: helperEnv(null) })
    }

    // `key` is the connection the user confirmed under; if the settings
    // changed since, the allow is not sent anywhere.
    function allow(domain, key) {
        var clean = Model.normalizeDomain(domain)
        if (!configured || !clean || key !== connectionKey) return
        enqueue({ type: "allow", domain: clean, boundEnv: helperEnv(null) })
    }

    function copyText(text) {
        var s = Model.trim(text)
        if (!s || copyProc.running) return
        // On stdin: wl-copy stays running as the clipboard owner, and its
        // arguments are readable by every local user.
        copyProc.pending = s
        copyProc.running = true
        flash(Model.fill(tr("notice.copied", "Copied %1"), s), true)
    }

    function flash(text, ok) {
        notice = { text: Model.sentence(text), ok: ok !== false }
        noticeTimer.restart()
    }

    // A bar surface exists per monitor, so this widget can run several times.
    // Only the first instance polls; every result is handed to the others so
    // the bars agree and the Pi-hole is not polled once per monitor.
    function peers() {
        if (!root.bar) return []
        var items = root.bar.moduleWidgets(root.moduleName) || []
        var out = []
        for (var i = 0; i < items.length; i++) {
            if (items[i] && items[i] !== root) out.push(items[i])
        }
        return out
    }

    function isPrimary() {
        if (!root.bar) return true
        var items = root.bar.moduleWidgets(root.moduleName) || []
        if (items.length === 0 || items.indexOf(root) < 0) return true
        return items[0] === root
    }

    function shareSnapshot() {
        var others = peers()
        for (var i = 0; i < others.length; i++) {
            if (typeof others[i].adoptSnapshot === "function")
                others[i].adoptSnapshot(root.snapshot, { seconds: root.backoffSeconds, until: root.backoffUntil })
        }
    }

    // Peers on other monitors take the snapshot and the 429 backoff, so an
    // open panel elsewhere does not keep polling into the limit.
    function adoptSnapshot(next, backoff) {
        // A peer may still be finishing a request under the previous settings.
        if (!next || !configured || next.key !== connectionKey) return
        snapshot = next
        zeroPollSent = false
        if (backoff) {
            backoffSeconds = backoff.seconds
            backoffUntil = backoff.until
        }
    }

    // Returns the test's id: lastPing carries it, so a result is matched to
    // the test that asked for it.
    function pingWith(fields) {
        pingSeq += 1
        pinging = true
        lastPing = null
        enqueue({ type: "ping", env: fields || {}, id: pingSeq })
        return pingSeq
    }

    function rightClicked() {
        var action = Model.rightClickAction(root.snapshot, root.settings, Date.now() / 1000)
        if (action.type === "pause") root.pause(action.seconds)
        else if (action.type === "resume") root.resume()
        else root.openDashboard()
    }

    function openDashboard(page) {
        var url = page ? Model.dashboardUrl(root.settings, page) : dashboardTarget
        if (!url) return
        Util.execArgv(["omarchy-launch-browser", url])
    }

    // One write of the whole entry: updateEntryInline replaces it, so the
    // fields the setup form does not edit (barMetric, ...) are carried over.
    function persistSetup(fields) {
        if (!fields || !root.bar || !root.bar.shell
            || typeof root.bar.shell.updateEntryInline !== "function") return
        var entry = {}
        var key
        var current = root.settings || {}
        for (key in current) entry[key] = current[key]
        if (fields.url !== undefined) entry.url = Model.apiOrigin(fields.url)
        if (fields.passwordFile !== undefined) entry.passwordFile = String(fields.passwordFile)
        if (fields.dashboardUrl !== undefined) entry.dashboardUrl = String(fields.dashboardUrl)
        if (fields.allowInsecure !== undefined) entry.allowInsecure = fields.allowInsecure === true
        if (fields.caFile !== undefined) entry.caFile = Model.trim(fields.caFile)
        if (fields.refreshSeconds !== undefined) entry.refreshSeconds = Model.refreshSeconds(fields.refreshSeconds)
        root.bar.shell.updateEntryInline(root.moduleName, entry)
    }

    function helperEnv(action) {
        var src = action && action.env ? action.env : {}
        var url = src.url !== undefined ? Model.apiOrigin(src.url) : apiOrigin
        var file = src.passwordFile !== undefined ? Model.passwordFile(src.passwordFile) : passwordFile
        var insecure = src.allowInsecure !== undefined ? Model.parseBool(src.allowInsecure, false) : allowInsecure
        var ca = src.caFile !== undefined ? Model.trim(src.caFile) : caFile
        return {
            "OMAPIHOLE_URL": url,
            "OMAPIHOLE_PASSWORD_FILE": file,
            "OMAPIHOLE_ALLOW_INSECURE": insecure ? "1" : "0",
            "OMAPIHOLE_CA_FILE": ca
        }
    }

    function enqueue(action) {
        if (!action || action.type === "idle") {
            snapshot = Model.unconfiguredSnapshot()
            return
        }
        if (!configured && action.type !== "ping") {
            snapshot = Model.unconfiguredSnapshot()
            return
        }
        if (helperProc.running || inFlight !== "") {
            if (Model.isWriteAction(action) && action.at === undefined) action.at = Date.now()
            var next = Model.queueAction(pendingActions, action)
            if (Model.isWriteAction(action) && next.indexOf(action) < 0) {
                if (action.type === "ping") pinging = false
                flash(tr("notice.queueFull", "Too many actions are waiting. Try again in a moment."), false)
                return
            }
            if (next.indexOf(action) >= 0) action.queued = true
            pendingActions = next
            return
        }
        startAction(action)
    }

    function startAction(action) {
        var argv = [helperPath]
        if (action.type === "bar") argv = [helperPath, "status", "--bar"]
        else if (action.type === "full") argv = [helperPath, "status"]
        else if (action.type === "pause") argv = [helperPath, "pause", String(action.seconds)]
        else if (action.type === "resume") argv = [helperPath, "resume"]
        else if (action.type === "allow") argv = [helperPath, "allow"]
        else if (action.type === "ping") argv = [helperPath, "ping"]
        else return
        // A write runs against the settings in force when it was asked for,
        // even if another host was saved while it waited in the queue.
        var bound = action.boundEnv || helperEnv(action)
        var env = {}
        for (var k in bound) env[k] = bound[k]
        // Always set, so an inherited value never decides it.
        env.OMAPIHOLE_REUSE_ONLY = Model.reuseSessionOnly(action) ? "1" : ""
        // The domain goes in the environment: argv is readable by every
        // local user.
        if (action.type === "allow") env.OMAPIHOLE_DOMAIN = String(action.domain)
        inFlight = action.type
        inFlightOrigin = env.OMAPIHOLE_URL
        inFlightKey = Model.connectionKey(env)
        inFlightPing = action.type === "ping" ? action.id : 0
        helperTimedOut = false
        runSeq += 1
        runFinished = false
        helperStarted = false
        helperAnswered = false
        helperFailure = ""
        helperProc.command = argv
        helperProc.environment = env
        // The helper's own deadline, plus 5 s.
        watchdog.interval = (action.type === "bar" ? 12000 : 20000) + 5000
        watchdog.restart()
        helperProc.running = true
    }

    property int inFlightPing: 0

    function applyHelperOutput(raw) {
        helperAnswered = true
        var incoming = Model.parseHelperJson(raw)
        var missing = helperFailure || (helperTimedOut ? "helper timed out" : "malformed helper output")
        // A ping tests draft settings, possibly for another host. It reports
        // to the setup form only and must not repaint the live widget.
        if (inFlight === "ping") {
            lastPing = incoming
                ? { ok: incoming.ok === true, error: incoming.error, state: incoming.state, id: inFlightPing }
                : { ok: false, error: missing, state: "failed", id: inFlightPing }
            pinging = false
            return
        }
        // Made under settings no longer in force: no backoff, notice or
        // repaint from it.
        if (inFlightKey !== connectionKey) return
        var result = incoming || {
            ok: false,
            state: "failed",
            error: missing,
            fetched_at: Date.now() / 1000
        }
        if (result.refused === "session") {
            flash(result.sent === true
                ? tr("notice.sessionEndedAfterWrite", "Done, but the Pi-hole session ended before the new status was read.")
                : tr("notice.sessionEnded", "Not sent: the Pi-hole session ended while it waited. Try again."), false)
            return
        }
        if (result.rate_limited === true) {
            backoffSeconds = Model.nextBackoff(backoffSeconds)
            backoffUntil = Date.now() / 1000 + backoffSeconds
        } else if (result.ok === true) {
            backoffSeconds = 0
            backoffUntil = 0
        }
        if (inFlight === "allow") {
            if (result.action) flash(Model.allowNotice(result.action, root.loc), result.action.ok === true)
            else if (result.error) flash(result.error, false)
        }
        var next = Model.applyHelperResult(snapshot, result, inFlightKey, connectionKey, inFlightOrigin)
        if (next === snapshot) return
        snapshot = next
        if (result.ok === true) zeroPollSent = false
        shareSnapshot()
        if ((inFlight === "pause" || inFlight === "resume") && opened && result.ok === true)
            pendingActions = Model.queueAction(pendingActions, { type: "full" })
    }

    function drainQueue(seq) {
        if (seq !== runSeq || !runFinished) return
        var queue = Model.dropExpired(pendingActions, Date.now())
        if (queue.length < pendingActions.length)
            flash(tr("notice.expired", "An action waited too long and was dropped."), false)
        // A timed poll queued before a 429 answer waits out the backoff too.
        while (queue.length > 0 && queue[0].timed === true && !timedPollAllowed()) queue = queue.slice(1)
        pendingActions = queue.length > 1 ? queue.slice(1) : []
        inFlight = ""
        inFlightOrigin = ""
        inFlightKey = ""
        if (queue.length > 0) startAction(queue[0])
    }

    function finishRun(seq, failure) {
        if (runSeq === 0 || seq !== runSeq || runFinished) return
        runFinished = true
        watchdog.stop()
        killTimer.stop()
        // Scheduled first, so nothing below can leave the queue waiting.
        Qt.callLater(root.drainQueue, seq)
        if (failure && !helperAnswered) {
            helperFailure = failure
            applyHelperOutput("")
        }
        if (root.inFlight === "ping" && root.pinging && !root.lastPing)
            root.lastPing = { ok: false, error: root.helperTimedOut ? "helper timed out" : "helper exited",
                              state: "failed", id: root.inFlightPing }
        // A refresh finishing ahead of a queued test leaves it testing.
        if (root.inFlight === "ping") root.pinging = false
    }

    onBarChanged: injectPanel()
    onSettingsChanged: {
        injectPanel()
        settingsDebounce.restart()
    }
    onOpenedChanged: {
        if (opened) {
            nowSec = Date.now() / 1000
            if (configured) enqueue({ type: "full" })
            if (root.bar && button) root.bar.hideTooltip(button)
        }
    }
    // First save from the setup form: fetch everything at once rather than
    // leaving the open panel without a sparkline until the 60s full timer.
    onConfiguredChanged: if (configured && opened) enqueue({ type: "full" })
    // Nothing from the previous settings is shown under the new ones: not
    // the state, numbers or extras, nor a rate-limit backoff.
    onConnectionKeyChanged: {
        zeroPollSent = false
        backoffSeconds = 0
        backoffUntil = 0
        if (!configured) snapshot = Model.unconfiguredSnapshot()
        else {
            snapshot = Model.connectingSnapshot(connectionKey)
            settingsDebounce.restart()
        }
        shareSnapshot()
    }

    implicitWidth: button.implicitWidth
    implicitHeight: button.implicitHeight

    Loader {
        id: panelLoader
        active: true
        source: Qt.resolvedUrl("Panel.qml")
        visible: false
        onLoaded: {
            root.injectPanel()
            Qt.callLater(root.injectPanel)
        }
    }

    // Every monitor has a copy of this widget, and any one of them may get
    // an IPC call. The shell routes open, close and toggle to the focused
    // monitor's copy; the local action runs only when it cannot route.
    function ipcOpen() {
        if (!(root.bar && root.bar.shell && typeof root.bar.shell.summon === "function"
                && root.bar.shell.summon(root.moduleName, "")))
            root.open()
    }

    function ipcClose() {
        if (!(root.bar && root.bar.shell && typeof root.bar.shell.hide === "function"
                && root.bar.shell.hide(root.moduleName)))
            root.close()
    }

    function ipcToggle() {
        if (!(root.bar && root.bar.shell && typeof root.bar.shell.toggle === "function"
                && root.bar.shell.toggle(root.moduleName, "")))
            root.togglePanel()
    }

    IpcHandler {
        target: "bvisagie.omapihole"

        function refresh(): void { root.broadcast("refresh") }
        function open(): void { root.ipcOpen() }
        function close(): void { root.ipcClose() }
        function show(): void { root.ipcOpen() }
        function hide(): void { root.ipcClose() }
        function toggle(): void { root.ipcToggle() }
        // For keybindings: omarchy-shell bvisagie.omapihole pause 300
        function pause(seconds: int): void {
            if (seconds > 0 && seconds <= 86400) root.pause(seconds)
        }
        function resume(): void { root.resume() }
    }

    Process {
        id: helperProc
        stdout: StdioCollector {
            waitForEnd: true
            onStreamFinished: root.applyHelperOutput(text)
        }
        onStarted: root.helperStarted = true
        onExited: root.finishRun(root.runSeq, "")
        // A helper that did not start has no exited signal.
        onRunningChanged: if (!running && !root.helperStarted)
            root.finishRun(root.runSeq, root.tr("helper.failedToStart", "helper failed to start"))
    }

    // A helper still running 5 s past its own deadline is stopped: SIGTERM,
    // which it answers by killing its curl, then SIGKILL.
    Timer {
        id: watchdog
        onTriggered: {
            if (!helperProc.running) {
                root.finishRun(root.runSeq, root.tr("helper.stopped", "helper stopped"))
                return
            }
            root.helperTimedOut = true
            helperProc.signal(15)
            killTimer.restart()
        }
    }

    Timer {
        id: killTimer
        interval: 2000
        onTriggered: if (helperProc.running) helperProc.signal(9)
    }

    Process {
        id: copyProc
        property string pending: ""
        command: ["wl-copy"]
        stdinEnabled: true
        onStarted: {
            write(pending)
            pending = ""
            // Closes stdin, so wl-copy takes what it was given.
            stdinEnabled = false
        }
        onExited: stdinEnabled = true
    }

    Timer {
        id: settingsDebounce
        interval: 400
        onTriggered: {
            if (!root.configured) root.snapshot = Model.unconfiguredSnapshot()
            else if (root.isPrimary()) root.enqueue({ type: "bar" })
        }
    }

    Timer {
        id: noticeTimer
        interval: 3500
        onTriggered: root.notice = null
    }

    Timer {
        id: pollTimer
        interval: Math.max(1, root.refreshSeconds) * 1000
        running: root.configured && root.refreshSeconds > 0
        repeat: true
        triggeredOnStart: true
        onTriggered: if (root.isPrimary() && root.timedPollAllowed()) root.enqueue({ type: "bar", timed: true })
    }

    Timer {
        id: fullTimer
        interval: 60000
        running: root.opened && root.configured && root.refreshSeconds > 0
        repeat: true
        onTriggered: if (root.timedPollAllowed()) root.enqueue({ type: "full", timed: true })
    }

    Timer {
        id: clockTimer
        interval: 250
        running: Model.canonicalState(root.snapshot) === "paused" || root.opened
        repeat: true
        onTriggered: {
            root.nowSec = Date.now() / 1000
            if (Model.shouldPollZero(root.snapshot, root.nowSec, root.zeroPollSent)) {
                root.zeroPollSent = true
                if (root.isPrimary()) root.enqueue({ type: "bar" })
            }
        }
    }

    // WidgetButton still owns hit-testing, the tooltip, and bar click
    // registration. Its text label is hidden because the mark is geometry
    // (OmaPiholeIcon), which a font-only label cannot carry; `pill` below
    // paints mark + metric in its place.
    WidgetButton {
        id: button
        anchors.fill: parent
        bar: root.bar
        labelVisible: false
        hasVisualContent: true
        foreground: root.pillColor
        tooltipText: root.opened ? "" : root.tooltipBody
        horizontalMargin: 8.75
        verticalPadding: 6
        fixedWidth: vertical ? -1 : Math.round(pill.implicitWidth + scaledHorizontalMargin * 2)
        fixedHeight: vertical ? Math.round(pill.implicitHeight + scaledVerticalPadding * 2) : -1

        Grid {
            id: pill
            anchors.centerIn: parent
            columns: button.vertical ? 1 : 2
            spacing: Style.space(button.vertical ? 2 : 3)
            horizontalItemAlignment: Grid.AlignHCenter
            verticalItemAlignment: Grid.AlignVCenter

            OmaPiholeIcon {
                iconSize: Style.bar.iconCanvas
                color: root.pillColor
                on: root.markOn
                animate: !root.bar || root.bar.foregroundAnimationEnabled
            }

            PlainText {
                visible: root.pillLabel !== ""
                text: root.pillLabel
                color: root.pillColor
                font.family: button.fontFamily
                font.pixelSize: button.vertical ? Style.font.caption : Style.font.body
                renderType: Text.NativeRendering
                horizontalAlignment: Text.AlignHCenter
                verticalAlignment: Text.AlignVCenter

                Behavior on color {
                    enabled: !root.bar || root.bar.foregroundAnimationEnabled
                    ColorAnimation { duration: Style.duration(160) }
                }
            }
        }

        onPressed: function (b) {
            if (root.bar) root.bar.hideTooltip(button)
            if (!root.bar) return
            if (b === Qt.RightButton) root.rightClicked()
            else if (b === Qt.MiddleButton) root.refresh()
            else root.togglePanel()
        }
    }
}
