// Grade ledger lane B (GL-B2), GB-B1: the grader routes answer the same bytes after lane B's edits.
// The digests in test/fixtures/grader-bytes.json were recorded on this lane's base commit, before
// item-record.js existed (GB_RECORD=1 rewrites the file); every later commit of the lane re-runs this
// file unchanged. Each digest is the status plus the SHA-256 of the response's content-type,
// cache-control and body text. The four rubric routes are compared with JSON built from
// rubric.generated.js, so they hold no stored digest. Synthetic rows only (example.com, syn_*
// sources and run ids). Before hashing, two covered tickers picked from the bundled covered.json at
// run time are written TST / TS2, the whole covered list "COVERED", and the bundle's rubric versions
// r-VERSION / a-VERSION, so a rubric or coverage-list PR does not have to re-record. Fixed clock
// (mock.timers, Date only) and a fixed crypto.randomUUID. Every request passes a ctx whose
// waitUntil promises are awaited before the next request. This lane's own file: no shared helper.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { hookJsonImports, zenithDb, newsDb, TOKENS } from "./helpers/worker-env.js";

hookJsonImports();
const { default: worker } = await import("../worker/src/index.js");
const R = await import("../worker/src/rubric.generated.js");
const { default: COVERED } = await import("../worker/src/covered.json", { with: { type: "json" } });

const FIXTURE = new URL("./fixtures/grader-bytes.json", import.meta.url);
// Two covered tickers in plain letters (safe to replace on word boundaries); T has a sheet.
const PLAIN = COVERED.tickers.filter((t) => /^[A-Z]{3,5}$/.test(t));
const T = PLAIN.find((t) => R.COMPANIES[t]);
const T2 = PLAIN.find((t) => t !== T);
const NOW = Date.parse("2026-05-12T14:30:00.000Z");
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const ago = (ms) => new Date(NOW - ms).toISOString();
const sha = (s) => createHash("sha256").update(s).digest("hex");

function normalize(text) {
  let s = text.split(JSON.stringify(COVERED.tickers)).join('"COVERED"');
  s = s.split(R.RUBRIC_VERSION).join("r-VERSION");
  if (R.AUX_RUBRIC_VERSION) s = s.split(R.AUX_RUBRIC_VERSION).join("a-VERSION");
  return s.replace(new RegExp(`\\b${T}\\b`, "g"), "TST").replace(new RegExp(`\\b${T2}\\b`, "g"), "TS2");
}

