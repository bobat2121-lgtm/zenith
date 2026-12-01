// Golden documents (worker/src/golden-docs.js, golden_docs) and the replay side of the cut line and the more
// route: the table's constraints, the admin capture (copy, fresh read with no item write, rebuilt, dry run, caps,
// the SEC lease, 409 while a replay is armed or a grounding series is open), goldenCut on a replay claim (only
// when the arm lists cut, docs_max_id, the 1,000 ms timer), the replay pipeline of POST /v1/more (gate order,
// usable documents only, replay keys on every row), loadTrustSetsReplay, cut_json's shape and the log lint.
// The grader-route bytes are GK-0 (test/golden-docs-bytes.test.js). Synthetic rows only: generated sentences,
// example.com and www.sec.gov URLs from the synthetic corpus, syn_* sources and run ids.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { hookJsonImports, zenithDb, newsDb, FakeD1, TOKENS } from "./helpers/worker-env.js";
import { corpus, withFetch, SYN_CONTACT } from "./helpers/syn-docs.js";

hookJsonImports();
const { default: worker } = await import("../worker/src/index.js");
const G = await import("../worker/src/golden-docs.js");
const TT = await import("../worker/src/trust-texts.js");
const X = await import("../worker/src/excerpt.js");
const D = await import("../worker/src/doc-store.js");
const W = await import("../worker/src/doc-windows.js");
const S = await import("../worker/src/text-segments.js");
const { RUBRIC_VERSION } = await import("../worker/src/rubric.generated.js");

const sha = (s) => createHash("sha256").update(s).digest("hex");
const MIN = 60_000, HOUR = 60 * MIN;
const iso = (ms = 0) => new Date(Date.now() + ms).toISOString();

function prose(chars, seed = 1) {
  let s = "", k = seed;
  while (s.length < chars) { s += `Synthetic golden sentence ${k} reports orders of $${k}.5 million and a margin of ${k % 40}% for the period. `; k++; }
  return s.slice(0, chars);
}
const BODY = prose(20_000); // six windows
const EXCERPT = `${BODY.slice(0, 1_500)} … ${BODY.slice(9_000, 9_400)}`;

// --- Synthetic rows --------------------------------------------------------------------------------
const newEnv = (extra = {}) => ({ DB: zenithDb(), NEWS: newsDb(), ...TOKENS, CONTACT_EMAIL: SYN_CONTACT, ...extra });
let gseq = 0;
function golden(env, over = {}) {
  const n = ++gseq;
  const g = { code: `SYNGK${n}`, ticker: "TST", title: `Synthetic golden title ${n}`, url: `https://example.com/syn/gk/${n}`, excerpt: EXCERPT,
    excerpt_status: "ok", ref: null, active: 1, universe: "u1", ...over };
  return Number(env.DB.db.prepare(`INSERT INTO golden_items (code, class, basis, ticker, source_key, role, affects, title, url, published, first_seen,
      first_seen_rule, excerpt, excerpt_status, admit, expect, ref, note, active, added_at, universe_id) VALUES (?, 'anchor', 'rule', ?, 'syn_src_gk', NULL, NULL, ?, ?,
      '2026-03-03T00:00:00Z', '2026-03-03T01:00:00Z', 'published_plus_1h', ?, ?, NULL, '{"TST":[40,60]}', ?, NULL, ?, ?, ?)`)
    .run(g.code, g.ticker, g.title, g.url, g.excerpt, g.excerpt_status, g.ref, g.active, iso(-HOUR), g.universe).lastInsertRowid);
}
const CUT = (over = {}) => G.cutJsonOf({ v: 1, budget: 2500, chars_in: 18_000, chars_out: 1_900, anchored: 1, tail_chars: 300, tail_sections: 1, sent_total: 120,
  sent_kept: 14, sent_long: 2, figs_doc: 80, figs_out: 61, items_doc: 3, items_out: 2, cut_any: 1, rebuilt: 1, ...over }, "page", ["2.02", "9.01", "bad item"]);
function goldenDoc(env, goldenId, { body = BODY, excerpt = EXCERPT, rebuilt = 1, universe = "u1", kind = "page", parts = "{}", cut = CUT() } = {}) {
  return Number(env.DB.db.prepare(`INSERT INTO golden_docs (universe_id, golden_id, source_kind, origin, from_doc_id, captured_at, sha, full_chars, chars, bytes,
      truncated, excerpt_sha, rebuilt, cut_json, parts_json, body) VALUES (?, ?, ?, 'read', NULL, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)`)
    .run(universe, goldenId, kind, iso(-2 * HOUR), sha(body), body.length, body.length, Buffer.byteLength(body), sha(excerpt), rebuilt, JSON.stringify(cut), parts, body)
    .lastInsertRowid);
}
let rseq = 0;
// A replay (armed unless status says otherwise), its queue row for the golden item leased to `claim`, and its arm row.
function replay(env, goldenIds, { claim = "syn-claim-gk", components = ["cut", "more"], arm = true, status = "armed", pass = 1, until = iso(30 * MIN),
  state = "claimed", docsMax = 1_000, control = 0 } = {}) {
  const id = `syn-replay-gk-${++rseq}`;
  env.DB.db.prepare(`INSERT INTO replays (id, rubric_version, base_version, kind, scope, status, armed_at, n_items) VALUES (?, ?, ?, 'baseline', 'full', ?, ?, ?)`)
    .run(id, RUBRIC_VERSION, RUBRIC_VERSION, status, iso(-HOUR), goldenIds.length);
  for (const g of goldenIds) {
    env.DB.db.prepare("INSERT INTO replay_queue (replay_id, golden_id, pass, state, claim_id, claimed_until, attempts) VALUES (?, ?, ?, ?, ?, ?, 1)")
      .run(id, g, pass, state, claim, until);
  }
  if (arm) {
    env.DB.db.prepare(`INSERT INTO replay_ground_arms (replay_id, universe_id, components, hold, control, reference_id, as_of, docs_max_id, armed_at)
      VALUES (?, 'u1', ?, 0, ?, ?, ?, ?, ?)`).run(id, JSON.stringify(control ? [] : components), control, control ? null : "syn-replay-ref", iso(-HOUR), docsMax, iso(-HOUR));
  }
  return id;
}
const armOf = (components, docs_max_id = 1_000) => ({ armed_at: iso(-HOUR), as_of: iso(-HOUR), docs_max_id, components, hold: false, control: false });

