// Duplicates under their original (DUP_FOLD): what the grader is shown never changes, and with
// DUP_FOLD=off every view the fold touches answers the bytes it answered before the fold existed.
//   DF-0: test/fixtures/dup-fold-bytes.json holds, for one synthetic fixture, the status and SHA-256
//         of every grader route's answer, and of both feeds, portal Today, /v1/item and /p/item, with
//         the SHA-256 of the SQL texts each of those views prepared. It was recorded on the commit
//         before the fold existed (DF_RECORD=1 rewrites it); later commits only compare. When the near-miss strip
//         was removed from Today (owner, 2026-12-02), its two views /p/today and /p/today?rejects=1 were re-pinned
//         by hand to what 719156b answers with the strip cut out of <main> and its one statement left out (checked
//         on 719156b); every grader route digest and every other view stayed as recorded.
//   DF-1: the grader routes answer the recorded bytes with DUP_FOLD unset, off, on or any other value.
//   DF-2: with DUP_FOLD off (any case or spacing) every recorded view digest is equal.
// Synthetic rows only (example.com, syn_* sources and run ids). Two covered tickers picked from the
// bundled covered.json at run time are written TST / TS2 before hashing, the whole covered list
// "COVERED", its inlined SQL list (UNIVERSE), and the bundle's rubric versions r-VERSION / a-VERSION.
// Fixed clock (mock.timers, Date only) and a fixed crypto.randomUUID. Every request passes a ctx
// whose waitUntil promises are awaited before the next request. Portal pages hash their <main> only.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { withOldAuxOrder } from "./helpers/aux-order.js";
import { readFileSync, writeFileSync } from "node:fs";
import { hookJsonImports, zenithDb, newsDb } from "./helpers/worker-env.js";
import { TOKENS, sessionCookie } from "./helpers/portal.js";

hookJsonImports();
const { default: worker } = await import("../worker/src/index.js");
const R = await import("../worker/src/rubric.generated.js");
const { universeSql } = await import("../worker/src/lib.js");
const { default: COVERED } = await import("../worker/src/covered.json", { with: { type: "json" } });

const FIXTURE = new URL("./fixtures/dup-fold-bytes.json", import.meta.url);
const ABOUT = "DF-0 (test/dup-fold-grader-bytes.test.js): status and SHA-256 of each grader route and of each view the fold touches, synthetic rows, recorded before the fold existed";
// Two covered tickers in plain letters (safe to replace on word boundaries); T has a sheet.
const PLAIN = COVERED.tickers.filter((t) => /^[A-Z]{3,5}$/.test(t));
const T = PLAIN.find((t) => R.COMPANIES[t]);
const T2 = PLAIN.find((t) => t !== T);
const UNIVERSE = universeSql(COVERED.tickers);
// A fixed "now": a Wednesday, 12:00 ET (EDT), so rows first seen up to 11 hours ago are in Today's range.
const NOW = Date.parse("2026-03-18T16:00:00.000Z");
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const ago = (ms) => new Date(NOW - ms).toISOString();
const sha = (s) => createHash("sha256").update(s).digest("hex");

// Every covered ticker had a sheet when the fixture was recorded. A covered ticker with no sheet yet is
// taken out of the portal's ticker links, and the sheet list (GET /v1/rubric tickers) is written
// "COVERED", as it was when the two lists were equal.
const NO_SHEET = COVERED.tickers.filter((t) => !R.COMPANIES[t]);
const SHEETED = JSON.stringify(COVERED.tickers.filter((t) => R.COMPANIES[t]));

