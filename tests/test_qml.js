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
  // Before Qt 6.12.1 a writable TextInput (and TextField, built on it) fetches
  // the clipboard text on each clipboard change; TextEdit checks formats only.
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
  assert.match(code, /var env = action\.boundEnv \|\| helperEnv\(action\)/);
});
