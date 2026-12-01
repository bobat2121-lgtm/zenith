// The admin backfill of auto checks over past grades: POST /v1/admin/grade-checks.
// CA-B1: the grader routes answer the same bytes whatever the backfill did. The digests in
// test/fixtures/grade-checks-admin-grader-bytes.json were recorded on this branch's base commit, before the
// backfill route existed (GRADE_CHECKS_ADMIN_BYTES_RECORD=1 rewrites the file, on the base commit only); every
// later commit re-runs the test unchanged. Each scenario runs three times, with GRADE_CHECKS unset, "off" and
// "shadow"; between the grader calls the admin token asks for a real backfill and a dry one of each pipeline
// (their own answers are not recorded), and every run must give the recorded digests. Each digest is the
// status plus the SHA-256 of the response's content-type, cache-control and body text. Synthetic rows only
// (example.com, syn_* sources and run ids). Before hashing, two covered tickers picked from the bundled
// covered.json at run time are written TST / TS2, the whole covered list "COVERED" and the bundle's rubric
// versions r-VERSION / a-VERSION. Fixed clock (mock.timers, Date only) and a fixed crypto.randomUUID. Every
// request passes a ctx whose waitUntil promises are awaited before the next.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { hookJsonImports, zenithDb, newsDb, TOKENS } from "./helpers/worker-env.js";

hookJsonImports();
const { default: worker } = await import("../worker/src/index.js");
const R = await import("../worker/src/rubric.generated.js");
const { default: COVERED } = await import("../worker/src/covered.json", { with: { type: "json" } });

const FIXTURE = new URL("./fixtures/grade-checks-admin-grader-bytes.json", import.meta.url);
const PLAIN = COVERED.tickers.filter((t) => /^[A-Z]{3,5}$/.test(t));
const T = PLAIN.find((t) => R.COMPANIES[t]);
const T2 = PLAIN.find((t) => t !== T);
const NOW = Date.parse("2026-06-12T15:10:00.000Z");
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
  const it = { ticker: T, title: `Synthetic backfill item ${n}`, seen: ago(3 * HOUR), state: "pending", excerpt: null, ...over };
  return Number(env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified,
      ingested_at, state, skip_reason, attempts, role, affects, excerpt, excerpt_status) VALUES (?, 'syn_src_ca', ?, ?, ?, ?, NULL, ?, 1, ?, ?, NULL, 0, NULL, NULL, ?, ?)`)
    .run(700 + n, it.ticker, `https://example.com/syn/ca/${n}`, it.title, ago(4 * HOUR), it.seen, it.seen, it.state,
      it.excerpt, it.excerpt ? "ok" : null).lastInsertRowid);
}
function coverageGrade(env, itemId, over = {}) {
  const g = { score: 72, why: "Synthetic past why with $2.5 million", at: ago(2 * DAY), ...over };
  const band = g.score >= 90 ? "lead" : g.score >= 70 ? "digest" : g.score >= 40 ? "borderline" : "reject";
  const id = Number(env.DB.db.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, flags, confidence,
      read_source, graded_at) VALUES (?, ?, 'syn_run_ca_past', 'r-syn', 'syn-model', ?, ?, ?, '["reason:material"]', 0.75, 1, ?)`)
    .run(itemId, T, g.score, band, g.why, g.at).lastInsertRowid);
  env.DB.db.prepare("UPDATE items SET state = 'graded', grade_id = ? WHERE id = ?").run(id, itemId);
  return id;
}
function auxItem(env, over = {}) {
  const n = ++seq;
  const it = { title: `Synthetic backfill aux item ${n}`, seen: ago(3 * HOUR), state: "pending", excerpt: null, ...over };
  return Number(env.DB.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, published, category,
      nm_first_seen, ingested_at, state, attempts, coverage_subject, excerpt, excerpt_status) VALUES (?, 'syn_src_ca_aux', 'synthwing', 'Synthwing', 'private', ?, ?, ?, NULL, ?, ?, ?, 0, 0, ?, ?)`)
    .run(900 + n, `https://example.com/syn/ca-aux/${n}`, it.title, ago(4 * HOUR), it.seen, it.seen, it.state, it.excerpt, it.excerpt ? "ok" : null).lastInsertRowid);
}

const coverageFileGrade = (id, over = {}) => ({ item_id: id, score: 78, why: "Synthetic reason with orders of $1.4 million", read_source: true,
  confidence: 0.8, flags: ["reason:material"], ...over });
