// scripts/tenant-guards.mjs, the guard rails `npm test` runs before the unit tests: no new covered.json
// import and no new read of the shared news database outside the allow-list; 'u1' literals listed only.
// Made-up modules in a temp folder (Synthco, example.com); the real worker/src is checked against the
// committed allow-list.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { stripComments, stripLiterals, scanSource, scanTree, checkTree } from "../scripts/tenant-guards.mjs";

const SCRIPT = fileURLToPath(new URL("../scripts/tenant-guards.mjs", import.meta.url));
const REPO = fileURLToPath(new URL("../", import.meta.url));
const SRC = fileURLToPath(new URL("../worker/src/", import.meta.url));
const ALLOW = JSON.parse(readFileSync(new URL("../scripts/tenant-guards.allow.json", import.meta.url), "utf8"));
const EMPTY = { covered_imports: [], news_binding: {} };

// A temp source folder holding `files` ({ path: code }), with an allow-list beside it.
function tree(files, allow = EMPTY) {
  const dir = mkdtempSync(join(tmpdir(), "zenith-guards-"));
  const root = join(dir, "src");
  for (const [name, code] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), code);
  }
  mkdirSync(root, { recursive: true });
  const allowFile = join(dir, "allow.json");
  writeFileSync(allowFile, typeof allow === "string" ? allow : JSON.stringify(allow));
  return { root, allowFile };
}
const cli = (t, ...args) => spawnSync(process.execPath, [SCRIPT, `--root=${t.root}`, `--allow=${t.allowFile}`, ...args], { encoding: "utf8" });

const LISTED = 'import COVERED from "./covered.json";\nexport const tickers = () => COVERED.tickers;\n';
// A made-up module that adds both things the check stops.
const OFFENDER = [
  "// Synthco's feed: a made-up module for this test.",
  'import COVERED from "./covered.json";',
  "export async function synthcoRows(env) {",
  "  const rows = await env.NEWS.prepare(\"SELECT url FROM items WHERE source_key = 'synthco'\").all();",
  '  return rows.results.filter((r) => COVERED.tickers.length > 0 && r.url.startsWith("https://example.com/"));',
  "}",
  "",
].join("\n");

test("the Worker source passes against the committed allow-list, and the script says so", () => {
  assert.deepEqual(checkTree(scanTree(SRC), ALLOW), []);
  const r = spawnSync(process.execPath, [SCRIPT], { cwd: REPO, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^tenant guards: ok\. covered\.json imports in \d+ files, the name news or NEWS in \d+ files, 'u1' literals \d+ in \d+ files/);
});

test("a made-up offending module is caught: a new covered.json import and a new news read, exit 1", () => {
  const t = tree({ "listed.js": LISTED, "synthco-feed.js": OFFENDER }, { covered_imports: ["listed.js"], news_binding: {} });
  const r = cli(t);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stderr, /synthco-feed\.js: a new import of covered\.json/);
  assert.match(r.stderr, /synthco-feed\.js: a new use of the shared news database \(the name news or NEWS 1 times\)\. .*add "synthco-feed\.js": \{ "uses": 1 \} to news_binding/);
  assert.doesNotMatch(r.stderr, /listed\.js/);
  assert.match(r.stderr, /FAILED \(2\)/);
  // The same module in a subfolder is found too; listed on purpose, it passes.
  assert.equal(cli(tree({ "deep/synthco-feed.js": OFFENDER })).status, 1);
  const allowed = { covered_imports: ["listed.js", "synthco-feed.js"], news_binding: { "synthco-feed.js": { uses: 1 } } };
  const ok = cli(tree({ "listed.js": LISTED, "synthco-feed.js": OFFENDER }, allowed));
  assert.equal(ok.status, 0, ok.stderr);
});

// A made-up module shaped like the repo's own news readers: it takes the binding once and hands it to
// helpers. Each addition below is a new full scan of the shared items table that names no read method.
const ROWS = [
  "export const newsRows = (db, from, to) => db.prepare(\"SELECT * FROM items WHERE rowid > ? AND rowid <= ?\").bind(from, to).all();",
  "export const all = (db, sql) => db.prepare(sql).all();",
  "",
].join("\n");
const feed = (extra = "") => [
  'import { newsRows, all } from "./rows.js";',
  'import { dumpAll } from "./dump-all.js";',
  "export async function scanSynthco(env) {",
  "  const news = env.NEWS;",
  "  const rows = await newsRows(news, 0, 100);",
  extra,
  "  return rows;",
  "}",
  "",
].join("\n");
const DUMP = 'export async function dumpAll(db) { return db.prepare("SELECT * FROM items").all(); }\n';
const FEED_ALLOW = { covered_imports: [], news_binding: { "synthco-feed.js": { uses: 3 } } };

