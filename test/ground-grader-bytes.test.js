// The grounding switches and the claim banner: with every switch unset, every grader route answers the bytes it
// answered before the banner existed.
//   WB-1: test/fixtures/ground-grader-bytes.json holds, for one synthetic fixture, the status and SHA-256 of every
//         grader route's answer (coverage and aux claim and grades, labels, recent, stats, calendar, calibration,
//         headlines claim and submit, replay claim and grades, aux recent and labels). It was recorded on the commit
//         before the banner existed (WB_RECORD=1 rewrites it, on that commit only); later commits only compare. The
//         four rubric routes carry the bundled rubric text, so they are compared with JSON built from
//         rubric.generated.js, never stored.
// The second-ticker grade names a ticker of letters only: with a digit it used to be refused, and the digests held the
// refusal. Its digests were recorded again on the commit before digits were accepted, so they still compare old with new.
// The Worker runs from a temp copy of worker/src whose bundle is synthetic: covered.json names TST, TS2 and TSTX only,
// aux-sources.json one synthetic source, and the relations and calendar bundles are empty, so a sync of the real
// bundle never changes these digests. Synthetic rows only (example.com, syn_* sources and run ids). Fixed clock
// (mock.timers, Date only) and a fixed crypto.randomUUID. Every request passes a ctx whose waitUntil promises are
// awaited before the next request.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { zenithDb, newsDb, TOKENS } from "./helpers/worker-env.js";

const SRC = new URL("../worker/src/", import.meta.url);
const FIXTURE = new URL("./fixtures/ground-grader-bytes.json", import.meta.url);
const SYN_COVERED = {
  generated_from: "synthetic",
  tickers: ["TST", "TS2", "TSTX"],
  sources: { syn_tst_news: "TST", syn_ts2_news: "TS2", syn_tstx_news: "TSTX" },
  counterparty: {},
  records: [],
  channels: { syn_tst_news: "direct" },
  media_accounts: {},
};
const SYN_AUX = {
  generated_from: "synthetic",
  sources: { syn_aux_wire: { entity: "synthwing", name: "Synthwing", status: "private", lane: "aux" } },
  exclude: {},
  register_groups: {},
};

// worker/src copied to a temp dir; covered.json and aux-sources.json point at the synthetic maps.
async function loadSynthetic() {
  const dir = mkdtempSync(join(tmpdir(), "zenith-ground-bytes-"));
  writeFileSync(join(dir, "covered.json"), JSON.stringify(SYN_COVERED));
  writeFileSync(join(dir, "aux-sources.json"), JSON.stringify(SYN_AUX));
  const own = new Set(["covered.json", "aux-sources.json"]);
  for (const f of readdirSync(SRC).filter((f) => f.endsWith(".js"))) {
    let code = readFileSync(new URL(f, SRC), "utf8").replace(/from\s+"\.\/([^"]+\.json)"/g, (m, rel) =>
      `from "${own.has(rel) ? pathToFileURL(join(dir, rel)).href : new URL(rel, SRC).href}" with { type: "json" }`);
    if (f === "relations.generated.js") code = 'export const RELATIONS_VERSION = "rel-syn";\nexport const RELATIONS = {"basis":"files","peers":{},"rivals":{},"key_accounts":{}};\n';
    if (f === "calendar.generated.js") code = 'export const CALENDAR_VERSION = "c-syn";\nexport const CALENDAR = [];\n';
    writeFileSync(join(dir, f), code);
  }
  const imp = (n) => import(pathToFileURL(join(dir, n)).href);
  return { worker: (await imp("index.js")).default, R: await imp("rubric.generated.js") };
}
const { worker, R } = await loadSynthetic();

// A fixed "now": a Wednesday, 12:00 ET (EDT).
const NOW = Date.parse("2026-03-18T16:00:00.000Z");
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const ago = (ms) => new Date(NOW - ms).toISOString();
const sha = (s) => createHash("sha256").update(s).digest("hex");
const normalize = (s) => {
  let out = s.split(R.RUBRIC_VERSION).join("r-VERSION");
  if (R.AUX_RUBRIC_VERSION) out = out.split(R.AUX_RUBRIC_VERSION).join("a-VERSION");
  return out;
};

