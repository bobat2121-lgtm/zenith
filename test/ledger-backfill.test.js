// Grade ledger GL-A3: POST /v1/admin/ledger, the backfill of the record for grades stored before the
// recording began (ledger-backfill.js, ledger-admin.js). backfill_inputs gives each grade at or below
// the cut-over one lower-trust probable input and stamp; backfill_events writes the missing historical
// superseded and retracted events. Tests LB-1 to LB-9.
// Synthetic rows only: TST / TS2 / TSTX tickers on rows written straight into the test database,
// syn_* sources and run ids, example.com URLs, "Synthetic item N" titles. The two claim-and-submit
// flows take covered tickers from the bundled covered.json at run time; none is written here.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { hookJsonImports, zenithDb, newsDb, TOKENS } from "./helpers/worker-env.js";

hookJsonImports();
const { default: worker } = await import("../worker/src/index.js");
const B = await import("../worker/src/ledger-backfill.js");
const { ledgerAdmin } = await import("../worker/src/ledger-admin.js");
const { default: COVERED } = await import("../worker/src/covered.json", { with: { type: "json" } });

const PLAIN = COVERED.tickers.filter((t) => /^[A-Z]{3,5}$/.test(t));
const CT = PLAIN[0]; // a covered ticker, for the two flows that claim through the API
const MIN = 60_000, HOUR = 60 * MIN;
const sha = (s) => createHash("sha256").update(s).digest("hex");
const iso = (ms = 0) => new Date(Date.now() + ms).toISOString();
const TOKEN = { admin: TOKENS.ADMIN_TOKEN, grader: TOKENS.GRADER_TOKEN, app: TOKENS.APP_TOKEN };
const LEDGER_TABLES = ["ledger_texts", "claim_inputs", "grade_stamps", "grade_events", "grade_submissions", "grader_reads", "run_facts", "rule_manifests"];

// --- Harness -----------------------------------------------------------------------------------
const newEnv = (extra = {}) => ({ DB: zenithDb(), NEWS: newsDb(), ...TOKENS, ...extra });
// A D1 wrapper: hooks.prepare(sql) sees every SQL text; hooks.batch(stmts) may return a promise to use instead.
function wrap(db, hooks = {}) {
  return new Proxy(db, {
    get(t, k) {
      if (k === "prepare") return (sql) => { hooks.prepare?.(sql); return t.prepare(sql); };
      if (k === "batch") return (stmts) => { hooks.calls = (hooks.calls || 0) + 1; return hooks.batch?.(stmts) ?? t.batch(stmts); };
      const v = t[k];
      return typeof v === "function" ? v.bind(t) : v;
    },
  });
}
async function send(env, method, path, { role = "admin", body, raw, ctx } = {}) {
  const headers = { "content-type": "application/json" };
  if (role) headers.authorization = `Bearer ${TOKEN[role]}`;
  const init = { method, headers };
  if (raw !== undefined) init.body = raw;
  else if (body !== undefined) init.body = JSON.stringify(body);
  const r = await worker.fetch(new Request(`https://zenith.test${path}`, init), env, ctx);
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch { json = null; }
  return { status: r.status, text, json };
}
const admin = (env, body, opts = {}) => send(env, "POST", "/v1/admin/ledger", { body, ...opts });
const inputs = (env, pipeline, max, over = {}) => admin(env, { action: "backfill_inputs", pipeline, max_grade_id: max, ...over });
const events = (env, pipeline, over = {}) => admin(env, { action: "backfill_events", pipeline, ...over });
// Pages an action to done; returns the answers.
async function pageAll(fn) {
  const out = [];
  let after = 0;
  for (let k = 0; k < 200; k++) {
    const r = await fn(after);
    assert.equal(r.status, 200, r.text);
    out.push(r.json);
    if (r.json.done) return out;
    after = r.json.next_after_id;
  }
  throw new Error("no end");
}
const sum = (answers, key) => answers.reduce((n, a) => n + a[key], 0);
const q = (env, sql, ...a) => env.DB.rows(sql, ...a).map((r) => ({ ...r }));
const one = (env, sql, ...a) => q(env, sql, ...a)[0];
const count = (env, table) => one(env, `SELECT COUNT(*) AS n FROM ${table}`).n;
const snapshot = (env) => Object.fromEntries([...LEDGER_TABLES, "meta", "audit_log"].map((t) => [t, count(env, t)]));
function recCtx() { const waits = []; return { ctx: { waitUntil: (p) => { waits.push(p); } }, waits }; }

// --- Synthetic rows ----------------------------------------------------------------------------
let rowid = 0;
function addItem(env, over = {}) {
  const n = ++rowid;
  const it = { ticker: "TST", source_key: "syn_src_a", title: `Synthetic item ${n}`, state: "graded", excerpt: null, excerpt_at: null, excerpt_cap: null,
    nm_first_seen: iso(-30 * HOUR), ...over };
  return Number(env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified, ingested_at,
      state, skip_reason, attempts, role, affects, excerpt, excerpt_status, excerpt_at, excerpt_cap) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 1, ?, ?, NULL, 0, NULL, NULL, ?, ?, ?, ?)`)
    .run(n, it.source_key, it.ticker, `https://example.com/syn/c/${n}`, it.title, it.nm_first_seen, it.nm_first_seen, it.nm_first_seen, it.state,
      it.excerpt, it.excerpt == null ? null : "ok", it.excerpt_at, it.excerpt_cap).lastInsertRowid);
}
function addGrade(env, itemId, { ticker = "TST", run = null, at = iso(-20 * HOUR), pointer = false, version = "r-syn-old" } = {}) {
  const id = Number(env.DB.db.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, graded_at)
      VALUES (?, ?, ?, ?, 'syn-model', 80, 'digest', 'Synthetic reason', ?)`).run(itemId, ticker, run, version, at).lastInsertRowid);
  if (pointer) env.DB.db.prepare("UPDATE items SET grade_id = ? WHERE id = ?").run(id, itemId);
  return id;
}
function addAuxItem(env, over = {}) {
  const n = ++rowid;
  const it = { title: `Synthetic aux item ${n}`, excerpt: null, state: "graded", ...over };
  return Number(env.DB.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, published, category, nm_first_seen,
      ingested_at, state, attempts, coverage_subject, excerpt, excerpt_status) VALUES (?, 'syn_src_b', 'synthco', 'Synthco', 'private', ?, ?, ?, NULL, ?, ?, ?, 0, 0, ?, ?)`)
    .run(n, `https://example.com/syn/a/${n}`, it.title, iso(-30 * HOUR), iso(-30 * HOUR), iso(-30 * HOUR), it.state, it.excerpt, it.excerpt == null ? null : "ok")
    .lastInsertRowid);
}
function addAuxGrade(env, itemId, { run, at = iso(-20 * HOUR), pointer = true } = {}) {
  const id = Number(env.DB.db.prepare(`INSERT INTO aux_grades (item_id, run_id, entity, score, band, event_type, why, rubric_version, model, graded_at)
      VALUES (?, ?, 'Synthco', 70, 'digest', 'contract', 'Synthetic aux reason', 'a-syn-old', 'syn-model', ?)`).run(itemId, run, at).lastInsertRowid);
  if (pointer) env.DB.db.prepare("UPDATE aux_items SET grade_id = ? WHERE id = ?").run(id, itemId);
  return id;
}
const maxId = (env, table) => one(env, `SELECT COALESCE(MAX(id), 0) AS n FROM ${table}`).n;

