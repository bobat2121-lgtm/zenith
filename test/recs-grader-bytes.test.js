// Phase 4 recommendations: what the recommender must never change.
//  W-RE2-1: POST /v1/expansion/decide answers the same bytes and runs the same SQL (statements and
//           binds, the audit INSERT included) for every allowedActions cell and two refusals, with
//           RECS unset and with RECS=on, equal to a digest pinned from the route before the
//           decision core moved into its own module.
//  W-RE2-9: POST /v1/grades and POST /v1/aux/grades with relations in the body give byte-equal
//           responses (warnings included) and equal SQL with RECS unset and on, with recommendation
//           rows present.
// Synthetic rows only: syn_* sources, example.com URLs, candidate names "Synthco ...". The covered
// tickers the grade bodies need are read from covered.json at run time and normalized away.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { hookJsonImports, zenithDb, newsDb, TOKENS } from "./helpers/worker-env.js";

hookJsonImports();
const { default: worker } = await import("../worker/src/index.js");
const R = await import("../worker/src/rubric.generated.js");
const { default: COVERED } = await import("../worker/src/covered.json", { with: { type: "json" } });

const NOW = Date.parse("2026-03-18T16:00:00.000Z");
const MIN = 60_000, HOUR = 60 * MIN;
const ago = (ms) => new Date(NOW - ms).toISOString();
const sha = (s) => createHash("sha256").update(s).digest("hex");
const PLAIN = COVERED.tickers.filter((t) => /^[A-Z]{3,5}$/.test(t));
const T = PLAIN.find((t) => R.COMPANIES[t]);
const T2 = PLAIN.find((t) => t !== T);
function norm(text) {
  let s = text.split(JSON.stringify(COVERED.tickers)).join('"COVERED"');
  s = s.split(R.RUBRIC_VERSION).join("r-VERSION");
  if (R.AUX_RUBRIC_VERSION) s = s.split(R.AUX_RUBRIC_VERSION).join("a-VERSION");
  return s.replace(new RegExp(`\\b${T}\\b`, "g"), "TST").replace(new RegExp(`\\b${T2}\\b`, "g"), "TS2");
}
async function frozen(fn) {
  let n = 0;
  mock.timers.enable({ apis: ["Date"], now: NOW });
  const uuid = mock.method(globalThis.crypto, "randomUUID", () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`);
  try { return await fn(); } finally { uuid.mock.restore(); mock.timers.reset(); }
}
const TOKEN = { admin: TOKENS.ADMIN_TOKEN, grader: TOKENS.GRADER_TOKEN, app: TOKENS.APP_TOKEN };
async function call(env, method, path, body, role) {
  const init = { method, headers: { authorization: `Bearer ${TOKEN[role]}`, "content-type": "application/json" } };
  if (body !== undefined) init.body = JSON.stringify(body);
  const r = await worker.fetch(new Request(`https://zenith.test${path}`, init), env);
  return { status: r.status, text: await r.text() };
}
// Records every statement prepared, with its binds, and every batch.
function recorded(d) {
  const log = [];
  const wrap = (st) => ({ sql: st.sql, args: st.args, raw: st, bind: (...a) => wrap(st.bind(...a)),
    all: () => { log.push([st.sql, st.args]); return st.all(); },
    first: (c) => { log.push([st.sql, st.args]); return st.first(c); },
    run: () => { log.push([st.sql, st.args]); return st.run(); },
    runSync: () => st.runSync() });
  return { log, inner: d, db: d.db, rows: (...a) => d.rows(...a), exec: (s) => d.exec(s), prepare: (sql) => wrap(d.prepare(sql)),
    batch: (stmts) => { log.push(["batch", stmts.map((s) => [s.sql, s.args])]); return d.batch(stmts.map((s) => s.raw ?? s)); } };
}
const recsEnv = (on) => ({ DB: zenithDb(), NEWS: newsDb(), ...TOKENS, ...(on ? { RECS: "on" } : {}) });
function addRec(env, target) {
  env.DB.db.prepare(`INSERT INTO recommendations (universe_id, kind, target_key, subject, name, top_trigger, strength, created_at, last_seen_at)
    VALUES ('u1', 'entity', ?, '', ?, 'grader_counterparty', 59, ?, ?)`).run(target, target, ago(HOUR), ago(HOUR));
}

// --- W-RE2-1 ---------------------------------------------------------------------------------------------
const STATUSES = ["pending", "approved", "rejected", "known", "compiled"];
const BODIES = [
  { action: "approve" }, { action: "approve", tickers: [] }, { action: "reject", reason: "not_relevant", note: "synthetic note" },
  { action: "reopen" }, { action: "reject" }, { action: "undo" },
];
async function decideCells(on) {
  return frozen(async () => {
    const out = [];
    for (const status of STATUSES) {
      for (const b of BODIES) {
        const env = recsEnv(on);
        addRec(env, "synthco widgets");
        env.DB.db.prepare(`INSERT INTO expansion_candidates (dedupe_key, name, origins, relation, subject, tickers, seen, evidence, status, decisions, created_at, last_seen_at)
          VALUES ('synthco widgets', 'Synthco Widgets', '["grader_relation"]', 'partner', NULL, '[]', '["coverage:1"]', '[]', ?, '[]', ?, ?)`).run(status, ago(HOUR), ago(HOUR));
        const raw = env.DB;
        env.DB = recorded(raw);
        const r = await call(env, "POST", "/v1/expansion/decide", { id: 1, ...b }, "app");
        out.push({ status, body: b, res: r, sql: env.DB.log, row: raw.rows("SELECT status, decisions FROM expansion_candidates")[0],
          audit: raw.rows("SELECT actor, via, action, target_kind, target_id, before_json, after_json FROM audit_log") });
      }
    }
    for (const b of [{ id: 2147483647, action: "approve" }, { id: 1, action: "undo" }]) {
      const env = recsEnv(on);
      const raw = env.DB;
      env.DB = recorded(raw);
      out.push({ body: b, res: await call(env, "POST", "/v1/expansion/decide", b, "app"), sql: env.DB.log });
    }
    return out;
  });
}
// The digest of decideCells on the route before the decision core moved (expansion.js expansionDecide as
// one function): every response, statement, bind, stored row and audit row of the 32 cases.
const DECIDE_DIGEST = "14637722ea565f86ac257cfabba6336767b38542fad466f9f793c26f42816242";

test("W-RE2-1: /v1/expansion/decide answers the same bytes and SQL in every allowedActions cell, with RECS unset and on", async () => {
  const off = await decideCells(false);
  const on = await decideCells(true);
  assert.equal(off.length, STATUSES.length * BODIES.length + 2);
  assert.deepEqual(on, off);
  // Every cell the old route accepts writes its row and one audit row; refusals write nothing.
  const accepted = off.filter((c) => c.res.status === 200);
  assert.ok(accepted.length >= 6, String(accepted.length));
  for (const c of accepted) assert.equal(c.audit.length, 1, JSON.stringify(c.body));
  for (const c of off.filter((x) => x.res.status !== 200)) assert.ok(!c.sql.some(([s]) => /^\s*(UPDATE|INSERT)/i.test(s)), JSON.stringify(c.body));
  assert.ok(!off.some((c) => c.sql.some(([s]) => /recommendations|rec_touched_at|meta/.test(String(s)))), "no recommendation or meta statement");
  assert.equal(sha(JSON.stringify(off)), DECIDE_DIGEST);
});

// --- W-RE2-9 ---------------------------------------------------------------------------------------------
let rowid = 0;
function item(env, over = {}) {
  const n = ++rowid;
  const it = { ticker: T, source_key: "syn_a", title: `synthetic item ${n}`, nm_first_seen: ago(2 * HOUR), ...over };
  return Number(env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified, ingested_at, state,
      skip_reason, attempts, role, affects, excerpt, excerpt_status) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 1, ?, 'pending', NULL, 0, NULL, NULL, 'synthetic excerpt text', 'ok')`)
    .run(n, it.source_key, it.ticker, `https://example.com/c/${n}`, it.title, ago(3 * HOUR), it.nm_first_seen, it.nm_first_seen).lastInsertRowid);
}
function aux(env) {
  const n = ++rowid;
  return Number(env.DB.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, published, category, nm_first_seen,
      ingested_at, state, attempts, coverage_subject) VALUES (?, 'syn_b', 'synthco', 'Synthco', 'private', ?, ?, ?, NULL, ?, ?, 'pending', 0, 0)`)
    .run(n, `https://example.com/a/${n}`, `synthetic aux item ${n}`, ago(3 * HOUR), ago(2 * HOUR), ago(2 * HOUR)).lastInsertRowid);
}
async function gradeRun(on) {
  rowid = 0;
  return frozen(async () => {
    const env = recsEnv(on);
    addRec(env, "synthco widgets");
    addRec(env, "synthco parts");
    const ids = [item(env), item(env)];
    const auxIds = [aux(env)];
    const raw = env.DB;
    env.DB = recorded(raw);
    const out = {};
    const claim = await call(env, "POST", "/v1/queue/claim", { limit: 10, run_id: "run-rb", model: "m" }, "grader");
    out.claim = claim;
    const rel = (id) => [{ name: "Synthco Widgets LLC", type: "partner", evidence: id, about: "A synthetic parts maker." },
      { name: "Synthco Parts Inc.", type: "acquired", evidence: id }, { name: "https://example.com/not-a-name", type: "customer", evidence: id }];
    out.grades = await call(env, "POST", "/v1/grades", { claim_id: JSON.parse(claim.text).claim_id, run_id: "run-rb", model: "m",
      grades: ids.map((id, k) => ({ item_id: id, score: k ? 45 : 80, why: "synthetic order", read_source: true, confidence: 0.8, flags: ["reason:material"], relations: rel(id) })) }, "grader");
    const ac = await call(env, "POST", "/v1/aux/claim", { limit: 10, run_id: "run-rb-aux", model: "m" }, "grader");
    out.auxClaim = ac;
    out.auxGrades = await call(env, "POST", "/v1/aux/grades", { claim_id: JSON.parse(ac.text).claim_id, run_id: "run-rb-aux", model: "m",
      grades: [{ item_id: auxIds[0], entity: "Synthco", score: 75, band: "digest", event_type: "acquisition", why: "synthetic aux order",
        reads_through: [{ ticker: T, direction: "+" }], flags: ["reason:material"], confidence: 0.8, read_source: true, dup_of: null, covered_ticker: null, relations: rel(auxIds[0]) }] }, "grader");
    const recs = raw.rows("SELECT * FROM recommendations ORDER BY id");
    return { bodies: Object.fromEntries(Object.entries(out).map(([k, r]) => [k, `${r.status} ${norm(r.text)}`])), sql: norm(JSON.stringify(env.DB.log)), recs,
      cands: raw.rows("SELECT dedupe_key, status, relation FROM expansion_candidates ORDER BY id") };
  });
}

test("W-RE2-9: POST /v1/grades and /v1/aux/grades with relations: equal bytes, warnings and SQL with RECS unset and on, recommendation rows present", async () => {
  assert.ok(T && T2, "two plain covered tickers");
  const off = await gradeRun(false);
  const on = await gradeRun(true);
  assert.deepEqual(on.bodies, off.bodies);
  assert.equal(on.sql, off.sql);
  assert.deepEqual(on.recs, off.recs, "the grade routes never touch recommendations");
  assert.equal(off.recs.length, 2);
  assert.ok(off.cands.length >= 2, "the relations reached expansion_candidates as before");
  assert.match(off.bodies.grades, /^200 /);
  assert.match(off.bodies.grades, /warnings/, "a refused relation name gives its warning");
  assert.match(off.bodies.auxGrades, /^200 /);
  assert.ok(!/recommendations|feed_probes|sec_seed_done|brec_/.test(off.sql), "no recommendation statement on a grade route");
});
