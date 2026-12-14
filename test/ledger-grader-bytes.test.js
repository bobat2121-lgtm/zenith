// Grade ledger lane A (GL-A2): the grader routes answer the same bytes with the ledger hooks in place.
// GB-A0 holds the SHA-256 of each grader route's response (content-type, cache-control and body
// text), recorded on this PR's base commit before ledger.js existed; every later commit of the lane
// re-runs this file unchanged. The four rubric routes are compared with JSON built from
// rubric.generated.js. Synthetic rows only (example.com, syn_* sources and run ids); two covered
// tickers are picked from the bundled covered.json at run time and written as TST / TS2 before
// hashing, the whole covered list as "COVERED", and the bundle's rubric versions as r-VERSION /
// a-VERSION, so a rubric or coverage-list PR needs no re-record. Fixed clock (mock.timers, Date
// only) and a fixed crypto.randomUUID. Every request passes a ctx whose waitUntil is awaited, so
// the digests hold with the ledger recording.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { hookJsonImports, zenithDb, newsDb, TOKENS } from "./helpers/worker-env.js";
// GB-A1 to GB-A5 (added with ledger.js).
import { readFileSync, readdirSync } from "node:fs";
import { FakeD1 } from "./helpers/worker-env.js";

hookJsonImports();
const { default: worker } = await import("../worker/src/index.js");
const R = await import("../worker/src/rubric.generated.js");
const { default: COVERED } = await import("../worker/src/covered.json", { with: { type: "json" } });

// Two covered tickers written in plain letters (safe to replace on word boundaries); T has a sheet.
const PLAIN = COVERED.tickers.filter((t) => /^[A-Z]{3,5}$/.test(t));
const T = PLAIN.find((t) => R.COMPANIES[t]);
const T2 = PLAIN.find((t) => t !== T);
const NOW = Date.parse("2026-04-07T15:00:00.000Z");
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const ago = (ms) => new Date(NOW - ms).toISOString();
const sha = (s) => createHash("sha256").update(s).digest("hex");

function norm(text) {
  let s = text.split(JSON.stringify(COVERED.tickers)).join('"COVERED"');
  s = s.split(R.RUBRIC_VERSION).join("r-VERSION");
  if (R.AUX_RUBRIC_VERSION) s = s.split(R.AUX_RUBRIC_VERSION).join("a-VERSION");
  return s.replace(new RegExp(`\\b${T}\\b`, "g"), "TST").replace(new RegExp(`\\b${T2}\\b`, "g"), "TS2");
}

