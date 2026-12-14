// RV-0: the grader routes answer the same bytes while the view of what the grader read with the more route
// lands, and the item record and the item page answer the same bytes while its switch MORE_VIEW is unset, off
// or unknown. The digests in test/fixtures/more-reads-view-grader-bytes.json were recorded on this branch's
// base commit, before that view existed (MORE_READS_VIEW_BYTES_RECORD=1 rewrites the file, on the base commit
// only); every later commit re-runs this file unchanged. more_reads rows (served windows and maps, refusals)
// are present for the items the routes and views touch, so a stray read of them would show: a statement spy
// also proves that no grader route reads more_reads, doc_cuts or doc_texts, and that GET /v1/item and
// /p/item prepare no statement naming more_reads. Each digest is the status plus the SHA-256 of the
// response's content-type, cache-control and body text (portal pages: their <main> only), and for the two
// item views also the SHA-256 of the SQL texts they prepared. Synthetic rows only (example.com, syn_* sources
// and run ids). Before hashing, two covered tickers picked from the bundled covered.json at run time are
// written TST / TS2, the whole covered list "COVERED" and the bundle's rubric versions r-VERSION /
// a-VERSION. Fixed clock (mock.timers, Date only) and a fixed crypto.randomUUID. Every request passes a ctx
// whose waitUntil promises are awaited before the next.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { hookJsonImports, zenithDb, newsDb } from "./helpers/worker-env.js";
import { TOKENS, sessionCookie } from "./helpers/portal.js";

hookJsonImports();
const { default: worker } = await import("../worker/src/index.js");
const R = await import("../worker/src/rubric.generated.js");
const { default: COVERED } = await import("../worker/src/covered.json", { with: { type: "json" } });

const FIXTURE = new URL("./fixtures/more-reads-view-grader-bytes.json", import.meta.url);
const PLAIN = COVERED.tickers.filter((t) => /^[A-Z]{3,5}$/.test(t));
const T = PLAIN.find((t) => R.COMPANIES[t]);
const T2 = PLAIN.find((t) => t !== T);
const NOW = Date.parse("2026-06-09T15:10:00.000Z");
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const ago = (ms) => new Date(NOW - ms).toISOString();
const sha = (s) => createHash("sha256").update(s).digest("hex");
// The view switch values the item views are checked under: unset, off and unknown are all the default.
const VIEW_OFF = [{}, { MORE_VIEW: "off" }, { MORE_VIEW: " OFF " }, { MORE_VIEW: "bogus" }, { MORE_VIEW: "1" }];
// The grader routes are checked under these and under on: the view is the owner's, never the grader's.
const GRADER_VALUES = [...VIEW_OFF, { MORE_VIEW: "on" }, { MORE_VIEW: " On " }];

// Every covered ticker had a sheet when the fixture was recorded. The sheet list (GET /v1/rubric
// tickers) is written "COVERED", as it was when the two lists were equal.
const SHEETED = JSON.stringify(COVERED.tickers.filter((t) => R.COMPANIES[t]));

