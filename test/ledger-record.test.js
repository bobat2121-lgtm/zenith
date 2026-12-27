// Grade ledger GL-A2: ledger.js records what each claim served, ties each stored grade to it with the
// server's own rubric version, writes own-ticker superseded events, journals every refused submission,
// counts run facts and logs the grader reads, all after the response and fail-open. Tests LR-1 to LR-21.
// Synthetic rows only: syn_* sources and run ids, example.com URLs, "Synthetic item N" titles. Covered
// tickers are taken from the bundled covered.json at run time; none is written here.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { hookJsonImports, FakeD1, zenithDb, newsDb, TOKENS } from "./helpers/worker-env.js";

hookJsonImports();
const { default: worker } = await import("../worker/src/index.js");
const L = await import("../worker/src/ledger.js");
const R = await import("../worker/src/rubric.generated.js");
const { json } = await import("../worker/src/lib.js");
const { default: COVERED } = await import("../worker/src/covered.json", { with: { type: "json" } });

const PLAIN = COVERED.tickers.filter((t) => /^[A-Z]{3,5}$/.test(t));
const T = PLAIN[0], T2 = PLAIN[1];
const MIN = 60_000, HOUR = 60 * MIN;
const NOW = Date.parse("2026-05-12T14:00:00.000Z");
const sha = (s) => createHash("sha256").update(s).digest("hex");
const iso = (ms = 0) => new Date(Date.now() + ms).toISOString();
const LEDGER_RE = /\b(ledger_texts|rule_manifests|claim_inputs|grade_stamps|grade_events|grade_submissions|run_facts|grader_reads|ledger_checks)\b/;
const MIGRATIONS = new URL("../worker/migrations/", import.meta.url);
const LEDGER_FILES = ["0030_grade_ledger.sql", readdirSync(MIGRATIONS).find((f) => /^\d{4}_ledger_evidence_seal\.sql$/.test(f))];

// --- Harness -----------------------------------------------------------------------------------
const newEnv = (extra = {}) => ({ DB: zenithDb(), NEWS: newsDb(), ...TOKENS, ...extra });
function dbWithout(names) {
  const d1 = new FakeD1();
  for (const f of readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql") && !names.includes(f)).sort()) d1.exec(readFileSync(new URL(f, MIGRATIONS), "utf8"));
  return d1;
}
// A D1 wrapper: hooks.prepare(sql) may throw; hooks.batch(stmts) may return a promise to use instead; seen lists every SQL text.
function wrap(db, hooks = {}) {
  const seen = [];
  const proxy = new Proxy(db, {
    get(t, k) {
      if (k === "prepare") return (sql) => { seen.push(sql); hooks.prepare?.(sql); return t.prepare(sql); };
      if (k === "batch") return (stmts) => hooks.batch?.(stmts) ?? t.batch(stmts);
      if (k === "seen") return seen;
      const v = t[k];
      return typeof v === "function" ? v.bind(t) : v;
    },
  });
  return proxy;
}
const TOKEN = { admin: TOKENS.ADMIN_TOKEN, grader: TOKENS.GRADER_TOKEN, app: TOKENS.APP_TOKEN };
function recCtx() { const waits = []; return { ctx: { waitUntil: (p) => { waits.push(p); } }, waits }; }
// ctx: "rec" (a ctx whose promises are awaited), null (none) or a ctx object.
async function call(env, method, path, { role = "grader", body, ctx = "rec" } = {}) {
  const init = { method, headers: { authorization: `Bearer ${TOKEN[role]}`, "content-type": "application/json" } };
  if (body !== undefined) init.body = JSON.stringify(body);
  const rec = ctx === "rec" ? recCtx() : null;
  const r = await worker.fetch(new Request(`https://zenith.test${path}`, init), env, rec ? rec.ctx : ctx ?? undefined);
  const text = await r.text();
  if (rec) {
    const settled = await Promise.allSettled(rec.waits);
    assert.ok(settled.every((s) => s.status === "fulfilled"), "no deferred write rejects");
  }
  let parsed = null;
  try { parsed = JSON.parse(text); } catch { parsed = null; }
  return { status: r.status, text, json: parsed };
}
const q = (env, sql, ...a) => env.DB.rows(sql, ...a).map((r) => ({ ...r }));
const one = (env, sql, ...a) => q(env, sql, ...a)[0];

// A fixed clock and fixed UUIDs while fn runs (Date only: timers stay real).
async function frozen(fn, now = NOW) {
  let n = 0;
  mock.timers.enable({ apis: ["Date"], now });
  const uuid = mock.method(globalThis.crypto, "randomUUID", () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`);
  try { return await fn(); } finally { uuid.mock.restore(); mock.timers.reset(); }
}
// console.warn / console.error captured while fn runs.
async function quiet(fn) {
  const warn = mock.method(console, "warn", () => {});
  const error = mock.method(console, "error", () => {});
  try { await fn(); return { warns: warn.mock.calls.map((c) => String(c.arguments[0])), errors: error.mock.calls.length }; }
  finally { warn.mock.restore(); error.mock.restore(); }
}
const atMostOnePerStage = (warns) => {
  const n = new Map();
  for (const w of warns) n.set(w, (n.get(w) || 0) + 1);
  for (const [w, k] of n) assert.ok(k <= 1, `${w}: ${k} warnings`);
  for (const w of warns) assert.match(w, /^ledger: .+ unavailable$/);
};

// --- Synthetic rows ----------------------------------------------------------------------------
let rowid = 0;
function item(env, over = {}) {
  const n = ++rowid;
  const it = { ticker: T, source_key: "syn_src_a", title: `Synthetic item ${n}`, published: iso(-3 * HOUR), nm_first_seen: iso(-HOUR + n * 1000), state: "pending",
    excerpt: null, excerpt_cap: null, bill_lines: null, ...over };
  return Number(env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified, ingested_at,
      state, skip_reason, attempts, role, affects, excerpt, excerpt_status, excerpt_cap, bill_lines) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 1, ?, ?, NULL, 0, NULL, NULL, ?, ?, ?, ?)`)
    .run(n, it.source_key, it.ticker, `https://example.com/syn/c/${n}`, it.title, it.published, it.nm_first_seen, it.nm_first_seen, it.state,
      it.excerpt, it.excerpt ? "ok" : null, it.excerpt_cap, it.bill_lines).lastInsertRowid);
}
function auxItem(env, over = {}) {
  const n = ++rowid;
  const it = { source_key: "syn_src_b", entity_key: "synthco", entity_name: "Synthco", title: `Synthetic aux item ${n}`, nm_first_seen: iso(-HOUR + n * 1000),
    state: "pending", excerpt: null, ...over };
  return Number(env.DB.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, published, category, nm_first_seen,
      ingested_at, state, attempts, coverage_subject, excerpt, excerpt_status) VALUES (?, ?, ?, ?, 'private', ?, ?, ?, NULL, ?, ?, ?, 0, 0, ?, ?)`)
    .run(n, it.source_key, it.entity_key, it.entity_name, `https://example.com/syn/a/${n}`, it.title, iso(-3 * HOUR), it.nm_first_seen, it.nm_first_seen,
      it.state, it.excerpt, it.excerpt ? "ok" : null).lastInsertRowid);
}
const cg = (id, over = {}) => ({ item_id: id, score: 80, why: "Synthetic reason", read_source: true, confidence: 0.8, flags: ["reason:material"], ...over });
const cross = (id, over = {}) => cg(`${id}#${T2}`, { score: 72, flags: ["reason:material", `also:${T2}`], ...over });
const ag = (id, over = {}) => ({ item_id: id, entity: "Synthco", score: 75, band: "digest", event_type: "contract", why: "Synthetic aux reason",
  reads_through: [], flags: ["reason:material"], confidence: 0.8, read_source: true, dup_of: null, covered_ticker: null, ...over });
const claim = (env, run, over = {}, opts = {}) => call(env, "POST", "/v1/queue/claim", { body: { run_id: run, limit: 10, ...over }, ...opts });
const auxClaim = (env, run, over = {}, opts = {}) => call(env, "POST", "/v1/aux/claim", { body: { run_id: run, limit: 10, ...over }, ...opts });
const submit = (env, body, opts = {}) => call(env, "POST", "/v1/grades", { body, ...opts });
const auxSubmit = (env, body, opts = {}) => call(env, "POST", "/v1/aux/grades", { body, ...opts });
const stampOf = (env, pipeline, gradeId) => one(env, "SELECT * FROM grade_stamps WHERE pipeline = ? AND grade_id = ?", pipeline, gradeId);
const gradeOf = (env, itemId, ticker = T) => one(env, "SELECT * FROM grades WHERE item_id = ? AND ticker = ? ORDER BY id DESC LIMIT 1", itemId, ticker);

// --- LR-1 to LR-3: the claim -------------------------------------------------------------------