async function fixedClock(fn) {
  let n = 0;
  mock.timers.enable({ apis: ["Date"], now: NOW });
  const uuid = mock.method(globalThis.crypto, "randomUUID", () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`);
  try { return await fn(); } finally { uuid.mock.restore(); mock.timers.reset(); }
}

const BEARER = { admin: TOKENS.ADMIN_TOKEN, grader: TOKENS.GRADER_TOKEN, app: TOKENS.APP_TOKEN };
async function send(env, method, path, body, role = "grader") {
  const init = { method, headers: { authorization: `Bearer ${BEARER[role]}`, "content-type": "application/json" } };
  if (body !== undefined) init.body = JSON.stringify(body);
  const pending = [];
  const r = await worker.fetch(new Request(`https://zenith.test${path}`, init), env, { waitUntil: (p) => { pending.push(p); } });
  const out = { status: r.status, ct: r.headers.get("content-type"), cc: r.headers.get("cache-control"), text: await r.text() };
  await Promise.all(pending);
  return out;
}

// --- Synthetic rows ------------------------------------------------------------------------------
let seq = 0;
function coverageItem(env, over = {}) {
  const n = ++seq;
  const it = { ticker: T, source_key: "syn_src_cov", title: `Synthetic coverage item ${n}`, published: ago(4 * HOUR), seen: ago(3 * HOUR),
    state: "pending", excerpt: null, ...over };
  return Number(env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified,
      ingested_at, state, skip_reason, attempts, role, affects, excerpt, excerpt_status) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 1, ?, ?, NULL, 0, NULL, NULL, ?, ?)`)
    .run(500 + n, it.source_key, it.ticker, `https://example.com/syn/cov/${n}`, it.title, it.published, it.seen, it.seen, it.state,
      it.excerpt, it.excerpt ? "ok" : null).lastInsertRowid);
}
function coverageGrade(env, itemId, over = {}) {
  const own = env.DB.rows("SELECT ticker FROM items WHERE id = ?", itemId)[0].ticker;
  const g = { ticker: own, score: 72, run_id: "syn_run_prev", at: ago(2 * HOUR), dup_of: null, ...over };
  const band = g.score == null ? "duplicate" : g.score >= 90 ? "lead" : g.score >= 70 ? "digest" : g.score >= 40 ? "borderline" : "reject";
  const id = Number(env.DB.db.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, flags, confidence,
      read_source, dup_of, graded_at) VALUES (?, ?, ?, 'r-syn', 'syn-model', ?, ?, 'Synthetic why text', '["reason:material"]', 0.75, 1, ?, ?)`)
    .run(itemId, g.ticker, g.run_id, g.score, band, g.dup_of, g.at).lastInsertRowid);
  if (g.ticker === own) env.DB.db.prepare("UPDATE items SET state = 'graded', grade_id = ? WHERE id = ?").run(id, itemId);
  return id;
}
function auxItem(env, over = {}) {
  const n = ++seq;
  const it = { source_key: "syn_src_aux", entity_key: "synthwing", entity_name: "Synthwing", title: `Synthetic aux item ${n}`, seen: ago(3 * HOUR),
    state: "pending", excerpt: null, ...over };
  return Number(env.DB.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, published, category,
      nm_first_seen, ingested_at, state, attempts, coverage_subject, excerpt, excerpt_status) VALUES (?, ?, ?, ?, 'private', ?, ?, ?, NULL, ?, ?, ?, 0, 0, ?, ?)`)
    .run(900 + n, it.source_key, it.entity_key, it.entity_name, `https://example.com/syn/aux/${n}`, it.title, ago(4 * HOUR), it.seen, it.seen,
      it.state, it.excerpt, it.excerpt ? "ok" : null).lastInsertRowid);
}
function auxGrade(env, itemId, score, band) {
  const id = Number(env.DB.db.prepare(`INSERT INTO aux_grades (item_id, run_id, entity, covered_ticker, score, band, why, reads_through, flags,
      confidence, read_source, graded_at) VALUES (?, 'syn_aux_prev', 'Synthwing', NULL, ?, ?, 'Synthetic aux why', '[]', '["reason:material"]', 0.7, 1, ?)`)
    .run(itemId, score, band, ago(2 * HOUR)).lastInsertRowid);
  env.DB.db.prepare("UPDATE aux_items SET state = 'graded', grade_id = ? WHERE id = ?").run(id, itemId);
  return id;
}
const coverageLabel = (env, itemId, label, ticker, gradeId, at) => env.DB.db.prepare(
  "INSERT INTO feedback (item_id, label, ticker, grade_id, note, created_at) VALUES (?, ?, ?, ?, 'Synthetic label note', ?)").run(itemId, label, ticker, gradeId, at);
const auxLabel = (env, itemId, label, gradeId, at) => env.DB.db.prepare(
  "INSERT INTO aux_feedback (item_id, label, grade_id, note, created_at) VALUES (?, ?, ?, 'Synthetic label note', ?)").run(itemId, label, gradeId, at);

