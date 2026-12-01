// GK-0: the grader routes answer the same bytes while golden documents and the replay side of the cut line and
// the more route land. The digests in test/fixtures/golden-docs-grader-bytes.json were recorded on this branch's
// base commit, before golden_docs existed (GOLDEN_DOCS_BYTES_RECORD=1 rewrites the file, on the base commit
// only); every later commit re-runs this file unchanged. A replay is armed without a grounding arm and its claim,
// its grades and POST /v1/more with pipeline "replay" (before and after the grades, a window, a map and a
// malformed body) are recorded beside the coverage and aux routes. Once the table exists, usable golden_docs rows
// (rebuilt, the claimed excerpt's hash) are present for the claimed golden items, so a stray read would find
// them: a statement spy also proves that no grader route names golden_docs. GROUND_REPLAY unset, off or unknown
// gives every recorded digest; GROUND_REPLAY=on with no arm row gives the same replay claim, grades and more
// answers (a malformed replay body is then 400, the only answer it changes). Each digest is the status plus the
// SHA-256 of the response's content-type, cache-control and body text. Synthetic rows only (example.com, syn_*
// sources and run ids). Before hashing, two covered tickers picked from the bundled covered.json at run time are
// written TST / TS2, the whole covered list "COVERED" and the bundle's rubric versions r-VERSION / a-VERSION.
// Fixed clock (mock.timers, Date only) and a fixed crypto.randomUUID. Every request passes a ctx whose waitUntil
// promises are awaited before the next.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { hookJsonImports, zenithDb, newsDb, TOKENS } from "./helpers/worker-env.js";

hookJsonImports();
const { default: worker } = await import("../worker/src/index.js");
const R = await import("../worker/src/rubric.generated.js");
const { default: COVERED } = await import("../worker/src/covered.json", { with: { type: "json" } });

const FIXTURE = new URL("./fixtures/golden-docs-grader-bytes.json", import.meta.url);
const PLAIN = COVERED.tickers.filter((t) => /^[A-Z]{3,5}$/.test(t));
const T = PLAIN.find((t) => R.COMPANIES[t]);
const T2 = PLAIN.find((t) => t !== T);
const NOW = Date.parse("2026-06-09T15:10:00.000Z");
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const ago = (ms) => new Date(NOW - ms).toISOString();
const sha = (s) => createHash("sha256").update(s).digest("hex");
// The switch values every recorded digest is checked under: unset, off and unknown are all the default.
const SWITCH_VALUES = [{}, { GROUND_REPLAY: "off" }, { GROUND_REPLAY: " OFF " }, { GROUND_REPLAY: "bogus" }];
const MALFORMED = "POST /v1/more (replay, malformed)";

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

// Every SQL text the routes prepare, so a read of the golden document table shows.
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
async function send(env, method, path, body, role = "grader") {
  const init = { method, headers: { authorization: `Bearer ${BEARER[role]}`, "content-type": "application/json" } };
  if (body !== undefined) init.body = JSON.stringify(body);
  const pending = [];
  const r = await worker.fetch(new Request(`https://zenith.test${path}`, init), spied(env, env.seen), { waitUntil: (p) => { pending.push(p); } });
  const out = { status: r.status, ct: r.headers.get("content-type"), cc: r.headers.get("cache-control"), text: await r.text() };
  await Promise.all(pending);
  return out;
}