test("LR-1: stampItem and rebuildPayload give back the served bytes; a claim's stamp is a substring of its response", async () => {
  const unit = "Synthetic excerpt café über 中文 line separator. ";
  const excerpt = unit.repeat(Math.ceil(2400 / unit.length)).slice(0, 2400);
  const block = "AUTONOMY LINES (from the official bill text): a synthetic block";
  const it = { item_id: 7, ticker: "TST", source_key: "syn_src", title: "Synthetic item 7", url: "https://example.com/syn/7", published: null, category: null,
    excerpt, excerpt_status: "ok", admit: null, seen_after_days: null, record: false, autonomy_lines: block, autonomy_lines_status: "still reading" };
  const s = await L.stampItem(it);
  assert.equal(s.payload, JSON.stringify(it));
  assert.equal(s.payload_sha, sha(s.payload));
  assert.equal(s.payload_chars, s.payload.length);
  assert.equal(s.text_sha, sha(excerpt));
  assert.equal(s.text_chars, 2400);
  assert.deepEqual(s.texts.map((t) => t.sha).sort(), [sha(excerpt), sha(block)].sort());
  const meta = JSON.parse(s.meta_json);
  assert.deepEqual(meta.excerpt, { $text: sha(excerpt) });
  assert.deepEqual(meta.autonomy_lines, { $text: sha(block) });
  assert.equal(meta.title, it.title);
  assert.equal(meta.published, null);
  assert.equal(L.rebuildPayload(s.meta_json, new Map(s.texts.map((t) => [t.sha, t.body]))), JSON.stringify(it));
  assert.equal(L.rebuildPayload(s.meta_json, Object.fromEntries(s.texts.map((t) => [t.sha, t.body]))), JSON.stringify(it));
  assert.throws(() => L.rebuildPayload(s.meta_json, new Map()), /no text/);

  // Through a real claim: an excerpt item with a bill block, and a plain item.
  const env = newEnv();
  const bill = JSON.stringify({ status: "ok", bill: "H.R. 0000", version: "ih", stage: "introduced", package: "BILLS-syn", totals: { lines: 0, request: 0, bill: 0 } });
  const a = item(env, { excerpt, bill_lines: bill });
  item(env);
  const r = await claim(env, "syn_run_lr1");
  assert.equal(r.status, 200);
  assert.match(r.json.items.find((x) => x.item_id === a).autonomy_lines, /^AUTONOMY LINES/);
  const texts = new Map(q(env, "SELECT sha, body FROM ledger_texts WHERE kind = 'input'").map((x) => [x.sha, x.body]));
  assert.equal(texts.size, 2, "the excerpt and the bill block");
  const stamps = q(env, "SELECT item_id, payload_sha, payload_chars, meta_json FROM claim_inputs ORDER BY item_id");
  assert.equal(stamps.length, 2);
  for (const st of stamps) {
    const rebuilt = L.rebuildPayload(st.meta_json, texts);
    assert.ok(r.text.includes(rebuilt), "a substring of the claim response body");
    assert.equal(sha(rebuilt), st.payload_sha);
    assert.equal(rebuilt.length, st.payload_chars);
    assert.equal(rebuilt, JSON.stringify(r.json.items.find((x) => x.item_id === st.item_id)));
  }
});

test("LR-2: a claim of 5 items writes 5 served stamps, one text per distinct excerpt and one run_facts row; trimmed items get none", async () => {
  const env = newEnv();
  const excerpt = "Synthetic shared excerpt. ".repeat(80).slice(0, 2000);
  for (let k = 0; k < 7; k++) item(env, { excerpt, excerpt_cap: 2500 });
  const r = await claim(env, "syn_run_lr2", { max_chars: 12_000, model: "syn-model", rubric_version: "r-syn-asserted" });
  assert.equal(r.json.items.length, 5);
  assert.equal(r.json.trimmed, 2);
  const rows = q(env, "SELECT * FROM claim_inputs ORDER BY id");
  assert.deepEqual(rows.map((x) => x.item_id).sort(), r.json.items.map((x) => x.item_id).sort(), "only the items in the response");
  for (const x of rows) {
    const served = r.json.items.find((i) => i.item_id === x.item_id);
    assert.deepEqual([x.universe_id, x.pipeline, x.kind, x.tier, x.claim_id, x.run_id, x.subject, x.excerpt_status, x.text_cap, x.for_grade_id],
      ["u1", "coverage", "claim", "served", r.json.claim_id, "syn_run_lr2", T, "ok", 2500, null]);
    assert.equal(x.text_sha, sha(excerpt));
    assert.equal(x.text_chars, 2000);
    assert.equal(x.payload_sha, sha(JSON.stringify(served)));
    assert.equal(x.payload_chars, JSON.stringify(served).length);
    assert.equal(x.server_version, R.RUBRIC_VERSION);
  }
  const texts = q(env, "SELECT * FROM ledger_texts WHERE kind = 'input'");
  assert.equal(texts.length, 1, "5 identical excerpts are stored once");
  assert.deepEqual([texts[0].sha, texts[0].chars, texts[0].body], [sha(excerpt), 2000, excerpt]);
  const rf = q(env, "SELECT * FROM run_facts");
  assert.equal(rf.length, 1);
  assert.deepEqual([rf[0].universe_id, rf[0].pipeline, rf[0].claims, rf[0].empty_claims, rf[0].items, rf[0].trimmed, rf[0].chars_text, rf[0].model,
    rf[0].asserted_version, rf[0].server_version, rf[0].submits], ["u1", "coverage", 1, 0, 5, 2, 10_000, "syn-model", "r-syn-asserted", R.RUBRIC_VERSION, 0]);
  assert.equal(rf[0].chars_items, r.json.items.reduce((n, i) => n + JSON.stringify(i).length, 0));

  // Aux twin: the subject is the entity key; no text budget.
  auxItem(env, { excerpt: "Synthetic aux excerpt." });
  const a = await auxClaim(env, "syn_run_lr2_aux");
  const ax = q(env, "SELECT * FROM claim_inputs WHERE pipeline = 'aux'");
  assert.equal(ax.length, 1);
  assert.deepEqual([ax[0].subject, ax[0].text_cap, ax[0].claim_id, ax[0].server_version, ax[0].text_sha],
    ["synthco", null, a.json.claim_id, R.AUX_RUBRIC_VERSION, sha("Synthetic aux excerpt.")]);
  assert.equal(ax[0].payload_sha, sha(JSON.stringify(a.json.items[0])));
  assert.equal(one(env, "SELECT items FROM run_facts WHERE pipeline = 'aux'").items, 1);
});

test("LR-3: an empty claim writes run_facts with empty_claims 1; a second claim of the same run adds to that row", async () => {
  const env = newEnv();
  const r = await claim(env, "syn_run_lr3");
  assert.equal(r.json.items.length, 0);
  assert.deepEqual(q(env, "SELECT claims, empty_claims, items FROM run_facts"), [{ claims: 1, empty_claims: 1, items: 0 }]);
  item(env);
  await claim(env, "syn_run_lr3");
  assert.deepEqual(q(env, "SELECT claims, empty_claims, items FROM run_facts"), [{ claims: 2, empty_claims: 1, items: 1 }]);
  await auxClaim(env, "syn_run_lr3");
  assert.deepEqual(q(env, "SELECT pipeline, claims, empty_claims FROM run_facts ORDER BY pipeline"),
    [{ pipeline: "aux", claims: 1, empty_claims: 1 }, { pipeline: "coverage", claims: 2, empty_claims: 1 }]);
  assert.equal(one(env, "SELECT COUNT(*) AS n FROM claim_inputs").n, 1);
});

// --- LR-4 to LR-8: the submit ------------------------------------------------------------------

test("LR-4: each accepted grade gets one claim-tied stamp with the server's version; version_match 1, 0 or NULL", async () => {
  const env = newEnv();
  for (const [run, asserted, match] of [["syn_run_a", R.RUBRIC_VERSION, 1], ["syn_run_b", "r-syn-other", 0], ["syn_run_c", undefined, null]]) {
    const id = item(env);
    const c = await claim(env, run, { limit: 1 });
    const body = { claim_id: c.json.claim_id, run_id: run, model: "syn-model", grades: [cg(id)] };
    if (asserted !== undefined) body.rubric_version = asserted;
    assert.equal((await submit(env, body)).json.accepted, 1);
    const g = gradeOf(env, id);
    const stamps = q(env, "SELECT * FROM grade_stamps WHERE pipeline = 'coverage' AND grade_id = ?", g.id);
    assert.equal(stamps.length, 1);
    const s = stamps[0];
    const input = one(env, "SELECT id FROM claim_inputs WHERE claim_id = ? AND item_id = ?", c.json.claim_id, id);
    assert.deepEqual([s.tie, s.input_id, s.via, s.server_version, s.version_match, s.asserted_version, s.run_id, s.claim_id, s.model, s.item_id, s.ticker, s.universe_id],
      ["claim", input.id, "grader", R.RUBRIC_VERSION, match, asserted ?? null, run, c.json.claim_id, "syn-model", id, T, "u1"]);
    assert.equal(s.raw_chars, JSON.stringify(cg(id)).length);
    assert.equal(s.raw_why_chars, "Synthetic reason".length);
  }
  // Aux twin.
  const x = auxItem(env);
  const c = await auxClaim(env, "syn_run_aux_a");
  await auxSubmit(env, { claim_id: c.json.claim_id, run_id: "syn_run_aux_a", rubric_version: R.AUX_RUBRIC_VERSION, grades: [ag(x)] });
  const g = one(env, "SELECT id FROM aux_grades WHERE item_id = ?", x);
  const s = stampOf(env, "aux", g.id);
  const input = one(env, "SELECT id FROM claim_inputs WHERE pipeline = 'aux' AND claim_id = ? AND item_id = ?", c.json.claim_id, x);
  assert.deepEqual([s.tie, s.input_id, s.via, s.server_version, s.version_match, s.ticker, s.run_id], ["claim", input.id, "grader", R.AUX_RUBRIC_VERSION, 1, null, "syn_run_aux_a"]);
});

