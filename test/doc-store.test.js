// The document store (worker/src/doc-store.js and its capture in excerpt.js and aux-text.js; the
// doc_texts and doc_cuts tables; the item record's documents): tests DS-1 to DS-11, DS-F1 to DS-F5, DS-T1 to
// DS-T5, DS-R1, DS-I1, DS-K1 and DS-P1.
// Synthetic rows and documents only (ticker TST, syn_* sources, example.com, the corpus of
// test/helpers/syn-docs.js); no stored text is logged.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { hookJsonImports, zenithDb, newsDb, FakeD1, TOKENS } from "./helpers/worker-env.js";
import { corpus, fetched, fetchStub, withFetch, enrichScenario, readItem, sha, pdfBytes, SYN_CONTACT } from "./helpers/syn-docs.js";

hookJsonImports();
const X = await import("../worker/src/excerpt.js");
const D = await import("../worker/src/doc-store.js");
const { textStages } = await import("../worker/src/text-stages.js");
const { enrichAuxText } = await import("../worker/src/aux-text.js");
const { pdfText } = await import("../worker/src/pdf-text.js");
const { default: worker } = await import("../worker/src/index.js");
const { loadItemRecord, DOCS_SQL } = await import("../worker/src/item-record.js");
const { itemView } = await import("../worker/src/portal-item.js");
const C = await import("../worker/src/ledger-checks.js");
const { textKeptCheck, TEXT_CHECK_SQL } = await import("../worker/src/text-checks.js");

const SRC = new URL("../worker/src/", import.meta.url);
const MIGRATIONS = new URL("../worker/migrations/", import.meta.url);
const TABLES = ["doc_texts", "doc_cuts"];
const AT = "2026-01-05T12:00:00.000Z";
const H64 = "a".repeat(64);

// --- DS-T1 .. DS-T5: the tables -----------------------------------------------------------------------
const insDoc = (d, o = {}) => {
  const r = { universe_id: "u1", pipeline: "coverage", item_id: 1, source_kind: "page", status: "ok", fetched_at: AT, sha: H64, full_chars: 5, chars: 5,
    bytes: 5, truncated: 0, excerpt_sha: null, parts_json: "{}", body: "hello", ...o };
  return d.db.prepare(`INSERT INTO doc_texts (universe_id, pipeline, item_id, source_kind, status, fetched_at, sha, full_chars, chars, bytes, truncated, excerpt_sha,
      parts_json, body) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(r.universe_id, r.pipeline, r.item_id, r.source_kind, r.status, r.fetched_at, r.sha,
    r.full_chars, r.chars, r.bytes, r.truncated, r.excerpt_sha, r.parts_json, r.body);
};
const insCut = (d, o = {}) => {
  const r = { doc_id: 1, excerpt_sha: H64, detail_json: "{}", ...o };
  return d.db.prepare(`INSERT INTO doc_cuts (universe_id, pipeline, item_id, doc_id, excerpt_sha, at, v, source_kind, budget, chars_in, chars_out, anchored,
      cut_any, rebuilt, detail_json) VALUES ('u1', 'coverage', 1, ?, ?, ?, 1, 'page', 2500, 10, 5, 1, 0, 1, ?)`).run(r.doc_id, r.excerpt_sha, AT, r.detail_json);
};

test("DS-T1: doc_texts and doc_cuts refuse every UPDATE and DELETE; inserts and ON CONFLICT DO NOTHING run", () => {
  const d = zenithDb();
  insDoc(d);
  insCut(d);
  for (const t of TABLES) {
    assert.throws(() => d.db.prepare(`UPDATE ${t} SET universe_id = 'u1'`).run(), (e) => e.message.includes(`${t} is append-only`), `${t} update`);
    assert.throws(() => d.db.prepare(`DELETE FROM ${t}`).run(), (e) => e.message.includes(`${t} is append-only`), `${t} delete`);
  }
  assert.equal(d.db.prepare(`INSERT INTO doc_texts (universe_id, pipeline, item_id, source_kind, status, fetched_at, sha, full_chars, chars, bytes, truncated,
      parts_json, body) VALUES ('u1', 'coverage', 1, 'page', 'ok', ?, ?, 5, 5, 5, 0, '{}', 'hello') ON CONFLICT (pipeline, item_id, sha) DO NOTHING`).run(AT, H64).changes, 0);
  assert.equal(d.db.prepare("SELECT COUNT(*) AS n FROM doc_texts").get().n, 1);
});

test("DS-T2..T4: the CHECKs refuse over 60,000 characters, over 96,000 bytes, a wrong byte count, a bad kind and long parts", () => {
  const d = zenithDb();
  const refused = (o, what) => assert.throws(() => insDoc(d, o), /CHECK constraint failed/, what);
  refused({ body: "a".repeat(60_001), chars: 60_001, bytes: 60_001 }, "chars over 60,000");
  refused({ body: "本".repeat(32_001), chars: 32_001, bytes: 96_003 }, "bytes over 96,000");
  refused({ body: "本本", chars: 2, bytes: 2 }, "bytes not the body's UTF-8 length");
  refused({ source_kind: "html" }, "unknown kind");
  refused({ pipeline: "other" }, "unknown pipeline");
  refused({ sha: "abc" }, "short sha");
  refused({ parts_json: `{"x":"${"y".repeat(2000)}"}` }, "parts over 2,000");
  refused({ parts_json: "{" }, "parts not JSON");
  refused({ truncated: 2 }, "truncated not 0 or 1");
  assert.equal(insDoc(d, { body: "a".repeat(60_000), chars: 60_000, bytes: 60_000 }).changes, 1, "60,000 ASCII characters fit");
  assert.equal(insDoc(d, { sha: "b".repeat(64), body: "本".repeat(32_000), chars: 32_000, bytes: 96_000 }).changes, 1, "96,000 bytes fit");
  assert.throws(() => insCut(d, { detail_json: `{"x":"${"y".repeat(4000)}"}` }), /CHECK constraint failed/, "cut detail over 4,000");
  assert.throws(() => insCut(d, { excerpt_sha: "abc" }), /CHECK constraint failed/, "cut excerpt sha");
});

test("DS-T5: the migration is additive and idempotent; no worker code replaces, updates or deletes a doc_texts or doc_cuts row", () => {
  const file = readdirSync(MIGRATIONS).find((f) => /_doc_store\.sql$/.test(f));
  assert.ok(file, "the migration file");
  const sql = readFileSync(new URL(file, MIGRATIONS), "utf8");
  const ddl = sql.replace(/--[^\n]*/g, "");
  assert.doesNotMatch(ddl, /\b(DROP|ALTER|REPLACE|DELETE\s+FROM)\b|\bUPDATE\s+(?:OR\s+\w+\s+)?\w+\s+SET\b|\bINSERT\b/i, "only CREATE statements");
  for (const m of ddl.matchAll(/\bCREATE\s+(TABLE|INDEX|TRIGGER)\s+(\S+\s+\S+\s+\S+)/gi)) assert.match(m[2], /^IF NOT EXISTS\b/i, m[0]);
  const d = zenithDb();
  const master = () => d.rows("SELECT type, name, sql FROM sqlite_master ORDER BY name").map((r) => ({ ...r }));
  insDoc(d);
  const before = master();
  d.exec(sql);
  assert.deepEqual(master(), before, "a second run changes nothing");
  assert.equal(d.rows("SELECT COUNT(*) AS n FROM doc_texts")[0].n, 1);
  const names = d.rows(`SELECT name FROM sqlite_master WHERE name IN ('doc_texts','doc_cuts','doc_texts_at','doc_cuts_item','doc_cuts_excerpt','doc_texts_no_update',
    'doc_texts_no_delete','doc_cuts_no_update','doc_cuts_no_delete')`).length;
  assert.equal(names, 9, "two tables, three indexes, four triggers");
  const bad = [];
  for (const f of readdirSync(SRC).filter((n) => n.endsWith(".js"))) {
    const code = readFileSync(new URL(f, SRC), "utf8");
    for (const re of [/\bUPDATE\s+(?:OR\s+\w+\s+)?(?:\w+\.)?(doc_texts|doc_cuts)\b/gi, /\bDELETE\s+FROM\s+(?:\w+\.)?(doc_texts|doc_cuts)\b/gi,
      /\bREPLACE\s+INTO\s+(?:\w+\.)?(doc_texts|doc_cuts)\b/gi, /\bINTO\s+(doc_texts|doc_cuts)\b[^;`]*?\bDO\s+UPDATE\b/gi]) {
      for (const m of code.matchAll(re)) bad.push(`${f}: ${m[0].replace(/\s+/g, " ").slice(0, 60)}`);
    }
  }
  assert.deepEqual(bad, []);
});