// A fixed clock and fixed UUIDs while fn runs.
async function frozen(fn) {
  let n = 0;
  mock.timers.enable({ apis: ["Date"], now: NOW });
  const uuid = mock.method(globalThis.crypto, "randomUUID", () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`);
  try { return await fn(); } finally { uuid.mock.restore(); mock.timers.reset(); }
}

const TOKEN = { admin: TOKENS.ADMIN_TOKEN, grader: TOKENS.GRADER_TOKEN, app: TOKENS.APP_TOKEN };
// One request. withCtx: a ctx whose waitUntil promises are awaited before the answer is returned.
async function call(env, method, path, body, { role = "grader", withCtx = true } = {}) {
  const init = { method, headers: { authorization: `Bearer ${TOKEN[role]}`, "content-type": "application/json" } };
  if (body !== undefined) init.body = JSON.stringify(body);
  const waits = [];
  const ctx = withCtx ? { waitUntil: (p) => { waits.push(p); } } : undefined;
  const r = await worker.fetch(new Request(`https://zenith.test${path}`, init), env, ctx);
  const out = { status: r.status, ct: r.headers.get("content-type"), cc: r.headers.get("cache-control"), text: await r.text() };
  await Promise.all(waits);
  return out;
}

// --- Synthetic rows --------------------------------------------------------------------------
let rowid = 0;
function item(env, over = {}) {
  const n = ++rowid;
  const it = { ticker: T, source_key: "syn_src_a", title: `Synthetic item ${n}`, published: ago(3 * HOUR), nm_first_seen: ago(2 * HOUR), state: "pending", ...over };
  return Number(env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified, ingested_at,
      state, skip_reason, attempts, role, affects, excerpt, excerpt_status) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 1, ?, ?, NULL, 0, NULL, NULL, ?, ?)`)
    .run(n, it.source_key, it.ticker, `https://example.com/syn/c/${n}`, it.title, it.published, it.nm_first_seen, it.nm_first_seen, it.state,
      it.excerpt ?? null, it.excerpt ? "ok" : null).lastInsertRowid);
}
function grade(env, itemId, over = {}) {
  const own = env.DB.rows("SELECT ticker FROM items WHERE id = ?", itemId)[0].ticker;
  const g = { ticker: own, score: 75, run_id: "syn_run_old", graded_at: ago(HOUR), ...over };
  const band = g.score == null ? "duplicate" : g.score >= 90 ? "lead" : g.score >= 70 ? "digest" : g.score >= 40 ? "borderline" : "reject";
  const id = Number(env.DB.db.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, flags, confidence, read_source, graded_at)
    VALUES (?, ?, ?, 'r-syn', 'syn-model', ?, ?, 'Synthetic why', '["reason:material"]', 0.8, 1, ?)`).run(itemId, g.ticker, g.run_id, g.score, band, g.graded_at).lastInsertRowid);
  if (g.ticker === own) env.DB.db.prepare("UPDATE items SET state = 'graded', grade_id = ? WHERE id = ?").run(id, itemId);
  return id;
}
function aux(env, over = {}) {
  const n = ++rowid;
  const it = { source_key: "syn_src_b", entity_key: "synthco", entity_name: "Synthco", title: `Synthetic aux item ${n}`, nm_first_seen: ago(2 * HOUR), state: "pending", ...over };
  return Number(env.DB.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, published, category, nm_first_seen,
      ingested_at, state, attempts, coverage_subject, excerpt, excerpt_status) VALUES (?, ?, ?, ?, 'private', ?, ?, ?, NULL, ?, ?, ?, 0, 0, ?, ?)`)
    .run(n, it.source_key, it.entity_key, it.entity_name, `https://example.com/syn/a/${n}`, it.title, ago(3 * HOUR), it.nm_first_seen, it.nm_first_seen, it.state,
      it.excerpt ?? null, it.excerpt ? "ok" : null).lastInsertRowid);
}
function auxGrade(env, itemId, score, band) {
  const id = Number(env.DB.db.prepare(`INSERT INTO aux_grades (item_id, run_id, entity, covered_ticker, score, band, why, reads_through, flags, confidence, read_source, graded_at)
    VALUES (?, 'syn_aux_old', 'Synthco', NULL, ?, ?, 'Synthetic aux why', '[]', '["reason:material"]', 0.8, 1, ?)`).run(itemId, score, band, ago(HOUR)).lastInsertRowid);
  env.DB.db.prepare("UPDATE aux_items SET state = 'graded', grade_id = ? WHERE id = ?").run(id, itemId);
  return id;
}
const label = (env, itemId, lbl, ticker, gradeId, at) => env.DB.db.prepare(
  "INSERT INTO feedback (item_id, label, ticker, grade_id, note, created_at) VALUES (?, ?, ?, ?, 'Synthetic note', ?)").run(itemId, lbl, ticker, gradeId, at);
const auxLabel = (env, itemId, lbl, gradeId, at) => env.DB.db.prepare(
  "INSERT INTO aux_feedback (item_id, label, grade_id, note, created_at) VALUES (?, ?, ?, 'Synthetic note', ?)").run(itemId, lbl, gradeId, at);

