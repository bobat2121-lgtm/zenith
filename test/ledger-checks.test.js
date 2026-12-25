// Grade ledger GL-A4: the daily reconciliation (ledger-checks.js). The cron stage in three short windows
// a day, the checks and their two insert-only repairs, the valve count against an independent count by
// cause, GET /v1/ledger, and the reconcile and report actions of POST /v1/admin/ledger. Tests LC-1 to LC-15.
// Synthetic rows only: TST / TS2 / TSTX tickers on rows written straight into the test database, syn_*
// sources and run ids, example.com URLs, "Synthetic item N" titles. The valve fixtures and the
// claim-and-submit flows need covered tickers: they are taken from the bundled covered.json at run time;
// none is written here.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { hookJsonImports, zenithDb, newsDb, TOKENS } from "./helpers/worker-env.js";
import { D1, fakeFetch } from "./helpers/d1.js";

hookJsonImports();
const { default: worker } = await import("../worker/src/index.js");
const C = await import("../worker/src/ledger-checks.js");
const L = await import("../worker/src/ledger.js");
const R = await import("../worker/src/rubric.generated.js");
const { LEDGER_CURRENT_SQL } = await import("../worker/src/ledger-backfill.js");
const { MUTED_SQL } = await import("../worker/src/tuning.js");
const { default: COVERED } = await import("../worker/src/covered.json", { with: { type: "json" } });
const GC_URL = new URL("../worker/src/grade-current.js", import.meta.url);
const GC = existsSync(GC_URL) ? await import(GC_URL.href) : null;

const PLAIN = COVERED.tickers.filter((t) => /^[A-Z]{3,5}$/.test(t));
const T = PLAIN[0]; // a covered ticker, for the cards the feeds must show
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const iso = (ms) => new Date(ms).toISOString();
const dayOf = (ms) => iso(ms).slice(0, 10);
const TOKEN = { admin: TOKENS.ADMIN_TOKEN, grader: TOKENS.GRADER_TOKEN, app: TOKENS.APP_TOKEN };
const ROWS_A_DAY = C.CHECKS.length + 1; // every check and the 'ran' row
// The pinned stage order of the 5-minute cron (test/brief-store.test.js, test/auxiliary-ingest.test.js).
const ORDER = ["ingest", "delivery", "enrich", "bill lines", "aux ingest", "wargov excerpts", "gate budget", "aux text", "expansion backfill",
  "brief store", "sec parties"];
const SUNDAY_15Z = Date.UTC(2026, 0, 4, 15, 0);
const TUE_0705_ET = Date.UTC(2026, 0, 6, 12, 5);
const TICK = Date.UTC(2026, 0, 6, 0, 52);
const HOOK = "https://example.com/syn-hook/lead";

// --- Harness -----------------------------------------------------------------------------------
const newEnv = (extra = {}) => ({ DB: zenithDb(), NEWS: newsDb(), ...TOKENS, ...extra });
const q = (env, sql, ...a) => env.DB.db.prepare(sql).all(...a).map((r) => ({ ...r }));
const one = (env, sql, ...a) => q(env, sql, ...a)[0];
const setCutover = (env, cov = 0, aux = 0) => {
  env.DB.db.prepare("INSERT INTO meta (key, value) VALUES ('ledger_cutover:coverage', ?), ('ledger_cutover:aux', ?)").run(String(cov), String(aux));
};
// A D1 wrapper: seen lists every SQL text; hooks.prepare(sql) may throw; hooks.bind(sql, args) sees each bind.
function wrap(db, hooks = {}) {
  const seen = [];
  return new Proxy(db, {
    get(t, k) {
      if (k === "prepare") {
        return (sql) => {
          seen.push(sql);
          hooks.prepare?.(sql);
          const st = t.prepare(sql);
          if (!hooks.bind) return st;
          return new Proxy(st, { get(s, j) { const v = s[j]; return j === "bind" ? (...a) => { hooks.bind(sql, a); return v.apply(s, a); } : typeof v === "function" ? v.bind(s) : v; } });
        };
      }
      if (k === "seen") return seen;
      const v = t[k];
      return typeof v === "function" ? v.bind(t) : v;
    },
  });
}
function recCtx() { const waits = []; return { ctx: { waitUntil: (p) => { waits.push(p); } }, waits }; }
async function send(env, method, path, { role = "admin", body, ctx = null } = {}) {
  const init = { method, headers: { "content-type": "application/json" } };
  if (role) init.headers.authorization = `Bearer ${TOKEN[role]}`;
  if (body !== undefined) init.body = JSON.stringify(body);
  const rec = ctx === "rec" ? recCtx() : null;
  const r = await worker.fetch(new Request(`https://zenith.test${path}`, init), env, rec ? rec.ctx : undefined);
  const text = await r.text();
  if (rec) await Promise.all(rec.waits);
  let parsed = null;
  try { parsed = JSON.parse(text); } catch { parsed = null; }
  return { status: r.status, text, json: parsed };
}
// The real feed handlers, through the route table with the app token.
const appFeed = (env, path) => (qs) => worker.fetch(new Request(`https://zenith.test${path}?${qs}`, { headers: { authorization: `Bearer ${TOKENS.APP_TOKEN}` } }), env);
const feedsOf = (env) => ({ coverage: appFeed(env, "/v1/feed"), aux: appFeed(env, "/v1/aux/feed") });
const depsOf = (env, feeds = feedsOf(env)) => ({ tickers: COVERED.tickers, muted: MUTED_SQL, feeds });
const runAt = (env, now, opts = {}) => C.runChecks(env, { now, dry: false, deps: depsOf(env), ...opts });
const byId = (r) => Object.fromEntries(r.rows.map((x) => [x.check_id, x]));
const stored = (env, day) => Object.fromEntries(q(env, "SELECT * FROM ledger_checks WHERE day = ?", day).map((r) => [r.check_id, { ...r, detail: JSON.parse(r.detail_json ?? "null") }]));
const statuses = (r) => Object.fromEntries(r.rows.map((x) => [x.check_id, x.status]));
const LEDGER_RE = /\b(ledger_texts|rule_manifests|claim_inputs|grade_stamps|grade_events|grade_submissions|run_facts|grader_reads|ledger_checks|ledger_epoch)\b/;

// One 5-minute cron invocation with fetch offline (or the given stub) and the console captured.
async function cron(env, t, { fetchStub } = {}) {
  const labels = [], errors = [], warns = [];
  const log = mock.method(console, "log", (label) => { labels.push(label); });
  const error = mock.method(console, "error", (label) => { errors.push(String(label)); });
  const warn = mock.method(console, "warn", (label) => { warns.push(String(label)); });
  const realFetch = globalThis.fetch;
  globalThis.fetch = fetchStub ?? (async () => new Response("offline", { status: 404 }));
  let threw = null;
  try {
    const waits = [];
    await worker.scheduled({ cron: "*/5 * * * *", scheduledTime: t }, env, { waitUntil: (p) => waits.push(p) });
    await Promise.all(waits);
  } catch (e) { threw = e; } finally { log.mock.restore(); error.mock.restore(); warn.mock.restore(); globalThis.fetch = realFetch; }
  return { labels, errors, warns, threw };
}

// --- Synthetic rows ----------------------------------------------------------------------------
let seq = 0;
function addItem(env, over = {}) {
  const n = ++seq;
  const it = { ticker: "TST", source_key: "syn_src_a", nm_first_seen: iso(Date.now() - 2 * DAY), published: iso(Date.now() - 3 * DAY), state: "graded",
    skip_reason: null, admit: null, released_at: null, role: null, nm_rowid: 700_000 + n, ...over };
  return Number(env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified, ingested_at,
      state, skip_reason, attempts, role, affects, admit, released_at) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 1, ?, ?, ?, 0, ?, NULL, ?, ?)`)
    .run(it.nm_rowid, it.source_key, it.ticker, `https://example.com/syn/c/${n}`, `Synthetic item ${n}`, it.published, it.nm_first_seen, it.nm_first_seen,
      it.state, it.skip_reason, it.role, it.admit, it.released_at).lastInsertRowid);
}
function addGrade(env, itemId, { ticker = "TST", run = null, at = iso(Date.now() - DAY), score = 80, band, pointer = false } = {}) {
  const b = band ?? (score == null ? "duplicate" : score >= 90 ? "lead" : score >= 70 ? "digest" : score >= 40 ? "borderline" : "reject");
  const id = Number(env.DB.db.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, graded_at)
      VALUES (?, ?, ?, 'r-syn', 'syn-model', ?, ?, 'Synthetic reason', ?)`).run(itemId, ticker, run, score, b, at).lastInsertRowid);
  if (pointer) env.DB.db.prepare("UPDATE items SET grade_id = ? WHERE id = ?").run(id, itemId);
  return id;
}
function addAuxItem(env, over = {}) {
  const n = ++seq;
  const it = { source_key: "syn_src_b", nm_first_seen: iso(Date.now() - 2 * DAY), state: "graded", skip_reason: null, admit: null, released_at: null,
    nm_rowid: 800_000 + n, ...over };
  return Number(env.DB.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, published, category, nm_first_seen,
      ingested_at, state, skip_reason, attempts, coverage_subject, admit, released_at) VALUES (?, ?, 'synthco', 'Synthco', 'private', ?, ?, ?, NULL, ?, ?, ?, ?, 0, 0, ?, ?)`)
    .run(it.nm_rowid, it.source_key, `https://example.com/syn/a/${n}`, `Synthetic aux item ${n}`, iso(Date.now() - 3 * DAY), it.nm_first_seen, it.nm_first_seen,
      it.state, it.skip_reason, it.admit, it.released_at).lastInsertRowid);
}
function addAuxGrade(env, itemId, { run, at = iso(Date.now() - DAY), score = 80, band, pointer = true } = {}) {
  const b = band ?? (score == null ? "duplicate" : score >= 90 ? "lead" : score >= 70 ? "digest" : score >= 40 ? "borderline" : "reject");
  const id = Number(env.DB.db.prepare(`INSERT INTO aux_grades (item_id, run_id, entity, score, band, event_type, why, rubric_version, model, graded_at)
      VALUES (?, ?, 'Synthco', ?, ?, 'contract', 'Synthetic aux reason', 'a-syn', 'syn-model', ?)`).run(itemId, run ?? `syn_run_ax${++seq}`, score, b, at).lastInsertRowid);
  if (pointer) env.DB.db.prepare("UPDATE aux_items SET grade_id = ? WHERE id = ?").run(id, itemId);
  return id;
}
const label = (env, itemId, lab, ticker) => env.DB.db.prepare("INSERT INTO feedback (item_id, label, grade_id, ticker, created_at) VALUES (?, ?, NULL, ?, ?)")
  .run(itemId, lab, ticker, iso(Date.now() - HOUR));