// --- Harness ---------------------------------------------------------------------------------------------
const MIN = 60_000;
const hex = (s) => createHash("sha256").update(s).digest("hex");
const drain = () => X.takeKept({ docs: 1e6 });
const rows = (env, sql, ...a) => env.DB.db.prepare(sql).all(...a).map((r) => ({ ...r }));
const one = (env, sql, ...a) => rows(env, sql, ...a)[0];
const docCount = (env) => one(env, "SELECT COUNT(*) AS n FROM doc_texts").n;
const newEnv = (extra = {}) => ({ DB: zenithDb(), NEWS: newsDb(), ...TOKENS, ...extra });
const XD = JSON.parse(readFileSync(new URL("./fixtures/excerpt-digests.json", import.meta.url), "utf8"));
// A D1 wrapper: `seen` lists every SQL text; hooks.prepare(sql) may throw or return a stand-in statement;
// hooks.batch(stmts) may return a promise to use instead of the real batch.
function wrapDb(d, hooks = {}) {
  const seen = [];
  return new Proxy(d, {
    get(t, k) {
      if (k === "seen") return seen;
      if (k === "prepare") return (sql) => { seen.push(sql); return hooks.prepare?.(sql) ?? t.prepare(sql); };
      if (k === "batch") return (stmts) => hooks.batch?.(stmts) ?? t.batch(stmts);
      const v = t[k];
      return typeof v === "function" ? v.bind(t) : v;
    },
  });
}
// Runs fn with console.log, console.warn and console.error captured.
async function quiet(fn) {
  const out = { logs: [], warns: [], errors: [] };
  const l = mock.method(console, "log", (x) => { out.logs.push(String(x)); });
  const w = mock.method(console, "warn", (x) => { out.warns.push(String(x)); });
  const e = mock.method(console, "error", (x) => { out.errors.push(String(x)); });
  try { out.value = await fn(); } finally { l.mock.restore(); w.mock.restore(); e.mock.restore(); }
  return out;
}
let seq = 0;
function addItem(env, o = {}) {
  const n = ++seq;
  const r = { url: `https://example.com/syn/ds/${n}`, title: `Synthetic item ${n}`, state: "pending", excerpt: null, excerpt_status: null, excerpt_at: null,
    universe: "u1", nm_rowid: 500_000 + n, seen: new Date(Date.parse(AT) - n * MIN).toISOString(), source_key: "syn_src", ...o };
  return Number(env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified, ingested_at, state,
      excerpt, excerpt_status, excerpt_at, universe_id) VALUES (?, ?, 'TST', ?, ?, NULL, NULL, ?, 1, ?, ?, ?, ?, ?, ?)`)
    .run(r.nm_rowid, r.source_key, r.url, r.title, r.seen, r.seen, r.state, r.excerpt, r.excerpt_status, r.excerpt_at, r.universe).lastInsertRowid);
}
function addAux(env, o = {}) {
  const n = ++seq;
  const r = { url: `https://example.com/syn/da/${n}`, title: `Synthetic aux item ${n}`, source_key: "managed_syn_src", excerpt: null, excerpt_status: null,
    nm_rowid: 600_000 + n, seen: new Date(Date.parse(AT) - n * MIN).toISOString(), universe: "u1", ...o };
  return Number(env.DB.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, published, category, nm_first_seen,
      ingested_at, state, attempts, coverage_subject, excerpt, excerpt_status, universe_id) VALUES (?, ?, 'synthco', 'Synthco', 'private', ?, ?, NULL, NULL, ?, ?, 'pending', 0, 0, ?, ?, ?)`)
    .run(r.nm_rowid, r.source_key, r.url, r.title, r.seen, r.seen, r.excerpt, r.excerpt_status, r.universe).lastInsertRowid);
}
// A stashed read for an existing row: the item object noted with a page document, and its result.
function readOf(id, text, { status = "ok", excerpt = `Synthetic excerpt ${id}.` } = {}) {
  const item = { id, title: `Synthetic item ${id}` };
  X.noteDoc(item, { kind: "page", text, heading: "", anchored: true });
  return { item, status, excerpt, budget: 2500, cap: 2500 };
}
const pageText = (k, n = 400) => `Synthetic page ${k}. ${"Units ship to customers. ".repeat(Math.ceil(n / 25))}`.slice(0, n);

// --- DS-1 .. DS-6: the cap and the body by kind ------------------------------------------------------------
test("DS-1: the cap keeps 60,000 ASCII characters; text under it is kept whole", () => {
  const short = D.capDoc("a".repeat(1234));
  assert.deepEqual([short.chars, short.bytes, short.truncated], [1234, 1234, 0]);
  const exact = D.capDoc("y".repeat(60_000));
  assert.deepEqual([exact.chars, exact.bytes, exact.truncated], [60_000, 60_000, 0]);
  const c = D.capDoc("x".repeat(70_000));
  assert.deepEqual([c.chars, c.bytes, c.truncated, c.body === "x".repeat(60_000)], [60_000, 60_000, 1, true]);
  assert.deepEqual([D.CAP_CHARS, D.CAP_BYTES], [60_000, 96_000]);
});

test("DS-2: CJK text is cut at 96,000 UTF-8 bytes on a character boundary, before 60,000 characters", () => {
  const s = "本公司".repeat(20_000);
  const c = D.capDoc(s);
  assert.deepEqual([c.chars, c.bytes, c.truncated], [32_000, 96_000, 1]);
  assert.equal(Buffer.byteLength(c.body), c.bytes);
  assert.ok(s.startsWith(c.body));
  const mixed = "ab本".repeat(30_000); // 5 bytes every 3 characters
  const m = D.capDoc(mixed);
  assert.ok(m.bytes <= 96_000 && Buffer.byteLength(mixed.slice(0, m.chars + 1)) > 96_000, "the longest prefix that fits");
  assert.ok(mixed.startsWith(m.body) && m.bytes === Buffer.byteLength(m.body));
});

test("DS-3: an emoji at either cut is never split; a lone surrogate is stored as U+FFFD", () => {
  const c = D.capDoc(`${"a".repeat(59_999)}\u{1F680}tail`);
  assert.deepEqual([c.chars, c.truncated, c.body.isWellFormed()], [59_999, 1, true]);
  const e = D.capDoc("\u{1F600}".repeat(30_000)); // 60,000 units, 120,000 bytes
  assert.deepEqual([e.chars, e.bytes, e.body.isWellFormed()], [48_000, 96_000, true]);
  const lone = D.capDoc("abc\uD800def");
  assert.deepEqual([lone.body, lone.bytes], ["abc�def", Buffer.byteLength("abc�def")]);
});

test("DS-4: an SEC filing: the filing, then the exhibit; over the cap each part gets half and the unused half goes to the other", () => {
  const F = (n) => `F${"f".repeat(n - 1)}`, E = (n) => `E${"e".repeat(n - 1)}`;
  const both = D.docText({ kind: "sec", filing: F(1000), exhibit: E(2000) });
  assert.deepEqual([both.body, both.truncated, both.parts], [`${F(1000)}\n\n${E(2000)}`, 0, { filing: [0, 1000], exhibit: [1002, 3002] }]);
  assert.equal(both.full, both.body);
  const even = D.docText({ kind: "sec", filing: F(50_000), exhibit: E(50_000) });
  assert.deepEqual([even.chars, even.truncated, even.parts], [60_000, 1, { filing: [0, 29_999], exhibit: [30_001, 60_000] }]);
  assert.equal(even.full.length, 100_002, "full is the text before the cap");
  const small = D.docText({ kind: "sec", filing: F(10_000), exhibit: E(80_000) });
  assert.deepEqual([small.parts.filing, small.parts.exhibit], [[0, 10_000], [10_002, 60_000]], "the filing whole, the exhibit the rest");
  const cjk = D.docText({ kind: "sec", filing: "本".repeat(40_000), exhibit: E(10_000) });
  assert.ok(cjk.bytes <= 96_000 && cjk.body.endsWith(E(10_000)), "the byte cap shares the same way");
  assert.equal(Buffer.byteLength(cjk.body), cjk.bytes);
  const alone = D.docText({ kind: "sec", filing: F(500), exhibit: "" });
  assert.deepEqual([alone.body, alone.parts], [F(500), {}]);
});

test("DS-5: a PDF: its pages joined by form feeds, parts {pages: n}", () => {
  const t = D.docText({ kind: "pdf", pages: ["Page one text", "Page two text", "Page three"] });
  assert.deepEqual([t.kind, t.body, t.parts, t.truncated], ["pdf", "Page one text\fPage two text\fPage three", { pages: 3 }, 0]);
});

test("DS-6: each fetched corpus document is noted exactly when the read gives an ok or pdf excerpt; a Federal Register record keeps its head, then the supplementary text", async () => {
  const kinds = { page: "page", sec: "sec", pdf: "pdf", deckpage: "pdf", fedreg: "fedreg" };
  await withFetch(async () => {
    const docs = fetched();
    for (let k = 0; k < docs.length; k++) {
      const item = readItem(docs[k], k);
      const r = await X.fetchExcerpt({ CONTACT_EMAIL: SYN_CONTACT }, item, { budget: 2500 });
      const doc = X.takeReadDoc(item);
      if (["ok", "pdf"].includes(r.status)) assert.equal(doc?.kind, kinds[docs[k].kind], docs[k].id);
      else assert.equal(doc, null, docs[k].id);
      assert.equal(X.takeReadDoc(item), null, "taken once");
    }
    const fr = docs.find((d) => d.kind === "fedreg");
    const item = readItem(fr, 99);
    await X.fetchExcerpt({}, item, { budget: 2500 });
    const t = D.docText(X.takeReadDoc(item));
    assert.ok(t.body.startsWith("Notice: Notice of a synthetic program.\nAgency: Synthetic Agency"), t.body.slice(0, 80));
    const supp = X.fedregSupplementary(fr.govinfo.html);
    assert.equal(t.body.slice(t.parts.supplementary[0], t.parts.supplementary[1]), supp);
    assert.equal(t.body.slice(0, t.parts.head[1]), X.fedregExcerpt(fr.rec, "", 1e9));
  });
});

// --- DS-7 .. DS-11: the writes -----------------------------------------------------------------------------
// The document a corpus entry gives (for the sha checks of DS-7).
const PDF_PAGES = new Map();
async function docOf(d) {
  if (d.kind === "page") return { kind: "page", text: X.htmlToText(d.html) };
  if (d.kind === "sec") return { kind: "sec", filing: X.htmlToText(d.html), exhibit: d.exhibit ? X.htmlToText(d.exhibit.html) : "" };
  if (d.kind === "fedreg") return { kind: "fedreg", head: X.fedregExcerpt(d.rec, "", 1e9), supplementary: X.fedregSupplementary(d.govinfo.html) };
  if (!PDF_PAGES.has(d.url)) PDF_PAGES.set(d.url, (await pdfText([pdfBytes(d.pages)])).pages);
  return { kind: "pdf", pages: PDF_PAGES.get(d.url) };
}

test("DS-7: an enrich() tick writes no document; textStages() then keeps one per ok or pdf read, tied to its excerpt write, and none for any other result", async () => {
  drain();
  const env = newEnv();
  await enrichScenario(X, env);
  assert.equal(docCount(env), 0, "enrich() itself writes none");
  const reads = rows(env, "SELECT id, url, excerpt, excerpt_status, excerpt_at FROM items WHERE excerpt_status IN ('ok','pdf') ORDER BY id");
  assert.equal(reads.length, 13);
  for (let k = 0; k < 3; k++) await textStages(env, { now: Date.now() });
  const docs = rows(env, "SELECT * FROM doc_texts ORDER BY item_id");
  assert.deepEqual(docs.map((d) => d.item_id), reads.map((r) => r.id), "one per read, none for 404, retry or deferred rows");
  const byUrl = new Map(corpus().map((d) => [d.url, d]));
  for (const [k, r] of reads.entries()) {
    const d = docs[k];
    assert.deepEqual([d.universe_id, d.pipeline, d.status, d.fetched_at, d.excerpt_sha], ["u1", "coverage", r.excerpt_status, r.excerpt_at, hex(r.excerpt)]);
    assert.deepEqual([d.chars, d.bytes], [d.body.length, Buffer.byteLength(d.body)]);
    const t = D.docText(await docOf(byUrl.get(r.url)));
    assert.deepEqual([d.sha, d.full_chars, d.body], [hex(t.full), t.full.length, t.body], r.url);
  }
  assert.deepEqual(Object.fromEntries(["page", "sec", "pdf", "fedreg"].map((k) => [k, docs.filter((d) => d.source_kind === k).length])),
    { page: 7, sec: 3, pdf: 2, fedreg: 1 });
  assert.equal(drain().docs.length, 0, "the queue is empty");
});

test("DS-8: an identical re-read adds nothing; a read whose excerpt write was replaced keeps nothing; a changed text adds a row", async () => {
  drain();
  const env = newEnv();
  const id = addItem(env, { excerpt: "Synthetic excerpt.", excerpt_status: "ok", excerpt_at: AT });
  const entry = (text, at = AT) => ({ pipeline: "coverage", item_id: id, at, status: "ok", excerpt: "Synthetic excerpt.", doc: { kind: "page", text } });
  assert.deepEqual(await D.keepFetched(env, [entry(pageText(1))]), { kept: 1, same: 0, failed: 0, timed_out: 0 });
  assert.deepEqual(await D.keepFetched(env, [entry(pageText(1))]), { kept: 0, same: 1, failed: 0, timed_out: 0 });
  assert.deepEqual(await D.keepFetched(env, [entry(pageText(2), "2026-01-05T12:05:00.000Z")]), { kept: 0, same: 1, failed: 0, timed_out: 0 }, "not this row's write");
  assert.equal(docCount(env), 1);
  assert.deepEqual(await D.keepFetched(env, [entry(pageText(3))]), { kept: 1, same: 0, failed: 0, timed_out: 0 });
  assert.equal(docCount(env), 2);
});

// A news-monitor stand-in with the body column (or without it), and zenith rows whose feed carried their text.
function feedEnv({ body = true } = {}) {
  const news = new FakeD1();
  news.exec(`CREATE TABLE items (source_key TEXT, url TEXT, title TEXT, published TEXT, category TEXT, first_seen TEXT, notified INTEGER${body ? ", body TEXT" : ""})`);
  return { DB: zenithDb(), NEWS: news, hasBody: body };
}
function feedRow(env, k, { pipeline = "coverage", feed = true } = {}) {
  const text = `${pageText(k, 1720)} Synthetic feed body ${k}.`;
  const nm = Number((env.hasBody
    ? env.NEWS.db.prepare("INSERT INTO items (source_key, url, title, first_seen, notified, body) VALUES ('syn_src', ?, ?, ?, 1, ?)").run(`https://example.com/syn/f/${k}`, `Synthetic feed ${k}`, AT, text)
    : env.NEWS.db.prepare("INSERT INTO items (source_key, url, title, first_seen, notified) VALUES ('syn_src', ?, ?, ?, 1)").run(`https://example.com/syn/f/${k}`, `Synthetic feed ${k}`, AT))
    .lastInsertRowid);
  const o = { nm_rowid: nm, excerpt: feed ? `Synthetic feed excerpt ${k}.` : null, excerpt_status: feed ? "feed" : null };
  return { id: pipeline === "aux" ? addAux(env, o) : addItem(env, o), text, excerpt: o.excerpt };
}
const cursor = (env, key = D.FEED_CURSOR.coverage) => one(env, "SELECT value FROM meta WHERE key = ?", key)?.value ?? null;