// The independent tier count the integrator runs before the real backfill (read-only, counts only).
const TIER_SQL = {
  coverage: `SELECT COUNT(*) AS n,
       TOTAL(COALESCE(i.excerpt, '') = '') AS title,
       TOTAL(COALESCE(i.excerpt, '') != '' AND i.excerpt_at IS NULL) AS feed,
       TOTAL(COALESCE(i.excerpt, '') != '' AND i.excerpt_at IS NOT NULL AND i.excerpt_at <= g.graded_at) AS unchanged,
       TOTAL(COALESCE(i.excerpt, '') != '' AND i.excerpt_at > g.graded_at) AS changed_after
  FROM grades g JOIN items i ON i.id = g.item_id
 WHERE g.id <= ?1 AND NOT EXISTS (SELECT 1 FROM grade_stamps s WHERE s.pipeline = 'coverage' AND s.grade_id = g.id) LIMIT 1`,
  aux: `SELECT COUNT(*) AS n, TOTAL(COALESCE(i.excerpt, '') = '') AS title, TOTAL(COALESCE(i.excerpt, '') != '') AS feed, 0 AS unchanged, 0 AS changed_after
  FROM aux_grades g JOIN aux_items i ON i.id = g.item_id
 WHERE g.id <= ?1 AND NOT EXISTS (SELECT 1 FROM grade_stamps s WHERE s.pipeline = 'aux' AND s.grade_id = g.id) LIMIT 1`,
};
const tiersOf = (answers) => ({ n: sum(answers, "stamped"), title: sum(answers, "title"), feed: sum(answers, "feed"), unchanged: sum(answers, "unchanged"),
  changed_after: sum(answers, "changed_after") });

// One old coverage grade of each tier, two aux grades (no text, feed text).
function tierFixture(env) {
  const graded = iso(-20 * HOUR);
  const t = {};
  t.title = addGrade(env, addItem(env, { excerpt: null }), { at: graded, pointer: true });
  t.empty = addGrade(env, addItem(env, { excerpt: "" }), { at: graded, pointer: true });
  t.feed = addGrade(env, addItem(env, { excerpt: "Synthetic feed text", excerpt_cap: 1200 }), { at: graded, pointer: true });
  t.unchanged = addGrade(env, addItem(env, { excerpt: "Synthetic fetched text", excerpt_at: iso(-21 * HOUR), excerpt_cap: 2500 }), { at: graded, pointer: true });
  t.after = addGrade(env, addItem(env, { excerpt: "Synthetic refreshed text", excerpt_at: iso(-19 * HOUR) }), { at: graded, pointer: true });
  t.auxTitle = addAuxGrade(env, addAuxItem(env, { excerpt: null }), { run: "syn_run_ax1" });
  t.auxFeed = addAuxGrade(env, addAuxItem(env, { excerpt: "Synthetic aux feed text" }), { run: "syn_run_ax1" });
  return t;
}

// --- LB-1 to LB-4: backfill_inputs -------------------------------------------------------------