// --- Scenarios ---------------------------------------------------------------------------------
// The grader's read routes: labels of several kinds, a cross-ticker grade, aux labels, a run.
async function reads(env, opts) {
  const out = {};
  const a = item(env, { nm_first_seen: ago(6 * HOUR) }); const ga = grade(env, a, { score: 42 });
  const b = item(env, { nm_first_seen: ago(5 * HOUR) }); const gb = grade(env, b, { score: 88 });
  const c = item(env, { nm_first_seen: ago(4 * HOUR) }); const gc = grade(env, c, { score: 93, run_id: "syn_run_x" });
  const gc2 = grade(env, c, { ticker: T2, score: 71, run_id: "syn_run_x" });
  const d = item(env, { nm_first_seen: ago(3 * DAY) }); const gd = grade(env, d, { score: 58 });
  item(env, { nm_first_seen: ago(HOUR) });
  label(env, a, "medium", T, ga, ago(55 * MIN));
  label(env, b, "high", T, gb, ago(45 * MIN));
  label(env, c, "noise", T2, gc2, ago(35 * MIN));
  label(env, d, "too_low", T, gd, ago(25 * MIN));
  label(env, d, "low", T, gd, ago(15 * MIN));
  label(env, c, "too_high", T, gc, ago(5 * MIN));
  const x = aux(env, { nm_first_seen: ago(6 * HOUR) }); const gx = auxGrade(env, x, 44, "borderline");
  const y = aux(env, { nm_first_seen: ago(5 * HOUR) }); const gy = auxGrade(env, y, 82, "digest");
  aux(env, { nm_first_seen: ago(HOUR) });
  auxLabel(env, x, "medium", gx, ago(30 * MIN));
  auxLabel(env, y, "noise", gy, ago(20 * MIN));
  env.DB.db.prepare("INSERT INTO runs (id, started_at, last_seen_at, claimed, graded) VALUES ('syn_run_x', ?, ?, 3, 2)").run(ago(2 * HOUR), ago(HOUR));
  env.DB.db.prepare("INSERT INTO meta (key, value) VALUES ('last_ingest_at', ?)").run(ago(5 * MIN));
  for (const p of ["/v1/labels", `/v1/labels?since=${encodeURIComponent(ago(40 * MIN))}&limit=2`, `/v1/recent?ticker=${T}`,
    `/v1/recent?ticker=${T}&days=1&limit=2`, "/v1/recent", "/v1/aux/recent", "/v1/aux/recent?entity=Synthco&days=1", "/v1/aux/recent?entity=-",
    "/v1/aux/labels", "/v1/aux/labels?days=1&limit=1", "/v1/stats"]) {
    out[`GET ${p.replace(T, "TST")}`] = await call(env, "GET", p, undefined, opts);
  }
  return out;
}

const cg = (id, over = {}) => ({ item_id: id, score: 80, why: "Synthetic reason", read_source: true, confidence: 0.8, flags: ["reason:material"], ...over });
const ag = (id, over = {}) => ({ item_id: id, entity: "Synthco", score: 75, band: "digest", event_type: "contract", why: "Synthetic aux reason",
  reads_through: [], flags: ["reason:material"], confidence: 0.8, read_source: true, dup_of: null, covered_ticker: null, ...over });

