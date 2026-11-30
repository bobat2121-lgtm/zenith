// Grade ledger lane C (raise-first tuning): the grader routes answer the same bytes.
// GB-C1 and GB-C4 hold the SHA-256 of each grader route's response text, recorded on
// this lane's base commit (23a777a) before any lane C edit; every later commit of the
// lane re-runs this file unchanged. The four rubric routes are compared with JSON built
// from rubric.generated.js. Synthetic rows only (example.com, syn_* sources); the two
// covered tickers are picked from the bundled covered.json at run time and written as
// TST / TS2 before hashing, the whole covered list as "COVERED", and the bundle's rubric
// versions as r-VERSION / a-VERSION, so a rubric or coverage-list PR needs no re-record.
// Fixed clock (mock.timers, Date only) and a fixed crypto.randomUUID.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { hookJsonImports, zenithDb, newsDb, TOKENS } from "./helpers/worker-env.js";

hookJsonImports();
const { default: worker } = await import("../worker/src/index.js");
const R = await import("../worker/src/rubric.generated.js");
const { default: COVERED } = await import("../worker/src/covered.json", { with: { type: "json" } });

// Two covered tickers with plain letters (safe to replace on word boundaries); T has a sheet.
const PLAIN = COVERED.tickers.filter((t) => /^[A-Z]{3,5}$/.test(t));
const T = PLAIN.find((t) => R.COMPANIES[t]);
const T2 = PLAIN.find((t) => t !== T);
const NOW = Date.parse("2026-03-18T16:00:00.000Z");
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const ago = (ms) => new Date(NOW - ms).toISOString();

function norm(text) {
  let s = text.split(JSON.stringify(COVERED.tickers)).join('"COVERED"');
  s = s.split(R.RUBRIC_VERSION).join("r-VERSION");
  if (R.AUX_RUBRIC_VERSION) s = s.split(R.AUX_RUBRIC_VERSION).join("a-VERSION");
  return s.replace(new RegExp(`\\b${T}\\b`, "g"), "TST").replace(new RegExp(`\\b${T2}\\b`, "g"), "TS2");
}
const sha = (s) => createHash("sha256").update(s).digest("hex");

// A fixed clock and fixed UUIDs for the duration of fn.
async function frozen(fn) {
  let n = 0;
  mock.timers.enable({ apis: ["Date"], now: NOW });
  const uuid = mock.method(globalThis.crypto, "randomUUID", () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`);
  try { return await fn(); } finally { uuid.mock.restore(); mock.timers.reset(); }
}

const TOKEN = { admin: TOKENS.ADMIN_TOKEN, grader: TOKENS.GRADER_TOKEN, app: TOKENS.APP_TOKEN };
async function call(env, method, path, body, role = "grader") {
  const init = { method, headers: { authorization: `Bearer ${TOKEN[role]}`, "content-type": "application/json" } };
  if (body !== undefined) init.body = JSON.stringify(body);
  const r = await worker.fetch(new Request(`https://zenith.test${path}`, init), env);
  return { status: r.status, text: await r.text() };
}

let rowid = 0;
function item(env, over = {}) {
  const n = ++rowid;
  const it = { ticker: T, source_key: "syn_a", title: `synthetic item ${n}`, published: ago(3 * HOUR), nm_first_seen: ago(2 * HOUR), state: "pending", ...over };
  return Number(env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified, ingested_at, state,
      skip_reason, attempts, role, affects, excerpt, excerpt_status) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 1, ?, ?, NULL, 0, NULL, NULL, ?, ?)`)
    .run(n, it.source_key, it.ticker, `https://example.com/c/${n}`, it.title, it.published, it.nm_first_seen, it.nm_first_seen, it.state,
      it.excerpt ?? null, it.excerpt ? "ok" : null).lastInsertRowid);
}
function grade(env, itemId, over = {}) {
  const g = { ticker: env.DB.rows("SELECT ticker FROM items WHERE id = ?", itemId)[0].ticker, score: 75, band: null, run_id: "run-old", graded_at: ago(HOUR), ...over };
  const band = g.band ?? (g.score == null ? "duplicate" : g.score >= 90 ? "lead" : g.score >= 70 ? "digest" : g.score >= 40 ? "borderline" : "reject");
  const id = Number(env.DB.db.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, flags, confidence, read_source, graded_at)
    VALUES (?, ?, ?, 'r-test', 'm', ?, ?, 'synthetic why', '["reason:material"]', 0.8, 1, ?)`).run(itemId, g.ticker, g.run_id, g.score, band, g.graded_at).lastInsertRowid);
  const own = env.DB.rows("SELECT ticker FROM items WHERE id = ?", itemId)[0].ticker === g.ticker;
  if (own) env.DB.db.prepare("UPDATE items SET state = 'graded', grade_id = ? WHERE id = ?").run(id, itemId);
  return id;
}
function aux(env, over = {}) {
  const n = ++rowid;
  const it = { source_key: "syn_b", entity_key: "synthco", entity_name: "Synthco", title: `synthetic aux item ${n}`, nm_first_seen: ago(2 * HOUR), state: "pending", ...over };
  return Number(env.DB.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, published, category, nm_first_seen,
      ingested_at, state, attempts, coverage_subject) VALUES (?, ?, ?, ?, 'private', ?, ?, ?, NULL, ?, ?, ?, 0, 0)`)
    .run(n, it.source_key, it.entity_key, it.entity_name, `https://example.com/a/${n}`, it.title, ago(3 * HOUR), it.nm_first_seen, it.nm_first_seen, it.state).lastInsertRowid);
}
function auxGrade(env, itemId, over = {}) {
  const g = { score: 75, band: "digest", ...over };
  const id = Number(env.DB.db.prepare(`INSERT INTO aux_grades (item_id, run_id, entity, covered_ticker, score, band, why, reads_through, flags, confidence, read_source, graded_at)
    VALUES (?, 'aux-old', 'Synthco', NULL, ?, ?, 'synthetic aux why', '[]', '["reason:material"]', 0.8, 1, ?)`).run(itemId, g.score, g.band, ago(HOUR)).lastInsertRowid);
  env.DB.db.prepare("UPDATE aux_items SET state = 'graded', grade_id = ? WHERE id = ?").run(id, itemId);
  return id;
}
const label = (env, itemId, lbl, ticker, gradeId, at) => env.DB.db.prepare(
  "INSERT INTO feedback (item_id, label, ticker, grade_id, note, created_at) VALUES (?, ?, ?, ?, 'synthetic note', ?)").run(itemId, lbl, ticker, gradeId, at);
