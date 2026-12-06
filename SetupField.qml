import QtQuick
import QtQuick.Controls
import Quickshell.Io
import qs.Commons
import qs.Commons as Commons
import qs.Ui

// A one-line setup field styled like the shell's TextField, but built on
// TextArea (TextEdit). In Qt before 6.12.1, a writable TextInput (which
// TextField is) fetches the whole clipboard text on every clipboard change
// to decide whether paste is possible. Omarchy 4.5 can run such a Qt, so this
// stays. TextEdit only checks the offered formats, so the clipboard is read
// only on an explicit paste.
//
// An explicit paste would still read the whole transfer inside the shell, and
// the clipboard owner can send without end or stall. So no paste is native:
// Ctrl+V and Shift+Insert ask the helper, which accepts at most 4 KB read
// within 2 seconds, or nothing. No mouse button pastes, and the context menu's
// Paste is switched off. (Qt Quick text items take no drops.)
//
// The field holds at most 4096 characters, and its undo history is emptied
// after a paste, on leaving the field and every 100 edits, so neither can
// grow the shell's memory without limit.
TextArea {
    id: root

    property color foreground: Commons.Color.foreground
    property color accent: Commons.Color.accent
    signal accepted()
    // reason: too-long, field-full, timeout, empty, not-text, unavailable
    // or failed.
    signal pasteFailed(string reason)

    // A URL or a path; PATH_MAX is 4096.
    readonly property int maxChars: 4096
    property bool _resetting: false
    property int _edits: 0

    // Undo keeps every text a change replaced. Assigning `text` empties the
    // undo stack (setPlainText turns undo off and on again), but only when it
    // changes the text, so this assigns twice. Text still being composed
    // would be lost, so the callers commit it first or wait.
    function resetHistory() {
        if (preeditText !== "") return
        var t = text, s = selectionStart, e = selectionEnd, c = cursorPosition
        _resetting = true
        text = t === "" ? " " : ""
        text = t
        _resetting = false
        _edits = 0
        if (s !== e) select(c === s ? e : s, c)
        else cursorPosition = c
    }

    function _resetIfDue() {
        if (_edits >= 100 && preeditText === "") resetHistory()
    }

    onTextChanged: {
        if (_resetting) return
        if (length > maxChars) {
            remove(maxChars, length)
            return
        }
        _edits += 1
        if (_edits >= 100) Qt.callLater(_resetIfDue)
    }
    onPreeditTextChanged: if (preeditText === "" && _edits >= 100) Qt.callLater(_resetIfDue)
    onActiveFocusChanged: {
        if (activeFocus) return
        if (preeditText !== "") Qt.inputMethod.commit()
        resetHistory()
    }

    readonly property string helperPath: decodeURIComponent(
        String(Qt.resolvedUrl("scripts/omapihole")).replace(/^file:\/\//, ""))
    property bool _pasting: false
    // Where the paste goes, taken at Ctrl+V: leaving the field meanwhile
    // clears the selection.
    property var _pasteAt: null

    function boundedPaste() {
        if (readOnly || _pasting) return
        if (preeditText !== "") Qt.inputMethod.commit()
        _pasting = true
        _pasteAt = { start: selectionStart, end: selectionEnd, text: text }
        pasteProc.running = true
        pasteDeadline.restart()
    }

    function _pasted(raw) {
        if (!_pasting) return
        _pasting = false
        pasteDeadline.stop()
        var result = null
        try { result = JSON.parse(raw) } catch (e) { result = null }
        // The form may have closed while the helper ran.
        if (readOnly) return
        if (!result || result.ok !== true || typeof result.text !== "string") {
            pasteFailed(result && typeof result.error === "string" ? result.error : "failed")
            return
        }
        // Text typed or composed meanwhile moved the target; drop the paste.
        if (preeditText !== "") Qt.inputMethod.commit()
        var at = _pasteAt
        if (!at || at.text !== text) return
        var next = text.slice(0, at.start) + result.text + text.slice(at.end)
        if (next.length > maxChars) {
            pasteFailed("field-full")
            return
        }
        // The whole text is set, then the history emptied: a paste is not
        // undone with Ctrl+Z, and keeps no copy of what it replaced.
        var after = text.length - at.end
        _resetting = true
        text = next
        _resetting = false
        // Counted from the end: the field may turn CRLF into LF, so the
        // pasted part may come out shorter than it went in.
        cursorPosition = text.length - after
        resetHistory()
    }

    readonly property bool _hot: hovered
    readonly property var _borderSpec: Border.controlSpec(activeFocus ? "focus" : (_hot ? "hover-cursor" : "normal"), foreground, accent)

    // Long URLs and paths wrap instead of scrolling out of view.
    wrapMode: TextEdit.WrapAnywhere
    textFormat: TextEdit.PlainText
    font.family: Style.font.family
    font.pixelSize: Style.font.body
    color: foreground
    selectionColor: Style.selectionFillFor(foreground, accent)
    selectedTextColor: foreground
    placeholderTextColor: Qt.darker(foreground, 1.6)

    leftPadding: Style.spacing.controlPaddingX + Border.left(_borderSpec)
    rightPadding: Style.spacing.controlPaddingX + Border.right(_borderSpec)
    topPadding: Style.spacing.inputPaddingY + Border.top(_borderSpec)
    bottomPadding: Style.spacing.inputPaddingY + Border.bottom(_borderSpec)

    // One line: Enter submits and Tab moves on. A text area would otherwise
    // take both as text.
    KeyNavigation.priority: KeyNavigation.BeforeItem
    Keys.onReturnPressed: (event) => { event.accepted = true; root.accepted() }
    Keys.onEnterPressed: (event) => { event.accepted = true; root.accepted() }
    Keys.onPressed: (event) => {
        if (!event.matches(StandardKey.Paste)) return
        event.accepted = true
        root.boundedPaste()
    }
    ContextMenu.menu: null

    // Every mouse press lands here, so the editor never holds the mouse.
    // Qt's editor pastes the primary selection on any middle release it gets,
    // even one whose press it never saw: a left drag out of the field, then a
    // middle click, would paste in the shell. Left-button editing is done here
    // instead. A mouse selection no longer reaches the primary selection.
    MouseArea {
        anchors.fill: parent
        acceptedButtons: Qt.AllButtons
        cursorShape: Qt.IBeamCursor

        property bool selecting: false

        onPressed: (mouse) => {
            if (mouse.button !== Qt.LeftButton || root.readOnly) return
            // As Qt does: a mouse drag selects, so the panel's Flickable may
            // not take it; a touch drag still scrolls the panel.
            preventStealing = mouse.source === Qt.MouseEventNotSynthesized
            // A click while composing commits the text first.
            if (root.preeditText !== "") Qt.inputMethod.commit()
            var focused = root.activeFocus
            root.forceActiveFocus(Qt.MouseFocusReason)
            var at = root.positionAt(mouse.x, mouse.y)
            if (mouse.modifiers & Qt.ShiftModifier) root.moveCursorSelection(at, TextEdit.SelectCharacters)
            else root.cursorPosition = at
            // As Qt does: a press on a focused field reopens the input panel.
            if (focused) Qt.inputMethod.show()
            selecting = true
        }
        onPositionChanged: (mouse) => {
            if (selecting) root.moveCursorSelection(root.positionAt(mouse.x, mouse.y), TextEdit.SelectCharacters)
        }
        onReleased: (mouse) => {
            if (mouse.button !== Qt.LeftButton) return
            selecting = false
            // Else the Flickable skips the next press before it gets here.
            preventStealing = false
        }
        onCanceled: { selecting = false; preventStealing = false }
        onDoubleClicked: (mouse) => {
            if (mouse.button !== Qt.LeftButton || root.readOnly) return
            root.selectWord()
            // Keep the word: a move before release would select by character.
            selecting = false
        }
    }

    Process {
        id: pasteProc
        command: [root.helperPath, "clipboard"]
        stdout: StdioCollector {
            waitForEnd: true
            onStreamFinished: root._pasted(text)
        }
    }

    // A backstop: the helper gives up after 2 seconds itself.
    Timer {
        id: pasteDeadline
        interval: 3000
        onTriggered: {
            if (!root._pasting) return
            root._pasting = false
            pasteProc.running = false
            root.pasteFailed("timeout")
        }
    }

    background: BorderSurface {
        color: Style.controlFill(root.activeFocus, root._hot, root.foreground, root.accent)
        borderSpec: root._borderSpec
        radius: Style.cornerRadius
    }
}
