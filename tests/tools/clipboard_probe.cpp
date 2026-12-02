// Part 1 counts how often a text field fetches the clipboard text when it
// becomes writable and then sees two clipboard changes, without any paste.
// Before Qt 6.12.1 (qtdeclarative bcbfae67) a writable TextInput fetches it
// each time; TextEdit, which SetupField.qml is built on, only checks formats.
//
// Part 2 loads the real SetupField.qml, with stand-ins for the shell's
// modules, and counts the clipboard fetches of an explicit paste: Ctrl+V,
// Shift+Insert and, where the platform has a primary selection, middle-click.
// A plain TextArea fetches on each; SetupField must fetch on none and hand
// the keys to the helper instead. Then it feeds SetupField helper answers and
// checks what lands in the field, and that a right click opens no menu with
// a Paste item. (Qt Quick text items take no drops.)
//
// Run from the repository root:
//
//   g++ -std=c++17 -fPIC tests/tools/clipboard_probe.cpp -o /tmp/clipboard_probe \
//       $(pkg-config --cflags --libs Qt6Quick Qt6Qml Qt6Gui) && /tmp/clipboard_probe
//
// It runs offscreen when QT_QPA_PLATFORM is empty. The offscreen platform has
// no primary selection, so for middle-click run it again in a Wayland session
// with QT_QPA_PLATFORM=wayland: no window is shown, but it takes the primary
// selection for a moment.
//
// Qt 6.12.0 prints 3 for TextInput and TextField, 0 for TextEdit and TextArea
// in part 1, and in part 2 "plain 1, SetupField 0" for each paste.
#include <QGuiApplication>
#include <QClipboard>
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
#include <cstdio>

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

struct Field { QQuickItem *item = nullptr; QQuickWindow *window = nullptr; };

static Field makeField(QQmlEngine &e, const QUrl &url) {
  Field f; QQmlComponent c(&e, url); QObject *o = c.create();
  if (!o) { fprintf(stderr, "%s\n", qPrintable(c.errorString())); return f; }
  f.window = new QQuickWindow; f.window->resize(320, 60);
  if (QGuiApplication::platformName() == "offscreen") f.window->show();
  f.item = qobject_cast<QQuickItem *>(o);
  f.item->setParentItem(f.window->contentItem()); f.item->setSize(QSizeF(300, 40));
  f.item->setProperty("readOnly", false); f.item->forceActiveFocus();
  return f; }

static void key(Field &f, int k, Qt::KeyboardModifiers m, const QString &t = {}) {
  QKeyEvent press(QEvent::KeyPress, k, m, t), release(QEvent::KeyRelease, k, m, t);
  QCoreApplication::sendEvent(f.window, &press); QCoreApplication::sendEvent(f.window, &release); }

static void middleClick(Field &f) {
  QPointF at(40, 20), global = f.window->mapToGlobal(at);
  QMouseEvent press(QEvent::MouseButtonPress, at, global, Qt::MiddleButton, Qt::MiddleButton, Qt::NoModifier);
  QMouseEvent release(QEvent::MouseButtonRelease, at, global, Qt::MiddleButton, Qt::NoButton, Qt::NoModifier);
  QCoreApplication::sendEvent(f.window, &press); QCoreApplication::sendEvent(f.window, &release); }