async function fixedClock(fn) {
  let n = 0;
  mock.timers.enable({ apis: ["Date"], now: NOW });
  const uuid = mock.method(globalThis.crypto, "randomUUID", () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`);
  try { return await fn(); } finally { uuid.mock.restore(); mock.timers.reset(); }
}

// Every statement the Worker prepares (and each batch) during a request, its waitUntil work included.
function spy(db) {
  const seen = [];
  return { seen, prepare(sql) { seen.push(sql); return db.prepare(sql); }, batch(stmts) { seen.push("batch"); return db.batch(stmts); },
    exec(sql) { return db.exec(sql); }, rows: (...a) => db.rows(...a), db: db.db };
}

const BEARER = { admin: TOKENS.ADMIN_TOKEN, grader: TOKENS.GRADER_TOKEN, app: TOKENS.APP_TOKEN };
async function send(env, method, path, body, role = "grader") {
  const init = { method, headers: { authorization: `Bearer ${BEARER[role]}`, "content-type": "application/json" } };
  if (body !== undefined) init.body = JSON.stringify(body);
  const pending = [];
  const before = env.DB.seen.length;
  const r = await worker.fetch(new Request(`https://zenith.example.com${path}`, init), env, { waitUntil: (p) => { pending.push(p); } });
  const out = { status: r.status, ct: r.headers.get("content-type"), cc: r.headers.get("cache-control"), text: await r.text() };
  await Promise.all(pending);
  out.sql = env.DB.seen.slice(before).join("\n;\n");
  return out;
}

// --- Synthetic rows ------------------------------------------------------------------------------
let seq = 0;
function cov(env, over = {}) {
  const n = ++seq;
  const it = { ticker: "TST", source_key: "syn_tst_news", title: `Synthetic coverage item ${n}`, seen: ago(3 * HOUR), state: "pending",
    excerpt: null, nm_rowid: 500 + n, ...over };
  const published = new Date(Date.parse(it.seen) - HOUR).toISOString();
  return Number(env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified,
      ingested_at, state, skip_reason, attempts, role, affects, excerpt, excerpt_status) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 1, ?, ?, NULL, 0, NULL, NULL, ?, ?)`)
    .run(it.nm_rowid, it.source_key, it.ticker, `https://example.com/syn/cov/${n}`, it.title, published, it.seen, it.seen, it.state,
      it.excerpt, it.excerpt ? "ok" : null).lastInsertRowid);
}
function covGrade(env, itemId, over = {}) {
  const own = env.DB.rows("SELECT ticker FROM items WHERE id = ?", itemId)[0].ticker;
  const g = { ticker: own, score: 72, run_id: "syn_run_prev", at: ago(2 * HOUR), why: "Synthetic why text", dup_of: null, ...over };
  const band = g.score == null ? "duplicate" : g.score >= 90 ? "lead" : g.score >= 70 ? "digest" : g.score >= 40 ? "borderline" : "reject";
  const id = Number(env.DB.db.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, flags, confidence,
      read_source, dup_of, graded_at) VALUES (?, ?, ?, 'r-syn', 'syn-model', ?, ?, ?, '["reason:material"]', 0.75, 1, ?, ?)`)
    .run(itemId, g.ticker, g.run_id, g.score, band, g.why, g.dup_of, g.at).lastInsertRowid);
  if (g.ticker === own) env.DB.db.prepare("UPDATE items SET state = 'graded', grade_id = ? WHERE id = ?").run(id, itemId);
  return id;
}
function aux(env, over = {}) {
  const n = ++seq;
  const it = { source_key: "syn_aux_wire", title: `Synthetic aux item ${n}`, seen: ago(3 * HOUR), state: "pending", excerpt: null, nm_rowid: 900 + n, ...over };
  return Number(env.DB.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, published, category,
      nm_first_seen, ingested_at, state, attempts, coverage_subject, excerpt, excerpt_status) VALUES (?, ?, 'synthwing', 'Synthwing', 'private', ?, ?, ?, NULL, ?, ?, ?, 0, 0, ?, ?)`)
    .run(it.nm_rowid, it.source_key, `https://example.com/syn/aux/${n}`, it.title, ago(4 * HOUR), it.seen, it.seen, it.state,
      it.excerpt, it.excerpt ? "ok" : null).lastInsertRowid);
}
function auxGrade(env, itemId, score, band) {
  const id = Number(env.DB.db.prepare(`INSERT INTO aux_grades (item_id, run_id, entity, covered_ticker, score, band, why, reads_through, flags,
      confidence, read_source, dup_of, graded_at) VALUES (?, 'syn_aux_prev', 'Synthwing', NULL, ?, ?, 'Synthetic aux why', '[]', '["reason:material"]', 0.7, 1, NULL, ?)`)
    .run(itemId, score, band, ago(2 * HOUR)).lastInsertRowid);
  env.DB.db.prepare("UPDATE aux_items SET state = 'graded', grade_id = ? WHERE id = ?").run(id, itemId);
  return id;
}
const covLabel = (env, itemId, value, ticker, gradeId, at) => env.DB.db.prepare(
  "INSERT INTO feedback (item_id, label, ticker, grade_id, note, created_at) VALUES (?, ?, ?, ?, 'Synthetic label note', ?)").run(itemId, value, ticker, gradeId, at);
