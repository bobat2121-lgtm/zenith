// TT-0: the grader routes answer the same bytes after the trust-text loader lands. The digests in
// test/fixtures/trust-texts-grader-bytes.json were recorded on this branch's base commit, before
// text-segments.js and trust-texts.js existed (TRUST_TEXTS_BYTES_RECORD=1 rewrites the file, on the
// base commit only); every later commit re-runs this file unchanged (TT-8). Each digest is the status
// plus the SHA-256 of the response's content-type, cache-control and body text. The rubric routes are
// compared with JSON built from rubric.generated.js, so they hold no stored digest. Synthetic rows only
// (example.com, syn_* sources and run ids); stored documents and their cut rows are present for the
// claimed items, so a stray read of them would show. Before hashing, two covered tickers picked from
// the bundled covered.json at run time are written TST / TS2, the whole covered list "COVERED" and the
// bundle's rubric versions r-VERSION / a-VERSION. Fixed clock (mock.timers, Date only) and a fixed
// crypto.randomUUID. Every request passes a ctx whose waitUntil promises are awaited before the next.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { hookJsonImports, zenithDb, newsDb, TOKENS } from "./helpers/worker-env.js";

hookJsonImports();
const { default: worker } = await import("../worker/src/index.js");
const R = await import("../worker/src/rubric.generated.js");
const { default: COVERED } = await import("../worker/src/covered.json", { with: { type: "json" } });

const FIXTURE = new URL("./fixtures/trust-texts-grader-bytes.json", import.meta.url);
const PLAIN = COVERED.tickers.filter((t) => /^[A-Z]{3,5}$/.test(t));
const T = PLAIN.find((t) => R.COMPANIES[t]);
const T2 = PLAIN.find((t) => t !== T);
const NOW = Date.parse("2026-06-09T15:10:00.000Z");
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
  const it = { ticker: T, source_key: "syn_src_tt", title: `Synthetic trust item ${n}`, published: ago(4 * HOUR), seen: ago(3 * HOUR),
    state: "pending", excerpt: null, ...over };
  return Number(env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified,
      ingested_at, state, skip_reason, attempts, role, affects, excerpt, excerpt_status) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 1, ?, ?, NULL, 0, NULL, NULL, ?, ?)`)
    .run(700 + n, it.source_key, it.ticker, `https://example.com/syn/tt/${n}`, it.title, it.published, it.seen, it.seen, it.state,
      it.excerpt, it.excerpt ? "ok" : null).lastInsertRowid);
}
function coverageGrade(env, itemId, over = {}) {
  const own = env.DB.rows("SELECT ticker FROM items WHERE id = ?", itemId)[0].ticker;
  const g = { ticker: own, score: 72, run_id: "syn_run_tt_prev", at: ago(2 * HOUR), dup_of: null, ...over };
  const band = g.score == null ? "duplicate" : g.score >= 90 ? "lead" : g.score >= 70 ? "digest" : g.score >= 40 ? "borderline" : "reject";
  const id = Number(env.DB.db.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, flags, confidence,
      read_source, dup_of, graded_at) VALUES (?, ?, ?, 'r-syn', 'syn-model', ?, ?, 'Synthetic why text', '["reason:material"]', 0.75, 1, ?, ?)`)
    .run(itemId, g.ticker, g.run_id, g.score, band, g.dup_of, g.at).lastInsertRowid);
  if (g.ticker === own) env.DB.db.prepare("UPDATE items SET state = 'graded', grade_id = ? WHERE id = ?").run(id, itemId);
  return id;
}
function auxItem(env, over = {}) {
  const n = ++seq;
  const it = { title: `Synthetic trust aux item ${n}`, seen: ago(3 * HOUR), state: "pending", excerpt: null, ...over };
  return Number(env.DB.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, published, category,
      nm_first_seen, ingested_at, state, attempts, coverage_subject, excerpt, excerpt_status) VALUES (?, 'syn_src_tt_aux', 'synthwing', 'Synthwing', 'private', ?, ?, ?, NULL, ?, ?, ?, 0, 0, ?, ?)`)
    .run(900 + n, `https://example.com/syn/tt-aux/${n}`, it.title, ago(4 * HOUR), it.seen, it.seen, it.state, it.excerpt, it.excerpt ? "ok" : null).lastInsertRowid);
}
function auxGrade(env, itemId, score, band) {
  const id = Number(env.DB.db.prepare(`INSERT INTO aux_grades (item_id, run_id, entity, covered_ticker, score, band, why, reads_through, flags,
      confidence, read_source, graded_at) VALUES (?, 'syn_aux_tt_prev', 'Synthwing', NULL, ?, ?, 'Synthetic aux why', '[]', '["reason:material"]', 0.7, 1, ?)`)
    .run(itemId, score, band, ago(2 * HOUR)).lastInsertRowid);
  env.DB.db.prepare("UPDATE aux_items SET state = 'graded', grade_id = ? WHERE id = ?").run(id, itemId);
  return id;
}
// A stored document and its cut row for one item (synthetic body; the cut row links the item's excerpt).
function storedDoc(env, pipeline, itemId, body, excerpt) {
  const doc = Number(env.DB.db.prepare(`INSERT INTO doc_texts (universe_id, pipeline, item_id, source_kind, status, fetched_at, sha, full_chars, chars,
      bytes, truncated, excerpt_sha, parts_json, body) VALUES ('u1', ?, ?, 'page', 'ok', ?, ?, ?, ?, ?, 0, ?, '{}', ?)`)
    .run(pipeline, itemId, ago(5 * HOUR), sha(body), body.length, body.length, Buffer.byteLength(body), excerpt ? sha(excerpt) : null, body).lastInsertRowid);
  if (excerpt) {
    env.DB.db.prepare(`INSERT INTO doc_cuts (universe_id, pipeline, item_id, doc_id, excerpt_sha, at, v, source_kind, budget, chars_in, chars_out,
        anchored, cut_any, rebuilt, detail_json) VALUES ('u1', ?, ?, ?, ?, ?, 1, 'page', 2500, ?, ?, 1, 1, 1, '{}')`)
      .run(pipeline, itemId, doc, sha(excerpt), ago(5 * HOUR), body.length, excerpt.length);
  }
  return doc;
}
const coverageLabel = (env, itemId, label, ticker, gradeId, at) => env.DB.db.prepare(
  "INSERT INTO feedback (item_id, label, ticker, grade_id, note, created_at) VALUES (?, ?, ?, ?, 'Synthetic label note', ?)").run(itemId, label, ticker, gradeId, at);