const auxLabel = (env, itemId, lbl, gradeId, at) => env.DB.db.prepare(
  "INSERT INTO aux_feedback (item_id, label, grade_id, note, created_at) VALUES (?, ?, ?, 'synthetic note', ?)").run(itemId, lbl, gradeId, at);

// The grader's read routes on a seeded database: labels of every kind, a cross-ticker
// grade, aux labels, a run and the ingest stamp.
async function readsScenario(env) {
  const out = {};
  const a = item(env, { nm_first_seen: ago(5 * HOUR) }); const ga = grade(env, a, { score: 40 });
  const b = item(env, { nm_first_seen: ago(4 * HOUR) }); const gb = grade(env, b, { score: 85 });
  const c = item(env, { nm_first_seen: ago(3 * HOUR) }); const gc = grade(env, c, { score: 95, run_id: "run-x" });
  const gc2 = grade(env, c, { ticker: T2, score: 72, run_id: "run-x" });
  const d = item(env, { nm_first_seen: ago(2 * DAY) }); const gd = grade(env, d, { score: 55 });
  item(env, { nm_first_seen: ago(HOUR) });
  label(env, a, "medium", T, ga, ago(50 * MIN));
  label(env, b, "high", T, gb, ago(40 * MIN));
  label(env, c, "noise", T2, gc2, ago(30 * MIN));
  label(env, d, "too_low", T, gd, ago(20 * MIN));
  label(env, d, "low", T, gd, ago(10 * MIN));
  label(env, c, "too_high", T, gc, ago(5 * MIN));
  const x = aux(env, { nm_first_seen: ago(5 * HOUR) }); const gx = auxGrade(env, x, { score: 45, band: "borderline" });
  const y = aux(env, { nm_first_seen: ago(4 * HOUR) }); const gy = auxGrade(env, y, { score: 80, band: "digest" });
  aux(env, { nm_first_seen: ago(HOUR) });
  auxLabel(env, x, "medium", gx, ago(30 * MIN));
  auxLabel(env, y, "noise", gy, ago(20 * MIN));
  env.DB.db.prepare("INSERT INTO runs (id, started_at, last_seen_at, claimed, graded) VALUES ('run-x', ?, ?, 3, 2)").run(ago(2 * HOUR), ago(HOUR));
  env.DB.db.prepare("INSERT INTO meta (key, value) VALUES ('last_ingest_at', ?)").run(ago(5 * MIN));
  for (const p of ["/v1/labels", `/v1/labels?since=${encodeURIComponent(ago(35 * MIN))}&limit=2`, `/v1/recent?ticker=${T}`, `/v1/recent?ticker=${T}&days=1&limit=2`,
    "/v1/aux/recent", "/v1/aux/recent?entity=Synthco&days=1", "/v1/aux/labels", "/v1/stats"]) {
    out[`GET ${p.replace(T, "TST")}`] = await call(env, "GET", p);
  }
  return out;
}

