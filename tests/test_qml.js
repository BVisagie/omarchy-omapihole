"use strict";

// Static checks for the rules Omarchy's plugin guide sets for QML.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const files = fs.readdirSync(ROOT).filter((name) => name.endsWith(".qml"));

function source(name) {
  // Comments may mention the old forms; only code counts.
  return fs.readFileSync(path.join(ROOT, name), "utf8").replace(/\/\/.*$/gm, "");
}

test("there are QML files to check", () => {
  assert.ok(files.includes("Panel.qml") && files.includes("BarWidget.qml"));
});

test("the palette is always read as Commons.Color", () => {
  for (const name of files) {
    const code = source(name);
    assert.doesNotMatch(code, /(?<![\w.])Color\./, `${name} reads a bare Color`);
    if (/Commons\.Color/.test(code))
      assert.match(code, /^import qs\.Commons as Commons$/m, `${name} lacks the Commons alias`);
  }
});

test("every text element renders plain text", () => {
  for (const name of files) {
    if (name === "PlainText.qml") continue;
    assert.doesNotMatch(source(name), /(^|[^\w.])Text\s*\{/, `${name} uses Text instead of PlainText`);
  }
  assert.match(source("PlainText.qml"), /textFormat:\s*Text\.PlainText/);
});

test("animations go through Style.duration", () => {
  for (const name of files) {
    assert.doesNotMatch(source(name), /duration:\s*\d/, `${name} has a fixed animation duration`);
  }
});

test("vector shapes render with CurveRenderer, not a multisampled layer", () => {
  for (const name of files) {
    const code = source(name);
    if (!/\bShape\s*\{/.test(code)) continue;
    assert.match(code, /preferredRendererType:\s*Shape\.CurveRenderer/, `${name} Shape without CurveRenderer`);
    assert.doesNotMatch(code, /layer\.(enabled|samples)/, `${name} renders a shape through a layer`);
  }
});

test("text entry never uses TextInput, which reads the clipboard on every change", () => {
  // In Qt before 6.12.1, which Omarchy 4.5 can run, a writable TextInput (and
  // TextField, built on it) fetches the clipboard text on each clipboard
  // change; TextEdit checks formats only.
  for (const name of files) {
    assert.doesNotMatch(source(name), /\b(TextField|TextInput)\s*\{/, `${name} uses a TextInput-based field`);
  }
  assert.match(source("SetupField.qml"), /^TextArea\s*\{/m);
  // A text area takes Tab as text unless KeyNavigation runs first.
  assert.match(source("SetupField.qml"), /KeyNavigation\.priority:\s*KeyNavigation\.BeforeItem/);
});

test("setup fields are read-only while the setup form is hidden", () => {
  const fields = source("Panel.qml").match(/\bSetupField\s*\{[^}]*\}/g) || [];
  assert.equal(fields.length, 4);
  for (const field of fields) {
    assert.match(field, /readOnly:\s*!root\.fieldsEditable/, "a SetupField is always writable");
  }
  assert.match(source("Panel.qml"), /fieldsEditable:\s*opened && showSetup/);
});

test("a paste reads the clipboard only through the bounded helper", () => {
  // A native paste reads the whole transfer inside the shell.
  const field = source("SetupField.qml");
  assert.match(field, /event\.matches\(StandardKey\.Paste\)\)\s*return\s*event\.accepted = true\s*root\.boundedPaste\(\)/);
  assert.match(field, /command:\s*\[root\.helperPath, "clipboard"\]/);
  assert.match(field, /ContextMenu\.menu:\s*null/, "the default text menu has a native Paste");
  // Qt's editor pastes on any middle release it gets, so it must get no mouse
  // event at all: one MouseArea over the field takes every button.
  assert.match(field, /MouseArea\s*\{[^}]*anchors\.fill:\s*parent[^}]*acceptedButtons:\s*Qt\.AllButtons/,
    "the editor can receive a middle release");
  assert.doesNotMatch(field, /propagateComposedEvents|accepted\s*=\s*false/, "a mouse event can fall through to the editor");
  for (const name of files) {
    assert.doesNotMatch(source(name), /\.paste\(\)|\bclipboard\.text\b/i, `${name} reads the clipboard natively`);
  }
  const fields = source("Panel.qml").match(/\bSetupField\s*\{[^}]*\}/g) || [];
  for (const f of fields) assert.match(f, /onPasteFailed:\s*\(reason\) => root\.pasteFailed\(reason\)/);
});