// Clipboard fetches for one kind of paste, and the field text afterwards.
static int reads(Field &f, const char *how, QString *text) {
  auto *cb = QGuiApplication::clipboard();
  bool middle = !strcmp(how, "middle-click");
  QClipboard::Mode mode = middle ? QClipboard::Selection : QClipboard::Clipboard;
  QPointer<Counting> d = new Counting("pasted"); cb->setMimeData(d, mode); d->n = 0;
  if (cb->mimeData(mode) != d) return -3;   // could not own it
  f.item->setProperty("text", QString()); f.item->setProperty("_pasting", false);
  if (!strcmp(how, "ctrl+v")) key(f, Qt::Key_V, Qt::ControlModifier);
  else if (!strcmp(how, "shift+insert")) key(f, Qt::Key_Insert, Qt::ShiftModifier);
  else middleClick(f);
  *text = f.item->property("text").toString();
  int n = d ? d->n : -2;
  if (middle) cb->clear(mode);
  return n; }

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
  QString plainPath = stubs.filePath("Plain.qml");
  { QFile file(plainPath); if (!file.open(QIODevice::WriteOnly)) return 1; file.write("import QtQuick.Controls\nTextArea { property bool _pasting }\n"); }
  Field plain = makeField(e, QUrl::fromLocalFile(plainPath));
  Field setup = makeField(e, QUrl::fromLocalFile(QDir::current().filePath("SetupField.qml")));
  if (!plain.item || !setup.item) return 1;

  int failures = 0;
  bool selection = QGuiApplication::clipboard()->supportsSelection();
  for (const char *how : {"ctrl+v", "shift+insert", "middle-click"}) {
    bool middle = !strcmp(how, "middle-click");
    if (middle && !selection) { printf("%-13s not probed: no primary selection on this platform\n", how); continue; }
    QString plainText, setupText;
    int p = reads(plain, how, &plainText), s = reads(setup, how, &setupText);
    bool helper = setup.item->property("_pasting").toBool();
    bool ok = p > 0 && s == 0 && setupText.isEmpty() && helper == !middle;
    failures += !ok;
    printf("%-13s plain %d, SetupField %d, helper asked: %s  %s\n", how, p, s, helper ? "yes" : "no", ok ? "ok" : "FAIL");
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
  QMetaObject::invokeMethod(f, "undo");
  bool undone = f->property("text").toString() == "http://old/x";
  failures += !undone;
  printf("one undo       field \"%s\"  %s\n", qPrintable(f->property("text").toString()), undone ? "ok" : "FAIL");
  // After undo, typing goes where the paste was.
  for (int at : {7, 0}) {
    f->setProperty("text", "http://old/x"); f->setProperty("cursorPosition", at);
    setup.item->setProperty("_pasting", false); key(setup, Qt::Key_V, Qt::ControlModifier);
    answer("{\"ok\":true,\"text\":\"bc\"}");
    QMetaObject::invokeMethod(f, "undo");
    key(setup, Qt::Key_D, Qt::NoModifier, "d");
    bool back = f->property("text").toString() == (at ? "http://dold/x" : "dhttp://old/x");
    failures += !back;
    printf("undo@%d, type   \"%s\"  %s\n", at, qPrintable(f->property("text").toString()), back ? "ok" : "FAIL");
  }
  // Typing then pasting: one undo takes back the paste, not the typing.
  for (int at : {7, 0}) {
    f->setProperty("text", "http://"); f->setProperty("cursorPosition", at);
    key(setup, Qt::Key_A, Qt::NoModifier, "a");
    setup.item->setProperty("_pasting", false); key(setup, Qt::Key_V, Qt::ControlModifier);
    answer("{\"ok\":true,\"text\":\"bc\"}");
    QString pasted = f->property("text").toString();
    QMetaObject::invokeMethod(f, "undo");
    QString want = at ? "http://a" : "ahttp://";
    bool own = pasted == (at ? "http://abc" : "abchttp://") && f->property("text").toString() == want;
    failures += !own;
    printf("type@%d, paste  \"%s\", undo \"%s\"  %s\n", at, qPrintable(pasted),
           qPrintable(f->property("text").toString()), own ? "ok" : "FAIL");
  }
  // Typing after undo, or after a CRLF the field shortens, must not land
  // inside a surrogate pair.
  {
    const QString emoji = QString::fromUtf8("\xF0\x9F\x98\x80/password");
    f->setProperty("text", emoji); f->setProperty("cursorPosition", 0);
    setup.item->setProperty("_pasting", false); key(setup, Qt::Key_V, Qt::ControlModifier);
    answer("{\"ok\":true,\"text\":\"bc\"}");
    QMetaObject::invokeMethod(f, "undo");
    key(setup, Qt::Key_D, Qt::NoModifier, "d");
    QString got = f->property("text").toString();
    bool whole = got == "d" + emoji;
    failures += !whole;
    printf("emoji undo     \"%s\"  %s\n", qPrintable(got), whole ? "ok" : "FAIL");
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
  return failures ? 1 : 0;
}