function spied(env, seen) {
  const db = env.DB;
  return { ...env, DB: new Proxy(db, { get(t, k) {
    if (k === "prepare") return (q) => { seen.push(String(q)); return t.prepare(q); };
    const v = t[k]; return typeof v === "function" ? v.bind(t) : v;
  } }) };
}
async function post(env, path, body, role = "grader") {
  const pending = [];
  const bearer = { grader: TOKENS.GRADER_TOKEN, admin: TOKENS.ADMIN_TOKEN, app: TOKENS.APP_TOKEN }[role];
  const r = await worker.fetch(new Request(`https://zenith.test${path}`, { method: "POST",
    headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" }, body: JSON.stringify(body) }), env,
  { waitUntil: (p) => { pending.push(p); } });
  const text = await r.text();
  await Promise.all(pending);
  return { status: r.status, text, headers: r.headers, body: (() => { try { return JSON.parse(text); } catch { return null; } })() };
}
const more = (env, body, role) => post(env, "/v1/more", body, role);
const capture = (env, body) => post(env, "/v1/admin/golden-docs", body, "admin");
const reads = (env) => env.DB.rows("SELECT * FROM more_reads ORDER BY id");
const docs = (env) => env.DB.rows("SELECT * FROM golden_docs ORDER BY id");
async function quiet(fn) {
  const w = mock.method(console, "warn", () => {});
  try { return await fn(); } finally { w.mock.restore(); }
}

// --- The table -------------------------------------------------------------------------------------
test("GK-1: golden_docs is append-only; its checks refuse a store copy without its source, a wrong byte count, an oversized cut_json and a repeated document", () => {
  const env = newEnv();
  const objects = env.DB.rows("SELECT type, name FROM sqlite_master WHERE tbl_name = 'golden_docs' AND name NOT LIKE 'sqlite_autoindex%' ORDER BY type, name")
    .map((r) => `${r.type}:${r.name}`);
  assert.deepEqual(objects, ["index:golden_docs_golden", "table:golden_docs", "trigger:golden_docs_no_delete", "trigger:golden_docs_no_update"]);
  const g = golden(env);
  const id = goldenDoc(env, g);
  assert.throws(() => env.DB.db.prepare("UPDATE golden_docs SET rebuilt = 0 WHERE id = ?").run(id), /append-only/);
  assert.throws(() => env.DB.db.prepare("DELETE FROM golden_docs WHERE id = ?").run(id), /append-only/);
  const ins = (over) => {
    const r = { origin: "read", from: null, body: "Synthetic body.", bytes: null, cut: "{}", sha: sha(`x${Math.random()}`), ...over };
    env.DB.db.prepare(`INSERT INTO golden_docs (universe_id, golden_id, source_kind, origin, from_doc_id, captured_at, sha, full_chars, chars, bytes, truncated,
        excerpt_sha, rebuilt, cut_json, parts_json, body) VALUES ('u1', ?, 'page', ?, ?, ?, ?, 15, 15, ?, 0, ?, 1, ?, '{}', ?)`)
      .run(g, r.origin, r.from, iso(), r.sha, r.bytes ?? Buffer.byteLength(r.body), sha("e"), r.cut, r.body);
  };
  assert.throws(() => ins({ origin: "store" }), /CHECK/);
  ins({ origin: "store", from: 7 });
  assert.throws(() => ins({ bytes: 99 }), /CHECK/);
  assert.throws(() => ins({ cut: JSON.stringify({ x: "y".repeat(4_000) }) }), /CHECK/);
  assert.throws(() => ins({ sha: sha(BODY) }), /UNIQUE/);
});

// --- Capture ---------------------------------------------------------------------------------------
const PAGES = corpus().filter((d) => d.kind === "page").slice(0, 8);
const SECS = corpus().filter((d) => d.kind === "sec").slice(0, 3);
// The excerpt the live reader builds from a corpus document: what a golden item froze when its page had not changed.
async function frozenExcerpt(d) {
  return withFetch(async () => {
    const it = { id: null, url: d.url, title: d.title, excerpt_tries: 0, role: null, source_key: "syn_src_gk" };
    const r = await X.fetchExcerpt({ CONTACT_EMAIL: SYN_CONTACT }, it, { budget: 2500 });
    X.takeReadDoc(it);
    return r.excerpt;
  });
}

test("GK-1: the body is checked before any statement: limit 0 and 7, a bad code list and a non-boolean dry_run are 400", async () => {
  const env = newEnv();
  for (const body of [{ limit: 0 }, { limit: 7 }, { limit: "4" }, { limit: 2.5 }, { codes: [] }, { codes: ["bad code!"] }, { codes: "SYNGK1" }, { dry_run: "yes" }, [1],
    { after: -1 }, { after: "4" }, { after: 1.5 }, { after: true }]) {
    const seen = [];
    const r = await capture(spied(env, seen), body);
    assert.equal(r.status, 400, JSON.stringify(body));
    assert.equal(r.body.error, G.CAPTURE_BAD_BODY);
    assert.ok(!seen.some((q) => /golden|replay|doc_texts/.test(q)), seen.join("\n"));
  }
  // A body that is missing, not JSON (an unquoted dry run) or null never runs a capture with the defaults.
  for (const raw of ["{dry_run: true}", '{"dry_run": true,}', "", "null"]) {
    const seen = [];
    const r = await worker.fetch(new Request("https://zenith.test/v1/admin/golden-docs", { method: "POST",
      headers: { authorization: `Bearer ${TOKENS.ADMIN_TOKEN}`, "content-type": "application/json" }, body: raw }), spied(env, seen), { waitUntil() {} });
    assert.equal(r.status, 400, JSON.stringify(raw));
    assert.equal(JSON.parse(await r.text()).error, G.CAPTURE_BAD_BODY);
    assert.ok(!seen.some((q) => /golden|replay|doc_texts/.test(q)), seen.join("\n"));
  }
  assert.equal((await post(env, "/v1/admin/golden-docs", {}, "grader")).status, 403);
  assert.equal((await post(env, "/v1/admin/golden-docs", {}, "app")).status, 403);
});

test("GK-1: a linked live document with the golden excerpt is copied (origin store); others are read with an id-less row copy and no item write", async () => {
  const env = newEnv();
  // The live item and its kept document, whose excerpt is the golden excerpt.
  const p0 = PAGES[0];
  const ex0 = await frozenExcerpt(p0);
  const liveId = Number(env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, nm_first_seen, ingested_at, state, attempts, excerpt, excerpt_status, excerpt_at)
    VALUES (1, 'syn_src_gk', 'TST', ?, ?, ?, ?, 'graded', 1, ?, 'ok', ?)`).run(p0.url, p0.title, iso(-HOUR), iso(-HOUR), ex0, "2026-06-01T00:00:00.000Z").lastInsertRowid);
  const doc0 = await withFetch(async () => {
    const it = { id: liveId, url: p0.url, title: p0.title, excerpt_tries: 0, role: null, source_key: "syn_src_gk" };
    await X.fetchExcerpt(env, it, { budget: 2500 });
    return X.takeReadDoc(it);
  });
  const kept = await D.keepFetched(env, [{ pipeline: "coverage", item_id: liveId, at: "2026-06-01T00:00:00.000Z", status: "ok", title: p0.title, budget: 2500,
    cap: 2500, excerpt: ex0, doc: doc0 }]);
  assert.equal(kept.kept, 1);
  const gStore = golden(env, { url: p0.url, title: p0.title, excerpt: ex0, ref: `item:${liveId}` });
  // A page that still gives its frozen excerpt, and one that changed since (its excerpt no longer rebuilds).
  const ex1 = await frozenExcerpt(PAGES[1]);
  const gRead = golden(env, { url: PAGES[1].url, title: PAGES[1].title, excerpt: ex1 });
  const gChanged = golden(env, { url: PAGES[2].url, title: PAGES[2].title, excerpt: `Synthetic excerpt frozen before the page changed. ${prose(400, 3)}` });
  const seen = [];
  const stub = await withFetch(async (f) => { const r = await capture(spied(env, seen), { limit: 6 }); assert.equal(r.status, 200, r.text); env.answer = r.body; return f; });
  const a = env.answer;
  assert.deepEqual(a.items.map((e) => [e.code, e.origin, e.status, e.rebuilt]),
    [[`SYNGK${gseq - 2}`, "store", "stored", 1], [`SYNGK${gseq - 1}`, "read", "stored", 1], [`SYNGK${gseq}`, "read", "stored", 0]]);
  for (const e of a.items) assert.deepEqual(Object.keys(e), ["code", "origin", "status", "chars", "rebuilt"]);
  assert.ok(!stub.calls.includes(p0.url), "the copied item is not fetched");
  assert.ok(stub.calls.includes(PAGES[1].url) && stub.calls.includes(PAGES[2].url));
  assert.ok(!seen.some((q) => /^\s*(UPDATE|INSERT INTO|DELETE FROM)\s+(items|aux_items)\b/i.test(q)), "the reader wrote no item row");
  const rows = docs(env);
  const store = rows.find((r) => r.golden_id === gStore);
  const src = env.DB.rows("SELECT * FROM doc_texts WHERE item_id = ?", liveId)[0];
  assert.deepEqual([store.origin, store.from_doc_id, store.sha, store.body, store.excerpt_sha, store.captured_at], ["store", src.id, src.sha, src.body, sha(ex0), src.fetched_at]);
  const cut = env.DB.rows("SELECT * FROM doc_cuts WHERE doc_id = ?", src.id)[0];
  assert.equal(JSON.parse(store.cut_json).chars_in, cut.chars_in);
  const read = rows.find((r) => r.golden_id === gRead);
  assert.deepEqual([read.origin, read.from_doc_id, read.rebuilt, read.excerpt_sha], ["read", null, 1, sha(ex1)]);
  assert.equal(rows.find((r) => r.golden_id === gChanged).rebuilt, 0);
  // No text, URL or title in the answer.
  for (const s of [p0.url, p0.title, PAGES[1].url, ex1.slice(0, 40)]) assert.ok(!JSON.stringify(a).includes(s));
  // The next call: the usable ones are not picked again; the changed one is still pending (its row is not usable).
  const again = await withFetch(() => capture(env, { limit: 6 }));
  assert.deepEqual(again.body.items.map((e) => [e.code, e.status]), [[`SYNGK${gseq}`, "same"]]);
  const audit = env.DB.rows("SELECT action, target_kind, target_id FROM audit_log WHERE target_id = 'golden_docs'");
  assert.equal(audit.length, 2);
});

test("GK-1: a dry run fetches and writes nothing; limit 6 reads at most 6 rows", async () => {
  const env = newEnv();
  for (let k = 0; k < 8; k++) golden(env, { url: PAGES[k % PAGES.length].url, title: PAGES[k % PAGES.length].title });
  const calls = [];
  const deps = { fetchExcerpt: async (e, it) => { calls.push(it.url); X.noteDoc(it, { kind: "page", text: prose(6_000, calls.length), heading: "", anchored: 1 }); return { status: "ok", excerpt: "x" }; } };
  const dry = await G.goldenDocsRoute(env, { dry_run: true, limit: 6 }, { actor: "syn-admin", via: "token" }, { deps });
  const body = JSON.parse(await dry.text());
  assert.equal(body.dry_run, true);
  assert.deepEqual(body.items.map((e) => e.status), Array(6).fill("would_read"));
  assert.equal(calls.length, 0);
  assert.equal(docs(env).length, 0);
  const real = JSON.parse(await (await G.goldenDocsRoute(env, { limit: 6 }, { actor: "syn-admin", via: "token" }, { deps })).text());
  assert.equal(calls.length, 6);
  assert.equal(real.items.length, 6);
  assert.equal(real.pending, 8);
  assert.equal(docs(env).length, 6);
  // The stub's documents do not rebuild the golden excerpts (rebuilt 0), so all 8 stay pending: the default limit picks 4,
  // the two never read first, and names the rest as waiting.
  const codes = env.DB.rows("SELECT code FROM golden_items ORDER BY id").map((r) => r.code);
  const next = JSON.parse(await (await G.goldenDocsRoute(env, {}, null, { deps })).text());
  assert.equal(next.items.length, 4, "default limit 4");
  assert.deepEqual(next.items.map((e) => e.code), [codes[6], codes[7], codes[0], codes[1]]);
  assert.deepEqual(next.waiting, codes.slice(2, 6));
  assert.deepEqual(real.waiting, codes.slice(6));
});

test("GK-1: items whose documents never rebuild do not hold back the rest: every pending item is read within two calls", async () => {
  const env = newEnv();
  for (let k = 0; k < 8; k++) golden(env, { url: `https://example.com/syn/gk-order/${k}` });
  const calls = [];
  const deps = { fetchExcerpt: async (e, it) => { calls.push(it.url); X.noteDoc(it, { kind: "page", text: prose(6_000, calls.length), heading: "", anchored: 1 }); return { status: "ok" }; } };
  for (let k = 0; k < 2; k++) await G.goldenDocsRoute(env, {}, null, { deps });
  assert.deepEqual([...new Set(calls)].sort(), Array.from({ length: 8 }, (_, k) => `https://example.com/syn/gk-order/${k}`).sort());
  // The third sec.gov row is reached on the next call once the first two have rows that do not rebuild.
  const env2 = newEnv();
  const secs = [0, 1, 2].map((k) => golden(env2, { url: `https://www.sec.gov/Archives/edgar/data/9990${k}/syn-gk-order-${k}.htm` }));
  const secCalls = [];
  const secDeps = { fetchExcerpt: async (e, it) => { secCalls.push(it.url); X.noteDoc(it, { kind: "page", text: prose(5_000, 70 + secCalls.length), heading: "", anchored: 1 }); return { status: "ok" }; },
    takeSecLease: async () => true, releaseSecLease: async () => {} };
  const first = JSON.parse(await (await G.goldenDocsRoute(env2, {}, null, { deps: secDeps })).text());
  assert.deepEqual(first.items.map((e) => e.status), ["stored", "stored", "sec_later"]);
  const second = JSON.parse(await (await G.goldenDocsRoute(env2, {}, null, { deps: secDeps })).text());
  assert.equal(second.items[0].code, `SYNGK${gseq}`);
  assert.equal(second.items[0].status, "stored");
  assert.ok(docs(env2).some((r) => r.golden_id === secs[2]));
});

test("golden capture: reads that write no row do not hold back the rest; following next_after reaches every good item within 3 calls", async () => {
  const env = newEnv();
  // Four items whose reads fail without writing a row (an HTTP status, no document, a throw, another HTTP status), then four good ones.
  const fails = ["http_404", "no_document", "throw", "http_503"];
  const bad = fails.map((s, k) => golden(env, { url: `https://example.com/syn/gk-page/bad-${k}` }));
  const good = [0, 1, 2, 3].map((k) => golden(env, { url: `https://example.com/syn/gk-page/good-${k}` }));
  const status = new Map(bad.map((id, k) => [`https://example.com/syn/gk-page/bad-${k}`, fails[k]]));
  const deps = {
    fetchExcerpt: async (e, it) => {
      const s = status.get(it.url);
      if (s === "throw") throw new TypeError("syn read failure");
      if (s) return s === "no_document" ? {} : { status: s };
      X.noteDoc(it, { kind: "page", text: prose(6_000, it.url.length), heading: "", anchored: 1 });
      return { status: "ok" };
    },
    cutManifest: () => ({ v: 1, budget: 2500, chars_in: 6_000, chars_out: 1_000, anchored: 1, rebuilt: 1 }),
  };
  const usable = () => new Set(docs(env).filter((r) => r.rebuilt === 1).map((r) => r.golden_id));
  const answers = [];
  let body = {};
  await quiet(async () => {
    for (let k = 0; k < 3 && !good.every((id) => usable().has(id)); k++) {
      const a = JSON.parse(await (await G.goldenDocsRoute(env, body, null, { deps })).text());
      answers.push(a);
      body = { after: a.next_after };
    }
  });
  assert.deepEqual([...usable()].sort((a, b) => a - b), good, "all four good items stored within 3 calls");
  assert.ok(answers.length <= 3);
  const codeOf = (id) => env.DB.rows("SELECT code FROM golden_items WHERE id = ?", id)[0].code;
  // The first call reads the four failing ones (never tried, id order) and names the last as the cursor.
  assert.deepEqual(answers[0].items.map((e) => [e.code, e.status]), bad.map((id, k) => [codeOf(id), ["http_404", "no_document", "error", "http_503"][k]]));
  assert.equal(answers[0].next_after, bad[3]);
  assert.deepEqual(answers[1].items.map((e) => [e.code, e.status]), good.map((id) => [codeOf(id), "stored"]));
  // The failing ones are still pending: they wait after the wrap, and the cursor names the last good one.
  assert.deepEqual([answers[1].waiting, answers[1].next_after], [bad.map(codeOf), good[3]]);
  assert.deepEqual(Object.keys(answers[1]), ["ok", "pending", "picked", "totals", "items", "check", "waiting", "next_after"]);
  // The cursor is a rotation of id order: after the last id it wraps to the first; a dry run answers it too and writes nothing.
  const env2 = newEnv();
  const ids = [0, 1, 2, 3, 4].map((k) => golden(env2, { url: `https://example.com/syn/gk-page/rot-${k}` }));
  const dry = (after, limit) => G.goldenDocsRoute(env2, { dry_run: true, after, limit }, null, { deps }).then((r) => r.json());
  const codes2 = env2.DB.rows("SELECT code FROM golden_items WHERE id IN (SELECT value FROM json_each(?)) ORDER BY id", JSON.stringify(ids)).map((r) => r.code);
  let r = await dry(ids[2], 2);
  assert.deepEqual([r.items.map((e) => e.code), r.waiting, r.next_after], [codes2.slice(3, 5), [...codes2.slice(0, 3)], ids[4]]);
  r = await dry(ids[4], 2);
  assert.deepEqual([r.items.map((e) => e.code), r.waiting, r.next_after], [codes2.slice(0, 2), codes2.slice(2), ids[1]]);
  r = await dry(0, 6);
  assert.deepEqual([r.items.map((e) => e.code), r.waiting, r.next_after], [codes2, [], null]);
  assert.equal(docs(env2).length, 0);
});

test("GK-1: a document already stored for an older excerpt is answered stale_excerpt, not same; check lists read documents over twice chars_in", async () => {
  const env = newEnv();
  const g = golden(env, { url: "https://example.com/syn/gk-stale" });
  const text = prose(6_000, 81);
  const deps = { fetchExcerpt: async (e, it) => { X.noteDoc(it, { kind: "page", text, heading: "", anchored: 1 }); return { status: "ok" }; } };
  const first = JSON.parse(await (await G.goldenDocsRoute(env, {}, null, { deps })).text());
  assert.deepEqual(first.items.map((e) => e.status), ["stored"]);
  assert.deepEqual(JSON.parse(await (await G.goldenDocsRoute(env, {}, null, { deps })).text()).items.map((e) => e.status), ["same"]);
  env.DB.db.prepare("UPDATE golden_items SET excerpt = ? WHERE id = ?").run("Synthetic excerpt loaded later.", g);
  const later = JSON.parse(await (await G.goldenDocsRoute(env, {}, null, { deps })).text());
  assert.deepEqual(later.items.map((e) => e.status), ["stale_excerpt"]);
  assert.equal(docs(env).length, 1);
  // check: a read document more than twice chars_in is listed; one at most twice is not.
  const env2 = newEnv();
  const big = golden(env2, { url: "https://example.com/syn/gk-check/1" });
  golden(env2, { url: "https://example.com/syn/gk-check/2" });
  const ins = { "https://example.com/syn/gk-check/1": 2_000, "https://example.com/syn/gk-check/2": 3_000 };
  let url = null;
  const deps2 = { fetchExcerpt: async (e, it) => { url = it.url; X.noteDoc(it, { kind: "page", text: prose(6_000, url.length), heading: "", anchored: 1 }); return { status: "ok" }; },
    cutManifest: () => ({ v: 1, budget: 2500, chars_in: ins[url], chars_out: 1_000, anchored: 1, rebuilt: 1 }) };
  const r = JSON.parse(await (await G.goldenDocsRoute(env2, {}, null, { deps: deps2 })).text());
  assert.deepEqual(r.items.map((e) => e.status), ["stored", "stored"]);
  assert.deepEqual(r.check, [env2.DB.rows("SELECT code FROM golden_items WHERE id = ?", big)[0].code]);
});

test("GK-1: sec.gov rows: two a call under one SEC lease, the third left as sec_later, the lease released once; a lease held elsewhere reads none", async () => {
  const env = newEnv();
  const secIds = SECS.map((d, k) => golden(env, { url: `https://www.sec.gov/Archives/edgar/data/9990${k}/syn-gk-${k}.htm`, title: d.title }));
  const page = golden(env, { url: PAGES[0].url, title: PAGES[0].title }); // its stub document does not rebuild: picked by each call
  const run = async (held) => {
    const calls = [], took = [], released = [];
    const deps = {
      fetchExcerpt: async (e, it) => { calls.push(it.url); X.noteDoc(it, { kind: "page", text: prose(5_000, calls.length + 9), heading: "", anchored: 1 }); return { status: "ok" }; },
      takeSecLease: async (db, at) => { took.push(at); return held; },
      releaseSecLease: async (db, until) => { released.push(until); },
    };
    const r = JSON.parse(await (await G.goldenDocsRoute(env, { limit: 6 }, null, { now: Date.parse("2026-06-09T15:10:00.000Z"), deps })).text());
    return { r, calls, took, released };
  };
  const busy = await run(false);
  assert.deepEqual(busy.r.items.map((e) => e.status), ["sec_busy", "sec_busy", "sec_busy", "stored"]);
  assert.ok(!busy.calls.some((u) => u.includes("sec.gov")), "nothing fetched from sec.gov");
  assert.deepEqual(busy.released, [], "a lease not taken is not released");
  const ok = await run(true);
  assert.deepEqual(ok.r.items.map((e) => e.status), ["stored", "stored", "sec_later", "stored"]);
  assert.equal(ok.calls.filter((u) => u.includes("sec.gov")).length, 2);
  assert.deepEqual(ok.took, ["2026-06-09T15:10:00.000Z"], "one take");
  assert.deepEqual(ok.released, [X.secLeaseUntil("2026-06-09T15:10:00.000Z")], "released once, with the until of the take");
  assert.deepEqual(docs(env).map((r) => r.golden_id).sort(), [secIds[0], secIds[1], page, page].sort());
  // A throwing release is logged with a fixed tag and the error's name only.
  const lines = [];
  const w = mock.method(console, "warn", (...a) => lines.push(a));
  try {
    await G.goldenDocsRoute(env, { limit: 6 }, null, { deps: { takeSecLease: async () => true,
      releaseSecLease: async () => { throw new TypeError("syn release failure with text"); },
      fetchExcerpt: async (e, it) => { X.noteDoc(it, { kind: "page", text: prose(5_000, 31), heading: "", anchored: 1 }); return { status: "ok" }; } } });
  } finally { w.mock.restore(); }
  assert.deepEqual(lines, [["golden docs lease release failed", "TypeError"]]);
});

test("GK-11: cut_json holds the integer values, the source kind and at most 8 item numbers, never detail_json, under 700 chars", async () => {
  const env = newEnv();
  golden(env, { url: PAGES[0].url });
  const items = Array.from({ length: 64 }, (_, k) => `${(k % 9) + 1}.${String(k).padStart(2, "0")}`);
  const big = { v: 1, kind: "page", items: { doc: items, out: items }, pad: "z".repeat(3_400) };
  const detail = JSON.stringify(big).slice(0, 4_000);
  const m = { v: 1, source_kind: "page", budget: 2500, chars_in: 59_999, chars_out: 2_500, anchored: null, tail_chars: 99_999, tail_sections: 99, sent_total: 99_999,
    sent_kept: 99_999, sent_long: 99_999, figs_doc: 99_999, figs_out: 99_999, items_doc: 64, items_out: 64, cut_any: 1, rebuilt: 1,
    detail_json: JSON.stringify({ ...big, pad: "z".repeat(4_000 - JSON.stringify({ ...big, pad: "" }).length) }) };
  assert.ok(m.detail_json.length === 4_000 && detail.length === 4_000);
  const deps = { fetchExcerpt: async (e, it) => { X.noteDoc(it, { kind: "page", text: prose(60_000, 2), heading: "", anchored: 1 }); return { status: "ok" }; },
    cutManifest: () => m };
  const r = JSON.parse(await (await G.goldenDocsRoute(env, {}, null, { deps })).text());
  assert.equal(r.items[0].status, "stored");
  const [row] = docs(env);
  const c = JSON.parse(row.cut_json);
  assert.deepEqual(Object.keys(c), ["v", "budget", "chars_in", "chars_out", "anchored", "tail_chars", "tail_sections", "sent_total", "sent_kept", "sent_long",
    "figs_doc", "figs_out", "items_doc", "items_out", "cut_any", "rebuilt", "source_kind", "items_out_list"]);
  assert.deepEqual(c.items_out_list, items.slice(0, 8));
  assert.equal(c.anchored, null);
  assert.ok(!("detail_json" in c));
  assert.ok(row.cut_json.length < 700, String(row.cut_json.length));
});

test("GK-8: the capture answers 409 while a replay is armed or a grounding series is open, 200 once it is closed", async () => {
  const at = (k) => new Date(Date.parse("2026-06-01T00:00:00Z") + k * HOUR).toISOString();
  const treated = (env, status, k, review) => {
    const id = `syn-replay-series-${k}`;
    env.DB.db.prepare(`INSERT INTO replays (id, rubric_version, base_version, kind, scope, status, armed_at, n_items) VALUES (?, ?, ?, 'baseline', 'full', ?, ?, 1)`)
      .run(id, RUBRIC_VERSION, RUBRIC_VERSION, status, at(k));
    env.DB.db.prepare(`INSERT INTO replay_ground_arms (replay_id, universe_id, components, hold, control, reference_id, as_of, docs_max_id, armed_at, summary_json)
      VALUES (?, 'u1', '["cut"]', 0, 0, 'syn-replay-control', ?, 0, ?, ?)`).run(id, at(k), at(k), review === undefined ? null : JSON.stringify({ review }));
  };
  const control = (env, k) => {
    const id = `syn-replay-control-${k}`;
    env.DB.db.prepare(`INSERT INTO replays (id, rubric_version, base_version, kind, scope, status, armed_at, n_items) VALUES (?, ?, ?, 'baseline', 'full', 'done', ?, 1)`)
      .run(id, RUBRIC_VERSION, RUBRIC_VERSION, at(k));
    env.DB.db.prepare(`INSERT INTO replay_ground_arms (replay_id, universe_id, components, hold, control, reference_id, as_of, docs_max_id, armed_at)
      VALUES (?, 'u1', '[]', 0, 1, NULL, ?, 0, ?)`).run(id, at(k), at(k));
  };
  const status = async (setup) => { const env = newEnv(); setup(env); return (await capture(env, { dry_run: true })).status; };
  assert.equal(await status(() => {}), 200, "no treated arm on the version");
  assert.equal(await status((e) => control(e, 1)), 200, "a control arm alone");
  assert.equal(await status((e) => treated(e, "failed", 1, [])), 409, "one treated arm failed");
  assert.equal(await status((e) => treated(e, "armed", 1)), 409, "one armed");
  assert.equal(await status((e) => treated(e, "passed", 1, [])), 200, "the newest passed with an empty review");
  assert.equal(await status((e) => treated(e, "passed", 1, ["no_envelope"])), 409, "the newest passed with a review");
  assert.equal(await status((e) => { treated(e, "passed", 1, []); treated(e, "failed", 2, []); }), 409, "the newest failed");
  assert.equal(await status((e) => { treated(e, "failed", 1, []); treated(e, "failed", 2, []); treated(e, "failed", 3, []); }), 200, "three treated arms");
  assert.equal(await status((e) => { treated(e, "failed", 1, []); treated(e, "aborted", 2, []); }), 409, "an aborted arm is not counted");
  assert.equal(await status((e) => { treated(e, "failed", 1, []); e.DB.db.exec("UPDATE replays SET rubric_version = 'r-syn-other'"); }), 200, "another version");
  // Any replay armed: 409 (a plain baseline with no arm row).
  assert.equal(await status((e) => replay(e, [golden(e)], { arm: false })), 409);
  // A missing arm table counts as closed.
  const bare = new FakeD1();
  bare.exec("CREATE TABLE replays (id TEXT PRIMARY KEY, status TEXT, rubric_version TEXT, kind TEXT, armed_at TEXT)");
  assert.equal(await G.seriesOpen(bare), false);
  assert.equal(await quiet(() => G.seriesOpen({ prepare: () => { throw new Error("syn read failure"); } })), true, "any other read error refuses");
});

// --- goldenCut ---------------------------------------------------------------------------------------
const claimOut = (ids, excerpt = EXCERPT) => ({ claim_id: "syn-claim-gk", replay_id: "syn-replay-x", items: ids.map((id) => ({ item_id: id, ticker: "TST", title: "t", excerpt })) });

test("GK-2: goldenCut adds the cut object only when the arm lists cut; more is 1 only with more listed; no usable document is none", async () => {
  const env = newEnv();
  const g1 = golden(env), g2 = golden(env), g3 = golden(env);
  const d1 = goldenDoc(env, g1);
  goldenDoc(env, g2, { rebuilt: 0 });
  const seen = [];
  const plain = claimOut([g1, g2, g3]);
  const before = JSON.stringify(plain);
  for (const arm of [null, { ...armOf(["cut"]), control: true, components: [] }, armOf(["raises", "facts"])]) {
    assert.equal(await G.goldenCut(spied(env, seen), plain, arm), plain);
    assert.equal(JSON.stringify(plain), before);
  }
  assert.deepEqual(seen, [], "no statement without cut");
  const out = await G.goldenCut(env, claimOut([g1, g2, g3]), armOf(["cut", "more"]));
  const keys = Object.keys(out.items[0]);
  assert.equal(keys.at(-1), "cut");
  const c = out.items[0].cut;
  assert.deepEqual(c, { status: "ok", doc: d1, kind: "page", anchored: 1, shown: EXCERPT.length, read: 18_000, stored: BODY.length, full: BODY.length, truncated: 0,
    figs_out: 61, items_out: ["2.02", "9.01"], long: 2, tail: 1, rebuilt: 1, windows: W.windowCount(BODY.length, "{}", "page"), more: 1 });
  assert.deepEqual([out.items[1].cut, out.items[2].cut], [{ status: "none" }, { status: "none" }]);
  assert.equal((await G.goldenCut(env, claimOut([g1]), armOf(["cut"]))).items[0].cut.more, 0);
});

test("GK-3: a golden load that changes the excerpt makes the document unusable", async () => {
  const env = newEnv();
  const g = golden(env);
  goldenDoc(env, g);
  assert.equal((await G.goldenCut(env, claimOut([g]), armOf(["cut"]))).items[0].cut.status, "ok");
  env.DB.db.prepare("UPDATE golden_items SET excerpt = ? WHERE id = ?").run(`${EXCERPT} Changed.`, g);
  assert.equal((await G.goldenCut(env, claimOut([g], `${EXCERPT} Changed.`), armOf(["cut"]))).items[0].cut.status, "none");
  const u = await G.usableGoldenDocs(env.DB, new Map([[g, sha(`${EXCERPT} Changed.`)]]));
  assert.equal(u.size, 0);
});

test("GK-9: goldenCut answers within 1,000 ms when the read hangs or throws: every item unavailable, every other byte unchanged; a late result changes nothing", async () => {
  let release;
  const hanging = { DB: { prepare: () => ({ bind: () => ({ all: () => new Promise((resolve) => { release = resolve; }) }) }) } };
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const out = claimOut([1, 2]);
    let settled = false;
    const p = G.goldenCut(hanging, out, armOf(["cut", "more"]));
    p.then(() => { settled = true; });
    const flush = async () => { for (let k = 0; k < 4; k++) await new Promise((r) => setImmediate(r)); };
    await flush();
    mock.timers.tick(999);
    await flush();
    assert.equal(settled, false, "still waiting at 999 ms");
    mock.timers.tick(1);
    await flush();
    assert.equal(settled, true, "answered at 1,000 ms");
    const done = await p;
    assert.equal(done, out);
    assert.deepEqual(done.items.map((i) => i.cut), [{ status: "unavailable" }, { status: "unavailable" }]);
    const without = claimOut([1, 2]);
    assert.deepEqual(done.items.map(({ cut, ...rest }) => rest), without.items);
    const sent = JSON.stringify(done);
    release?.({ results: [{ id: 9, golden_id: 1, source_kind: "page", chars: 10, full_chars: 10, truncated: 0, excerpt_sha: sha(EXCERPT), cut_json: "{}", parts_json: "{}" }] });
    await new Promise((r) => setImmediate(r));
    assert.equal(JSON.stringify(done), sent, "a late result changes nothing");
  } finally { mock.timers.reset(); }
  const throwing = { DB: { prepare: () => { throw new Error("syn failure"); } } };
  const out2 = await quiet(() => G.goldenCut(throwing, claimOut([1]), armOf(["cut"])));
  assert.deepEqual(out2.items[0].cut, { status: "unavailable" });
});

// --- The replay pipeline of the more route --------------------------------------------------------------
const req = (item_id, over = {}) => ({ pipeline: "replay", item_id, claim_id: "syn-claim-gk", run_id: "syn_run_gk", ...over });
const NOPE = async (env) => post(env, "/v1/nope", {});

test("MW-9: with GROUND_REPLAY off the replay pipeline answers the 404 bytes and prepares no statement", async () => {
  for (const extra of [{}, { GROUND_REPLAY: "off" }, { GROUND_REPLAY: "bogus" }, { MORE_READS: "on" }]) {
    const env = newEnv(extra);
    const g = golden(env);
    goldenDoc(env, g);
    replay(env, [g]);
    const seen = [];
    const r = await more(spied(env, seen), req(g, { window: 1 }));
    const nope = await NOPE(env);
    assert.deepEqual([r.status, r.text, r.headers.get("content-type"), r.headers.get("cache-control")],
      [nope.status, nope.text, nope.headers.get("content-type"), nope.headers.get("cache-control")], JSON.stringify(extra));
    assert.deepEqual(seen, []);
    assert.equal((await more(env, { pipeline: "replay", item_id: "x" })).status, 404);
  }
});

test("MW-9: with GROUND_REPLAY on: malformed is 400; the lease row is read before the arm; no row, no arm or an arm without more give the 404 bytes", async () => {
  const env = newEnv({ GROUND_REPLAY: "on" });
  const nope = await NOPE(env);
  assert.equal((await more(env, { pipeline: "replay", item_id: "x", claim_id: "c" })).status, 400);
  const g = golden(env);
  goldenDoc(env, g);
  const seen = [];
  // No queue row for this claim.
  let r = await more(spied(env, seen), req(g, { window: 1 }));
  assert.equal(r.text, nope.text);
  assert.equal(seen.length, 1);
  assert.match(seen[0], /FROM replay_queue q JOIN golden_items g/);
  // A non-grounding replay (no arm row), then an arm without more.
  replay(env, [g], { arm: false, claim: "syn-claim-plain" });
  replay(env, [g], { components: ["cut"], claim: "syn-claim-cut" });
  for (const claim of ["syn-claim-plain", "syn-claim-cut"]) {
    seen.length = 0;
    r = await more(spied(env, seen), req(g, { claim_id: claim, window: 1 }));
    assert.equal(r.status, 404, claim);
    assert.equal(r.text, nope.text, claim);
    assert.deepEqual(seen.map((q) => (/replay_queue/.test(q) ? "lease" : /replay_ground_arms/.test(q) ? "arm" : "other")), ["lease", "arm"], claim);
  }
  assert.equal(reads(env).length, 0, "a 404 records nothing");
  // A failing lease read before the gate is the 404 bytes too.
  const broken = { ...env, DB: { prepare: () => { throw new Error("syn failure"); } } };
  r = await quiet(() => more(broken, req(g, { window: 1 })));
  assert.equal(r.text, nope.text);
});

test("MW-9: a served replay window comes from the usable golden document and records the lease row's replay id and pass, after the replay has finished", async () => {
  const env = newEnv({ GROUND_REPLAY: "on" });
  const g = golden(env);
  const d = goldenDoc(env, g);
  const rid = replay(env, [g], { pass: 2 });
  env.DB.db.prepare("UPDATE replays SET status = 'done' WHERE id = ?").run(rid); // armedReplay() no longer names it
  const ws = W.windowsOf(BODY, "{}", "page");
  const r = await more(env, req(g, { window: 2 }));
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.status, "served");
  assert.equal(r.body.text, BODY.slice(ws[1].start, ws[1].end));
  assert.deepEqual([r.body.pipeline, r.body.item_id, r.body.doc, r.body.window], ["replay", g, d, 2]);
  assert.deepEqual(r.body.left, { item: 2, claim: 5, run: null });
  const map = await more(env, req(g));
  assert.equal(map.body.status, "map");
  assert.equal(map.body.map.length, ws.length);
  const rows = reads(env);
  assert.deepEqual(rows.map((x) => [x.pipeline, x.item_id, x.claim_id, x.replay_id, x.pass, x.run_id, x.mode, x.outcome, x.doc_id]),
    [["replay", g, "syn-claim-gk", rid, 2, null, "window", "served", d], ["replay", g, "syn-claim-gk", rid, 2, null, "map", "served", d]]);
  assert.equal(rows[0].text_sha, sha(r.body.text));
  // Refusals carry the replay keys too.
  const bad = await more(env, req(g, { window: 64 }));
  assert.equal(bad.body.reason, "bad_window");
  const last = reads(env).at(-1);
  assert.deepEqual([last.outcome, last.reason, last.replay_id, last.pass], ["refused", "bad_window", rid, 2]);
  // The replay claim cap: 6 windows a claim.
  const g2 = golden(env), g3 = golden(env);
  goldenDoc(env, g2, { body: prose(20_000, 7) }); goldenDoc(env, g3, { body: prose(20_000, 9) });
  env.DB.db.prepare("INSERT INTO replay_queue (replay_id, golden_id, pass, state, claim_id, claimed_until, attempts) VALUES (?, ?, 1, 'claimed', 'syn-claim-gk', ?, 1)").run(rid, g2, iso(30 * MIN));
  env.DB.db.prepare("INSERT INTO replay_queue (replay_id, golden_id, pass, state, claim_id, claimed_until, attempts) VALUES (?, ?, 1, 'claimed', 'syn-claim-gk', ?, 1)").run(rid, g3, iso(30 * MIN));
  for (const [id, w] of [[g, 3], [g, 4], [g2, 1], [g2, 2], [g2, 3]]) assert.equal((await more(env, req(id, { window: w }))).body.status, "served");
  assert.equal((await more(env, req(g3, { window: 1 }))).body.reason, "claim_cap", "the 7th window of a replay claim");
});