function normalize(text) {
  let s = text.split(UNIVERSE).join("(UNIVERSE)");
  s = s.split(JSON.stringify(COVERED.tickers)).join('"COVERED"');
  if (NO_SHEET.length) {
    s = s.split(SHEETED).join('"COVERED"');
    for (const t of NO_SHEET) s = s.split(`<li><a href="/p/c/${t}">${t}</a></li>`).join("");
  }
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
async function send(env, method, path, body, role = "grader", headers = {}) {
  const init = { method, headers: { ...(role ? { authorization: `Bearer ${BEARER[role]}` } : {}), "content-type": "application/json", ...headers } };
  if (body !== undefined) init.body = JSON.stringify(body);
  const pending = [];
  const r = await worker.fetch(new Request(`https://zenith.example.com${path}`, init), env, { waitUntil: (p) => { pending.push(p); } });
  const out = { status: r.status, ct: r.headers.get("content-type"), cc: r.headers.get("cache-control"), text: await r.text() };
  await Promise.all(pending);
  return out;
}

// A D1 wrapper that records every prepared statement's SQL text.
function spyDb(d) {
  const seen = [];
  return { seen, db: d.db, rows: (...a) => d.rows(...a), exec: (s) => d.exec(s),
    batch: (stmts) => { seen.push("batch"); return d.batch(stmts); },
    prepare(sql) { seen.push(sql); return d.prepare(sql); } };
}

// --- Synthetic rows ------------------------------------------------------------------------------
let seq = 0;
function coverageItem(env, over = {}) {
  const n = ++seq;
  const it = { ticker: T, source_key: "syn_src_cov", title: `Synthetic coverage item ${n}`, seen: ago(3 * HOUR), state: "pending", excerpt: null, ...over };
  const published = "published" in over ? over.published : new Date(Date.parse(it.seen) - HOUR).toISOString();
  const id = Number(env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified,
      ingested_at, state, skip_reason, attempts, role, affects, excerpt, excerpt_status) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 1, ?, ?, NULL, 0, NULL, NULL, ?, ?)`)
    .run(500 + n, it.source_key, it.ticker, `https://example.com/syn/cov/${n}`, it.title, published, it.seen, it.seen, it.state,
      it.excerpt, it.excerpt ? "ok" : null).lastInsertRowid);
  if (it.held) env.DB.db.prepare("UPDATE items SET admit = 'seed_window', released_at = NULL WHERE id = ?").run(id);
  return id;
}
function coverageGrade(env, itemId, over = {}) {
  const own = env.DB.rows("SELECT ticker FROM items WHERE id = ?", itemId)[0].ticker;
  const g = { ticker: own, score: 72, run_id: "syn_run_prev", at: ago(2 * HOUR), dup_of: null, ...over };
  const band = g.band ?? (g.score == null ? "duplicate" : g.score >= 90 ? "lead" : g.score >= 70 ? "digest" : g.score >= 40 ? "borderline" : "reject");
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
  const id = Number(env.DB.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, published, category,
      nm_first_seen, ingested_at, state, attempts, coverage_subject, excerpt, excerpt_status) VALUES (?, ?, ?, ?, 'private', ?, ?, ?, NULL, ?, ?, ?, 0, 0, ?, ?)`)
    .run(900 + n, it.source_key, it.entity_key, it.entity_name, `https://example.com/syn/aux/${n}`, it.title, ago(4 * HOUR), it.seen, it.seen,
      it.state, it.excerpt, it.excerpt ? "ok" : null).lastInsertRowid);
  if (it.held) env.DB.db.prepare("UPDATE aux_items SET admit = 'seed_window', released_at = NULL WHERE id = ?").run(id);
  return id;
}
function auxGrade(env, itemId, score, band, dupOf = null) {
  const id = Number(env.DB.db.prepare(`INSERT INTO aux_grades (item_id, run_id, entity, covered_ticker, score, band, why, reads_through, flags,
      confidence, read_source, dup_of, graded_at) VALUES (?, 'syn_aux_prev', 'Synthwing', NULL, ?, ?, 'Synthetic aux why', '[]', '["reason:material"]', 0.7, 1, ?, ?)`)
    .run(itemId, score, band, dupOf, ago(2 * HOUR)).lastInsertRowid);
  env.DB.db.prepare("UPDATE aux_items SET state = 'graded', grade_id = ? WHERE id = ?").run(id, itemId);
  return id;
}
const coverageLabel = (env, itemId, label, ticker, gradeId, at) => env.DB.db.prepare(
  "INSERT INTO feedback (item_id, label, ticker, grade_id, note, created_at) VALUES (?, ?, ?, ?, 'Synthetic label note', ?)").run(itemId, label, ticker, gradeId, at);