// Claim and submit, both pipelines, then the headline pass on what they graded.
async function writesScenario(env) {
  const out = {};
  const ids = [item(env, { nm_first_seen: ago(3 * HOUR), excerpt: "synthetic excerpt text" }), item(env, { nm_first_seen: ago(2 * HOUR) }), item(env, { nm_first_seen: ago(HOUR) })];
  const auxIds = [aux(env, { nm_first_seen: ago(3 * HOUR) }), aux(env, { nm_first_seen: ago(2 * HOUR) })];
  const claim = await call(env, "POST", "/v1/queue/claim", { limit: 10, run_id: "run-gb", model: "m" });
  out["POST /v1/queue/claim"] = claim;
  const cid = JSON.parse(claim.text).claim_id;
  const cg = (id, over = {}) => ({ item_id: id, score: 80, why: "synthetic order", read_source: true, confidence: 0.8, flags: ["reason:material"], ...over });
  out["POST /v1/grades"] = await call(env, "POST", "/v1/grades", { claim_id: cid, run_id: "run-gb", model: "m", grades: [
    cg(ids[0]), cg(`${ids[0]}#${T2}`, { score: 72, flags: ["reason:material", `also:${T2}`] }), cg(ids[1], { score: 45 }), cg(ids[2], { score: 150 })] });
  const ac = await call(env, "POST", "/v1/aux/claim", { limit: 10, run_id: "run-gb-aux", model: "m" });
  out["POST /v1/aux/claim"] = ac;
  const acid = JSON.parse(ac.text).claim_id;
  const ag = (id, over = {}) => ({ item_id: id, entity: "Synthco", score: 75, band: "digest", event_type: "contract", why: "synthetic aux order",
    reads_through: [], flags: ["reason:material"], confidence: 0.8, read_source: true, dup_of: null, covered_ticker: null, ...over });
  out["POST /v1/aux/grades"] = await call(env, "POST", "/v1/aux/grades", { claim_id: acid, run_id: "run-gb-aux", model: "m",
    grades: [ag(auxIds[0]), ag(auxIds[1], { score: 30, band: "reject", flags: ["reason:noise"] })] });
  const hc = await call(env, "POST", "/v1/headlines/claim", { limit: 10 });
  out["POST /v1/headlines/claim"] = hc;
  const h = JSON.parse(hc.text);
  out["POST /v1/headlines"] = await call(env, "POST", "/v1/headlines", { claim_id: h.claim_id,
    headlines: h.items.map((x, k) => ({ kind: x.kind, item_id: x.item_id, headline: `Synthetic headline number ${k + 1} for this card`, tag: "News" })) });
  return out;
}

// The golden-set replay: one armed baseline, an idle run, two golden rows.
async function replayScenario(env) {
  const out = {};
  const golden = env.DB.db.prepare(`INSERT INTO golden_items (code, class, basis, ticker, source_key, role, affects, title, url, published, first_seen,
      first_seen_rule, excerpt, excerpt_status, admit, expect, ref, note, active, added_at) VALUES (?, 'anchor', 'rule', ?, 'syn_c', NULL, NULL, ?, ?, ?, ?,
      'published_plus_1h', 'synthetic excerpt', 'ok', NULL, ?, NULL, 'synthetic note', 1, ?)`);
  const g1 = Number(golden.run("G1", T, "synthetic golden 1", "https://example.com/g/1", "2026-01-05T00:00:00Z", "2026-01-05T01:00:00Z",
    JSON.stringify({ [T]: [40, 60] }), ago(DAY)).lastInsertRowid);
  const g2 = Number(golden.run("G2", T, "synthetic golden 2", "https://example.com/g/2", "2026-01-06T00:00:00Z", "2026-01-06T01:00:00Z",
    JSON.stringify({ [T]: [70, 90] }), ago(DAY)).lastInsertRowid);
  env.DB.db.prepare("INSERT INTO runs (id, started_at, last_seen_at, claimed) VALUES ('run-idle', ?, ?, 0)").run(ago(MIN), ago(MIN));
  const armed = await call(env, "POST", "/v1/admin/replay", { action: "arm", kind: "baseline" }, "admin");
  assert.equal(armed.status, 200, armed.text);
  const rc = await call(env, "POST", "/v1/replay/claim", { limit: 10, run_id: "run-idle", local: { live: R.RUBRIC_VERSION } });
  out["POST /v1/replay/claim"] = rc;
  const c = JSON.parse(rc.text);
  const gr = (id, score) => ({ item_id: id, score, why: "synthetic", read_source: true, confidence: 0.7, flags: ["reason:material"] });
  out["POST /v1/replay/grades"] = await call(env, "POST", "/v1/replay/grades", { claim_id: c.claim_id, run_id: "run-idle", rubric_version: c.rubric_version,
    model: "m", grades: [gr(g1, 50), gr(g2, 95)] });
  return out;
}