test("a new read through a helper, an existing variable or a renamed parameter fails", () => {
  const base = { "rows.js": ROWS, "dump-all.js": DUMP, "synthco-feed.js": feed() };
  const ok = cli(tree(base, FEED_ALLOW));
  assert.equal(ok.status, 0, ok.stderr);
  const more = /synthco-feed\.js: more uses of the name news or NEWS than recorded \(4, allowed 3\)/;
  // (a) the existing variable handed to a helper for a full scan.
  const a = cli(tree({ ...base, "synthco-feed.js": feed("  await newsRows(news, 0, Number.MAX_SAFE_INTEGER);") }, FEED_ALLOW));
  assert.equal(a.status, 1, a.stdout);
  assert.match(a.stderr, more);
  // (b) a second all(news, ...) beside the first.
  const b = cli(tree({ ...base, "synthco-feed.js": feed('  await all(news, "SELECT * FROM items");') }, FEED_ALLOW));
  assert.equal(b.status, 1, b.stdout);
  assert.match(b.stderr, more);
  // (c) a helper in another file that reads through its parameter db, called with the existing variable.
  const c = cli(tree({ ...base, "synthco-feed.js": feed("  await dumpAll(news);") }, FEED_ALLOW));
  assert.equal(c.status, 1, c.stdout);
  assert.match(c.stderr, more);
  assert.doesNotMatch(c.stderr, /dump-all\.js/);
  // (d) the binding destructured under another name, with a parameter after it.
  const g = "export async function g({ NEWS: db }, now) { return db.prepare(\"SELECT * FROM items WHERE first_seen < ?\").bind(now).all(); }\n";
  const d = cli(tree({ ...base, "g.js": g }, FEED_ALLOW));
  assert.equal(d.status, 1, d.stdout);
  assert.match(d.stderr, /g\.js: a new use of the shared news database \(the name news or NEWS 1 times\)/);
});

test("prose in strings never counts as a news use; generated files are not scanned, so a rubric edit cannot fail the check", () => {
  const prose = [
    "// Made-up prose for this test.",
    'export const CORE = "Synthco company news. Batch (several releases) count once.\\nExample Corp. NEWS RELEASE: no grade.";',
    'export const NOTE = `news. Batch (two) and Example Corp. NEWS ${"RELEASE"}`;',
    'export const MATCH = [{"key":"news","re":"news|NEWS"}];',
    "",
  ].join("\n");
  assert.deepEqual(scanSource(prose), { covered: 0, uses: 0, u1: [] });
  const r = cli(tree({ "rubric-notes.js": prose }));
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /the name news or NEWS in 0 files/);
  // A generated module is written by its script from data; even a whole string "NEWS" in its data is not read.
  const generated = `// GENERATED by a made-up script for this test.\nexport const ALIASES = {"synthco":["NEWS"],"kind":"news"};\n${prose}`;
  assert.equal(scanSource(generated).uses, 1);
  const g = cli(tree({ "rubric.generated.js": generated, "calendar.generated.mjs": generated }));
  assert.equal(g.status, 0, g.stderr);
  assert.deepEqual(Object.keys(scanTree(tree({ "rubric.generated.js": generated, "rubric.js": "export {};\n" }).root)), ["rubric.js"]);
});

test("the script runs, and says ok or FAILED, when started through a junction or symlink", () => {
  const link = join(mkdtempSync(join(tmpdir(), "zenith-guards-link-")), "scripts");
  symlinkSync(dirname(SCRIPT), link, "junction");
  const via = (t) => spawnSync(process.execPath, [join(link, "tenant-guards.mjs"), `--root=${t.root}`, `--allow=${t.allowFile}`], { encoding: "utf8" });
  const ok = via(tree({ "listed.js": LISTED }, { covered_imports: ["listed.js"], news_binding: {} }));
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /^tenant guards: ok\. /);
  const bad = via(tree({ "listed.js": LISTED, "synthco-feed.js": OFFENDER }, { covered_imports: ["listed.js"], news_binding: {} }));
  assert.equal(bad.status, 1, bad.stdout);
  assert.match(bad.stderr, /tenant guards: FAILED \(2\)/);
});