test("LR-5: a #TICKER grade after the item left the claim is tied to the run; an admin grade with no claim and no run id gets tie none", async () => {
  const env = newEnv();
  const y = item(env, { nm_first_seen: iso(-2 * HOUR) });
  const x = item(env, { nm_first_seen: iso(-HOUR) });
  const c1 = await claim(env, "syn_run_lr5", { limit: 1 });
  assert.deepEqual(c1.json.items.map((i) => i.item_id), [x]);
  await submit(env, { claim_id: c1.json.claim_id, run_id: "syn_run_lr5", grades: [cg(x)] });
  const c2 = await claim(env, "syn_run_lr5", { limit: 1 });
  assert.deepEqual(c2.json.items.map((i) => i.item_id), [y]);
  const s2 = await submit(env, { claim_id: c2.json.claim_id, run_id: "syn_run_lr5", grades: [cross(x)] });
  assert.equal(s2.json.accepted, 1, "the same-run path accepts it");
  const st = stampOf(env, "coverage", gradeOf(env, x, T2).id);
  const firstStamp = one(env, "SELECT id FROM claim_inputs WHERE claim_id = ? AND item_id = ?", c1.json.claim_id, x);
  assert.deepEqual([st.tie, st.input_id, st.claim_id, st.ticker], ["run", firstStamp.id, c2.json.claim_id, T2]);

  // Admin: no claim, no run id. The stamp is written; no run_facts row; the rejected grade is journaled.
  const env2 = newEnv();
  const z = item(env2), w = item(env2);
  const a = await submit(env2, { grades: [cg(z), cg(w, { score: 150 })] }, { role: "admin" });
  assert.deepEqual([a.json.accepted, a.json.rejected.length], [1, 1]);
  const sz = stampOf(env2, "coverage", gradeOf(env2, z).id);
  assert.deepEqual([sz.tie, sz.input_id, sz.via, sz.run_id, sz.claim_id], ["none", null, "admin", null, null]);
  assert.equal(one(env2, "SELECT COUNT(*) AS n FROM run_facts").n, 0);
  const j = q(env2, "SELECT * FROM grade_submissions");
  assert.equal(j.length, 1);
  assert.deepEqual([j[0].outcome, j[0].via, j[0].item_id, j[0].run_id, j[0].error], ["rejected", "admin", w, null, a.json.rejected[0].error]);
});

test("LR-6: a regrade writes one superseded event (old pointer -> new grade); a first grade, a resubmit and a second #TICKER grade write none", async () => {
  const env = newEnv();
  const x = item(env);
  const c1 = await claim(env, "syn_run_r1");
  const f1 = { claim_id: c1.json.claim_id, run_id: "syn_run_r1", grades: [cg(x), cross(x)] };
  await submit(env, f1);
  assert.equal(one(env, "SELECT COUNT(*) AS n FROM grade_events").n, 0, "a first grade writes none");
  await submit(env, f1);
  assert.equal(one(env, "SELECT COUNT(*) AS n FROM grade_events").n, 0, "a resubmitted file writes none");
  const old = gradeOf(env, x).id;
  const req = await call(env, "POST", "/v1/admin/requeue", { role: "admin", body: { item_ids: [x] } });
  assert.equal(req.status, 200);
  const c2 = await claim(env, "syn_run_r2");
  assert.deepEqual(c2.json.items.map((i) => i.item_id), [x]);
  const f2 = { claim_id: c2.json.claim_id, run_id: "syn_run_r2", grades: [cg(x, { score: 61 }), cross(x, { score: 74 })] };
  assert.equal((await submit(env, f2)).json.accepted, 2);
  const now = gradeOf(env, x).id;
  assert.equal(one(env, "SELECT grade_id FROM items WHERE id = ?", x).grade_id, now, "the pointer moved");
  const ev = q(env, "SELECT * FROM grade_events");
  assert.equal(ev.length, 1, "own ticker only: the second cross-ticker grade writes no event");
  assert.deepEqual([ev[0].universe_id, ev[0].pipeline, ev[0].kind, ev[0].item_id, ev[0].ticker, ev[0].grade_id, ev[0].by_grade_id, ev[0].run_id, ev[0].source],
    ["u1", "coverage", "superseded", x, T, old, now, "syn_run_r2", "submit"]);
  await submit(env, f2);
  assert.equal(one(env, "SELECT COUNT(*) AS n FROM grade_events").n, 1);

  // Aux twin: a second grade in another run (admin, no claim needed).
  const a = auxItem(env);
  const ac = await auxClaim(env, "syn_run_ar1");
  await auxSubmit(env, { claim_id: ac.json.claim_id, run_id: "syn_run_ar1", grades: [ag(a)] });
  assert.equal(one(env, "SELECT COUNT(*) AS n FROM grade_events WHERE pipeline = 'aux'").n, 0);
  const aOld = one(env, "SELECT id FROM aux_grades WHERE item_id = ?", a).id;
  const af = { run_id: "syn_run_ar2", grades: [ag(a, { score: 55, band: "borderline" })] };
  await auxSubmit(env, af, { role: "admin" });
  const aNew = one(env, "SELECT MAX(id) AS id FROM aux_grades WHERE item_id = ?", a).id;
  const aev = q(env, "SELECT * FROM grade_events WHERE pipeline = 'aux'");
  assert.equal(aev.length, 1);
  assert.deepEqual([aev[0].kind, aev[0].ticker, aev[0].grade_id, aev[0].by_grade_id, aev[0].run_id, aev[0].source], ["superseded", null, aOld, aNew, "syn_run_ar2", "submit"]);
  await auxSubmit(env, af, { role: "admin" });
  assert.equal(one(env, "SELECT COUNT(*) AS n FROM grade_events WHERE pipeline = 'aux'").n, 1);
});

test("LR-7: the stamp carries the headline the submit wrote; a grade with no headline has NULL", async () => {
  const env = newEnv();
  const x = item(env), y = item(env);
  const c = await claim(env, "syn_run_lr7");
  await submit(env, { claim_id: c.json.claim_id, run_id: "syn_run_lr7", grades: [cg(x, { headline: "Synthetic headline for this card", tag: "News" }), cross(x), cg(y)] });
  const row = one(env, "SELECT headline, headline_tag FROM items WHERE id = ?", x);
  assert.equal(row.headline, "Synthetic headline for this card");
  for (const tk of [T, T2]) {
    const s = stampOf(env, "coverage", gradeOf(env, x, tk).id);
    assert.deepEqual([s.headline, s.headline_tag], [row.headline, row.headline_tag], tk);
  }
  const sy = stampOf(env, "coverage", gradeOf(env, y).id);
  assert.deepEqual([sy.headline, sy.headline_tag], [null, null]);
  const a = auxItem(env);
  const ac = await auxClaim(env, "syn_run_lr7a");
  await auxSubmit(env, { claim_id: ac.json.claim_id, run_id: "syn_run_lr7a", grades: [ag(a, { headline: "Synthetic aux headline for a card", tag: "News" })] });
  const sa = stampOf(env, "aux", one(env, "SELECT id FROM aux_grades WHERE item_id = ?", a).id);
  assert.deepEqual([sa.headline, sa.headline_tag], ["Synthetic aux headline for a card", "News"]);

  // A headline the item kept from an earlier grade is not this submit's: a regrade with no headline, a
  // #TICKER grade whose headline the handler does not write (the item has one), and an aux regrade with
  // no headline all get NULL, although the item still carries the first headline.
  const env2 = newEnv();
  const first = "Synthetic headline from the first grade", auxFirst = "Synthetic aux headline from the first grade";
  const [z, b] = await frozen(async () => {
    const z = item(env2), b = auxItem(env2);
    const c1 = await claim(env2, "syn_run_lr7b");
    assert.deepEqual(c1.json.items.map((i) => i.item_id), [z]);
    assert.equal((await submit(env2, { claim_id: c1.json.claim_id, run_id: "syn_run_lr7b", grades: [cg(z, { headline: first, tag: "News" })] })).json.accepted, 1);
    const bc = await auxClaim(env2, "syn_run_lr7d");
    assert.equal((await auxSubmit(env2, { claim_id: bc.json.claim_id, run_id: "syn_run_lr7d", grades: [ag(b, { headline: auxFirst, tag: "News" })] })).json.accepted, 1);
    return [z, b];
  });
  await frozen(async () => {
    assert.equal((await call(env2, "POST", "/v1/admin/requeue", { role: "admin", body: { item_ids: [z] } })).status, 200);
    const c2 = await claim(env2, "syn_run_lr7c");
    assert.deepEqual(c2.json.items.map((i) => i.item_id), [z]);
    assert.equal((await submit(env2, { claim_id: c2.json.claim_id, run_id: "syn_run_lr7c", grades: [cg(z, { score: 62 })] })).json.accepted, 1);
    const ab = await auxSubmit(env2, { run_id: "syn_run_lr7e", grades: [ag(b, { score: 55, band: "borderline" })] }, { role: "admin" });
    assert.equal(ab.json.accepted, 1);
  }, NOW + HOUR);
  await frozen(async () => {
    const c3 = await claim(env2, "syn_run_lr7c");
    const s3 = await submit(env2, { claim_id: c3.json.claim_id, run_id: "syn_run_lr7c", grades: [cross(z, { headline: "Synthetic headline the item does not take", tag: "News" })] });
    assert.equal(s3.json.accepted, 1, "the same-run path accepts it");
  }, NOW + 2 * HOUR);
  assert.equal(one(env2, "SELECT headline FROM items WHERE id = ?", z).headline, first, "the item keeps the first grade's headline");
  assert.equal(one(env2, "SELECT headline FROM aux_items WHERE id = ?", b).headline, auxFirst);
  for (const tk of [T, T2]) {
    const s = stampOf(env2, "coverage", gradeOf(env2, z, tk).id);
    assert.deepEqual([s.headline, s.headline_tag], [null, null], `${tk}: this submit wrote no headline`);
  }
  const sb = stampOf(env2, "aux", one(env2, "SELECT MAX(id) AS id FROM aux_grades WHERE item_id = ?", b).id);
  assert.deepEqual([sb.run_id, sb.headline, sb.headline_tag], ["syn_run_lr7e", null, null]);
});

