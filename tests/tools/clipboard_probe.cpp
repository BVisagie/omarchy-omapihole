// Part 1 counts how often a text field fetches the clipboard text when it
// becomes writable and then sees two clipboard changes, without any paste.
// Before Qt 6.12.1 (qtdeclarative bcbfae67) a writable TextInput fetches it
// each time; TextEdit, which SetupField.qml is built on, only checks formats.
//
// Part 2 loads the real SetupField.qml, with stand-ins for the shell's
// modules, and counts the clipboard fetches of an explicit paste: Ctrl+V and
// Shift+Insert. A plain TextArea fetches on each; SetupField must fetch on
// none and hand the keys to the helper instead.
//
// Part 3 replays mouse gestures. Qt's editor pastes the primary selection on
// any middle release it receives, even one whose press it never saw, so
// SetupField's editor must receive no mouse event at all, and read nothing.
// A plain TextArea receives them, and reads on the gestures that paste.
//
// Then it checks that clicks, drags, Shift+click, double-click and Tab still
// edit SetupField as usual, and that in a Flickable a mouse drag selects and
// a touch swipe still scrolls (offscreen only). It feeds SetupField helper
// answers and checks what lands in the field, and that a right click opens
// no menu with a Paste item. (Qt Quick text items take no drops.)
//
// Last, it checks the field's memory bounds: at most 4096 characters, an
// undo history emptied after a paste, on leaving the field and every 100
// edits, including after thousands of pastes or edits, and never while an
// input method is composing.
//
// Run from the repository root:
//
//   g++ -std=c++17 -fPIC tests/tools/clipboard_probe.cpp -o /tmp/clipboard_probe \
//       $(pkg-config --cflags --libs Qt6Quick Qt6Qml Qt6Gui Qt6Test) && /tmp/clipboard_probe
//
// It runs offscreen when QT_QPA_PLATFORM is empty. The offscreen platform has
// no primary selection, so part 3 then counts only the editor's mouse events.
// For the clipboard reads too, run it again in a Wayland session with
// QT_QPA_PLATFORM=wayland: no window is shown, but it takes the primary
// selection for a moment.
//
// Qt 6.12.0 prints 3 for TextInput and TextField, 0 for TextEdit and TextArea
// in part 1, "plain 1, SetupField 0" for each paste in part 2, and in part 3
// "SetupField 0 reads, 0 events" for every gesture.
#include <QGuiApplication>
#include <QClipboard>
#include <QInputMethodEvent>
#include <QQuickTextDocument>
#include <QTextDocument>
#include <QDir>
#include <QFile>
#include <QKeyEvent>
#include <QMimeData>
#include <QPointer>
#include <QQmlComponent>
#include <QQmlEngine>
#include <QQuickItem>
#include <QQuickWindow>
#include <QTemporaryDir>
#include <QTest>
#include <cstdio>
#include <functional>

class Counting : public QMimeData { public:
  explicit Counting(const QString &t){ setText(t); setData("text/plain;charset=utf-8", t.toUtf8()); }
  mutable int n = 0;
protected: QVariant retrieveData(const QString &m, QMetaType t) const override { ++n; return QMimeData::retrieveData(m,t); } };

static int probe(QQmlEngine &e, const char *qml) {
  QQmlComponent c(&e); c.setData(qml, QUrl()); QObject *o = c.create();
  if (!o) { fprintf(stderr, "%s\n", qPrintable(c.errorString())); return -1; }
  auto *cb = QGuiApplication::clipboard();
  QPointer<Counting> d = new Counting("hello"); cb->setMimeData(d); d->n = 0;
  o->setProperty("readOnly", false);           // as when the form opens
  QMetaObject::invokeMethod(cb, "dataChanged", Qt::DirectConnection); // offer changes
  QMetaObject::invokeMethod(cb, "dataChanged", Qt::DirectConnection);
  int r = d ? d->n : -2; delete o; return r; }