// --- Synthetic rows ------------------------------------------------------------------------------
let seq = 0;
function coverageItem(env, over = {}) {
  const n = ++seq;
  const it = { ticker: T, source_key: "syn_src_gd", title: `Synthetic golden-docs item ${n}`, published: ago(4 * HOUR), seen: ago(3 * HOUR),
    state: "pending", excerpt: null, ...over };
  return Number(env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified,
      ingested_at, state, skip_reason, attempts, role, affects, excerpt, excerpt_status) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 1, ?, ?, NULL, 0, NULL, NULL, ?, ?)`)
    .run(700 + n, it.source_key, it.ticker, `https://example.com/syn/gd/${n}`, it.title, it.published, it.seen, it.seen, it.state,
      it.excerpt, it.excerpt ? "ok" : null).lastInsertRowid);
}
function coverageGrade(env, itemId, over = {}) {
  const own = env.DB.rows("SELECT ticker FROM items WHERE id = ?", itemId)[0].ticker;
  const g = { ticker: own, score: 72, run_id: "syn_run_gd_prev", at: ago(2 * HOUR), ...over };
  const band = g.score >= 90 ? "lead" : g.score >= 70 ? "digest" : g.score >= 40 ? "borderline" : "reject";
  const id = Number(env.DB.db.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, flags, confidence,
      read_source, dup_of, graded_at) VALUES (?, ?, ?, 'r-syn', 'syn-model', ?, ?, 'Synthetic why text', '["reason:material"]', 0.75, 1, NULL, ?)`)
    .run(itemId, g.ticker, g.run_id, g.score, band, g.at).lastInsertRowid);
  if (g.ticker === own) env.DB.db.prepare("UPDATE items SET state = 'graded', grade_id = ? WHERE id = ?").run(id, itemId);
  return id;
}
function auxItem(env, over = {}) {
  const n = ++seq;
  const it = { title: `Synthetic golden-docs aux item ${n}`, seen: ago(3 * HOUR), state: "pending", ...over };
  return Number(env.DB.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, published, category,
      nm_first_seen, ingested_at, state, attempts, coverage_subject) VALUES (?, 'syn_src_gd_aux', 'synthwing', 'Synthwing', 'private', ?, ?, ?, NULL, ?, ?, ?, 0, 0)`)
    .run(900 + n, `https://example.com/syn/gd-aux/${n}`, it.title, ago(4 * HOUR), it.seen, it.seen, it.state).lastInsertRowid);
}
function auxGrade(env, itemId, score, band) {
  const id = Number(env.DB.db.prepare(`INSERT INTO aux_grades (item_id, run_id, entity, covered_ticker, score, band, why, reads_through, flags,
      confidence, read_source, graded_at) VALUES (?, 'syn_aux_gd_prev', 'Synthwing', NULL, ?, ?, 'Synthetic aux why', '[]', '["reason:material"]', 0.7, 1, ?)`)
    .run(itemId, score, band, ago(2 * HOUR)).lastInsertRowid);
  env.DB.db.prepare("UPDATE aux_items SET state = 'graded', grade_id = ? WHERE id = ?").run(id, itemId);
  return id;
}
const coverageLabel = (env, itemId, label, ticker, gradeId, at) => env.DB.db.prepare(
  "INSERT INTO feedback (item_id, label, ticker, grade_id, note, created_at) VALUES (?, ?, ?, ?, 'Synthetic label note', ?)").run(itemId, label, ticker, gradeId, at);

// A usable stored document for a golden item, once the golden_docs table exists (absent on the base commit).
function prose(chars, seed) {
  let s = "", k = seed;
  while (s.length < chars) { s += `Synthetic golden sentence ${k} reports orders of $${k}.5 million and a margin of ${k % 40}% for the period. `; k++; }
  return s.slice(0, chars);
}
function goldenDoc(env, goldenId, excerpt, seed) {
  const has = env.DB.rows("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'golden_docs'")[0].n;
  if (!has) return;
  const body = `${excerpt}\n\n${prose(9_000, seed)}`;
  const cut = { v: 1, budget: 2500, chars_in: body.length, chars_out: excerpt.length, anchored: 1, tail_chars: 0, tail_sections: 0, sent_total: 9,
    sent_kept: 1, sent_long: 0, figs_doc: 9, figs_out: 8, items_doc: 0, items_out: 0, cut_any: 1, rebuilt: 1, source_kind: "page", items_out_list: [] };
  env.DB.db.prepare(`INSERT INTO golden_docs (universe_id, golden_id, source_kind, origin, from_doc_id, captured_at, sha, full_chars, chars, bytes,
      truncated, excerpt_sha, rebuilt, cut_json, parts_json, body) VALUES ('u1', ?, 'page', 'read', NULL, ?, ?, ?, ?, ?, 0, ?, 1, ?, '{}', ?)`)
    .run(goldenId, ago(DAY), sha(body), body.length, body.length, Buffer.byteLength(body), sha(excerpt), JSON.stringify(cut), body);
}

// --- Scenarios -----------------------------------------------------------------------------------
async function readRoutes(env) {
  const out = {};
  const a = coverageItem(env, { seen: ago(7 * HOUR), excerpt: "Synthetic served excerpt for the first item." }); const ga = coverageGrade(env, a, { score: 44 });
  const b = coverageItem(env, { seen: ago(6 * HOUR) }); const gb = coverageGrade(env, b, { score: 86 });
  coverageLabel(env, a, "medium", T, ga, ago(50 * MIN));
  coverageLabel(env, b, "high", T, gb, ago(40 * MIN));
  const x = auxItem(env, { seen: ago(7 * HOUR) }); auxGrade(env, x, 47, "borderline");
  for (const p of ["/v1/labels", `/v1/recent?ticker=${T}`, "/v1/recent", "/v1/aux/recent", "/v1/aux/labels", "/v1/stats"]) {
    out[`GET ${p.replace(T, "TST")}`] = await send(env, "GET", p);
  }
  out["POST /v1/replay/claim (none armed)"] = await send(env, "POST", "/v1/replay/claim", { limit: 5, run_id: "syn_run_gd_idle_none" });
  return out;
}