test("every way to reach covered.json or the binding counts; comments and strings that only name them do not", () => {
  const covered = (code) => scanSource(code).covered;
  assert.equal(covered('import C from "./covered.json" with { type: "json" };'), 1);
  assert.equal(covered('import * as C from "../src/covered.json";'), 1);
  assert.equal(covered('export { default as C } from "./covered.json";'), 1);
  assert.equal(covered('const C = await import("./covered.json");'), 1);
  assert.equal(covered('const C = require("./covered.json");'), 1);
  assert.equal(covered('import AUX from "./aux-sources.json";\nimport X from "./not-covered.json";'), 0);
  assert.equal(covered('// import C from "./covered.json";\n/* import C from "./covered.json"; */'), 0);
  const uses = (code) => scanSource(code).uses;
  assert.equal(uses('const r = await env.NEWS.prepare("SELECT 1").all();'), 1);
  assert.equal(uses('const r = await env?.NEWS?.prepare("SELECT 1").first();'), 1);
  assert.equal(uses('const b = env["NEWS"];\nconst c = env[`NEWS`];\nconst d = Reflect.get(env, \'NEWS\');'), 3);
  assert.equal(uses("const { DB, NEWS } = env;"), 1);
  assert.equal(uses("export async function f({ NEWS: db }) { return db; }"), 1);
  assert.equal(uses("export async function g({ NEWS: db }, now) { return db.prepare(\"SELECT 1\").bind(now); }"), 1);
  assert.equal(uses('const news = env.NEWS;\nawait news.batch([]);\nawait news.exec("SELECT 1");'), 4);
  assert.equal(uses('await c.news.prepare("SELECT 1").first();\nif (typeof c.news.prepare !== "function") throw 0;'), 2);
  assert.equal(uses("await newsRows(news, 0, Number.MAX_SAFE_INTEGER);\nawait all(news, \"SELECT * FROM items\");\nawait dumpAll(news);"), 3);
  assert.equal(uses("const t = `rows ${await all(news, `SELECT 1`)} for news`;"), 1);
  assert.equal(uses('if (!env.NEWS) return json({ error: "NEWS binding missing" });'), 1);
  assert.equal(uses('// env.NEWS.prepare("x")\n/* const { NEWS } = env; */\nthrow new Error("NEWS binding missing");'), 0);
  assert.equal(uses('const newsDb = x; newsDb.prepare("SELECT 1"); env.NEWS_V2; const $news = 1; if (/news/i.test(t)) f("news");'), 0);
});

test("the counts are a ratchet: a rise fails, a fall fails until the entry is lowered, a gone file fails", () => {
  const scan = { "a.js": { covered: 1, uses: 2, u1: [] } };
  const allow = (n, extra = {}) => ({ covered_imports: ["a.js"], news_binding: { "a.js": { uses: n }, ...extra } });
  assert.deepEqual(checkTree(scan, allow(2)), []);
  assert.match(checkTree(scan, allow(1))[0], /^a\.js: more uses of the name news or NEWS than recorded \(2, allowed 1\)/);
  assert.match(checkTree(scan, allow(3))[0], /^a\.js: fewer uses of the name news or NEWS than recorded; set its news_binding entry to \{ "uses": 2 \}\.$/);
  assert.match(checkTree(scan, allow(2, { "gone.js": { uses: 1 } }))[0], /^gone\.js: listed under news_binding but not found/);
  assert.match(checkTree({ "a.js": { ...scan["a.js"], covered: 0 } }, allow(2))[0], /^a\.js: listed under covered_imports but imports no covered\.json/);
  assert.deepEqual(checkTree({ "a.js": { covered: 0, uses: 0, u1: [] } }, { covered_imports: [], news_binding: { "a.js": { uses: 1 } } }),
    ["a.js: fewer uses of the name news or NEWS than recorded; strike it from news_binding."]);
});