// --- Scenarios -----------------------------------------------------------------------------------
// Read routes: labels (a corrected one, a cross-ticker one), recent, aux recent and labels, stats,
// and the replay claim with no replay armed.
async function readRoutes(env) {
  const out = {};
  const a = coverageItem(env, { seen: ago(7 * HOUR) }); const ga = coverageGrade(env, a, { score: 44 });
  const b = coverageItem(env, { seen: ago(6 * HOUR) }); const gb = coverageGrade(env, b, { score: 86 });
  const c = coverageItem(env, { seen: ago(5 * HOUR) }); const gc = coverageGrade(env, c, { score: 91, run_id: "syn_run_c" });
  const gc2 = coverageGrade(env, c, { ticker: T2, score: 70, run_id: "syn_run_c" });
  const d = coverageItem(env, { seen: ago(2 * DAY) }); coverageGrade(env, d, { score: null, dup_of: String(b) });
  const e = coverageItem(env, { seen: ago(4 * DAY) }); const ge = coverageGrade(env, e, { score: 55 });
  coverageItem(env, { seen: ago(HOUR) });
  coverageLabel(env, a, "medium", T, ga, ago(50 * MIN));
  coverageLabel(env, b, "high", T, gb, ago(40 * MIN));
  coverageLabel(env, c, "noise", T2, gc2, ago(30 * MIN));
  coverageLabel(env, e, "too_low", T, ge, ago(20 * MIN));
  coverageLabel(env, e, "low", T, ge, ago(10 * MIN));
  coverageLabel(env, c, "too_high", T, gc, ago(4 * MIN));
  const x = auxItem(env, { seen: ago(7 * HOUR) }); const gx = auxGrade(env, x, 47, "borderline");
  const y = auxItem(env, { seen: ago(6 * HOUR) }); const gy = auxGrade(env, y, 83, "digest");
  auxItem(env, { seen: ago(HOUR) });
  auxLabel(env, x, "medium", gx, ago(25 * MIN));
  auxLabel(env, y, "noise", gy, ago(15 * MIN));
  env.DB.db.prepare("INSERT INTO runs (id, started_at, last_seen_at, claimed, graded) VALUES ('syn_run_c', ?, ?, 4, 3)").run(ago(3 * HOUR), ago(2 * HOUR));
  env.DB.db.prepare("INSERT INTO meta (key, value) VALUES ('last_ingest_at', ?)").run(ago(4 * MIN));
  for (const p of ["/v1/labels", `/v1/labels?since=${encodeURIComponent(ago(35 * MIN))}&limit=2`, `/v1/recent?ticker=${T}`,
    `/v1/recent?ticker=${T}&days=1&limit=2`, "/v1/recent", "/v1/aux/recent", "/v1/aux/recent?entity=Synthwing&days=1",
    "/v1/aux/labels", "/v1/aux/labels?days=1&limit=1", "/v1/stats"]) {
    out[`GET ${p.replace(T, "TST")}`] = await send(env, "GET", p);
  }
  out["POST /v1/replay/claim (none armed)"] = await send(env, "POST", "/v1/replay/claim", { limit: 5, run_id: "syn_run_idle_none" });
  return out;
}

const coverageFileGrade = (id, over = {}) => ({ item_id: id, score: 78, why: "Synthetic reason", read_source: true, confidence: 0.8,
  flags: ["reason:material"], ...over });
const auxFileGrade = (id, over = {}) => ({ item_id: id, entity: "Synthwing", score: 74, band: "digest", event_type: "contract",
  why: "Synthetic aux reason", reads_through: [], flags: ["reason:material"], confidence: 0.8, read_source: true, dup_of: null, covered_ticker: null, ...over });