const auxFileGrade = (id, over = {}) => ({ item_id: id, entity: "Synthwing", score: 74, band: "digest", event_type: "contract",
  why: "Synthetic aux reason, up 12%", reads_through: [], flags: ["reason:material"], confidence: 0.8, read_source: true, dup_of: null,
  covered_ticker: null, ...over });

// The admin backfill of both pipelines, real then dry; its answers are not part of the record.
async function backfill(env) {
  for (const pipeline of ["coverage", "aux"]) {
    await send(env, "POST", "/v1/admin/grade-checks", { action: "backfill", pipeline, from_id: 0, limit: 200, dry_run: false }, "admin");
    await send(env, "POST", "/v1/admin/grade-checks", { action: "backfill", pipeline, from_id: 0, limit: 50 }, "admin");
  }
}

async function readRoutes(env, out, tag) {
  for (const p of ["/v1/labels", `/v1/recent?ticker=${T}`, "/v1/recent", "/v1/aux/recent", "/v1/aux/labels", "/v1/stats"]) {
    out[`GET ${p.replace(T, "TST")} (${tag})`] = await send(env, "GET", p);
  }
}

async function scenario(env) {
  const out = {};
  // Past grades with no stamp, and pending items for two coverage claims and one aux claim.
  const past = [coverageItem(env, { seen: ago(3 * DAY), excerpt: "Synthetic past excerpt: crews won orders worth $2.5 million this year." }),
    coverageItem(env, { seen: ago(3 * DAY) })];
  past.forEach((id, k) => coverageGrade(env, id, { score: 60 + 10 * k }));
  coverageItem(env, { seen: ago(3 * HOUR), excerpt: "Synthetic excerpt: the depot crews won orders worth $1.4 million." });
  coverageItem(env, { seen: ago(150 * MIN) });
  coverageItem(env, { seen: ago(2 * HOUR), excerpt: "Synthetic excerpt for a later card, rising 12% on the year." });
  const auxIds = [auxItem(env, { seen: ago(3 * HOUR), excerpt: "Synthetic aux excerpt: Synthwing sales rose 12% on the year." }), auxItem(env, { seen: ago(2 * HOUR) })];
  env.DB.db.prepare("INSERT INTO feedback (item_id, label, ticker, grade_id, note, created_at) VALUES (?, 'medium', ?, NULL, 'Synthetic label note', ?)")
    .run(past[0], T, ago(DAY));

  await readRoutes(env, out, "before");
  const c1 = await send(env, "POST", "/v1/queue/claim", { limit: 2, run_id: "syn_run_ca", model: "syn-model", rubric_version: "r-syn-given" });
  out["POST /v1/queue/claim (first)"] = c1;
  const { claim_id: cid1, items: got1 } = JSON.parse(c1.text);
  assert.equal(got1.length, 2, "the first claim serves two items");
  out["POST /v1/grades (first)"] = await send(env, "POST", "/v1/grades", { claim_id: cid1, run_id: "syn_run_ca", model: "syn-model", grades: [
    coverageFileGrade(got1[0].item_id, { headline: "Synthetic headline for the first card", tag: "News", magnitude_usd: 1400000,
      facts: [{ kind: "usd", value: 1400000, quote: "depot crews won orders worth $1.4 million", src: "excerpt" }], rules: ["core:4.2.1"] }),
    coverageFileGrade(got1[1].item_id, { score: 44, why: "Synthetic reason, nothing to count" })] });
  const ac = await send(env, "POST", "/v1/aux/claim", { limit: 10, run_id: "syn_run_ca_aux", model: "syn-model" });
  out["POST /v1/aux/claim"] = ac;
  out["POST /v1/aux/grades"] = await send(env, "POST", "/v1/aux/grades", { claim_id: JSON.parse(ac.text).claim_id, run_id: "syn_run_ca_aux", model: "syn-model",
    grades: [auxFileGrade(auxIds[0]), auxFileGrade(auxIds[1], { score: 28, band: "reject", flags: ["reason:noise"] })] });

  await backfill(env);
  await readRoutes(env, out, "after");
  const c2 = await send(env, "POST", "/v1/queue/claim", { limit: 2, run_id: "syn_run_ca", model: "syn-model", rubric_version: "r-syn-given" });
  out["POST /v1/queue/claim (second)"] = c2;
  const { claim_id: cid2, items: got2 } = JSON.parse(c2.text);
  assert.equal(got2.length, 1, "the second claim serves the last item");
  const file2 = { claim_id: cid2, run_id: "syn_run_ca", model: "syn-model", grades: [coverageFileGrade(got2[0].item_id, { why: "Synthetic reason, up 12%" })] };
  out["POST /v1/grades (second)"] = await send(env, "POST", "/v1/grades", file2);
  await backfill(env);
  out["POST /v1/grades (second, resubmitted)"] = await send(env, "POST", "/v1/grades", file2);
  out["POST /v1/grades (400 no claim)"] = await send(env, "POST", "/v1/grades", { run_id: "syn_run_ca", grades: [coverageFileGrade(got2[0].item_id)] });
  return out;
}