test("GK-6: an unusable document, a doc id of another golden item and a universe mismatch are refused; the lease ends with the grade", async () => {
  const env = newEnv({ GROUND_REPLAY: "on" });
  const g = golden(env), other = golden(env), unusable = golden(env), elsewhere = golden(env, { universe: "u2" });
  goldenDoc(env, g);
  const od = goldenDoc(env, other, { body: prose(20_000, 5) });
  goldenDoc(env, unusable, { rebuilt: 0 });
  goldenDoc(env, elsewhere, { universe: "u2" });
  replay(env, [g, other, unusable, elsewhere]);
  assert.equal((await more(env, req(g, { window: 1, doc: od }))).body.reason, "no_document");
  assert.equal((await more(env, req(unusable, { window: 1 }))).body.reason, "no_document");
  assert.equal((await more(env, req(elsewhere, { window: 1 }))).body.reason, "not_in_claim");
  env.DB.db.prepare("UPDATE replay_queue SET state = 'graded' WHERE golden_id = ?").run(g);
  assert.equal((await more(env, req(g, { window: 1 }))).body.reason, "lease_ended");
  env.DB.db.prepare("UPDATE replay_queue SET state = 'claimed', claimed_until = ? WHERE golden_id = ?").run(iso(-MIN), other);
  assert.equal((await more(env, req(other, { window: 1 }))).body.reason, "lease_ended");
  // An excerpt changed by a golden load after the capture: the stored document no longer serves.
  const fresh = golden(env);
  goldenDoc(env, fresh);
  env.DB.db.prepare("INSERT INTO replay_queue (replay_id, golden_id, pass, state, claim_id, claimed_until, attempts) SELECT replay_id, ?, 1, 'claimed', claim_id, claimed_until, 1 FROM replay_queue WHERE golden_id = ? LIMIT 1")
    .run(fresh, unusable);
  env.DB.db.prepare("UPDATE replay_queue SET claimed_until = ? WHERE golden_id = ?").run(iso(30 * MIN), fresh);
  assert.equal((await more(env, req(fresh, { window: 1 }))).body.status, "served");
  env.DB.db.prepare("UPDATE golden_items SET excerpt = 'Synthetic excerpt loaded later.' WHERE id = ?").run(fresh);
  assert.equal((await more(env, req(fresh, { window: 2 }))).body.reason, "no_document");
});