// Claim and submit in both pipelines (accepted, cross-ticker, rejected, resubmitted, a 400, an admin
// grade with no claim), then the headline pass over what they graded.
async function writeRoutes(env) {
  const out = {};
  const ids = [
    coverageItem(env, { seen: ago(3 * HOUR), excerpt: "Synthetic excerpt text for the first card, with an accent: café." }),
    coverageItem(env, { seen: ago(2 * HOUR), excerpt: "Synthetic excerpt text for the second card." }),
    coverageItem(env, { seen: ago(HOUR) }),
  ];
  const skipped = coverageItem(env, { seen: ago(6 * DAY), state: "skipped" });
  const auxIds = [auxItem(env, { seen: ago(3 * HOUR), excerpt: "Synthetic aux excerpt." }), auxItem(env, { seen: ago(2 * HOUR) })];
  const claim = await send(env, "POST", "/v1/queue/claim", { limit: 10, run_id: "syn_run_b2", model: "syn-model", rubric_version: "r-syn-given" });
  out["POST /v1/queue/claim"] = claim;
  const cid = JSON.parse(claim.text).claim_id;
  const file = { claim_id: cid, run_id: "syn_run_b2", model: "syn-model", grades: [
    coverageFileGrade(ids[0], { headline: "Synthetic headline for the first card", tag: "News" }),
    coverageFileGrade(`${ids[0]}#${T2}`, { score: 71, flags: ["reason:material", `also:${T2}`] }),
    coverageFileGrade(ids[1], { score: 46 }), coverageFileGrade(ids[2], { score: 140 }), coverageFileGrade(skipped)] };
  out["POST /v1/grades"] = await send(env, "POST", "/v1/grades", file);
  out["POST /v1/grades (resubmitted)"] = await send(env, "POST", "/v1/grades", file);
  out["POST /v1/grades (400 no claim)"] = await send(env, "POST", "/v1/grades", { run_id: "syn_run_b2", grades: [coverageFileGrade(ids[2])] });
  out["POST /v1/grades (400 not an array)"] = await send(env, "POST", "/v1/grades", { claim_id: cid, grades: "none" });
  out["POST /v1/grades (admin)"] = await send(env, "POST", "/v1/grades",
    { grades: [coverageFileGrade(ids[2], { score: 62 }), coverageFileGrade(skipped, { score: 31, why: "" })] }, "admin");
  const auxClaim = await send(env, "POST", "/v1/aux/claim", { limit: 10, run_id: "syn_run_b2_aux", model: "syn-model" });
  out["POST /v1/aux/claim"] = auxClaim;
  const acid = JSON.parse(auxClaim.text).claim_id;
  const auxFile = { claim_id: acid, run_id: "syn_run_b2_aux", model: "syn-model", rubric_version: "a-syn-given",
    grades: [auxFileGrade(auxIds[0], { headline: "Synthetic aux headline for one card", tag: "News" }),
      auxFileGrade(auxIds[1], { score: 28, band: "reject", flags: ["reason:noise"] })] };
  out["POST /v1/aux/grades"] = await send(env, "POST", "/v1/aux/grades", auxFile);
  out["POST /v1/aux/grades (resubmitted)"] = await send(env, "POST", "/v1/aux/grades", auxFile);
  out["POST /v1/aux/grades (400)"] = await send(env, "POST", "/v1/aux/grades", { claim_id: acid, grades: [auxFileGrade(auxIds[1])] });
  const hc = await send(env, "POST", "/v1/headlines/claim", { limit: 10 });
  out["POST /v1/headlines/claim"] = hc;
  const h = JSON.parse(hc.text);
  out["POST /v1/headlines"] = await send(env, "POST", "/v1/headlines", { claim_id: h.claim_id,
    headlines: (h.items || []).map((x, k) => ({ kind: x.kind, item_id: x.item_id, headline: `Synthetic headline number ${k + 1} for this card`, tag: "News" })) });
  return out;
}

// The golden-set replay: two golden rows, an idle run, one armed baseline, its claim and its grades.
async function replayRoutes(env) {
  const out = {};
  const golden = env.DB.db.prepare(`INSERT INTO golden_items (code, class, basis, ticker, source_key, role, affects, title, url, published, first_seen,
      first_seen_rule, excerpt, excerpt_status, admit, expect, ref, note, active, added_at) VALUES (?, 'anchor', 'rule', ?, 'syn_src_gold', NULL, NULL, ?, ?, ?, ?,
      'published_plus_1h', 'Synthetic golden excerpt', 'ok', NULL, ?, NULL, 'Synthetic golden note', 1, ?)`);
  const g1 = Number(golden.run("SYNB1", T, "Synthetic golden one", "https://example.com/syn/gold/1", "2026-03-03T00:00:00Z", "2026-03-03T01:00:00Z",
    JSON.stringify({ [T]: [40, 60] }), ago(DAY)).lastInsertRowid);
  const g2 = Number(golden.run("SYNB2", T, "Synthetic golden two", "https://example.com/syn/gold/2", "2026-03-04T00:00:00Z", "2026-03-04T01:00:00Z",
    JSON.stringify({ [T]: [70, 90] }), ago(DAY)).lastInsertRowid);
  env.DB.db.prepare("INSERT INTO runs (id, started_at, last_seen_at, claimed) VALUES ('syn_run_idle', ?, ?, 0)").run(ago(MIN), ago(MIN));
  const armed = await send(env, "POST", "/v1/admin/replay", { action: "arm", kind: "baseline" }, "admin");
  assert.equal(armed.status, 200, armed.text);
  const rc = await send(env, "POST", "/v1/replay/claim", { limit: 10, run_id: "syn_run_idle", local: { live: R.RUBRIC_VERSION } });
  out["POST /v1/replay/claim"] = rc;
  const c = JSON.parse(rc.text);
  const grade = (id, score) => ({ item_id: id, score, why: "Synthetic", read_source: true, confidence: 0.7, flags: ["reason:material"] });
  out["POST /v1/replay/grades"] = await send(env, "POST", "/v1/replay/grades", { claim_id: c.claim_id, run_id: "syn_run_idle",
    rubric_version: c.rubric_version, model: "syn-model", grades: [grade(g1, 52), grade(g2, 93)] });
  return out;
}