const coverageFileGrade = (id, over = {}) => ({ item_id: id, score: 78, why: "Synthetic reason", read_source: true, confidence: 0.8,
  flags: ["reason:material"], ...over });
const auxFileGrade = (id, over = {}) => ({ item_id: id, entity: "Synthwing", score: 74, band: "digest", event_type: "contract",
  why: "Synthetic aux reason", reads_through: [], flags: ["reason:material"], confidence: 0.8, read_source: true, dup_of: null, covered_ticker: null, ...over });

async function writeRoutes(env) {
  const out = {};
  const ids = [coverageItem(env, { seen: ago(4 * HOUR), excerpt: "Synthetic excerpt of a claimed item." }), coverageItem(env, { seen: ago(3 * HOUR) })];
  const claim = await send(env, "POST", "/v1/queue/claim", { limit: 10, run_id: "syn_run_gd", model: "syn-model" });
  out["POST /v1/queue/claim"] = claim;
  const cid = JSON.parse(claim.text).claim_id;
  out["POST /v1/grades"] = await send(env, "POST", "/v1/grades", { claim_id: cid, run_id: "syn_run_gd", model: "syn-model",
    grades: [coverageFileGrade(ids[0]), coverageFileGrade(ids[1], { score: 46 })] });
  const auxIds = [auxItem(env, { seen: ago(4 * HOUR) }), auxItem(env, { seen: ago(3 * HOUR) })];
  const auxClaim = await send(env, "POST", "/v1/aux/claim", { limit: 10, run_id: "syn_run_gd_aux", model: "syn-model" });
  out["POST /v1/aux/claim"] = auxClaim;
  const acid = JSON.parse(auxClaim.text).claim_id;
  out["POST /v1/aux/grades"] = await send(env, "POST", "/v1/aux/grades", { claim_id: acid, run_id: "syn_run_gd_aux", model: "syn-model",
    grades: [auxFileGrade(auxIds[0]), auxFileGrade(auxIds[1], { score: 28, band: "reject", flags: ["reason:noise"] })] });
  return out;
}

const GOLDEN_EXCERPTS = ["Synthetic golden excerpt one: orders of $3.5 million were signed.", "Synthetic golden excerpt two: a margin of 12% for the period."];
async function replayRoutes(env) {
  const out = {};
  const golden = env.DB.db.prepare(`INSERT INTO golden_items (code, class, basis, ticker, source_key, role, affects, title, url, published, first_seen,
      first_seen_rule, excerpt, excerpt_status, admit, expect, ref, note, active, added_at) VALUES (?, 'anchor', 'rule', ?, 'syn_src_gd_gold', NULL, NULL, ?, ?, ?, ?,
      'published_plus_1h', ?, 'ok', NULL, ?, NULL, 'Synthetic golden note', 1, ?)`);
  const g1 = Number(golden.run("SYNGD1", T, "Synthetic golden one", "https://example.com/syn/gd-gold/1", "2026-03-03T00:00:00Z", "2026-03-03T01:00:00Z",
    GOLDEN_EXCERPTS[0], JSON.stringify({ [T]: [40, 60] }), ago(DAY)).lastInsertRowid);
  const g2 = Number(golden.run("SYNGD2", T, "Synthetic golden two", "https://example.com/syn/gd-gold/2", "2026-03-04T00:00:00Z", "2026-03-04T01:00:00Z",
    GOLDEN_EXCERPTS[1], JSON.stringify({ [T]: [70, 90] }), ago(DAY)).lastInsertRowid);
  goldenDoc(env, g1, GOLDEN_EXCERPTS[0], 1);
  goldenDoc(env, g2, GOLDEN_EXCERPTS[1], 50);
  env.DB.db.prepare("INSERT INTO runs (id, started_at, last_seen_at, claimed) VALUES ('syn_run_gd_idle', ?, ?, 0)").run(ago(MIN), ago(MIN));
  const armed = await send(env, "POST", "/v1/admin/replay", { action: "arm", kind: "baseline" }, "admin");
  assert.equal(armed.status, 200, armed.text);
  const rc = await send(env, "POST", "/v1/replay/claim", { limit: 10, run_id: "syn_run_gd_idle", local: { live: R.RUBRIC_VERSION } });
  out["POST /v1/replay/claim"] = rc;
  const c = JSON.parse(rc.text);
  assert.deepEqual(c.items.map((i) => i.item_id), [g1, g2], "both golden items are claimed");
  const more =(over = {}) => ({ pipeline: "replay", item_id: g1, claim_id: c.claim_id, run_id: "syn_run_gd_idle", ...over });
  out["POST /v1/more (replay, map)"] = await send(env, "POST", "/v1/more", more());
  out["POST /v1/more (replay, window)"] = await send(env, "POST", "/v1/more", more({ window: 1 }));
  out["POST /v1/more (replay, other claim)"] = await send(env, "POST", "/v1/more", more({ claim_id: "syn-claim-gd-other", window: 1 }));
  out[MALFORMED] = await send(env, "POST", "/v1/more", { pipeline: "replay", item_id: "x", claim_id: c.claim_id });
  const grade = (id, score) => ({ item_id: id, score, why: "Synthetic", read_source: true, confidence: 0.7, flags: ["reason:material"] });
  out["POST /v1/replay/grades"] = await send(env, "POST", "/v1/replay/grades", { claim_id: c.claim_id, run_id: "syn_run_gd_idle",
    rubric_version: c.rubric_version, model: "syn-model", grades: [grade(g1, 52), grade(g2, 93)] });
  out["POST /v1/more (replay, after the grades)"] = await send(env, "POST", "/v1/more", more({ item_id: g2, window: 1 }));
  out["POST /v1/nope"] = await send(env, "POST", "/v1/nope", more());
  return out;
}