const auxLabel = (env, itemId, value, gradeId, at) => env.DB.db.prepare(
  "INSERT INTO aux_feedback (item_id, label, grade_id, note, created_at) VALUES (?, ?, ?, 'Synthetic label note', ?)").run(itemId, value, gradeId, at);

// --- Scenarios -----------------------------------------------------------------------------------
// A ticker with a sheet in the bundled rubric (read at run time), for the sheet route.
const SHEET = Object.keys(R.COMPANIES).sort()[0];
const RUBRIC_ROUTES = ["/v1/rubric", `/v1/rubric/${SHEET}`, "/v1/rubric/peers", "/v1/rubric/aux", "/v1/rubric/SYNQX"];
// Read routes over graded and labelled rows in both pipelines, and the replay claim with nothing armed.
async function readRoutes(env) {
  const out = {};
  const a = cov(env, { seen: ago(7 * HOUR) }); const ga = covGrade(env, a, { score: 44 });
  const b = cov(env, { seen: ago(6 * HOUR) }); const gb = covGrade(env, b, { score: 86 });
  const c = cov(env, { seen: ago(5 * HOUR) }); const gc = covGrade(env, c, { score: 91, run_id: "syn_run_c" });
  const gc2 = covGrade(env, c, { ticker: "TS2", score: 70, run_id: "syn_run_c" });
  const d = cov(env, { seen: ago(2 * DAY) }); covGrade(env, d, { score: null, dup_of: String(b) });
  const e = cov(env, { seen: ago(4 * DAY) }); const ge = covGrade(env, e, { score: 55 });
  cov(env, { seen: ago(HOUR) });
  covLabel(env, a, "medium", "TST", ga, ago(50 * MIN));
  covLabel(env, b, "high", "TST", gb, ago(40 * MIN));
  covLabel(env, c, "noise", "TS2", gc2, ago(30 * MIN));
  covLabel(env, e, "too_low", "TST", ge, ago(20 * MIN));
  covLabel(env, c, "too_high", "TST", gc, ago(4 * MIN));
  const x = aux(env, { seen: ago(7 * HOUR) }); const gx = auxGrade(env, x, 47, "borderline");
  const y = aux(env, { seen: ago(6 * HOUR) }); const gy = auxGrade(env, y, 83, "digest");
  aux(env, { seen: ago(HOUR) });
  auxLabel(env, x, "medium", gx, ago(25 * MIN));
  auxLabel(env, y, "noise", gy, ago(15 * MIN));
  env.DB.db.prepare("INSERT INTO runs (id, started_at, last_seen_at, claimed, graded) VALUES ('syn_run_c', ?, ?, 4, 3)").run(ago(3 * HOUR), ago(2 * HOUR));
  env.DB.db.prepare("INSERT INTO meta (key, value) VALUES ('last_ingest_at', ?)").run(ago(4 * MIN));
  for (const p of ["/v1/labels", `/v1/labels?since=${encodeURIComponent(ago(35 * MIN))}&limit=2`, "/v1/recent?ticker=TST",
    "/v1/recent?ticker=TST&days=1&limit=2", "/v1/recent", "/v1/aux/recent", "/v1/aux/recent?entity=Synthwing&days=1",
    "/v1/aux/labels", "/v1/aux/labels?days=1&limit=1", "/v1/stats", "/v1/calendar", "/v1/calendar?days=7&ticker=TST", "/v1/calibration",
    ...RUBRIC_ROUTES]) {
    out[`GET ${p}`] = await send(env, "GET", p);
  }
  out["POST /v1/replay/claim (none armed)"] = await send(env, "POST", "/v1/replay/claim", { limit: 5, run_id: "syn_run_idle_none" });
  return out;
}