test("LB-1: tiers: no text, feed text, text fetched before and after the grade get the four tiers; the answer's counts match the rows", async () => {
  const env = newEnv();
  const t = tierFixture(env);
  const r = await inputs(env, "coverage", maxId(env, "grades"), { dry_run: false });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.json, { action: "backfill_inputs", pipeline: "coverage", dry_run: false, max_grade_id: t.after, scanned: 5, stamped: 5,
    title: 2, unchanged: 1, feed: 1, changed_after: 1, texts_new: 3, next_after_id: t.after, done: true });
  const tierOf = (g) => one(env, "SELECT tier FROM claim_inputs WHERE pipeline = 'coverage' AND for_grade_id = ?", g).tier;
  assert.deepEqual([t.title, t.empty, t.feed, t.unchanged, t.after].map(tierOf),
    ["probable_title", "probable_title", "probable_feed", "probable_unchanged", "changed_after"]);
  const rows = q(env, "SELECT tier, COUNT(*) AS n FROM claim_inputs WHERE kind = 'probable' GROUP BY tier ORDER BY tier");
  assert.deepEqual(rows, [{ tier: "changed_after", n: 1 }, { tier: "probable_feed", n: 1 }, { tier: "probable_title", n: 2 }, { tier: "probable_unchanged", n: 1 }]);

  // The input row: the text as it stands now, by hash; no payload; meta_json as the item stands now.
  const c = one(env, "SELECT * FROM claim_inputs WHERE for_grade_id = ?", t.unchanged);
  const it = one(env, "SELECT i.* FROM items i JOIN grades g ON g.item_id = i.id WHERE g.id = ?", t.unchanged);
  assert.deepEqual([c.universe_id, c.pipeline, c.kind, c.item_id, c.subject, c.claim_id, c.run_id, c.payload_sha, c.payload_chars, c.server_version],
    ["u1", "coverage", "probable", it.id, "TST", null, null, null, 0, null]);
  assert.deepEqual([c.text_sha, c.text_chars, c.excerpt_status, c.text_cap], [sha("Synthetic fetched text"), "Synthetic fetched text".length, "ok", 2500]);
  assert.deepEqual(JSON.parse(c.meta_json), { item_id: it.id, ticker: "TST", title: it.title, excerpt: { $text: sha("Synthetic fetched text") }, excerpt_status: "ok" });
  const none = one(env, "SELECT * FROM claim_inputs WHERE for_grade_id = ?", t.title);
  assert.deepEqual([none.text_sha, none.text_chars, JSON.parse(none.meta_json).excerpt], [null, 0, null]);
  assert.deepEqual(q(env, "SELECT kind, body FROM ledger_texts ORDER BY id").map((x) => [x.kind, x.body]),
    [["input", "Synthetic feed text"], ["input", "Synthetic fetched text"], ["input", "Synthetic refreshed text"]]);

  // The stamp: tied to that input, from the grade itself; the server vouches for nothing.
  const s = one(env, "SELECT * FROM grade_stamps WHERE pipeline = 'coverage' AND grade_id = ?", t.unchanged);
  assert.deepEqual([s.input_id, s.tie, s.via, s.universe_id, s.item_id, s.ticker, s.run_id, s.claim_id, s.asserted_version, s.server_version, s.version_match, s.model],
    [c.id, "probable", "backfill", "u1", it.id, "TST", null, null, "r-syn-old", null, null, "syn-model"]);
  assert.equal(count(env, "grade_stamps"), 5);

  // Aux: no text -> probable_title, feed text -> probable_feed; no ticker, no text cap.
  const a = await inputs(env, "aux", maxId(env, "aux_grades"), { dry_run: false });
  assert.deepEqual([a.json.scanned, a.json.stamped, a.json.title, a.json.feed, a.json.unchanged, a.json.changed_after, a.json.texts_new], [2, 2, 1, 1, 0, 0, 1]);
  const ac = one(env, "SELECT * FROM claim_inputs WHERE pipeline = 'aux' AND for_grade_id = ?", t.auxFeed);
  assert.deepEqual([ac.tier, ac.subject, ac.text_sha, ac.text_cap], ["probable_feed", "synthco", sha("Synthetic aux feed text"), null]);
  assert.deepEqual(Object.keys(JSON.parse(ac.meta_json)), ["item_id", "entity_key", "title", "excerpt", "excerpt_status"]);
  const as = one(env, "SELECT * FROM grade_stamps WHERE pipeline = 'aux' AND grade_id = ?", t.auxFeed);
  assert.deepEqual([as.tie, as.via, as.ticker, as.input_id, as.run_id, as.asserted_version], ["probable", "backfill", null, ac.id, "syn_run_ax1", "a-syn-old"]);
  assert.equal(one(env, "SELECT tier FROM claim_inputs WHERE pipeline = 'aux' AND for_grade_id = ?", t.auxTitle).tier, "probable_title");

  // The tier rule itself.
  assert.equal(B.probableTier("coverage", { excerpt: "x", excerpt_at: "2026-01-01T00:00:00.000Z", graded_at: "2026-01-01T00:00:00.000Z" }), "probable_unchanged");
  assert.equal(B.probableTier("aux", { excerpt: "x", excerpt_at: "2026-01-02T00:00:00.000Z", graded_at: "2026-01-01T00:00:00.000Z" }), "probable_feed");
});

test("LB-2: idempotent: a second full run stamps 0 and writes 0 rows; a page interrupted after its text rows is finished by the next call", async () => {
  const env = newEnv();
  tierFixture(env);
  const cut = maxId(env, "grades");
  const first = await pageAll((after) => inputs(env, "coverage", cut, { dry_run: false, after_id: after, limit: 2 }));
  assert.equal(sum(first, "stamped"), 5);
  assert.ok(first.length >= 3, "paged");
  const before = snapshot(env);
  const again = await pageAll((after) => inputs(env, "coverage", cut, { dry_run: false, after_id: after, limit: 2 }));
  assert.deepEqual([sum(again, "scanned"), sum(again, "stamped"), sum(again, "texts_new")], [0, 0, 0]);
  const after = snapshot(env);
  assert.deepEqual({ ...after, audit_log: before.audit_log }, before, "no ledger row and no meta row written");

  // Interrupted: the input-and-stamp batch fails once, after the text batch landed.
  const base = newEnv();
  tierFixture(base);
  let failed = 0;
  const env2 = { ...base, DB: wrap(base.DB, { batch: (stmts) => (!failed && stmts.some((s) => /INSERT INTO claim_inputs/.test(s.sql))
    ? (failed++, Promise.reject(new Error("syn batch failure"))) : null) }) };
  const cut2 = maxId(env2, "grades");
  const broken = await inputs(env2, "coverage", cut2, { dry_run: false });
  assert.equal(broken.status, 400);
  assert.match(broken.json.error, /^ledger backfill_inputs failed: syn batch failure/);
  assert.deepEqual([count(env2, "ledger_texts"), count(env2, "claim_inputs"), count(env2, "grade_stamps")], [3, 0, 0]);
  const done = await inputs(env2, "coverage", cut2, { dry_run: false });
  assert.equal(done.status, 200);
  assert.deepEqual([done.json.scanned, done.json.stamped, done.json.texts_new, done.json.done], [5, 5, 0, true]);
  assert.deepEqual([count(env2, "ledger_texts"), count(env2, "claim_inputs"), count(env2, "grade_stamps")], [3, 5, 5]);
  // An input row that landed without its stamp is reused, not duplicated.
  const base3 = newEnv();
  const t3 = tierFixture(base3);
  const cut3 = maxId(base3, "grades");
  base3.DB.db.prepare(`INSERT INTO claim_inputs (universe_id, pipeline, kind, tier, item_id, subject, for_grade_id, at, payload_chars, meta_json)
    SELECT 'u1', 'coverage', 'probable', 'probable_title', item_id, 'TST', id, ?, 0, '{}' FROM grades WHERE id = ?`).run(iso(), t3.title);
  const r3 = await inputs(base3, "coverage", cut3, { dry_run: false });
  assert.deepEqual([r3.json.stamped, count(base3, "claim_inputs"), count(base3, "grade_stamps")], [5, 5, 5]);
  const s3 = one(base3, "SELECT s.input_id, c.for_grade_id FROM grade_stamps s JOIN claim_inputs c ON c.id = s.input_id WHERE s.grade_id = ?", t3.title);
  assert.equal(s3.for_grade_id, t3.title);
});