test("GK-7: a golden_docs row with id above the arm's docs_max_id is never used by goldenCut, the replay more path or the loader", async () => {
  const env = newEnv({ GROUND_REPLAY: "on" });
  const g = golden(env);
  const old = goldenDoc(env, g, { body: prose(20_000, 11) });
  const later = goldenDoc(env, g, { body: prose(20_000, 21) }); // captured after the series' first arm
  const lateOnly = golden(env);
  goldenDoc(env, lateOnly, { body: prose(20_000, 31) });
  const rid = replay(env, [g, lateOnly], { docsMax: old });
  const cut = await G.goldenCut(env, claimOut([g, lateOnly]), armOf(["cut", "more"], old));
  assert.deepEqual([cut.items[0].cut.doc, cut.items[1].cut.status], [old, "none"]);
  assert.equal((await more(env, req(g, { window: 1 }))).body.doc, old);
  assert.equal((await more(env, req(g, { window: 1, doc: later }))).body.reason, "no_document");
  assert.equal((await more(env, req(lateOnly, { window: 1 }))).body.reason, "no_document");
  const sets = await TT.loadTrustSetsReplay(env.DB, { replay_id: rid, universe: "u1", docs_max_id: old,
    grades: [{ key: `${g}|TST|1`, golden_id: g, graded_at: iso(), claim_id: "syn-claim-gk" }, { key: `${lateOnly}|TST|1`, golden_id: lateOnly, graded_at: iso(), claim_id: "syn-claim-gk" }] });
  assert.equal(sets.get(`${g}|TST|1`).texts.find((t) => t.kind === "doc").ref.golden_doc_id, old);
  assert.ok(!sets.get(`${lateOnly}|TST|1`).texts.some((t) => t.kind === "doc"));
  assert.ok(later > old);
});