// Just enough of the shell's modules for SetupField.qml to load.
static const char *kStubs[][2] = {
  {"Quickshell/Io/qmldir", "module Quickshell.Io\nProcess 1.0 Process.qml\nStdioCollector 1.0 StdioCollector.qml\n"},
  {"Quickshell/Io/Process.qml", "import QtQml\nQtObject { property var command: []; property bool running: false; property QtObject stdout }\n"},
  {"Quickshell/Io/StdioCollector.qml", "import QtQml\nQtObject { property bool waitForEnd; property string text; signal streamFinished() }\n"},
  {"qs/Commons/qmldir", "module qs.Commons\nsingleton Color 1.0 Color.qml\nsingleton Style 1.0 Style.qml\nsingleton Border 1.0 Border.qml\n"},
  {"qs/Commons/Color.qml", "pragma Singleton\nimport QtQuick\nQtObject { property color foreground: \"white\"; property color accent: \"blue\" }\n"},
  {"qs/Commons/Style.qml", "pragma Singleton\nimport QtQuick\nQtObject {\n"
     " property var font: ({ family: \"sans\", body: 13 }); property var spacing: ({ controlPaddingX: 8, inputPaddingY: 4 }); property real cornerRadius: 0\n"
     " function selectionFillFor(f, a) { return a } function controlFill(f, h, fg, a) { return \"black\" } }\n"},
  {"qs/Commons/Border.qml", "pragma Singleton\nimport QtQuick\nQtObject { function controlSpec() { return ({}) }"
     " function left() { return 1 } function right() { return 1 } function top() { return 1 } function bottom() { return 1 } }\n"},
  {"qs/Ui/qmldir", "module qs.Ui\nBorderSurface 1.0 BorderSurface.qml\n"},
  {"qs/Ui/BorderSurface.qml", "import QtQuick\nRectangle { property var borderSpec }\n"},
};

// Mouse events that reach the editor itself, not the items inside it.
class EditorEvents : public QObject { public:
  int n = 0;
protected: bool eventFilter(QObject *, QEvent *e) override {
  auto t = e->type();
  n += t == QEvent::MouseButtonPress || t == QEvent::MouseButtonRelease || t == QEvent::MouseButtonDblClick;
  return false; } };

struct Field { QQuickItem *item = nullptr; QQuickWindow *window = nullptr; EditorEvents *events = nullptr; };

static Field makeField(QQmlEngine &e, const QUrl &url) {
  Field f; QQmlComponent c(&e, url); QObject *o = c.create();
  if (!o) { fprintf(stderr, "%s\n", qPrintable(c.errorString())); return f; }
  f.window = new QQuickWindow; f.window->resize(320, 60);
  if (QGuiApplication::platformName() == "offscreen") f.window->show();
  f.item = qobject_cast<QQuickItem *>(o);
  f.item->setParentItem(f.window->contentItem()); f.item->setSize(QSizeF(300, 40));
  f.item->setProperty("readOnly", false); f.item->forceActiveFocus();
  f.events = new EditorEvents; f.item->installEventFilter(f.events);
  return f; }

static void key(Field &f, int k, Qt::KeyboardModifiers m, const QString &t = {}) {
  QKeyEvent press(QEvent::KeyPress, k, m, t), release(QEvent::KeyRelease, k, m, t);
  QCoreApplication::sendEvent(f.window, &press); QCoreApplication::sendEvent(f.window, &release); }

static void mouse(Field &f, QEvent::Type t, Qt::MouseButton b, Qt::MouseButtons held,
                  QPointF at = QPointF(40, 20), Qt::KeyboardModifiers m = Qt::NoModifier) {
  QMouseEvent e(t, at, f.window->mapToGlobal(at), b, held, m);
  QCoreApplication::sendEvent(f.window, &e); }

// Clipboard fetches for a key paste, and the field text afterwards.
static int reads(Field &f, int k, Qt::KeyboardModifiers m, QString *text) {
  auto *cb = QGuiApplication::clipboard();
  QPointer<Counting> d = new Counting("pasted"); cb->setMimeData(d); d->n = 0;
  if (cb->mimeData() != d) return -3;   // could not own it
  f.item->setProperty("text", QString()); f.item->setProperty("_pasting", false);
  key(f, k, m);
  *text = f.item->property("text").toString();
  return d ? d->n : -2; }

