// Earnings summaries must never change what the grader sees.
//  EG-1: env A (EARNINGS unset, earnings tables empty) and env B (EARNINGS=summarize, every earnings table
//        seeded with the synthetic fixture set) give every grader-role route the same status and body bytes,
//        and the routes prepare the same SQL with the same binds (batches included). No grader route names an
//        earnings table. Later earnings changes extend this file; it must keep passing unchanged.
// Synthetic rows only: syn_* sources, example.com URLs, the earnings fixtures (TST, TS2, syn_aux, Testco).
// Two covered tickers picked from the bundled covered.json at run time are written TST / TS2 before
// comparing, the whole covered list "COVERED" and the bundle's rubric versions r-VERSION / a-VERSION.
// Fixed clock (mock.timers, Date only) and a fixed crypto.randomUUID; waitUntil promises are awaited.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { hookJsonImports, zenithDb, newsDb, TOKENS } from "./helpers/worker-env.js";
import { seedEarnings, EARNINGS_TABLES, TESTCO_RELEASE, TESTCO_TRANSCRIPT } from "./helpers/earnings-fixtures.js";
import { seedVerifyEvent, addVerifyText, verifySummaryFor } from "./helpers/earnings-cli.js";

hookJsonImports();
const { default: worker } = await import("../worker/src/index.js");
const R = await import("../worker/src/rubric.generated.js");
const { default: COVERED } = await import("../worker/src/covered.json", { with: { type: "json" } });

const PLAIN = COVERED.tickers.filter((t) => /^[A-Z]{3,5}$/.test(t));
const T = PLAIN.find((t) => R.COMPANIES[t]);
const T2 = PLAIN.find((t) => t !== T);
const NOW = Date.parse("2026-03-18T16:00:00.000Z");
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const ago = (ms) => new Date(NOW - ms).toISOString();
const sha = (s) => createHash("sha256").update(s).digest("hex");
function norm(text) {
  let s = text.split(JSON.stringify(COVERED.tickers)).join('"COVERED"');
  s = s.split(R.RUBRIC_VERSION).join("r-VERSION");
  if (R.AUX_RUBRIC_VERSION) s = s.split(R.AUX_RUBRIC_VERSION).join("a-VERSION");
  return s.replace(new RegExp(`\\b${T}\\b`, "g"), "TST").replace(new RegExp(`\\b${T2}\\b`, "g"), "TS2");
}
async function frozen(fn) {
  let n = 0;
  mock.timers.enable({ apis: ["Date"], now: NOW });
  const uuid = mock.method(globalThis.crypto, "randomUUID", () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`);
  try { return await fn(); } finally { uuid.mock.restore(); mock.timers.reset(); }
}

// Records every statement run, with its binds, and every batch.
function recorded(d) {
  const log = [];
  const wrap = (st) => ({ sql: st.sql, args: st.args, raw: st, bind: (...a) => wrap(st.bind(...a)),
    all: () => { log.push([st.sql, st.args]); return st.all(); },
    first: (c) => { log.push([st.sql, st.args]); return st.first(c); },
    run: () => { log.push([st.sql, st.args]); return st.run(); },
    runSync: () => st.runSync() });
  return { log, inner: d, db: d.db, rows: (...a) => d.rows(...a), exec: (s) => d.exec(s), prepare: (sql) => wrap(d.prepare(sql)),
    batch: (stmts) => { log.push(["batch", stmts.map((s) => [s.sql, s.args])]); return d.batch(stmts.map((s) => s.raw ?? s)); } };
}

const TOKEN = { admin: TOKENS.ADMIN_TOKEN, grader: TOKENS.GRADER_TOKEN, app: TOKENS.APP_TOKEN };
async function call(env, method, path, body, role = "grader") {
  const init = { method, headers: { authorization: `Bearer ${TOKEN[role]}`, "content-type": "application/json" } };
  if (body !== undefined) init.body = JSON.stringify(body);
  const pending = [];
  const r = await worker.fetch(new Request(`https://zenith.test${path}`, init), env, { waitUntil: (p) => { pending.push(p); } });
  const out = { status: r.status, ct: r.headers.get("content-type"), text: await r.text() };
  await Promise.all(pending);
  return out;
}

// --- Synthetic rows (written through the raw handle, so they are not recorded) ---------------------------
let rowid = 0;
function item(env, over = {}) {
  const n = ++rowid;
  const it = { ticker: T, source_key: "syn_eg", title: `synthetic earnings-bytes item ${n}`, published: ago(3 * HOUR), seen: ago(2 * HOUR), state: "pending",
    excerpt: null, ...over };
  return Number(env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified, ingested_at, state,
      skip_reason, attempts, role, affects, excerpt, excerpt_status) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 1, ?, ?, NULL, 0, NULL, NULL, ?, ?)`)
    .run(n, it.source_key, it.ticker, `https://example.com/syn/eg/${n}`, it.title, it.published, it.seen, it.seen, it.state,
      it.excerpt, it.excerpt ? "ok" : null).lastInsertRowid);
}
function grade(env, itemId, over = {}) {
  const own = env.DB.rows("SELECT ticker FROM items WHERE id = ?", itemId)[0].ticker;
  const g = { ticker: own, score: 75, run_id: "syn_run_eg_prev", ...over };
  const band = g.score >= 90 ? "lead" : g.score >= 70 ? "digest" : g.score >= 40 ? "borderline" : "reject";
  const id = Number(env.DB.db.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, flags, confidence, read_source, graded_at)
    VALUES (?, ?, ?, 'r-syn', 'syn-model', ?, ?, 'synthetic why', '["reason:material"]', 0.8, 1, ?)`).run(itemId, g.ticker, g.run_id, g.score, band, ago(HOUR)).lastInsertRowid);
  if (g.ticker === own) env.DB.db.prepare("UPDATE items SET state = 'graded', grade_id = ? WHERE id = ?").run(id, itemId);
  return id;
}
function aux(env, over = {}) {
  const n = ++rowid;
  const it = { title: `synthetic earnings-bytes aux item ${n}`, seen: ago(2 * HOUR), ...over };
  return Number(env.DB.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, published, category, nm_first_seen,
      ingested_at, state, attempts, coverage_subject) VALUES (?, 'syn_eg_aux', 'synthwing', 'Synthwing', 'private', ?, ?, ?, NULL, ?, ?, 'pending', 0, 0)`)
    .run(n, `https://example.com/syn/eg-aux/${n}`, it.title, ago(3 * HOUR), it.seen, it.seen).lastInsertRowid);
}
function auxGrade(env, itemId, score, band) {
  const id = Number(env.DB.db.prepare(`INSERT INTO aux_grades (item_id, run_id, entity, covered_ticker, score, band, why, reads_through, flags, confidence, read_source, graded_at)
    VALUES (?, 'syn_aux_eg_prev', 'Synthwing', NULL, ?, ?, 'synthetic aux why', '[]', '["reason:material"]', 0.8, 1, ?)`).run(itemId, score, band, ago(HOUR)).lastInsertRowid);
  env.DB.db.prepare("UPDATE aux_items SET state = 'graded', grade_id = ? WHERE id = ?").run(id, itemId);
  return id;
}

