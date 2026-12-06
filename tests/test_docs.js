"use strict";

// Every relative link and #anchor in the docs leads somewhere.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const DOCS = ["README.md", "SECURITY.md", "CHANGELOG.md"].concat(
  fs.readdirSync(path.join(ROOT, "docs")).filter((n) => n.endsWith(".md")).map((n) => "docs/" + n));

// Fenced code is not Markdown: a link-like string there is not a link.
function prose(text) {
  return text.replace(/^([ \t]*)(```|~~~)[^\n]*\n[\s\S]*?^\1\2[^\n]*$/gm, "");
}

// GitHub's heading ids: lower case, punctuation other than - and _ dropped,
// spaces to -, and -1, -2 after repeats.
function anchors(file) {
  const seen = new Map();
  const out = new Set();
  for (const m of prose(fs.readFileSync(path.join(ROOT, file), "utf8")).matchAll(/^#{1,6}\s+(.+?)\s*#*\s*$/gm)) {
    const base = m[1].replace(/`/g, "").toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, "").replace(/\s/g, "-");
    const n = seen.get(base) || 0;
    seen.set(base, n + 1);
    out.add(n ? `${base}-${n}` : base);
  }
  return out;
}

function links(file) {
  const text = prose(fs.readFileSync(path.join(ROOT, file), "utf8")).replace(/`[^`\n]*`/g, "");
  const found = [];
  for (const m of text.matchAll(/\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) found.push(m[1]);
  for (const m of text.matchAll(/<(?:img|a)\b[^>]*?\b(?:src|href)="([^"]+)"/g)) found.push(m[1]);
  return found;
}

test("the docs are all checked", () => {
  for (const name of ["configuration", "usage", "privacy", "troubleshooting", "updating", "development"]) {
    assert.ok(DOCS.includes(`docs/${name}.md`), `docs/${name}.md is missing`);
  }
});

test("GitHub heading ids are worked out as GitHub does", () => {
  const tmp = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "docs-"));
  const file = path.join(tmp, "x.md");
  fs.writeFileSync(file, "# Omarchy 4.0\n## The API URL needs the port\n## `caFile` and HTTPS\n## Notes\n## Notes\n```\n# not a heading\n```\n");
  const ids = anchors(path.relative(ROOT, file));
  fs.rmSync(tmp, { recursive: true });
  assert.deepEqual([...ids], ["omarchy-40", "the-api-url-needs-the-port", "cafile-and-https", "notes", "notes-1"]);
});

test("every relative link and anchor in the docs resolves", () => {
  for (const file of DOCS) {
    for (const link of links(file)) {
      if (/^[a-z][a-z0-9+.-]*:/i.test(link)) continue; // https:, mailto:
      const [target, anchor] = link.split("#");
      const resolved = target ? path.normalize(path.join(path.dirname(file), target)) : file;
      assert.ok(fs.existsSync(path.join(ROOT, resolved)), `${file}: ${link} leads nowhere`);
      if (anchor !== undefined) {
        assert.ok(resolved.endsWith(".md"), `${file}: ${link} has an anchor into a non-Markdown file`);
        assert.ok(anchors(resolved).has(anchor), `${file}: no heading for #${anchor} in ${resolved}`);
      }
    }
  }
});