// Claim and submit in both pipelines (accepted, cross-ticker, rejected, already accepted, a 400, an
// admin grade with no claim), then the headline pass on what they graded.
async function writes(env, opts) {
  const out = {};
  const ids = [
    item(env, { nm_first_seen: ago(3 * HOUR), excerpt: "Synthetic excerpt text, with a line separator and café text." }),
    item(env, { nm_first_seen: ago(2 * HOUR), excerpt: "Synthetic excerpt text, with a line separator and café text." }),
    item(env, { nm_first_seen: ago(HOUR) }),
  ];
  const spare = item(env, { nm_first_seen: ago(5 * DAY), state: "skipped" });
  const auxIds = [aux(env, { nm_first_seen: ago(3 * HOUR), excerpt: "Synthetic aux excerpt." }), aux(env, { nm_first_seen: ago(2 * HOUR) })];
  const claim = await call(env, "POST", "/v1/queue/claim", { limit: 10, run_id: "syn_run_gb", model: "syn-model", rubric_version: "r-syn-asserted" }, opts);
  out["POST /v1/queue/claim"] = claim;
  const cid = JSON.parse(claim.text).claim_id;
  const file = { claim_id: cid, run_id: "syn_run_gb", model: "syn-model", grades: [
    cg(ids[0], { headline: "Synthetic headline for the first card", tag: "News" }),
    cg(`${ids[0]}#${T2}`, { score: 72, flags: ["reason:material", `also:${T2}`] }),
    cg(ids[1], { score: 45 }), cg(ids[2], { score: 150 }), cg(spare)] };
  out["POST /v1/grades"] = await call(env, "POST", "/v1/grades", file, opts);
  out["POST /v1/grades (resubmitted)"] = await call(env, "POST", "/v1/grades", file, opts);
  out["POST /v1/grades (400)"] = await call(env, "POST", "/v1/grades", { run_id: "syn_run_gb", grades: [cg(ids[2])] }, opts);
  out["POST /v1/grades (400 not an array)"] = await call(env, "POST", "/v1/grades", { claim_id: cid, grades: "none" }, opts);
  out["POST /v1/grades (admin)"] = await call(env, "POST", "/v1/grades", { grades: [cg(ids[2], { score: 61 }), cg(spare, { score: 33, why: "" })] },
    { ...opts, role: "admin" });
  const ac = await call(env, "POST", "/v1/aux/claim", { limit: 10, run_id: "syn_run_gb_aux", model: "syn-model" }, opts);
  out["POST /v1/aux/claim"] = ac;
  const acid = JSON.parse(ac.text).claim_id;
  const auxFile = { claim_id: acid, run_id: "syn_run_gb_aux", model: "syn-model", rubric_version: "a-syn-asserted",
    grades: [ag(auxIds[0], { headline: "Synthetic aux headline for one card", tag: "News" }), ag(auxIds[1], { score: 30, band: "reject", flags: ["reason:noise"] })] };
  out["POST /v1/aux/grades"] = await call(env, "POST", "/v1/aux/grades", auxFile, opts);
  out["POST /v1/aux/grades (resubmitted)"] = await call(env, "POST", "/v1/aux/grades", auxFile, opts);
  out["POST /v1/aux/grades (400)"] = await call(env, "POST", "/v1/aux/grades", { claim_id: acid, grades: [ag(auxIds[1])] }, opts);
  const hc = await call(env, "POST", "/v1/headlines/claim", { limit: 10 }, opts);
  out["POST /v1/headlines/claim"] = hc;
  const h = JSON.parse(hc.text);
  out["POST /v1/headlines"] = await call(env, "POST", "/v1/headlines", { claim_id: h.claim_id,
    headlines: (h.items || []).map((x, k) => ({ kind: x.kind, item_id: x.item_id, headline: `Synthetic headline number ${k + 1} for this card`, tag: "News" })) }, opts);
  return out;
}

// The golden-set replay: one armed baseline, an idle run, two golden rows.
async function replay(env, opts) {
  const out = {};
  const golden = env.DB.db.prepare(`INSERT INTO golden_items (code, class, basis, ticker, source_key, role, affects, title, url, published, first_seen,
      first_seen_rule, excerpt, excerpt_status, admit, expect, ref, note, active, added_at) VALUES (?, 'anchor', 'rule', ?, 'syn_src_g', NULL, NULL, ?, ?, ?, ?,
      'published_plus_1h', 'Synthetic golden excerpt', 'ok', NULL, ?, NULL, 'Synthetic note', 1, ?)`);
  const g1 = Number(golden.run("SYN1", T, "Synthetic golden 1", "https://example.com/syn/g/1", "2026-02-02T00:00:00Z", "2026-02-02T01:00:00Z",
    JSON.stringify({ [T]: [40, 60] }), ago(DAY)).lastInsertRowid);
  const g2 = Number(golden.run("SYN2", T, "Synthetic golden 2", "https://example.com/syn/g/2", "2026-02-03T00:00:00Z", "2026-02-03T01:00:00Z",
    JSON.stringify({ [T]: [70, 90] }), ago(DAY)).lastInsertRowid);
  env.DB.db.prepare("INSERT INTO runs (id, started_at, last_seen_at, claimed) VALUES ('syn_run_idle', ?, ?, 0)").run(ago(MIN), ago(MIN));
  const armed = await call(env, "POST", "/v1/admin/replay", { action: "arm", kind: "baseline" }, { ...opts, role: "admin" });
  assert.equal(armed.status, 200, armed.text);
  const rc = await call(env, "POST", "/v1/replay/claim", { limit: 10, run_id: "syn_run_idle", local: { live: R.RUBRIC_VERSION } }, opts);
  out["POST /v1/replay/claim"] = rc;
  const c = JSON.parse(rc.text);
  const gr = (id, score) => ({ item_id: id, score, why: "Synthetic", read_source: true, confidence: 0.7, flags: ["reason:material"] });
  out["POST /v1/replay/grades"] = await call(env, "POST", "/v1/replay/grades", { claim_id: c.claim_id, run_id: "syn_run_idle", rubric_version: c.rubric_version,
    model: "syn-model", grades: [gr(g1, 50), gr(g2, 95)] }, opts);
  return out;
}