// --- Scenarios ---------------------------------------------------------------------------------------------
async function reads(env) {
  const out = {};
  const a = item(env, { seen: ago(5 * HOUR) }); const ga = grade(env, a, { score: 40 });
  const b = item(env, { seen: ago(4 * HOUR) }); const gb = grade(env, b, { score: 85 });
  const c = item(env, { seen: ago(3 * HOUR) }); grade(env, c, { score: 95, run_id: "syn_run_eg_x" });
  const gc2 = grade(env, c, { ticker: T2, score: 72, run_id: "syn_run_eg_x" });
  const label = (id, lbl, tk, g, t) => env.DB.db.prepare("INSERT INTO feedback (item_id, label, ticker, grade_id, note, created_at) VALUES (?, ?, ?, ?, 'synthetic note', ?)")
    .run(id, lbl, tk, g, t);
  label(a, "medium", T, ga, ago(50 * MIN));
  label(b, "high", T, gb, ago(40 * MIN));
  label(c, "noise", T2, gc2, ago(30 * MIN));
  const x = aux(env, { seen: ago(5 * HOUR) }); const gx = auxGrade(env, x, 45, "borderline");
  env.DB.db.prepare("INSERT INTO aux_feedback (item_id, label, grade_id, note, created_at) VALUES (?, 'medium', ?, 'synthetic note', ?)").run(x, gx, ago(30 * MIN));
  env.DB.db.prepare("INSERT INTO runs (id, started_at, last_seen_at, claimed, graded) VALUES ('syn_run_eg_x', ?, ?, 3, 2)").run(ago(2 * HOUR), ago(HOUR));
  const paths = ["/v1/labels", "/v1/recent", `/v1/recent?ticker=${T}`, "/v1/aux/recent", "/v1/aux/labels", "/v1/stats",
    "/v1/rubric", `/v1/rubric/${T}`, "/v1/rubric/peers", "/v1/rubric/aux",
    "/v1/calendar", `/v1/calendar?days=120&ticker=${T}`, "/v1/calendar?from=2026-03-01&days=60", "/v1/calibration"];
  for (const p of paths) out[`GET ${p.replace(T, "TST")}`] = await call(env, "GET", p);
  out["POST /v1/replay/claim (none armed)"] = await call(env, "POST", "/v1/replay/claim", { limit: 5, run_id: "syn_run_eg_idle_none" });
  return out;
}
async function writes(env) {
  const out = {};
  const ids = [item(env, { seen: ago(3 * HOUR), excerpt: "Synthetic excerpt of a claimed item." }), item(env, { seen: ago(2 * HOUR) })];
  const auxIds = [aux(env, { seen: ago(3 * HOUR) })];
  const claim = await call(env, "POST", "/v1/queue/claim", { limit: 10, run_id: "syn_run_eg", model: "syn-model" });
  out["POST /v1/queue/claim"] = claim;
  const cid = JSON.parse(claim.text).claim_id;
  const more = { pipeline: "coverage", item_id: ids[0], claim_id: cid, run_id: "syn_run_eg" };
  out["POST /v1/more (map)"] = await call(env, "POST", "/v1/more", more);
  out["POST /v1/more (window)"] = await call(env, "POST", "/v1/more", { ...more, window: 1 });
  const cg = (id, over = {}) => ({ item_id: id, score: 80, why: "synthetic order", read_source: true, confidence: 0.8, flags: ["reason:material"], ...over });
  out["POST /v1/grades"] = await call(env, "POST", "/v1/grades", { claim_id: cid, run_id: "syn_run_eg", model: "syn-model", grades: [cg(ids[0]), cg(ids[1], { score: 45 })] });
  const ac = await call(env, "POST", "/v1/aux/claim", { limit: 10, run_id: "syn_run_eg_aux", model: "syn-model" });
  out["POST /v1/aux/claim"] = ac;
  out["POST /v1/aux/grades"] = await call(env, "POST", "/v1/aux/grades", { claim_id: JSON.parse(ac.text).claim_id, run_id: "syn_run_eg_aux", model: "syn-model",
    grades: [{ item_id: auxIds[0], entity: "Synthwing", score: 75, band: "digest", event_type: "contract", why: "synthetic aux order", reads_through: [],
      flags: ["reason:material"], confidence: 0.8, read_source: true, dup_of: null, covered_ticker: null }] });
  const hc = await call(env, "POST", "/v1/headlines/claim", { limit: 10 });
  out["POST /v1/headlines/claim"] = hc;
  return out;
}
async function replay(env) {
  const out = {};
  const golden = env.DB.db.prepare(`INSERT INTO golden_items (code, class, basis, ticker, source_key, role, affects, title, url, published, first_seen,
      first_seen_rule, excerpt, excerpt_status, admit, expect, ref, note, active, added_at) VALUES (?, 'anchor', 'rule', ?, 'syn_eg_gold', NULL, NULL, ?, ?, ?, ?,
      'published_plus_1h', 'synthetic excerpt', 'ok', NULL, ?, NULL, 'synthetic note', 1, ?)`);
  golden.run("SYNEG1", T, "synthetic golden 1", "https://example.com/syn/eg-gold/1", "2026-01-05T00:00:00Z", "2026-01-05T01:00:00Z",
    JSON.stringify({ [T]: [40, 60] }), ago(DAY));
  env.DB.db.prepare("INSERT INTO runs (id, started_at, last_seen_at, claimed) VALUES ('syn_run_eg_idle', ?, ?, 0)").run(ago(MIN), ago(MIN));
  const armed = await call(env.raw, "POST", "/v1/admin/replay", { action: "arm", kind: "baseline" }, "admin");
  assert.equal(armed.status, 200, armed.text);
  out["POST /v1/replay/claim"] = await call(env, "POST", "/v1/replay/claim", { limit: 10, run_id: "syn_run_eg_idle", local: { live: R.RUBRIC_VERSION } });
  return out;
}