const covFileGrade = (id, over = {}) => ({ item_id: id, score: 78, why: "Synthetic reason", read_source: true, confidence: 0.8,
  flags: ["reason:material"], ...over });
const auxFileGrade = (id, over = {}) => ({ item_id: id, entity: "Synthwing", score: 74, band: "digest", event_type: "contract",
  why: "Synthetic aux reason", reads_through: [], flags: ["reason:material"], confidence: 0.8, read_source: true, dup_of: null, covered_ticker: null, ...over });

// Claim and submit in both pipelines (accepted, cross-ticker, rejected, resubmitted, a 400, an admin grade), empty
// claims, then the headline pass over what they graded.
async function writeRoutes(env) {
  const out = {};
  out["POST /v1/queue/claim (empty)"] = await send(env, "POST", "/v1/queue/claim", { limit: 10, run_id: "syn_run_empty", model: "syn-model" });
  out["POST /v1/aux/claim (empty)"] = await send(env, "POST", "/v1/aux/claim", { limit: 10, run_id: "syn_run_empty_aux", model: "syn-model" });
  const ids = [
    cov(env, { seen: ago(3 * HOUR), excerpt: "Synthetic excerpt text for the first card, with an accent: café." }),
    cov(env, { seen: ago(2 * HOUR), excerpt: "Synthetic excerpt text for the second card." }),
    cov(env, { seen: ago(HOUR) }),
  ];
  const auxIds = [aux(env, { seen: ago(3 * HOUR), excerpt: "Synthetic aux excerpt." }), aux(env, { seen: ago(2 * HOUR) })];
  const claim = await send(env, "POST", "/v1/queue/claim", { limit: 10, run_id: "syn_run_wb", model: "syn-model", rubric_version: "r-syn-given" });
  out["POST /v1/queue/claim"] = claim;
  const cid = JSON.parse(claim.text).claim_id;
  const file = { claim_id: cid, run_id: "syn_run_wb", model: "syn-model", grades: [
    covFileGrade(ids[0], { headline: "Synthetic headline for the first card", tag: "News" }),
    covFileGrade(`${ids[0]}#TSTX`, { score: 71, flags: ["reason:material", "also:TSTX"] }),
    covFileGrade(ids[1], { score: 46 }), covFileGrade(ids[2], { score: 140 })] };
  out["POST /v1/grades"] = await send(env, "POST", "/v1/grades", file);
  out["POST /v1/grades (resubmitted)"] = await send(env, "POST", "/v1/grades", file);
  out["POST /v1/grades (400 no claim)"] = await send(env, "POST", "/v1/grades", { run_id: "syn_run_wb", grades: [covFileGrade(ids[2])] });
  out["POST /v1/grades (admin)"] = await send(env, "POST", "/v1/grades", { grades: [covFileGrade(ids[2], { score: 62 })] }, "admin");
  const auxClaim = await send(env, "POST", "/v1/aux/claim", { limit: 10, run_id: "syn_run_wb_aux", model: "syn-model" });
  out["POST /v1/aux/claim"] = auxClaim;
  const acid = JSON.parse(auxClaim.text).claim_id;
  const auxFile = { claim_id: acid, run_id: "syn_run_wb_aux", model: "syn-model", rubric_version: "a-syn-given",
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
  for (const p of ["/v1/recent?ticker=TST", "/v1/labels", "/v1/aux/recent", "/v1/stats"]) out[`GET ${p} (after the submits)`] = await send(env, "GET", p);
  return out;
}

// The golden-set replay: two golden rows, an idle run, one armed baseline, its claim and its grades.
async function replayRoutes(env) {
  const out = {};
  const golden = env.DB.db.prepare(`INSERT INTO golden_items (code, class, basis, ticker, source_key, role, affects, title, url, published, first_seen,
      first_seen_rule, excerpt, excerpt_status, admit, expect, ref, note, active, added_at) VALUES (?, 'anchor', 'rule', 'TST', 'syn_src_gold', NULL, NULL, ?, ?, ?, ?,
      'published_plus_1h', 'Synthetic golden excerpt', 'ok', NULL, ?, NULL, 'Synthetic golden note', 1, ?)`);
  const g1 = Number(golden.run("SYNW1", "Synthetic golden one", "https://example.com/syn/gold/1", "2026-03-03T00:00:00Z", "2026-03-03T01:00:00Z",
    JSON.stringify({ TST: [40, 60] }), ago(DAY)).lastInsertRowid);
  const g2 = Number(golden.run("SYNW2", "Synthetic golden two", "https://example.com/syn/gold/2", "2026-03-04T00:00:00Z", "2026-03-04T01:00:00Z",
    JSON.stringify({ TST: [70, 90] }), ago(DAY)).lastInsertRowid);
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

const freshEnv = (extra = {}) => ({ DB: spy(zenithDb()), NEWS: newsDb(), ...TOKENS, ...extra });
// Every route's answer and the SQL it prepared, for one set of switch values: { key: { status, ct, cc, text, sql } }.
async function graderAnswers(extra = {}) {
  seq = 0;
  return fixedClock(async () => {
    const all = {};
    for (const scenario of [readRoutes, writeRoutes, replayRoutes]) Object.assign(all, await scenario(freshEnv(extra)));
    return all;
  });
}
const digestOf = (r) => `${r.status} ${sha(`${r.ct}\n${r.cc}\n${normalize(r.text)}`)}`;
const isRubric = (k) => RUBRIC_ROUTES.some((p) => k === `GET ${p}`);
const digests = (answers) => Object.fromEntries(Object.entries(answers).filter(([k]) => !isRubric(k)).map(([k, r]) => [k, digestOf(r)]));
// The rubric routes as the bundle says they answer.
function rubricWant() {
  return {
    "/v1/rubric": [200, { rubric_version: R.RUBRIC_VERSION, core: R.CORE, tickers: Object.keys(R.COMPANIES).sort(), has_peers: Boolean(R.PEERS) }],
    "/v1/rubric/peers": R.PEERS ? [200, { rubric_version: R.RUBRIC_VERSION, peers: R.PEERS }] : [404, { error: "no peer notes" }],
    "/v1/rubric/aux": R.AUX_RUBRIC ? [200, { rubric_version: R.AUX_RUBRIC_VERSION, aux: R.AUX_RUBRIC }] : [503, { error: "aux rubric not built" }],
    [`/v1/rubric/${SHEET}`]: [200, { rubric_version: R.RUBRIC_VERSION, ticker: SHEET, sheet: R.COMPANIES[SHEET] }],
    "/v1/rubric/SYNQX": [404, { error: "no sheet for SYNQX" }],
  };
}
function assertRubric(answers, label) {
  for (const [p, [status, body]] of Object.entries(rubricWant())) {
    const r = answers[`GET ${p}`];
    assert.equal(r.status, status, `${p} ${label}`);
    assert.equal(r.text, JSON.stringify(body), `${p} ${label}`);
    assert.equal(r.ct, "application/json; charset=utf-8", `${p} ${label}`);
    assert.equal(r.cc, "no-store", `${p} ${label}`);
  }
}
const recorded = () => JSON.parse(readFileSync(FIXTURE, "utf8")).digests;
function assertRecorded(answers, label) {
  const want = recorded();
  const got = digests(answers);
  assert.deepEqual(Object.keys(got).sort(), Object.keys(want).sort(), `the same routes ${label}`);
  for (const [route, digest] of Object.entries(want)) assert.equal(got[route], digest, `${route} ${label}`);
  assertRubric(answers, label);
}

test("WB-1: every grader route answers the bytes recorded before the banner existed, with every switch unset", async () => {
  const answers = await graderAnswers();
  for (const k of ["POST /v1/queue/claim", "POST /v1/aux/claim", "POST /v1/replay/claim"]) {
    const body = JSON.parse(answers[k].text);
    assert.equal(answers[k].status, 200, k);
    assert.ok(Array.isArray(body.items) && body.items.length >= 2, `${k} serves items`);
  }
  for (const k of ["POST /v1/queue/claim (empty)", "POST /v1/aux/claim (empty)"]) assert.deepEqual(JSON.parse(answers[k].text).items, [], k);
  if (process.env.WB_RECORD === "1") {
    writeFileSync(FIXTURE, `${JSON.stringify({ about: "WB-1 (test/ground-grader-bytes.test.js): status and SHA-256 of each grader route's answer, synthetic rows, recorded before the claim banner existed", digests: digests(answers) }, null, 1)}\n`);
  }
  assert.ok(Object.keys(recorded()).length >= 30, "every grader route is recorded");
  assertRecorded(answers, "(every switch unset)");
});

// The answer to `key` with its last key `grounding` taken out, checked to be last and the only addition.
function withoutBanner(r, label) {
  const body = JSON.parse(r.text);
  const keys = Object.keys(body);
  assert.equal(keys.at(-1), "grounding", `${label}: grounding is the last key`);
  const { grounding, ...rest } = body;
  assert.equal(JSON.stringify(body), r.text, `${label}: compact JSON, so taking the key out changes nothing else`);
  return { ...r, text: JSON.stringify(rest), grounding };
}

test("WB-2: the recorded bytes and the same statements with each switch at off, OFF, garbage; GROUND_REPLAY on; the retired names on", async () => {
  const base = await graderAnswers();
  const sqlOf = (a) => Object.fromEntries(Object.entries(a).map(([k, r]) => [k, r.sql]));
  const runs = [];
  for (const name of ["FACTS_ASK", "RULES_ASK", "GROUND_CHECK", "GROUND_HOLD", "GROUND_REPLAY"]) {
    for (const value of ["off", " OFF ", "garbage", "", "replay"]) runs.push({ [name]: value });
  }
  runs.push({ GROUND_REPLAY: "on" }, { GROUND_REPLAY: " ON " }, { GROUND_HOLD: "on" }, { GROUND_HOLD: "off" },
    { GROUND_FLAGS: "on", GROUND_SHOW: "on", FACTS_BLOCK: "on", REPLAY_CHECKS: "on" },
    { FACTS_ASK: "replay", RULES_ASK: "replay", GROUND_CHECK: "replay", GROUND_REPLAY: "on", GROUND_HOLD: "off" });
  for (const extra of runs) {
    const label = JSON.stringify(extra);
    const a = await graderAnswers(extra);
    assertRecorded(a, label);
    assert.deepEqual(sqlOf(a), replayOn(extra) ? withReplayReads(sqlOf(base)) : sqlOf(base), `the same statements ${label}`);
  }
});

// GROUND_REPLAY=on with no arm row adds only these reads: the arm of a non-empty replay claim's replay; after a replay
// grades answer with status 200 and a claim id, the replay of the claim and then its arm (in the request's waitUntil).
const replayOn = (extra) => String(extra.GROUND_REPLAY ?? "").trim().toLowerCase() === "on";
const ARM_READ = "SELECT components, hold, control, armed_at, as_of, docs_max_id FROM replay_ground_arms WHERE replay_id = ?1";
const CLAIM_LOOKUP = "SELECT q.replay_id, r.universe_id FROM replay_queue q JOIN replays r ON r.id = q.replay_id WHERE q.claim_id = ?1 LIMIT 1";
function withReplayReads(sql) {
  return { ...sql, "POST /v1/replay/claim": [sql["POST /v1/replay/claim"], ARM_READ].join("\n;\n"),
    "POST /v1/replay/grades": [sql["POST /v1/replay/grades"], CLAIM_LOOKUP, ARM_READ].join("\n;\n") };
}

test("WB-2: a switch scoped to one pipeline leaves every route of the other pipeline at the recorded bytes", async () => {
  const base = await graderAnswers();
  const want = JSON.parse(readFileSync(FIXTURE, "utf8")).digests;
  for (const [name, pipeline, claimKey] of [["GROUND_CHECK", "aux", "POST /v1/aux/claim"], ["GROUND_CHECK", "coverage", "POST /v1/queue/claim"],
    ["FACTS_ASK", "aux", "POST /v1/aux/claim"], ["RULES_ASK", "coverage", "POST /v1/queue/claim"]]) {
    const label = `${name}=${pipeline}`;
    const a = await graderAnswers({ [name]: pipeline });
    const got = digests(a);
    for (const [route, digest] of Object.entries(want)) {
      if (route !== claimKey) assert.equal(got[route], digest, `${route} ${label}`);
    }
    assertRubric(a, label);
    // The scoped pipeline's claim: the recorded answer plus one last key; its statements unchanged.
    const stripped = withoutBanner(a[claimKey], `${claimKey} ${label}`);
    assert.equal(digestOf(stripped), want[claimKey], `${claimKey} ${label}: the recorded answer plus the banner`);
    assert.equal(a[claimKey].sql, base[claimKey].sql, `${claimKey} ${label}: the same statements`);
    // An empty claim never carries a banner.
    for (const k of ["POST /v1/queue/claim (empty)", "POST /v1/aux/claim (empty)"]) assert.equal(got[k], want[k], `${k} ${label}`);
  }
});