test("LR-8: each refused grade and each 400 leaves one journal row with the error the grader got and the raw object; the response is unchanged", async () => {
  const scenario = async (env, ctx) => {
    rowid = 0;
    const a = item(env, { nm_first_seen: iso(-HOUR) });
    const c = item(env, { nm_first_seen: iso(-2 * HOUR) });
    const b = item(env, { nm_first_seen: iso(-3 * HOUR), state: "skipped" });
    const cl = await claim(env, "syn_run_lr8", {}, { ctx });
    const big = cg(c, { score: 150, syn_pad: "" });
    big.syn_pad = "x".repeat(9000 - JSON.stringify(big).length);
    assert.equal(JSON.stringify(big).length, 9000);
    const body = { claim_id: cl.json.claim_id, run_id: "syn_run_lr8", model: "syn-model", grades: [cg(a), big, cg(b)] };
    const s = await submit(env, body, { ctx });
    const bad = await submit(env, { run_id: "syn_run_lr8", grades: [cg(a)] }, { ctx });
    const ax = auxItem(env), ay = auxItem(env);
    const acl = await auxClaim(env, "syn_run_lr8a", {}, { ctx });
    const as = await auxSubmit(env, { claim_id: acl.json.claim_id, run_id: "syn_run_lr8a", grades: [ag(ax), ag(ay, { score: 30 })] }, { ctx });
    const abad = await auxSubmit(env, { claim_id: acl.json.claim_id, grades: [ag(ax)] }, { ctx });
    return { a, b, c, ay, big, body, cl, texts: [s.text, bad.text, as.text, abad.text], s, bad, as, abad };
  };
  const control = await frozen(() => scenario(newEnv(), null));
  const env = newEnv();
  const got = await frozen(() => scenario(env, "rec"));
  assert.deepEqual(got.texts, control.texts, "the responses are byte-identical with the journal");
  assert.equal(got.s.json.rejected.length, 2);
  const rows = q(env, "SELECT * FROM grade_submissions ORDER BY id");
  assert.equal(rows.length, 5);
  const [rc, rb, rr, ra, rar] = rows;
  assert.deepEqual([rc.outcome, rc.pipeline, rc.item_id, rc.item_ref, rc.error, rc.run_id, rc.claim_id, rc.via, rc.model],
    ["rejected", "coverage", got.c, String(got.c), got.s.json.rejected[0].error, "syn_run_lr8", got.cl.json.claim_id, "grader", "syn-model"]);
  assert.equal(rc.raw_json, JSON.stringify(got.big).slice(0, 8000));
  assert.deepEqual([rc.raw_chars, rc.raw_sha], [9000, sha(JSON.stringify(got.big))]);
  assert.deepEqual([rb.outcome, rb.item_id, rb.error, rb.raw_json, rb.raw_chars], ["rejected", got.b, got.s.json.rejected[1].error, JSON.stringify(cg(got.b)),
    JSON.stringify(cg(got.b)).length]);
  assert.deepEqual([rr.outcome, rr.error, rr.item_ref, rr.item_id, rr.claim_id, rr.raw_json], ["request_rejected", "claim_id is required", null, null, null,
    JSON.stringify({ run_id: "syn_run_lr8", grades: [cg(got.a)] })]);
  assert.deepEqual([ra.outcome, ra.pipeline, ra.item_id, ra.error], ["rejected", "aux", got.ay, got.as.json.rejected[0].error]);
  assert.deepEqual([rar.outcome, rar.pipeline, rar.run_id, rar.error], ["request_rejected", "aux", null, got.abad.json.error]);
  assert.equal(one(env, "SELECT rejected, accepted FROM run_facts WHERE pipeline = 'coverage'").rejected, 2);

  // Run facts at submit add up per run (submits, accepted, rejected, already), both pipelines. A long
  // asserted version and model are clipped to 40 and 60, a long item ref to 80 and a long error to 500.
  const env3 = newEnv();
  const longVersion = `r-syn-${"v".repeat(60)}`, longModel = `syn-model-${"m".repeat(80)}`, longRef = `syn_ref_${"x".repeat(100)}`;
  const [p1, p2, p3] = [item(env3), item(env3), item(env3)];
  const fc = await claim(env3, "syn_run_lr8f", { rubric_version: longVersion, model: longModel });
  const head = { claim_id: fc.json.claim_id, run_id: "syn_run_lr8f", rubric_version: longVersion, model: longModel };
  const f1 = await submit(env3, { ...head, grades: [cg(p1), cg(p2), cg(p3, { score: 150 }), cg(longRef)] });
  assert.deepEqual([f1.json.accepted, f1.json.already_accepted, f1.json.rejected.length], [2, 0, 2]);
  const f2 = await submit(env3, { ...head, grades: [cg(p1), cg(p3, { score: 150 })] });
  assert.deepEqual([f2.json.accepted, f2.json.already_accepted, f2.json.rejected.length], [0, 1, 1]);
  assert.deepEqual(q(env3, `SELECT claims, submits, accepted, rejected, already, length(asserted_version) AS av, length(model) AS m
    FROM run_facts WHERE pipeline = 'coverage' AND run_id = 'syn_run_lr8f'`), [{ claims: 1, submits: 2, accepted: 2, rejected: 3, already: 1, av: 40, m: 60 }]);
  assert.deepEqual(q(env3, "SELECT asserted_version FROM grade_stamps ORDER BY id").map((r) => r.asserted_version), [longVersion.slice(0, 40), longVersion.slice(0, 40)]);
  assert.deepEqual(q(env3, "SELECT item_ref, item_id, length(asserted_version) AS av, length(model) AS m FROM grade_submissions ORDER BY id"), [
    { item_ref: String(p3), item_id: p3, av: 40, m: 60 }, { item_ref: longRef.slice(0, 80), item_id: null, av: 40, m: 60 }, { item_ref: String(p3), item_id: p3, av: 40, m: 60 }]);
  const outside = await submit(env3, { claim_id: `syn_claim_${"c".repeat(600)}`, run_id: "syn_run_lr8g", grades: [cg(item(env3))] });
  assert.ok(outside.json.rejected[0].error.length > 500);
  assert.equal(one(env3, "SELECT error FROM grade_submissions WHERE run_id = 'syn_run_lr8g'").error, outside.json.rejected[0].error.slice(0, 500));
  const [x1, x2, x3] = [auxItem(env3), auxItem(env3), auxItem(env3)];
  const xc = await auxClaim(env3, "syn_run_lr8h");
  const xhead = { claim_id: xc.json.claim_id, run_id: "syn_run_lr8h" };
  const g1 = await auxSubmit(env3, { ...xhead, grades: [ag(x1), ag(x2), ag(x3, { score: 30 })] });
  assert.deepEqual([g1.json.accepted, g1.json.already_accepted, g1.json.rejected.length], [2, 0, 1]);
  const g2 = await auxSubmit(env3, { ...xhead, grades: [ag(x1), ag(x3, { score: 30 })] });
  assert.deepEqual([g2.json.accepted, g2.json.already_accepted, g2.json.rejected.length], [0, 1, 1]);
  assert.deepEqual(q(env3, "SELECT claims, submits, accepted, rejected, already FROM run_facts WHERE pipeline = 'aux'"),
    [{ claims: 1, submits: 2, accepted: 2, rejected: 2, already: 1 }]);
});

test("LR-8: one item graded twice in a file, one stored and one refused: neither row guesses the raw object; two refused keep their own", async () => {
  const env = newEnv();
  const n = item(env), m = item(env);
  const c = await claim(env, "syn_run_lr8d");
  const kept = cg(n, { why: "Synthetic valid reason" }), refused = cg(n, { score: 150, why: "x" });
  const s = await submit(env, { claim_id: c.json.claim_id, run_id: "syn_run_lr8d", grades: [kept, refused] });
  assert.deepEqual([s.json.accepted, s.json.rejected.length, s.json.rejected[0].item_id], [1, 1, n]);
  const j = q(env, "SELECT item_id, error, raw_json, raw_chars, raw_sha FROM grade_submissions");
  assert.deepEqual(j, [{ item_id: n, error: s.json.rejected[0].error, raw_json: null, raw_chars: 0, raw_sha: null }]);
  const st = stampOf(env, "coverage", gradeOf(env, n).id);
  assert.deepEqual([st.tie, st.raw_chars, st.raw_why_chars], ["claim", null, null]);
  // Both refused: the list keeps the file's order, so each row holds its own raw object.
  const r1 = cg(m, { score: 150, why: "Synthetic first" }), r2 = cg(m, { score: 160, why: "Synthetic second" });
  const s2 = await submit(env, { claim_id: c.json.claim_id, run_id: "syn_run_lr8d", grades: [r1, r2] });
  assert.equal(s2.json.rejected.length, 2);
  assert.deepEqual(q(env, "SELECT raw_json, raw_sha FROM grade_submissions WHERE item_id = ? ORDER BY id", m),
    [{ raw_json: JSON.stringify(r1), raw_sha: sha(JSON.stringify(r1)) }, { raw_json: JSON.stringify(r2), raw_sha: sha(JSON.stringify(r2)) }]);
});