test("LB-2b: a page of several batch calls that fails part way answers 400 with the counts that landed; the real call is audited; the sums still add up", async () => {
  const env = newEnv();
  const SENT = "SYNSENTINELPB";
  const graded = iso(-20 * HOUR);
  for (let k = 0; k < 50; k++) {
    const excerpt = k % 3 === 0 ? null : `${SENT} text ${k}`;
    addGrade(env, addItem(env, { title: `${SENT} title ${k}`, excerpt, excerpt_at: k % 3 === 2 ? iso(-21 * HOUR) : null }), { at: graded, pointer: true });
  }
  const cut = maxId(env, "grades");
  const want = one(env, TIER_SQL.coverage, cut);
  assert.equal(want.n, 50);
  // The second input-and-stamp batch call of the page (grades 21 to 40) fails once.
  let pairs = 0;
  const denv = { ...env, DB: wrap(env.DB, { batch: (stmts) => (stmts.some((s) => /INSERT INTO claim_inputs/.test(s.sql)) && ++pairs === 2
    ? Promise.reject(new Error("syn transient")) : null) }) };
  const broken = await inputs(denv, "coverage", cut, { dry_run: false });
  assert.equal(broken.status, 400, broken.text);
  assert.match(broken.json.error, /^ledger backfill_inputs failed: syn transient/);
  assert.equal(count(env, "grade_stamps"), 20, "the first batch call landed");
  assert.deepEqual([broken.json.action, broken.json.pipeline, broken.json.dry_run, broken.json.stamped, broken.json.failed, broken.json.next_after_id,
    broken.json.done], ["backfill_inputs", "coverage", false, 20, 1, 0, false], "the error counts what landed and names the same page again");
  const landed = Object.fromEntries(q(env, "SELECT tier, COUNT(*) AS n FROM claim_inputs WHERE kind = 'probable' GROUP BY tier").map((r) => [r.tier, r.n]));
  assert.deepEqual([broken.json.title, broken.json.feed, broken.json.unchanged, broken.json.changed_after],
    [landed.probable_title ?? 0, landed.probable_feed ?? 0, landed.probable_unchanged ?? 0, landed.changed_after ?? 0], "tiers of what landed");
  assert.equal(broken.json.texts_new, count(env, "ledger_texts"));
  for (const bad of [SENT, "TST", "example.com", "syn_"]) assert.ok(!broken.text.includes(bad), `answer holds ${bad}`);
  const done = await inputs(denv, "coverage", cut, { dry_run: false });
  assert.equal(done.status, 200, done.text);
  assert.deepEqual([done.json.stamped, done.json.done], [30, true]);
  // The two answers together equal the independent tier count taken before the run, tier by tier.
  const got = tiersOf([broken.json, done.json]);
  assert.deepEqual(got, { n: want.n, title: want.title, feed: want.feed, unchanged: want.unchanged, changed_after: want.changed_after });
  assert.equal(count(env, "grade_stamps"), 50);
  // One audit row per real call, the failed one included; numbers only.
  const audits = q(env, "SELECT target_id, after_json FROM audit_log WHERE action = 'admin_run' ORDER BY id");
  assert.deepEqual(audits.map((x) => x.target_id), ["ledger-backfill_inputs", "ledger-backfill_inputs"]);
  const after = audits.map((x) => JSON.parse(x.after_json));
  assert.deepEqual(after.map((x) => [x.stamped, x.failed]), [[20, 1], [30, undefined]]);
  for (const x of audits) {
    for (const bad of [SENT, "TST", "example.com", "syn_"]) assert.ok(!x.after_json.includes(bad), `audit holds ${bad}`);
    for (const v of Object.values(JSON.parse(x.after_json))) assert.equal(typeof v, "number");
  }
  // An error before any write of a real run (here a bad cut-over) is still a plain error with no audit row.
  const other = await inputs(env, "coverage", cut + 1, { dry_run: false });
  assert.deepEqual([other.status, Object.keys(other.json)], [400, ["error"]]);
  assert.equal(count(env, "audit_log"), 2);
});

test("LB-3: a grade with a served stamp is skipped; superseded and cross-ticker grades are stamped", async () => {
  const env = newEnv();
  // Old history: an own-ticker regrade (the older grade is superseded) and a cross-ticker grade.
  const x = addItem(env, { excerpt: "Synthetic old text" });
  const old1 = addGrade(env, x, { run: "syn_run_h1", at: iso(-30 * HOUR) });
  const old2 = addGrade(env, x, { run: "syn_run_h2", at: iso(-25 * HOUR), pointer: true });
  const crossOld = addGrade(env, x, { ticker: "TS2", run: "syn_run_h1", at: iso(-30 * HOUR) });
  // A grade stored by the recording: claimed and submitted through the API, so it has a served stamp.
  const y = addItem(env, { ticker: CT, state: "pending", nm_first_seen: iso(-HOUR) });
  const rec = recCtx();
  const c = await send(env, "POST", "/v1/queue/claim", { role: "grader", body: { run_id: "syn_run_live", limit: 5 }, ctx: rec.ctx });
  assert.deepEqual(c.json.items.map((i) => i.item_id), [y]);
  await Promise.all(rec.waits);
  const s = await send(env, "POST", "/v1/grades", { role: "grader", ctx: rec.ctx, body: { claim_id: c.json.claim_id, run_id: "syn_run_live",
    grades: [{ item_id: y, score: 80, why: "Synthetic reason", read_source: true, confidence: 0.8, flags: ["reason:material"] }] } });
  assert.equal(s.json.accepted, 1);
  await Promise.all(rec.waits);
  const live = one(env, "SELECT id FROM grades WHERE item_id = ?", y).id;
  const served = one(env, "SELECT * FROM grade_stamps WHERE pipeline = 'coverage' AND grade_id = ?", live);
  assert.equal(served.tie, "claim");

  const r = await inputs(env, "coverage", live, { dry_run: false });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual([r.json.scanned, r.json.stamped], [3, 3]);
  const stamped = q(env, "SELECT grade_id, tie, via FROM grade_stamps WHERE pipeline = 'coverage' ORDER BY grade_id");
  assert.deepEqual(stamped, [
    { grade_id: old1, tie: "probable", via: "backfill" }, { grade_id: old2, tie: "probable", via: "backfill" },
    { grade_id: crossOld, tie: "probable", via: "backfill" }, { grade_id: live, tie: "claim", via: "grader" },
  ]);
  assert.deepEqual(one(env, "SELECT * FROM grade_stamps WHERE pipeline = 'coverage' AND grade_id = ?", live), served, "the served stamp is untouched");
  assert.equal(one(env, "SELECT COUNT(*) AS n FROM claim_inputs WHERE kind = 'probable' AND for_grade_id = ?", live).n, 0);
  const cs = one(env, "SELECT ticker FROM grade_stamps WHERE pipeline = 'coverage' AND grade_id = ?", crossOld);
  assert.equal(cs.ticker, "TS2", "a cross-ticker stamp carries the grade's ticker");
  assert.equal(one(env, "SELECT subject FROM claim_inputs WHERE for_grade_id = ?", crossOld).subject, "TST", "the input is the item as it would be served");
});