test("DS-9: the feed keeper keeps each feed body once, at most 10 a tick; a page with 15 feed rows moves the cursor to the 10th, and the next tick keeps the other 5", async () => {
  drain();
  const env = feedEnv();
  const feeds = [];
  for (let k = 1; k <= 20; k++) {
    const r = feedRow(env, k, { feed: k % 4 !== 0 });
    if (k % 4 !== 0) feeds.push(r);
  }
  assert.equal(feeds.length, 15);
  const news = wrapDb(env.NEWS);
  const e = { ...env, NEWS: news };
  const t1 = await D.docStoreTick(e, { now: Date.parse(AT) });
  assert.deepEqual([t1.feed_coverage.scanned, t1.feed_coverage.feed, t1.feed_coverage.kept], [20, 10, 10]);
  assert.equal(cursor(env), String(feeds[9].id), "the cursor stops at the 10th feed row");
  const t2 = await D.docStoreTick(e, { now: Date.parse(AT) + 5 * MIN });
  assert.deepEqual([t2.feed_coverage.feed, t2.feed_coverage.kept], [5, 5]);
  const last = one(env, "SELECT MAX(id) AS n FROM items").n;
  assert.equal(cursor(env), String(last), "then to the page end");
  const t3 = await D.docStoreTick(e, { now: Date.parse(AT) + 10 * MIN });
  assert.deepEqual([t3.feed_coverage.scanned, t3.feed_coverage.kept], [0, 0]);
  const docs = rows(env, "SELECT * FROM doc_texts ORDER BY item_id");
  assert.deepEqual(docs.map((d) => d.item_id), feeds.map((f) => f.id), "every feed row once, no other row");
  for (const [k, d] of docs.entries()) {
    assert.deepEqual([d.source_kind, d.status, d.pipeline, d.body, d.excerpt_sha, d.sha], ["feed", "feed", "coverage", feeds[k].text, hex(feeds[k].excerpt), hex(feeds[k].text)]);
  }
  assert.deepEqual(docs.slice(0, 10).map((d) => d.fetched_at), Array(10).fill(AT), "fetched_at is the keep time");
  assert.ok(news.seen.length >= 2 && news.seen.every((s) => /^\s*SELECT\b/.test(s)), "NEWS: SELECT only");
  assert.ok(news.seen.every((s) => /FROM items WHERE rowid IN/.test(s)));
});