const auxLabel = (env, itemId, label, gradeId, at) => env.DB.db.prepare(
  "INSERT INTO aux_feedback (item_id, label, grade_id, note, created_at) VALUES (?, ?, ?, 'Synthetic label note', ?)").run(itemId, label, gradeId, at);

// --- Scenarios -----------------------------------------------------------------------------------
async function readRoutes(env) {
  const out = {};
  const a = coverageItem(env, { seen: ago(7 * HOUR) }); const ga = coverageGrade(env, a, { score: 44 });
  const b = coverageItem(env, { seen: ago(6 * HOUR) }); const gb = coverageGrade(env, b, { score: 86 });
  const c = coverageItem(env, { seen: ago(5 * HOUR) }); const gc = coverageGrade(env, c, { score: 91, run_id: "syn_run_tt_c" });
  const gc2 = coverageGrade(env, c, { ticker: T2, score: 70, run_id: "syn_run_tt_c" });
  storedDoc(env, "coverage", b, "Synthetic stored page body for the second read item. It says the team will ship units next quarter.", null);
  coverageLabel(env, a, "medium", T, ga, ago(50 * MIN));
  coverageLabel(env, b, "high", T, gb, ago(40 * MIN));
  coverageLabel(env, c, "noise", T2, gc2, ago(30 * MIN));
  coverageLabel(env, c, "too_high", T, gc, ago(4 * MIN));
  const x = auxItem(env, { seen: ago(7 * HOUR) }); const gx = auxGrade(env, x, 47, "borderline");
  auxLabel(env, x, "medium", gx, ago(25 * MIN));
  env.DB.db.prepare("INSERT INTO runs (id, started_at, last_seen_at, claimed, graded) VALUES ('syn_run_tt_c', ?, ?, 4, 3)").run(ago(3 * HOUR), ago(2 * HOUR));
  for (const p of ["/v1/labels", `/v1/labels?since=${encodeURIComponent(ago(35 * MIN))}&limit=2`, `/v1/recent?ticker=${T}`, "/v1/recent",
    "/v1/aux/recent", "/v1/aux/recent?entity=Synthwing&days=1", "/v1/aux/labels", "/v1/stats"]) {
    out[`GET ${p.replace(T, "TST")}`] = await send(env, "GET", p);
  }
  out["POST /v1/replay/claim (none armed)"] = await send(env, "POST", "/v1/replay/claim", { limit: 5, run_id: "syn_run_tt_idle_none" });
  return out;
}