function normalize(text) {
  let s = text.split(JSON.stringify(COVERED.tickers)).join('"COVERED"');
  s = s.split(SHEETED).join('"COVERED"');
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

// Every SQL text a request prepares.
function spied(env, seen) {
  const db = env.DB;
  const DB = new Proxy(db, {
    get(t, k) {
      if (k === "prepare") return (q) => { seen.push(String(q)); return t.prepare(q); };
      const v = t[k];
      return typeof v === "function" ? v.bind(t) : v;
    },
  });
  return { ...env, DB };
}

const BEARER = { admin: TOKENS.ADMIN_TOKEN, grader: TOKENS.GRADER_TOKEN, app: TOKENS.APP_TOKEN };
async function send(env, method, path, body, role = "grader", headers = {}, seen = env.seen) {
  const init = { method, headers: { ...(role ? { authorization: `Bearer ${BEARER[role]}` } : {}), "content-type": "application/json", ...headers } };
  if (body !== undefined) init.body = JSON.stringify(body);
  const pending = [];
  const r = await worker.fetch(new Request(`https://zenith.example.com${path}`, init), spied(env, seen), { waitUntil: (p) => { pending.push(p); } });
  const out = { status: r.status, ct: r.headers.get("content-type"), cc: r.headers.get("cache-control"), text: await r.text() };
  await Promise.all(pending);
  return out;
}

// --- Synthetic rows ------------------------------------------------------------------------------
let seq = 0;
function coverageItem(env, over = {}) {
  const n = ++seq;
  const it = { ticker: T, source_key: "syn_src_rv", title: `Synthetic read item ${n}`, published: ago(4 * HOUR), seen: ago(3 * HOUR),
    state: "pending", excerpt: null, ...over };
  return Number(env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified,
      ingested_at, state, skip_reason, attempts, role, affects, excerpt, excerpt_status) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 1, ?, ?, NULL, 0, NULL, NULL, ?, ?)`)
    .run(700 + n, it.source_key, it.ticker, `https://example.com/syn/rv/${n}`, it.title, it.published, it.seen, it.seen, it.state,
      it.excerpt, it.excerpt ? "ok" : null).lastInsertRowid);
}
function coverageGrade(env, itemId, over = {}) {
  const own = env.DB.rows("SELECT ticker FROM items WHERE id = ?", itemId)[0].ticker;
  const g = { ticker: own, score: 72, run_id: "syn_run_rv_prev", at: ago(2 * HOUR), dup_of: null, ...over };
  const band = g.score == null ? "duplicate" : g.score >= 90 ? "lead" : g.score >= 70 ? "digest" : g.score >= 40 ? "borderline" : "reject";
  const id = Number(env.DB.db.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, flags, confidence,
      read_source, dup_of, graded_at) VALUES (?, ?, ?, 'r-syn', 'syn-model', ?, ?, 'Synthetic why text', '["reason:material"]', 0.75, 1, ?, ?)`)
    .run(itemId, g.ticker, g.run_id, g.score, band, g.dup_of, g.at).lastInsertRowid);
  if (g.ticker === own) env.DB.db.prepare("UPDATE items SET state = 'graded', grade_id = ? WHERE id = ?").run(id, itemId);
  return id;
}
function auxItem(env, over = {}) {
  const n = ++seq;
  const it = { title: `Synthetic read aux item ${n}`, seen: ago(3 * HOUR), state: "pending", excerpt: null, ...over };
  return Number(env.DB.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, published, category,
      nm_first_seen, ingested_at, state, attempts, coverage_subject, excerpt, excerpt_status) VALUES (?, 'syn_src_rv_aux', 'synthwing', 'Synthwing', 'private', ?, ?, ?, NULL, ?, ?, ?, 0, 0, ?, ?)`)
    .run(900 + n, `https://example.com/syn/rv-aux/${n}`, it.title, ago(4 * HOUR), it.seen, it.seen, it.state, it.excerpt, it.excerpt ? "ok" : null).lastInsertRowid);
}
function auxGrade(env, itemId, score, band) {
  const id = Number(env.DB.db.prepare(`INSERT INTO aux_grades (item_id, run_id, entity, covered_ticker, score, band, why, reads_through, flags,
      confidence, read_source, graded_at) VALUES (?, 'syn_aux_rv_prev', 'Synthwing', NULL, ?, ?, 'Synthetic aux why', '[]', '["reason:material"]', 0.7, 1, ?)`)
    .run(itemId, score, band, ago(2 * HOUR)).lastInsertRowid);
  env.DB.db.prepare("UPDATE aux_items SET state = 'graded', grade_id = ? WHERE id = ?").run(id, itemId);
  return id;
}
const coverageLabel = (env, itemId, label, ticker, gradeId, at) => env.DB.db.prepare(
  "INSERT INTO feedback (item_id, label, ticker, grade_id, note, created_at) VALUES (?, ?, ?, ?, 'Synthetic label note', ?)").run(itemId, label, ticker, gradeId, at);