// --- LR-9, LR-10: reads and rule texts ---------------------------------------------------------

test("LR-9: each grader read leaves a hashed row with the ids returned; stamps tie the run's own reads, never one from before its first claim", async () => {
  const env = newEnv();
  await frozen(async () => {
    const at = (m) => mock.timers.setTime(NOW + m * MIN);
    // Rows the reads return.
    const g = item(env, { nm_first_seen: iso(-3 * HOUR), state: "graded" });
    const gid = Number(env.DB.db.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, flags, confidence, read_source, graded_at)
      VALUES (?, ?, 'syn_run_old', 'r-syn', 'syn-model', 77, 'digest', 'Synthetic why', '["reason:material"]', 0.8, 1, ?)`).run(g, T, iso(-2 * HOUR)).lastInsertRowid);
    env.DB.db.prepare("UPDATE items SET grade_id = ? WHERE id = ?").run(gid, g);
    env.DB.db.prepare("INSERT INTO feedback (item_id, label, ticker, grade_id, created_at) VALUES (?, 'high', ?, ?, ?)").run(g, T, gid, iso(-HOUR));
    const ax = auxItem(env, { state: "graded" });
    const axg = Number(env.DB.db.prepare(`INSERT INTO aux_grades (item_id, run_id, entity, score, band, why, reads_through, flags, graded_at)
      VALUES (?, 'syn_run_old', 'Synthco', 80, 'digest', 'Synthetic why', '[]', '["reason:material"]', ?)`).run(ax, iso(-2 * HOUR)).lastInsertRowid);
    env.DB.db.prepare("UPDATE aux_items SET grade_id = ? WHERE id = ?").run(axg, ax);
    env.DB.db.prepare("INSERT INTO aux_feedback (item_id, label, grade_id, created_at) VALUES (?, 'noise', ?, ?)").run(ax, axg, iso(-HOUR));
    const x = item(env), y = item(env, { nm_first_seen: iso(-4 * HOUR) });

    at(-10);
    const early = await call(env, "GET", `/v1/recent?ticker=${T}&days=3`);
    at(0);
    const c = await claim(env, "syn_run_lr9", { limit: 1 });
    assert.deepEqual(c.json.items.map((i) => i.item_id), [x]);
    at(1);
    const labels = await call(env, "GET", "/v1/labels");
    at(2);
    const ar = await call(env, "GET", "/v1/aux/recent?entity=Synthco&days=2");
    const al = await call(env, "GET", "/v1/aux/labels");
    at(3);
    await submit(env, { claim_id: c.json.claim_id, run_id: "syn_run_lr9", grades: [cg(x)] });

    const reads = q(env, "SELECT * FROM grader_reads ORDER BY id");
    assert.equal(reads.length, 4);
    const want = [
      ["recent", T, early, "items", "item_id", `?ticker=${T}&days=3`],
      ["labels", "", labels, "labels", "feedback_id", null],
      ["aux_recent", "Synthco", ar, "items", "item_id", "?entity=Synthco&days=2"],
      ["aux_labels", "", al, "labels", "feedback_id", null],
    ];
    for (const [k, [route, key, res, list, idKey, query]] of want.entries()) {
      const r = reads[k];
      assert.deepEqual([r.route, r.key, r.via, r.status, r.query, r.universe_id], [route, key, "grader", 200, query, "u1"], route);
      assert.equal(r.body_sha, sha(res.text), `${route}: the hash of the body as sent`);
      assert.equal(r.chars, res.text.length);
      assert.ok(res.json[list].length > 0, `${route} returned rows`);
      assert.equal(r.n_rows, res.json[list].length);
      assert.deepEqual(JSON.parse(r.ids_json), res.json[list].map((i) => i[idKey]));
    }
    const s = stampOf(env, "coverage", gradeOf(env, x).id);
    assert.equal(s.recent_read_id, null, "the only recent read came before the run's first claim");
    assert.equal(s.labels_read_id, reads[1].id);

    // A second run: its own recent read is tied; the first run's labels read is not.
    at(10);
    const c2 = await claim(env, "syn_run_lr9b", { limit: 1 });
    assert.deepEqual(c2.json.items.map((i) => i.item_id), [y]);
    at(11);
    await call(env, "GET", `/v1/recent?ticker=${T}`);
    at(12);
    await submit(env, { claim_id: c2.json.claim_id, run_id: "syn_run_lr9b", grades: [cg(y)] });
    const s2 = stampOf(env, "coverage", gradeOf(env, y).id);
    assert.equal(s2.recent_read_id, one(env, "SELECT MAX(id) AS id FROM grader_reads WHERE route = 'recent'").id);
    assert.equal(s2.labels_read_id, null);

    // Rubric reads: the scope's text hash and size, from the bundle.
    const rub = [["/v1/rubric", "core", R.CORE], [`/v1/rubric/${T}`, T, R.COMPANIES[T]], ["/v1/rubric/peers", "peers", R.PEERS], ["/v1/rubric/aux", "aux", R.AUX_RUBRIC]];
    for (const [p, key, body] of rub) {
      if (!body) continue;
      await call(env, "GET", p);
      const r = one(env, "SELECT * FROM grader_reads WHERE route = 'rubric' ORDER BY id DESC LIMIT 1");
      assert.deepEqual([r.key, r.status, r.body_sha, r.chars, r.n_rows, r.ids_json], [key, 200, sha(body), body.length, null, null], p);
    }
    await call(env, "GET", "/v1/rubric/SYNQ");
    const miss = one(env, "SELECT * FROM grader_reads WHERE route = 'rubric' ORDER BY id DESC LIMIT 1");
    assert.deepEqual([miss.key, miss.status, miss.body_sha, miss.chars], ["SYNQ", 404, null, 0]);
  });

  // No clone on a rubric read: a Response whose clone throws is logged and still readable once by the caller.
  const { ctx, waits } = recCtx();
  const res = json({ rubric_version: "r-syn", peers: "synthetic" });
  res.clone = () => { throw new Error("clone must not be called"); };
  assert.equal(L.ledgerRead(env, ctx, "rubric", new URL("https://zenith.test/v1/rubric/peers"), res, { actor: "grader" }), res);
  await Promise.all(waits);
  const r = one(env, "SELECT * FROM grader_reads WHERE route = 'rubric' ORDER BY id DESC LIMIT 1");
  assert.deepEqual([r.key, r.body_sha], ["peers", R.PEERS ? sha(R.PEERS) : null]);
  assert.equal(await res.text(), JSON.stringify({ rubric_version: "r-syn", peers: "synthetic" }));

  // The clips: ids_json holds the first 200 ids of a longer list; query the first 300 characters.
  const env4 = newEnv();
  const add = env4.DB.db.prepare("INSERT INTO feedback (item_id, label, ticker, created_at) VALUES (?, 'high', ?, ?)");
  for (let k = 0; k < 201; k++) add.run(item(env4, { state: "graded" }), T, iso(-MIN));
  const path = `/v1/labels?limit=250&syn_pad=${"p".repeat(400)}`;
  const many = await call(env4, "GET", path);
  assert.equal(many.json.labels.length, 201);
  const lr = one(env4, "SELECT * FROM grader_reads");
  assert.deepEqual([lr.n_rows, lr.query], [201, path.slice("/v1/labels".length, "/v1/labels".length + 300)]);
  assert.deepEqual(JSON.parse(lr.ids_json), many.json.labels.slice(0, 200).map((l) => l.feedback_id));
});

test("LR-10: the rubric's text behind each hash is registered once per version; a second isolate writes nothing new", async () => {
  const env = newEnv();
  const x = item(env);
  const c = await claim(env, "syn_run_lr10");
  await submit(env, { claim_id: c.json.claim_id, run_id: "syn_run_lr10", grades: [cg(x)] });
  const sheets = Object.keys(R.COMPANIES).sort();
  const want = [["core", R.CORE], ...sheets.map((t) => [`sheet:${t}`, R.COMPANIES[t]]), ...(R.PEERS ? [["peers", R.PEERS]] : []), ["match", JSON.stringify(R.MATCH)]];
  assert.equal(want.length, (R.PEERS ? 3 : 2) + sheets.length);
  const rows = q(env, "SELECT * FROM rule_manifests WHERE version = ? ORDER BY scope", R.RUBRIC_VERSION);
  assert.deepEqual(rows.map((r) => r.scope), want.map(([s]) => s).sort());
  for (const [scope, body] of want) {
    const r = rows.find((x) => x.scope === scope);
    assert.deepEqual([r.universe_id, r.sha, r.chars], ["u1", sha(body), body.length], scope);
  }
  const aux = q(env, "SELECT * FROM rule_manifests WHERE version = ?", R.AUX_RUBRIC_VERSION);
  assert.deepEqual(aux.map((r) => [r.scope, r.sha]), [["aux", sha(R.AUX_RUBRIC)]]);
  const texts = q(env, "SELECT sha, chars, body FROM ledger_texts WHERE kind = 'rule'");
  const shas = new Set([...want.map(([, b]) => sha(b)), sha(R.AUX_RUBRIC)]);
  assert.equal(texts.length, shas.size, "each text once");
  for (const t of texts) assert.equal(sha(t.body), t.sha);

  // A new isolate (the module imported again) probes the count and writes nothing.
  const L2 = await import("../worker/src/ledger.js?isolate=lr10");
  const counts = () => [one(env, "SELECT COUNT(*) AS n FROM ledger_texts").n, one(env, "SELECT COUNT(*) AS n FROM rule_manifests").n];
  const before = counts();
  const db = wrap(env.DB);
  await L2.ensureManifest({ ...env, DB: db });
  assert.deepEqual(counts(), before);
  assert.ok(db.seen.length > 0 && db.seen.every((s) => /^SELECT COUNT\(\*\) AS n FROM rule_manifests/.test(s)), db.seen.join("\n"));
});

// --- LR-11 to LR-13: fail-open -----------------------------------------------------------------

// One full grader round through the routes; the response texts.
async function round(env, ctx) {
  rowid = 0;
  const x = item(env, { excerpt: "Synthetic excerpt." }), y = item(env);
  const a = auxItem(env);
  const out = [];
  const keep = (r) => { out.push(`${r.status} ${r.text}`); return r; };
  const c = keep(await claim(env, "syn_run_fo", {}, { ctx }));
  keep(await call(env, "GET", `/v1/recent?ticker=${T}`, { ctx }));
  keep(await call(env, "GET", "/v1/labels", { ctx }));
  keep(await call(env, "GET", "/v1/rubric", { ctx }));
  keep(await submit(env, { claim_id: c.json.claim_id, run_id: "syn_run_fo", grades: [cg(x), cross(x), cg(y, { score: 150 })] }, { ctx }));
  keep(await submit(env, { run_id: "syn_run_fo", grades: [] }, { ctx }));
  const ac = keep(await auxClaim(env, "syn_run_fo_aux", {}, { ctx }));
  keep(await call(env, "GET", "/v1/aux/recent", { ctx }));
  keep(await call(env, "GET", "/v1/aux/labels", { ctx }));
  keep(await auxSubmit(env, { claim_id: ac.json.claim_id, run_id: "syn_run_fo_aux", grades: [ag(a)] }, { ctx }));
  return { out, x, a };
}
function assertStored(env, { x, a }) {
  const g = gradeOf(env, x);
  assert.ok(g, "the grade is stored");
  assert.equal(one(env, "SELECT grade_id FROM items WHERE id = ?", x).grade_id, g.id, "the pointer moved");
  assert.ok(gradeOf(env, x, T2), "the cross-ticker grade is stored");
  assert.ok(one(env, "SELECT id FROM aux_grades WHERE item_id = ?", a), "the aux grade is stored");
}

test("LR-11: fail-open with the ledger tables missing: every route answers as before, grades are stored, warnings only", async () => {
  const control = await frozen(() => round(newEnv(), null));
  const env = newEnv({ DB: dbWithout(LEDGER_FILES) });
  let got;
  const log = await quiet(async () => { got = await frozen(() => round(env, "rec")); });
  assert.deepEqual(got.out, control.out);
  assert.equal(JSON.parse(control.out[0].slice(4)).items.length, 2, "the claim had items");
  assertStored(env, got);
  assert.equal(log.errors, 0, "no console.error");
  atMostOnePerStage(log.warns);
});

test("LR-12: fail-open when a ledger write throws (prepare) or a ledger batch rejects: responses equal a control, grades stored", async () => {
  const control = await frozen(() => round(newEnv(), null));
  for (const hooks of [
    { prepare: (sql) => { if (LEDGER_RE.test(sql)) throw new Error("syn prepare failure"); } },
    { batch: (stmts) => (stmts.some((s) => LEDGER_RE.test(s.sql)) ? Promise.reject(new Error("syn batch failure")) : null) },
  ]) {
    const base = newEnv();
    const env = { ...base, DB: wrap(base.DB, hooks) };
    let got;
    const log = await quiet(async () => { got = await frozen(() => round(env, "rec")); });
    assert.deepEqual(got.out, control.out);
    assertStored(env, got);
    for (const t of ["claim_inputs", "grade_stamps", "grader_reads", "run_facts"]) assert.equal(one(env, `SELECT COUNT(*) AS n FROM ${t}`).n, 0, t);
    assert.equal(log.errors, 0);
    atMostOnePerStage(log.warns);
  }
});

test("LR-13: fail-open frame: a throwing waitUntil, a Response whose clone throws, a write that never settles", async () => {
  // waitUntil throws: the answers are a control's.
  const control = await frozen(() => round(newEnv(), null));
  const started = [];
  const bad = { waitUntil(p) { started.push(p); throw new Error("syn waitUntil failure"); } };
  let got;
  const log = await quiet(async () => { got = await frozen(() => round(newEnv(), bad)); await Promise.all(started); });
  assert.deepEqual(got.out, control.out);
  assert.equal(log.errors, 0);
  assert.ok(started.length > 0);

  // clone throws: the hooks return without scheduling anything; ledgerRead hands back the same Response.
  const env = newEnv();
  const { ctx, waits } = recCtx();
  const res = json({ accepted: 0, rejected: [], results: [] });
  res.clone = () => { throw new Error("syn clone failure"); };
  await quiet(async () => {
    assert.equal(L.ledgerSubmit(env, ctx, "coverage", { grades: [] }, res, { actor: "grader" }), undefined);
    assert.equal(L.ledgerRead(env, ctx, "recent", new URL(`https://zenith.test/v1/recent?ticker=${T}`), res, { actor: "grader" }), res);
  });
  assert.equal(waits.length, 0);
  assert.deepEqual(JSON.parse(await res.text()), { accepted: 0, rejected: [], results: [] });

  // A ledger batch that never settles: the claim answers first; the timer ends the wait.
  const base = newEnv();
  const hang = { ...base, DB: wrap(base.DB, { batch: (stmts) => (stmts.some((s) => LEDGER_RE.test(s.sql)) ? new Promise(() => {}) : null) }) };
  item(hang);
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const rec = recCtx();
    const r = await worker.fetch(new Request("https://zenith.test/v1/queue/claim", { method: "POST", headers: { authorization: `Bearer ${TOKENS.GRADER_TOKEN}` },
      body: JSON.stringify({ run_id: "syn_run_hang" }) }), hang, rec.ctx);
    assert.equal(r.status, 200);
    assert.equal((await r.json()).items.length, 1);
    let done = false;
    const all = Promise.all(rec.waits).then(() => { done = true; });
    for (let k = 0; k < 20; k++) await new Promise((ok) => setImmediate(ok));
    assert.equal(done, false, "the write is still pending after the response");
    mock.timers.tick(15_000);
    await all;
    assert.equal(done, true, "the timer ended the wait");
  } finally { mock.timers.reset(); }
});