test("LB-4: dry_run (the default) writes nothing and returns the same counts as the real run; they equal the independent tier count", async () => {
  const env = newEnv();
  tierFixture(env);
  // A grade that already has a stamp is in neither count.
  const pre = addGrade(env, addItem(env, { excerpt: "Synthetic stamped text" }), { pointer: true });
  env.DB.db.prepare(`INSERT INTO grade_stamps (pipeline, grade_id, universe_id, item_id, ticker, input_id, tie, via, at)
    SELECT 'coverage', id, 'u1', item_id, ticker, NULL, 'none', 'admin', ? FROM grades WHERE id = ?`).run(iso(), pre);
  for (const pipeline of ["coverage", "aux"]) {
    const cut = maxId(env, pipeline === "aux" ? "aux_grades" : "grades");
    const before = snapshot(env);
    const dry = await pageAll((after) => inputs(env, pipeline, cut, { after_id: after, limit: 2 }));
    const explicit = await pageAll((after) => inputs(env, pipeline, cut, { after_id: after, limit: 2, dry_run: true }));
    const stringy = await pageAll((after) => inputs(env, pipeline, cut, { after_id: after, limit: 2, dry_run: "false" }));
    assert.ok(dry.every((a) => a.dry_run === true));
    assert.deepEqual(explicit, dry);
    assert.deepEqual(stringy, dry, "only the boolean false writes");
    assert.deepEqual(snapshot(env), before, `${pipeline}: a dry run writes nothing, not even the cut-over or an audit row`);
    const independent = one(env, TIER_SQL[pipeline], cut);
    assert.deepEqual(tiersOf(dry), independent, `${pipeline}: the independent tier SQL equals the dry run, tier by tier`);
    const real = await pageAll((after) => inputs(env, pipeline, cut, { after_id: after, limit: 2, dry_run: false }));
    assert.deepEqual(real.map((a) => ({ ...a, dry_run: true })), dry, `${pipeline}: the real run's answers equal the dry run's`);
    assert.equal(one(env, TIER_SQL[pipeline], cut).n, 0, "nothing left at or below the cut-over");
  }
});

// --- LB-5: backfill_events ---------------------------------------------------------------------

// grade-current.js (lane B) when it is on the branch; else the same rule written out here.
const LANE_B = new URL("../worker/src/grade-current.js", import.meta.url);
const STATUS_SQL = `CASE WHEN ${B.LEDGER_CURRENT_SQL} THEN 'current'
  WHEN EXISTS (SELECT 1 FROM grades z WHERE z.item_id = g.item_id AND z.ticker = g.ticker AND z.id > g.id) THEN 'superseded' ELSE 'retracted' END`;

function eventFixture(env) {
  const f = {};
  // A: own-ticker regrade (a1 -> a2); a cross-ticker grade of the old run the new run left out.
  const A = addItem(env);
  f.a1 = addGrade(env, A, { run: "syn_run_r0", at: iso(-30 * HOUR) });
  f.ac = addGrade(env, A, { ticker: "TS2", run: "syn_run_r0", at: iso(-30 * HOUR) });
  f.a2 = addGrade(env, A, { run: "syn_run_r1", at: iso(-20 * HOUR), pointer: true });
  // K: a cross-ticker grade of the pointer's run: kept (current).
  const K = addItem(env);
  f.k = addGrade(env, K, { run: "syn_run_r1", at: iso(-20 * HOUR), pointer: true });
  f.kc = addGrade(env, K, { ticker: "TS2", run: "syn_run_r1", at: iso(-20 * HOUR) });
  // C: the critic's case. Primary and cross grade p in run r1; then a newer cross grade n with no run id.
  const C = addItem(env);
  f.cp = addGrade(env, C, { run: "syn_run_r1", at: iso(-20 * HOUR), pointer: true });
  f.p = addGrade(env, C, { ticker: "TS2", run: "syn_run_r1", at: iso(-20 * HOUR) });
  f.n = addGrade(env, C, { ticker: "TS2", run: null, at: iso(-10 * HOUR) });
  // D: a cross-ticker grade displaced by a newer grade of the same ticker (and the same run as the pointer).
  const D = addItem(env);
  f.dx1 = addGrade(env, D, { ticker: "TSTX", run: "syn_run_r1", at: iso(-20 * HOUR) });
  f.d = addGrade(env, D, { run: "syn_run_r2", at: iso(-10 * HOUR), pointer: true });
  f.dx2 = addGrade(env, D, { ticker: "TSTX", run: "syn_run_r2", at: iso(-10 * HOUR) });
  // E: graded within the last 2 hours: its cross-ticker grade is left for the daily check; its own regrade is not.
  const E = addItem(env);
  f.e1 = addGrade(env, E, { run: "syn_run_r0", at: iso(-30 * HOUR) });
  f.ec = addGrade(env, E, { ticker: "TS2", run: "syn_run_r0", at: iso(-30 * HOUR) });
  f.e2 = addGrade(env, E, { run: "syn_run_r3", at: iso(-30 * MIN), pointer: true });
  f.recentItem = E;
  // Aux: a regraded item (u1 -> u2) and a single grade.
  const U = addAuxItem(env), V = addAuxItem(env);
  f.u1 = addAuxGrade(env, U, { run: "syn_run_au1", at: iso(-30 * HOUR) });
  f.v = addAuxGrade(env, V, { run: "syn_run_au1", at: iso(-30 * HOUR) });
  f.u2 = addAuxGrade(env, U, { run: "syn_run_au2", at: iso(-20 * HOUR) });
  return f;
}