test("DS-9: a news-monitor database without the body column: no throw, the cursor stays, one warning", async () => {
  drain();
  const env = feedEnv({ body: false });
  feedRow(env, 1);
  const r = await quiet(() => D.docStoreTick(env, { now: Date.parse(AT) }));
  assert.equal(r.value.feed_coverage.error, 1);
  assert.equal(cursor(env), null, "the cursor is not moved");
  assert.equal(docCount(env), 0);
  assert.deepEqual(r.errors, []);
  assert.ok(r.warns.length <= 1 && r.warns.every((w) => w.startsWith("document store:")), JSON.stringify(r.warns));
  const again = await quiet(() => D.docStoreTick(env, { now: Date.parse(AT) }));
  assert.deepEqual(again.warns, [], "warned once");
});

test("DS-9: a feed body write that fails or runs out of time leaves the cursor where it was, and the next tick keeps those rows", async () => {
  const cases = {
    failing: { prepare: (s) => { if (s.includes("INTO doc_texts")) throw new Error("synthetic insert failure"); } },
    hanging: { batch: (stmts) => (stmts.some((s) => s.sql.includes("INTO doc_texts")) ? new Promise(() => {}) : undefined) },
  };
  for (const [what, hooks] of Object.entries(cases)) {
    drain();
    const env = feedEnv();
    const feeds = [1, 2, 3].map((k) => feedRow(env, k));
    const r = await quiet(async () => {
      const t = await D.docStoreTick({ ...env, DB: wrapDb(env.DB, hooks) }, { now: Date.parse(AT), timeoutMs: 100 });
      await new Promise((done) => setTimeout(done, 300)); // the keeper's own timer ends its write too
      return t;
    });
    if (what === "failing") assert.deepEqual([r.value.feed_coverage.kept, r.value.feed_coverage.held], [0, 1]);
    assert.deepEqual(r.errors, [], what);
    assert.equal(cursor(env), null, `${what}: the cursor is not moved`);
    assert.equal(docCount(env), 0, what);
    const next = await D.docStoreTick(env, { now: Date.parse(AT) + 5 * MIN });
    assert.deepEqual([next.feed_coverage.feed, next.feed_coverage.kept], [3, 3], what);
    assert.equal(cursor(env), String(feeds.at(-1).id), what);
  }
});