// ticks: scheduled() cron ticks on the raw env before the scenario (both envs, so only the earnings stage differs). The tick
// time is 10 minutes on, so the seeded pending earnings candidate is due. Console and fetch are stubbed (offline).
async function cronTicks(raw, n, fetchImpl = async () => new Response("offline", { status: 404 })) {
  const log = mock.method(console, "log", () => {}), warn = mock.method(console, "warn", () => {}), error = mock.method(console, "error", () => {});
  const realFetch = globalThis.fetch;
  globalThis.fetch = fetchImpl;
  try {
    for (let i = 0; i < n; i++) {
      const waits = [];
      await worker.scheduled({ cron: "*/5 * * * *", scheduledTime: NOW + 10 * MIN }, raw, { waitUntil: (p) => waits.push(p) });
      await Promise.all(waits);
    }
  } finally { log.mock.restore(); warn.mock.restore(); error.mock.restore(); globalThis.fetch = realFetch; }
}

// One fresh database per scenario; `on` = env B. Seeding and arming go through the raw handle (not recorded).
// prep(raw): more rows for env B before the ticks; prepAsync(raw env): requests env B makes first (not recorded);
// after(raw): read env B (or A) after them.
async function run(on, extra = {}, { ticks = 0, seen = [], prep = null, prepAsync = null, after = null, fetchImpl } = {}) {
  rowid = 0;
  return frozen(async () => {
    const bodies = {}, sql = [];
    for (const scenario of [reads, writes, replay]) {
      const raw = { DB: zenithDb(), NEWS: newsDb(), ...TOKENS, ...extra, ...(on ? { EARNINGS: "summarize" } : {}) };
      if (on) seedEarnings(raw.DB, { now: new Date(NOW).toISOString() });
      if (on && prep) prep(raw.DB);
      if (on && prepAsync) await prepAsync(raw);
      if (ticks) {
        await cronTicks(raw, ticks, fetchImpl);
        seen.push(raw.DB.rows("SELECT tries, last_status FROM earnings_candidates WHERE last_status = 'ir_host_not_own'").map((r) => ({ ...r })));
        if (after) after(raw.DB);
      }
      const DB = recorded(raw.DB);
      const env = { ...raw, DB, raw };
      Object.assign(bodies, await scenario(env));
      sql.push(...DB.log);
    }
    return { bodies: Object.fromEntries(Object.entries(bodies).map(([k, r]) => [k, `${r.status} ${r.ct} ${norm(r.text)}`])), sql: norm(JSON.stringify(sql)) };
  });
}