const auxLabel = (env, itemId, label, gradeId, at) => env.DB.db.prepare(
  "INSERT INTO aux_feedback (item_id, label, grade_id, note, created_at) VALUES (?, ?, ?, 'Synthetic label note', ?)").run(itemId, label, gradeId, at);

// What the grader read of an item with the more route: a map, two served windows and two refusals in one claim,
// and one served window in an earlier claim. Offsets and hashes are synthetic; no text is stored anywhere.
const SHA = "0123456789abcdef".repeat(4);
function moreReads(env, pipeline, itemId, claimId, runId) {
  const ins = env.DB.db.prepare(`INSERT INTO more_reads (universe_id, pipeline, item_id, claim_id, run_id, via, at, mode, outcome, reason, doc_id, win,
      start_at, end_at, chars, text_sha) VALUES ('u1', ?, ?, ?, ?, 'grader', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  ins.run(pipeline, itemId, `${claimId}-old`, runId, ago(26 * HOUR), "window", "served", null, 1, 3, 7_200, 11_200, 4_000, SHA);
  ins.run(pipeline, itemId, claimId, runId, ago(40 * MIN), "map", "served", null, 1, null, null, null, 0, null);
  ins.run(pipeline, itemId, claimId, runId, ago(39 * MIN), "window", "served", null, 1, 2, 3_600, 7_600, 4_000, SHA);
  ins.run(pipeline, itemId, claimId, runId, ago(38 * MIN), "window", "served", null, 1, 5, 14_400, 17_000, 2_600, SHA);
  ins.run(pipeline, itemId, claimId, runId, ago(37 * MIN), "window", "refused", "item_cap", 1, 6, null, null, 0, null);
  ins.run(pipeline, itemId, claimId, runId, ago(36 * MIN), "window", "refused", "day_cap", null, 9, null, null, 0, null);
}

// --- Grader route scenarios ----------------------------------------------------------------------
async function readRoutes(env) {
  const out = {};
  const a = coverageItem(env, { seen: ago(7 * HOUR), excerpt: "Synthetic served excerpt for the first item." }); const ga = coverageGrade(env, a, { score: 44 });
  moreReads(env, "coverage", a, "syn_claim_rv_a", "syn_run_rv_a");
  const b = coverageItem(env, { seen: ago(6 * HOUR) }); const gb = coverageGrade(env, b, { score: 86 });
  const c = coverageItem(env, { seen: ago(5 * HOUR) }); const gc = coverageGrade(env, c, { score: 91, run_id: "syn_run_rv_c" });
  const gc2 = coverageGrade(env, c, { ticker: T2, score: 70, run_id: "syn_run_rv_c" });
  coverageLabel(env, a, "medium", T, ga, ago(50 * MIN));
  coverageLabel(env, b, "high", T, gb, ago(40 * MIN));
  coverageLabel(env, c, "noise", T2, gc2, ago(30 * MIN));
  coverageLabel(env, c, "too_high", T, gc, ago(4 * MIN));
  const x = auxItem(env, { seen: ago(7 * HOUR) }); const gx = auxGrade(env, x, 47, "borderline");
  moreReads(env, "aux", x, "syn_claim_rv_x", "syn_run_rv_x");
  auxLabel(env, x, "medium", gx, ago(25 * MIN));
  env.DB.db.prepare("INSERT INTO runs (id, started_at, last_seen_at, claimed, graded) VALUES ('syn_run_rv_c', ?, ?, 4, 3)").run(ago(3 * HOUR), ago(2 * HOUR));
  for (const p of ["/v1/labels", `/v1/labels?since=${encodeURIComponent(ago(35 * MIN))}&limit=2`, `/v1/recent?ticker=${T}`, "/v1/recent",
    "/v1/aux/recent", "/v1/aux/recent?entity=Synthwing&days=1", "/v1/aux/labels", "/v1/stats",
    "/v1/rubric", `/v1/rubric/${T}`, "/v1/rubric/peers", "/v1/rubric/aux", "/v1/calendar", "/v1/calibration"]) {
    out[`GET ${p.replace(T, "TST")}`] = await send(env, "GET", p);
  }
  out["POST /v1/replay/claim (none armed)"] = await send(env, "POST", "/v1/replay/claim", { limit: 5, run_id: "syn_run_rv_idle_none" });
  return out;
}

const coverageFileGrade = (id, over = {}) => ({ item_id: id, score: 78, why: "Synthetic reason", read_source: true, confidence: 0.8,
  flags: ["reason:material"], ...over });
const auxFileGrade = (id, over = {}) => ({ item_id: id, entity: "Synthwing", score: 74, band: "digest", event_type: "contract",
  why: "Synthetic aux reason", reads_through: [], flags: ["reason:material"], confidence: 0.8, read_source: true, dup_of: null, covered_ticker: null, ...over });

async function writeRoutes(env) {
  const out = {};
  const ids = [coverageItem(env, { seen: ago(4 * HOUR), excerpt: "Synthetic excerpt one." }), coverageItem(env, { seen: ago(3 * HOUR) }),
    coverageItem(env, { seen: ago(2 * HOUR), excerpt: "Synthetic excerpt three." })];
  const auxIds = [auxItem(env, { seen: ago(4 * HOUR), excerpt: "Synthetic aux excerpt." }), auxItem(env, { seen: ago(3 * HOUR) })];
  const claim = await send(env, "POST", "/v1/queue/claim", { limit: 10, run_id: "syn_run_rv", model: "syn-model", rubric_version: "r-syn-given" });
  out["POST /v1/queue/claim"] = claim;
  const cid = JSON.parse(claim.text).claim_id;
  moreReads(env, "coverage", ids[0], cid, "syn_run_rv");
  for (const body of [{ pipeline: "coverage", item_id: ids[0], claim_id: cid, run_id: "syn_run_rv", window: 1 }, { pipeline: "coverage", item_id: ids[0], claim_id: cid }]) {
    out[`POST /v1/more (${body.window ? "window" : "map"})`] = await send(env, "POST", "/v1/more", body);
  }
  const file = { claim_id: cid, run_id: "syn_run_rv", model: "syn-model", grades: [
    coverageFileGrade(ids[0], { headline: "Synthetic headline for the first card", tag: "News" }),
    coverageFileGrade(`${ids[0]}#${T2}`, { score: 71, flags: ["reason:material", `also:${T2}`] }),
    coverageFileGrade(ids[1], { score: 46 }), coverageFileGrade(ids[2], { score: 140 })] };
  out["POST /v1/grades"] = await send(env, "POST", "/v1/grades", file);
  out["POST /v1/grades (resubmitted)"] = await send(env, "POST", "/v1/grades", file);
  out["POST /v1/grades (400 no claim)"] = await send(env, "POST", "/v1/grades", { run_id: "syn_run_rv", grades: [coverageFileGrade(ids[2])] });
  coverageItem(env, { seen: ago(20 * MIN), excerpt: "y".repeat(4_900) });
  out["POST /v1/queue/claim (max_chars trims)"] = await send(env, "POST", "/v1/queue/claim", { limit: 10, run_id: "syn_run_rv_trim", max_chars: 3_000 });
  const auxClaim = await send(env, "POST", "/v1/aux/claim", { limit: 10, run_id: "syn_run_rv_aux", model: "syn-model" });
  out["POST /v1/aux/claim"] = auxClaim;
  const acid = JSON.parse(auxClaim.text).claim_id;
  moreReads(env, "aux", auxIds[1], acid, "syn_run_rv_aux");
  out["POST /v1/aux/grades"] = await send(env, "POST", "/v1/aux/grades", { claim_id: acid, run_id: "syn_run_rv_aux", model: "syn-model",
    grades: [auxFileGrade(auxIds[0]), auxFileGrade(auxIds[1], { score: 61, band: "borderline" })] });
  const hc = await send(env, "POST", "/v1/headlines/claim", { limit: 10 });
  out["POST /v1/headlines/claim"] = hc;
  const h = JSON.parse(hc.text);
  out["POST /v1/headlines"] = await send(env, "POST", "/v1/headlines", { claim_id: h.claim_id,
    headlines: (h.items || []).map((x, k) => ({ kind: x.kind, item_id: x.item_id, headline: `Synthetic headline number ${k + 1} for this card`, tag: "News" })) });
  return out;
}