test("LB-5: events: regrades, a cross-ticker grade dropped by a later run, one kept and the critic's case; source backfill; a repeat writes 0", async () => {
  const env = newEnv();
  const f = eventFixture(env);
  const before = snapshot(env);
  const dry = await pageAll((after) => events(env, "coverage", { after_id: after, limit: 3 }));
  assert.deepEqual(snapshot(env), before, "a dry run writes nothing");
  assert.ok(dry.length > 1, "paged");
  assert.deepEqual(dry[0], { action: "backfill_events", pipeline: "coverage", dry_run: true, scanned_to: 3, superseded: dry[0].superseded,
    retracted: dry[0].retracted, next_after_id: 3, done: false });

  const pages = [];
  for (const a of await pageAll(async (after) => {
    const r = await events(env, "coverage", { after_id: after, limit: 3, dry_run: false });
    if (!r.json.done) assert.equal(one(env, "SELECT COUNT(*) AS n FROM meta WHERE key = 'ledger_events_backfilled:coverage'").n, 0, "not marked before done");
    return r;
  })) pages.push(a);
  assert.deepEqual(pages.map((a) => ({ ...a, dry_run: true })), dry, "the real run's counts equal the dry run's");
  const last = pages[pages.length - 1];
  assert.deepEqual([last.done, last.scanned_to, last.next_after_id], [true, maxId(env, "grades"), maxId(env, "grades")]);
  assert.ok(one(env, "SELECT value FROM meta WHERE key = 'ledger_events_backfilled:coverage'").value.endsWith("Z"), "marked when done");

  const ev = Object.fromEntries(q(env, "SELECT * FROM grade_events WHERE pipeline = 'coverage'").map((e) => [e.grade_id, e]));
  const pick = (g) => (ev[g] ? [ev[g].kind, ev[g].by_grade_id, ev[g].run_id, ev[g].ticker, ev[g].source, ev[g].universe_id] : null);
  assert.deepEqual(pick(f.a1), ["superseded", f.a2, "syn_run_r1", "TST", "backfill", "u1"]);
  assert.deepEqual(pick(f.ac), ["retracted", f.a2, "syn_run_r1", "TS2", "backfill", "u1"], "left out by the newer primary run");
  assert.equal(pick(f.kc), null, "a cross-ticker grade of the pointer's run is current");
  assert.equal(pick(f.p), null, "the critic's p is still shown");
  assert.deepEqual(pick(f.n), ["retracted", f.cp, "syn_run_r1", "TS2", "backfill", "u1"], "the critic's n");
  assert.deepEqual(pick(f.dx1), ["superseded", f.dx2, "syn_run_r2", "TSTX", "backfill", "u1"]);
  assert.equal(pick(f.dx2), null);
  assert.deepEqual(pick(f.e1), ["superseded", f.e2, "syn_run_r3", "TST", "backfill", "u1"], "own-ticker history is written whatever the item's age");
  assert.equal(pick(f.ec), null, "an item graded in the last 2 hours is left for the daily check");
  for (const g of [f.a2, f.k, f.cp, f.d, f.e2]) assert.equal(pick(g), null, "no event for a current grade");
  assert.equal(sum(pages, "superseded"), 3);
  assert.equal(sum(pages, "retracted"), 2);
  assert.equal(Object.keys(ev).length, 5);

  // For every grade (but the item graded in the last 2 hours) the event kind equals the status rule; none for current.
  const check = (statusSql, label) => {
    const rows = q(env, `SELECT g.id, g.item_id, ${statusSql} AS s FROM grades g JOIN items i ON i.id = g.item_id`);
    const classes = new Set();
    for (const r of rows) {
      if (r.item_id === f.recentItem) continue;
      classes.add(r.s);
      assert.equal(ev[r.id]?.kind ?? "current", r.s, `${label}: grade ${r.id}`);
    }
    assert.deepEqual([...classes].sort(), ["current", "retracted", "superseded"], label);
  };
  check(STATUS_SQL, "status rule");
  if (existsSync(LANE_B)) {
    const GC = await import(LANE_B.href);
    check(GC.coverageStatusSql("g", "i"), "grade-current.js coverageStatusSql");
    const both = q(env, `SELECT g.id, ${B.LEDGER_CURRENT_SQL} AS a, ${GC.coverageCurrentSql("g", "i")} AS b FROM grades g JOIN items i ON i.id = g.item_id`);
    for (const r of both) assert.equal(r.a, r.b, `LEDGER_CURRENT_SQL equals coverageCurrentSql for grade ${r.id}`);
  }

  // A second real run writes 0.
  const n = count(env, "grade_events");
  const again = await pageAll((after) => events(env, "coverage", { after_id: after, limit: 1000, dry_run: false }));
  assert.deepEqual([sum(again, "superseded"), sum(again, "retracted"), count(env, "grade_events")], [0, 0, n]);

  // Aux: BE only, no ticker; one page.
  const aux = await events(env, "aux", { dry_run: false });
  assert.deepEqual(aux.json, { action: "backfill_events", pipeline: "aux", dry_run: false, scanned_to: maxId(env, "aux_grades"), superseded: 1, retracted: 0,
    next_after_id: maxId(env, "aux_grades"), done: true });
  const aev = q(env, "SELECT * FROM grade_events WHERE pipeline = 'aux'");
  assert.deepEqual(aev.map((e) => [e.kind, e.grade_id, e.by_grade_id, e.run_id, e.ticker, e.source]), [["superseded", f.u1, f.u2, "syn_run_au2", null, "backfill"]]);
  assert.ok(one(env, "SELECT value FROM meta WHERE key = 'ledger_events_backfilled:aux'"));
  const auxAgain = await events(env, "aux", { dry_run: false });
  assert.deepEqual([auxAgain.json.superseded, count(env, "grade_events")], [0, n + 1]);
});

// --- LB-6 to LB-9 ------------------------------------------------------------------------------