const EARNINGS_TABLE = new RegExp(`\\b(${EARNINGS_TABLES.join("|")})\\b`);

test("EG-1: the earnings-table guard matches every table name as a word and nothing longer", () => {
  for (const t of EARNINGS_TABLES) {
    assert.match(`SELECT * FROM ${t} WHERE 1`, EARNINGS_TABLE, t);
    assert.doesNotMatch(`group:${t}x`, EARNINGS_TABLE, `${t}x`);
  }
  assert.doesNotMatch("SELECT key, value FROM zenith_state", EARNINGS_TABLE);
});
const GRADER_ROUTES = ["POST /v1/queue/claim", "POST /v1/aux/claim", "GET /v1/recent", "GET /v1/aux/recent", "GET /v1/labels", "GET /v1/aux/labels",
  "GET /v1/rubric", "GET /v1/rubric/TST", "GET /v1/rubric/peers", "GET /v1/rubric/aux", "GET /v1/stats", "GET /v1/calendar", "GET /v1/calibration",
  "POST /v1/replay/claim", "POST /v1/headlines/claim", "POST /v1/more (map)"];

for (const [name, extra] of [["default switches", {}], ["MORE_READS=on", { MORE_READS: "on" }]]) {
  test(`EG-1 (${name}): every grader route answers the same bytes and runs the same SQL with EARNINGS unset (empty tables) and summarize (fixtures seeded)`, async () => {
    assert.ok(T && T2, "two plain covered tickers");
    const a = await run(false, extra);
    const b = await run(true, extra);
    for (const r of GRADER_ROUTES) assert.ok(r in a.bodies, r);
    assert.deepEqual(Object.keys(b.bodies), Object.keys(a.bodies));
    for (const k of Object.keys(a.bodies)) assert.equal(sha(b.bodies[k]), sha(a.bodies[k]), k);
    assert.equal(b.sql, a.sql);
    assert.ok(a.sql.length > 1000, "the recorder saw the routes' statements");
    for (const k of ["POST /v1/queue/claim", "POST /v1/aux/claim", "GET /v1/calendar", "GET /v1/stats", "GET /v1/calibration", "POST /v1/replay/claim"]) {
      assert.match(a.bodies[k], /^200 /, k);
    }
    assert.doesNotMatch(a.sql, EARNINGS_TABLE, "no grader route names an earnings table");
    for (const body of Object.values(b.bodies)) {
      assert.doesNotMatch(body, /Testco/, "no earnings row reaches a grader answer");
      assert.doesNotMatch(body, EARNINGS_TABLE);
      assert.ok(!body.includes(TESTCO_RELEASE.slice(0, 40)) && !body.includes(TESTCO_TRANSCRIPT.slice(0, 40)));
    }
  });
}