const freshEnv = () => ({ DB: zenithDb(), NEWS: newsDb(), ...TOKENS });
async function digests() {
  seq = 0;
  return fixedClock(async () => {
    const all = {};
    for (const scenario of [readRoutes, writeRoutes, replayRoutes]) Object.assign(all, await scenario(freshEnv()));
    return Object.fromEntries(Object.entries(all).map(([k, r]) => [k, `${r.status} ${sha(`${r.ct}\n${r.cc}\n${normalize(r.text)}`)}`]));
  });
}

// The four rubric routes (and a ticker with no sheet), as the bundle says they answer.
function rubricWant() {
  return {
    "/v1/rubric": [200, { rubric_version: R.RUBRIC_VERSION, core: R.CORE, tickers: Object.keys(R.COMPANIES).sort(), has_peers: Boolean(R.PEERS) }],
    [`/v1/rubric/${T}`]: [200, { rubric_version: R.RUBRIC_VERSION, ticker: T, sheet: R.COMPANIES[T] }],
    "/v1/rubric/peers": R.PEERS ? [200, { rubric_version: R.RUBRIC_VERSION, peers: R.PEERS }] : [404, { error: "no peer notes" }],
    "/v1/rubric/aux": R.AUX_RUBRIC ? [200, { rubric_version: R.AUX_RUBRIC_VERSION, aux: R.AUX_RUBRIC }] : [503, { error: "aux rubric not built" }],
    "/v1/rubric/SYNQX": [404, { error: "no sheet for SYNQX" }],
  };
}

test("GB-B1: every grader route answers the bytes recorded on lane B's base commit", async () => {
  assert.ok(T && T2, "two plain covered tickers");
  const got = await digests();
  if (process.env.GB_RECORD === "1") {
    writeFileSync(FIXTURE, `${JSON.stringify({ about: "GB-B1 (test/grader-routes-bytes.test.js): status and SHA-256 of each grader route's answer, synthetic rows, recorded on lane B's base commit", digests: got }, null, 1)}\n`);
  }
  const want = JSON.parse(readFileSync(FIXTURE, "utf8")).digests;
  assert.deepEqual(Object.keys(got).sort(), Object.keys(want).sort(), "the same routes");
  for (const [route, digest] of Object.entries(want)) assert.equal(got[route], digest, route);
});

test("GB-B1: the four rubric routes equal JSON built from rubric.generated.js", async () => {
  assert.ok(!COVERED.tickers.includes("SYNQX"), "the no-sheet probe is not a covered ticker");
  await fixedClock(async () => {
    const env = freshEnv();
    for (const [p, [status, body]] of Object.entries(rubricWant())) {
      const r = await send(env, "GET", p);
      assert.equal(r.status, status, p);
      assert.equal(r.text, JSON.stringify(body), p);
      assert.equal(r.ct, "application/json; charset=utf-8", p);
      assert.equal(r.cc, "no-store", p);
    }
  });
});