test("'u1' literals never fail; --map lists them as file:line", () => {
  const code = [
    "// 'u1' in a comment is not counted",
    'export const UNIVERSE = "u1";',
    "export const SQL = `SELECT id FROM feedback WHERE universe_id='u1'`;",
    'const other = ["u10", "u2", "xu1"];',
    "",
  ].join("\n");
  assert.deepEqual(scanSource(code).u1, [2, 3]);
  const t = tree({ "universe.js": code });
  const plain = cli(t);
  assert.equal(plain.status, 0, plain.stderr);
  assert.match(plain.stdout, /'u1' literals 2 in 1 files/);
  assert.doesNotMatch(plain.stdout, /^u1 /m);
  assert.match(cli(t, "--map").stdout, /^u1 universe\.js:2,3$/m);
});

test("stripComments blanks comments line for line and keeps strings, templates and regular expressions", () => {
  const cases = [
    ['const u = "https://example.com/a"; // env.NEWS', 'const u = "https://example.com/a";'],
    ["const t = `a ${x ? `//b ${y}` : \"c\"} d`; // gone", "const t = `a ${x ? `//b ${y}` : \"c\"} d`;"],
    ["const r = /[\"'`]/g; // env.NEWS", "const r = /[\"'`]/g;"],
    ["const half = total / 2; // env.NEWS", "const half = total / 2;"],
    ["if (ok) return /a\\/b/.test(s); /* env.NEWS */ next();", `if (ok) return /a\\/b/.test(s); ${" ".repeat("/* env.NEWS */".length)} next();`],
    ["const s = 'it\\'s // not a comment';", "const s = 'it\\'s // not a comment';"],
  ];
  for (const [src, want] of cases) {
    const out = stripComments(src);
    assert.equal(out.length, src.length, src);
    assert.equal(out.trimEnd(), want, src);
  }
  const block = "a();\n/* one\n   env.NEWS\n*/\nb();";
  assert.equal(stripComments(block).split("\n").length, 5);
  assert.equal(stripComments(block).replace(/\s+/g, " ").trim(), "a(); b();");
});

test("stripLiterals keeps only code: strings, template text and regular expressions blanked, a whole \"NEWS\" kept", () => {
  const sp = (n) => " ".repeat(n);
  const cases = [
    ['const m = "news. Batch (x)"; f(news); // env.NEWS', `const m = ${sp(17)}; f(news);`],
    ["const t = `a news ${g(news, `in news`)} NEWS`;", `const t = \`${sp(7)}\${g(news, \`${sp(7)}\`)}${sp(5)}\`;`],
    ["if (/news|NEWS/i.test(s)) h(env['NEWS'], `NEWS`, \"NEWS \");", `if (${sp(12)}.test(s)) h(env['NEWS'], \`NEWS\`, ${sp(7)});`],
    ["const s = 'it\\'s news';", `const s = ${sp(12)};`],
  ];
  for (const [src, want] of cases) {
    const out = stripLiterals(src);
    assert.equal(out.length, src.length, src);
    assert.equal(out.trimEnd(), want, src);
  }
  const multi = "const q = `SELECT url\n  FROM items -- news\n`;\nf(news);";
  assert.equal(stripLiterals(multi).split("\n").length, 4);
  assert.equal(stripLiterals(multi).replace(/\s+/g, " ").trim(), "const q = ` `; f(news);");
});

test("a broken allow-list stops the check with exit 2", () => {
  const bads = [
    "{not json",
    JSON.stringify({ covered_imports: "a.js", news_binding: {} }),
    JSON.stringify({ covered_imports: [], news_binding: { "a.js": { uses: -1 } } }),
    JSON.stringify({ covered_imports: [], news_binding: { "a.js": { uses: 0 } } }),
    JSON.stringify({ covered_imports: [], news_binding: { "a.js": { refs: 1, reads: 1 } } }),
  ];
  for (const bad of bads) {
    const r = cli(tree({ "a.js": LISTED }, bad));
    assert.equal(r.status, 2, bad);
    assert.match(r.stderr, /^tenant guards: cannot run: /);
  }
});

test("npm test runs the check before the unit tests", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.match(pkg.scripts.test, /&& node scripts\/tenant-guards\.mjs && node --test$/);
  assert.equal(pkg.scripts["check:guards"], "node scripts/tenant-guards.mjs");
});