// --- loadTrustSetsReplay ------------------------------------------------------------------------------
test("GK-10: loadTrustSetsReplay returns a Map keyed golden|ticker|pass with golden title, excerpt, usable document and the grade's own windows", async () => {
  const env = newEnv({ GROUND_REPLAY: "on" });
  const g = golden(env), g2 = golden(env);
  const d = goldenDoc(env, g);
  goldenDoc(env, g2, { body: prose(20_000, 61) });
  goldenDoc(env, g, { body: prose(20_000, 41), rebuilt: 0 }); // newer but not rebuilt
  const tooNew = goldenDoc(env, g, { body: prose(20_000, 51) }); // newer than docs_max_id
  const rid = replay(env, [g, g2], { docsMax: tooNew - 1 });
  replay(env, [g], { claim: "syn-claim-gk-other" });
  const ws = W.windowsOf(BODY, "{}", "page");
  assert.equal((await more(env, req(g, { window: 3 }))).body.status, "served");
  assert.equal((await more(env, req(g2, { window: 1 }))).body.status, "served"); // another golden id
  assert.equal((await more(env, req(g, { claim_id: "syn-claim-gk-other", window: 4 }))).body.status, "served"); // another claim (and replay)
  const gradedAt = iso(MIN);
  assert.equal((await more(env, req(g, { window: 5 }))).body.status, "served");
  env.DB.db.prepare("INSERT INTO more_reads (universe_id, pipeline, item_id, claim_id, via, at, mode, outcome, replay_id, pass, doc_id, win, start_at, end_at, chars, text_sha) SELECT universe_id, pipeline, item_id, claim_id, via, ?, mode, outcome, replay_id, pass, doc_id, 6, start_at, end_at, chars, text_sha FROM more_reads WHERE win = 5")
    .run(iso(5 * MIN)); // served after the grade
  const key = `${g}|TST|1`;
  const sets = await TT.loadTrustSetsReplay(env.DB, { replay_id: rid, universe: "u1", docs_max_id: tooNew - 1,
    grades: [{ key, golden_id: g, graded_at: gradedAt, claim_id: "syn-claim-gk" }] });
  assert.ok(sets instanceof Map);
  assert.deepEqual([...sets.keys()], [key]);
  const set = sets.get(key);
  assert.equal(set.status, "ok");
  assert.deepEqual(set.texts.map((t) => [t.trust, t.kind, t.seen]), [["golden", "title", 1], ["golden", "excerpt", 1], ["golden", "doc", 0],
    ["golden", "window", 1], ["golden", "window", 1]]);
  for (const t of set.texts) assert.equal(t.sha, sha(t.body));
  const doc = set.texts[2];
  assert.equal(doc.ref.golden_doc_id, d);
  assert.equal(doc.body, BODY);
  const cover = S.excerptCover(BODY, EXCERPT, { status: "ok", kind: "page", url: null });
  assert.ok(cover.length >= 2);
  const w3 = ws[2], w5 = ws[4];
  for (const [a, b] of [...cover, [w3.start, w3.end], [w5.start, w5.end]]) {
    assert.ok(doc.seen_ranges.some(([x, y]) => x <= a && y >= b), `[${a}, ${b}] in ${JSON.stringify(doc.seen_ranges)}`);
  }
  assert.deepEqual(set.texts.slice(3).map((t) => t.range), [[w3.start, w3.end], [w5.start, w5.end]]);
  assert.equal(set.texts[3].body, BODY.slice(w3.start, w3.end));
  // A window whose recomputed hash differs is dropped (partial).
  env.DB.db.prepare("INSERT INTO more_reads (universe_id, pipeline, item_id, claim_id, via, at, mode, outcome, replay_id, pass, doc_id, win, start_at, end_at, chars, text_sha) VALUES ('u1', 'replay', ?, 'syn-claim-gk', 'grader', ?, 'window', 'served', ?, 1, ?, 1, 0, 10, 10, ?)")
    .run(g, iso(-MIN), rid, d, sha("not the slice"));
  const p = (await TT.loadTrustSetsReplay(env.DB, { replay_id: rid, universe: "u1", docs_max_id: tooNew - 1, grades: [{ key, golden_id: g, graded_at: gradedAt, claim_id: "syn-claim-gk" }] })).get(key);
  assert.equal(p.status, "partial");
  assert.equal(p.texts.filter((t) => t.kind === "window").length, 2);
  // Past maxChars: over_budget; the 121st grade: over_budget; a malformed grade: unavailable.
  const many = Array.from({ length: 121 }, (_, k) => ({ key: `${g}|TST|${k}`, golden_id: g, graded_at: gradedAt, claim_id: "syn-claim-gk" }));
  const big = await TT.loadTrustSetsReplay(env.DB, { replay_id: rid, universe: "u1", docs_max_id: tooNew - 1, grades: [...many.slice(0, 2), ...many.slice(120)], maxChars: set.texts.reduce((n, t) => n + t.chars, 0) });
  assert.deepEqual([...big.values()].map((x) => x.status), ["partial", "over_budget", "over_budget"]);
  const capped = await TT.loadTrustSetsReplay(env.DB, { replay_id: rid, universe: "u1", docs_max_id: tooNew - 1, grades: many });
  assert.equal(capped.get(`${g}|TST|120`).status, "over_budget");
  assert.equal(capped.get(`${g}|TST|120`).texts.length, 0);
  const bad = await TT.loadTrustSetsReplay(env.DB, { replay_id: rid, universe: "u1", docs_max_id: 5, grades: [{ key: "x", golden_id: "y", graded_at: gradedAt }] });
  assert.equal(bad.get("x").status, "unavailable");
});