test("DS-10: aux reads and aux feed bodies are kept as aux documents, tied to page_at", async () => {
  drain();
  const env = feedEnv();
  const page = fetched().find((d) => d.kind === "page");
  const a = addAux(env, { url: page.url, title: page.title });
  const f = feedRow(env, 7, { pipeline: "aux" });
  const out = await withFetch(() => enrichAuxText(env, { now: Date.parse(AT) }));
  assert.equal(out.ok, 1);
  assert.equal(docCount(env), 0, "the aux reader writes none itself");
  await textStages(env, { now: Date.parse(AT) });
  const row = one(env, "SELECT page_excerpt, page_at FROM aux_items WHERE id = ?", a);
  const docs = rows(env, "SELECT * FROM doc_texts ORDER BY item_id");
  assert.deepEqual(docs.map((d) => [d.pipeline, d.item_id, d.source_kind, d.status]), [["aux", a, "page", "ok"], ["aux", f.id, "feed", "feed"]]);
  assert.deepEqual([docs[0].fetched_at, docs[0].excerpt_sha, docs[0].body], [row.page_at, hex(row.page_excerpt), X.htmlToText(page.html)]);
  assert.equal(cursor(env, D.FEED_CURSOR.aux), String(f.id));
});

test("DS-10: an aux read whose page write was refused keeps no document", async () => {
  drain();
  const env = newEnv();
  const later = "2026-01-05T12:05:00.000Z";
  const written = addAux(env);
  env.DB.db.prepare("UPDATE aux_items SET page_excerpt = 'Synthetic aux excerpt.', page_status = 'ok', page_at = ? WHERE id = ?").run(AT, written);
  const refused = addAux(env); // its page write was refused: no page_at
  const entry = (id, text, at = AT) => ({ pipeline: "aux", item_id: id, at, status: "ok", excerpt: "Synthetic aux excerpt.", doc: { kind: "page", text } });
  assert.deepEqual(await D.keepFetched(env, [entry(written, pageText(1))]), { kept: 1, same: 0, failed: 0, timed_out: 0 });
  assert.deepEqual(await D.keepFetched(env, [entry(written, pageText(2), later)]), { kept: 0, same: 1, failed: 0, timed_out: 0 }, "not this row's page write");
  assert.deepEqual(await D.keepFetched(env, [entry(refused, pageText(3))]), { kept: 0, same: 1, failed: 0, timed_out: 0 }, "a refused page write");
  assert.deepEqual(rows(env, "SELECT pipeline, item_id FROM doc_texts").map((d) => [d.pipeline, d.item_id]), [["aux", written]]);
});

test("DS-11: the admin SEC refresh keeps its documents inline, with no cron stage", async () => {
  drain();
  const env = newEnv({ CONTACT_EMAIL: SYN_CONTACT });
  const secs = fetched().filter((d) => d.kind === "sec").slice(0, 3);
  const ids = secs.map((d) => addItem(env, { url: d.url, title: d.title }));
  const r = await withFetch(() => X.refreshSecExcerpts(env, { limit: 5 }));
  assert.equal(r.ok, 3, JSON.stringify(r));
  const docs = rows(env, `SELECT d.item_id, d.source_kind, d.fetched_at = i.excerpt_at AS tied, d.excerpt_sha, i.excerpt
    FROM doc_texts d JOIN items i ON i.id = d.item_id ORDER BY d.item_id`);
  assert.deepEqual(docs.map((d) => [d.item_id, d.source_kind, d.tied, d.excerpt_sha === hex(d.excerpt)]), ids.map((id) => [id, "sec", 1, true]));
  assert.equal(drain().docs.length, 0, "nothing queued");
});

test("DS-11: the queue holds 24 reads (the oldest dropped and counted); a tick keeps 6 reads and 600,000 input characters, the rest on later ticks", async () => {
  drain();
  const env = newEnv();
  const ids = [];
  for (let k = 0; k < 30; k++) ids.push(addItem(env, { excerpt: `Synthetic excerpt ${k}.`, excerpt_status: "ok", excerpt_at: AT }));
  const results = ids.map((id, k) => readOf(id, pageText(k), { excerpt: `Synthetic excerpt ${k}.` }));
  assert.equal(X.stashReads(results, { pipeline: "coverage", at: AT, env: {} }), 30);
  const t1 = await D.docStoreTick(env, { now: Date.now() });
  assert.deepEqual([t1.reads.taken, t1.reads.dropped, t1.reads.waiting, t1.reads.kept], [6, 6, 18, 6]);
  for (let k = 0; k < 3; k++) await D.docStoreTick(env, { now: Date.now() });
  assert.equal((await D.docStoreTick(env, { now: Date.now() })).reads.taken, 0);
  assert.deepEqual(rows(env, "SELECT item_id FROM doc_texts ORDER BY item_id").map((r) => r.item_id), ids.slice(6), "the six oldest were dropped");
  // The character budget: 250,000-character documents, two a tick; one over the budget alone is still kept.
  drain();
  const big = [0, 1, 2].map((k) => addItem(env, { excerpt: `Synthetic big ${k}.`, excerpt_status: "ok", excerpt_at: AT }));
  X.stashReads(big.map((id, k) => readOf(id, "z".repeat(250_000), { excerpt: `Synthetic big ${k}.` })), { pipeline: "coverage", at: AT, env: {} });
  assert.equal((await D.docStoreTick(env, { now: Date.now() })).reads.taken, 2);
  assert.equal((await D.docStoreTick(env, { now: Date.now() })).reads.taken, 1);
  const huge = addItem(env, { excerpt: "Synthetic huge.", excerpt_status: "ok", excerpt_at: AT });
  X.stashReads([readOf(huge, "q".repeat(700_000), { excerpt: "Synthetic huge." })], { pipeline: "coverage", at: AT, env: {} });
  const h = await D.docStoreTick(env, { now: Date.now() });
  assert.deepEqual([h.reads.taken, h.reads.kept], [1, 1]);
  assert.deepEqual({ ...one(env, "SELECT chars, full_chars, truncated FROM doc_texts WHERE item_id = ?", huge) }, { chars: 60_000, full_chars: 700_000, truncated: 1 });
  // Only ok and pdf reads with an excerpt and a noted document are stashed.
  const other = addItem(env);
  assert.equal(X.stashReads([readOf(other, "x", { status: "skipped_empty" }), readOf(other, "x", { excerpt: "" }), { item: { id: other }, status: "ok", excerpt: "e" }],
    { pipeline: "coverage", at: AT, env: {} }), 0);
});

// --- DS-F1 .. DS-F5: fail-open ------------------------------------------------------------------------------
const enrichDigest = (e) => ({ result: sha(e.result), rows: sha(e.rows) });

test("DS-F1: the doc_texts table missing: enrich() writes the recorded rows; the stage counts the failure and never throws", async () => {
  drain();
  const env = newEnv();
  env.DB.exec("DROP TABLE doc_texts");
  assert.deepEqual(enrichDigest(await enrichScenario(X, env)), XD.enrich);
  const r = await quiet(() => textStages(env, { now: Date.now() }));
  assert.ok(r.value.docs.reads.failed >= 1, JSON.stringify(r.value));
  assert.deepEqual(r.errors, []);
  assert.ok(r.warns.every((w) => w.startsWith("document store:")));
});

test("DS-F2: an insert that throws is counted and the rest go on; enrich() writes the recorded rows", async () => {
  drain();
  const base = newEnv();
  let n = 0;
  const env = { ...base, DB: wrapDb(base.DB, { prepare: (s) => { if (s.includes("INTO doc_texts") && n++ === 0) throw new Error("synthetic insert failure"); } }) };
  assert.deepEqual(enrichDigest(await enrichScenario(X, env)), XD.enrich);
  const r = await quiet(() => D.docStoreTick(env, { now: Date.now() }));
  assert.deepEqual([r.value.reads.taken, r.value.reads.failed, r.value.reads.kept], [6, 1, 5]);
  assert.deepEqual(r.errors, []);
});