test("writes carry the settings in force when they were asked for", () => {
  const code = source("BarWidget.qml");
  for (const type of ["pause", "resume", "allow"]) {
    assert.match(code, new RegExp(`enqueue\\(\\{ type: "${type}"[^}]*boundEnv: helperEnv\\(null\\) \\}\\)`), `${type} is not bound`);
  }
  assert.match(code, /var bound = action\.boundEnv \|\| helperEnv\(action\)/);
});

test("only writes that had to wait start with reuse-only authentication", () => {
  const code = source("BarWidget.qml");
  const enqueue = code.slice(code.indexOf("function enqueue"), code.indexOf("function startAction"));
  assert.match(enqueue, /if \(next\.indexOf\(action\) >= 0\) action\.queued = true\s+pendingActions = next/);
  assert.match(code, /env\.OMAPIHOLE_REUSE_ONLY = Model\.reuseSessionOnly\(action\) \? "1" : ""/);
  assert.equal((code.match(/OMAPIHOLE_REUSE_ONLY/g) || []).length, 1);
});

test("a session refusal shows a notice for the original settings and leaves the snapshot alone", () => {
  const code = source("BarWidget.qml");
  const fn = code.slice(code.indexOf("function applyHelperOutput"), code.indexOf("function drainQueue"));
  const refusal = /if \(result\.refused === "session"\) \{([^}]+)\}/.exec(fn);
  assert.ok(refusal, "no session refusal branch");
  const guard = "if (inFlightKey !== connectionKey) return";
  assert.ok(fn.indexOf(guard) >= 0 && refusal.index > fn.indexOf(guard));
  assert.ok(refusal.index < fn.indexOf("Model.nextBackoff"));
  assert.ok(refusal.index < fn.indexOf("snapshot = next"));
  assert.match(refusal[1], /result\.sent === true[\s\S]*notice\.sessionEndedAfterWrite[\s\S]*notice\.sessionEnded/);
  assert.match(refusal[1], /return\s*$/);
  assert.doesNotMatch(refusal[1], /\b(?:enqueue|queueAction)\b/);
});

test("a result is dropped before any side effect when the settings changed", () => {
  const code = source("BarWidget.qml");
  const fn = code.slice(code.indexOf("function applyHelperOutput"), code.indexOf("function drainQueue"));
  const guard = fn.indexOf("if (inFlightKey !== connectionKey) return");
  assert.ok(guard > 0, "no connection guard");
  for (const effect of ["Model.nextBackoff", "flash(", "snapshot = next"]) {
    assert.ok(fn.indexOf(effect) > guard, `${effect} runs before the guard`);
  }
  assert.match(code, /next\.key !== connectionKey/, "peers adopt by connection key");
  assert.match(code, /onConnectionKeyChanged:[\s\S]*Model\.connectingSnapshot\(connectionKey\)/);
});

test("Allow confirms only under the connection it was armed under", () => {
  const panel = source("Panel.qml");
  assert.match(panel, /allowArmed = \{ domain: domain, key: connectionKey \}/);
  assert.match(panel, /allowArmed\.key === connectionKey/);
  assert.match(panel, /hostWidget\.allow\(domain, key\)/);
  assert.match(panel, /onConnectionKeyChanged: \{\s*allowArmed = null/);
  assert.match(source("BarWidget.qml"), /key !== connectionKey\) return/);
  // While armed, the row shows the whole domain.
  assert.match(panel, /elide: blockedRow\.armed \? Text\.ElideNone/);
});