// --- LR-14 to LR-17 ----------------------------------------------------------------------------

test("LR-14: the brief's import closure is the frozen list of 31 files and holds no ledger file and not index.js", () => {
  const SRC = new URL("../worker/src/", import.meta.url);
  const seen = new Set();
  const stack = ["brief.js", "brief-sections.js", "brief-store.js", "portal-brief.js"];
  while (stack.length) {
    const f = stack.pop();
    if (seen.has(f)) continue;
    seen.add(f);
    if (!f.endsWith(".js")) continue;
    const src = readFileSync(new URL(f, SRC), "utf8");
    for (const m of src.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)["'](\.\/[^"']+)["']/g)) stack.push(m[1].slice(2));
  }
  assert.deepEqual([...seen].sort(), [
    "aux-sources.json", "av-report.js", "brief-sections.js", "brief-store.js", "brief.js", "calendar.generated.js", "calendar.js", "copy-id.generated.js", "covered.json", "discord.js", "et.js",
    "floors.js", "holdings.js", "lib.js", "logo-names.js", "mobile.js", "portal-brief.js", "portal-html.js", "portal-icons.generated.js", "portal-look-cards.js", "portal-look-figures.js", "portal-look-ring.js", "portal-shell.js", "portal-stub.js",
    "push-routes.js", "records.js", "relations.generated.js", "relations.js", "rubric.generated.js", "source-lists.js", "terms.js",
  ]);
  for (const f of ["ledger.js", "ledger-admin.js", "ledger-backfill.js", "ledger-checks.js", "index.js"]) assert.ok(!seen.has(f), f);
});