using Gesture = std::function<void(Field &)>;
const auto P = QEvent::MouseButtonPress, R = QEvent::MouseButtonRelease, M = QEvent::MouseMove,
           D = QEvent::MouseButtonDblClick;
const auto L = Qt::LeftButton, Mid = Qt::MiddleButton, Rt = Qt::RightButton;
const Qt::MouseButtons none = Qt::NoButton;
const QPointF outside(310, 55);   // in the window, beside the field

struct Case { const char *name; bool pastes; Gesture run; };
static const Case kGestures[] = {
  {"middle click", true, [](Field &f) { mouse(f, P, Mid, Mid); mouse(f, R, Mid, none); }},
  {"shift+middle click", true, [](Field &f) {
     mouse(f, P, Mid, Mid, {40, 20}, Qt::ShiftModifier); mouse(f, R, Mid, none, {40, 20}, Qt::ShiftModifier); }},
  {"middle double-click", true, [](Field &f) {
     mouse(f, P, Mid, Mid); mouse(f, R, Mid, none); mouse(f, P, Mid, Mid); mouse(f, D, Mid, Mid); mouse(f, R, Mid, none); }},
  {"left held, middle click", true, [](Field &f) {
     mouse(f, P, L, L); mouse(f, P, Mid, L | Mid); mouse(f, R, Mid, L); mouse(f, R, L, none); }},
  {"left+middle, left up first", true, [](Field &f) {
     mouse(f, P, L, L); mouse(f, P, Mid, L | Mid); mouse(f, R, L, Mid); mouse(f, R, Mid, none); }},
  {"right held, middle click", true, [](Field &f) {
     mouse(f, P, Rt, Rt); mouse(f, P, Mid, Rt | Mid); mouse(f, R, Rt, Mid); mouse(f, R, Mid, none); }},
  // The finding: a left drag leaves the field, the middle press lands where
  // nothing takes it, and the editor holding the mouse gets the release.
  {"left drag out, middle", true, [](Field &f) {
     mouse(f, P, L, L); mouse(f, M, Qt::NoButton, L, outside); mouse(f, P, Mid, L | Mid, outside);
     mouse(f, R, L, Mid, outside); mouse(f, R, Mid, none, outside); }},
  {"left drag out, middle, back", true, [](Field &f) {
     mouse(f, P, L, L); mouse(f, M, Qt::NoButton, L, outside); mouse(f, P, Mid, L | Mid, outside);
     mouse(f, M, Qt::NoButton, L | Mid); mouse(f, R, L, Mid); mouse(f, R, Mid, none); }},
  {"middle press read-only", true, [](Field &f) {
     f.item->setProperty("readOnly", true); mouse(f, P, Mid, Mid);
     f.item->setProperty("readOnly", false); mouse(f, R, Mid, none); }},
  {"middle held, left click", false, [](Field &f) {
     mouse(f, P, Mid, Mid); mouse(f, P, L, L | Mid); mouse(f, R, Mid, L); mouse(f, R, L, none); }},
  {"middle from outside", false, [](Field &f) {
     mouse(f, P, Mid, Mid, outside); mouse(f, M, Qt::NoButton, Mid); mouse(f, R, Mid, none); }},
};

// Primary-selection fetches during one gesture (-1 without a primary
// selection), the editor's mouse events, and the field text afterwards.
static int gesture(Field &f, const Case &g, int *events, QString *text) {
  auto *cb = QGuiApplication::clipboard();
  QPointer<Counting> d;
  if (cb->supportsSelection()) {
    d = new Counting("pasted"); cb->setMimeData(d, QClipboard::Selection); d->n = 0;
    if (cb->mimeData(QClipboard::Selection) != d) return -3;   // could not own it
  }
  f.item->setProperty("text", QString()); f.item->setProperty("readOnly", false);
  f.item->setProperty("_pasting", false); f.item->forceActiveFocus();
  f.events->n = 0;
  g.run(f);
  *events = f.events->n;
  // A right press opens the plain field's text menu, which would take the
  // next gesture.
  for (QObject *o : f.item->findChildren<QObject *>())
    if (o->inherits("QQuickPopup")) o->setProperty("visible", false);
  *text = f.item->property("text").toString();
  int n = !cb->supportsSelection() ? -1 : d ? d->n : -2;
  if (cb->supportsSelection()) cb->clear(QClipboard::Selection);
  return n; }