async function replayRoutes(env) {
  const out = {};
  const golden = env.DB.db.prepare(`INSERT INTO golden_items (code, class, basis, ticker, source_key, role, affects, title, url, published, first_seen,
      first_seen_rule, excerpt, excerpt_status, admit, expect, ref, note, active, added_at) VALUES (?, 'anchor', 'rule', ?, 'syn_src_rv_gold', NULL, NULL, ?, ?, ?, ?,
      'published_plus_1h', 'Synthetic golden excerpt', 'ok', NULL, ?, NULL, 'Synthetic golden note', 1, ?)`);
  const g1 = Number(golden.run("SYNR1", T, "Synthetic golden one", "https://example.com/syn/rv-gold/1", "2026-03-03T00:00:00Z", "2026-03-03T01:00:00Z",
    JSON.stringify({ [T]: [40, 60] }), ago(DAY)).lastInsertRowid);
  const g2 = Number(golden.run("SYNR2", T, "Synthetic golden two", "https://example.com/syn/rv-gold/2", "2026-03-04T00:00:00Z", "2026-03-04T01:00:00Z",
    JSON.stringify({ [T]: [70, 90] }), ago(DAY)).lastInsertRowid);
  env.DB.db.prepare("INSERT INTO runs (id, started_at, last_seen_at, claimed) VALUES ('syn_run_rv_idle', ?, ?, 0)").run(ago(MIN), ago(MIN));
  const armed = await send(env, "POST", "/v1/admin/replay", { action: "arm", kind: "baseline" }, "admin");
  assert.equal(armed.status, 200, armed.text);
  const rc = await send(env, "POST", "/v1/replay/claim", { limit: 10, run_id: "syn_run_rv_idle", local: { live: R.RUBRIC_VERSION } });
  out["POST /v1/replay/claim"] = rc;
  const c = JSON.parse(rc.text);
  const grade = (id, score) => ({ item_id: id, score, why: "Synthetic", read_source: true, confidence: 0.7, flags: ["reason:material"] });
  out["POST /v1/replay/grades"] = await send(env, "POST", "/v1/replay/grades", { claim_id: c.claim_id, run_id: "syn_run_rv_idle",
    rubric_version: c.rubric_version, model: "syn-model", grades: [grade(g1, 52), grade(g2, 93)] });
  return out;
}