const newEnv = (extra = {}) => ({ DB: zenithDb(), NEWS: newsDb(), ...TOKENS, ...extra });
async function digests(extra = {}) {
  rowid = 0;
  return frozen(async () => {
    const all = {};
    for (const s of [readsScenario, writesScenario, replayScenario]) Object.assign(all, await s(newEnv(extra)));
    return Object.fromEntries(Object.entries(all).map(([k, r]) => [k, `${r.status} ${sha(norm(r.text))}`]));
  });
}

// Recorded on 23a777a (the lane's base commit), before any lane C edit.
const GB_C1 = {
  "GET /v1/labels": "200 64ab5798281c8ba4157d2075b5e930b53d655eb7fc0e97a3ee8ff323047c680f",
  "GET /v1/labels?since=2026-03-18T15%3A25%3A00.000Z&limit=2": "200 ef13381f2a3241a34d8b57a41736e41a23fc5152d7f20fe12679f9eb4fd6c8be",
  "GET /v1/recent?ticker=TST": "200 cadedc02f901b554e4ccd2167fa1f863d15680b30f5b9c80493df6a87628e9cb",
  "GET /v1/recent?ticker=TST&days=1&limit=2": "200 6b89da495f24de7af7b68bc90b9ee56cee35969021196567932388c3a3f93326",
  "GET /v1/aux/recent": "200 1f40302fc7b60c2f16365a717dd93f5e29d40d06fa38424f8dac7c3c90390c7f",
  "GET /v1/aux/recent?entity=Synthco&days=1": "200 15a82d45762fc86fc335a678dee74c60f2a95b718bbb17f52bd88044f03c2134",
  "GET /v1/aux/labels": "200 ee98d896cd5978f828e44536d12981c98d621cb31ca3c258876631e395389b8b",
  "POST /v1/queue/claim": "200 154bf8834b76eeb3a311e7dab5ef0e2b66d657b112f783a93a4b012ca0d96d06",
  "POST /v1/grades": "200 7ca011ea85b798d9cc1fa89a2ddbfef3f378d6ad6ff2686acf271bd39a0af53a",
  "POST /v1/aux/claim": "200 3c7a431567352fcf49c40eb1a13f5049e4d14e64ed6704cda0404bd7a873a618",
  "POST /v1/aux/grades": "200 12221ecc7594aaf058c9268430a2e69c03153edf7f325bb70e110d3907388302",
  "POST /v1/headlines/claim": "200 ab9c7b73f96884dda668baad460ce2950b5d5ba9499ceb261cf21cc381a393d1",
  "POST /v1/replay/claim": "200 ab520dac6ade23178b5eea667e25c0347a77911381aeefd509dca492e1cef7ea",
};
// The same method for the stats route, the replay submit and the headline submit.
const GB_C4 = {
  "GET /v1/stats": "200 f466b88ecc590563636305d32fabff947bc8f48321f3890e15fe8845b8a44fcf",
  "POST /v1/replay/grades": "200 504f17efd25616e253b2910c0699d38ef5617cdefa2d331f40b55839f5fdece8",
  "POST /v1/headlines": "200 2958fcb9ed7502a4211e833bf036cc9d73f95dc8b3d2a7ca8263c7bbc28dd388",
};

test("GB-C1: the grader routes' response bytes equal the digests recorded on the base commit", async () => {
  assert.ok(T && T2, "two plain covered tickers");
  const got = await digests();
  if (process.env.GB_C_RECORD) console.log(JSON.stringify(got, null, 1));
  for (const [route, want] of Object.entries(GB_C1)) assert.equal(got[route], want, route);
});

