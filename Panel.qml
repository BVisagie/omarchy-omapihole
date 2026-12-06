import QtQuick
import qs.Commons
import qs.Commons as Commons
import qs.Ui
import "Model.js" as Model
import "PopupColors.js" as PopupColors

Panel {
    id: root
    moduleName: "bvisagie.omapihole"
    ipcTarget: "bvisagie.omapihole"
    manageIpc: false

    property var anchorItem: null
    property var hostWidget: null
    readonly property var barIdentity: hostWidget || root
    // The panel's body is built the first time it opens (KeyboardPanel's
    // lazy content) and kept after that; null until then.
    readonly property Item body: panel.loadedContent

    readonly property var snapshot: hostWidget && hostWidget.snapshot
        ? hostWidget.snapshot
        : Model.unconfiguredSnapshot()
    readonly property double nowSec: hostWidget ? hostWidget.nowSec : 0
    readonly property string shownState: Model.displayState(snapshot, nowSec)
    readonly property bool stale: Model.isStale(snapshot)
    readonly property var queries: snapshot && snapshot.queries ? snapshot.queries : null
    readonly property bool hasNumbers: queries !== null
    readonly property var sparkBars: Model.bucketHistory(snapshot ? snapshot.history : null)
    readonly property var blockedList: Model.recentBlocked(snapshot)
    readonly property string hostName: hostWidget ? hostWidget.hostName : ""
    readonly property string apiOrigin: hostWidget ? hostWidget.apiOrigin : ""
    // Setup is forced when there is nothing to show or the credentials are
    // wrong; otherwise the header gear opens it on demand.
    readonly property bool needsSetup: shownState === "unconfigured" || shownState === "auth"
    readonly property bool showSetup: needsSetup || settingsOpen
    // SetupField avoids TextInput's clipboard read (see SetupField.qml); the
    // fields also stay read-only unless the form is on screen.
    readonly property bool fieldsEditable: opened && showSetup
    readonly property bool canControl: shownState === "enabled" || shownState === "paused"
        || shownState === "disabled"
    readonly property bool awayFromHome: Model.isAway(snapshot, apiOrigin)
    readonly property bool helperBusy: hostWidget ? hostWidget.helperBusy === true : false
    readonly property var pingResult: hostWidget ? hostWidget.lastPing : null
    readonly property bool pinging: hostWidget ? hostWidget.pinging === true : false
    readonly property var notice: hostWidget ? hostWidget.notice : null
    // The host widget owns the catalog; English until it is injected.
    readonly property var loc: hostWidget ? hostWidget.loc : null
    function tr(key, english) { return hostWidget ? hostWidget.tr(key, english) : english }
    readonly property var dataAge: Model.dataAge(snapshot, nowSec)
    readonly property string freshness: {
        if (helperBusy) return tr("panel.refreshing", "Refreshing…")
        if (dataAge === null) return ""
        return Model.fill(stale ? tr("panel.lastData", "Last data %1") : tr("panel.updated", "Updated %1"),
            Model.formatAge(dataAge, loc))
    }
    // The transparent bar adapts its text to the wallpaper; the popup has
    // its own palette.
    readonly property color popupFg: Commons.Color.popups.text
    readonly property color popupBg: Commons.Color.popups.background
    // Keep theme-muted text when readable; otherwise use popup text without
    // changing its alpha. Contrast is measured against the popup's base RGB.
    readonly property color mutedFg: PopupColors.readableMuted(Commons.Color.muted, root.popupFg, root.popupBg)
    readonly property color urgentFg: root.bar ? root.bar.urgent : Commons.Color.urgent
    readonly property string fontFamily: root.bar ? root.bar.fontFamily : Style.font.family
    readonly property bool holeOpen: shownState === "paused" || shownState === "disabled"

    property string draftUrl: ""
    property string draftPasswordFile: ""
    property string draftDashboardUrl: ""
    property string draftCaFile: ""
    property bool draftAllowInsecure: false
    property bool awaitingTest: false
    // The settings the running test uses, and its id: only what was tested
    // is saved, and only by the result for that test.
    property var testedFields: null
    property int testId: 0
    property bool settingsOpen: false
    // -1 means no chip is selected. The panel opens that way, so a stray
    // Enter or Space (e.g. typing when a hotkey opens it) cannot pause
    // blocking; arrow keys or hover select a chip first.
    property int chipIndex: -1
    property string testMessage: ""
    property bool testOk: false
    // A blocked domain whose Allow button was pressed once; a second press
    // within Model.ALLOW_CONFIRM_MS adds it to the allowlist.
    // { domain, key }: the domain and the connection it was armed under.
    property var allowArmed: null
    readonly property string connectionKey: hostWidget ? hostWidget.connectionKey : ""
    // A confirmation never carries over to other settings.
    onConnectionKeyChanged: {
        allowArmed = null
        allowDisarm.stop()
    }

    // One label per Model.PAUSE_SECONDS entry, in the same order.
    readonly property var pauseLabels: [
        tr("pause.30s", "30s"),
        tr("pause.5m", "5m"),
        tr("pause.15m", "15m"),
        tr("pause.1h", "1h")
    ]

    readonly property var chips: {
        if (shownState === "paused") return [{ id: "resume", label: tr("action.resume", "Resume") }]
        if (shownState === "disabled") return [{ id: "enable", label: tr("action.enable", "Enable") }]
        if (shownState === "enabled")
            return Model.PAUSE_SECONDS.map(function (secs, i) {
                return { id: String(secs), label: pauseLabels[i] }
            })
        return []
    }

    onChipsChanged: chipIndex = -1

    // BarWidget.onOpenedChanged starts the full refresh and this panel's
    // onOpenedChanged loads the drafts, so open paths only show the panel.
    // Showing and hiding come first: nothing after them may keep the panel,
    // which holds the keyboard while open, from closing.
    function open() {
        root.controller.show()
        setCenterHoverRevealSuppressed(false)
    }

    function openFromHotkey() {
        root.controller.show()
        Qt.callLater(function () {
            if (root.opened) setCenterHoverRevealSuppressed(true)
        })
    }

    function close() {
        root.controller.hide()
        setCenterHoverRevealSuppressed(false)
    }

    function toggle() {
        if (root.opened) root.close()
        else root.openFromHotkey()
    }

    function switchPanel(direction) {
        if (root.bar && typeof root.bar.switchPanelFrom === "function")
            return root.bar.switchPanelFrom(root.barIdentity, direction)
        return false
    }

    // Omarchy 4.5's bar has this setter (its flag is read-only); 4.6 dropped
    // it. Calling a missing one throws, so it is used only where it exists.
    function setCenterHoverRevealSuppressed(value) {
        if (root.bar && typeof root.bar.setCenterHoverRevealSuppressed === "function")
            root.bar.setCenterHoverRevealSuppressed(value)
    }

    function loadDrafts() {
        draftUrl = String(setting("url", "") || "")
        draftPasswordFile = String(setting("passwordFile", Model.DEFAULT_PASSWORD_FILE) || Model.DEFAULT_PASSWORD_FILE)
        draftDashboardUrl = String(setting("dashboardUrl", "") || "")
        draftAllowInsecure = Model.parseBool(setting("allowInsecure", false), false)
        draftCaFile = String(setting("caFile", "") || "")
        testMessage = ""
        testOk = false
        awaitingTest = false
        syncFields()
    }

    // The fields live in the body; onBodyChanged fills them once it exists.
    function syncFields() {
        if (!root.body) return
        root.body.urlField.text = draftUrl
        root.body.passwordField.text = draftPasswordFile
        root.body.dashboardField.text = draftDashboardUrl
        root.body.caField.text = draftCaFile
    }

    function saveDrafts() {
        if (!hostWidget) return
        hostWidget.persistSetup({
            url: draftUrl,
            passwordFile: draftPasswordFile,
            dashboardUrl: draftDashboardUrl,
            allowInsecure: draftAllowInsecure,
            caFile: draftCaFile
        })
    }

    function saveOnly() {
        saveDrafts()
        testOk = true
        testMessage = tr("setup.saved", "Saved.")
    }

    function draftFields() {
        return {
            url: draftUrl,
            passwordFile: draftPasswordFile,
            allowInsecure: draftAllowInsecure,
            caFile: draftCaFile
        }
    }

    function sameFields(a, b) {
        return !!a && !!b && a.url === b.url && a.passwordFile === b.passwordFile
            && a.allowInsecure === b.allowInsecure && a.caFile === b.caFile
    }

    function testConnection() {
        if (!hostWidget || pinging) return
        awaitingTest = true
        testMessage = ""
        testedFields = draftFields()
        testId = hostWidget.pingWith(testedFields)
    }

    function openSettings() {
        loadDrafts()
        settingsOpen = true
        Qt.callLater(function () {
            if (root.opened && root.showSetup && root.body && root.body.urlField) root.body.urlField.forceActiveFocus()
        })
    }

    function closeSettings() {
        settingsOpen = false
        testMessage = ""
        if (root.body) root.body.forceActiveFocus()
    }

    function pasteFailed(reason) {
        testOk = false
        if (reason === "too-long")
            testMessage = tr("setup.pasteTooLong", "Not pasted: the clipboard holds more than 4 KB of text.")
        else if (reason === "field-full")
            testMessage = tr("setup.pasteFieldFull", "Not pasted: the field would hold more than 4096 characters.")
        else if (reason === "timeout")
            testMessage = tr("setup.pasteTimeout", "Not pasted: the clipboard did not answer in time.")
        else if (reason === "empty")
            testMessage = tr("setup.pasteEmpty", "Nothing to paste: the clipboard holds no text.")
        else
            testMessage = tr("setup.pasteFailed", "Could not read the clipboard.")
    }

    function leaveField() {
        if (root.body) root.body.forceActiveFocus()
    }

    onPingResultChanged: {
        if (!awaitingTest || !pingResult || pingResult.id !== testId) return
        awaitingTest = false
        testOk = pingResult.ok === true
        if (testOk && !sameFields(testedFields, draftFields())) {
            // Saving now would store settings the test never tried.
            testOk = false
            testMessage = tr("setup.changedDuringTest", "Settings changed during the test. Test again.")
        } else if (testOk) {
            testMessage = tr("setup.connected", "Connected and saved.")
            hostWidget.persistSetup({
                url: testedFields.url,
                passwordFile: testedFields.passwordFile,
                allowInsecure: testedFields.allowInsecure,
                caFile: testedFields.caFile,
                dashboardUrl: draftDashboardUrl
            })
            // Saving identical settings changes nothing, so the widget would
            // not re-poll on its own (e.g. after fixing the password file).
            if (hostWidget) hostWidget.refreshFull()
        } else {
            testMessage = pingResult.error ? Model.sentence(pingResult.error) : tr("setup.failed", "Connection failed.")
        }
    }

    function runChip(id) {
        if (!hostWidget) return
        if (id === "resume" || id === "enable") {
            hostWidget.resume()
            return
        }
        var secs = Number(id)
        if (Model.PAUSE_SECONDS.indexOf(secs) >= 0) hostWidget.pause(secs)
    }

    function activateFocusedChip() {
        if (showSetup) {
            testConnection()
            return
        }
        if (chipIndex < 0 || chipIndex >= chips.length) return
        runChip(chips[chipIndex].id)
    }

    function moveChip(dx) {
        if (chips.length === 0) return
        if (chipIndex < 0) {
            chipIndex = dx > 0 ? 0 : chips.length - 1
            return
        }
        var next = chipIndex + dx
        if (next < 0) next = chips.length - 1
        if (next >= chips.length) next = 0
        chipIndex = next
    }

    function isArmed(domain) {
        return !!allowArmed && allowArmed.domain === domain && allowArmed.key === connectionKey
    }

    // The second press confirms only under the connection the first was
    // made under, which is the one the domain was listed for.
    function pressAllow(domain) {
        if (!hostWidget) return
        if (isArmed(domain)) {
            var key = allowArmed.key
            allowArmed = null
            allowDisarm.stop()
            hostWidget.allow(domain, key)
            return
        }
        allowArmed = { domain: domain, key: connectionKey }
        allowDisarm.restart()
    }

    function handleTextKey(t) {
        if (t === "r" || t === "R") {
            if (hostWidget) {
                if (root.opened) hostWidget.refreshFull()
                else hostWidget.refresh()
            }
            return
        }
        var pause = Model.pauseSecondsForKey(t)
        if (pause && canControl && !showSetup) {
            if (hostWidget) hostWidget.pause(pause)
            return
        }
        if ((t === "e" || t === "E") && holeOpen && !showSetup) {
            if (hostWidget) hostWidget.resume()
            return
        }
        if (t === "o" || t === "O") {
            if (hostWidget) hostWidget.openDashboard()
            return
        }
        if (t === "s" || t === "S") {
            if (showSetup) {
                if (root.body && root.body.urlField) root.body.urlField.forceActiveFocus()
            } else openSettings()
        }
    }

    onOpenedChanged: if (opened) {
        settingsOpen = false
        chipIndex = -1
        allowArmed = null
        loadDrafts()
        Qt.callLater(function () { if (root.opened && root.body) root.body.forceActiveFocus() })
    }

    // The body may be built before or after onOpenedChanged runs.
    onBodyChanged: if (body) {
        syncFields()
        if (root.opened) Qt.callLater(function () { if (root.opened && root.body) root.body.forceActiveFocus() })
    }

    Timer {
        id: allowDisarm
        interval: Model.ALLOW_CONFIRM_MS
        onTriggered: root.allowArmed = null
    }

    KeyboardPanel {
        id: panel
        anchorItem: root.anchorItem
        owner: root.barIdentity
        bar: root.bar
        open: root.opened
        focusTarget: panel.loadedContent
        contentWidth: panel.fittedContentWidth(Style.space(400))
        contentHeight: panel.fittedContentHeight(panel.loadedContentHeight)

        // Built the first time the panel opens; root code reaches it as body.
        content: PanelKeyCatcher {
            id: keyCatcher
            property alias urlField: urlField
            property alias passwordField: passwordField
            property alias dashboardField: dashboardField
            property alias caField: caField
            implicitHeight: bodyColumn.implicitHeight
            anchors.fill: parent
            blocked: urlField.activeFocus || passwordField.activeFocus || dashboardField.activeFocus
                || caField.activeFocus
            onCloseRequested: {
                if (root.settingsOpen) root.closeSettings()
                else root.close()
            }
            onTabRequested: function (direction) { root.switchPanel(direction) }
            onMoveRequested: function (dx, dy) {
                if (dx !== 0) root.moveChip(dx)
            }
            onActivateRequested: root.activateFocusedChip()
            onTextKey: function (t) { root.handleTextKey(t) }

            Flickable {
                id: scroll
                anchors.fill: parent
                contentWidth: width
                contentHeight: bodyColumn.implicitHeight
                clip: true
                boundsBehavior: Flickable.StopAtBounds
                interactive: contentHeight > height

                Column {
                    id: bodyColumn
                    width: scroll.width
                    spacing: Style.space(14)

                    // ---- Header
                    Item {
                        width: parent.width
                        height: Math.max(statusRow.height, hostRow.height)

                        Row {
                            id: statusRow
                            anchors.left: parent.left
                            anchors.verticalCenter: parent.verticalCenter
                            spacing: Style.space(8)

                            Rectangle {
                                width: Style.space(8)
                                height: Style.space(8)
                                radius: width / 2
                                anchors.verticalCenter: parent.verticalCenter
                                color: root.holeOpen
                                    ? root.urgentFg
                                    : (root.shownState === "enabled" ? Commons.Color.accent : root.mutedFg)
                            }

                            PlainText {
                                text: Model.headerStatus(root.snapshot, root.nowSec, root.apiOrigin, root.loc)
                                color: root.holeOpen ? root.urgentFg : root.popupFg
                                font.family: root.fontFamily
                                font.pixelSize: Style.font.body
                                font.bold: true
                                anchors.verticalCenter: parent.verticalCenter
                            }
                        }

                        Row {
                            id: hostRow
                            anchors.right: parent.right
                            anchors.verticalCenter: parent.verticalCenter
                            spacing: Style.space(6)

                            PlainText {
                                text: root.hostName
                                color: root.mutedFg
                                font.family: root.fontFamily
                                font.pixelSize: Style.font.bodySmall
                                anchors.verticalCenter: parent.verticalCenter
                            }

                            PanelActionButton {
                                iconText: ""
                                foreground: root.popupFg
                                hoverColor: Commons.Color.accent
                                fontFamily: root.fontFamily
                                tooltipText: root.tr("panel.openDashboard", "Open dashboard (o)")
                                enabled: !!(root.hostWidget && root.hostWidget.dashboardTarget)
                                onClicked: if (root.hostWidget) root.hostWidget.openDashboard()
                            }

                            PanelActionButton {
                                visible: !root.needsSetup
                                iconText: ""
                                foreground: root.settingsOpen ? Commons.Color.accent : root.popupFg
                                hoverColor: Commons.Color.accent
                                fontFamily: root.fontFamily
                                tooltipText: root.settingsOpen ? root.tr("panel.closeSettings", "Close settings") : root.tr("panel.settings", "Settings (s)")
                                onClicked: root.settingsOpen ? root.closeSettings() : root.openSettings()
                            }
                        }
                    }

                    PlainText {
                        visible: root.awayFromHome && !root.showSetup
                        width: parent.width
                        wrapMode: Text.WordWrap
                        text: root.dataAge !== null && root.hasNumbers
                            ? Model.fill(root.tr("panel.awayWithData", "Your home Pi-hole is unavailable from this network. Showing data from %1."),
                                Model.formatAge(root.dataAge, root.loc))
                            : root.tr("panel.away", "Your home Pi-hole is unavailable from this network.")
                        color: root.popupFg
                        font.family: root.fontFamily
                        font.pixelSize: Style.font.bodySmall
                    }

                    PlainText {
                        visible: !!(root.snapshot && root.snapshot.error) && !root.showSetup && !root.awayFromHome
                        width: parent.width
                        wrapMode: Text.WordWrap
                        text: root.snapshot && root.snapshot.error ? Model.sentence(root.snapshot.error) : ""
                        color: root.mutedFg
                        font.family: root.fontFamily
                        font.pixelSize: Style.font.bodySmall
                    }

                    Button {
                        visible: (root.shownState === "offline" || root.shownState === "failed") && !root.showSetup
                        text: root.tr("action.retry", "Retry")
                        bordered: true
                        foreground: root.popupFg
                        fontFamily: root.fontFamily
                        onClicked: if (root.hostWidget) root.hostWidget.refreshFull()
                    }

                    PlainText {
                        id: updateText
                        visible: text !== "" && !root.showSetup
                        width: parent.width
                        wrapMode: Text.WordWrap
                        text: Model.updateLine(root.snapshot, root.loc)
                        color: updateArea.containsMouse ? Commons.Color.accent : root.popupFg
                        font.family: root.fontFamily
                        font.pixelSize: Style.font.bodySmall

                        MouseArea {
                            id: updateArea
                            anchors.fill: parent
                            hoverEnabled: true
                            cursorShape: Qt.PointingHandCursor
                            onClicked: if (root.hostWidget) root.hostWidget.openDashboard()
                        }
                    }

                    PlainText {
                        visible: text !== "" && !root.showSetup
                        width: parent.width
                        wrapMode: Text.WordWrap
                        text: Model.warningsLine(root.snapshot, root.loc)
                        color: warningsArea.containsMouse ? Commons.Color.accent : root.urgentFg
                        font.family: root.fontFamily
                        font.pixelSize: Style.font.bodySmall

                        MouseArea {
                            id: warningsArea
                            anchors.fill: parent
                            hoverEnabled: true
                            cursorShape: Qt.PointingHandCursor
                            onClicked: if (root.hostWidget) root.hostWidget.openDashboard("messages")
                        }
                    }

                    // ---- Setup form
                    Column {
                        visible: root.showSetup
                        width: parent.width
                        spacing: Style.space(10)

                        Column {
                            visible: root.needsSetup
                            width: parent.width
                            spacing: Style.space(4)

                            Repeater {
                                model: [
                                    root.tr("setup.step1", "1. On the Pi-hole: Settings → Web interface / API → app password."),
                                    root.tr("setup.step2", "2. Save it in the password file below and chmod 600 it. Keep it out of any dotfiles repo."),
                                    root.tr("setup.step3", "3. Enter the API URL, then Test connection.")
                                ]

                                PlainText {
                                    required property string modelData
                                    width: parent.width
                                    wrapMode: Text.WordWrap
                                    text: modelData
                                    color: root.popupFg
                                    font.family: root.fontFamily
                                    font.pixelSize: Style.font.bodySmall
                                }
                            }

                            PlainText {
                                width: parent.width
                                topPadding: Style.space(4)
                                wrapMode: Text.WordWrap
                                text: root.tr("setup.appPasswordNote", "A Pi-hole has one app password, and generating a new one signs out everything using the old one. If another integration already has it, reuse it. The web password with 2FA will not work.")
                                color: root.mutedFg
                                font.family: root.fontFamily
                                font.pixelSize: Style.font.caption
                            }
                        }

                        PlainText {
                            visible: root.shownState === "auth" && !!(root.snapshot && root.snapshot.error)
                            width: parent.width
                            wrapMode: Text.WordWrap
                            text: root.snapshot && root.snapshot.error ? Model.sentence(root.snapshot.error) : ""
                            color: root.urgentFg
                            font.family: root.fontFamily
                            font.pixelSize: Style.font.bodySmall
                        }

                        PlainText {
                            text: root.tr("setup.url", "URL")
                            color: root.mutedFg
                            font.family: root.fontFamily
                            font.pixelSize: Style.font.caption
                            font.bold: true
                        }

                        SetupField {
                            id: urlField
                            readOnly: !root.fieldsEditable
                            width: parent.width
                            placeholderText: "https://pi.hole"
                            foreground: root.popupFg
                            onTextChanged: root.draftUrl = text
                            onAccepted: root.testConnection()
                            Keys.onEscapePressed: root.leaveField()
                            onPasteFailed: (reason) => root.pasteFailed(reason)
                            KeyNavigation.tab: passwordField
                            KeyNavigation.backtab: caField
                        }

                        PlainText {
                            text: root.tr("setup.passwordFile", "Password file")
                            color: root.mutedFg
                            font.family: root.fontFamily
                            font.pixelSize: Style.font.caption
                            font.bold: true
                        }

                        SetupField {
                            id: passwordField
                            readOnly: !root.fieldsEditable
                            width: parent.width
                            placeholderText: Model.DEFAULT_PASSWORD_FILE
                            foreground: root.popupFg
                            onTextChanged: root.draftPasswordFile = text
                            onAccepted: root.testConnection()
                            Keys.onEscapePressed: root.leaveField()
                            onPasteFailed: (reason) => root.pasteFailed(reason)
                            KeyNavigation.tab: dashboardField
                            KeyNavigation.backtab: urlField
                        }

                        PlainText {
                            text: root.tr("setup.dashboardUrl", "Dashboard URL (optional)")
                            color: root.mutedFg
                            font.family: root.fontFamily
                            font.pixelSize: Style.font.caption
                            font.bold: true
                        }

                        SetupField {
                            id: dashboardField
                            readOnly: !root.fieldsEditable
                            width: parent.width
                            placeholderText: root.tr("setup.dashboardPlaceholder", "defaults to URL + /admin/")
                            foreground: root.popupFg
                            onTextChanged: root.draftDashboardUrl = text
                            onAccepted: root.testConnection()
                            Keys.onEscapePressed: root.leaveField()
                            onPasteFailed: (reason) => root.pasteFailed(reason)
                            KeyNavigation.tab: caField
                            KeyNavigation.backtab: passwordField
                        }

                        PlainText {
                            text: root.tr("setup.caFile", "CA certificate file (optional)")
                            color: root.mutedFg
                            font.family: root.fontFamily
                            font.pixelSize: Style.font.caption
                            font.bold: true
                        }

                        SetupField {
                            id: caField
                            readOnly: !root.fieldsEditable
                            width: parent.width
                            placeholderText: root.tr("setup.caFilePlaceholder", "PEM file that signed the Pi-hole's HTTPS certificate")
                            foreground: root.popupFg
                            onTextChanged: root.draftCaFile = text
                            onAccepted: root.testConnection()
                            Keys.onEscapePressed: root.leaveField()
                            onPasteFailed: (reason) => root.pasteFailed(reason)
                            KeyNavigation.tab: urlField
                            KeyNavigation.backtab: dashboardField
                        }

                        Toggle {
                            width: parent.width
                            label: root.tr("setup.insecure", "Allow insecure TLS")
                            description: root.tr("setup.insecureHelp", "Skip certificate checks for self-signed LAN HTTPS. A CA certificate file is the safer choice.")
                            checked: root.draftAllowInsecure
                            foreground: root.popupFg
                            onClicked: root.draftAllowInsecure = !root.draftAllowInsecure
                        }

                        PlainText {
                            visible: root.testMessage !== ""
                            width: parent.width
                            wrapMode: Text.WordWrap
                            text: root.testMessage
                            color: root.testOk ? root.popupFg : root.urgentFg
                            font.family: root.fontFamily
                            font.pixelSize: Style.font.bodySmall
                        }

                        Row {
                            spacing: Style.space(8)

                            Button {
                                text: root.pinging ? root.tr("setup.testing", "Testing…") : root.tr("setup.test", "Test connection")
                                bordered: true
                                foreground: root.popupFg
                                fontFamily: root.fontFamily
                                enabled: !root.pinging
                                iconSpinning: root.pinging
                                tooltipText: root.tr("setup.testTip", "Test, and save on success (Enter)")
                                onClicked: root.testConnection()
                            }

                            Button {
                                text: root.tr("setup.save", "Save")
                                bordered: true
                                foreground: root.popupFg
                                fontFamily: root.fontFamily
                                tooltipText: root.tr("setup.saveTip", "Save without testing")
                                onClicked: root.saveOnly()
                            }

                            Button {
                                visible: root.settingsOpen && !root.needsSetup
                                text: root.tr("setup.done", "Done")
                                bordered: true
                                foreground: root.popupFg
                                fontFamily: root.fontFamily
                                onClicked: root.closeSettings()
                            }
                        }

                        PlainText {
                            width: parent.width
                            wrapMode: Text.WordWrap
                            text: root.tr("setup.keys", "Enter tests · Tab next field · Esc leaves a field")
                            color: root.mutedFg
                            font.family: root.fontFamily
                            font.pixelSize: Style.font.caption
                        }
                    }

                    // ---- Dashboard
                    Column {
                        visible: !root.showSetup
                        width: parent.width
                        spacing: Style.space(12)

                        Column {
                            width: parent.width
                            spacing: Style.space(2)

                            PlainText {
                                anchors.horizontalCenter: parent.horizontalCenter
                                text: root.queries ? Model.formatPercent(root.queries.percent_blocked, 1, root.loc) : "—"
                                color: root.popupFg
                                font.family: root.fontFamily
                                // 48px at the default size; follows [font] base-size.
                                font.pixelSize: Math.round(Style.font.display * 2)
                                font.bold: true
                            }

                            PlainText {
                                anchors.horizontalCenter: parent.horizontalCenter
                                text: root.tr("panel.blocked24h", "blocked · last 24h")
                                color: root.mutedFg
                                font.family: root.fontFamily
                                font.pixelSize: Style.font.caption
                                font.letterSpacing: 1
                            }
                        }

                        Column {
                            visible: root.sparkBars.length > 0
                            width: parent.width
                            spacing: Style.space(2)

                            Sparkline {
                                id: sparkline
                                width: parent.width
                                height: Style.space(36)
                                bars: root.sparkBars
                                mutedColor: root.mutedFg
                                accentColor: Commons.Color.accent
                            }

                            Item {
                                width: parent.width
                                height: Math.max(sparkStart.implicitHeight, sparkLegend.implicitHeight)

                                PlainText {
                                    id: sparkStart
                                    anchors.left: parent.left
                                    anchors.verticalCenter: parent.verticalCenter
                                    text: root.tr("panel.dayAgo", "24h ago")
                                    color: root.mutedFg
                                    font.family: root.fontFamily
                                    font.pixelSize: Style.font.caption
                                }

                                // The chart's key, centred between the axis labels while
                                // it fits. Hidden by opacity, not visible: a hidden Row
                                // measures no width, so it would always seem to fit.
                                Row {
                                    id: sparkLegend
                                    readonly property bool fits: Math.max(sparkStart.implicitWidth, sparkEnd.implicitWidth) * 2
                                        + implicitWidth + Style.space(16) <= parent.width
                                    anchors.centerIn: parent
                                    spacing: Style.space(10)
                                    opacity: fits ? 1 : 0

                                    Row {
                                        anchors.verticalCenter: parent.verticalCenter
                                        spacing: Style.space(4)

                                        Rectangle {
                                            anchors.verticalCenter: parent.verticalCenter
                                            width: Style.space(6)
                                            height: Style.space(6)
                                            color: sparkline.mutedColor
                                            opacity: sparkline.mutedAlpha
                                        }
                                        PlainText {
                                            anchors.verticalCenter: parent.verticalCenter
                                            text: root.tr("panel.legendQueries", "queries")
                                            color: root.mutedFg
                                            font.family: root.fontFamily
                                            font.pixelSize: Style.font.caption
                                        }
                                    }

                                    Row {
                                        anchors.verticalCenter: parent.verticalCenter
                                        spacing: Style.space(4)

                                        Rectangle {
                                            anchors.verticalCenter: parent.verticalCenter
                                            width: Style.space(6)
                                            height: Style.space(6)
                                            color: sparkline.accentColor
                                        }
                                        PlainText {
                                            anchors.verticalCenter: parent.verticalCenter
                                            text: root.tr("panel.legendBlocked", "blocked")
                                            color: root.mutedFg
                                            font.family: root.fontFamily
                                            font.pixelSize: Style.font.caption
                                        }
                                    }
                                }

                                PlainText {
                                    id: sparkEnd
                                    anchors.right: parent.right
                                    anchors.verticalCenter: parent.verticalCenter
                                    text: root.tr("panel.now", "now")
                                    color: root.mutedFg
                                    font.family: root.fontFamily
                                    font.pixelSize: Style.font.caption
                                }
                            }
                        }

                        Grid {
                            width: parent.width
                            columns: 2
                            columnSpacing: Style.space(16)
                            rowSpacing: Style.space(10)
                            visible: root.hasNumbers

                            Repeater {
                                model: [
                                    { value: root.queries ? Model.compactNumber(root.queries.total, root.loc) : "—", label: root.tr("stat.queries", "queries") },
                                    { value: root.queries ? Model.compactNumber(root.queries.blocked, root.loc) : "—", label: root.tr("stat.blocked", "blocked") },
                                    { value: root.queries ? Model.compactNumber(root.queries.unique_domains, root.loc) : "—", label: root.tr("stat.unique", "unique domains") },
                                    { value: root.snapshot && root.snapshot.gravity
                                        ? Model.compactNumber(root.snapshot.gravity.domains_being_blocked, root.loc)
                                        : "—", label: root.tr("stat.blocklists", "on blocklists") }
                                ]

                                Column {
                                    required property var modelData
                                    width: (parent.width - Style.space(16)) / 2
                                    spacing: Style.space(2)

                                    PlainText {
                                        text: modelData.value
                                        color: root.popupFg
                                        font.family: root.fontFamily
                                        font.pixelSize: Style.font.title
                                    }
                                    PlainText {
                                        text: modelData.label
                                        color: root.mutedFg
                                        font.family: root.fontFamily
                                        font.pixelSize: Style.font.caption
                                    }
                                }
                            }
                        }

                        Item {
                            visible: root.shownState === "paused"
                            width: parent.width
                            height: Math.max(pausedLabel.height, resumeBtn.height)

                            PlainText {
                                id: pausedLabel
                                anchors.left: parent.left
                                anchors.verticalCenter: parent.verticalCenter
                                text: Model.fill(root.tr("panel.resumesIn", "resumes in %1"),
                                    Model.formatCountdown(Math.max(0, Model.remainingSeconds(root.snapshot, root.nowSec) || 0), root.loc))
                                color: root.urgentFg
                                font.family: root.fontFamily
                                font.pixelSize: Style.font.body
                            }

                            Button {
                                id: resumeBtn
                                anchors.right: parent.right
                                anchors.verticalCenter: parent.verticalCenter
                                text: root.tr("action.resume", "Resume")
                                bordered: true
                                hasCursor: root.chipIndex === 0
                                foreground: root.popupFg
                                fontFamily: root.fontFamily
                                tooltipText: root.tr("action.resumeTip", "Resume blocking (e)")
                                onClicked: root.runChip("resume")
                                onHovered: function (hot) { root.chipIndex = hot ? 0 : (root.chipIndex === 0 ? -1 : root.chipIndex) }
                            }
                        }

                        Column {
                            visible: root.shownState === "enabled" || root.shownState === "disabled"
                            width: parent.width
                            spacing: Style.space(4)

                            PanelSectionHeader {
                                visible: root.shownState === "enabled"
                                text: root.tr("panel.pauseHeading", "pause blocking")
                                foreground: root.popupFg
                                fontFamily: root.fontFamily
                            }

                            Row {
                                id: pauseRow
                                width: parent.width
                                spacing: Style.space(8)

                                Repeater {
                                    model: root.chips

                                    Button {
                                        required property var modelData
                                        required property int index
                                        // The pause lengths share the row; a single
                                        // Enable keeps its natural width.
                                        width: root.chips.length > 1
                                            ? Math.max(0, (pauseRow.width - pauseRow.spacing * (root.chips.length - 1)) / root.chips.length)
                                            : implicitWidth
                                        text: modelData.label
                                        bordered: true
                                        hasCursor: root.chipIndex === index
                                        foreground: root.popupFg
                                        fontFamily: root.fontFamily
                                        tooltipText: modelData.id === "enable"
                                            ? root.tr("action.enableTip", "Enable blocking (e)")
                                            : Model.fill(root.tr("action.pauseTip", "Pause blocking for %1 (%2)"), modelData.label, index + 1)
                                        onClicked: root.runChip(modelData.id)
                                        onHovered: function (hot) { root.chipIndex = hot ? index : (root.chipIndex === index ? -1 : root.chipIndex) }
                                    }
                                }
                            }
                        }

                        Column {
                            visible: root.blockedList.length > 0
                            width: parent.width
                            spacing: Style.space(4)

                            PanelSectionHeader {
                                text: Model.blockedHeading(root.snapshot, root.loc)
                                foreground: root.popupFg
                                fontFamily: root.fontFamily
                            }

                            Repeater {
                                model: root.blockedList

                                Item {
                                    id: blockedRow
                                    required property string modelData
                                    readonly property bool armed: root.isArmed(modelData)
                                    width: parent.width
                                    height: Math.max(domainText.implicitHeight, allowBtn.implicitHeight)

                                    PlainText {
                                        id: domainText
                                        anchors.left: parent.left
                                        anchors.right: allowBtn.left
                                        anchors.rightMargin: Style.space(8)
                                        anchors.verticalCenter: parent.verticalCenter
                                        text: blockedRow.modelData
                                        // While armed, the whole name: the part an ellipsis
                                        // would hide is what tells two domains apart.
                                        elide: blockedRow.armed ? Text.ElideNone : Text.ElideRight
                                        wrapMode: blockedRow.armed ? Text.WrapAnywhere : Text.NoWrap
                                        color: copyArea.containsMouse ? Commons.Color.accent : root.popupFg
                                        font.family: root.fontFamily
                                        font.pixelSize: Style.font.body

                                        MouseArea {
                                            id: copyArea
                                            anchors.fill: parent
                                            hoverEnabled: true
                                            cursorShape: Qt.PointingHandCursor
                                            onClicked: if (root.hostWidget) root.hostWidget.copyText(blockedRow.modelData)
                                        }
                                    }

                                    Button {
                                        id: allowBtn
                                        anchors.right: parent.right
                                        anchors.verticalCenter: parent.verticalCenter
                                        text: blockedRow.armed ? root.tr("action.confirm", "Confirm") : root.tr("action.allow", "Allow")
                                        bordered: true
                                        selected: blockedRow.armed
                                        foreground: blockedRow.armed ? root.urgentFg : root.popupFg
                                        fontFamily: root.fontFamily
                                        fontSize: Style.font.caption
                                        verticalPadding: Style.space(2)
                                        tooltipText: blockedRow.armed
                                            ? Model.fill(root.tr("action.confirmTip", "Click again to add %1 to the Pi-hole allowlist"),
                                                blockedRow.modelData)
                                            : root.tr("action.allowTip", "Allow this domain on the Pi-hole")
                                        onClicked: root.pressAllow(blockedRow.modelData)
                                    }
                                }
                            }
                        }
                    }

                    PlainText {
                        visible: !!root.notice
                        width: parent.width
                        wrapMode: Text.WordWrap
                        text: root.notice ? root.notice.text : ""
                        color: root.notice && !root.notice.ok ? root.urgentFg : root.popupFg
                        font.family: root.fontFamily
                        font.pixelSize: Style.font.bodySmall
                    }

                    // ---- Footer
                    Column {
                        visible: !root.showSetup
                        width: parent.width
                        spacing: Style.space(4)

                        PlainText {
                            visible: root.freshness !== ""
                            anchors.horizontalCenter: parent.horizontalCenter
                            text: root.freshness
                            color: root.mutedFg
                            font.family: root.fontFamily
                            font.pixelSize: Style.font.caption
                        }

                        PlainText {
                            width: parent.width
                            horizontalAlignment: Text.AlignHCenter
                            wrapMode: Text.WordWrap
                            text: Model.keysLine(root.shownState, root.loc)
                            color: root.mutedFg
                            font.family: root.fontFamily
                            font.pixelSize: Style.font.caption
                        }
                    }
                }
            }
        }
    }
}