const coverageFileGrade = (id, over = {}) => ({ item_id: id, score: 78, why: "Synthetic reason", read_source: true, confidence: 0.8,
  flags: ["reason:material"], ...over });
const auxFileGrade = (id, over = {}) => ({ item_id: id, entity: "Synthwing", score: 74, band: "digest", event_type: "contract",
  why: "Synthetic aux reason", reads_through: [], flags: ["reason:material"], confidence: 0.8, read_source: true, dup_of: null, covered_ticker: null, ...over });

async function writeRoutes(env) {
  const out = {};
  const ex0 = "Synthetic excerpt for the first trust card … the team will ship units to customers next quarter.";
  const ex1 = "Synthetic excerpt for the second trust card.";
  const ids = [coverageItem(env, { seen: ago(3 * HOUR), excerpt: ex0 }), coverageItem(env, { seen: ago(2 * HOUR), excerpt: ex1 }), coverageItem(env, { seen: ago(HOUR) })];
  storedDoc(env, "coverage", ids[0], "Synthetic excerpt for the first trust card.\n\nA middle part.\n\nthe team will ship units to customers next quarter.", ex0);
  storedDoc(env, "coverage", ids[1], "Synthetic excerpt for the second trust card. And more text the excerpt left out.", ex1);
  const auxIds = [auxItem(env, { seen: ago(3 * HOUR), excerpt: "Synthetic aux excerpt." }), auxItem(env, { seen: ago(2 * HOUR) })];
  storedDoc(env, "aux", auxIds[0], "Synthetic aux page body with more than the excerpt.", "Synthetic aux excerpt.");
  const claim = await send(env, "POST", "/v1/queue/claim", { limit: 10, run_id: "syn_run_tt", model: "syn-model", rubric_version: "r-syn-given" });
  out["POST /v1/queue/claim"] = claim;
  const cid = JSON.parse(claim.text).claim_id;
  const file = { claim_id: cid, run_id: "syn_run_tt", model: "syn-model", grades: [
    coverageFileGrade(ids[0], { headline: "Synthetic headline for the first card", tag: "News" }),
    coverageFileGrade(`${ids[0]}#${T2}`, { score: 71, flags: ["reason:material", `also:${T2}`] }),
    coverageFileGrade(ids[1], { score: 46 }), coverageFileGrade(ids[2], { score: 140 })] };
  out["POST /v1/grades"] = await send(env, "POST", "/v1/grades", file);
  out["POST /v1/grades (resubmitted)"] = await send(env, "POST", "/v1/grades", file);
  out["POST /v1/grades (400 no claim)"] = await send(env, "POST", "/v1/grades", { run_id: "syn_run_tt", grades: [coverageFileGrade(ids[2])] });
  const auxClaim = await send(env, "POST", "/v1/aux/claim", { limit: 10, run_id: "syn_run_tt_aux", model: "syn-model" });
  out["POST /v1/aux/claim"] = auxClaim;
  const acid = JSON.parse(auxClaim.text).claim_id;
  out["POST /v1/aux/grades"] = await send(env, "POST", "/v1/aux/grades", { claim_id: acid, run_id: "syn_run_tt_aux", model: "syn-model",
    grades: [auxFileGrade(auxIds[0]), auxFileGrade(auxIds[1], { score: 28, band: "reject", flags: ["reason:noise"] })] });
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
      first_seen_rule, excerpt, excerpt_status, admit, expect, ref, note, active, added_at) VALUES (?, 'anchor', 'rule', ?, 'syn_src_tt_gold', NULL, NULL, ?, ?, ?, ?,
      'published_plus_1h', 'Synthetic golden excerpt', 'ok', NULL, ?, NULL, 'Synthetic golden note', 1, ?)`);
  const g1 = Number(golden.run("SYNT1", T, "Synthetic golden one", "https://example.com/syn/tt-gold/1", "2026-03-03T00:00:00Z", "2026-03-03T01:00:00Z",
    JSON.stringify({ [T]: [40, 60] }), ago(DAY)).lastInsertRowid);
  const g2 = Number(golden.run("SYNT2", T, "Synthetic golden two", "https://example.com/syn/tt-gold/2", "2026-03-04T00:00:00Z", "2026-03-04T01:00:00Z",
    JSON.stringify({ [T]: [70, 90] }), ago(DAY)).lastInsertRowid);
  env.DB.db.prepare("INSERT INTO runs (id, started_at, last_seen_at, claimed) VALUES ('syn_run_tt_idle', ?, ?, 0)").run(ago(MIN), ago(MIN));
  const armed = await send(env, "POST", "/v1/admin/replay", { action: "arm", kind: "baseline" }, "admin");
  assert.equal(armed.status, 200, armed.text);
  const rc = await send(env, "POST", "/v1/replay/claim", { limit: 10, run_id: "syn_run_tt_idle", local: { live: R.RUBRIC_VERSION } });
  out["POST /v1/replay/claim"] = rc;
  const c = JSON.parse(rc.text);
  const grade = (id, score) => ({ item_id: id, score, why: "Synthetic", read_source: true, confidence: 0.7, flags: ["reason:material"] });
  out["POST /v1/replay/grades"] = await send(env, "POST", "/v1/replay/grades", { claim_id: c.claim_id, run_id: "syn_run_tt_idle",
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

function rubricWant() {
  return {
    "/v1/rubric": [200, { rubric_version: R.RUBRIC_VERSION, core: R.CORE, tickers: Object.keys(R.COMPANIES).sort(), has_peers: Boolean(R.PEERS) }],
    [`/v1/rubric/${T}`]: [200, { rubric_version: R.RUBRIC_VERSION, ticker: T, sheet: R.COMPANIES[T] }],
    "/v1/rubric/peers": R.PEERS ? [200, { rubric_version: R.RUBRIC_VERSION, peers: R.PEERS }] : [404, { error: "no peer notes" }],
    "/v1/rubric/aux": R.AUX_RUBRIC ? [200, { rubric_version: R.AUX_RUBRIC_VERSION, aux: R.AUX_RUBRIC }] : [503, { error: "aux rubric not built" }],
  };
}

test("TT-0: every grader route answers the bytes recorded on the base commit, with stored documents present", async () => {
  assert.ok(T && T2, "two plain covered tickers");
  const got = await digests();
  if (process.env.TRUST_TEXTS_BYTES_RECORD === "1") {
    writeFileSync(FIXTURE, `${JSON.stringify({ about: "TT-0 (test/trust-texts-grader-bytes.test.js): status and SHA-256 of each grader route's answer, synthetic rows, recorded on the base commit", digests: got }, null, 1)}\n`);
  }
  const want = JSON.parse(readFileSync(FIXTURE, "utf8")).digests;
  assert.deepEqual(Object.keys(got).sort(), Object.keys(want).sort(), "the same routes");
  for (const [route, digest] of Object.entries(want)) assert.equal(got[route], digest, route);
});

test("TT-0: the rubric routes equal JSON built from rubric.generated.js", async () => {
  await fixedClock(async () => {
    const env = freshEnv();
    for (const [p, [status, body]] of Object.entries(rubricWant())) {
      const r = await send(env, "GET", p);
      assert.equal(r.status, status, p);
      assert.equal(r.text, JSON.stringify(body), p);
    }
  });
});