const freshEnv = (extra, seen) => ({ DB: zenithDb(), NEWS: newsDb(), ...TOKENS, ...extra, seen });
async function digests(extra = {}) {
  seq = 0;
  const seen = [];
  const got = await fixedClock(async () => {
    const all = {};
    for (const scenario of [readRoutes, writeRoutes, replayRoutes]) Object.assign(all, await scenario(freshEnv(extra, seen)));
    return Object.fromEntries(Object.entries(all).map(([k, r]) => [k, `${r.status} ${sha(`${r.ct}\n${r.cc}\n${normalize(r.text)}`)}`]));
  });
  return { got, seen };
}

const GOLDEN_DOCS = /\bgolden_docs\b/;

test("GK-0: every grader route answers the bytes recorded on the base commit, with usable golden documents present", async () => {
  assert.ok(T && T2, "two plain covered tickers");
  const { got, seen } = await digests();
  if (process.env.GOLDEN_DOCS_BYTES_RECORD === "1") {
    writeFileSync(FIXTURE, `${JSON.stringify({ about: "GK-0 (test/golden-docs-bytes.test.js): status and SHA-256 of each grader route's answer, synthetic rows, recorded on the base commit", digests: got }, null, 1)}\n`);
  }
  const want = JSON.parse(readFileSync(FIXTURE, "utf8")).digests;
  assert.deepEqual(Object.keys(got).sort(), Object.keys(want).sort(), "the same routes");
  for (const [route, digest] of Object.entries(want)) assert.equal(got[route], digest, route);
  assert.equal(got["POST /v1/more (replay, window)"], got["POST /v1/nope"], "a replay more request of a non-grounding replay is the unknown-path 404");
  assert.ok(seen.length > 0, "the spy saw the routes' statements");
  assert.deepEqual(seen.filter((q) => GOLDEN_DOCS.test(q)), [], "no grader route reads golden_docs");
});

test("GK-0: with GROUND_REPLAY off or unknown, the same bytes and no statement naming golden_docs", async () => {
  const want = JSON.parse(readFileSync(FIXTURE, "utf8")).digests;
  for (const extra of SWITCH_VALUES) {
    const { got, seen } = await digests(extra);
    assert.deepEqual(got, want, JSON.stringify(extra));
    assert.deepEqual(seen.filter((q) => GOLDEN_DOCS.test(q)), [], JSON.stringify(extra));
  }
});

test("GK-0: with GROUND_REPLAY on and no grounding arm, the replay claim, grades and more answers are unchanged", async () => {
  const want = JSON.parse(readFileSync(FIXTURE, "utf8")).digests;
  const { got, seen } = await digests({ GROUND_REPLAY: "on" });
  for (const [route, digest] of Object.entries(want)) if (route !== MALFORMED) assert.equal(got[route], digest, route);
  assert.deepEqual(seen.filter((q) => GOLDEN_DOCS.test(q)), [], "no statement names golden_docs without an arm");
});