test("GK-10: loadTrustSetsReplay keeps only the grade's own universe, the kept document's windows and the grade's own claim", async () => {
  const env = newEnv({ GROUND_REPLAY: "on" });
  const g = golden(env), g2 = golden(env), far = golden(env, { universe: "u2" });
  // An older usable document whose text matches the kept one's at the window, then the kept one, then a newer one in another universe.
  const oldBody = `${BODY.slice(0, 15_000)}${prose(5_000, 91)}`;
  const dOld = goldenDoc(env, g, { body: oldBody });
  const d = goldenDoc(env, g);
  goldenDoc(env, g, { body: prose(20_000, 93), universe: "u2" });
  goldenDoc(env, g2, { body: prose(20_000, 95) });
  goldenDoc(env, far, { universe: "u2", body: prose(20_000, 97) });
  const rid = replay(env, [g, g2, far], { docsMax: 1_000 });
  const win = (golden_id, claim, doc_id, a, b, body) => env.DB.db.prepare(`INSERT INTO more_reads (universe_id, pipeline, item_id, claim_id, via, at, mode, outcome, replay_id, pass,
      doc_id, win, start_at, end_at, chars, text_sha) VALUES ('u1', 'replay', ?, ?, 'grader', ?, 'window', 'served', ?, 1, ?, 1, ?, ?, ?, ?)`)
    .run(golden_id, claim, iso(-MIN), rid, doc_id, a, b, b - a, sha(body.slice(a, b)));
  win(g, "syn-claim-a", dOld, 3_000, 6_000, oldBody); // recorded against the older document; the same slice in the kept one
  win(g, "syn-claim-b", d, 6_000, 9_000, BODY); // the kept document, under another claim of the same replay
  win(g, "syn-claim-a", d, 9_000, 12_000, BODY); // the grade's own window
  const grades = [{ key: `${g}|TST|1`, golden_id: g, graded_at: iso(), claim_id: "syn-claim-a" },
    { key: `${g2}|TST|1`, golden_id: g2, graded_at: iso(), claim_id: "syn-claim-b" },
    { key: `${far}|TST|1`, golden_id: far, graded_at: iso(), claim_id: "syn-claim-a" }];
  const sets = await TT.loadTrustSetsReplay(env.DB, { replay_id: rid, universe: "u1", docs_max_id: 1_000, grades });
  const own = sets.get(grades[0].key);
  assert.equal(own.status, "ok");
  assert.equal(own.texts.find((t) => t.kind === "doc").ref.golden_doc_id, d, "the newest usable document of this universe");
  assert.deepEqual(own.texts.filter((t) => t.kind === "window").map((t) => t.range), [[9_000, 12_000]]);
  assert.deepEqual(sets.get(grades[2].key), { status: "none", texts: [] }, "a golden item of another universe");
});