// --- Item views ------------------------------------------------------------------------------------
const mainOf = (text) => /<main>.*<\/main>/s.exec(text)?.[0] ?? text;
async function itemViews(env) {
  const a = coverageItem(env, { seen: ago(7 * HOUR), excerpt: "Synthetic served excerpt for the viewed item." });
  const ga = coverageGrade(env, a, { score: 77 });
  coverageLabel(env, a, "high", T, ga, ago(30 * MIN));
  moreReads(env, "coverage", a, "syn_claim_rv_view", "syn_run_rv_view");
  const x = auxItem(env, { seen: ago(6 * HOUR) });
  auxGrade(env, x, 66, "borderline");
  moreReads(env, "aux", x, "syn_claim_rv_view_aux", "syn_run_rv_view_aux");
  const quiet = coverageItem(env, { seen: ago(5 * HOUR) }); // no more_reads row
  const cookie = await sessionCookie(env, NOW);
  const out = {};
  for (const [key, kind, id] of [["coverage", "coverage", a], ["aux", "aux", x], ["quiet", "coverage", quiet]]) {
    for (const portal of [false, true]) {
      const seen = [];
      const path = `${portal ? "/p/item" : "/v1/item"}?kind=${kind}&id=${id}`;
      const r = portal ? await send(env, "GET", path, undefined, null, { cookie }, seen) : await send(env, "GET", path, undefined, "app", {}, seen);
      assert.equal(r.status, 200, `${key}: ${r.text.slice(0, 200)}`);
      out[`GET ${portal ? "/p/item" : "/v1/item"} (${key})`] = { ...r, text: portal ? mainOf(r.text) : r.text, sql: seen };
    }
  }
  return out;
}