const newEnv = (extra = {}) => ({ DB: zenithDb(), NEWS: newsDb(), ...TOKENS, ...extra });
// Every scenario on a fresh database; the raw answers by route.
async function answers({ env: extra = {}, db, ...opts } = {}) {
  rowid = 0;
  return frozen(async () => {
    const all = {};
    for (const s of [reads, writes, replay]) Object.assign(all, await s(newEnv(db ? { DB: db(), ...extra } : extra), opts));
    return all;
  });
}
const digest = (r) => `${r.status} ${sha(`${r.ct}\n${r.cc}\n${norm(r.text)}`)}`;
const digests = async (o) => Object.fromEntries(Object.entries(await answers(o)).map(([k, r]) => [k, digest(r)]));

// Recorded on this PR's base commit (ledger.js absent), every request with a ctx.
const GB_A0 = {
  "GET /v1/labels": "200 d4bef5285a6bf865b8285f389720393815062c297871cf90c15f99f9658644fc",
  "GET /v1/labels?since=2026-04-07T14%3A20%3A00.000Z&limit=2": "200 0b5f57dc9ed9d8e690bb9ccc485315b8684dc385fcc377af694a35a8780be664",
  "GET /v1/recent?ticker=TST": "200 17e21e3212ec918f7e3c68bd495badf5b61faa78fc6e23b517ef28b455ade358",
  "GET /v1/recent?ticker=TST&days=1&limit=2": "200 2acc8a37bf4254943c6027695f4ea1776a5063a867bddef8338cb8d75589b5ec",
  "GET /v1/recent": "400 f0c814f78b4beaded878a1a6d6dcb5182ad0b6b2ecb26e8e8e4ea150e1b46e7e",
  "GET /v1/aux/recent": "200 db0de5ae223ac7357d24c84754dec65f32de0cc15e3dc95340dfacb584eef4f0",
  "GET /v1/aux/recent?entity=Synthco&days=1": "200 71e8a5e361bbbf414b75055f8233183b15009cf89a558300ecefbb078dbecee2",
  "GET /v1/aux/recent?entity=-": "200 db0de5ae223ac7357d24c84754dec65f32de0cc15e3dc95340dfacb584eef4f0",
  "GET /v1/aux/labels": "200 c6c957176598dbc745df41d6e7490a014718dcc2d1031ac4ffa674ddc4260627",
  "GET /v1/aux/labels?days=1&limit=1": "200 2db03667773e40bab94e281fcf210bb0668ead23e3ba31fe19b643d966964289",
  "GET /v1/stats": "200 83f608c9230af0582cfdb94bbb224e2f10a290acb947505e721ad495c07515cb",
  "POST /v1/queue/claim": "200 b433bda7e6747a07af5247aa3e330994b9df2c9b528509fcc0534a77bf72d6d4",
  "POST /v1/grades": "200 90b9b328a4451753fe3a35f3fee32ab4a55422a264ebbba3298af1af2fb2f215",
  "POST /v1/grades (resubmitted)": "200 ddcb17e96cf849b62879a1517ce0e6cc09604d70d8bad8ff253a8b913f29af03",
  "POST /v1/grades (400)": "400 e4fc2e837c47afb82391f1b645d43c65a6972da5f1ee91cfa6455f43de871f3a",
  "POST /v1/grades (400 not an array)": "400 27886c3381810576fdf8031366f80bda01e51827629f8d3b8056440093e19468",
  "POST /v1/grades (admin)": "200 efd901e7235fe8af9137f7f900c183806755fd7e6ea4929c2c240b15686bb06e",
  "POST /v1/aux/claim": "200 280d6a5477c33c16fbf8c40f74be1d0228592b135bddad592dfbda698f42a767",
  "POST /v1/aux/grades": "200 7875997999681df600d18d2aed60c3e21c4647a33b69376d50ffbb266c0ebb81",
  "POST /v1/aux/grades (resubmitted)": "200 c09a9fc6849e7ddd08578f558fb7c1547c7fcef1a570395b9b56d4d03ea0c161",
  "POST /v1/aux/grades (400)": "400 9a362216372be1ae178479d609702f8a66ec075c85a67217fa16162127801a04",
  "POST /v1/headlines/claim": "200 6807b2b515840d54278ecbf4c918761113f125bda9bbbc7e1fcf986557227d14",
  "POST /v1/headlines": "200 c2b29fc64242f340b7681a17859e3a3e7ca7ff43c3aaf5f705e060ce2fbe498e",
  "POST /v1/replay/claim": "200 bd9839a8d61e887f68849381f4c5f1c1b43503f5a321858306bed7fc1103eb8f",
  "POST /v1/replay/grades": "200 adaf95e825b6924d887dd1f8e4cea0ca7cd7ae76da63ecb4aa8fd7578c3d8afb",
};