test("GK-10: loadTrustSetsReplay fails closed: missing tables give partial, a failing statement unavailable; it writes nothing", async () => {
  const env = newEnv();
  const g = golden(env);
  goldenDoc(env, g);
  const grades = [{ key: `${g}|TST|1`, golden_id: g, graded_at: iso(), claim_id: "syn-claim-gk" }];
  const seen = [];
  const ok = await TT.loadTrustSetsReplay(spied(env, seen).DB, { replay_id: "syn-replay-z", universe: "u1", docs_max_id: 100, grades });
  assert.equal(ok.get(grades[0].key).status, "ok");
  assert.ok(seen.every((q) => /^\s*SELECT\b/i.test(q)), "SELECT only");
  env.DB.db.exec("DROP TABLE more_reads");
  const noWindows = await TT.loadTrustSetsReplay(env.DB, { replay_id: "syn-replay-z", universe: "u1", docs_max_id: 100, grades });
  assert.equal(noWindows.get(grades[0].key).status, "partial");
  env.DB.db.exec("DROP TABLE golden_docs");
  const neither = await TT.loadTrustSetsReplay(env.DB, { replay_id: "syn-replay-z", universe: "u1", docs_max_id: 100, grades });
  assert.equal(neither.get(grades[0].key).status, "partial");
  assert.deepEqual(neither.get(grades[0].key).texts.map((t) => t.kind), ["title", "excerpt"]);
  const broken = { prepare: () => { throw new Error("syn failure"); } };
  const u = await quiet(() => TT.loadTrustSetsReplay(broken, { replay_id: "syn-replay-z", universe: "u1", docs_max_id: 100, grades }));
  assert.deepEqual(u.get(grades[0].key), { status: "unavailable", texts: [] });
});