async function replayRoutes(env) {
  const out = {};
  const golden = env.DB.db.prepare(`INSERT INTO golden_items (code, class, basis, ticker, source_key, role, affects, title, url, published, first_seen,
      first_seen_rule, excerpt, excerpt_status, admit, expect, ref, note, active, added_at) VALUES (?, 'anchor', 'rule', ?, 'syn_src_ca_gold', NULL, NULL, ?, ?, ?, ?,
      'published_plus_1h', 'Synthetic golden excerpt with orders worth $2.2 million', 'ok', NULL, ?, NULL, 'Synthetic golden note', 1, ?)`);
  const g1 = Number(golden.run("SYNCA1", T, "Synthetic golden one", "https://example.com/syn/ca-gold/1", "2026-03-03T00:00:00Z", "2026-03-03T01:00:00Z",
    JSON.stringify({ [T]: [40, 60] }), ago(DAY)).lastInsertRowid);
  env.DB.db.prepare("INSERT INTO runs (id, started_at, last_seen_at, claimed) VALUES ('syn_run_ca_idle', ?, ?, 0)").run(ago(MIN), ago(MIN));
  const armed = await send(env, "POST", "/v1/admin/replay", { action: "arm", kind: "baseline" }, "admin");
  assert.equal(armed.status, 200, armed.text);
  await backfill(env);
  const rc = await send(env, "POST", "/v1/replay/claim", { limit: 10, run_id: "syn_run_ca_idle", local: { live: R.RUBRIC_VERSION } });
  out["POST /v1/replay/claim"] = rc;
  const c = JSON.parse(rc.text);
  out["POST /v1/replay/grades"] = await send(env, "POST", "/v1/replay/grades", { claim_id: c.claim_id, run_id: "syn_run_ca_idle",
    rubric_version: c.rubric_version, model: "syn-model", grades: [{ item_id: g1, score: 52, why: "Synthetic, worth $2.2 million", read_source: true,
      confidence: 0.7, flags: ["reason:material"] }] });
  return out;
}

const SWITCH = { unset: {}, off: { GRADE_CHECKS: "off" }, shadow: { GRADE_CHECKS: "shadow" } };
const freshEnv = (mode) => ({ DB: zenithDb(), NEWS: newsDb(), ...TOKENS, ...SWITCH[mode] });
async function digests(mode) {
  seq = 0;
  return fixedClock(async () => {
    const all = {};
    for (const run of [scenario, replayRoutes]) Object.assign(all, await run(freshEnv(mode)));
    return Object.fromEntries(Object.entries(all).map(([k, r]) => [k, `${r.status} ${sha(`${r.ct}\n${r.cc}\n${normalize(r.text)}`)}`]));
  });
}

test("CA-B1: every grader route answers the bytes recorded on the base commit, around admin backfills, with GRADE_CHECKS unset, off and shadow", async () => {
  assert.ok(T && T2, "two plain covered tickers");
  const unset = await digests("unset");
  if (process.env.GRADE_CHECKS_ADMIN_BYTES_RECORD === "1") {
    writeFileSync(FIXTURE, `${JSON.stringify({ about: "CA-B1 (test/grade-checks-admin.test.js): status and SHA-256 of each grader route's answer around admin backfills, synthetic rows, recorded on the base commit", digests: unset }, null, 1)}\n`);
  }
  const want = JSON.parse(readFileSync(FIXTURE, "utf8")).digests;
  for (const [mode, got] of [["unset", unset], ["off", await digests("off")], ["shadow", await digests("shadow")]]) {
    assert.deepEqual(Object.keys(got).sort(), Object.keys(want).sort(), `the same routes (${mode})`);
    for (const [route, digest] of Object.entries(want)) assert.equal(got[route], digest, `${route} (${mode})`);
  }
});