// The four rubric routes (and a ticker with no sheet), as the bundle says they answer.
function rubricWant() {
  return {
    "/v1/rubric": [200, { rubric_version: R.RUBRIC_VERSION, core: R.CORE, tickers: Object.keys(R.COMPANIES).sort(), has_peers: Boolean(R.PEERS) }],
    [`/v1/rubric/${T}`]: [200, { rubric_version: R.RUBRIC_VERSION, ticker: T, sheet: R.COMPANIES[T] }],
    "/v1/rubric/peers": R.PEERS ? [200, { rubric_version: R.RUBRIC_VERSION, peers: R.PEERS }] : [404, { error: "no peer notes" }],
    "/v1/rubric/aux": R.AUX_RUBRIC ? [200, { rubric_version: R.AUX_RUBRIC_VERSION, aux: R.AUX_RUBRIC }] : [503, { error: "aux rubric not built" }],
    "/v1/rubric/SYNQ": [404, { error: "no sheet for SYNQ" }],
  };
}

test("GB-A0: every grader route answers the bytes recorded on the base commit (ledger recording, ctx given)", async () => {
  assert.ok(T && T2, "two plain covered tickers");
  assert.ok(!COVERED.tickers.includes("SYNQ"), "the no-sheet probe is not a covered ticker");
  const got = await digests();
  if (process.env.GB_A_RECORD) console.log(JSON.stringify(got, null, 1));
  assert.deepEqual(Object.keys(got).sort(), Object.keys(GB_A0).sort(), "the same routes");
  for (const [route, want] of Object.entries(GB_A0)) assert.equal(got[route], want, route);
});

test("GB-A0: the four rubric routes equal JSON built from rubric.generated.js (ctx given)", async () => {
  await frozen(async () => {
    const env = newEnv();
    for (const [p, [status, body]] of Object.entries(rubricWant())) {
      const r = await call(env, "GET", p);
      assert.equal(r.status, status, p);
      assert.equal(r.text, JSON.stringify(body), p);
      assert.equal(r.ct, "application/json; charset=utf-8", p);
      assert.equal(r.cc, "no-store", p);
    }
  });
});