static QPointF charAt(Field &f, int pos) {
  QRectF r; QMetaObject::invokeMethod(f.item, "positionToRectangle", Q_RETURN_ARG(QRectF, r), Q_ARG(int, pos));
  return QPointF(r.x() + 1, r.center().y()); }

// In the panel the fields sit in a Flickable, which must not take a mouse
// drag that selects, and must still scroll on a touch swipe over a field.
// Run first: the synthetic mouse events of the other checks upset touch.
static int flickChecks(QQmlEngine &e) {
  int failures = 0;
  auto check = [&](const char *what, bool ok) {
    failures += !ok; printf("%-28s %s\n", what, ok ? "ok" : "FAIL"); };
  {
    QQmlComponent fc(&e);
    fc.setData("import QtQuick\nFlickable {\n width: 300; height: 140; contentWidth: 300; contentHeight: 900\n"
               " property alias field: field\n SetupField { id: field; width: 300 }\n}\n",
               QUrl::fromLocalFile(QDir::current().filePath("probe_flick.qml")));
    auto *flick = qobject_cast<QQuickItem *>(fc.create());
    if (!flick) { fprintf(stderr, "%s\n", qPrintable(fc.errorString())); return 1; }
    QQuickWindow w; w.resize(320, 160); if (QGuiApplication::platformName() == "offscreen") w.show();
    flick->setParentItem(w.contentItem());
    Field ff{qobject_cast<QQuickItem *>(flick->property("field").value<QObject *>()), &w};
    ff.item->setProperty("readOnly", false);
    ff.item->setProperty("text", QString("https://pi.hole/").repeated(30));   // wraps to several lines
    QPointF from = charAt(ff, 90), to = charAt(ff, 4);
    mouse(ff, P, L, L, from);
    for (int i = 1; i <= 10; ++i) mouse(ff, M, Qt::NoButton, L, from + (to - from) * i / 10.0);
    mouse(ff, R, L, none, to);
    check("drag selects in a Flickable", ff.item->property("selectionStart").toInt() == 4
          && ff.item->property("selectionEnd").toInt() == 90 && flick->property("contentY").toReal() == 0);
    // A touch swipe over the field, even after a mouse drag, scrolls. Only
    // offscreen, where the window is shown.
    if (QGuiApplication::platformName() != "offscreen") {
      printf("touch swipe                  not probed: window not shown\n"); delete flick; return failures; }
    static QPointingDevice *touch = QTest::createTouchDevice();
    QTest::qWait(100);
    auto seq = QTest::touchEvent(&w, touch, false);
    seq.press(0, QPoint(150, 120), &w).commit(); QTest::qWait(25);
    for (int y : {100, 80, 60, 40, 20}) { seq.move(0, QPoint(150, y), &w).commit(); QTest::qWait(25); }
    seq.release(0, QPoint(150, 20), &w).commit(); QTest::qWait(40);
    check("touch swipe scrolls after a drag", flick->property("contentY").toReal() > 0);
    delete flick;
  }

  return failures; }

static int undoSteps(QObject *f) {
  auto *doc = f->property("textDocument").value<QQuickTextDocument *>();
  return doc ? doc->textDocument()->availableUndoSteps() : -1;
}