// --- Plans and the log lint --------------------------------------------------------------------------
test("GK-P: the golden statements plan on golden_docs_golden or a primary key; within D1 limits", () => {
  const env = newEnv();
  const plan = (sql) => env.DB.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all().map((r) => r.detail);
  for (const sql of [G.USABLE_SQL, G.REPLAY_DOC_SQL, TT.REPLAY_DOCS_SQL, G.ATTEMPTED_SQL]) assert.ok(plan(sql).some((l) => l.includes("golden_docs_golden")), plan(sql).join("\n"));
  assert.ok(plan(TT.REPLAY_GOLDEN_SQL).some((l) => l.includes("INTEGER PRIMARY KEY")));
  assert.ok(plan(TT.REPLAY_WINDOWS_SQL).some((l) => l.includes("more_reads_claim")));
  assert.ok(plan(G.STORE_SQL).some((l) => l.includes("sqlite_autoindex_doc_texts_1")));
  assert.ok(plan(G.CONFLICT_SQL).some((l) => l.includes("sqlite_autoindex_golden_docs_1")), plan(G.CONFLICT_SQL).join("\n"));
  for (const sql of [G.USABLE_SQL, G.REPLAY_DOC_SQL, G.STORE_SQL, G.INSERT_SQL, G.ATTEMPTED_SQL, G.CONFLICT_SQL, G.SERIES_SQL, G.CANDIDATES_SQL, G.ARMED_SQL, TT.REPLAY_GOLDEN_SQL, TT.REPLAY_DOCS_SQL, TT.REPLAY_WINDOWS_SQL]) {
    assert.ok(!/\b(LIKE|GLOB|REPLACE)\b/i.test(sql), sql);
  }
  // Columns read for the cut object stop before body.
  assert.ok(!/\bbody\b/.test(G.USABLE_SQL));
});

test("GK-L: no console call in golden-docs.js passes e.message or the error itself", () => {
  const src = readFileSync(new URL("../worker/src/golden-docs.js", import.meta.url), "utf8");
  const calls = [...src.matchAll(/console\.\w+\(([^;]*)\);/g)].map((m) => m[1]);
  assert.ok(calls.length >= 1);
  for (const args of calls) {
    assert.ok(!/\.message\b/.test(args), args);
    assert.ok(!args.split(",").some((a) => /^\s*(e|err|error)\s*\)?\s*$/.test(a)), args);
  }
  assert.ok(!/console\.(log|error)\b/.test(src), "warn only");
});