const freshEnv = (extra, seen) => ({ DB: zenithDb(), NEWS: newsDb(), ...TOKENS, LABEL_REMOVE: "off", ...extra, seen }); // LABEL_REMOVE=off: the base's label reads (label removal: test/label-remove.test.js)
const digestOf = (r) => `${r.status} ${sha(`${r.ct}\n${r.cc}\n${normalize(r.text)}`)}`;
async function graderDigests(extra = {}) {
  seq = 0;
  const seen = [];
  const got = await fixedClock(async () => {
    const all = {};
    for (const scenario of [readRoutes, writeRoutes, replayRoutes]) Object.assign(all, await scenario(freshEnv(extra, seen)));
    return Object.fromEntries(Object.entries(all).map(([k, r]) => [k, digestOf(r)]));
  });
  return { got, seen };
}
async function viewDigests(extra = {}) {
  seq = 0;
  const views = await fixedClock(async () => itemViews(freshEnv(extra, [])));
  const got = Object.fromEntries(Object.entries(views).map(([k, r]) => [k, `${digestOf(r)} sql ${sha(normalize(r.sql.join("\n;\n")))}`]));
  return { got, seen: Object.values(views).flatMap((r) => r.sql) };
}

const READ_TABLES = /(?:more_reads|doc_cuts|doc_texts)/;
const MORE_READS = /\bmore_reads\b/;

test("RV-0: every grader route and both item views answer the bytes recorded on the base commit, with more_reads rows present", async () => {
  assert.ok(T && T2, "two plain covered tickers");
  const g = await graderDigests();
  const v = await viewDigests();
  if (process.env.MORE_READS_VIEW_BYTES_RECORD === "1") {
    writeFileSync(FIXTURE, `${JSON.stringify({ about: "RV-0 (test/more-reads-view-bytes.test.js): status and SHA-256 of each grader route's answer, and of GET /v1/item and /p/item with the SQL they prepared, with more_reads rows present, synthetic rows, recorded on the base commit", grader: g.got, views: v.got }, null, 1)}
`);
  }
  const want = JSON.parse(readFileSync(FIXTURE, "utf8"));
  assert.deepEqual(Object.keys(g.got).sort(), Object.keys(want.grader).sort(), "the same grader routes");
  for (const [route, digest] of Object.entries(want.grader)) assert.equal(g.got[route], digest, route);
  assert.deepEqual(Object.keys(v.got).sort(), Object.keys(want.views).sort(), "the same views");
  for (const [view, digest] of Object.entries(want.views)) assert.equal(v.got[view], digest, view);
  assert.ok(g.seen.length > 0 && v.seen.length > 0, "the spy saw the statements");
  assert.deepEqual(g.seen.filter((q) => READ_TABLES.test(q)), [], "no grader route reads more_reads or the document tables");
  assert.deepEqual(v.seen.filter((q) => MORE_READS.test(q)), [], "the item views read no more_reads row");
});

test("RV-0: the grader routes answer the same bytes whatever MORE_VIEW holds, and read no more_reads row", async () => {
  const want = JSON.parse(readFileSync(FIXTURE, "utf8")).grader;
  for (const extra of GRADER_VALUES) {
    const { got, seen } = await graderDigests(extra);
    assert.deepEqual(got, want, JSON.stringify(extra));
    assert.deepEqual(seen.filter((q) => READ_TABLES.test(q)), [], JSON.stringify(extra));
  }
});

test("RV-0: with MORE_VIEW unset, off or unknown, GET /v1/item and /p/item answer the same bytes and prepare no statement naming more_reads", async () => {
  const want = JSON.parse(readFileSync(FIXTURE, "utf8")).views;
  for (const extra of VIEW_OFF) {
    const { got, seen } = await viewDigests(extra);
    assert.deepEqual(got, want, JSON.stringify(extra));
    assert.deepEqual(seen.filter((q) => MORE_READS.test(q)), [], JSON.stringify(extra));
  }
});