const auxLabel = (env, itemId, label, gradeId, at) => env.DB.db.prepare(
  "INSERT INTO aux_feedback (item_id, label, grade_id, note, created_at) VALUES (?, ?, ?, 'Synthetic label note', ?)").run(itemId, label, gradeId, at);
const skip = (env, table, id) => env.DB.db.prepare(`UPDATE ${table} SET state = 'skipped', skip_reason = 'synthetic' WHERE id = ?`).run(id);
const mute = (env, key) => env.DB.db.prepare("INSERT INTO source_prefs (source_key, action, updated_at) VALUES (?, 'mute', ?)").run(key, ago(DAY));

// --- Grader route scenarios ------------------------------------------------------------------------
// Read routes over rows that hold duplicates of every kind: labels, recent, aux recent and labels,
// stats, and the replay claim with no replay armed.
async function readRoutes(env) {
  const out = {};
  const a = coverageItem(env, { seen: ago(7 * HOUR) }); const ga = coverageGrade(env, a, { score: 44 });
  const b = coverageItem(env, { seen: ago(6 * HOUR) }); const gb = coverageGrade(env, b, { score: 86 });
  const c = coverageItem(env, { seen: ago(5 * HOUR) }); const gc = coverageGrade(env, c, { score: 91, run_id: "syn_run_c" });
  const gc2 = coverageGrade(env, c, { ticker: T2, score: 70, run_id: "syn_run_c" });
  const rej = coverageItem(env, { seen: ago(5 * HOUR) }); coverageGrade(env, rej, { score: 18 });
  for (const dupOf of [String(b), String(rej), "999999", "syn_x"]) coverageGrade(env, coverageItem(env, { seen: ago(2 * DAY) }), { score: null, dup_of: dupOf });
  const e = coverageItem(env, { seen: ago(4 * DAY) }); const ge = coverageGrade(env, e, { score: 55 });
  coverageItem(env, { seen: ago(HOUR) });
  coverageLabel(env, a, "medium", T, ga, ago(50 * MIN));
  coverageLabel(env, b, "high", T, gb, ago(40 * MIN));
  coverageLabel(env, c, "noise", T2, gc2, ago(30 * MIN));
  coverageLabel(env, e, "too_low", T, ge, ago(20 * MIN));
  coverageLabel(env, c, "too_high", T, gc, ago(4 * MIN));
  const x = auxItem(env, { seen: ago(7 * HOUR) }); const gx = auxGrade(env, x, 47, "borderline");
  const y = auxItem(env, { seen: ago(6 * HOUR) }); const gy = auxGrade(env, y, 83, "digest");
  const ar = auxItem(env, { seen: ago(6 * HOUR) }); auxGrade(env, ar, 21, "reject");
  auxGrade(env, auxItem(env, { seen: ago(5 * HOUR) }), null, "duplicate", y);
  auxGrade(env, auxItem(env, { seen: ago(5 * HOUR) }), null, "duplicate", ar);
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

// Claim and submit in both pipelines (accepted, duplicate, cross-ticker, rejected, resubmitted, a 400,
// an admin grade with no claim), then the headline pass over what they graded.
async function writeRoutes(env) {
  const out = {};
  const ids = [
    coverageItem(env, { seen: ago(3 * HOUR), excerpt: "Synthetic excerpt text for the first card." }),
    coverageItem(env, { seen: ago(2 * HOUR), excerpt: "Synthetic excerpt text for the second card." }),
    coverageItem(env, { seen: ago(HOUR) }),
    coverageItem(env, { seen: ago(50 * MIN) }),
  ];
  const auxIds = [auxItem(env, { seen: ago(3 * HOUR), excerpt: "Synthetic aux excerpt." }), auxItem(env, { seen: ago(2 * HOUR) }), auxItem(env, { seen: ago(HOUR) })];
  const claim = await send(env, "POST", "/v1/queue/claim", { limit: 10, run_id: "syn_run_df", model: "syn-model" });
  out["POST /v1/queue/claim"] = claim;
  const cid = JSON.parse(claim.text).claim_id;
  const file = { claim_id: cid, run_id: "syn_run_df", model: "syn-model", grades: [
    coverageFileGrade(ids[0], { headline: "Synthetic headline for the first card", tag: "News" }),
    coverageFileGrade(`${ids[0]}#${T2}`, { score: 71, flags: ["reason:material", `also:${T2}`] }),
    coverageFileGrade(ids[1], { score: 22, flags: ["reason:noise"] }),
    coverageFileGrade(ids[2], { score: null, flags: ["reason:duplicate"], dup_of: String(ids[1]) }),
    coverageFileGrade(ids[3], { score: 140 })] };
  out["POST /v1/grades"] = await send(env, "POST", "/v1/grades", file);
  out["POST /v1/grades (resubmitted)"] = await send(env, "POST", "/v1/grades", file);
  out["POST /v1/grades (400 no claim)"] = await send(env, "POST", "/v1/grades", { run_id: "syn_run_df", grades: [coverageFileGrade(ids[3])] });
  out["POST /v1/grades (admin)"] = await send(env, "POST", "/v1/grades", { grades: [coverageFileGrade(ids[3], { score: 62 })] }, "admin");
  const auxClaim = await send(env, "POST", "/v1/aux/claim", { limit: 10, run_id: "syn_run_df_aux", model: "syn-model" });
  out["POST /v1/aux/claim"] = auxClaim;
  const acid = JSON.parse(auxClaim.text).claim_id;
  const auxFile = { claim_id: acid, run_id: "syn_run_df_aux", model: "syn-model",
    grades: [auxFileGrade(auxIds[0], { headline: "Synthetic aux headline for one card", tag: "News" }),
      auxFileGrade(auxIds[1], { score: 28, band: "reject", flags: ["reason:noise"] }),
      auxFileGrade(auxIds[2], { score: null, band: "duplicate", flags: ["reason:duplicate"], dup_of: auxIds[1] })] };
  out["POST /v1/aux/grades"] = await send(env, "POST", "/v1/aux/grades", auxFile);
  out["POST /v1/aux/grades (resubmitted)"] = await send(env, "POST", "/v1/aux/grades", auxFile);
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
  const g1 = Number(golden.run("SYNDF1", T, "Synthetic golden one", "https://example.com/syn/gold/1", "2026-03-03T00:00:00Z", "2026-03-03T01:00:00Z",
    JSON.stringify({ [T]: [40, 60] }), ago(DAY)).lastInsertRowid);
  const g2 = Number(golden.run("SYNDF2", T, "Synthetic golden two", "https://example.com/syn/gold/2", "2026-03-04T00:00:00Z", "2026-03-04T01:00:00Z",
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
  for (const p of ["/v1/rubric", `/v1/rubric/${T}`, "/v1/rubric/peers", "/v1/rubric/aux"]) out[`GET ${p.replace(T, "TST")}`] = await send(env, "GET", p);
  return out;
}

// --- The views the fold touches --------------------------------------------------------------------
// One fixture: originals with valid duplicates (one pinned Lead, one undated Lead shown as Digest, one
// waiting for a grade), and a duplicate of a Reject, of another duplicate, of a missing item, of
// itself, of a malformed id, of a skipped, a held, a muted and a no-longer-covered original; muted,
// skipped and held duplicates and a superseded duplicate grade; labels; the same in the aux pipeline.
function seedViews(env) {
  const c = {}, a = {};
  mute(env, "syn_m");
  const cov = (k, over, grade) => { c[k] = coverageItem(env, over); if (grade) c[`g_${k}`] = coverageGrade(env, c[k], grade); return c[k]; };
  const dup = (k, of, over = {}) => cov(k, { seen: ago(2 * HOUR), ...over }, { score: null, dup_of: String(of) });
  cov("o1", { seen: ago(5 * HOUR) }, { score: 76 });
  dup("d1a", c.o1, { seen: ago(4 * HOUR) });
  dup("d1b", c.o1, { seen: ago(3 * HOUR), source_key: "syn_src_dup" });
  dup("d1m", c.o1, { source_key: "syn_m" });
  dup("d1s", c.o1); skip(env, "items", c.d1s);
  dup("d1h", c.o1, { held: true });
  cov("d1x", { seen: ago(150 * MIN) }, { score: null, dup_of: String(c.o1) }); coverageGrade(env, c.d1x, { score: 58, run_id: "syn_run_later" });
  cov("oL", { seen: ago(6 * HOUR) }, { score: 93 });
  dup("dL", c.oL, { seen: ago(90 * MIN) });
  cov("oU", { seen: ago(7 * HOUR), published: null }, { score: 91 });
  dup("dU", c.oU, { seen: ago(80 * MIN) });
  cov("oW", { seen: ago(8 * HOUR) });
  dup("dW", c.oW, { seen: ago(70 * MIN) });
  cov("oR", { seen: ago(9 * HOUR) }, { score: 22 });
  dup("dR", c.oR, { seen: ago(60 * MIN) });
  dup("dD", c.d1a, { seen: ago(55 * MIN) });
  cov("dM", { seen: ago(50 * MIN) }, { score: null, dup_of: "999999" });
  cov("dX", { seen: ago(45 * MIN) }, { score: null, dup_of: "syn_x" });
  cov("dS", { seen: ago(40 * MIN) }); c.g_dS = coverageGrade(env, c.dS, { score: null, dup_of: String(c.dS) });
  cov("oS", { seen: ago(10 * HOUR) }, { score: 55 }); skip(env, "items", c.oS);
  dup("dHs", c.oS, { seen: ago(35 * MIN) });
  cov("oH", { seen: ago(10 * HOUR), held: true }, { score: 66 });
  dup("dHh", c.oH, { seen: ago(30 * MIN) });
  cov("oM", { seen: ago(10 * HOUR), source_key: "syn_m" }, { score: 80 });
  dup("dHm", c.oM, { seen: ago(25 * MIN) });
  cov("oO", { seen: ago(10 * HOUR), ticker: "SYNQX" }, { score: 70 });
  dup("dHo", c.oO, { seen: ago(20 * MIN) });
  cov("b2", { seen: ago(3 * DAY), ticker: T2 }, { score: 64 });
  dup("db2", c.b2, { seen: ago(2 * DAY), ticker: T2 });
  cov("w", { seen: ago(15 * MIN) });
  coverageLabel(env, c.o1, "medium", T, c.g_o1, ago(MIN));
  coverageLabel(env, c.dR, "high", T, c.g_dR, ago(2 * MIN));
  const aux = (k, over, score, band, dupOf = null) => { a[k] = auxItem(env, over); if (band) a[`g_${k}`] = auxGrade(env, a[k], score, band, dupOf); return a[k]; };
  aux("o1", { seen: ago(5 * HOUR) }, 78, "digest");
  aux("d1a", { seen: ago(4 * HOUR) }, null, "duplicate", a.o1);
  aux("d1b", { seen: ago(3 * HOUR), source_key: "syn_m" }, null, "duplicate", a.o1);
  aux("oR", { seen: ago(6 * HOUR) }, 25, "reject");
  aux("dR", { seen: ago(2 * HOUR) }, null, "duplicate", a.oR);
  aux("dM", { seen: ago(90 * MIN) }, null, "duplicate", 999999);
  aux("oH", { seen: ago(7 * HOUR), held: true }, 70, "digest");
  aux("dH", { seen: ago(80 * MIN) }, null, "duplicate", a.oH);
  aux("dD", { seen: ago(70 * MIN) }, null, "duplicate", a.d1a);
  aux("w", { seen: ago(15 * MIN) });
  auxLabel(env, a.o1, "medium", a.g_o1, ago(MIN));
  return { c, a };
}

const FEEDS = ["min_score=70", "min_score=60", "order=newest", "order=newest&limit=3", "unlabeled=1&order=newest", "sort=to_label",
  "include_duplicates=1&order=newest", "include_duplicates=1&min_score=60", ""];
const TODAY = ["/p/today", "/p/today?range=14d", "/p/today?rejects=1"];
// Each view path, keyed with symbolic ids so the keys do not depend on the database.
function viewPaths({ c, a }) {
  const out = [];
  for (const q of FEEDS) out.push([`/v1/feed?${q}`, `/v1/feed?${q}`]);
  for (const q of ["ticker=TICKER&order=newest", "ticker=TICKER&min_score=60"]) out.push([`/v1/feed?${q}`, `/v1/feed?${q.replace("TICKER", T)}`]);
  for (const q of FEEDS) out.push([`/v1/aux/feed?${q}`, `/v1/aux/feed?${q}`]);
  out.push(["/v1/aux/feed?entity=synthwing&order=newest", "/v1/aux/feed?entity=synthwing&order=newest"]);
  for (const p of TODAY) out.push([p, p]);
  for (const [k, kind, id] of [["o1", "coverage", c.o1], ["dR", "coverage", c.dR], ["d1a", "coverage", c.d1a], ["aux o1", "aux", a.o1], ["aux dR", "aux", a.dR]]) {
    out.push([`/v1/item?kind=${kind}&id=<${k}>`, `/v1/item?kind=${kind}&id=${id}`]);
    out.push([`/p/item?kind=${kind}&id=<${k}>`, `/p/item?kind=${kind}&id=${id}`]);
  }
  return out;
}

const freshEnv = (extra = {}) => ({ DB: zenithDb(), NEWS: newsDb(), ...TOKENS, LABEL_REMOVE: "off", ...extra }); // LABEL_REMOVE=off: the base's label reads (label removal: test/label-remove.test.js)
const mainOf = (text) => /<main>.*<\/main>/s.exec(text)?.[0] ?? text;

async function graderDigests(extra = {}) {
  seq = 0;
  return fixedClock(async () => {
    const all = {};
    for (const scenario of [readRoutes, writeRoutes, replayRoutes]) Object.assign(all, await scenario(freshEnv(extra)));
    return Object.fromEntries(Object.entries(all).map(([k, r]) => [k, `${r.status} ${sha(`${r.ct}\n${r.cc}\n${normalize(r.text)}`)}`]));
  });
}

async function viewDigests(extra = {}) {
  seq = 0;
  return fixedClock(async () => {
    const env = freshEnv(extra);
    const ids = seedViews(env);
    const cookie = await sessionCookie(env, NOW);
    const out = {};
    for (const [key, path] of viewPaths(ids)) {
      const spy = spyDb(env.DB);
      const e = { ...env, DB: spy };
      const portal = path.startsWith("/p/");
      const r = portal ? await send(e, "GET", path, undefined, null, { cookie }) : await send(e, "GET", path, undefined, "app");
      assert.equal(r.status, 200, `${key}: ${r.text.slice(0, 200)}`);
      out[key] = { body: `${r.status} ${sha(normalize(portal ? mainOf(r.text) : `${r.ct}\n${r.cc}\n${asRecorded(path, r.text)}`))}`,
        sql: sha(normalize(withOldAuxOrder(spy.seen.filter((sql) => !LATER_READS.some((re) => re.test(sql))).join("\n;\n")))) };
    }
    return out;
  });
}

// The item record gained parts after this recording: the document store's `documents` key and the cut record's `cuts` key, each with one metadata read,
// and the full grader notes (FULL_WHY): the `fullwhys` key, `why_full` on each grade (the item's and its twin's) and
// one read of grade_full_whys; what the grader read with the more route (MORE_VIEW): the `reads` key and one
// read of more_reads; and the check results (CHECKS_PAGE): the `checks` key and its read of grade_checks.
// Each has its own tests. They are taken out before the digest, so the recording still pins every other byte and
// every statement the views prepared when it was made.
const LATER_KEYS = ["documents", "cuts", "fullwhys", "reads", "checks"];
const LATER_GRADE_KEYS = ["why_full"];
const LATER_READS = [/\bFROM doc_texts\b/, /\bFROM doc_cuts\b/, /\bFROM grade_full_whys\b/, /\bFROM more_reads\b/, /\bFROM grade_checks\b/];
function asRecorded(path, text) {
  if (!path.startsWith("/v1/item?")) return text;
  const record = JSON.parse(text);
  assert.equal(JSON.stringify(record), text, "the item record is compact JSON, so taking a key out changes nothing else");
  for (const key of LATER_KEYS) delete record[key];
  for (const g of [...(record.grades || []), ...(record.twin?.grades || [])]) for (const key of LATER_GRADE_KEYS) delete g[key];
  return JSON.stringify(record);
}

function recorded() {
  return JSON.parse(readFileSync(FIXTURE, "utf8"));
}

test("DF-0: the fixture holds the grader routes' and the views' digests recorded before the fold existed", async () => {
  assert.ok(T && T2, "two plain covered tickers");
  assert.ok(!COVERED.tickers.includes("SYNQX"), "the no-longer-covered probe is not a covered ticker");
  const grader = await graderDigests({ DUP_FOLD: "off" });
  const views = await viewDigests({ DUP_FOLD: "off" });
  if (process.env.DF_RECORD === "1") writeFileSync(FIXTURE, `${JSON.stringify({ about: ABOUT, grader, views }, null, 1)}\n`);
  const want = recorded();
  assert.equal(want.about, ABOUT);
  assert.ok(Object.keys(want.grader).length >= 20 && Object.keys(want.views).length >= 30, "every route and view is recorded");
  assert.deepEqual(grader, want.grader);
  assert.deepEqual(views, want.views);
});

test("DF-1: every grader route answers the recorded bytes with DUP_FOLD unset, off, on or any other value", async () => {
  const want = recorded().grader;
  for (const value of [undefined, "off", "on", "OFF", " off ", "", "1", "no"]) {
    const got = await graderDigests(value === undefined ? {} : { DUP_FOLD: value });
    assert.deepEqual(Object.keys(got).sort(), Object.keys(want).sort(), `the same routes, DUP_FOLD=${JSON.stringify(value)}`);
    for (const [route, digest] of Object.entries(want)) assert.equal(got[route], digest, `${route} DUP_FOLD=${JSON.stringify(value)}`);
  }
});

test("DF-2: with DUP_FOLD off every view answers the recorded bytes and prepares the recorded SQL texts", async () => {
  const want = recorded().views;
  for (const value of ["off", "OFF", " Off "]) {
    const got = await viewDigests({ DUP_FOLD: value });
    assert.deepEqual(Object.keys(got).sort(), Object.keys(want).sort(), `the same views, DUP_FOLD=${JSON.stringify(value)}`);
    for (const [view, digest] of Object.entries(want)) assert.deepEqual(got[view], digest, `${view} DUP_FOLD=${JSON.stringify(value)}`);
  }
});