const auxLabel = (env, itemId, lab) => env.DB.db.prepare("INSERT INTO aux_feedback (item_id, grade_id, label, created_at) VALUES (?, NULL, ?, ?)")
  .run(itemId, lab, iso(Date.now() - HOUR));
const pref = (env, key, action) => env.DB.db.prepare("INSERT INTO source_prefs (source_key, action, updated_at) VALUES (?, ?, ?)").run(key, action, iso(Date.now()));

// Items the grader can claim (the claim-and-submit flows), as in test/ledger-record.test.js.
function claimable(env) {
  const n = ++seq;
  return Number(env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified, ingested_at,
      state, skip_reason, attempts, role, affects) VALUES (?, 'syn_src_a', ?, ?, ?, ?, NULL, ?, 1, ?, 'pending', NULL, 0, NULL, NULL)`)
    .run(900_000 + n, T, `https://example.com/syn/c/${n}`, `Synthetic item ${n}`, iso(Date.now() - 3 * HOUR), iso(Date.now() - HOUR + n * 1000),
      iso(Date.now() - HOUR + n * 1000)).lastInsertRowid);
}
function auxClaimable(env) {
  const n = ++seq;
  return Number(env.DB.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, published, category, nm_first_seen,
      ingested_at, state, attempts, coverage_subject) VALUES (?, 'syn_src_b', 'synthco', 'Synthco', 'private', ?, ?, ?, NULL, ?, ?, 'pending', 0, 0)`)
    .run(950_000 + n, `https://example.com/syn/a/${n}`, `Synthetic aux item ${n}`, iso(Date.now() - 3 * HOUR), iso(Date.now() - HOUR + n * 1000),
      iso(Date.now() - HOUR + n * 1000)).lastInsertRowid);
}
const cg = (id, over = {}) => ({ item_id: id, score: 80, why: "Synthetic reason", read_source: true, confidence: 0.8, flags: ["reason:material"], ...over });
const ag = (id, over = {}) => ({ item_id: id, entity: "Synthco", score: 75, band: "digest", event_type: "contract", why: "Synthetic aux reason",
  reads_through: [], flags: ["reason:material"], confidence: 0.8, read_source: true, dup_of: null, covered_ticker: null, ...over });
async function gradeThrough(env, ids, run, { ctx = "rec", submitCtx = ctx } = {}) {
  const c = await send(env, "POST", "/v1/queue/claim", { role: "grader", body: { run_id: run, limit: 10, model: "syn-model" }, ctx });
  assert.equal(c.status, 200, c.text);
  const body = { claim_id: c.json.claim_id, run_id: run, model: "syn-model", rubric_version: R.RUBRIC_VERSION, grades: ids.map((id) => cg(id)) };
  const s = await send(env, "POST", "/v1/grades", { role: "grader", body, ctx: submitCtx });
  assert.equal(s.json.accepted, ids.length, s.text);
  return { claim: c.json, body, res: s };
}
async function auxGradeThrough(env, ids, run) {
  const c = await send(env, "POST", "/v1/aux/claim", { role: "grader", body: { run_id: run, limit: 10, model: "syn-model" }, ctx: "rec" });
  assert.equal(c.status, 200, c.text);
  const s = await send(env, "POST", "/v1/aux/grades", { role: "grader", ctx: "rec",
    body: { claim_id: c.json.claim_id, run_id: run, model: "syn-model", rubric_version: R.AUX_RUBRIC_VERSION, grades: ids.map((id) => ag(id)) } });
  assert.equal(s.json.accepted, ids.length, s.text);
}
const newestGradedAt = (env) => Math.max(Date.parse(one(env, "SELECT MAX(graded_at) AS t FROM grades").t || 0), Date.parse(one(env, "SELECT MAX(graded_at) AS t FROM aux_grades").t || 0));

// A clean system: two coverage grades and one aux grade through the real claim and submit routes, every
// write of ledger.js done, the cut-over stored. tickAt: three hours after the newest grade (no open run).
async function cleanEnv() {
  const env = newEnv();
  setCutover(env);
  await gradeThrough(env, [claimable(env), claimable(env)], "syn_run_clean");
  await auxGradeThrough(env, [auxClaimable(env)], "syn_run_clean_aux");
  return { env, tickAt: newestGradedAt(env) + 3 * HOUR };
}

// --- LC-1, LC-1b: the tick gate and the cron stage ---------------------------------------------
test("LC-1: isLedgerTick is true only at minutes 50-54 of hours 0-2 UTC; at a Sunday 15:00Z and a weekday 07:05 ET tick the cron makes no ledger statement and logs the pinned stages only", async () => {
  const base = Date.UTC(2026, 0, 6, 0, 0);
  for (let m = 0; m < 24 * 60; m++) {
    const h = Math.floor(m / 60), mm = m % 60;
    for (const s of [0, 59_999]) assert.equal(C.isLedgerTick(base + m * MIN + s), h <= 2 && mm >= 50 && mm < 55, `${h}:${mm}`);
  }
  for (const bad of [NaN, undefined, "x"]) assert.equal(C.isLedgerTick(bad), false);
  for (const t of [SUNDAY_15Z, TUE_0705_ET]) {
    const env = newEnv();
    env.DB = wrap(env.DB);
    const r = await cron(env, t);
    assert.equal(r.threw, null);
    assert.deepEqual(r.labels, ORDER, iso(t));
    assert.ok(!env.DB.seen.some((s) => /ledger_checks|ledger_epoch|ledger_cutover/.test(s)), `no ledger statement at ${iso(t)}`);
    assert.equal(q(env, "SELECT COUNT(*) AS n FROM ledger_checks")[0].n, 0);
  }
});

// The four fixture shapes of the tests that run the cron at Date.now() (test/aux-text.test.js A31,
// test/auxiliary-api.test.js, test/expansion.test.js, test/worker.test.js), rebuilt here with the same helpers.
const SHAPES = {
  "aux text": () => {
    const env = newEnv();
    addAuxItem(env, { state: "pending" });
    addAuxItem(env, { state: "pending", source_key: "syn_src_notices" });
    return env;
  },
  "mixed aux": () => {
    const env = newEnv({ DISCORD_LEAD_WEBHOOK: HOOK });
    addGrade(env, addItem(env, { ticker: T, nm_first_seen: iso(Date.now() - HOUR) }), { ticker: T, score: 95, pointer: true, at: iso(Date.now() - 30 * MIN) });
    addGrade(env, addItem(env, { ticker: T }), { ticker: T, score: 72, pointer: true });
    addAuxGrade(env, addAuxItem(env), { score: 92 });
    addAuxGrade(env, addAuxItem(env, { nm_first_seen: iso(Date.now() - HOUR) }), { score: 74 });
    return env;
  },
  expansion: () => {
    const env = newEnv();
    for (const score of [94, 75, 70, 40]) addAuxGrade(env, addAuxItem(env), { score, at: iso(Date.now() - 3 * DAY) });
    const regraded = addAuxItem(env);
    addAuxGrade(env, regraded, { score: 90, at: iso(Date.now() - 2 * DAY) });
    addAuxGrade(env, regraded, { score: 40, at: iso(Date.now() - DAY) });
    return env;
  },
  coverage: () => {
    const env = { DB: new D1(), NEWS: newsDb(), ...TOKENS, DISCORD_LEAD_WEBHOOK: HOOK };
    const id = addItem(env, { ticker: T, nm_first_seen: iso(Date.now() - HOUR) });
    addGrade(env, id, { ticker: T, score: 95, pointer: true, at: iso(Date.now() - 30 * MIN) });
    return env;
  },
};
// Every table but the ledger tables (and the ledger's own meta key), as sorted JSON rows.
function tablesOf(env) {
  const db = env.DB.db;
  const out = {};
  for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all()) {
    if (L.LEDGER_TABLES.includes(name)) continue;
    let rows = db.prepare(`SELECT * FROM "${name}"`).all().map((r) => ({ ...r }));
    if (name === "meta") rows = rows.filter((r) => r.key !== "ledger_epoch");
    if (name === "sqlite_sequence") rows = rows.filter((r) => !L.LEDGER_TABLES.includes(r.name));
    out[name] = rows.map((r) => JSON.stringify(r)).sort();
  }
  return out;
}
const dropLedger = (env) => { for (const t of L.LEDGER_TABLES) env.DB.db.exec(`DROP TABLE IF EXISTS ${t}`); };

