// scripts/tenant-guards.mjs, the guard rails `npm test` runs before the unit tests: no new covered.json
// import and no new read of the shared news database outside the allow-list; 'u1' literals listed only.
// Made-up modules in a temp folder (Synthco, example.com); the real worker/src is checked against the
// committed allow-list.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { stripComments, scanSource, scanTree, checkTree } from "../scripts/tenant-guards.mjs";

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
  assert.match(r.stdout, /^tenant guards: ok\. covered\.json imports in \d+ files, NEWS binding in \d+ files, 'u1' literals \d+ in \d+ files/);
});

test("a made-up offending module is caught: a new covered.json import and a new news read, exit 1", () => {
  const t = tree({ "listed.js": LISTED, "synthco-feed.js": OFFENDER }, { covered_imports: ["listed.js"], news_binding: {} });
  const r = cli(t);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stderr, /synthco-feed\.js: a new import of covered\.json/);
  assert.match(r.stderr, /synthco-feed\.js: a new read of the shared news database \(NEWS binding \{ "refs": 1, "reads": 1 \}\)/);
  assert.doesNotMatch(r.stderr, /listed\.js/);
  assert.match(r.stderr, /FAILED \(2\)/);
  // The same module in a subfolder is found too; listed on purpose, it passes.
  assert.equal(cli(tree({ "deep/synthco-feed.js": OFFENDER })).status, 1);
  const allowed = { covered_imports: ["listed.js", "synthco-feed.js"], news_binding: { "synthco-feed.js": { refs: 1, reads: 1 } } };
  const ok = cli(tree({ "listed.js": LISTED, "synthco-feed.js": OFFENDER }, allowed));
  assert.equal(ok.status, 0, ok.stderr);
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
  const news = (code) => { const { refs, reads } = scanSource(code); return [refs, reads]; };
  assert.deepEqual(news('const r = await env.NEWS.prepare("SELECT 1").all();'), [1, 1]);
  assert.deepEqual(news('const r = await env?.NEWS?.prepare("SELECT 1").first();'), [1, 1]);
  assert.deepEqual(news('const b = env["NEWS"];'), [1, 0]);
  assert.deepEqual(news("const { DB, NEWS } = env;"), [1, 0]);
  assert.deepEqual(news("export async function f({ NEWS: db }) { return db; }"), [1, 0]);
  assert.deepEqual(news('const news = env.NEWS;\nawait news.batch([]);\nawait news.exec("SELECT 1");'), [1, 2]);
  assert.deepEqual(news('await c.news.prepare("SELECT 1").first();\nif (typeof c.news.prepare !== "function") throw 0;'), [0, 1]);
  assert.deepEqual(news('if (!env.NEWS) return json({ error: "NEWS binding missing" });'), [1, 0]);
  assert.deepEqual(news('// env.NEWS.prepare("x")\n/* const { NEWS } = env; */\nthrow new Error("NEWS binding missing");'), [0, 0]);
  assert.deepEqual(news('const newsDb = x; newsDb.prepare("SELECT 1"); env.NEWS_V2;'), [0, 0]);
});

test("the counts are a ratchet: a rise fails, a fall fails until the entry is lowered, a gone file fails", () => {
  const scan = { "a.js": { covered: 1, refs: 2, reads: 2, u1: [] } };
  const allow = (refs, reads, extra = {}) => ({ covered_imports: ["a.js"], news_binding: { "a.js": { refs, reads }, ...extra } });
  assert.deepEqual(checkTree(scan, allow(2, 2)), []);
  assert.match(checkTree(scan, allow(2, 1))[0], /^a\.js: more NEWS binding use than recorded/);
  assert.match(checkTree(scan, allow(3, 2))[0], /^a\.js: less NEWS binding use than recorded; set its news_binding entry to \{ "refs": 2, "reads": 2 \}\.$/);
  assert.match(checkTree(scan, allow(2, 2, { "gone.js": { refs: 1, reads: 0 } }))[0], /^gone\.js: listed under news_binding but not found/);
  assert.match(checkTree({ "a.js": { ...scan["a.js"], covered: 0 } }, allow(2, 2))[0], /^a\.js: listed under covered_imports but imports no covered\.json/);
  assert.deepEqual(checkTree({ "a.js": { covered: 0, refs: 0, reads: 0, u1: [] } }, { covered_imports: [], news_binding: { "a.js": { refs: 1, reads: 0 } } }),
    ['a.js: less NEWS binding use than recorded; set its news_binding entry to { "refs": 0, "reads": 0 } or strike it.']);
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

test("a broken allow-list stops the check with exit 2", () => {
  for (const bad of ["{not json", JSON.stringify({ covered_imports: "a.js", news_binding: {} }), JSON.stringify({ covered_imports: [], news_binding: { "a.js": { refs: -1, reads: 0 } } })]) {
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