test("EG-1: the seeded env B really holds rows in every earnings table", () => {
  const d = zenithDb();
  seedEarnings(d);
  for (const t of EARNINGS_TABLES) assert.ok(d.rows(`SELECT COUNT(*) AS n FROM ${t}`)[0].n > 0, t);
});

test("EG-2: after three cron ticks in env B (the earnings stage working a due candidate), every grader route answers the same bytes and SQL as env A", async () => {
  const seen = [];
  const a = await run(false, {}, { ticks: 3 });
  const b = await run(true, {}, { ticks: 3, seen });
  assert.equal(seen.length, 3);
  for (const s of seen) assert.ok(s.some((c) => c.tries >= 2), `the stage ran in env B: ${JSON.stringify(s)}`);
  assert.deepEqual(Object.keys(b.bodies), Object.keys(a.bodies));
  for (const k of Object.keys(a.bodies)) assert.equal(sha(b.bodies[k]), sha(a.bodies[k]), k);
  assert.equal(b.sql, a.sql);
  assert.doesNotMatch(a.sql, EARNINGS_TABLE, "no grader route names an earnings table");
  for (const body of Object.values(b.bodies)) assert.doesNotMatch(body, /Testco/);
});

// EAPI-10: the earnings routine's claims and summaries, made through POST /v1/earnings/claim and /v1/earnings/summary in
// env B (a first take, then a full summary after a transcript arrives, and one claim left open), and the earnings token
// set in both envs: every grader route still answers the same bytes and SQL as env A. The routes draw their own UUIDs,
// so the grader routes' claim ids match env A's.
const ETOKEN = "syn-earnings-token-0123456789abcdef-eg";
async function apiSummaries(raw) {
  let k = 0;
  const uuid = mock.method(globalThis.crypto, "randomUUID", () => `e0000000-0000-4000-8000-${String(++k).padStart(12, "0")}`);
  try {
    const post = async (path, body) => {
      const r = await worker.fetch(new Request(`https://zenith.test${path}`, { method: "POST", body: JSON.stringify(body),
        headers: { authorization: `Bearer ${ETOKEN}`, "content-type": "application/json" } }), raw, { waitUntil() {} });
      return { status: r.status, json: await r.json() };
    };
    const ev = seedVerifyEvent(raw.DB, { subject: "TS3", ticker: "TS3", releaseAt: ago(2 * HOUR) });
    const c1 = await post("/v1/earnings/claim", { event_id: ev.event });
    assert.equal(c1.json.stage, "first_take");
    assert.equal((await post("/v1/earnings/summary", { claim_id: c1.json.claim_id, summary: verifySummaryFor("coverage-first-take.json", ev.event) })).status, 200);
    addVerifyText(raw.DB, ev.event, "transcript");
    const c2 = await post("/v1/earnings/claim", { event_id: ev.event });
    assert.equal(c2.json.stage, "full");
    assert.equal((await post("/v1/earnings/summary", { claim_id: c2.json.claim_id, summary: verifySummaryFor("coverage-full.json", ev.event) })).status, 200);
    const open = await post("/v1/earnings/claim", {});
    assert.equal(open.status, 200);
    assert.match(String(open.json.claim_id), /^e0000000-/, "the backstop left one claim open (the fixture aux event's first take)");
    assert.equal(raw.DB.rows("SELECT COUNT(*) AS n FROM earnings_summaries WHERE event_id = ?", ev.event)[0].n, 2);
  } finally { uuid.mock.restore(); }
}