test("LC-1b: a suite run during the tick: for each of the four Date.now() cron fixtures, the 00:52Z run differs from a 03:52Z run only by the ledger rows and one \"ledger\" line; with the ledger tables missing, by one warning", async () => {
  const FIXED = Date.UTC(2026, 0, 6, 1, 30);
  for (const missing of [false, true]) {
    for (const [name, build] of Object.entries(SHAPES)) {
      const runs = {};
      for (const t of [Date.UTC(2026, 0, 6, 0, 52), Date.UTC(2026, 0, 6, 3, 52)]) {
        let n = 0;
        mock.timers.enable({ apis: ["Date"], now: FIXED });
        const uuid = mock.method(globalThis.crypto, "randomUUID", () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`);
        try {
          seq = 0; // identical copies: the same ids, row ids and titles
          const env = build();
          if (missing) dropLedger(env);
          const f = fakeFetch((call) => (call.url.startsWith(HOOK) ? { json: { id: "syn_msg" } } : { status: 404, text: "offline" }));
          const r = await cron(env, t, { fetchStub: f });
          runs[t < Date.UTC(2026, 0, 6, 1) ? "inside" : "outside"] = { ...r, calls: f.calls.map((c) => `${c.method} ${c.url}`), tables: tablesOf(env),
            ledgerRows: missing ? 0 : q(env, "SELECT COUNT(*) AS n FROM ledger_checks")[0].n };
        } finally { uuid.mock.restore(); mock.timers.reset(); }
      }
      const { inside, outside } = runs;
      const what = `${name}${missing ? " (ledger tables missing)" : ""}`;
      assert.equal(inside.threw, null, what);
      assert.deepEqual([inside.errors, outside.errors], [[], []], what);
      assert.deepEqual(inside.calls, outside.calls, `${what}: the stubbed fetch saw the same calls`);
      assert.deepEqual(inside.tables, outside.tables, `${what}: every other table has the same rows`);
      assert.deepEqual(outside.labels, ORDER, what);
      if (missing) {
        assert.deepEqual(inside.labels, ORDER, what);
        assert.deepEqual(inside.warns.filter((w) => w.startsWith("ledger")), ["ledger: tick unavailable"], what);
      } else {
        assert.deepEqual(inside.labels, [...ORDER, "ledger"], what);
        assert.equal(inside.ledgerRows, ROWS_A_DAY, what);
        assert.equal(outside.ledgerRows, 0, what);
      }
    }
  }
});

// --- LC-2, LC-3, LC-5: the rows of a day --------------------------------------------------------
test("LC-2: a tick writes one row per check and the 'ran' row last for yesterday (UTC); a second tick that day makes one read and writes nothing; LEDGER_CHECKS=off makes no D1 call", async () => {
  const env = newEnv();
  setCutover(env);
  addGrade(env, addItem(env), { pointer: true });
  const order = [];
  const db = wrap(env.DB, { bind: (sql, a) => { if (sql.startsWith("INSERT INTO ledger_checks")) order.push(a[2]); } });
  const e = { ...env, DB: db };
  const r = await C.ledgerTick(e, { now: TICK, ...depsOf(env) });
  assert.equal(r.ran, true);
  assert.equal(r.day, "2026-01-05");
  assert.deepEqual(Object.keys(r.checks), [...C.CHECKS, "ran"]);
  assert.deepEqual(order, [...C.CHECKS, "ran"], "each check as it ends, 'ran' last");
  const rows = stored(env, "2026-01-05");
  assert.equal(Object.keys(rows).length, ROWS_A_DAY);
  assert.deepEqual([rows.ran.status, rows.ran.expect, rows.ran.universe_id], ["ok", C.CHECKS.length, "u1"]);
  assert.equal(rows.ran.value, Object.values(rows).filter((x) => x.check_id !== "ran" && ["ok", "warn"].includes(x.status)).length);
  assert.ok(JSON.parse(one(env, "SELECT value FROM meta WHERE key = 'ledger_epoch'").value).grades === 0, "the epoch is the stored cut-over");

  const before = db.seen.length;
  const again = await C.ledgerTick(e, { now: TICK + HOUR, ...depsOf(env) });
  assert.deepEqual(again, { ran: false, skipped: "done" });
  assert.equal(db.seen.length - before, 1, "one primary-key read");
  assert.ok(db.seen.at(-1).startsWith("SELECT 1 AS ok FROM ledger_checks"));
  assert.equal(order.length, ROWS_A_DAY, "nothing written");

  for (const off of ["off", " OFF "]) {
    const quiet = wrap(newEnv().DB);
    assert.deepEqual(await C.ledgerTick({ DB: quiet, LEDGER_CHECKS: off }, { now: TICK, ...depsOf(env) }), { ran: false, skipped: "off" });
    assert.equal(quiet.seen.length, 0);
  }
  // Only "off" turns it off.
  assert.equal((await C.ledgerTick({ ...newEnv(), LEDGER_CHECKS: "0" }, { now: TICK, ...depsOf(env) })).ran, true);
});

// The evidence-seal triggers this schema holds: none until their migration is in worker/migrations, then all.
const evidenceSealed = (env) => one(env, `SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'trigger' AND name IN (${L.EVIDENCE_SEAL_TRIGGERS.map((n) => `'${n}'`).join(", ")})`).n;

test("LC-3: a clean system is all ok (the evidence seal warns until its migration); then one fault at a time turns its own check", async () => {
  const fresh = async () => cleanEnv();
  {
    const { env, tickAt } = await fresh();
    // The day the grades were stored (the cron checks yesterday; reconcile may name any day).
    const r = await runAt(env, tickAt, { day: dayOf(newestGradedAt(env)) });
    const sealed = evidenceSealed(env);
    assert.ok([0, L.EVIDENCE_SEAL_TRIGGERS.length].includes(sealed), `evidence seal triggers: ${sealed}`);
    const want = Object.fromEntries([...C.CHECKS, "ran"].map((id) => [id, "ok"]));
    want.evidence_seal = sealed === L.EVIDENCE_SEAL_TRIGGERS.length ? "ok" : "warn";
    assert.deepEqual(statuses(r), want, JSON.stringify(r.rows.filter((x) => x.status !== "ok").map((x) => [x.check_id, x.detail])));
    const s = byId(r);
    assert.deepEqual([s.seal.value, s.seal.expect, s.evidence_seal.value, s.evidence_seal.expect], [10, 10, sealed, 12]);
    assert.equal(s.runs.value, 3, "three grades accepted that day");
    assert.ok(s.runs.detail.chars_per_grade > 0, "characters served per grade");
  }
  { // the evidence seal: warn with none of its triggers, ok with all 12, whichever migrations this tree holds
    const { env, tickAt } = await fresh();
    const seal = async (t) => { const e = byId(await runAt(env, t)).evidence_seal; return [e.status, e.value, e.expect]; };
    for (const n of L.EVIDENCE_SEAL_TRIGGERS) env.DB.db.exec(`DROP TRIGGER IF EXISTS ${n}`);
    assert.deepEqual(await seal(tickAt), ["warn", 0, 12]);
    env.DB.db.exec("CREATE TABLE syn_seal_stand_in (x INTEGER)");
    for (const n of L.EVIDENCE_SEAL_TRIGGERS) env.DB.db.exec(`CREATE TRIGGER ${n} BEFORE DELETE ON syn_seal_stand_in BEGIN SELECT 1; END`);
    assert.deepEqual(await seal(tickAt + DAY), ["ok", 12, 12]);
  }
  { // a seal trigger dropped
    const { env, tickAt } = await fresh();
    env.DB.db.exec("DROP TRIGGER grades_no_update");
    const s = byId(await runAt(env, tickAt));
    assert.deepEqual([s.seal.status, s.seal.value], ["red", 9]);
  }
  { // a grade row removed (its trigger dropped first): counts fall against the day before
    const { env, tickAt } = await fresh();
    assert.equal(byId(await runAt(env, tickAt)).counts.status, "ok");
    env.DB.db.exec("DROP TRIGGER grades_no_delete");
    env.DB.db.exec("DELETE FROM grades WHERE id = (SELECT MAX(id) FROM grades)");
    const s = byId(await runAt(env, tickAt + DAY));
    assert.equal(s.counts.status, "red");
    assert.equal(s.counts.value, 1);
  }
  { // a pointer that is not the item's newest grade
    const { env, tickAt } = await fresh();
    const item = one(env, "SELECT id, grade_id FROM items WHERE grade_id IS NOT NULL LIMIT 1");
    addGrade(env, item.id, { ticker: T, run: "syn_run_extra", at: iso(tickAt - 2 * HOUR - MIN) });
    const s = byId(await runAt(env, tickAt));
    assert.equal(s.conservation.status, "red");
    assert.equal(s.conservation.detail.coverage.pointer_not_newest, 1);
  }
  { // a regrade whose submit-time event was withheld: repaired, warn
    const { env, tickAt } = await fresh();
    const item = one(env, "SELECT id, grade_id FROM items WHERE grade_id IS NOT NULL LIMIT 1");
    const n = addGrade(env, item.id, { ticker: T, run: "syn_run_regrade", at: iso(tickAt - 2 * HOUR - MIN), pointer: true });
    const s = byId(await runAt(env, tickAt));
    assert.deepEqual([s.events.status, s.events.value, s.events.detail.coverage.repaired], ["warn", 0, 1]);
    assert.deepEqual({ ...one(env, "SELECT kind, grade_id, by_grade_id, source FROM grade_events WHERE by_grade_id = ?", n) },
      { kind: "superseded", grade_id: item.grade_id, by_grade_id: n, source: "reconcile" });
  }
  { // a grade stored with the recording off: tied late to its claim (warn); one never claimed: none (red)
    const { env, tickAt } = await fresh();
    const x = claimable(env);
    await gradeThrough(env, [x], "syn_run_off", { submitCtx: null });
    const t = newestGradedAt(env) + 3 * HOUR;
    let s = byId(await runAt(env, t));
    assert.deepEqual([s.stamps.status, s.stamps.value, s.stamps.detail.coverage.late], ["warn", 0, 1]);
    assert.equal(one(env, "SELECT tie FROM grade_stamps WHERE grade_id = (SELECT grade_id FROM items WHERE id = ?)", x).tie, "late");
    addGrade(env, addItem(env), { run: "syn_run_never_claimed", at: iso(t - 3 * HOUR), pointer: true });
    s = byId(await runAt(env, t));
    assert.deepEqual([s.stamps.status, s.stamps.value], ["red", 1]);
  }
  { // an aux regrade whose submit-time event was withheld: repaired as 'reconcile', warn
    const { env, tickAt } = await fresh();
    const a = one(env, "SELECT id, grade_id FROM aux_items WHERE grade_id IS NOT NULL LIMIT 1");
    const n = addAuxGrade(env, a.id, { run: "syn_run_aux_regrade", at: iso(tickAt - 2 * HOUR - MIN) });
    const s = byId(await runAt(env, tickAt));
    assert.deepEqual([s.events.status, s.events.value, s.events.detail.aux.repaired, s.events.detail.aux.still_missing], ["warn", 0, 1, 0]);
    assert.deepEqual({ ...one(env, "SELECT pipeline, kind, item_id, ticker, grade_id, by_grade_id, source FROM grade_events WHERE pipeline = 'aux' AND by_grade_id = ?", n) },
      { pipeline: "aux", kind: "superseded", item_id: a.id, ticker: null, grade_id: a.grade_id, by_grade_id: n, source: "reconcile" });
  }
  { // a replaced grade with no event that no repair reaches (both grades before the cut-over): partition warn, then red once
    // the events backfill is recorded
    const env = newEnv();
    const item = addItem(env);
    addGrade(env, item, { run: "syn_run_old1", at: iso(Date.now() - 50 * HOUR), pointer: true });
    addGrade(env, item, { run: "syn_run_old2", at: iso(Date.now() - 49 * HOUR), pointer: true });
    setCutover(env, one(env, "SELECT MAX(id) AS n FROM grades").n, 0);
    let s = byId(await runAt(env, Date.now()));
    assert.deepEqual([s.events.status, s.partition.status, s.partition.value, s.partition.detail.coverage.unclassified], ["ok", "warn", 1, 1]);
    env.DB.db.prepare("INSERT INTO meta (key, value) VALUES ('ledger_events_backfilled:coverage', ?)").run(iso(Date.now()));
    s = byId(await runAt(env, Date.now() + DAY));
    assert.deepEqual([s.partition.status, s.partition.value, s.partition.detail.coverage.events_backfilled], ["red", 1, 1]);
  }
  { // an item whose grade was rejected and which then ran out of attempts (skipped as grading_failed): journal red, with its id
    const { env, tickAt } = await fresh();
    const x = claimable(env);
    const c = await send(env, "POST", "/v1/queue/claim", { role: "grader", body: { run_id: "syn_run_rejected", limit: 10, model: "syn-model" }, ctx: "rec" });
    assert.equal(c.status, 200, c.text);
    const sub = await send(env, "POST", "/v1/grades", { role: "grader", ctx: "rec",
      body: { claim_id: c.json.claim_id, run_id: "syn_run_rejected", model: "syn-model", rubric_version: R.RUBRIC_VERSION, grades: [cg(x, { score: 150 })] } });
    assert.equal(sub.json.rejected.length, 1, sub.text);
    const rejectedAt = one(env, "SELECT at FROM grade_submissions WHERE item_id = ?", x).at;
    env.DB.db.prepare("UPDATE items SET state = 'skipped', skip_reason = 'grading_failed' WHERE id = ?").run(x);
    const s = byId(await runAt(env, tickAt, { day: rejectedAt.slice(0, 10) }));
    assert.deepEqual([s.journal.status, s.journal.value, s.journal.detail.lost, s.journal.detail.items, s.journal.detail.rejects_day],
      ["red", 1, { coverage: 1, aux: 0 }, { coverage: [x], aux: [] }, 1]);
  }
});

test("LC-5: fail-open: a check that throws is written 'error' and the rest and 'ran' are still written; the cron stages before it log as usual; with the ledger tables dropped nothing throws and nothing is logged as an error", async () => {
  const env = newEnv();
  setCutover(env);
  addGrade(env, addItem(env), { pointer: true });
  const db = wrap(env.DB, { prepare: (sql) => { if (sql.includes("type = 'trigger' AND name IN ('grades_no_update'")) throw new Error("synthetic seal failure"); } });
  const r = await cron({ ...env, DB: db }, TICK);
  assert.equal(r.threw, null);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.labels, [...ORDER, "ledger"]);
  const rows = stored(env, "2026-01-05");
  assert.equal(Object.keys(rows).length, ROWS_A_DAY);
  assert.deepEqual([rows.seal.status, rows.seal.detail.error], ["error", "synthetic seal failure"]);
  assert.equal(rows.ran.value, C.CHECKS.length - 1);
  for (const id of C.CHECKS.filter((x) => x !== "seal")) assert.notEqual(rows[id].status, "error", id);

  const gone = newEnv();
  dropLedger(gone);
  const g = await cron(gone, TICK);
  assert.equal(g.threw, null);
  assert.deepEqual(g.errors, []);
  assert.deepEqual(g.labels, ORDER);
  assert.deepEqual(g.warns.filter((w) => w.startsWith("ledger")), ["ledger: tick unavailable"]);
  // Straight calls: the checks themselves never throw either.
  const direct = await C.runChecks(gone, { now: TICK, dry: false, deps: depsOf(gone) });
  assert.ok(direct.rows.length === ROWS_A_DAY && direct.write_failed === ROWS_A_DAY);
});

// --- LC-4, LC-4b, LC-10: events, retractions, partition ------------------------------------------
// Cross-ticker cases on TST items (TS2 the other ticker), all graded before t0 unless said.
function crossFixture(env, t0) {
  const h = (n) => iso(t0 - n * HOUR);
  const f = {};
  // A: left out by a newer primary run, graded 1 hour before t0 (the item's run may still be open).
  f.A = addItem(env);
  f.A_p1 = addGrade(env, f.A, { run: "syn_run_a1", at: h(10), pointer: true });
  f.A_c = addGrade(env, f.A, { ticker: "TS2", run: "syn_run_a1", at: h(10) });
  f.A_p2 = addGrade(env, f.A, { run: "syn_run_a2", at: h(1), pointer: true });
  // B: displaced by a newer grade of the same ticker.
  f.B = addItem(env);
  f.B_p1 = addGrade(env, f.B, { run: "syn_run_b1", at: h(6), pointer: true });
  f.B_c1 = addGrade(env, f.B, { ticker: "TS2", run: "syn_run_b1", at: h(6) });
  f.B_p2 = addGrade(env, f.B, { run: "syn_run_b2", at: h(5), pointer: true });
  f.B_c2 = addGrade(env, f.B, { ticker: "TS2", run: "syn_run_b2", at: h(5) });
  // C: a cross-ticker grade whose run stored no primary grade.
  f.C = addItem(env);
  f.C_p = addGrade(env, f.C, { run: "syn_run_c1", at: h(6), pointer: true });
  f.C_c = addGrade(env, f.C, { ticker: "TS2", run: "syn_run_c9", at: h(5) });
  // D: the critic's case: p in the primary's run, still shown; a newer n with no run id.
  f.D = addItem(env);
  f.D_p1 = addGrade(env, f.D, { run: "syn_run_d1", at: h(6), pointer: true });
  f.D_p = addGrade(env, f.D, { ticker: "TS2", run: "syn_run_d1", at: h(6) });
  f.D_n = addGrade(env, f.D, { ticker: "TS2", run: null, at: h(5) });
  return f;
}
const eventsOf = (env) => Object.fromEntries(q(env, "SELECT grade_id, kind, by_grade_id, source FROM grade_events WHERE pipeline = 'coverage'").map((e) => [e.grade_id, e]));

test("LC-4: cross-ticker events: retracted only once the item has had no grade for 2 hours; superseded when a newer grade of the ticker exists; a run with no primary; the critic's case; partition 0 unclassified", async () => {
  const env = newEnv();
  setCutover(env);
  const t0 = Date.now();
  const f = crossFixture(env, t0);
  let s = byId(await runAt(env, t0));
  let ev = eventsOf(env);
  assert.equal(ev[f.A_c], undefined, "A is open: graded 1 hour ago");
  assert.deepEqual([ev[f.B_c1].kind, ev[f.B_c1].by_grade_id, ev[f.B_c1].source], ["superseded", f.B_c2, "reconcile"]);
  assert.deepEqual([ev[f.C_c].kind, ev[f.C_c].by_grade_id], ["retracted", f.C_p]);
  assert.equal(ev[f.D_p], undefined, "the critic's p is still shown");
  assert.deepEqual([ev[f.D_n].kind, ev[f.D_n].by_grade_id], ["retracted", f.D_p1]);
  assert.deepEqual([ev[f.B_p1].kind, ev[f.B_p1].by_grade_id], ["superseded", f.B_p2], "the own-ticker repair");
  assert.equal(s.retractions.value, 3);
  assert.equal(s.partition.value, 0);
  assert.equal(s.partition.detail.coverage.open, 1, "A's cross-ticker grade waits: its item was graded 1 hour ago");

  s = byId(await runAt(env, t0 + 2 * HOUR + MIN));
  ev = eventsOf(env);
  assert.deepEqual([ev[f.A_c].kind, ev[f.A_c].by_grade_id], ["retracted", f.A_p2]);
  assert.deepEqual([ev[f.A_p1].kind, ev[f.A_p1].by_grade_id], ["superseded", f.A_p2]);
  assert.deepEqual([s.partition.status, s.partition.value, s.partition.detail.coverage.open], ["ok", 0, 0]);
  assert.equal(s.retractions.value, 1);
  // Nothing more on another run.
  const n = q(env, "SELECT COUNT(*) AS n FROM grade_events")[0].n;
  await runAt(env, t0 + 3 * HOUR);
  assert.equal(q(env, "SELECT COUNT(*) AS n FROM grade_events")[0].n, n);
});

// E: a cross-ticker grade retracted, then shown again with no new row of its ticker (the primary regraded by a
// pass with the same run id: two admin grades with a NULL run id).
function reshownFixture(env, t0) {
  const f = { E: addItem(env) };
  f.P1 = addGrade(env, f.E, { run: "syn_run_e1", at: iso(t0 - 50 * HOUR), pointer: true });
  f.Cx = addGrade(env, f.E, { ticker: "TS2", run: null, at: iso(t0 - 49 * HOUR) });
  return f;
}

test("LC-4b: a retracted cross-ticker grade shown again: partition still 0 unclassified, current_with_event 1, warn; the next day's tick does not turn it red", async () => {
  const env = newEnv();
  setCutover(env);
  env.DB.db.prepare("INSERT INTO meta (key, value) VALUES ('ledger_events_backfilled:coverage', ?), ('ledger_events_backfilled:aux', ?)").run(iso(Date.now()), iso(Date.now()));
  const t0 = Date.now();
  const f = reshownFixture(env, t0);
  let s = byId(await runAt(env, t0));
  assert.equal(eventsOf(env)[f.Cx].kind, "retracted");
  assert.deepEqual([s.partition.status, s.partition.value], ["ok", 0]);
  f.P2 = addGrade(env, f.E, { run: null, at: iso(t0 + DAY - 3 * HOUR), pointer: true });
  for (const k of [1, 2]) {
    s = byId(await runAt(env, t0 + k * DAY));
    assert.deepEqual([s.partition.status, s.partition.value, s.partition.detail.coverage.current_with_event, s.partition.detail.coverage.unclassified],
      ["warn", 0, 1, 0], `day ${k}`);
  }
  assert.equal(eventsOf(env)[f.P1].by_grade_id, f.P2);
});

test("LC-10: parity with grade-current.js: LEDGER_CURRENT_SQL equals coverageCurrentSql for every grade, and each event kind equals coverageStatusSql (none for current)", { skip: GC ? false : "grade-current.js is not on this branch" }, async () => {
  const currentOf = (env, frag) => Object.fromEntries(q(env, `SELECT g.id, ${frag} AS cur FROM grades g JOIN items i ON i.id = g.item_id`).map((r) => [r.id, r.cur]));
  const statusOf = (env) => Object.fromEntries(q(env, `SELECT g.id, ${GC.coverageStatusSql("g", "i")} AS s FROM grades g JOIN items i ON i.id = g.item_id`).map((r) => [r.id, r.s]));
  const kindsMatch = (env, except = []) => {
    const ev = eventsOf(env), st = statusOf(env);
    for (const [id, s] of Object.entries(st)) {
      if (except.includes(Number(id))) continue;
      assert.equal(ev[id]?.kind ?? "current", s, `grade ${id}`);
    }
  };
  // LC-4 fixture, every item quiet.
  {
    const env = newEnv();
    setCutover(env);
    const t0 = Date.now();
    crossFixture(env, t0);
    assert.deepEqual(currentOf(env, LEDGER_CURRENT_SQL), currentOf(env, GC.coverageCurrentSql("g", "i")));
    await runAt(env, t0 + 2 * HOUR + MIN);
    kindsMatch(env);
  }
  // LC-4b fixture, before and after the grade is shown again (then it keeps its retracted event: the one exception).
  {
    const env = newEnv();
    setCutover(env);
    const t0 = Date.now();
    const f = reshownFixture(env, t0);
    await runAt(env, t0);
    assert.deepEqual(currentOf(env, LEDGER_CURRENT_SQL), currentOf(env, GC.coverageCurrentSql("g", "i")));
    kindsMatch(env);
    addGrade(env, f.E, { run: null, at: iso(t0 + DAY - 3 * HOUR), pointer: true });
    await runAt(env, t0 + DAY);
    assert.deepEqual(currentOf(env, LEDGER_CURRENT_SQL), currentOf(env, GC.coverageCurrentSql("g", "i")));
    assert.equal(statusOf(env)[f.Cx], "current");
    kindsMatch(env, [f.Cx]);
  }
});

// --- LC-6, LC-7, LC-13, LC-14: the valve -----------------------------------------------------------
// The LC-6 fixture, on covered-ticker cards (coverage) or aux cards: a 55 High, an 80 Noise, a 75 from a
// demoted source, an 85 from a muted source, a 72 and a 60 with no label.
function valveFixture(env, pipe) {
  pref(env, "syn_demoted", "demote");
  pref(env, "syn_muted", "mute");
  const ids = {};
  const card = (k, score, over = {}) => {
    if (pipe === "coverage") { const id = addItem(env, { ticker: T, ...over }); addGrade(env, id, { ticker: T, score, pointer: true }); ids[k] = id; }
    else { const id = addAuxItem(env, over); addAuxGrade(env, id, { score }); ids[k] = id; }
    return ids[k];
  };
  const lab = (id, l) => (pipe === "coverage" ? label(env, id, l, T) : auxLabel(env, id, l));
  lab(card("high55", 55), "high");
  lab(card("noise80", 80), "noise");
  card("demoted75", 75, { source_key: "syn_demoted" });
  card("muted85", 85, { source_key: "syn_muted" });
  card("plain72", 72);
  card("plain60", 60);
  return ids;
}
const valveOf = async (env, feeds, now = Date.now()) => {
  const r = byId(await C.runChecks(env, { now, dry: true, deps: depsOf(env, feeds) }));
  return { coverage: r.valve_coverage, aux: r.valve_aux };
};
// A feed whose answers pass through edit(qs, body) (tuned: the For You read; untuned: the scores-only read).
const editFeed = (inner, edit) => async (qs) => { const res = await inner(qs); const body = await res.json(); return edit(qs, body) ?? body; };
const isTuned = (qs) => qs.includes("pin_lead_hours=0");

test("LC-6: the valve on its fixture: untuned 3, shown 2, added 1 (raised), removed by Noise 1 and by Demote 1, nothing else, muted 1, base shown_expected 3, ok; a lifted card is counted apart from raised", async () => {
  for (const pipe of ["coverage", "aux"]) {
    const env = newEnv();
    valveFixture(env, pipe);
    const v = (await valveOf(env))[pipe];
    const d = v.detail;
    assert.equal(v.status, "ok", JSON.stringify(d));
    assert.deepEqual([d.untuned, d.shown, d.added, d.added_raised, d.added_lifted, d.added_other, d.removed_noise, d.removed_demote, d.removed_other, d.muted_hidden],
      [3, 2, 1, 1, 0, 0, 1, 1, 0, 1], pipe);
    assert.deepEqual([d.base.shown_expected, d.base.muted, d.base.graded_70, d.floor, d.window_days, v.value, v.expect], [3, 1, 4, 70, 14, 0, 0], pipe);
    assert.deepEqual(d.day, { untuned: 0, shown: 0, added: 0 }, "first seen two days ago");
    // A lifted, unlabelled card in the tuned answer is "lifted", never "raised".
    const real = feedsOf(env);
    const lifted = { ...real, [pipe]: editFeed(real[pipe], (qs, body) => {
      if (isTuned(qs) && !qs.includes("before_id")) body.items.push({ item_id: 990_001, first_seen: iso(Date.now() - HOUR), label: null, lifted: 4, raised_in: 0, owner_pick: 0 });
    }) };
    const w = (await valveOf(env, lifted))[pipe].detail;
    assert.deepEqual([w.added, w.added_raised, w.added_lifted, w.added_other, w.day.added], [2, 1, 1, 0, 1], pipe);
  }
});

test("LC-7: valve red: a feed that drops one unlabelled 90 card from For You gives removed_other 1, red", async () => {
  for (const pipe of ["coverage", "aux"]) {
    const env = newEnv();
    const ids = valveFixture(env, pipe);
    const ninety = pipe === "coverage" ? addItem(env, { ticker: T }) : addAuxItem(env);
    if (pipe === "coverage") addGrade(env, ninety, { ticker: T, score: 90, pointer: true }); else addAuxGrade(env, ninety, { score: 90 });
    assert.ok(ids.plain72);
    const real = feedsOf(env);
    const drop = { ...real, [pipe]: editFeed(real[pipe], (qs, body) => { if (isTuned(qs)) body.items = body.items.filter((r) => r.item_id !== ninety); }) };
    const v = (await valveOf(env, drop))[pipe];
    assert.deepEqual([v.status, v.value, v.detail.removed_other, v.detail.reread], ["red", 1, 1, 1], pipe);
  }
});

test("LC-13: the valve sees a hide in the feed itself: one 85 card dropped from both reads is red against the independent base; a grade landing between two reads is not red", async () => {
  for (const pipe of ["coverage", "aux"]) {
    const env = newEnv();
    valveFixture(env, pipe);
    const hidden = pipe === "coverage" ? addItem(env, { ticker: T }) : addAuxItem(env);
    if (pipe === "coverage") addGrade(env, hidden, { ticker: T, score: 85, pointer: true }); else addAuxGrade(env, hidden, { score: 85 });
    const real = feedsOf(env);
    const both = { ...real, [pipe]: editFeed(real[pipe], (qs, body) => { body.items = body.items.filter((r) => r.item_id !== hidden); }) };
    const v = (await valveOf(env, both))[pipe];
    assert.equal(v.detail.removed_other, 0, pipe);
    assert.deepEqual([v.detail.untuned, v.detail.base.shown_expected, v.detail.reread, v.status], [3, 4, 1, "red"], pipe);
    // A card graded between the first scores-only read and the base read: the second reads agree.
    const env2 = newEnv();
    valveFixture(env2, pipe);
    const real2 = feedsOf(env2);
    let landed = false;
    const late = { ...real2, [pipe]: editFeed(real2[pipe], (qs) => {
      if (!isTuned(qs) && !landed) {
        landed = true;
        if (pipe === "coverage") addGrade(env2, addItem(env2, { ticker: T }), { ticker: T, score: 88, pointer: true });
        else addAuxGrade(env2, addAuxItem(env2), { score: 88 });
      }
    }) };
    const w = (await valveOf(env2, late))[pipe];
    assert.deepEqual([w.status, w.detail.reread, w.detail.untuned, w.detail.base.shown_expected, w.detail.removed_other], ["ok", 1, 4, 4, 0], pipe);
  }
});

test("LC-14: the causes add up: a card of every cause, each counted, summing to graded_70; shown_expected equals the scores-only feed on the real handlers", async () => {
  // Coverage: shown, held, graded but skipped, a ticker no longer covered, a muted source. A scored duplicate cannot
  // exist in grades (CHECK: score is NULL exactly for a duplicate), so duplicate stays 0 and duplicate_any counts it.
  {
    const env = newEnv();
    pref(env, "syn_muted", "mute");
    const card = (score, over = {}, ticker = T) => addGrade(env, addItem(env, { ticker, ...over }), { ticker, score, pointer: true });
    card(80);
    card(81);
    card(82, { state: "pending", admit: iso(Date.now() - DAY) });
    card(83, { state: "skipped", skip_reason: "syn_reason" });
    card(84, {}, "TSTX");
    card(85, { source_key: "syn_muted" });
    card(null);
    const d = (await valveOf(env)).coverage.detail;
    const b = d.base;
    assert.deepEqual([b.shown_expected, b.held, b.skipped_with_grade, b.outside_universe, b.muted, b.duplicate, b.duplicate_any], [2, 1, 1, 1, 1, 0, 1]);
    assert.equal(b.shown_expected + b.held + b.skipped_with_grade + b.outside_universe + b.muted + b.duplicate, b.graded_70);
    assert.equal(d.untuned, b.shown_expected);
    const feedIds = (await (await feedsOf(env).coverage("min_score=70&order=newest&limit=200")).json()).items.length;
    assert.equal(feedIds, b.shown_expected);
  }
  // Auxiliary: shown, a scored duplicate, held, skipped, muted, covered (its rival twin not gate-dropped), a rival twin on Coverage.
  {
    const env = newEnv();
    pref(env, "syn_muted", "mute");
    const card = (score, over = {}, band) => addAuxGrade(env, addAuxItem(env, over), { score, band });
    card(80);
    card(81, {}, "duplicate");
    card(82, { state: "pending", admit: iso(Date.now() - DAY) });
    card(83, { state: "skipped", skip_reason: "syn_reason" });
    card(84, { source_key: "syn_muted" });
    card(85, {}, "covered");
    addItem(env, { nm_rowid: 777_001, role: "rival", state: "graded" });
    card(86, { nm_rowid: 777_001 });
    const d = (await valveOf(env)).aux.detail;
    const b = d.base;
    assert.deepEqual([b.shown_expected, b.duplicate, b.held, b.skipped_with_grade, b.muted, b.covered, b.rival_twin, b.duplicate_any], [1, 1, 1, 1, 1, 1, 1, 1]);
    assert.equal(b.shown_expected + b.duplicate + b.held + b.skipped_with_grade + b.muted + b.covered + b.rival_twin, b.graded_70);
    assert.equal(d.untuned, b.shown_expected);
    assert.equal((await valveOf(env)).aux.status, "ok");
  }
});

// --- LC-8, LC-9: the read route and the admin actions ----------------------------------------------
function putRow(env, day, id, status, { value = null, expect = null, detail = null, ranAt = iso(Date.now() - HOUR) } = {}) {
  env.DB.db.prepare(`INSERT INTO ledger_checks (universe_id, day, check_id, status, value, expect, detail_json, ran_at, ms) VALUES ('u1', ?, ?, ?, ?, ?, ?, ?, 1)
    ON CONFLICT (universe_id, day, check_id) DO UPDATE SET status = excluded.status, ran_at = excluded.ran_at, detail_json = excluded.detail_json`)
    .run(day, id, status, value, expect, detail == null ? null : JSON.stringify(detail), ranAt);
}

test("LC-8: GET /v1/ledger: shape and fixed labels; worst status of the newest day; stale after 26 hours; detail only for admin with detail=1; no table gives status none; app allowed, grader 403", async () => {
  const env = newEnv();
  let r = await send(env, "GET", "/v1/ledger", { role: "app" });
  assert.equal(r.status, 200);
  assert.deepEqual([r.json.status, r.json.tiles, r.json.stale], ["none", [], false]);

  const today = dayOf(Date.now() - DAY), before = dayOf(Date.now() - 2 * DAY);
  for (const id of C.CHECKS) putRow(env, before, id, "ok", { value: 0, expect: 0 });
  putRow(env, before, "ran", "ok", { value: 13, expect: 13, ranAt: iso(Date.now() - 25 * HOUR) });
  for (const id of C.CHECKS) putRow(env, today, id, "ok", { value: 0, expect: 0, detail: { syn_count: 1 } });
  putRow(env, today, "evidence_seal", "warn", { value: 0, expect: 12 });
  putRow(env, today, "valve_coverage", "ok", { value: 0, expect: 0, detail: { floor: 70, untuned: 3, shown: 2, removed_other: 0, base: { shown_expected: 3, held: 1 },
    note: "dropped", list: [1, 2] } });
  putRow(env, today, "runs", "ok", { value: 3, expect: null, detail: { coverage: { runs: 1, accepted: 3 }, aux: {}, reads: { recent: { n: 2, chars: 40 } }, chars_per_grade: 900 } });
  putRow(env, today, "ran", "ok", { value: 13, expect: 13, ranAt: iso(Date.now() - HOUR) });
  r = await send(env, "GET", "/v1/ledger", { role: "app" });
  assert.equal(r.status, 200);
  const b = r.json;
  assert.deepEqual(Object.keys(b), ["day", "ran_at", "stale", "status", "tiles", "valve", "runs", "history"]);
  assert.deepEqual([b.day, b.stale, b.status], [today, false, "warn"]);
  assert.deepEqual(b.tiles.map((t) => t.id), C.CHECKS);
  for (const t of b.tiles) assert.deepEqual(Object.keys(t), ["id", "label", "status", "value", "expect"], "no detail for the app token");
  assert.equal(b.tiles.find((t) => t.id === "seal").label, "Grades and labels are sealed");
  // PAST_GRADES: the tile that checks the past grades on such a day is named after them.
  const raiseTile = async () => (await send(env, "GET", "/v1/ledger", { role: "app" })).json.tiles.find((t) => t.id === "raise_shown").label;
  assert.match(await raiseTile(), /^Raises shown/);
  putRow(env, today, "raise_shown", "ok", { value: 0, expect: 0, detail: { past_grades: 1 } });
  assert.match(await raiseTile(), /^Past grades shown/);
  assert.deepEqual(b.valve.coverage, { floor: 70, untuned: 3, shown: 2, removed_other: 0, base: { shown_expected: 3, held: 1 } }, "counts only");
  assert.deepEqual(b.runs, { coverage: { runs: 1, accepted: 3 }, aux: {}, reads: { recent: { n: 2, chars: 40 } }, chars_per_grade: 900 });
  assert.deepEqual(b.history, [{ day: today, status: "warn" }, { day: before, status: "ok" }]);

  putRow(env, today, "stamps", "red", { value: 1, expect: 0 });
  putRow(env, today, "journal", "error", { detail: { error: "synthetic" } });
  assert.equal((await send(env, "GET", "/v1/ledger", { role: "app" })).json.status, "red", "red > error > warn > ok");
  putRow(env, today, "stamps", "ok");
  assert.equal((await send(env, "GET", "/v1/ledger", { role: "app" })).json.status, "error");

  const admin = await send(env, "GET", "/v1/ledger?detail=1", { role: "admin" });
  assert.deepEqual(admin.json.tiles.find((t) => t.id === "seal").detail, { syn_count: 1 });
  assert.ok(!("detail" in (await send(env, "GET", "/v1/ledger", { role: "admin" })).json.tiles[0]));
  assert.ok(!("detail" in (await send(env, "GET", "/v1/ledger?detail=1", { role: "app" })).json.tiles[0]));

  // Reported tiles; the backup tile goes stale after 9 days.
  putRow(env, dayOf(Date.now() - 10 * DAY), "backup", "ok", { value: 1, expect: 1, ranAt: iso(Date.now() - 10 * DAY) });
  putRow(env, today, "reachable", "ok", { value: 5, expect: 5 });
  const rep = (await send(env, "GET", "/v1/ledger", { role: "app" })).json.tiles.slice(-2);
  assert.deepEqual(rep.map((t) => [t.id, t.status]), [["backup", "stale"], ["reachable", "ok"]]);

  putRow(env, today, "ran", "ok", { value: 13, expect: 13, ranAt: iso(Date.now() - 27 * HOUR) });
  const st = (await send(env, "GET", "/v1/ledger", { role: "app" })).json;
  assert.deepEqual([st.stale, st.status], [true, "stale"]);

  // Every check ok and a fresh 'ran' row: a stale backup tile is a warning in the roll-up ("stale" is the 'ran' rule
  // alone), and it stays on its tile however old the last report is, inside the 14-day history or not.
  const allOk = () => {
    const e = newEnv();
    for (const id of C.CHECKS) putRow(e, today, id, "ok", { value: 0, expect: 0 });
    putRow(e, today, "ran", "ok", { value: 13, expect: 13, ranAt: iso(Date.now() - HOUR) });
    return e;
  };
  for (const [age, tileStatus, status] of [[1, "ok", "ok"], [10, "stale", "warn"], [16, "stale", "warn"], [40, "stale", "warn"]]) {
    const e = allOk();
    putRow(e, dayOf(Date.now() - age * DAY), "backup", "ok", { value: 1, expect: 1, ranAt: iso(Date.now() - age * DAY) });
    const g = (await send(e, "GET", "/v1/ledger", { role: "app" })).json;
    assert.deepEqual([g.stale, g.status, g.tiles.length, g.tiles.at(-1).id, g.tiles.at(-1).status], [false, status, C.CHECKS.length + 1, "backup", tileStatus], `${age} days`);
  }
  // A tick that stopped part way (check rows, no 'ran' row): not "none"; the newest day's rows are the tiles, stale.
  {
    const e = newEnv();
    const part = C.CHECKS.slice(0, 11);
    for (const id of part) putRow(e, today, id, id === "seal" ? "red" : "ok", { value: 0, expect: 0 });
    const g = (await send(e, "GET", "/v1/ledger", { role: "app" })).json;
    assert.deepEqual([g.day, g.ran_at, g.stale, g.status], [today, null, true, "stale"]);
    assert.deepEqual(g.tiles.map((t) => [t.id, t.status]), part.map((id) => [id, id === "seal" ? "red" : "ok"]));
    assert.deepEqual(g.history, [{ day: today, status: "red" }]);
  }
  // No row in 14 days, a 'ran' row before them: stale, not "none".
  {
    const e = newEnv();
    const lastDay = dayOf(Date.now() - 20 * DAY), lastAt = iso(Date.now() - 19 * DAY);
    for (const id of C.CHECKS) putRow(e, lastDay, id, "ok", { ranAt: lastAt });
    putRow(e, lastDay, "ran", "ok", { value: 13, expect: 13, ranAt: lastAt });
    const g = (await send(e, "GET", "/v1/ledger", { role: "app" })).json;
    assert.deepEqual([g.day, g.ran_at, g.stale, g.status, g.tiles, g.history], [lastDay, lastAt, true, "stale", [], []]);
  }

  assert.equal((await send(env, "GET", "/v1/ledger", { role: "grader" })).status, 403);
  assert.equal((await send(env, "GET", "/v1/ledger", { role: null })).status, 401);
  const old = newEnv();
  old.DB.db.exec("DROP TABLE ledger_checks");
  const none = await send(old, "GET", "/v1/ledger", { role: "app" });
  assert.deepEqual([none.status, none.json.status, none.json.tiles], [200, "none", []]);
});

test("LC-9: reconcile: a dry run writes nothing and returns the same tiles as the real run; report accepts backup and reachable, refuses any other id, and stores counts only", async () => {
  const { env, tickAt } = await cleanEnv();
  const day = dayOf(Date.now() - DAY);
  const snap = () => JSON.stringify([...L.LEDGER_TABLES, "meta", "grade_events", "grade_stamps", "audit_log"].map((t) => q(env, `SELECT COUNT(*) AS n FROM ${t}`)[0].n));
  const was = snap();
  const dry = await send(env, "POST", "/v1/admin/ledger", { body: { action: "reconcile" } });
  assert.equal(dry.status, 200, dry.text);
  assert.equal(snap(), was, "a dry run writes nothing");
  assert.deepEqual([dry.json.action, dry.json.dry_run, dry.json.day, dry.json.tiles.length], ["reconcile", true, day, C.CHECKS.length]);
  assert.ok(dry.json.tiles.every((t) => "detail" in t), "the admin answer carries each tile's detail");
  // Every check ran: the route hands the valve its feeds, tickers and muted list (index.js ledgerDeps).
  assert.deepEqual(dry.json.tiles.filter((t) => t.status === "error").map((t) => [t.id, t.detail]), []);
  assert.deepEqual(["valve_coverage", "valve_aux"].map((id) => dry.json.tiles.find((t) => t.id === id).status), ["ok", "ok"]);
  for (const p of ["coverage", "aux"]) assert.equal(typeof dry.json.valve[p].base?.shown_expected, "number", p);
  assert.equal(dry.json.valve.coverage.untuned, dry.json.valve.coverage.base.shown_expected);
  const real = await send(env, "POST", "/v1/admin/ledger", { body: { action: "reconcile", dry_run: false } });
  assert.equal(real.status, 200, real.text);
  const pick = (b) => b.tiles.map(({ id, status, value, expect }) => ({ id, status, value, expect }));
  assert.deepEqual(pick(real.json), pick(dry.json));
  assert.equal(real.json.dry_run, false);
  assert.equal(Object.keys(stored(env, day)).length, ROWS_A_DAY);
  assert.equal(q(env, "SELECT COUNT(*) AS n FROM audit_log WHERE action = 'admin_run' AND target_id = 'ledger-reconcile'")[0].n, 1);
  assert.equal(q(env, "SELECT COUNT(*) AS n FROM audit_log WHERE target_id = 'ledger-reconcile' AND after_json LIKE '%tiles%'")[0].n, 0, "numbers only");
  assert.ok(tickAt);
  assert.equal((await send(env, "POST", "/v1/admin/ledger", { body: { action: "reconcile", day: "2026-13-01" } })).status, 400);
  assert.equal((await send(env, "POST", "/v1/admin/ledger", { role: "app", body: { action: "reconcile" } })).status, 403);

  for (const id of ["backup", "reachable"]) {
    const r = await send(env, "POST", "/v1/admin/ledger", { body: { action: "report", check_id: id, day, status: "ok", value: 7, expect: 7, detail: { tables: 3, rows: { a: 1 } } } });
    assert.deepEqual([r.status, r.json], [200, { ok: true, dry_run: false, value: 7, expect: 7, action: "report" }]);
    assert.deepEqual({ ...one(env, "SELECT status, value, expect, detail_json FROM ledger_checks WHERE day = ? AND check_id = ?", day, id) },
      { status: "ok", value: 7, expect: 7, detail_json: JSON.stringify({ tables: 3, rows: { a: 1 } }) });
  }
  assert.equal(q(env, "SELECT COUNT(*) AS n FROM audit_log WHERE target_id = 'ledger-report'")[0].n, 2, "report always writes, so always audited");
  const bad = [
    { check_id: "seal", day, status: "ok" },
    { check_id: "backup", day: "yesterday", status: "ok" },
    { check_id: "backup", day, status: "great" },
    { check_id: "backup", day, status: "ok", value: 1.5 },
    { check_id: "backup", day, status: "ok", detail: { path: "C:/somewhere" } },
    { check_id: "backup", day, status: "ok", detail: { ids: [1, 2] } },
    { check_id: "backup", day, status: "ok", detail: Object.fromEntries(Array.from({ length: 200 }, (_, k) => [`count_${k}`, k])) },
  ];
  for (const b of bad) assert.equal((await send(env, "POST", "/v1/admin/ledger", { body: { action: "report", ...b } })).status, 400, JSON.stringify(b).slice(0, 80));
});

// --- LC-11, LC-12: plans and the young-grade bound ------------------------------------------------
test("LC-11: plans: the new-grade statements drive grades by primary key range; the stamp statistics search (pipeline, grade_id); the journal uses grade_submissions_at; the muted count scans no items; the tiles read searches the primary key", () => {
  const env = newEnv();
  const plan = (sql) => env.DB.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all().map((r) => r.detail);
  const S = C.CHECK_SQL;
  const driven = { coverage: [S.EVENTS.coverage.missing, S.EVENTS.coverage.repair, S.RETRACTIONS.count, S.RETRACTIONS.repair, S.STAMPS.coverage.missing,
    S.STAMPS.coverage.preview, S.STAMPS.coverage.repair], aux: [S.EVENTS.aux.missing, S.EVENTS.aux.repair, S.STAMPS.aux.missing, S.STAMPS.aux.preview, S.STAMPS.aux.repair] };
  for (const [pipe, list] of Object.entries(driven)) {
    const table = pipe === "coverage" ? "grades" : "aux_grades";
    for (const sql of list) {
      const p = plan(sql);
      assert.ok(p.some((d) => new RegExp(`^SEARCH (${table}|n|g) USING INTEGER PRIMARY KEY \\(rowid>\\?\\)`).test(d)), `${sql.slice(0, 60)}: ${p.join(" | ")}`);
      assert.ok(!p.some((d) => new RegExp(`^SCAN (${table}|items|aux_items|n|g|i|p|grade_stamps|s)\\b`).test(d)), `${sql.slice(0, 60)}: ${p.join(" | ")}`);
    }
  }
  for (const pipe of ["coverage", "aux"]) {
    assert.ok(plan(S.STAMPS[pipe].stats).some((d) => /^SEARCH grade_stamps USING (COVERING )?INDEX sqlite_autoindex_grade_stamps_1 \(pipeline=\? AND grade_id>\?\)/.test(d)), pipe);
    assert.ok(plan(S.JOURNAL[pipe].lost).some((d) => /USING INDEX grade_submissions_at/.test(d)), pipe);
    const m = plan(C.valveMutedSql(pipe, { tickers: COVERED.tickers, muted: MUTED_SQL }));
    assert.ok(!m.some((d) => /^SCAN (i|items|aux_items)\b/.test(d)), `${pipe} muted: ${m.join(" | ")}`);
  }
  assert.ok(plan(S.tiles).some((d) => /^SEARCH ledger_checks USING PRIMARY KEY \(universe_id=\? AND day>\?\)/.test(d)), plan(S.tiles).join(" | "));
  assert.ok(plan(S.done).some((d) => /^SEARCH ledger_checks USING PRIMARY KEY \(universe_id=\? AND day=\? AND check_id=\?\)/.test(d)));
  // The newest 'ran' or 'backup' row before the 14 days: the key in day order, newest first, no sort.
  const newest = plan(S.newest);
  assert.ok(newest.some((d) => /^SEARCH ledger_checks USING PRIMARY KEY \(universe_id=\?\)/.test(d)) && !newest.some((d) => /TEMP B-TREE/.test(d)), newest.join(" | "));
  // Writes: inserts into ledger tables and meta only; no UPDATE, DELETE or REPLACE anywhere in the module.
  const src = readFileSync(new URL("../worker/src/ledger-checks.js", import.meta.url), "utf8");
  assert.doesNotMatch(src, /\b(UPDATE\s+(?!SET\b)\w+|DELETE\s+FROM|REPLACE\s+INTO|OR\s+REPLACE)\b/i);
  for (const m of src.matchAll(/INSERT INTO (\w+)/g)) assert.ok(["ledger_checks", "grade_events", "grade_stamps", "meta"].includes(m[1]), m[1]);
});

test("LC-12: a young grade is left alone: stored 1 minute before the check it gets no late or none stamp and no reconcile event, and its own submit-time record lands as 'claim'; at 16 minutes it is repaired", async () => {
  const env = newEnv();
  setCutover(env);
  const who = { actor: "grader", via: "token", request_id: null };
  // A first grade, a requeue, and a regrade whose claim is recorded but whose submit-time record is still on its way.
  const regrade = async (run) => {
    const x = claimable(env);
    await gradeThrough(env, [x], `${run}_1`);
    assert.equal((await send(env, "POST", "/v1/admin/requeue", { body: { item_ids: [x] } })).status, 200);
    const g = await gradeThrough(env, [x], `${run}_2`, { submitCtx: null });
    const n = one(env, "SELECT id, graded_at FROM grades WHERE item_id = ? ORDER BY id DESC LIMIT 1", x);
    return { x, n, g };
  };
  const young = await regrade("syn_run_young");
  await runAt(env, Date.parse(young.n.graded_at) + MIN);
  assert.equal(one(env, "SELECT COUNT(*) AS n FROM grade_stamps WHERE grade_id = ?", young.n.id).n, 0);
  assert.equal(one(env, "SELECT COUNT(*) AS n FROM grade_events WHERE by_grade_id = ?", young.n.id).n, 0);
  const { ctx, waits } = recCtx();
  L.ledgerSubmit(env, ctx, "coverage", young.g.body, new Response(young.g.res.text, { headers: { "content-type": "application/json; charset=utf-8" } }), who);
  await Promise.all(waits);
  assert.deepEqual({ ...one(env, "SELECT tie, via FROM grade_stamps WHERE pipeline = 'coverage' AND grade_id = ?", young.n.id) }, { tie: "claim", via: "grader" });
  assert.equal(one(env, "SELECT source FROM grade_events WHERE by_grade_id = ?", young.n.id).source, "submit");

  const older = await regrade("syn_run_older");
  await runAt(env, Date.parse(older.n.graded_at) + 16 * MIN);
  assert.deepEqual({ ...one(env, "SELECT tie, via FROM grade_stamps WHERE pipeline = 'coverage' AND grade_id = ?", older.n.id) }, { tie: "late", via: "reconcile" });
  assert.equal(one(env, "SELECT source FROM grade_events WHERE by_grade_id = ?", older.n.id).source, "reconcile");
});

// D1 refuses a LIKE or GLOB pattern over 50 bytes. The test databases enforce it (test/helpers/d1-limits.js), but only
// when a pattern is evaluated against a row, so this lint also checks every literal, reached by a test or not.
test("LC-15: no LIKE or GLOB literal in the Worker is over D1's 50 bytes, and the graded_at form check is the same rule in three short patterns", async () => {
  const { readdirSync } = await import("node:fs");
  const { D1Sqlite } = await import("./helpers/d1-limits.js");
  const D1_PATTERN_MAX = 50;
  const dir = new URL("../worker/src/", import.meta.url);
  let seen = 0;
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".js") && !x.includes(".generated."))) {
    const text = readFileSync(new URL(f, dir), "utf8");
    for (const m of text.matchAll(/\b(?:GLOB|LIKE)\s+'([^']*)'/gi)) {
      seen += 1;
      if (m[1].includes("${")) continue; // an interpolated pattern is checked by value below
      assert.ok(Buffer.byteLength(m[1]) <= D1_PATTERN_MAX, `${f}: a ${Buffer.byteLength(m[1])}-byte pattern`);
    }
  }
  assert.ok(seen > 0, "the scan found patterns to check");
  const F = C.GRADED_AT_FORM;
  for (const k of ["date", "time", "millis"]) assert.ok(Buffer.byteLength(F[k]) <= D1_PATTERN_MAX, k);
  for (const pipe of ["coverage", "aux"]) for (const k of ["date", "time", "millis"]) assert.ok(C.CHECK_SQL.form[pipe].includes(`'${F[k]}'`), `${pipe} ${k}`);

  // The split check counts exactly the values the one long pattern refused.
  const good = ["2026-01-02T03:04:05.678Z", "1999-12-31T23:59:59.000Z"];
  const bad = ["2026-01-02T03:04:05Z", "2026-01-02T03:04:05.678", "2026-01-02 03:04:05.678Z", "2026-1-02T03:04:05.678Z", "2026-01-02T03:04:05.67Z",
    "2026-01-02T03:04:05.6789Z", "x026-01-02T03:04:05.678Z", "2026-01-02T03:04:05.678Zx", "2026-01-02T03-04-05.678Z", "2026-01-02T03:04:05,678Z", "", "20260102T030405678Z"];
  const full = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
  for (const v of good) assert.match(v, full);
  for (const v of bad) assert.doesNotMatch(v, full);
  for (const [pipe, table] of [["coverage", "grades"], ["aux", "aux_grades"]]) {
    const db = new D1Sqlite();
    db.exec(`CREATE TABLE ${table} (id INTEGER PRIMARY KEY, graded_at TEXT NOT NULL)`);
    const ins = db.prepare(`INSERT INTO ${table} (graded_at) VALUES (?)`);
    for (const v of [...good, ...bad]) ins.run(v);
    assert.equal(db.prepare(C.CHECK_SQL.form[pipe]).get().n, bad.length, pipe);
    for (const v of bad) {
      db.exec(`DELETE FROM ${table}`); ins.run(v);
      assert.equal(db.prepare(C.CHECK_SQL.form[pipe]).get().n, 1, `${pipe}: ${JSON.stringify(v)} is refused`);
    }
    db.close();
  }
});