// --- GB-A1 to GB-A5: the ledger on, the ledger off and no ctx answer the same -------------------
const MIGRATIONS = new URL("../worker/migrations/", import.meta.url);
const LEDGER_FILES = ["0030_grade_ledger.sql", readdirSync(MIGRATIONS).find((f) => /^\d{4}_ledger_evidence_seal\.sql$/.test(f))];
const LEDGER_RE = /\b(ledger_texts|rule_manifests|claim_inputs|grade_stamps|grade_events|grade_submissions|run_facts|grader_reads|ledger_checks)\b/;
// A database from every migration file except the two ledger files: the ledger tables are missing.
function dbWithoutLedger() {
  const d1 = new FakeD1();
  for (const f of readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql") && !LEDGER_FILES.includes(f)).sort()) d1.exec(readFileSync(new URL(f, MIGRATIONS), "utf8"));
  return d1;
}
// A D1 wrapper that lists every SQL text prepared through it.
function recording(db) {
  const seen = [];
  return new Proxy(db, {
    get(t, k) {
      if (k === "seen") return seen;
      if (k === "prepare") return (sql) => { seen.push(sql); return t.prepare(sql); };
      const v = t[k];
      return typeof v === "function" ? v.bind(t) : v;
    },
  });
}
const full = (r) => `${r.status}\n${r.ct}\n${r.cc}\n${r.text}`;
async function quietly(fn) {
  const warn = mock.method(console, "warn", () => {});
  try { return await fn(); } finally { warn.mock.restore(); }
}
const ledgerRows = (dbs) => dbs.reduce((n, d) => n + ["claim_inputs", "grade_stamps", "grader_reads", "grade_submissions"]
  .reduce((m, t) => m + d.rows(`SELECT COUNT(*) AS n FROM ${t}`)[0].n, 0), 0);

test("GB-A1: ledger on with a ctx, LEDGER_RECORD=off and no ctx give every grader route the same status, headers and body", async () => {
  const dbs = [];
  const on = await answers({ db: () => { const d = zenithDb(); dbs.push(d); return d; } });
  const off = await answers({ env: { LEDGER_RECORD: "off" } });
  const none = await answers({ withCtx: false });
  assert.deepEqual(Object.keys(on).sort(), Object.keys(GB_A0).sort());
  for (const k of Object.keys(on)) {
    assert.equal(full(off[k]), full(on[k]), `${k}: off`);
    assert.equal(full(none[k]), full(on[k]), `${k}: no ctx`);
    assert.equal(digest(on[k]), GB_A0[k], `${k}: the base digest`);
  }
  assert.ok(ledgerRows(dbs) > 0, "the ledger recorded in the first environment");
  // The rubric routes, in the three environments.
  await frozen(async () => {
    for (const p of Object.keys(rubricWant())) {
      const a = await call(newEnv(), "GET", p);
      assert.equal(full(await call(newEnv({ LEDGER_RECORD: "off" }), "GET", p)), full(a), p);
      assert.equal(full(await call(newEnv(), "GET", p, undefined, { withCtx: false })), full(a), p);
    }
  });
});

test("GB-A2: with the ledger tables missing the three environments still answer the base bytes", async () => {
  await quietly(async () => {
    const on = await answers({ db: dbWithoutLedger });
    const off = await answers({ db: dbWithoutLedger, env: { LEDGER_RECORD: "off" } });
    const none = await answers({ db: dbWithoutLedger, withCtx: false });
    for (const k of Object.keys(GB_A0)) {
      assert.equal(digest(on[k]), GB_A0[k], k);
      assert.equal(full(off[k]), full(on[k]), k);
      assert.equal(full(none[k]), full(on[k]), k);
    }
    for (const [p, [status, body]] of Object.entries(rubricWant())) {
      const r = await call(newEnv({ DB: dbWithoutLedger() }), "GET", p);
      assert.deepEqual([r.status, r.text], [status, JSON.stringify(body)], p);
    }
  });
});

test("GB-A3: with no ctx a claim and a submit prepare no statement naming a ledger table; with one, the handlers' own statements are the same list", async () => {
  const flow = async (withCtx) => frozen(async () => {
    rowid = 0;
    const env = newEnv();
    const db = recording(env.DB);
    env.DB = db;
    const ids = [item(env, { excerpt: "Synthetic excerpt text." }), item(env)];
    const ax = aux(env);
    const c = await call(env, "POST", "/v1/queue/claim", { limit: 10, run_id: "syn_run_gb3" }, { withCtx });
    const cid = JSON.parse(c.text).claim_id;
    await call(env, "POST", "/v1/grades", { claim_id: cid, run_id: "syn_run_gb3", grades: [cg(ids[0]), cg(ids[1], { score: 150 })] }, { withCtx });
    const a = await call(env, "POST", "/v1/aux/claim", { limit: 10, run_id: "syn_run_gb3_aux" }, { withCtx });
    await call(env, "POST", "/v1/aux/grades", { claim_id: JSON.parse(a.text).claim_id, run_id: "syn_run_gb3_aux", grades: [ag(ax)] }, { withCtx });
    return db.seen;
  });
  const plain = await flow(false);
  assert.ok(plain.length > 0);
  assert.deepEqual(plain.filter((s) => LEDGER_RE.test(s)), []);
  const withLedger = await flow(true);
  assert.ok(withLedger.some((s) => LEDGER_RE.test(s)), "the ledger wrote with a ctx");
  assert.deepEqual(withLedger.filter((s) => !LEDGER_RE.test(s)), plain);
});

test("GB-A4: the replay and headline cases, the grader handlers, replay.js, auxiliary.js and headlines.js hold no ledger code", () => {
  const read = (f) => readFileSync(new URL(`../worker/src/${f}`, import.meta.url), "utf8");
  const index = read("index.js");
  const lines = index.split("\n");
  for (const route of ["POST /v1/replay/claim", "POST /v1/replay/grades", "GET /v1/replay", "POST /v1/admin/replay", "POST /v1/admin/golden",
    "POST /v1/headlines/claim", "POST /v1/headlines"]) {
    const hit = lines.filter((l) => l.includes(`case "${route}":`));
    assert.equal(hit.length, 1, route);
    assert.doesNotMatch(hit[0], /ledger/i, route);
  }
  // The grader handlers themselves are not edited: no ledger name inside their bodies.
  for (const fn of ["claim", "submitGrades", "labels", "recent", "stats", "rubric"]) {
    const m = new RegExp(`\\n(?:async )?function ${fn}\\(([\\s\\S]*?)\\n}\\n`).exec(index);
    assert.ok(m, fn);
    assert.doesNotMatch(m[1], /ledger/i, fn);
  }
  for (const f of ["replay.js", "auxiliary.js", "headlines.js"]) assert.doesNotMatch(read(f), /ledger/i, f);
});

test("GB-A5: an admin submit: the ledger clone and the audit clone both work, the body equals the no-ledger body, one grade_override row", async () => {
  await frozen(async () => {
    const run = async (withCtx, pipeline) => {
      rowid = 0;
      const env = newEnv();
      let body;
      if (pipeline === "aux") { const a = aux(env), b = aux(env); body = { run_id: "syn_run_admin", grades: [ag(a), ag(b, { score: 30 })] }; }
      else { const a = item(env), b = item(env); body = { grades: [cg(a), cg(b, { score: 150 })] }; }
      const r = await call(env, "POST", pipeline === "aux" ? "/v1/aux/grades" : "/v1/grades", body, { role: "admin", withCtx });
      return { env, r };
    };
    const audit = (env) => env.DB.rows("SELECT action, target_kind, after_json FROM audit_log WHERE action = 'grade_override'").map((x) => ({ ...x }));
    for (const pipeline of ["coverage", "aux"]) {
      const led = await run(true, pipeline), plain = await run(false, pipeline);
      assert.equal(full(led.r), full(plain.r), pipeline);
      assert.equal(JSON.parse(led.r.text).accepted, 1, pipeline);
      assert.equal(audit(led.env).length, 1, pipeline);
      assert.deepEqual(audit(led.env), audit(plain.env), pipeline);
      assert.equal(led.env.DB.rows("SELECT COUNT(*) AS n FROM grade_stamps WHERE via = 'admin'")[0].n, 1, pipeline);
      assert.equal(led.env.DB.rows("SELECT COUNT(*) AS n FROM grade_submissions WHERE outcome = 'rejected'")[0].n, 1, pipeline);
      assert.equal(plain.env.DB.rows("SELECT COUNT(*) AS n FROM grade_stamps")[0].n, 0, pipeline);
    }
  });
});