// The field's text and undo history stay bounded, however it is used.
static int boundsChecks(Field &setup, const std::function<void()> &ask,
                        const std::function<void(const char *)> &answer) {
  int failures = 0;
  QObject *f = setup.item;
  // Let focus changes still queued from the earlier checks land first.
  QCoreApplication::processEvents();
  setup.window->requestActivate();
  QCoreApplication::processEvents();
  setup.item->forceActiveFocus();
  auto check = [&](const char *name, bool ok, const QString &detail) {
    failures += !ok;
    printf("%-26s %s  %s\n", name, qPrintable(detail), ok ? "ok" : "FAIL");
  };
  f->setProperty("text", QString(5000, 'x'));
  int len = f->property("text").toString().size();
  check("cap on load", len == 4096, QString::number(len));
  f->setProperty("text", QString(4090, 'x')); f->setProperty("cursorPosition", 4090);
  ask(); answer("{\"ok\":true,\"text\":\"0123456789\"}");
  check("paste past the cap", f->property("text").toString().size() == 4090, "field unchanged");

  // Thousands of select-all pastes of 4000 characters.
  const QByteArray a = "{\"ok\":true,\"text\":\"" + QByteArray(4000, 'a') + "\"}";
  const QByteArray b = "{\"ok\":true,\"text\":\"" + QByteArray(4000, 'b') + "\"}";
  int most = 0;
  for (int i = 0; i < 8192; ++i) {
    QMetaObject::invokeMethod(f, "selectAll");
    ask(); answer(i % 2 ? b.constData() : a.constData());
    most = qMax(most, undoSteps(f));
  }
  check("8192 pastes, undo steps", most == 0, QString::number(most));

  // Thousands of ordinary edits: select all, type over it.
  most = 0;
  for (int i = 0; i < 8192; ++i) {
    QMetaObject::invokeMethod(f, "selectAll");
    key(setup, Qt::Key_X, Qt::NoModifier, i % 2 ? "x" : "y");
    QCoreApplication::processEvents();
    most = qMax(most, undoSteps(f));
  }
  // Typing over a selection is two steps: the removal and the insertion.
  check("8192 edits, most undo steps", most > 0 && most <= 200, QString::number(most));

  // A reset changes nothing visible, and also works on an empty field.
  for (const QString &t : {QStringLiteral("http://pi.hole/admin"), QString()}) {
    f->setProperty("text", "seed"); key(setup, Qt::Key_X, Qt::NoModifier, "x");
    f->setProperty("text", t);
    key(setup, Qt::Key_A, Qt::NoModifier, "a"); key(setup, Qt::Key_Backspace, Qt::NoModifier);
    QMetaObject::invokeMethod(f, "select", Q_ARG(int, t.size()), Q_ARG(int, 0));
    int before = undoSteps(f);
    QMetaObject::invokeMethod(f, "resetHistory");
    bool same = f->property("text").toString() == t && f->property("selectionStart").toInt() == 0
                && f->property("selectionEnd").toInt() == t.size() && f->property("cursorPosition").toInt() == 0;
    check(t.isEmpty() ? "reset, empty field" : "reset, same text", before > 0 && undoSteps(f) == 0 && same,
          QString("%1 -> %2 steps").arg(before).arg(undoSteps(f)));
  }

  // Leaving the field empties the history.
  f->setProperty("text", "http://pi.hole"); f->setProperty("cursorPosition", 14);
  key(setup, Qt::Key_X, Qt::NoModifier, "x");
  QQuickItem other(setup.window->contentItem());
  other.setFocus(true); other.forceActiveFocus();
  check("focus loss", undoSteps(f) == 0, QString::number(undoSteps(f)) + " steps");
  setup.item->forceActiveFocus();

  // The 100-edit reset waits while an input method is composing.
  f->setProperty("text", ""); QMetaObject::invokeMethod(f, "resetHistory");
  for (int i = 0; i < 99; ++i) key(setup, Qt::Key_X, Qt::NoModifier, "x");
  QCoreApplication::processEvents();
  QInputMethodEvent compose("nextpre", {});
  compose.setCommitString("a");
  QCoreApplication::sendEvent(f, &compose);
  QCoreApplication::processEvents();
  QString pre = f->property("preeditText").toString();
  check("100th edit while composing", pre == "nextpre" && undoSteps(f) > 0, "preedit \"" + pre + "\"");
  QInputMethodEvent done(QString(), {});
  done.setCommitString("b");
  QCoreApplication::sendEvent(f, &done);
  QCoreApplication::processEvents();
  check("reset once composed", undoSteps(f) == 0 && f->property("text").toString().endsWith("ab"),
        QString::number(undoSteps(f)) + " steps");
  return failures;
}