test("LB-6: the answer and the audit row hold numbers only: no title, URL, ticker or text", async () => {
  const env = newEnv();
  const SENT = "SYNSENTINELQX";
  for (let k = 0; k < 3; k++) {
    const x = addItem(env, { title: `${SENT} title ${k}`, excerpt: `${SENT} excerpt ${k}`, excerpt_at: iso(-21 * HOUR) });
    addGrade(env, x, { run: "syn_run_s1", at: iso(-30 * HOUR) });
    addGrade(env, x, { ticker: "TS2", run: "syn_run_s1", at: iso(-30 * HOUR) });
    addGrade(env, x, { run: "syn_run_s2", at: iso(-20 * HOUR), pointer: true });
  }
  const a = addAuxItem(env, { title: `${SENT} aux title`, excerpt: `${SENT} aux excerpt` });
  addAuxGrade(env, a, { run: "syn_run_s1" });
  const answers = [];
  for (const body of [
    { action: "backfill_inputs", pipeline: "coverage", max_grade_id: maxId(env, "grades") },
    { action: "backfill_inputs", pipeline: "coverage", max_grade_id: maxId(env, "grades"), dry_run: false },
    { action: "backfill_inputs", pipeline: "aux", max_grade_id: maxId(env, "aux_grades"), dry_run: false },
    { action: "backfill_events", pipeline: "coverage" },
    { action: "backfill_events", pipeline: "coverage", dry_run: false },
    { action: "backfill_events", pipeline: "aux", dry_run: false },
  ]) {
    const r = await admin(env, body);
    assert.equal(r.status, 200, r.text);
    answers.push(r);
  }
  assert.ok(answers[1].json.stamped > 0 && answers[4].json.superseded > 0 && answers[4].json.retracted > 0, "the fixture writes rows");
  for (const r of answers) {
    for (const bad of [SENT, "TST", "TS2", "example.com", "syn_"]) assert.ok(!r.text.includes(bad), `answer holds ${bad}`);
    for (const [k, v] of Object.entries(r.json)) {
      if (k === "action" || k === "pipeline") assert.match(v, /^(backfill_inputs|backfill_events|coverage|aux)$/);
      else if (k === "dry_run" || k === "done") assert.equal(typeof v, "boolean", k);
      else assert.ok(Number.isSafeInteger(v), `${k} is a number`);
    }
  }
  const audits = q(env, "SELECT target_kind, target_id, after_json FROM audit_log WHERE action = 'admin_run' ORDER BY id");
  assert.deepEqual(audits.map((x) => x.target_id), ["ledger-backfill_inputs", "ledger-backfill_inputs", "ledger-backfill_events", "ledger-backfill_events"],
    "one audit row per real call, none for a dry run");
  for (const x of audits) {
    assert.equal(x.target_kind, "job");
    for (const bad of [SENT, "TST", "TS2", "example.com", "syn_"]) assert.ok(!x.after_json.includes(bad), `audit holds ${bad}`);
    for (const v of Object.values(JSON.parse(x.after_json))) assert.equal(typeof v, "number");
  }
});

test("LB-7: auth: 401 without a token, 403 for the app and grader tokens; an unknown action or a bad body is 400; every answer names its action", async () => {
  const env = newEnv();
  const body = { action: "backfill_events", pipeline: "coverage" };
  assert.equal((await admin(env, body, { role: null })).status, 401);
  assert.equal((await admin(env, body, { role: "app" })).status, 403);
  assert.equal((await admin(env, body, { role: "grader" })).status, 403);
  for (const bad of [{ action: "nope" }, { action: "toString" }, { action: "__proto__" }, {}, [], { pipeline: "coverage" }]) {
    const r = await admin(env, bad);
    assert.deepEqual([r.status, r.json], [400, { error: "unknown action" }], JSON.stringify(bad));
  }
  assert.deepEqual([(await admin(env, undefined, { raw: "not json" })).status], [400]);
  for (const bad of [
    { action: "backfill_events" }, { action: "backfill_events", pipeline: "rare" }, { action: "backfill_events", pipeline: "coverage", limit: 0 },
    { action: "backfill_events", pipeline: "coverage", limit: 1001 }, { action: "backfill_events", pipeline: "coverage", after_id: -1 },
    { action: "backfill_events", pipeline: "coverage", after_id: "5" }, { action: "backfill_inputs", pipeline: "aux", max_grade_id: 1, limit: 101 },
  ]) {
    const r = await admin(env, bad);
    assert.equal(r.status, 400, JSON.stringify(bad));
    assert.equal(typeof r.json.error, "string");
  }
  // Every answer that is not an error carries action and a boolean dry_run.
  for (const b of [body, { ...body, dry_run: false }, { action: "backfill_inputs", pipeline: "coverage", max_grade_id: 0 }]) {
    const r = await admin(env, b);
    assert.equal(r.status, 200);
    assert.equal(r.json.action, b.action);
    assert.equal(r.json.dry_run, b.dry_run !== false);
  }
  assert.deepEqual(q(env, "SELECT target_id FROM audit_log WHERE action = 'admin_run'").map((x) => x.target_id), ["ledger-backfill_events"]);
  // ledgerAdmin itself: a throwing database answers an error, never throws.
  const boom = { DB: { prepare() { throw new Error("syn db failure"); } } };
  assert.deepEqual(await ledgerAdmin(boom, body), { error: "ledger backfill_events failed: syn db failure" });
  assert.deepEqual(await ledgerAdmin(boom, null), { error: "unknown action" });
});

test("LB-8: plans: B1, BE and BX drive grades by primary key range; no SCAN of grades or items", () => {
  const d = zenithDb();
  const S = B.BACKFILL_SQL;
  const cases = { B1: S.B1.coverage, B1_aux: S.B1.aux, BE: S.BE.coverage, BE_aux: S.BE.aux, BX: S.BX,
    BE_count: S.BE_COUNT.coverage, BE_count_aux: S.BE_COUNT.aux, BX_count: S.BX_COUNT, B3: S.B3.coverage, B3_aux: S.B3.aux };
  for (const [name, sql] of Object.entries(cases)) {
    const plan = d.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all().map((r) => r.detail);
    assert.deepEqual(plan.filter((p) => p.startsWith("SCAN")), [], `${name}: ${plan.join(" | ")}`);
    if (!name.startsWith("B3")) {
      const alias = name.startsWith("BE") ? "p" : "g";
      assert.equal(plan[0], `SEARCH ${alias} USING INTEGER PRIMARY KEY (rowid>? AND rowid<?)`, `${name}: ${plan.join(" | ")}`);
    }
  }
  const b1 = d.db.prepare(`EXPLAIN QUERY PLAN ${S.B1.coverage}`).all().map((r) => r.detail).join(" | ");
  assert.ok(b1.includes("sqlite_autoindex_grade_stamps_1"), "the stamp test searches the (pipeline, grade_id) key");
  const b3 = d.db.prepare(`EXPLAIN QUERY PLAN ${S.B3.coverage}`).all().map((r) => r.detail).join(" | ");
  assert.ok(b3.includes("claim_inputs_probable"), b3);
});