test("GB-C1: the four rubric routes equal JSON built from rubric.generated.js", async () => {
  const env = newEnv();
  const want = {
    "/v1/rubric": { rubric_version: R.RUBRIC_VERSION, core: R.CORE, tickers: Object.keys(R.COMPANIES).sort(), has_peers: Boolean(R.PEERS) },
    [`/v1/rubric/${T}`]: { rubric_version: R.RUBRIC_VERSION, ticker: T, sheet: R.COMPANIES[T] },
    "/v1/rubric/peers": R.PEERS ? { rubric_version: R.RUBRIC_VERSION, peers: R.PEERS } : { error: "no peer notes" },
    "/v1/rubric/aux": { rubric_version: R.AUX_RUBRIC_VERSION, aux: R.AUX_RUBRIC },
  };
  for (const [p, body] of Object.entries(want)) {
    const r = await call(env, "GET", p);
    assert.equal(r.text, JSON.stringify(body), p);
  }
});

test("GB-C4: GET /v1/stats, POST /v1/replay/grades and POST /v1/headlines equal the digests recorded on the base commit", async () => {
  const got = await digests();
  for (const [route, want] of Object.entries(GB_C4)) assert.equal(got[route], want, route);
});

// --- GB-C2, GB-C3, FO-1 ------------------------------------------------------------------------
// The lane's switches, each setting and all together.
const SWITCHES = [{}, { RAISE_OWN_CARD: "off" }, { NEAR_MISS: "off" }, { RAISE_LIFT: "on" }, { RAISE_OWN_CARD: "off", NEAR_MISS: "off", RAISE_LIFT: "on" }];
// A D1 wrapper: records every prepared statement's text; throws on the ones `fail` picks.
function wrapDb(d, fail = () => false) {
  const seen = [];
  return { seen, db: d.db, rows: (...a) => d.rows(...a), exec: (s) => d.exec(s),
    batch: (stmts) => { seen.push("batch"); return d.batch(stmts); },
    prepare(sql) { seen.push(sql); if (fail(sql)) throw new Error("synthetic D1 failure"); return d.prepare(sql); } };
}
async function run(scenarios, extra = {}, fail) {
  rowid = 0;
  return frozen(async () => {
    const out = {}, sql = [];
    for (const s of scenarios) {
      const env = newEnv(extra);
      env.DB = wrapDb(env.DB, fail);
      Object.assign(out, await s(env));
      sql.push(...env.DB.seen);
    }
    return { bodies: Object.fromEntries(Object.entries(out).map(([k, r]) => [k, `${r.status} ${sha(norm(r.text))}`])), sql };
  });
}

test("GB-C2: the grader routes' bytes are the same with RAISE_OWN_CARD, NEAR_MISS and RAISE_LIFT unset, off or on", async () => {
  const want = { ...GB_C1, ...GB_C4 };
  for (const extra of SWITCHES) {
    const got = await digests(extra);
    assert.deepEqual(Object.keys(got).sort(), Object.keys(want).sort());
    for (const [route, d] of Object.entries(want)) assert.equal(got[route], d, `${route} ${JSON.stringify(extra)}`);
  }
});

test("GB-C3: one claim and one grade submit (both pipelines) prepare the same SQL texts under every switch setting", async () => {
  const base = (await run([writesScenario])).sql;
  assert.ok(base.length > 10);
  for (const extra of SWITCHES.slice(1)) assert.deepEqual((await run([writesScenario], extra)).sql, base, JSON.stringify(extra));
  assert.ok(!base.some((s) => s.includes("/* gl-c */")), "no lane C statement on the claim or submit paths");
});

// Label posts through the app routes, both pipelines.
async function labelScenario(env) {
  const out = {};
  const a = item(env); grade(env, a, { score: 40 });
  const x = aux(env); auxGrade(env, x, { score: 45, band: "borderline" });
  out["POST /v1/feedback"] = await call(env, "POST", "/v1/feedback", { item_id: a, label: "medium", ticker: T, note: "synthetic" }, "app");
  out["POST /v1/aux/feedback"] = await call(env, "POST", "/v1/aux/feedback", { item_id: x, label: "medium", note: "synthetic" }, "app");
  return out;
}

test("FO-1: a DB that fails every lane C statement changes nothing on claim, grade submit and label posts", async () => {
  const marked = (sql) => sql.includes("/* gl-c */");
  const plain = await run([readsScenario, writesScenario, replayScenario, labelScenario]);
  const failing = await run([readsScenario, writesScenario, replayScenario, labelScenario], {}, marked);
  assert.deepEqual(failing.bodies, plain.bodies);
  for (const [route, d] of Object.entries({ ...GB_C1, ...GB_C4 })) if (route in plain.bodies) assert.equal(plain.bodies[route], d, route);
  assert.ok(plain.bodies["POST /v1/feedback"].startsWith("200 ") && plain.bodies["POST /v1/aux/feedback"].startsWith("200 "));
});