test("DS-F3: a database that never answers: keepFetched and the stage return by the timer", async () => {
  drain();
  const base = newEnv();
  const id = addItem(base, { excerpt: "Synthetic excerpt.", excerpt_status: "ok", excerpt_at: AT });
  const hang = { ...base, DB: wrapDb(base.DB, { batch: () => new Promise(() => {}) }) };
  let t0 = Date.now();
  const k = await D.keepFetched(hang, [{ pipeline: "coverage", item_id: id, at: AT, status: "ok", excerpt: "e", doc: { kind: "page", text: "t" } }], AT, { timeoutMs: 50 });
  assert.equal(k.timed_out, 1);
  assert.ok(Date.now() - t0 < 2_000);
  const never = { bind: () => never, first: () => new Promise(() => {}), all: () => new Promise(() => {}), run: () => new Promise(() => {}) };
  const stuck = { ...base, DB: wrapDb(base.DB, { prepare: () => never }) };
  t0 = Date.now();
  const s = await D.docStoreTick(stuck, { now: Date.now(), timeoutMs: 50 });
  assert.equal(s.timed_out, 1);
  assert.ok(Date.now() - t0 < 2_000);
});

test("DS-F4: DOC_STORE=off prepares no document or keeper statement, stashes nothing, and enrich() writes the recorded rows", async () => {
  for (const off of ["off", " OFF "]) {
    drain();
    const base = newEnv({ DOC_STORE: off });
    const env = { ...base, DB: wrapDb(base.DB), NEWS: wrapDb(base.NEWS) };
    assert.deepEqual(enrichDigest(await enrichScenario(X, env)), XD.enrich);
    assert.equal(drain().docs.length, 0, "nothing stashed");
    const before = env.DB.seen.length;
    assert.deepEqual(await textStages(env, { now: Date.now() }), { docs: { off: true } });
    assert.equal(env.DB.seen.length, before, "the stage made no statement");
    assert.equal(await X.keepReads(env, [readOf(1, "x")], { at: AT }), null);
    assert.ok(!env.DB.seen.some((s) => /doc_texts|doc_feed_cursor/.test(s)));
    assert.deepEqual(env.NEWS.seen, []);
  }
  for (const on of [undefined, "on", "yes"]) assert.equal(X.docStoreOn({ DOC_STORE: on }), true, String(on));
});

// One 5-minute cron tick at a weekday 07:05 ET (the brief store runs), the corpus stub for fetch.
const ORDER = ["ingest", "delivery", "enrich", "bill lines", "aux ingest", "wargov excerpts", "gate budget", "aux text", "expansion backfill", "brief store", "push", "sec parties"];
const TUE_EST = Date.parse("2026-01-06T12:05:00Z");
async function cron(env, db) {
  const labels = [], errors = [];
  const l = mock.method(console, "log", (x) => { labels.push(x); });
  const e = mock.method(console, "error", (x) => { errors.push(String(x)); });
  const w = mock.method(console, "warn", () => {});
  const real = globalThis.fetch;
  globalThis.fetch = fetchStub();
  try {
    const waits = [];
    await worker.scheduled({ cron: "*/5 * * * *", scheduledTime: TUE_EST }, env, { waitUntil: (p) => waits.push(p) });
    await Promise.all(waits);
  } finally { l.mock.restore(); e.mock.restore(); w.mock.restore(); globalThis.fetch = real; }
  return { labels, errors, brief: db.rows("SELECT status FROM brief_days WHERE day = '2026-01-06'").map((r) => r.status) };
}

test("DS-F5: with the keep path throwing, hanging, or given a 300,000-character page, the cron logs today's stage order and the brief store runs in the same tick", async () => {
  const big = corpus().find((d) => d.url?.endsWith("/big"));
  const page = fetched().find((d) => d.kind === "page");
  const cases = {
    throwing: [page, { prepare: (s) => { if (s.includes("INTO doc_texts")) throw new Error("synthetic insert failure"); } }],
    hanging: [page, { batch: (stmts) => (stmts.some((s) => s.sql.includes("INTO doc_texts")) ? new Promise(() => {}) : undefined) }],
    big: [big, {}],
  };
  const saved = D.KEEP_TIMER.ms;
  D.KEEP_TIMER.ms = 100;
  try {
    for (const [what, [doc, hooks]] of Object.entries(cases)) {
      drain();
      const base = newEnv();
      addItem(base, { url: doc.url, title: doc.title });
      const r = await cron({ ...base, DB: wrapDb(base.DB, hooks) }, base.DB);
      assert.deepEqual(r.labels, ORDER, what);
      assert.deepEqual(r.errors, [], what);
      assert.deepEqual(r.brief, ["ok"], `${what}: the brief is stored`);
      assert.equal(docCount(base), what === "big" ? 1 : 0, what);
    }
  } finally { D.KEEP_TIMER.ms = saved; }
  const d = rows({ DB: (await (async () => { drain(); const b = newEnv(); addItem(b, { url: big.url, title: big.title }); await cron(b, b.DB); return b; })()).DB },
    "SELECT chars, full_chars, truncated FROM doc_texts")[0];
  assert.deepEqual([d.chars, d.truncated], [60_000, 1]);
  assert.ok(d.full_chars > 250_000, "the text pass's whole output, before the cap");
});

// --- DS-R1: the admin route ---------------------------------------------------------------------------------
async function get(env, path, token) {
  const r = await worker.fetch(new Request(`https://zenith.test${path}`, { headers: token ? { authorization: `Bearer ${token}` } : {} }), env);
  return { status: r.status, text: await r.text() };
}
function keysOf(v, out = new Set()) {
  if (Array.isArray(v)) v.forEach((x) => keysOf(x, out));
  else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) { out.add(k); keysOf(x, out); }
  return out;
}