test("EAPI-10: with the routine's claims and summaries stored through the API (and the earnings token set), every grader route answers the same bytes and SQL as env A", async () => {
  const extra = { EARNINGS_TOKEN: ETOKEN };
  const a = await run(false, extra);
  const b = await run(true, extra, { prepAsync: apiSummaries });
  for (const r of GRADER_ROUTES) assert.ok(r in a.bodies, r);
  assert.deepEqual(Object.keys(b.bodies), Object.keys(a.bodies));
  for (const k of Object.keys(a.bodies)) assert.equal(sha(b.bodies[k]), sha(a.bodies[k]), k);
  assert.equal(b.sql, a.sql);
  assert.doesNotMatch(a.sql, EARNINGS_TABLE, "no grader route names an earnings table");
  for (const body of Object.values(b.bodies)) {
    assert.doesNotMatch(body, /Testco|Othercorp|Gizmo|Testsat/, "no earnings text or card reaches a grader answer");
    assert.doesNotMatch(body, EARNINGS_TABLE);
  }
});

// EP-8: the cron stage finds and stores a transcript in env B (a synthetic Stock Analysis index and page behind a stub
// fetch); the transcript lives only in earnings_texts (doc_texts unchanged) and /v1/more and every other grader
// route still answer the same bytes and SQL as env A.
test("EP-8: a transcript stored by the poll in env B: doc_texts unchanged, grader routes (incl. /v1/more) identical to env A", async () => {
  const { readFileSync } = await import("node:fs");
  const page = readFileSync(new URL("./fixtures/earnings/tst-transcript.html", import.meta.url), "utf8")
    .replace("Earnings Call: Q3 2026", "Earnings Call: Q4 2025").replace("Nov 10, 2026", "Mar 17, 2026");
  const sa = "https://stockanalysis.com";
  const pageUrl = `${sa}/stocks/tst/transcripts/2001-q4-2025/`;
  const routes = {
    [`${sa}/robots.txt`]: "User-agent: *\nDisallow: /e/\nDisallow: /p/\n",
    [`${sa}/stocks/tst/transcripts/`]: `<main><a href="/stocks/tst/transcripts/2001-q4-2025/">Earnings Call: Q4 2025</a><div>Mar 17, 2026</div></main>`,
    [pageUrl]: page,
    [`${sa}/terms-of-use/`]: "<main><p>Synthetic terms.</p></main>",
  };
  const asked = [];
  const fetchImpl = async (url) => { asked.push(String(url)); return routes[String(url)] ? new Response(routes[String(url)], { status: 200 }) : new Response("offline", { status: 404 }); };
  const prep = (d) => {
    d.db.prepare("UPDATE earnings_watch SET transcript_status = 'ok' WHERE subject = 'TST'").run();
    d.db.prepare(`INSERT INTO earnings_events (universe_id, watch_id, pipeline, subject, period_key, period_label, state, release_at, release_src, call_at,
      call_at_source, poll_next_at, created_at, updated_at) VALUES ('u1', (SELECT id FROM earnings_watch WHERE subject = 'TST'), 'coverage', 'TST', 'FY2025Q4',
      'fourth quarter of 2025', 'released', ?, 'sec', ?, 'release', ?, ?, ?)`)
      .run(ago(20 * HOUR), ago(19 * HOUR), ago(MIN), ago(20 * HOUR), ago(20 * HOUR));
  };
  const counts = { a: [], b: [] };
  const after = (key) => (d) => counts[key].push({
    docs: d.rows("SELECT COUNT(*) AS n FROM doc_texts")[0].n,
    sa: key === "b" ? d.rows("SELECT COUNT(*) AS n FROM earnings_texts WHERE kind = 'transcript' AND source = 'stockanalysis' AND url = ?", pageUrl)[0].n : 0,
    state: key === "b" ? d.rows("SELECT state FROM earnings_events WHERE period_key = 'FY2025Q4'")[0].state : null,
  });
  const a = await run(false, {}, { ticks: 3, fetchImpl, after: after("a") });
  const b = await run(true, {}, { ticks: 3, fetchImpl, prep, after: after("b") });
  assert.equal(counts.b.length, 3);
  for (const [i, c] of counts.b.entries()) {
    assert.equal(c.sa, 1, "the transcript was stored");
    assert.equal(c.state, "transcript_found");
    assert.equal(c.docs, counts.a[i].docs, "doc_texts row count unchanged");
  }
  assert.ok(asked.includes(pageUrl));
  assert.deepEqual(Object.keys(b.bodies), Object.keys(a.bodies));
  for (const k of Object.keys(a.bodies)) assert.equal(sha(b.bodies[k]), sha(a.bodies[k]), k);
  assert.equal(b.sql, a.sql);
  for (const body of Object.values(b.bodies)) {
    assert.doesNotMatch(body, /Testco|Pat Example|synthetic widget/);
    assert.doesNotMatch(body, EARNINGS_TABLE);
  }
});