test("LR-15: a submit handler that throws: the route throws the same error and one exception row is journaled", async () => {
  for (const [pipeline, path, re, body] of [
    ["coverage", "/v1/grades", /INSERT INTO grades \(/, (c, id) => ({ claim_id: c, run_id: "syn_run_lr15", grades: [cg(id)] })],
    ["aux", "/v1/aux/grades", /INSERT INTO aux_grades \(/, (c, id) => ({ claim_id: c, run_id: "syn_run_lr15", grades: [ag(id)] })],
  ]) {
    const base = newEnv();
    const thrown = new Error("syn store failure");
    const env = { ...base, DB: wrap(base.DB, { batch: (stmts) => (stmts.some((s) => re.test(s.sql)) ? Promise.reject(thrown) : null) }) };
    const id = pipeline === "aux" ? auxItem(env) : item(env);
    const c = pipeline === "aux" ? await auxClaim(env, "syn_run_lr15") : await claim(env, "syn_run_lr15");
    const b = body(c.json.claim_id, id);
    const rec = recCtx();
    await assert.rejects(worker.fetch(new Request(`https://zenith.test${path}`, { method: "POST", headers: { authorization: `Bearer ${TOKENS.GRADER_TOKEN}` },
      body: JSON.stringify(b) }), env, rec.ctx), (e) => e === thrown);
    await Promise.all(rec.waits);
    const rows = q(env, "SELECT * FROM grade_submissions");
    assert.equal(rows.length, 1, pipeline);
    assert.deepEqual([rows[0].pipeline, rows[0].outcome, rows[0].error, rows[0].raw_json, rows[0].run_id, rows[0].claim_id, rows[0].via],
      [pipeline, "exception", "exception: syn store failure", JSON.stringify(b), "syn_run_lr15", c.json.claim_id, "grader"]);
    assert.equal(one(env, "SELECT COUNT(*) AS n FROM grade_stamps").n, 0);
  }
});

test("LR-16: LEDGER_RECORD=off makes no ledger statement at all; LEDGER_READS=off keeps stamps and drops the read log", async () => {
  for (const v of ["off", " OFF ", "Off"]) {
    const base = newEnv({ LEDGER_RECORD: v });
    const env = { ...base, DB: wrap(base.DB) };
    const { out } = await round(env, "rec");
    assert.ok(out.every((r) => r.startsWith("200 ") || r.startsWith("400 ")));
    assert.deepEqual(env.DB.seen.filter((s) => LEDGER_RE.test(s)), [], `LEDGER_RECORD=${JSON.stringify(v)}`);
  }
  for (const v of ["on", "", "0", "false"]) {
    const env = newEnv({ LEDGER_RECORD: v });
    await round(env, "rec");
    assert.ok(one(env, "SELECT COUNT(*) AS n FROM grade_stamps").n > 0, `LEDGER_RECORD=${JSON.stringify(v)} records`);
  }
  const env = newEnv({ LEDGER_READS: "off" });
  await round(env, "rec");
  assert.equal(one(env, "SELECT COUNT(*) AS n FROM grader_reads").n, 0);
  assert.ok(one(env, "SELECT COUNT(*) AS n FROM claim_inputs").n > 0);
  assert.ok(one(env, "SELECT COUNT(*) AS n FROM grade_stamps").n > 0);
  assert.equal(one(env, "SELECT COUNT(*) AS n FROM grade_stamps WHERE recent_read_id IS NOT NULL OR labels_read_id IS NOT NULL").n, 0);
  assert.equal(L.ledgerOn({}), true);
  assert.equal(L.ledgerReadsOn({ LEDGER_READS: "OFF" }), false);
  assert.equal(L.ledgerReadsOn({ LEDGER_RECORD: "off" }), false);
});

test("LR-17: the plans of S3, S5, S6 (both pipelines) and lane B's stamp read scan no grade, item, stamp, input or read table", () => {
  const d = zenithDb();
  const STAMP_SQL = `SELECT s.grade_id, COALESCE(c.payload_sha, c.text_sha) AS input_hash, c.at AS stamped_at,
       CASE s.tie WHEN 'claim' THEN 'served' WHEN 'run' THEN 'served' WHEN 'late' THEN 'served_late'
                  WHEN 'probable' THEN c.tier ELSE 'none' END AS level,
       c.excerpt_status, c.text_chars AS chars, substr(t.body, 1, 600) AS quote, json_extract(c.meta_json, '$.title') AS title
  FROM grade_stamps s LEFT JOIN claim_inputs c ON c.id = s.input_id LEFT JOIN ledger_texts t ON t.sha = c.text_sha
 WHERE s.pipeline = 'coverage' AND s.grade_id IN (SELECT value FROM json_each(?1)) LIMIT 201`;
  const S = L.LEDGER_SQL;
  // Allowed SCAN lines: the constant row and the CTE t of S5, the id list of the stamp read.
  const cases = { S3: [S.S3_STAMP.coverage, []], S3_aux: [S.S3_STAMP.aux, []], S5: [S.S5_COVERAGE, ["SCAN CONSTANT ROW", "SCAN t"]],
    S5_aux: [S.S5_AUX, ["SCAN CONSTANT ROW", "SCAN t"]], S6: [S.S6_COVERAGE, []], S6_aux: [S.S6_AUX, []], STAMP_SQL: [STAMP_SQL, ["SCAN json_each VIRTUAL TABLE INDEX 1:"]] };
  for (const [name, [sql, allowed]] of Object.entries(cases)) {
    const plan = d.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all().map((r) => r.detail);
    const scans = plan.filter((p) => p.startsWith("SCAN"));
    assert.deepEqual(scans.filter((p) => !allowed.includes(p)), [], `${name}: ${plan.join(" | ")}`);
    assert.ok(plan.some((p) => p.startsWith("SEARCH")), name);
  }
  const s5 = d.db.prepare(`EXPLAIN QUERY PLAN ${S.S5_COVERAGE}`).all().map((r) => r.detail).join(" | ");
  for (const ix of ["claim_inputs_claim", "claim_inputs_item", "grader_reads_route"]) assert.ok(s5.includes(ix), ix);
});

// --- LR-18 to LR-21 ----------------------------------------------------------------------------

test("LR-18: the rule-text registration runs last and cannot cost a claim or a submit its stamps", async () => {
  const manifestFails = { prepare: (sql) => { if (/\brule_manifests\b/.test(sql)) throw new Error("syn manifest failure"); } };
  // Through the routes: responses equal a control, stamps written, at most one warning.
  const control = await frozen(() => round(newEnv(), null));
  {
    const base = newEnv();
    const env = { ...base, DB: wrap(base.DB, manifestFails) };
    let got;
    const log = await quiet(async () => { got = await frozen(() => round(env, "rec")); });
    assert.deepEqual(got.out, control.out);
    assert.ok(one(env, "SELECT COUNT(*) AS n FROM claim_inputs").n >= 3);
    assert.equal(one(env, "SELECT COUNT(*) AS n FROM grade_stamps").n, 3);
    assert.equal(one(env, "SELECT COUNT(*) AS n FROM rule_manifests").n, 0);
    assert.ok(log.warns.filter((w) => w === "ledger: manifest unavailable").length <= 1);
    assert.equal(log.errors, 0);
  }
  // A fresh isolate's hooks on the same inputs: exactly one warning, and it is the manifest's.
  {
    const F = await import("../worker/src/ledger.js?isolate=lr18");
    const base = newEnv();
    const env = { ...base, DB: wrap(base.DB, manifestFails) };
    const x = item(env);
    const { ctx, waits } = recCtx();
    const log = await quiet(async () => {
      const body = { run_id: "syn_run_lr18", limit: 5 };
      const out = (await claim(env, "syn_run_lr18", {}, { ctx: null })).json;
      F.ledgerClaim(env, ctx, "coverage", body, out, { actor: "grader" });
      await Promise.all(waits);
      const sb = { claim_id: out.claim_id, run_id: "syn_run_lr18", grades: [cg(x)] };
      const res = await worker.fetch(new Request("https://zenith.test/v1/grades", { method: "POST", headers: { authorization: `Bearer ${TOKENS.GRADER_TOKEN}` },
        body: JSON.stringify(sb) }), env);
      F.ledgerSubmit(env, ctx, "coverage", sb, res, { actor: "grader" });
      assert.equal((await res.json()).accepted, 1);
      await Promise.all(waits);
    });
    assert.equal(one(env, "SELECT COUNT(*) AS n FROM claim_inputs").n, 1);
    assert.equal(one(env, "SELECT tie FROM grade_stamps").tie, "claim");
    assert.deepEqual(log.warns, ["ledger: manifest unavailable"]);
  }
  // A rule-text insert that never settles: the stamps are already written; the timer ends the wait.
  {
    const base = newEnv();
    const env = { ...base, DB: wrap(base.DB, { batch: (stmts) => (stmts.some((s) => s.sql.includes("'rule'")) ? new Promise(() => {}) : null) }) };
    const x = item(env);
    mock.timers.enable({ apis: ["setTimeout"] });
    try {
      for (const step of ["claim", "submit"]) {
        const rec = recCtx();
        const c = step === "claim" ? null : one(env, "SELECT claim_id FROM claim_inputs").claim_id;
        const path = step === "claim" ? "/v1/queue/claim" : "/v1/grades";
        const body = step === "claim" ? { run_id: "syn_run_lr18b" } : { claim_id: c, run_id: "syn_run_lr18b", grades: [cg(x)] };
        const r = await worker.fetch(new Request(`https://zenith.test${path}`, { method: "POST", headers: { authorization: `Bearer ${TOKENS.GRADER_TOKEN}` },
          body: JSON.stringify(body) }), env, rec.ctx);
        assert.equal(r.status, 200);
        const table = step === "claim" ? "claim_inputs" : "grade_stamps";
        for (let k = 0; k < 50 && !one(env, `SELECT COUNT(*) AS n FROM ${table}`).n; k++) await new Promise((ok) => setImmediate(ok));
        assert.equal(one(env, `SELECT COUNT(*) AS n FROM ${table}`).n, 1, `${step}: the stamp is written before the rule texts`);
        mock.timers.tick(15_000);
        await Promise.all(rec.waits);
      }
    } finally { mock.timers.reset(); }
  }
});

test("LR-19: run ids are derived as the handlers do; a long title stays inline; label reads count the labels list", async () => {
  // (a) a run id with a leading space (aux) and one of 90 characters (both pipelines).
  const env = newEnv();
  const long = `syn_${"r".repeat(86)}`;
  assert.equal(long.length, 90);
  for (const run of [" syn_run_spaced", long]) {
    const a = auxItem(env);
    const c = await auxClaim(env, run, { limit: 1 });
    assert.deepEqual(c.json.items.map((i) => i.item_id), [a]);
    assert.equal((await auxSubmit(env, { claim_id: c.json.claim_id, run_id: run, grades: [ag(a)] })).json.accepted, 1);
    const g = one(env, "SELECT id, run_id FROM aux_grades WHERE item_id = ?", a);
    const s = stampOf(env, "aux", g.id);
    assert.ok(s, `aux stamp for ${JSON.stringify(run.slice(0, 20))}`);
    assert.deepEqual([s.run_id, s.tie], [g.run_id, "claim"]);
  }
  const x = item(env);
  const c = await claim(env, long, { limit: 1 });
  await submit(env, { claim_id: c.json.claim_id, run_id: long, grades: [cg(x)] });
  const g = gradeOf(env, x);
  assert.equal(g.run_id.length, 80);
  assert.deepEqual([stampOf(env, "coverage", g.id).run_id, stampOf(env, "coverage", g.id).tie], [g.run_id, "claim"]);
  assert.equal(one(env, "SELECT run_id FROM run_facts WHERE pipeline = 'coverage'").run_id, g.run_id);

  // (b) a 300-character title stays inline; only excerpt and autonomy_lines are moved.
  const title = `Synthetic item with a long title ${"t".repeat(300)}`.slice(0, 300);
  const t = item(env, { title, excerpt: "Synthetic excerpt.", bill_lines: JSON.stringify({ status: "ok", bill: "S. 0000", version: "is", stage: "introduced",
    package: "BILLS-syn", totals: { lines: 0 } }) });
  const ct = await claim(env, "syn_run_lr19b", { limit: 1 });
  const row = one(env, "SELECT meta_json, payload_sha, json_extract(meta_json, '$.title') AS title FROM claim_inputs WHERE item_id = ? AND pipeline = 'coverage'", t);
  assert.equal(row.title, title);
  const meta = JSON.parse(row.meta_json);
  const moved = Object.entries(meta).filter(([, v]) => v && typeof v === "object" && "$text" in v).map(([k]) => k).sort();
  assert.deepEqual(moved, ["autonomy_lines", "excerpt"]);
  const texts = new Map(q(env, "SELECT sha, body FROM ledger_texts").map((r) => [r.sha, r.body]));
  const rebuilt = L.rebuildPayload(row.meta_json, texts);
  assert.equal(rebuilt, JSON.stringify(ct.json.items[0]));
  assert.ok(ct.text.includes(rebuilt));

  // (c) labels and aux_labels: n_rows is the length of labels.
  const env2 = newEnv();
  const li = item(env2, { state: "graded" });
  env2.DB.db.prepare("INSERT INTO feedback (item_id, label, ticker, created_at) VALUES (?, 'high', ?, ?)").run(li, T, iso(-MIN));
  env2.DB.db.prepare("INSERT INTO feedback (item_id, label, ticker, created_at) VALUES (?, 'noise', ?, ?)").run(item(env2), T, iso(-MIN));
  const ai = auxItem(env2, { state: "graded" });
  const aig = Number(env2.DB.db.prepare(`INSERT INTO aux_grades (item_id, run_id, entity, score, band, why, reads_through, flags, graded_at)
    VALUES (?, 'syn_run_old', 'Synthco', 85, 'digest', 'Synthetic why', '[]', '["reason:material"]', ?)`).run(ai, iso(-HOUR)).lastInsertRowid);
  env2.DB.db.prepare("UPDATE aux_items SET grade_id = ? WHERE id = ?").run(aig, ai);
  env2.DB.db.prepare("INSERT INTO aux_feedback (item_id, label, grade_id, created_at) VALUES (?, 'noise', ?, ?)").run(ai, aig, iso(-MIN));
  const l = await call(env2, "GET", "/v1/labels");
  const al = await call(env2, "GET", "/v1/aux/labels");
  assert.equal(l.json.labels.length, 2);
  assert.equal(al.json.labels.length, 1);
  assert.deepEqual(q(env2, "SELECT route, n_rows FROM grader_reads ORDER BY id"), [{ route: "labels", n_rows: 2 }, { route: "aux_labels", n_rows: 1 }]);
});

test("LR-20: a read made with the admin token inside the run's window is never tied to a grade; the grader-token read is", async () => {
  const env = newEnv();
  const x = item(env);
  const c = await claim(env, "syn_run_lr20");
  await call(env, "GET", `/v1/recent?ticker=${T}`);
  await call(env, "GET", "/v1/labels");
  await call(env, "GET", `/v1/recent?ticker=${T}`, { role: "admin" });
  await call(env, "GET", "/v1/labels", { role: "admin" });
  await submit(env, { claim_id: c.json.claim_id, run_id: "syn_run_lr20", grades: [cg(x)] });
  const reads = q(env, "SELECT id, route, via FROM grader_reads ORDER BY id");
  assert.deepEqual(reads.map((r) => `${r.route}:${r.via}`), ["recent:grader", "labels:grader", "recent:admin", "labels:admin"]);
  const s = stampOf(env, "coverage", gradeOf(env, x).id);
  assert.deepEqual([s.recent_read_id, s.labels_read_id], [reads[0].id, reads[1].id]);
});

test("LR-21: rule_manifests rows carry the caller's universe; another universe registers its own rows", async () => {
  assert.equal(L.universeFor({ actor: "grader" }), "u1");
  assert.match(L.universeFor(), /^u[0-9]{1,6}$/);
  const env = newEnv();
  item(env);
  await claim(env, "syn_run_lr21");
  const n = one(env, "SELECT COUNT(*) AS n FROM rule_manifests WHERE universe_id = 'u1'").n;
  assert.ok(n > 0);
  assert.equal(one(env, "SELECT COUNT(*) AS n FROM rule_manifests").n, n, "every row is the caller's");
  const texts = one(env, "SELECT COUNT(*) AS n FROM ledger_texts WHERE kind = 'rule'").n;
  await L.ensureManifest(env, "u2");
  assert.equal(one(env, "SELECT COUNT(*) AS n FROM rule_manifests WHERE universe_id = 'u2'").n, n, "u2 does not take u1's rows as its own");
  assert.equal(one(env, "SELECT COUNT(*) AS n FROM rule_manifests WHERE universe_id = 'u1'").n, n);
  assert.equal(one(env, "SELECT COUNT(*) AS n FROM ledger_texts WHERE kind = 'rule'").n, texts, "the texts are shared, stored once");
  const db = wrap(env.DB);
  await L.ensureManifest({ ...env, DB: db }, "u2");
  assert.ok(db.seen.every((s) => !/^INSERT/.test(s)), "a complete universe writes nothing");
});

// The exported constants match the migrations they name.
test("LR: SEAL_TRIGGERS, EVIDENCE_SEAL_TRIGGERS and LEDGER_TABLES name the objects of the ledger migrations", () => {
  const d = zenithDb();
  const names = (type) => new Set(d.rows("SELECT name FROM sqlite_master WHERE type = ?", type).map((r) => r.name));
  for (const t of L.SEAL_TRIGGERS) assert.ok(names("trigger").has(t), t);
  for (const t of L.LEDGER_TABLES) assert.ok(names("table").has(t), t);
  assert.equal(L.SEAL_TRIGGERS.length, 10);
  assert.equal(L.EVIDENCE_SEAL_TRIGGERS.length, 12);
  assert.equal(L.LEDGER_TABLES.length, 9);
  const evidence = ["ledger_texts", "claim_inputs", "grade_stamps", "grade_events", "grade_submissions", "grader_reads"];
  assert.deepEqual([...L.EVIDENCE_SEAL_TRIGGERS].sort(), evidence.flatMap((t) => [`${t}_no_update`, `${t}_no_delete`]).sort());
});

test("LR: matchRejected pairs the k-th entry of an item_id with its k-th raw grade, and none when that item_id's grades are split across outcomes", () => {
  const grades = [{ item_id: 1, a: 1 }, { item_id: "2#X", a: 2 }, { item_id: 1, a: 3 }, null, { item_id: 9 }];
  const out = L.matchRejected(grades, [{ item_id: 1, error: "e1" }, { item_id: 1, error: "e2" }, { item_id: null, error: "e3" }, { item_id: 5, error: "e4" }]);
  assert.deepEqual(out.map((p) => p.index), [0, 2, 3, null]);
  assert.equal(out[1].raw, grades[2]);
  assert.equal(out[3].raw, null);
  assert.deepEqual(L.matchRejected("nope", [{ item_id: 1 }]).map((p) => p.raw), [null]);
  // Two raw grades of item 1, one entry here (the other is in another list): which one is unknown.
  assert.deepEqual(L.matchRejected(grades, [{ item_id: 1, error: "e1" }, { item_id: "2#X", error: "e2" }]).map((p) => p.index), [null, 1]);
  assert.deepEqual(L.matchRejected([{ item_id: 7, a: 1 }, { item_id: 7, a: 2 }], [{ item_id: 7 }]).map((p) => p.raw), [null]);
});
