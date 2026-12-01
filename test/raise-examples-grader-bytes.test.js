// The owner's raises kept as standing examples: keeping them changes no byte any grader route answers.
//   RX-0: test/fixtures/raise-examples-grader-bytes.json holds, for one synthetic fixture with coverage and aux raise
//         labels (High on 45, Medium on 65, Medium on 75, Too low on 80, a later Noise on one card, a raise on a
//         golden-referenced item, a ticker no longer covered, a duplicate-band card with a High), the status and
//         SHA-256 of content-type, cache-control and body of every grader route's answer: coverage claim and
//         grades, labels, recent, stats, aux claim and grades, aux recent and labels, headlines claim, replay claim
//         and grades. Two sets: the routes alone, and the routes after one full scheduled() tick. It was recorded
//         on the commit before the raise store existed (RX_RECORD=1 rewrites it, on that commit only); later
//         commits only compare. The rubric routes carry the bundled rubric text, so they are compared with JSON
//         built from rubric.generated.js, never stored.
// The Worker runs from a temp copy of worker/src whose bundle is synthetic: covered.json names TST, TS2 and TSTX only,
// aux-sources.json one synthetic source, and the relations and calendar bundles are empty. Synthetic rows only
// (example.com, syn_* sources and run ids). Fixed clock (mock.timers, Date only), a fixed crypto.randomUUID, and a
// fetch that answers 404 during the tick. Every request passes a ctx whose waitUntil promises are awaited.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { zenithDb, newsDb, TOKENS } from "./helpers/worker-env.js";

const SRC = new URL("../worker/src/", import.meta.url);
const FIXTURE = new URL("./fixtures/raise-examples-grader-bytes.json", import.meta.url);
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