test("DS-R1: GET /v1/admin/doc answers admin only, metadata only (no text), 400 for a bad query, 404 for an unknown item or another universe's", async () => {
  drain();
  const env = newEnv();
  const id = addItem(env, { excerpt: "Synthetic excerpt.", excerpt_status: "ok", excerpt_at: AT });
  const secret = "Synthetic stored body that no answer may carry.";
  await D.keepFetched(env, [{ pipeline: "coverage", item_id: id, at: AT, status: "ok", excerpt: "Synthetic excerpt.",
    doc: { kind: "sec", filing: secret, exhibit: "Exhibit text." } }]);
  const path = `/v1/admin/doc?kind=coverage&item_id=${id}`;
  assert.equal((await get(env, path)).status, 401);
  assert.equal((await get(env, path, TOKENS.APP_TOKEN)).status, 403);
  assert.equal((await get(env, path, TOKENS.GRADER_TOKEN)).status, 403);
  const ok = await get(env, path, TOKENS.ADMIN_TOKEN);
  assert.equal(ok.status, 200);
  const body = JSON.parse(ok.text);
  assert.deepEqual(Object.keys(body), ["kind", "item_id", "docs", "more"]);
  assert.deepEqual([body.kind, body.item_id, body.more, body.docs.length], ["coverage", id, false, 1]);
  const d = body.docs[0];
  assert.deepEqual(Object.keys(d), ["doc_id", "source_kind", "status", "fetched_at", "full_chars", "chars", "bytes", "truncated", "sha12", "excerpt12", "parts"]);
  assert.deepEqual([d.source_kind, d.status, d.fetched_at, d.sha12, d.excerpt12, d.parts], ["sec", "ok", AT, hex(`${secret}\n\nExhibit text.`).slice(0, 12),
    hex("Synthetic excerpt.").slice(0, 12), { filing: [0, secret.length], exhibit: [secret.length + 2, secret.length + 15] }]);
  for (const k of ["body", "text", "excerpt"]) assert.ok(!keysOf(body).has(k), k);
  assert.ok(!ok.text.includes("Synthetic stored body") && !ok.text.includes("Exhibit text"), "no text in the answer");
  for (const q of ["kind=other&item_id=1", "kind=coverage&item_id=x", "kind=coverage", "item_id=1", "kind=aux&item_id=-1", "kind=coverage&item_id=1234567890123"]) {
    const r = await get(env, `/v1/admin/doc?${q}`, TOKENS.ADMIN_TOKEN);
    assert.deepEqual([r.status, JSON.parse(r.text)], [400, { error: D.DOC_BAD_QUERY }], q);
  }
  assert.equal((await get(env, `/v1/admin/doc?kind=aux&item_id=${id}`, TOKENS.ADMIN_TOKEN)).status, 404, "no aux row with that id");
  const other = addItem(env, { universe: "u2" });
  assert.equal((await get(env, `/v1/admin/doc?kind=coverage&item_id=${other}`, TOKENS.ADMIN_TOKEN)).status, 404, "another universe's item");
  // Newest 20, and more.
  for (let k = 0; k < 21; k++) {
    await D.keepFetched(env, [{ pipeline: "coverage", item_id: id, at: AT, status: "ok", excerpt: "Synthetic excerpt.", doc: { kind: "page", text: pageText(k) } }]);
  }
  const many = JSON.parse((await get(env, path, TOKENS.ADMIN_TOKEN)).text);
  assert.deepEqual([many.docs.length, many.more], [20, true]);
  assert.ok(many.docs.every((x, k) => k === 0 || x.doc_id < many.docs[k - 1].doc_id), "newest first");
});

// --- DS-I1: the item record ---------------------------------------------------------------------------------
test("DS-I1: the item record lists the item's documents (metadata only, newest five, this universe's), the page one line each; a failed read is unavailable and the rest identical", async () => {
  drain();
  const env = newEnv();
  const id = addItem(env, { excerpt: "Synthetic excerpt.", excerpt_status: "ok", excerpt_at: AT });
  const keep = (text, kind = "page") => D.keepFetched(env, [{ pipeline: "coverage", item_id: id, at: AT, status: "ok", excerpt: "Synthetic excerpt.",
    doc: kind === "page" ? { kind, text } : { kind: "sec", filing: text, exhibit: "Exhibit." } }]);
  const empty = await loadItemRecord(env.DB, { kind: "coverage", id, universe: "u1" });
  assert.deepEqual(empty.documents, { status: "ok", more: false, rows: [] });
  await keep("Synthetic stored page text, never served.");
  await keep("x".repeat(70_000), "sec");
  // A row of another universe for the same item id is never listed.
  env.DB.db.prepare(`INSERT INTO doc_texts (universe_id, pipeline, item_id, source_kind, status, fetched_at, sha, full_chars, chars, bytes, truncated, parts_json, body)
    VALUES ('u2', 'coverage', ?, 'page', 'ok', ?, ?, 3, 3, 3, 0, '{}', 'abc')`).run(id, AT, "c".repeat(64));
  const rec = await loadItemRecord(env.DB, { kind: "coverage", id, universe: "u1" });
  assert.equal(rec.documents.status, "ok");
  assert.deepEqual(rec.documents.rows.map((d) => [d.source_kind, d.truncated, d.chars]), [["sec", 1, 60_000], ["page", 0, 41]]);
  assert.deepEqual(Object.keys(rec.documents.rows[0]), ["doc_id", "source_kind", "status", "fetched_at", "full_chars", "chars", "bytes", "truncated", "sha12", "excerpt12"]);
  assert.equal(rec.documents.rows[0].excerpt12, hex("Synthetic excerpt.").slice(0, 12));
  assert.ok(!JSON.stringify(rec).includes("Synthetic stored page text"), "no text in the record");
  // The page: one line per document, escaped.
  env.DB.db.prepare(`INSERT INTO doc_texts (universe_id, pipeline, item_id, source_kind, status, fetched_at, sha, full_chars, chars, bytes, truncated, parts_json, body)
    VALUES ('u1', 'coverage', ?, 'page', '<b>syn</b>', ?, ?, 3, 3, 3, 0, '{}', 'abc')`).run(id, AT, "d".repeat(64));
  const view = async (db) => String((await itemView({ auth: { ok: true }, env: { DB: db }, url: new URL(`https://zenith.test/p/item?kind=coverage&id=${id}`),
    tickers: ["TST"], who: { actor: "app" }, now: Date.parse(AT) })).body);
  const html = await view(env.DB);
  assert.equal((html.match(/Stored document: /g) || []).length, 3);
  assert.ok(html.includes("status &lt;b&gt;syn&lt;/b&gt;") && !html.includes("<b>syn</b>"), "escaped");
  assert.ok(html.includes("60,000 of 70,010 characters kept (cut at the cap)"));
  assert.ok(!html.includes("Synthetic stored page text") && !html.includes("abc"), "no text on the page");
  // Six documents: the newest five and more.
  for (let k = 0; k < 4; k++) await keep(pageText(k));
  const many = await loadItemRecord(env.DB, { kind: "coverage", id, universe: "u1" });
  assert.deepEqual([many.documents.rows.length, many.documents.more], [5, true]);
  assert.ok((await view(env.DB)).includes("More documents are stored; showing the newest 5."));
  // The read throws (or the table is missing): unavailable, the rest of the record identical.
  const failing = wrapDb(env.DB, { prepare: (sql) => { if (sql === DOCS_SQL) throw new Error("synthetic read failure"); } });
  const bad = await loadItemRecord(failing, { kind: "coverage", id, universe: "u1" });
  assert.deepEqual(bad, { ...many, documents: { status: "unavailable", rows: [], more: false } });
  for (const r of [many, bad]) assert.deepEqual(Object.keys(r.documents), ["status", "rows", "more"]);
  assert.ok((await view(failing)).includes("The stored documents could not be read."));
  // /v1/item carries documents and no body.
  const r = await worker.fetch(new Request(`https://zenith.test/v1/item?kind=coverage&id=${id}`, { headers: { authorization: `Bearer ${TOKENS.APP_TOKEN}` } }), env);
  const body = await r.json();
  assert.equal(r.status, 200);
  assert.equal(body.documents.rows.length, 5);
  assert.ok(!keysOf(body).has("body"));
  // An item with no stored document renders no document line.
  const none = addItem(env);
  const plain = String((await itemView({ auth: { ok: true }, env: { DB: env.DB }, url: new URL(`https://zenith.test/p/item?kind=coverage&id=${none}`),
    tickers: ["TST"], who: { actor: "app" }, now: Date.parse(AT) })).body);
  assert.ok(!plain.includes("Stored document") && !plain.includes("stored documents"));
});