test("Test connection saves exactly what it tested, from its own result", () => {
  const panel = source("Panel.qml");
  assert.match(panel, /pingResult\.id !== testId/);
  assert.match(panel, /testId = hostWidget\.pingWith\(testedFields\)/);
  assert.match(panel, /!sameFields\(testedFields, draftFields\(\)\)/);
  const onResult = panel.slice(panel.indexOf("onPingResultChanged"), panel.indexOf("function isArmed"));
  assert.doesNotMatch(onResult, /saveDrafts\(\)/);
  assert.match(onResult, /url: testedFields\.url/);
});

test("no private text goes on a process's argv", () => {
  const widget = source("BarWidget.qml");
  assert.doesNotMatch(widget, /execArgv\(\["wl-copy"/);
  assert.match(widget, /command: \["wl-copy"\]/);
  assert.match(widget, /write\(pending\)/);
  assert.match(widget, /argv = \[helperPath, "allow"\]/);
  assert.match(widget, /env\.OMAPIHOLE_DOMAIN = /);
});

test("the watchdog stops a stuck helper and finishes one that already stopped", () => {
  const widget = source("BarWidget.qml");
  assert.match(widget, /helperProc\.signal\(15\)/);
  assert.match(widget, /helperProc\.signal\(9\)/);
  const watchdog = widget.slice(widget.indexOf("id: watchdog"), widget.indexOf("id: killTimer"));
  assert.match(watchdog, /if \(!helperProc\.running\) \{\s*root\.finishRun\(root\.runSeq,.*"helper stopped"\)\)\s*return/);
  const start = widget.slice(widget.indexOf("function startAction"), widget.indexOf("function applyHelperOutput"));
  assert.match(start, /watchdog\.restart\(\)\s+helperProc\.running = true/);
});

test("the helper finishes a run after either exit or failed start", () => {
  const widget = source("BarWidget.qml");
  assert.match(widget, /onStarted: root\.helperStarted = true/);
  assert.match(widget, /onExited: root\.finishRun\(root\.runSeq, ""\)/);
  assert.match(widget, /onRunningChanged: if \(!running && !root\.helperStarted\)\s+root\.finishRun\(root\.runSeq,.*"helper failed to start"\)\)/);
});

test("finishRun schedules one drain and preserves any answer from the helper", () => {
  const widget = source("BarWidget.qml");
  const finish = widget.slice(widget.indexOf("function finishRun"), widget.indexOf("onBarChanged:"));
  assert.match(widget, /property bool runFinished: true/);
  assert.match(finish, /if \(runSeq === 0 \|\| seq !== runSeq \|\| runFinished\) return\s+runFinished = true/);
  assert.match(finish, /if \(failure && !helperAnswered\) \{\s*helperFailure = failure\s*applyHelperOutput\(""\)/);
  assert.match(widget, /function applyHelperOutput\(raw\) \{\s*helperAnswered = true\s/);
  assert.match(finish, /Qt\.callLater\(root\.drainQueue, seq\)/);
  assert.equal((widget.match(/\bdrainQueue\b/g) || []).length, 2, "one declaration and one deferred call");
});

test("actions queue until the finished run's own drain clears its state", () => {
  const widget = source("BarWidget.qml");
  const enqueue = widget.slice(widget.indexOf("function enqueue"), widget.indexOf("function startAction"));
  const drain = widget.slice(widget.indexOf("function drainQueue"), widget.indexOf("function finishRun"));
  assert.match(enqueue, /if \(helperProc\.running \|\| inFlight !== ""\) \{/);
  assert.match(drain, /function drainQueue\(seq\) \{\s*if \(seq !== runSeq \|\| !runFinished\) return/);
  assert.doesNotMatch(drain, /helperProc\.running/);
  assert.match(drain, /inFlight = ""/);
  assert.equal((widget.match(/\binFlight = ""/g) || []).length, 1);
});

test("setup fields cap their text and empty their undo history", () => {
  const field = source("SetupField.qml");
  assert.match(field, /readonly property int maxChars: 4096/);
  assert.match(field, /remove\(maxChars, length\)/);
  // Two assignments that each change the text: one equal to it does nothing.
  assert.match(field, /text = t === "" \? " " : ""\s*\n\s*text = t/);
  assert.match(field, /onActiveFocusChanged:[\s\S]*Qt\.inputMethod\.commit\(\)[\s\S]*resetHistory\(\)/);
  assert.match(field, /if \(preeditText !== ""\) return/);
  assert.match(field, /pasteFailed\("field-full"\)/);
  // A composition is committed before the paste target is taken.
  assert.match(field, /function boundedPaste\(\) \{[^}]*\}?[\s\S]*?Qt\.inputMethod\.commit\(\)\s*\n\s*_pasting = true/);
});

test("only the test's own exit ends Testing…", () => {
  const widget = source("BarWidget.qml");
  assert.match(widget, /if \(root\.inFlight === "ping"\) root\.pinging = false/);
  assert.doesNotMatch(widget, /^\s*root\.pinging = false$/m);
});

// The functions Omarchy 4.6's PluginBarApi provides (Ui/PluginBarApi.qml).
// Anything else, such as 4.5's setCenterHoverRevealSuppressed, may be gone:
// calling a missing one throws, and inside close() that left the panel open
// with the keyboard held.
const BAR_API = new Set([
  "showTooltip", "hideTooltip", "registerClickTarget", "unregisterClickTarget",
  "requestPopout", "releasePopout", "notePopoutCard", "popoutCardFor",
  "switchPanelFrom", "targetBelongsToWindow", "moduleWidgets", "run",
]);

// The functions PluginShellApi provides (services/PluginShellApi.qml), the
// same in Omarchy 4.5 and 4.6.
const SHELL_API = new Set([
  "serviceFor", "firstPartyServiceFor", "pluginShellForBarEntry", "summon", "hide",
  "toggle", "isPluginOpen", "updateEntryInline", "mutateShellConfig",
]);

function checkCalls(pattern, api, guardFor, what) {
  for (const name of files) {
    const lines = source(name).split("\n");
    lines.forEach((line, i) => {
      for (const m of line.matchAll(pattern)) {
        if (api.has(m[1])) continue;
        const context = (lines[i - 1] || "") + "\n" + line;
        assert.match(context, guardFor(m[1]), `${name}:${i + 1} calls ${what}.${m[1]} unguarded`);
      }
    });
  }
}

test("a bar function outside Omarchy 4.6's API is called only where it exists", () => {
  checkCalls(/\bbar\.([A-Za-z_$][\w$]*)\s*\(/g, BAR_API,
    (fn) => new RegExp(`typeof root\\.bar\\.${fn} === "function"`), "bar");
});

test("a shell function outside the shell API is called only where it exists", () => {
  checkCalls(/\bshell\.([A-Za-z_$][\w$]*)\s*\(/g, SHELL_API,
    (fn) => new RegExp(`typeof root\\.bar\\.shell\\.${fn} === "function"`), "shell");
  // The calls this plugin makes are in it, and each is still checked, since
  // the bar may have no shell: "=== function" just before the call, or
  // "!== function" and return at the top of the same function.
  for (const name of files) {
    const code = source(name);
    for (const m of code.matchAll(/root\.bar\.shell\.(\w+)\(/g)) {
      assert.ok(SHELL_API.has(m[1]), `${name}: shell.${m[1]} is not in the shell API`);
      const fnStart = code.lastIndexOf("function ", m.index);
      const before = code.slice(fnStart, m.index);
      assert.match(before, new RegExp(`typeof root\\.bar\\.shell\\.${m[1]} [=!]== "function"`),
        `${name}: a call to shell.${m[1]} is not checked in its own function`);
    }
  }
});

test("the panel shows or hides before anything else that could throw", () => {
  const panel = source("Panel.qml");
  assert.match(panel, /function close\(\) \{\s*root\.controller\.hide\(\)/);
  assert.match(panel, /function open\(\) \{\s*root\.controller\.show\(\)/);
  assert.match(panel, /function openFromHotkey\(\) \{\s*root\.controller\.show\(\)/);
});

test("the pause buttons come from Model.PAUSE_SECONDS, one label each", () => {
  const Model = require("../Model.js");
  const panel = source("Panel.qml");
  const labels = /readonly property var pauseLabels: \[([\s\S]*?)\n\s*\]/.exec(panel);
  assert.ok(labels, "no pauseLabels list");
  assert.equal((labels[1].match(/tr\("pause\./g) || []).length, Model.PAUSE_SECONDS.length);
  assert.match(panel, /Model\.PAUSE_SECONDS\.map\(/);
  const run = panel.slice(panel.indexOf("function runChip"), panel.indexOf("function activateFocusedChip"));
  assert.match(run, /Model\.PAUSE_SECONDS\.indexOf\(secs\) >= 0\) hostWidget\.pause\(secs\)/);
  assert.doesNotMatch(run, /"(30|300|900|3600)"/, "runChip hard-codes a duration");
});

test("IPC open, close and toggle go through the shell, with a local fallback", () => {
  const widget = source("BarWidget.qml");
  const cases = [
    ["ipcOpen", "summon", 'root.moduleName, ""', "root.open()"],
    ["ipcClose", "hide", "root.moduleName", "root.close()"],
    ["ipcToggle", "toggle", 'root.moduleName, ""', "root.togglePanel()"],
  ];
  for (const [fn, call, args, fallback] of cases) {
    const body = new RegExp(`function ${fn}\\(\\) \\{([\\s\\S]*?)\\n    \\}`).exec(widget);
    assert.ok(body, `no ${fn}`);
    const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    // The fallback runs when the call is missing or returns false.
    assert.match(body[1], new RegExp(
      `if \\(!\\(root\\.bar && root\\.bar\\.shell && typeof root\\.bar\\.shell\\.${call} === "function"` +
      `\\s*&& root\\.bar\\.shell\\.${call}\\(${esc(args)}\\)\\)\\)\\s*${esc(fallback)}`), `${fn} is not routed`);
  }
  const ipc = widget.slice(widget.indexOf("IpcHandler {"), widget.indexOf("id: helperProc"));
  assert.match(ipc, /function open\(\): void \{ root\.ipcOpen\(\) \}/);
  assert.match(ipc, /function close\(\): void \{ root\.ipcClose\(\) \}/);
  assert.match(ipc, /function show\(\): void \{ root\.ipcOpen\(\) \}/);
  assert.match(ipc, /function hide\(\): void \{ root\.ipcClose\(\) \}/);
  assert.match(ipc, /function toggle\(\): void \{ root\.ipcToggle\(\) \}/);
});

// The panel's body is KeyboardPanel's lazy content: built on first open, not
// on every monitor at shell start. Root code reaches into it only as body.
function panelParts() {
  const panel = source("Panel.qml");
  const start = panel.indexOf("content: PanelKeyCatcher {");
  assert.ok(start > 0, "the body is not lazy content");
  return { panel, rootCode: panel.slice(0, start), content: panel.slice(start) };
}

test("the panel body is built lazily, and holds the key catcher and every field", () => {
  const { panel, rootCode, content } = panelParts();
  assert.match(panel, /focusTarget: panel\.loadedContent/);
  assert.match(panel, /contentHeight: panel\.fittedContentHeight\(panel\.loadedContentHeight\)/);
  assert.match(panel, /readonly property Item body: panel\.loadedContent/);
  assert.match(content, /implicitHeight: bodyColumn\.implicitHeight/);
  assert.equal((panel.match(/\bPanelKeyCatcher\s*\{/g) || []).length, 1);
  assert.doesNotMatch(rootCode, /\bSetupField\s*\{/);
  for (const id of ["urlField", "passwordField", "dashboardField", "caField"]) {
    assert.match(content, new RegExp(`property alias ${id}: ${id}\\b`), `no alias for ${id}`);
  }
});

test("root code reaches the body's items only through root.body, and checks it first", () => {
  const { rootCode, content } = panelParts();
  const bodyIds = [...content.matchAll(/\bid:\s*(\w+)/g)].map((m) => m[1]);
  assert.ok(bodyIds.includes("urlField") && bodyIds.includes("sparkline"));
  const ids = new RegExp(`\\b(${bodyIds.join("|")})\\b`, "g");
  for (const m of rootCode.matchAll(ids)) {
    const before = rootCode.slice(Math.max(0, m.index - 10), m.index);
    assert.match(before, /root\.body\.$/, `root code reaches ${m[1]} directly`);
  }
  const focus = rootCode.split("\n").filter((l) => /forceActiveFocus\(/.test(l));
  assert.equal(focus.length, 6);
  for (const line of focus) {
    assert.match(line, /if \([^)]*root\.body\b[^)]*\) root\.body(\.\w+)?\.forceActiveFocus\(\)/, `unguarded: ${line.trim()}`);
  }
  const sync = /function syncFields\(\) \{\s*if \(!root\.body\) return/;
  assert.match(rootCode, sync);
  assert.match(rootCode, /function loadDrafts\(\) \{[\s\S]*?syncFields\(\)\s*\}/);
  assert.match(rootCode, /onBodyChanged: if \(body\) \{\s*syncFields\(\)/);
});

test("the pause buttons sit under a heading and share the row equally", () => {
  const panel = source("Panel.qml");
  const section = panel.slice(panel.indexOf('"panel.pauseHeading"') - 400, panel.indexOf("model: root.blockedList"));
  assert.match(section, /Column \{\s*visible: root\.shownState === "enabled" \|\| root\.shownState === "disabled"/);
  assert.match(section, /PanelSectionHeader \{\s*visible: root\.shownState === "enabled"\s*text: root\.tr\("panel\.pauseHeading", "pause blocking"\)/);
  assert.match(section, /id: pauseRow\s*width: parent\.width/);
  assert.match(section, /width: root\.chips\.length > 1\s*\? Math\.max\(0, \(pauseRow\.width - pauseRow\.spacing \* \(root\.chips\.length - 1\)\) \/ root\.chips\.length\)\s*: implicitWidth/);
});

test("the chart's key draws its swatches from the chart itself", () => {
  const panel = source("Panel.qml");
  const spark = source("Sparkline.qml");
  assert.match(spark, /readonly property real mutedAlpha: 0\.45/);
  assert.match(spark, /ctx\.globalAlpha = root\.mutedAlpha/);
  assert.doesNotMatch(spark, /globalAlpha = 0\.\d/);
  const legend = panel.slice(panel.indexOf("id: sparkLegend"), panel.indexOf("id: sparkEnd"));
  assert.match(legend, /color: sparkline\.mutedColor\s*opacity: sparkline\.mutedAlpha/);
  assert.match(legend, /color: sparkline\.accentColor/);
  assert.match(legend, /panel\.legendQueries/);
  assert.match(legend, /panel\.legendBlocked/);
});

test("the chart's key hides by opacity, so its width stays measurable", () => {
  const panel = source("Panel.qml");
  const legend = panel.slice(panel.indexOf("id: sparkLegend"), panel.indexOf("id: sparkEnd"));
  assert.match(legend, /opacity: fits \? 1 : 0/);
  assert.doesNotMatch(legend, /visible:[^\n]*fits/);
  assert.match(legend, /fits: Math\.max\(sparkStart\.implicitWidth, sparkEnd\.implicitWidth\) \* 2\s*\+ implicitWidth \+ Style\.space\(16\) <= parent\.width/);
});

test("the panel handles every key its footer names, in the same states", () => {
  const panel = source("Panel.qml");
  const keys = panel.slice(panel.indexOf("function handleTextKey"), panel.indexOf("onOpenedChanged"));
  assert.match(keys, /t === "r" \|\| t === "R"/);
  assert.match(keys, /Model\.pauseSecondsForKey\(t\)\s*if \(pause && canControl && !showSetup\)/);
  assert.match(keys, /\(t === "e" \|\| t === "E"\) && holeOpen && !showSetup/);
  assert.match(keys, /t === "o" \|\| t === "O"/);
  assert.match(keys, /t === "s" \|\| t === "S"/);
  assert.match(panel, /text: Model\.keysLine\(root\.shownState, root\.loc\)/);
});