async function loadSynthetic() {
  const dir = mkdtempSync(join(tmpdir(), "zenith-raise-bytes-"));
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

// A fixed "now": a Wednesday, 12:00 ET (EDT): no report, brief, ledger or story-orphan window.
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

// Every statement the Worker prepares (and each batch), its waitUntil work included.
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

// One full cron tick (the */5 schedule) at NOW: console quiet, fetch answering 404.
async function tick(env) {
  const log = mock.method(console, "log", () => {});
  const error = mock.method(console, "error", () => {});
  const warn = mock.method(console, "warn", () => {});
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response("offline", { status: 404 });
  try {
    const waits = [];
    await worker.scheduled({ cron: "*/5 * * * *", scheduledTime: NOW }, env, { waitUntil: (p) => waits.push(p) });
    await Promise.all(waits);
  } finally { log.mock.restore(); error.mock.restore(); warn.mock.restore(); globalThis.fetch = realFetch; }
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
  const g = { ticker: own, score: 72, run_id: "syn_run_prev", at: ago(2 * HOUR), why: "Synthetic why text", dup_of: null, event_type: "contract", ...over };
  const band = g.score == null ? "duplicate" : g.score >= 90 ? "lead" : g.score >= 70 ? "digest" : g.score >= 40 ? "borderline" : "reject";
  const id = Number(env.DB.db.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, event_type, why, flags, confidence,
      read_source, dup_of, graded_at) VALUES (?, ?, ?, 'r-syn', 'syn-model', ?, ?, ?, ?, '["reason:material"]', 0.75, 1, ?, ?)`)
    .run(itemId, g.ticker, g.run_id, g.score, band, g.event_type, g.why, g.dup_of, g.at).lastInsertRowid);
  if (g.ticker === own) env.DB.db.prepare("UPDATE items SET state = 'graded', grade_id = ?, headline = ? WHERE id = ?").run(id, `Synthetic headline ${itemId}`, itemId);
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
  const id = Number(env.DB.db.prepare(`INSERT INTO aux_grades (item_id, run_id, entity, covered_ticker, score, band, event_type, why, reads_through, flags,
      confidence, read_source, dup_of, graded_at) VALUES (?, 'syn_aux_prev', 'Synthwing', NULL, ?, ?, 'contract', 'Synthetic aux why', '[]', '["reason:material"]', 0.7, 1, NULL, ?)`)
    .run(itemId, score, band, ago(2 * HOUR)).lastInsertRowid);
  env.DB.db.prepare("UPDATE aux_items SET state = 'graded', grade_id = ? WHERE id = ?").run(id, itemId);
  return id;
}
const covLabel = (env, itemId, value, ticker, gradeId, at) => env.DB.db.prepare(
  "INSERT INTO feedback (item_id, label, ticker, grade_id, note, reason, created_at) VALUES (?, ?, ?, ?, 'Synthetic label note', 'missed_detail', ?)")
  .run(itemId, value, ticker, gradeId, at);
const auxLabel = (env, itemId, value, gradeId, at) => env.DB.db.prepare(
  "INSERT INTO aux_feedback (item_id, label, grade_id, note, created_at) VALUES (?, ?, ?, 'Synthetic label note', ?)").run(itemId, value, gradeId, at);
const GOLDEN = `INSERT INTO golden_items (code, class, basis, ticker, source_key, role, affects, title, url, published, first_seen,
    first_seen_rule, excerpt, excerpt_status, admit, expect, ref, note, active, added_at) VALUES (?, 'anchor', 'rule', 'TST', ?, NULL, NULL, ?, ?, ?, ?,
    'published_plus_1h', 'Synthetic golden excerpt', 'ok', NULL, ?, ?, 'Synthetic golden note', 1, ?)`;

// The raise labels of the fixture, on graded cards of both pipelines (none of them claimable).
function raiseLabels(env) {
  const graded = (score, over = {}) => { const id = cov(env, { seen: ago(2 * DAY), ...over }); return [id, covGrade(env, id, { score, ...over.grade })]; };
  const [a, ga] = graded(45);
  covLabel(env, a, "high", "TST", ga, ago(90 * MIN));
  const [b, gb] = graded(65);
  covLabel(env, b, "medium", "TST", gb, ago(85 * MIN));
  const [c, gc] = graded(75);
  covLabel(env, c, "medium", "TST", gc, ago(80 * MIN));
  const [d, gd] = graded(80);
  covLabel(env, d, "too_low", "TST", gd, ago(75 * MIN));
  const [e, ge] = graded(52);
  covLabel(env, e, "high", "TST", ge, ago(70 * MIN));
  covLabel(env, e, "noise", "TST", ge, ago(10 * MIN));
  const [f, gf] = graded(48);
  covLabel(env, f, "medium", "TST", gf, ago(65 * MIN));
  env.DB.db.prepare(GOLDEN).run("SYNRX1", "syn_tst_news", "Synthetic golden raised", "https://example.com/syn/gold/rx", "2026-03-01T00:00:00Z",
    "2026-03-01T01:00:00Z", JSON.stringify({ TST: [70, 90] }), `item:${f}`, ago(DAY));
  const [h, gh] = graded(40, { ticker: "TSD", source_key: "syn_tsd_news" });
  covLabel(env, h, "high", "TSD", gh, ago(60 * MIN));
  const k = cov(env, { seen: ago(2 * DAY), source_key: "syn_ts2_news", ticker: "TS2" });
  const gk = covGrade(env, k, { score: null, dup_of: String(a), event_type: null });
  covLabel(env, k, "high", "TS2", gk, ago(55 * MIN));
  const x = aux(env, { seen: ago(2 * DAY) }); const gx = auxGrade(env, x, 47, "borderline");
  auxLabel(env, x, "medium", gx, ago(50 * MIN));
  const y = aux(env, { seen: ago(2 * DAY) }); const gy = auxGrade(env, y, 83, "digest");
  auxLabel(env, y, "medium", gy, ago(45 * MIN));
  const z = aux(env, { seen: ago(2 * DAY) }); const gz = auxGrade(env, z, 88, "digest");
  auxLabel(env, z, "too_low", gz, ago(40 * MIN));
  const w = aux(env, { seen: ago(2 * DAY) }); const gw = auxGrade(env, w, 30, "reject");
  auxLabel(env, w, "high", gw, ago(35 * MIN));
  auxLabel(env, w, "noise", gw, ago(5 * MIN));
}

// --- Scenarios -----------------------------------------------------------------------------------
const SHEET = Object.keys(R.COMPANIES).sort()[0];
const RUBRIC_ROUTES = ["/v1/rubric", `/v1/rubric/${SHEET}`, "/v1/rubric/peers", "/v1/rubric/aux", "/v1/rubric/SYNQX"];
async function readRoutes(env, { withTick }) {
  const out = {};
  raiseLabels(env);
  const a = cov(env, { seen: ago(7 * HOUR) }); const ga = covGrade(env, a, { score: 44 });
  const b = cov(env, { seen: ago(6 * HOUR) }); covGrade(env, b, { score: 86 });
  cov(env, { seen: ago(HOUR) });
  covLabel(env, a, "too_low", "TST", ga, ago(20 * MIN));
  aux(env, { seen: ago(HOUR) });
  env.DB.db.prepare("INSERT INTO meta (key, value) VALUES ('last_ingest_at', ?)").run(ago(4 * MIN));
  if (withTick) await tick(env);
  for (const p of ["/v1/labels", `/v1/labels?since=${encodeURIComponent(ago(80 * MIN))}&limit=3`, "/v1/recent?ticker=TST",
    "/v1/recent?ticker=TST&days=1&limit=2", "/v1/recent", "/v1/aux/recent", "/v1/aux/recent?entity=Synthwing&days=1",
    "/v1/aux/labels", "/v1/aux/labels?days=1&limit=2", "/v1/stats", ...RUBRIC_ROUTES]) {
    out[`GET ${p}`] = await send(env, "GET", p);
  }
  return out;
}

const covFileGrade = (id, over = {}) => ({ item_id: id, score: 78, why: "Synthetic reason", read_source: true, confidence: 0.8,
  flags: ["reason:material"], ...over });
const auxFileGrade = (id, over = {}) => ({ item_id: id, entity: "Synthwing", score: 74, band: "digest", event_type: "contract",
  why: "Synthetic aux reason", reads_through: [], flags: ["reason:material"], confidence: 0.8, read_source: true, dup_of: null, covered_ticker: null, ...over });

// Claim and submit in both pipelines on the same company and source as the raises, then the headline pass.
async function writeRoutes(env, { withTick }) {
  const out = {};
  raiseLabels(env);
  const ids = [
    cov(env, { seen: ago(3 * HOUR), excerpt: "Synthetic excerpt text for the first card." }),
    cov(env, { seen: ago(2 * HOUR), excerpt: "Synthetic excerpt text for the second card." }),
    cov(env, { seen: ago(HOUR), ticker: "TS2", source_key: "syn_ts2_news" }),
  ];
  const auxIds = [aux(env, { seen: ago(3 * HOUR), excerpt: "Synthetic aux excerpt." }), aux(env, { seen: ago(2 * HOUR) })];
  if (withTick) await tick(env);
  const claim = await send(env, "POST", "/v1/queue/claim", { limit: 10, run_id: "syn_run_rx", model: "syn-model" });
  out["POST /v1/queue/claim"] = claim;
  const cid = JSON.parse(claim.text).claim_id;
  const served = JSON.parse(claim.text).items.map((i) => i.item_id);
  const file = { claim_id: cid, run_id: "syn_run_rx", model: "syn-model", grades: served.map((id, k) => covFileGrade(id, { score: 60 + k * 7 })) };
  out["POST /v1/grades"] = await send(env, "POST", "/v1/grades", file);
  const auxClaim = await send(env, "POST", "/v1/aux/claim", { limit: 10, run_id: "syn_run_rx_aux", model: "syn-model" });
  out["POST /v1/aux/claim"] = auxClaim;
  const ac = JSON.parse(auxClaim.text);
  out["POST /v1/aux/grades"] = await send(env, "POST", "/v1/aux/grades", { claim_id: ac.claim_id, run_id: "syn_run_rx_aux", model: "syn-model",
    grades: ac.items.map((i) => auxFileGrade(i.item_id)) });
  out["POST /v1/headlines/claim"] = await send(env, "POST", "/v1/headlines/claim", { limit: 10 });
  for (const p of ["/v1/labels", "/v1/aux/labels", "/v1/stats"]) out[`GET ${p} (after the submits)`] = await send(env, "GET", p);
  assert.ok(served.length >= 3 && ids.every((id) => served.includes(id)) && ac.items.length === auxIds.length, "the claims serve the fixture's items");
  return out;
}

// The golden-set replay: one golden row refers to a raised card; an idle run, one armed baseline, its claim and grades.
async function replayRoutes(env, { withTick }) {
  const out = {};
  raiseLabels(env);
  const golden = env.DB.db.prepare(GOLDEN);
  const g1 = Number(golden.run("SYNRX2", "syn_src_gold", "Synthetic golden one", "https://example.com/syn/gold/1", "2026-03-03T00:00:00Z",
    "2026-03-03T01:00:00Z", JSON.stringify({ TST: [40, 60] }), null, ago(DAY)).lastInsertRowid);
  env.DB.db.prepare("INSERT INTO runs (id, started_at, last_seen_at, claimed) VALUES ('syn_run_idle', ?, ?, 0)").run(ago(MIN), ago(MIN));
  if (withTick) await tick(env);
  const armed = await send(env, "POST", "/v1/admin/replay", { action: "arm", kind: "baseline" }, "admin");
  assert.equal(armed.status, 200, armed.text);
  const rc = await send(env, "POST", "/v1/replay/claim", { limit: 10, run_id: "syn_run_idle", local: { live: R.RUBRIC_VERSION } });
  out["POST /v1/replay/claim"] = rc;
  const c = JSON.parse(rc.text);
  assert.ok(c.items.some((i) => i.item_id === g1) && c.items.length === 2, "both golden rows are served");
  const grade = (id, score) => ({ item_id: id, score, why: "Synthetic", read_source: true, confidence: 0.7, flags: ["reason:material"] });
  out["POST /v1/replay/grades"] = await send(env, "POST", "/v1/replay/grades", { claim_id: c.claim_id, run_id: "syn_run_idle",
    rubric_version: c.rubric_version, model: "syn-model", grades: c.items.map((i, k) => grade(i.item_id, 52 + 30 * k)) });
  return out;
}

const freshEnv = (extra = {}) => ({ DB: spy(zenithDb()), NEWS: newsDb(), ...TOKENS, ...extra });
// Every route's answer and the SQL it prepared, for one set of switch values: { key: { status, ct, cc, text, sql } }.
// envs: each scenario's env, for checks on what the tick wrote.
async function graderAnswers(extra = {}, { withTick = false } = {}) {
  seq = 0;
  return fixedClock(async () => {
    const all = {}, envs = [];
    for (const scenario of [readRoutes, writeRoutes, replayRoutes]) {
      const env = freshEnv(extra);
      envs.push(env);
      Object.assign(all, await scenario(env, { withTick }));
    }
    Object.defineProperty(all, "envs", { value: envs, enumerable: false });
    return all;
  });
}
const digestOf = (r) => `${r.status} ${sha(`${r.ct}\n${r.cc}\n${normalize(r.text)}`)}`;
const isRubric = (k) => RUBRIC_ROUTES.some((p) => k === `GET ${p}`);
const digests = (answers) => Object.fromEntries(Object.entries(answers).filter(([k]) => !isRubric(k)).map(([k, r]) => [k, digestOf(r)]));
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
const recorded = (set) => JSON.parse(readFileSync(FIXTURE, "utf8")).digests[set];
function assertRecorded(answers, set, label) {
  const want = recorded(set);
  const got = digests(answers);
  assert.deepEqual(Object.keys(got).sort(), Object.keys(want).sort(), `the same routes ${label}`);
  for (const [route, digest] of Object.entries(want)) assert.equal(got[route], digest, `${route} ${set} ${label}`);
  assertRubric(answers, `${set} ${label}`);
}

test("RX-0: every grader route answers the bytes recorded before the raise store existed, with RAISE_EXAMPLES unset, before and after a full cron tick", async () => {
  const before = await graderAnswers();
  const after = await graderAnswers({}, { withTick: true });
  for (const a of [before, after]) {
    for (const k of ["POST /v1/queue/claim", "POST /v1/aux/claim", "POST /v1/replay/claim"]) {
      assert.equal(a[k].status, 200, k);
      assert.ok(JSON.parse(a[k].text).items.length >= 2, `${k} serves items`);
    }
  }
  if (process.env.RX_RECORD === "1") {
    writeFileSync(FIXTURE, `${JSON.stringify({ about: "RX-0 (test/raise-examples-grader-bytes.test.js): status and SHA-256 of each grader route's answer, synthetic rows with raise labels, recorded before the raise store existed; before = the routes alone, after_tick = the routes after one full cron tick",
      digests: { before: digests(before), after_tick: digests(after) } }, null, 1)}\n`);
  }
  assert.ok(Object.keys(recorded("before")).length >= 20 && Object.keys(recorded("after_tick")).length >= 20, "every grader route is recorded");
  assertRecorded(before, "before", "(unset)");
  assertRecorded(after, "after_tick", "(unset)");
  // The same answers twice: the fixture is deterministic.
  assert.deepEqual(digests(await graderAnswers()), digests(before));
});

test("RX-0: the recorded bytes and the same route statements with RAISE_EXAMPLES off or record (and the aux switch alone), before and after a full cron tick", async () => {
  const sqlOf = (a) => Object.fromEntries(Object.entries(a).map(([k, r]) => [k, r.sql]));
  const base = { before: sqlOf(await graderAnswers()), after_tick: sqlOf(await graderAnswers({}, { withTick: true })) };
  const runs = [{ RAISE_EXAMPLES: "off" }, { RAISE_EXAMPLES: " OFF " }, { RAISE_EXAMPLES: "garbage" }, { RAISE_EXAMPLES: "record" },
    { RAISE_EXAMPLES: " Record " }, { RAISE_EXAMPLES_AUX: "on" }];
  for (const extra of runs) {
    const label = JSON.stringify(extra);
    const before = await graderAnswers(extra);
    assertRecorded(before, "before", label);
    assert.deepEqual(sqlOf(before), base.before, `the same route statements before the tick ${label}`);
    const after = await graderAnswers(extra, { withTick: true });
    assertRecorded(after, "after_tick", label);
    assert.deepEqual(sqlOf(after), base.after_tick, `the same route statements after the tick ${label}`);
    // The tick kept the fixture's raises when the switch records, and nothing otherwise.
    const mode = String(extra.RAISE_EXAMPLES ?? "").trim().toLowerCase();
    for (const env of after.envs) {
      const n = (p) => env.DB.rows("SELECT COUNT(*) AS n FROM raise_examples WHERE pipeline = ?", p)[0].n;
      if (mode === "record" || mode === "on") assert.ok(n("coverage") >= 5 && n("aux") === 3, `${label}: ${n("coverage")} / ${n("aux")}`);
      else assert.deepEqual([n("coverage"), n("aux")], [0, 0], label);
    }
  }
});

// With a switch set that serves a block, only the live claim it serves changes: every other route (the other claim,
// labels, recent, grades, headlines, the replay claim and grades) answers the recorded bytes, and the served claim is
// the unserved answer plus the raise keys and the banner.
test("RX-0: with RAISE_EXAMPLES=on, or the aux block on, only the served live claim changes, by the raise keys and the banner alone", async () => {
  const COV = "POST /v1/queue/claim", AUX = "POST /v1/aux/claim";
  const runs = [[{ RAISE_EXAMPLES: "on" }, [COV]], [{ RAISE_EXAMPLES: "on", RAISE_EXAMPLES_AUX: "on" }, [COV, AUX]],
    [{ RAISE_EXAMPLES: "record", RAISE_EXAMPLES_AUX: "on" }, [AUX]]];
  for (const withTick of [false, true]) {
    const set = withTick ? "after_tick" : "before";
    const base = await graderAnswers({}, { withTick });
    const want = recorded(set);
    for (const [extra, live] of runs) {
      const label = `${set} ${JSON.stringify(extra)}`;
      const got = await graderAnswers(extra, { withTick });
      const d = digests(got);
      assert.deepEqual(Object.keys(d).sort(), Object.keys(want).sort(), `the same routes ${label}`);
      for (const [route, digest] of Object.entries(want)) if (!live.includes(route)) assert.equal(d[route], digest, `${route} ${label}`);
      assertRubric(got, label);
      for (const k of live) {
        assert.deepEqual([got[k].status, got[k].ct, got[k].cc], [base[k].status, base[k].ct, base[k].cc], `${k} ${label}`);
        const c = JSON.parse(got[k].text);
        assert.ok("owner_raises" in c, `${k} serves the block ${label}`);
        delete c.owner_raises;
        delete c.grounding;
        for (const i of c.items) delete i.owner_raises;
        assert.deepEqual(c, JSON.parse(base[k].text), `${k} ${label}`);
      }
    }
  }
});

// EC-0: the raises in the claim serve only with RAISE_EXAMPLES=on (coverage) or with RAISE_EXAMPLES record or on and
// RAISE_EXAMPLES_AUX=on (aux). Every other switch set answers the recorded bytes with the same route statements.
test("EC-0: the recorded bytes and the same route statements with RAISE_EXAMPLES unset or record, RAISE_EXAMPLES_AUX=on alone, and off with RAISE_EXAMPLES_AUX=on", async () => {
  const sqlOf = (a) => Object.fromEntries(Object.entries(a).map(([k, r]) => [k, r.sql]));
  const base = { before: sqlOf(await graderAnswers()), after_tick: sqlOf(await graderAnswers({}, { withTick: true })) };
  for (const extra of [{}, { RAISE_EXAMPLES: "record" }, { RAISE_EXAMPLES_AUX: "on" }, { RAISE_EXAMPLES: "off", RAISE_EXAMPLES_AUX: "on" }]) {
    const label = JSON.stringify(extra);
    for (const withTick of [false, true]) {
      const set = withTick ? "after_tick" : "before";
      const got = await graderAnswers(extra, { withTick });
      assertRecorded(got, set, label);
      assert.deepEqual(sqlOf(got), base[set], `the same route statements ${set} ${label}`);
      for (const k of ["POST /v1/queue/claim", "POST /v1/aux/claim"]) {
        const c = JSON.parse(got[k].text);
        assert.ok(!("owner_raises" in c) && c.items.every((i) => !("owner_raises" in i)), `${k} carries no raise key ${set} ${label}`);
      }
    }
  }
});

// ER-0, ER-1: the replay claim and grades routes answer the recorded bytes with the same route statements under every
// raise switch value, RAISE_EXAMPLES=on included: a baseline replay (no grounding arm) never carries raises, and no
// raise switch reaches a replay claim.
test("ER-0, ER-1: the replay routes answer the recorded bytes with the same statements under every raise switch, on included, before and after a full cron tick", async () => {
  const REPLAY = ["POST /v1/replay/claim", "POST /v1/replay/grades"];
  const pick = (a) => Object.fromEntries(REPLAY.map((k) => [k, { digest: digestOf(a[k]), sql: a[k].sql }]));
  const base = { before: pick(await graderAnswers()), after_tick: pick(await graderAnswers({}, { withTick: true })) };
  for (const set of ["before", "after_tick"]) for (const k of REPLAY) assert.equal(base[set][k].digest, recorded(set)[k], `${k} ${set} (unset)`);
  for (const extra of [{ RAISE_EXAMPLES: "on" }, { RAISE_EXAMPLES: " ON ", RAISE_EXAMPLES_AUX: "on" }, { RAISE_EXAMPLES: "record" },
    { RAISE_EXAMPLES: "off" }]) {
    const label = JSON.stringify(extra);
    for (const withTick of [false, true]) {
      const set = withTick ? "after_tick" : "before";
      const got = await graderAnswers(extra, { withTick });
      assert.deepEqual(pick(got), base[set], `the replay routes ${set} ${label}`);
      const c = JSON.parse(got["POST /v1/replay/claim"].text);
      assert.ok(c.items.length >= 2 && !("owner_raises" in c) && c.items.every((i) => !("owner_raises" in i)), `no raise key ${set} ${label}`);
    }
  }
});