int main(int argc, char **argv) {
  if (qEnvironmentVariableIsEmpty("QT_QPA_PLATFORM")) qputenv("QT_QPA_PLATFORM", "offscreen");
  QGuiApplication app(argc, argv);
  printf("Qt %s, %s\n", qVersion(), qPrintable(QGuiApplication::platformName()));
  {
    QQmlEngine e;
    printf("TextInput (writable): payload reads = %d\n", probe(e, "import QtQuick\nTextInput { readOnly: true }"));
    printf("QQC TextField:        payload reads = %d\n", probe(e, "import QtQuick.Controls\nTextField { readOnly: true }"));
    printf("TextEdit (writable):  payload reads = %d\n", probe(e, "import QtQuick\nTextEdit { readOnly: true }"));
    printf("QQC TextArea:         payload reads = %d\n", probe(e, "import QtQuick.Controls\nTextArea { readOnly: true }"));
  }

  QTemporaryDir stubs;
  for (auto &s : kStubs) {
    QString path = stubs.filePath(s[0]); QDir().mkpath(QFileInfo(path).path());
    QFile file(path); if (!file.open(QIODevice::WriteOnly)) return 1; file.write(s[1]); }
  QQmlEngine e; e.addImportPath(stubs.path());
  int flickFailures = flickChecks(e);
  QString plainPath = stubs.filePath("Plain.qml");
  { QFile file(plainPath); if (!file.open(QIODevice::WriteOnly)) return 1; file.write("import QtQuick.Controls\nTextArea { property bool _pasting }\n"); }
  Field plain = makeField(e, QUrl::fromLocalFile(plainPath));
  Field setup = makeField(e, QUrl::fromLocalFile(QDir::current().filePath("SetupField.qml")));
  if (!plain.item || !setup.item) return 1;

  int failures = flickFailures;
  for (auto [name, k, m] : {std::tuple{"ctrl+v", Qt::Key_V, Qt::ControlModifier},
                            std::tuple{"shift+insert", Qt::Key_Insert, Qt::ShiftModifier}}) {
    QString plainText, setupText;
    int p = reads(plain, k, m, &plainText), s = reads(setup, k, m, &setupText);
    bool helper = setup.item->property("_pasting").toBool();
    bool ok = p > 0 && s == 0 && setupText.isEmpty() && helper;
    failures += !ok;
    printf("%-13s plain %d, SetupField %d, helper asked: %s  %s\n", name, p, s, helper ? "yes" : "no", ok ? "ok" : "FAIL");
  }

  bool selection = QGuiApplication::clipboard()->supportsSelection();
  if (!selection) printf("no primary selection on this platform: mouse gestures count editor events only\n");
  for (const Case &g : kGestures) {
    int pe = 0, se = 0; QString pt, st;
    int p = gesture(plain, g, &pe, &pt), s = gesture(setup, g, &se, &st);
    // The plain field shows the gesture reaches Qt's paste where it should.
    bool plainOk = !selection || !g.pastes || p > 0;
    bool ok = plainOk && se == 0 && (s == 0 || s == -1) && st.isEmpty() && !setup.item->property("_pasting").toBool();
    failures += !ok;
    printf("%-28s plain %2d reads, %d events; SetupField %2d reads, %d events  %s\n",
           g.name, p, pe, s, se, ok ? "ok" : "FAIL");
  }

  // The overlay still edits like the native field.
  {
    auto check = [&](const char *what, bool ok) {
      failures += !ok; printf("%-28s %s\n", what, ok ? "ok" : "FAIL"); };
    QObject *f = setup.item;
    auto prop = [&](const char *p) { return f->property(p); };
    f->setProperty("text", "hello world"); f->setProperty("readOnly", false);
    setup.item->setFocus(false);
    QPointF at3 = charAt(setup, 3);
    mouse(setup, P, L, L, at3); mouse(setup, R, L, none, at3);
    check("click places the cursor", prop("cursorPosition").toInt() == 3 && prop("activeFocus").toBool());
    QPointF at8 = charAt(setup, 8);
    mouse(setup, P, L, L, at8, Qt::ShiftModifier); mouse(setup, R, L, none, at8, Qt::ShiftModifier);
    check("shift+click extends", prop("selectionStart").toInt() == 3 && prop("selectionEnd").toInt() == 8);
    QPointF at0 = charAt(setup, 0), at5 = charAt(setup, 5);
    mouse(setup, P, L, L, at0); mouse(setup, M, Qt::NoButton, L, at5); mouse(setup, R, L, none, at5);
    check("drag selects", prop("selectedText").toString() == "hello");
    QPointF at7 = charAt(setup, 7);
    mouse(setup, P, L, L, at7); mouse(setup, R, L, none, at7);
    mouse(setup, P, L, L, at7); mouse(setup, D, L, L, at7);
    mouse(setup, M, Qt::NoButton, L, at7 + QPointF(1, 0)); mouse(setup, R, L, none, at7 + QPointF(1, 0));
    check("double-click selects a word", prop("selectedText").toString() == "world");
    f->setProperty("readOnly", true); setup.item->setFocus(false);
    mouse(setup, P, L, L, at3); mouse(setup, R, L, none, at3);
    check("read-only click takes no focus", !prop("activeFocus").toBool());
    f->setProperty("readOnly", false);
    check("no event reached the editor", setup.events->n == 0);
    f->setProperty("text", QString()); setup.item->forceActiveFocus();

    // Tab and Backtab move between fields, as in Panel.qml.
    QQmlComponent pair(&e);
    pair.setData("import QtQuick\nItem {\n property alias a: a; property alias b: b\n"
                 " SetupField { id: a; width: 300; KeyNavigation.tab: b; KeyNavigation.backtab: b }\n"
                 " SetupField { id: b; y: 50; width: 300; KeyNavigation.tab: a; KeyNavigation.backtab: a }\n}\n",
                 QUrl::fromLocalFile(QDir::current().filePath("probe_pair.qml")));
    auto *root = qobject_cast<QQuickItem *>(pair.create());
    if (!root) { fprintf(stderr, "%s\n", qPrintable(pair.errorString())); return 1; }
    QQuickWindow w; w.resize(320, 120); if (QGuiApplication::platformName() == "offscreen") w.show();
    root->setParentItem(w.contentItem());
    Field pf{qobject_cast<QQuickItem *>(root->property("a").value<QObject *>()), &w};
    auto *b = qobject_cast<QQuickItem *>(root->property("b").value<QObject *>());
    pf.item->forceActiveFocus(); key(pf, Qt::Key_Tab, Qt::NoModifier, "\t");
    bool tab = b->hasActiveFocus() && pf.item->property("text").toString().isEmpty();
    key(pf, Qt::Key_Backtab, Qt::ShiftModifier);
    check("tab and backtab move on", tab && pf.item->hasActiveFocus());
    delete root;
  }

  // Qt's default text menu has a Paste item that reads in the shell.
  auto menus = [](Field &f) {
    QPointF at(40, 20);
    QContextMenuEvent ev(QContextMenuEvent::Mouse, at.toPoint(), f.window->mapToGlobal(at).toPoint());
    QCoreApplication::sendEvent(f.window, &ev);
    int n = 0;
    for (QObject *o : f.item->findChildren<QObject *>()) n += !!o->inherits("QQuickMenu");
    return n; };
  int plainMenus = menus(plain), setupMenus = menus(setup);
  bool noMenu = plainMenus > 0 && setupMenus == 0;
  failures += !noMenu;
  printf("right click   plain %d menu, SetupField %d  %s\n", plainMenus, setupMenus, noMenu ? "ok" : "FAIL");

  // Helper answers: text replaces the selection; a refusal leaves the field.
  QObject *f = setup.item;
  // Ask as Ctrl+V does, then answer as the helper would.
  auto ask = [&] { f->setProperty("_pasting", false); QMetaObject::invokeMethod(f, "boundedPaste"); };
  auto answer = [&](const char *json) {
    QMetaObject::invokeMethod(f, "_pasted", Q_ARG(QVariant, QString::fromUtf8(json))); };
  f->setProperty("text", "http://old/x");
  QMetaObject::invokeMethod(f, "select", Q_ARG(int, 7), Q_ARG(int, 10));
  ask();
  QMetaObject::invokeMethod(f, "deselect");   // as leaving the field does
  answer("{\"ok\":true,\"text\":\"pi.hole:8080\"}");
  QString text = f->property("text").toString();
  bool inserted = text == "http://pi.hole:8080/x";
  failures += !inserted;
  printf("answer ok      field \"%s\"  %s\n", qPrintable(text), inserted ? "ok" : "FAIL");
  // A paste empties the undo history, so undo leaves it in place.
  QMetaObject::invokeMethod(f, "undo");
  bool kept0 = f->property("text").toString() == "http://pi.hole:8080/x";
  failures += !kept0;
  printf("undo after     field \"%s\"  %s\n", qPrintable(f->property("text").toString()), kept0 ? "ok" : "FAIL");
  // Typing after a paste goes right after it.
  for (int at : {7, 0}) {
    f->setProperty("text", "http://old/x"); f->setProperty("cursorPosition", at);
    setup.item->setProperty("_pasting", false); key(setup, Qt::Key_V, Qt::ControlModifier);
    answer("{\"ok\":true,\"text\":\"bc\"}");
    key(setup, Qt::Key_D, Qt::NoModifier, "d");
    bool back = f->property("text").toString() == (at ? "http://bcdold/x" : "bcdhttp://old/x");
    failures += !back;
    printf("paste@%d, type  \"%s\"  %s\n", at, qPrintable(f->property("text").toString()), back ? "ok" : "FAIL");
  }
  // Typing after a CRLF the field shortens, or next to an emoji, must not
  // land inside a surrogate pair.
  {
    const QString emoji = QString::fromUtf8("\xF0\x9F\x98\x80/password");
    f->setProperty("text", emoji); f->setProperty("cursorPosition", 0);
    setup.item->setProperty("_pasting", false); key(setup, Qt::Key_V, Qt::ControlModifier);
    answer("{\"ok\":true,\"text\":\"bc\"}");
    key(setup, Qt::Key_D, Qt::NoModifier, "d");
    QString got = f->property("text").toString();
    bool whole = got == "bcd" + emoji;
    failures += !whole;
    printf("emoji paste    \"%s\"  %s\n", qPrintable(got), whole ? "ok" : "FAIL");
    f->setProperty("text", emoji); f->setProperty("cursorPosition", 0);
    setup.item->setProperty("_pasting", false); key(setup, Qt::Key_V, Qt::ControlModifier);
    answer("{\"ok\":true,\"text\":\"a\\r\\n\"}");
    key(setup, Qt::Key_D, Qt::NoModifier, "d");
    got = f->property("text").toString();
    bool crlf = got == "a\nd" + emoji;
    failures += !crlf;
    printf("crlf paste     \"%s\"  %s\n", qPrintable(QString(got).replace("\n", "\\n")), crlf ? "ok" : "FAIL");
  }
  f->setProperty("text", text);
  f->setProperty("cursorPosition", 0);
  ask();
  f->setProperty("text", text + "z");         // typed while the helper ran
  answer("{\"ok\":true,\"text\":\"late\"}");
  bool dropped = f->property("text").toString() == text + "z";
  failures += !dropped;
  printf("typed meanwhile field unchanged  %s\n", dropped ? "ok" : "FAIL");
  f->setProperty("text", text);
  ask();
  answer("{\"ok\":false,\"error\":\"too-long\"}");
  bool kept = f->property("text").toString() == text;
  failures += !kept;
  printf("answer refused field unchanged  %s\n", kept ? "ok" : "FAIL");
  ask();
  f->setProperty("readOnly", true);
  answer("{\"ok\":true,\"text\":\"late\"}");
  bool closed = f->property("text").toString() == text;
  failures += !closed;
  printf("answer late    field unchanged  %s\n", closed ? "ok" : "FAIL");
  f->setProperty("readOnly", false);
  failures += boundsChecks(setup, ask, answer);
  return failures ? 1 : 0;
}