// --- DS-K1, DS-P1: the text_kept tile and the query plans ------------------------------------------------------
test("DS-K1: text_kept is ok when every read of the day with text has a kept document (a day with none is ok), warn when one is missing; never red", async () => {
  drain();
  const env = newEnv();
  const day = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10); // yesterday, so GET /v1/ledger shows it
  const tile = async () => textKeptCheck({ db: env.DB, day });
  assert.deepEqual(await tile(), { status: "ok", value: 0, expect: 0, detail: { reads: 0, kept: 0, missing: 0 } });
  const at = (h) => `${day}T${String(h).padStart(2, "0")}:10:00.000Z`;
  const reads = [1, 5, 23].map((h, k) => addItem(env, { excerpt: `Synthetic excerpt ${k}.`, excerpt_status: k === 1 ? "pdf" : "ok", excerpt_at: at(h) }));
  addItem(env, { excerpt: "Synthetic other day.", excerpt_status: "ok", excerpt_at: "2026-01-04T23:59:00.000Z" });
  addItem(env, { excerpt: "Synthetic summary.", excerpt_status: "feed_summary", excerpt_at: at(3) });
  const keep = (id, k, o = {}) => D.keepFetched(env, [{ pipeline: "coverage", item_id: id, at: at([1, 5, 23][k]), status: "ok", excerpt: `Synthetic excerpt ${k}.`,
    doc: { kind: "page", text: pageText(k) }, ...o }]);
  await keep(reads[0], 0);
  await keep(reads[1], 1);
  await keep(reads[1], 1, { doc: { kind: "page", text: pageText(9) } }); // a second document of the same item counts once
  let t = await tile();
  assert.deepEqual([t.status, t.value, t.expect, t.detail.missing], ["warn", 2, 3, 1]);
  // A feed body or an aux document of that item is not a kept read.
  const f = feedEnv();
  const fr = feedRow(f, 1);
  await D.docStoreTick(f, { now: Date.parse(at(23)) });
  f.DB.db.prepare("UPDATE items SET excerpt_status = 'ok', excerpt_at = ? WHERE id = ?").run(at(23), fr.id);
  assert.deepEqual(await textKeptCheck({ db: f.DB, day }), { status: "warn", value: 0, expect: 1, detail: { reads: 1, kept: 0, missing: 1 } });
  await keep(reads[2], 2);
  t = await tile();
  assert.deepEqual([t.status, t.value, t.expect], ["ok", 3, 3]);
  // In the daily run: right after the first thirteen checks (later checks follow it), its label on GET /v1/ledger.
  assert.equal(C.CHECKS[13], "text_kept");
  const r = await C.runChecks(env, { now: Date.now(), day, dry: false, deps: {} });
  assert.deepEqual(r.rows.find((x) => x.check_id === "text_kept").status, "ok");
  const v = await worker.fetch(new Request("https://zenith.test/v1/ledger", { headers: { authorization: `Bearer ${TOKENS.APP_TOKEN}` } }), env);
  const tiles = (await v.json()).tiles;
  assert.deepEqual(tiles.find((x) => x.id === "text_kept"), { id: "text_kept", label: "Every fetched text is kept", status: "ok", value: 3, expect: 3 });
});

test("DS-K1: on the day the store starts, text_kept counts the reads from its first kept read on; a store that kept no read counts the whole day", async () => {
  drain();
  const env = newEnv();
  const day = "2026-01-05", next = "2026-01-06";
  const at = (h, d = day) => `${d}T${String(h).padStart(2, "0")}:10:00.000Z`;
  const tile = (d = day) => textKeptCheck({ db: env.DB, day: d });
  // Two reads before the store kept anything; a feed body and an aux document kept earlier do not start it.
  addItem(env, { excerpt: "Synthetic early 0.", excerpt_status: "ok", excerpt_at: at(2) });
  addItem(env, { excerpt: "Synthetic early 1.", excerpt_status: "pdf", excerpt_at: at(5) });
  insDoc(env.DB, { item_id: 900_001, source_kind: "feed", status: "feed", fetched_at: at(1), sha: "e".repeat(64) });
  insDoc(env.DB, { pipeline: "aux", item_id: 900_002, fetched_at: at(1), sha: "f".repeat(64) });
  assert.deepEqual(await tile(), { status: "warn", value: 0, expect: 2, detail: { reads: 2, kept: 0, missing: 2 } }, "no kept read: the whole day");
  const id = addItem(env, { excerpt: "Synthetic kept.", excerpt_status: "ok", excerpt_at: at(12) });
  await D.keepFetched(env, [{ pipeline: "coverage", item_id: id, at: at(12), status: "ok", excerpt: "Synthetic kept.", doc: { kind: "page", text: pageText(1) } }]);
  assert.deepEqual(await tile(), { status: "ok", value: 1, expect: 1, detail: { reads: 1, kept: 1, missing: 0 } });
  // A later read of that day with no document warns; the next day counts all its reads.
  addItem(env, { excerpt: "Synthetic missed.", excerpt_status: "ok", excerpt_at: at(18) });
  assert.deepEqual(await tile(), { status: "warn", value: 1, expect: 2, detail: { reads: 2, kept: 1, missing: 1 } });
  addItem(env, { excerpt: "Synthetic next day.", excerpt_status: "ok", excerpt_at: at(0, next) });
  assert.deepEqual(await tile(next), { status: "warn", value: 0, expect: 1, detail: { reads: 1, kept: 0, missing: 1 } });
});

const plan = (db, sql) => db.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all().map((r) => r.detail);
test("DS-P1: the kept count searches doc_texts_at by its range; the record and route reads search doc_texts by its unique index; the writes and the keeper search by key", () => {
  const db = zenithDb();
  const kept = plan(db, TEXT_CHECK_SQL.kept);
  assert.ok(kept.includes("SEARCH doc_texts USING INDEX doc_texts_at (fetched_at>? AND fetched_at<?)") && kept.every((x) => !/^SCAN|autoindex/.test(x)), kept.join(" | "));
  // The reads keep their items plan; the store's first kept read is the first match on doc_texts_at in order.
  const reads = plan(db, TEXT_CHECK_SQL.reads);
  assert.deepEqual(reads, ["SEARCH items USING INDEX idx_items_excerpt (excerpt_status=?)", "SCALAR SUBQUERY 1", "SCAN doc_texts USING INDEX doc_texts_at"], reads.join(" | "));
  for (const sql of [DOCS_SQL, D.ROUTE_SQL]) {
    const p = plan(db, sql);
    assert.equal(p[0], "SEARCH d USING INDEX sqlite_autoindex_doc_texts_1 (pipeline=? AND item_id=?)", p.join(" | "));
    assert.ok(p.every((x) => !/^SCAN/.test(x)), p.join(" | "));
  }
  for (const [k, sql] of Object.entries(D.DOC_SQL)) {
    const p = plan(db, sql);
    assert.ok(p.some((x) => ["SEARCH i USING INTEGER PRIMARY KEY (rowid=?)", "SEARCH a USING INTEGER PRIMARY KEY (rowid=?)"].includes(x)) && p.every((x) => !/^SCAN/.test(x)), `${k}: ${p.join(" | ")}`);
  }
  for (const t of ["items", "aux_items"]) {
    assert.deepEqual(plan(db, `SELECT id, excerpt_status FROM ${t} WHERE id > ?1 ORDER BY id LIMIT ${D.FEED_PAGE}`), [`SEARCH ${t} USING INTEGER PRIMARY KEY (rowid>?)`]);
  }
});