test("LB-9: the cut-over: max_grade_id is required; a grade above it is never given a probable stamp; the number is fixed by the first real call", async () => {
  // Missing or not an integer of 0 or more: 400 with no database call.
  const env0 = newEnv();
  const hooks = { n: 0, prepare: () => { hooks.n += 1; } };
  const spy = { ...env0, DB: wrap(env0.DB, hooks) };
  for (const max of [undefined, null, -1, 1.5, "12", true, Number.MAX_SAFE_INTEGER + 2]) {
    const r = await admin(spy, { action: "backfill_inputs", pipeline: "coverage", max_grade_id: max, dry_run: false });
    assert.equal(r.status, 400, String(max));
    assert.match(r.json.error, /max_grade_id/);
  }
  assert.deepEqual([hooks.n, hooks.calls || 0], [0, 0], "no database call");

  // A grade above the cut-over with no stamp is skipped by a dry and a real run.
  const env = newEnv();
  const x = addItem(env, { excerpt: "Synthetic text" });
  const old = addGrade(env, x, { run: "syn_run_c1", at: iso(-30 * HOUR), pointer: true });
  const cut = old;
  const y = addItem(env, { excerpt: "Synthetic later text" });
  const late = addGrade(env, y, { run: "syn_run_c2", at: iso(-HOUR), pointer: true });
  const dry = await inputs(env, "coverage", cut);
  assert.deepEqual([dry.json.scanned, dry.json.stamped, dry.json.max_grade_id], [1, 1, cut]);
  assert.equal(one(env, "SELECT COUNT(*) AS n FROM meta WHERE key LIKE 'ledger_cutover:%'").n, 0, "a dry run stores no cut-over");
  const real = await inputs(env, "coverage", cut, { dry_run: false });
  assert.deepEqual([real.json.scanned, real.json.stamped], [1, 1]);
  assert.equal(one(env, "SELECT COUNT(*) AS n FROM grade_stamps WHERE pipeline = 'coverage' AND grade_id = ?", late).n, 0, "still unstamped");
  assert.equal(one(env, "SELECT value FROM meta WHERE key = 'ledger_cutover:coverage'").value, String(cut));

  // Another number, dry or real, is refused and writes nothing; the same number is fine; aux has its own key.
  const before = snapshot(env);
  for (const dryRun of [true, false]) {
    const r = await inputs(env, "coverage", late, { dry_run: dryRun });
    assert.deepEqual([r.status, r.json], [400, { error: `cut-over is already ${cut}` }]);
  }
  assert.deepEqual(snapshot(env), before);
  assert.equal((await inputs(env, "coverage", cut, { dry_run: false })).json.stamped, 0);
  assert.equal((await inputs(env, "aux", 7, { dry_run: false })).status, 200);
  assert.equal(one(env, "SELECT value FROM meta WHERE key = 'ledger_cutover:aux'").value, "7");

  // A served stamp that lands after the backfill, for a grade above the cut-over, is written as claim.
  const base = newEnv();
  const h = addItem(base, { excerpt: "Synthetic history text" });
  const hist = addGrade(base, h, { run: "syn_run_c0", at: iso(-30 * HOUR), pointer: true });
  let release;
  const gate = new Promise((ok) => { release = ok; });
  const S5 = /INSERT INTO grade_stamps[\s\S]*FROM g, t WHERE true/;
  const genv = { ...base, DB: wrap(base.DB, { batch: (stmts) => (stmts.some((s) => S5.test(s.sql)) ? gate.then(() => base.DB.batch(stmts)) : null) }) };
  const z = addItem(genv, { ticker: CT, state: "pending", nm_first_seen: iso(-HOUR) });
  const rec = recCtx();
  const c = await send(genv, "POST", "/v1/queue/claim", { role: "grader", body: { run_id: "syn_run_c3", limit: 5 }, ctx: rec.ctx });
  assert.deepEqual(c.json.items.map((i) => i.item_id), [z]);
  await Promise.all(rec.waits);
  const pending = recCtx();
  const s = await send(genv, "POST", "/v1/grades", { role: "grader", ctx: pending.ctx, body: { claim_id: c.json.claim_id, run_id: "syn_run_c3",
    grades: [{ item_id: z, score: 80, why: "Synthetic reason", read_source: true, confidence: 0.8, flags: ["reason:material"] }] } });
  assert.equal(s.json.accepted, 1);
  const fresh = one(genv, "SELECT id FROM grades WHERE item_id = ?", z).id;
  assert.ok(fresh > hist);
  const b = await inputs(genv, "coverage", hist, { dry_run: false });
  assert.deepEqual([b.json.scanned, b.json.stamped], [1, 1]);
  assert.equal(one(genv, "SELECT COUNT(*) AS n FROM grade_stamps WHERE grade_id = ?", fresh).n, 0, "the backfill left it alone");
  release();
  await Promise.all(pending.waits);
  const st = one(genv, "SELECT tie, via, input_id FROM grade_stamps WHERE pipeline = 'coverage' AND grade_id = ?", fresh);
  assert.deepEqual([st.tie, st.via], ["claim", "grader"]);
  assert.equal(one(genv, "SELECT kind FROM claim_inputs WHERE id = ?", st.input_id).kind, "claim");
});

test("LB: LEDGER_CURRENT_SQL is 0 or 1 for every grade, also for an item with no pointer", () => {
  const env = newEnv();
  eventFixture(env);
  const lone = addItem(env);
  addGrade(env, lone, { run: "syn_run_np" });
  addGrade(env, lone, { ticker: "TS2", run: "syn_run_np" });
  const vals = q(env, `SELECT ${B.LEDGER_CURRENT_SQL} AS v FROM grades g JOIN items i ON i.id = g.item_id`).map((r) => r.v);
  assert.ok(vals.length > 10);
  assert.ok(vals.every((v) => v === 0 || v === 1), vals.join(","));
});
