// Grader fast lane (worker/src/grader-fire.js, switch GRADER_FIRE, migration 0050).
// Synthetic rows only: syn_* keys, example.com pages and a made-up trigger id; the covered own-channel and
// auxiliary record keys are picked from the bundled catalog at run time. Every fetch is a stub.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { hookJsonImports, zenithDb, newsDb, TOKENS } from "./helpers/worker-env.js";

hookJsonImports();
const F = await import("../worker/src/grader-fire.js");
const { graderFireTick, graderFireOps, decide, fireMode, fireCaps, priorityKeys, stateSql, ownerList, FIRE_TEXT } = F;
const { default: worker } = await import("../worker/src/index.js");
const { FIRE_BETA, FIRE_API_VERSION } = await import("../worker/src/earnings-fire.js");

const MIN = 60_000, HOUR = 60 * MIN;
const NOW = Date.parse("2026-12-08T15:00:00.000Z");
const iso = (ms) => new Date(ms).toISOString();
const ago = (ms) => iso(NOW - ms);
const FIRE_URL = "https://api.anthropic.com/v1/claude_code/routines/trig_SynGrade01abcd/fire";
const FIRE_TOKEN = "syn-grader-fire-token-3c9e1a7b5d";
const SECRETS = { GRADER_FIRE_URL: FIRE_URL, GRADER_FIRE_TOKEN: FIRE_TOKEN };
const KEYS = priorityKeys();
const OWN = KEYS.coverage.find((k) => !k.startsWith("edgar_"));
const AUX_REC = KEYS.aux[0];

function newEnv(extra = {}) {
  return { DB: zenithDb(), GRADER_FIRE: "on", ...SECRETS, ...extra };
}
let rowid = 7_000_000;
function cov(env, { source = OWN, at = ago(6 * MIN), url, ...over } = {}) {
  const r = { nm_rowid: ++rowid, source_key: source, ticker: "SYN", url: url ?? `https://example.com/c/${rowid}`, title: "Synthetic release",
    nm_first_seen: at, ingested_at: at, state: "pending", ...over };
  const k = Object.keys(r);
  return Number(env.DB.db.prepare(`INSERT INTO items (${k.join(", ")}) VALUES (${k.map(() => "?").join(", ")})`).run(...k.map((x) => r[x])).lastInsertRowid);
}
function aux(env, { source = AUX_REC, entity = "syn_entity", at = ago(6 * MIN), ...over } = {}) {
  const r = { nm_rowid: ++rowid, source_key: source, entity_key: entity, entity_name: "Syn Entity", status: "public",
    url: `https://example.com/a/${rowid}`, title: "Synthetic notice", nm_first_seen: at, ingested_at: at, state: "pending", ...over };
  const k = Object.keys(r);
  return Number(env.DB.db.prepare(`INSERT INTO aux_items (${k.join(", ")}) VALUES (${k.map(() => "?").join(", ")})`).run(...k.map((x) => r[x])).lastInsertRowid);
}
const run = (env, at) => env.DB.db.prepare("INSERT INTO runs (id, started_at, last_seen_at) VALUES (?, ?, ?)").run(`run-${++rowid}`, at, at);
const fire = (env, slot, at, outcome) => env.DB.db.prepare("INSERT INTO grader_fires (slot, at, outcome, n) VALUES (?, ?, ?, 1)").run(slot, at, outcome);
const fires = (env) => env.DB.rows("SELECT slot, at, outcome, n, http_status, session_id FROM grader_fires ORDER BY at, slot").map((r) => ({ ...r }));

function stub(reply = () => ({ status: 200, body: JSON.stringify({ type: "routine_fire", claude_code_session_id: "session_syn01" }) })) {
  const calls = [];
  const fn = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    await new Promise((r) => setTimeout(r, 1));
    const { status, body = "" } = reply(calls.length);
    return new Response(body, { status });
  };
  fn.calls = calls;
  return fn;
}
const tick = (env, at = NOW, fetchImpl = stub(), opts = {}) => graderFireTick(env, { now: at, fetchImpl, ...opts });

test("GF-1 off (unset, off, unknown): no statement, no request, no key on /v1/ops", async () => {
  const trap = new Proxy({}, { get() { throw new Error("DB touched while off"); } });
  for (const v of [undefined, "", "off", "OFF", "yes", "1"]) {
    const env = { DB: trap, ...SECRETS, ...(v === undefined ? {} : { GRADER_FIRE: v }) };
    assert.equal(fireMode(env), "off");
    const f = stub();
    assert.deepEqual(await graderFireTick(env, { now: NOW, fetchImpl: f }), { ran: false });
    assert.equal(f.calls.length, 0);
    assert.equal(await graderFireOps(env), null);
  }
  assert.equal(fireMode({ GRADER_FIRE: " On " }), "on");
  assert.equal(fireMode({ GRADER_FIRE: "dry" }), "dry");
});

// Records every statement with its binds.
function recorded(d) {
  const log = [];
  const wrap = (st) => ({ sql: st.sql, args: st.args, raw: st, bind: (...a) => wrap(st.bind(...a)),
    all: () => { log.push([st.sql, st.args]); return st.all(); },
    first: (c) => { log.push([st.sql, st.args]); return st.first(c); },
    run: () => { log.push([st.sql, st.args]); return st.run(); },
    runSync: () => st.runSync() });
  return { log, db: d.db, rows: (...a) => d.rows(...a), exec: (s) => d.exec(s), prepare: (sql) => wrap(d.prepare(sql)),
    batch: (stmts) => { log.push(["batch", stmts.map((s) => [s.sql, s.args])]); return d.batch(stmts.map((s) => s.raw ?? s)); } };
}

test("GF-2 off: GET /v1/ops and a whole cron tick give the same bytes and statements as before the switch existed", async () => {
  mock.timers.enable({ apis: ["Date"], now: NOW });
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response("", { status: 404 });
  try {
    const out = [];
    for (const extra of [{}, { GRADER_FIRE: "off", ...SECRETS }]) {
      const env = { DB: zenithDb(), NEWS: newsDb(), ...TOKENS, ...extra };
      cov(env);
      if (extra.GRADER_FIRE) fire(env, ago(HOUR), ago(HOUR), "sent");   // a table with rows changes nothing while off
      env.DB = recorded(env.DB);
      const r = await worker.fetch(new Request("https://zenith.test/v1/ops", { headers: { authorization: `Bearer ${TOKENS.APP_TOKEN}` } }), env, { waitUntil() {} });
      const body = await r.text();
      const opsLog = env.DB.log.splice(0);
      const waits = [];
      await worker.scheduled({ cron: "*/5 * * * *", scheduledTime: NOW }, env, { waitUntil: (p) => waits.push(p) });
      await Promise.all(waits);
      out.push({ status: r.status, body, opsLog: JSON.stringify(opsLog), tickLog: JSON.stringify(env.DB.log) });
    }
    assert.equal(out[0].status, 200);
    assert.ok(!out[0].body.includes("grader_fire"));
    assert.deepEqual(out[1], out[0]);
    assert.ok(!out[0].tickLog.includes("grader_fires"));
  } finally {
    globalThis.fetch = realFetch;
    mock.timers.reset();
  }
});

test("GF-3 debounce: a priority row fires on the first tick 4+ minutes after it arrived, with the fixed text and the routine headers", async () => {
  const env = newEnv();
  cov(env, { at: ago(2 * MIN) });
  const f = stub();
  const w = await tick(env, NOW, f);
  assert.deepEqual(w, { ran: true, mode: "on", action: "wait", why: "debounce", changed: false });
  assert.equal(f.calls.length, 0);
  assert.equal(fires(env).length, 0, "waiting writes nothing");
  const r = await tick(env, NOW + 3 * MIN, f);
  assert.equal(r.action, "fire");
  assert.equal(r.outcome, "sent");
  assert.equal(f.calls.length, 1);
  const c = f.calls[0];
  assert.equal(c.url, FIRE_URL);
  assert.equal(c.init.method, "POST");
  assert.equal(c.init.headers.Authorization, `Bearer ${FIRE_TOKEN}`);
  assert.equal(c.init.headers["anthropic-beta"], FIRE_BETA);
  assert.equal(c.init.headers["anthropic-version"], FIRE_API_VERSION);
  assert.deepEqual(JSON.parse(c.init.body), { text: FIRE_TEXT });
  const rows = fires(env);
  assert.equal(rows.length, 1);
  assert.deepEqual({ ...rows[0], slot: undefined }, { slot: undefined, at: iso(NOW + 3 * MIN), outcome: "sent", n: 1, http_status: 200, session_id: "session_syn01" });
});

test("GF-4 close arrivals share one run; rows that arrived before the fire are its own", async () => {
  const env = newEnv();
  const first = ago(6 * MIN);
  cov(env, { at: first });
  cov(env, { at: ago(1 * MIN) });
  aux(env, { at: ago(3 * MIN) });
  const f = stub();
  const r = await tick(env, NOW, f);
  assert.equal(r.outcome, "sent");
  assert.equal(r.n, 3);
  assert.equal(fires(env)[0].slot, first);
  // The run has not claimed them yet: the next ticks see no new arrival.
  for (const t of [5, 10, 20, 40]) assert.equal((await tick(env, NOW + t * MIN, f)).action, "none");
  assert.equal(f.calls.length, 1);
});

test("GF-5 in flight: a later arrival waits while the sent fire has no grader activity after it, recorded once", async () => {
  const env = newEnv();
  fire(env, ago(20 * MIN), ago(5 * MIN), "sent");
  cov(env, { at: ago(4 * MIN) });
  const f = stub();
  const a = await tick(env, NOW, f);
  assert.equal(a.why, "in_flight");
  assert.equal(a.changed, true);
  const b = await tick(env, NOW + 5 * MIN, f);
  assert.equal(b.why, "in_flight");
  assert.equal(b.changed, false, "same slot and reason: no second write");
  assert.equal(f.calls.length, 0);
  // Past IN_FLIGHT_MS with still no run: the same slot fires.
  const c = await tick(env, NOW + 11 * MIN, f);
  assert.equal(c.outcome, "sent");
  assert.deepEqual(fires(env).map((r) => r.outcome), ["sent", "sent"]);
});

test("GF-6 recent run: a grader run that claimed or submitted in the last 10 minutes holds the fire", async () => {
  const env = newEnv();
  cov(env, { at: ago(8 * MIN) });
  run(env, ago(9 * MIN));
  const f = stub();
  const r = await tick(env, NOW, f);
  assert.deepEqual([r.action, r.why], ["skip", "recent_run"]);
  assert.equal(f.calls.length, 0);
  assert.equal(fires(env)[0].outcome, "recent_run");
  // Once the run is 10 minutes old (and still left the row), the slot fires.
  assert.equal((await tick(env, NOW + 2 * MIN, f)).outcome, "sent");
  assert.equal(fires(env).length, 1, "the skipped slot became the attempt");
  // A sent fire followed by grader activity is not in flight; activity inside 10 minutes is a recent run.
  cov(env, { at: iso(NOW + 3 * MIN) });
  run(env, iso(NOW + 4 * MIN));
  assert.equal((await tick(env, NOW + 8 * MIN, f)).why, "recent_run");
});

test("GF-7 caps: 12 requests an hour and 60 a day by default with minute ticks (3 and 30 off), secrets override, a capped slot fires once room frees", async () => {
  // MINUTE_TICK on (the readiness rule passes: every row below is past READ_WAIT_MS).
  const newEnv = (extra = {}) => ({ DB: zenithDb(), GRADER_FIRE: "on", MINUTE_TICK: "on", ...SECRETS, ...extra });
  // Twelve requests in the trailing hour, 4 minutes apart (one an error), the oldest 58 minutes ago, the newest
  // 14 minutes ago, and grader activity 13 minutes ago (not in flight, not a recent run).
  const twelve = (env, outcome = (i) => (i === 4 ? "error" : "sent")) => {
    for (let i = 0; i < 12; i++) fire(env, ago((58 - i * 4 + 1) * MIN), ago((58 - i * 4) * MIN), outcome(i));
    run(env, ago(13 * MIN));
  };
  const env = newEnv();
  twelve(env);
  cov(env, { at: ago(5 * MIN) });
  const f = stub();
  const a = await tick(env, NOW, f);
  assert.deepEqual([a.action, a.why], ["skip", "hour_cap"]);
  assert.equal(f.calls.length, 0);
  assert.equal((await tick(env, NOW + 1 * MIN, f)).why, "hour_cap");
  // The oldest request leaves the trailing hour at NOW + 2 min.
  const b = await tick(env, NOW + 3 * MIN, f);
  assert.equal(b.outcome, "sent");
  // An override lowers the hour cap (the rollback to the old 3 an hour).
  const env2 = newEnv({ GRADER_FIRE_PER_HOUR: "3", GRADER_FIRE_PER_DAY: "30" });
  for (const m of [50, 40, 30]) fire(env2, ago((m + 5) * MIN), ago(m * MIN), "sent");
  run(env2, ago(29 * MIN));
  cov(env2, { at: ago(5 * MIN) });
  assert.equal((await tick(env2, NOW, f)).why, "hour_cap");
  // Below the default cap the same history fires.
  const env2b = newEnv();
  for (const m of [50, 40, 30]) fire(env2b, ago((m + 5) * MIN), ago(m * MIN), "sent");
  run(env2b, ago(29 * MIN));
  cov(env2b, { at: ago(5 * MIN) });
  assert.equal((await tick(env2b, NOW, f)).outcome, "sent");
  // The day cap: 60 requests in the trailing 24 hours (none in the last hour).
  const env3 = newEnv();
  for (let i = 0; i < 60; i++) fire(env3, ago((2 + i * 0.25) * HOUR + MIN), ago((2 + i * 0.25) * HOUR), i % 3 ? "sent" : "dry");
  cov(env3, { at: ago(5 * MIN) });
  assert.equal((await tick(env3, NOW, f)).why, "day_cap");
  // Outcomes without a request (no_secret, bad_url) and skips do not count.
  const env4 = newEnv();
  twelve(env4, (i) => (i % 2 ? "no_secret" : "hour_cap"));
  cov(env4, { at: ago(5 * MIN) });
  assert.equal((await tick(env4, NOW, f)).outcome, "sent");
  // The defaults follow MINUTE_TICK: off (unset or unknown) keeps the caps from before minute ticks.
  for (const v of ["on", "lite"]) assert.deepEqual(fireCaps({ MINUTE_TICK: v }), { per_hour: 12, per_day: 60 });
  for (const v of [undefined, "off", "yes"]) assert.deepEqual(fireCaps({ MINUTE_TICK: v }), { per_hour: 3, per_day: 30 });
  assert.deepEqual(fireCaps({ GRADER_FIRE_PER_HOUR: "0", GRADER_FIRE_PER_DAY: " 12 " }), { per_hour: 0, per_day: 12 });
  assert.deepEqual(fireCaps({ GRADER_FIRE_PER_HOUR: "99", GRADER_FIRE_PER_DAY: "9999" }), { per_hour: 12, per_day: 100 });
  assert.deepEqual(fireCaps({ MINUTE_TICK: "on", GRADER_FIRE_PER_HOUR: "-1", GRADER_FIRE_PER_DAY: "2.5" }), { per_hour: 12, per_day: 60 });
  assert.deepEqual(fireCaps({ GRADER_FIRE_PER_HOUR: "-1", GRADER_FIRE_PER_DAY: "2.5" }), { per_hour: 3, per_day: 30 });
  // MINUTE_TICK off: the fourth request in an hour is capped, as before.
  const off = { DB: zenithDb(), GRADER_FIRE: "on", ...SECRETS };
  for (const m of [50, 40, 30]) fire(off, ago((m + 5) * MIN), ago(m * MIN), "sent");
  run(off, ago(29 * MIN));
  cov(off, { at: ago(5 * MIN) });
  assert.equal((await tick(off, NOW, f)).why, "hour_cap");
});

test("GF-8 the lock: two isolates on one tick send one request", async () => {
  const env = newEnv();
  cov(env, { at: ago(6 * MIN) });
  const f = stub();
  const [a, b] = await Promise.all([tick(env, NOW, f), tick(env, NOW, f)]);
  assert.equal(f.calls.length, 1);
  assert.deepEqual([a.outcome ?? a.why, b.outcome ?? b.why].sort(), ["locked", "sent"]);
  assert.equal(fires(env).length, 1);
});

test("GF-9 priority: own channels, SEC, records and the owner's list fire; other rows, held rows, bill holds and old rows do not", async () => {
  const f = stub();
  const fired = async (seed, opts) => { const env = newEnv(); seed(env); return (await tick(env, NOW, f, opts)).action === "fire"; };
  assert.equal(await fired((e) => cov(e)), true, "a covered name's own channel");
  assert.equal(await fired((e) => cov(e, { source: "syn_rival_src" })), false, "a coverage row of another source");
  assert.equal(await fired((e) => cov(e, { source: "edgar_syn" })), true, "an EDGAR source");
  assert.equal(await fired((e) => cov(e, { source: "syn_rival_src", url: "https://www.sec.gov/Archives/edgar/data/1/syn.htm" })), true, "an sec.gov page");
  assert.equal(await fired((e) => aux(e)), true, "an auxiliary record or SEC source");
  assert.equal(await fired((e) => aux(e, { source: "syn_aux_src" })), false, "another auxiliary source");
  assert.equal(await fired((e) => cov(e, { admit: "budget", released_at: null })), false, "a held row");
  assert.equal(await fired((e) => cov(e, { at: ago(3 * HOUR), admit: "budget", released_at: ago(6 * MIN) })), true, "released: arrives at release");
  assert.equal(await fired((e) => cov(e, { at: ago(3 * HOUR) })), false, "older than the 2-hour window");
  assert.equal(await fired((e) => cov(e, { state: "claimed", claimed_until: iso(NOW + HOUR) })), false, "already claimed");
  // The owner's list (a source key or an auxiliary entity), passed as config.
  const owner = ownerList({ sources: ["syn_owner_src", "bad key'", 3], entities: ["syn_owner_ent"] });
  assert.deepEqual(owner, { sources: ["syn_owner_src"], entities: ["syn_owner_ent"] });
  const sql = stateSql(priorityKeys({ owner }));
  assert.equal(await fired((e) => cov(e, { source: "syn_owner_src" }), { sql }), true);
  assert.equal(await fired((e) => aux(e, { source: "syn_aux_src", entity: "syn_owner_ent" }), { sql }), true);
  assert.equal(await fired((e) => aux(e, { source: "syn_owner_src", entity: "syn_x" }), { sql }), true);
  assert.equal(await fired((e) => aux(e, { source: "syn_aux_src", entity: "syn_owner_ent" })), false, "the bundled list is empty");
  assert.deepEqual(ownerList(), { sources: [], entities: [] });
  assert.ok(KEYS.coverage.length > 0 && KEYS.aux.length > 0 && KEYS.entities.length === 0);
  // A bill row inside its autonomy-lines hold is not claimable yet (bill-lines.js).
  // Listed here by the owner so the row is priority: inside the hold it waits; read (or past the hold) it fires.
  const billKey = (await import("../worker/src/bill-lines.js")).BILL_HOLD_SQL("?").match(/'([^']+)'/)[1];
  const billSql = stateSql(priorityKeys({ owner: ownerList({ sources: [billKey] }) }));
  assert.equal(await fired((e) => cov(e, { source: billKey }), { sql: billSql }), false, "a bill row inside its hold");
  assert.equal(await fired((e) => cov(e, { source: billKey, bill_lines: JSON.stringify({ status: "ok" }) }), { sql: billSql }), true, "a bill row with its lines");
});

test("GF-10 outcomes: auth, rate limit, error, timeout, no secret, bad URL and dry are recorded; the token is never stored or logged", async () => {
  const logs = [];
  const spies = ["log", "warn", "error"].map((m) => mock.method(console, m, (...a) => logs.push(a.join(" "))));
  try {
    const cases = [
      [newEnv(), stub(() => ({ status: 401 })), "auth", 1],
      [newEnv(), stub(() => ({ status: 429 })), "rate_limited", 1],
      [newEnv(), stub(() => ({ status: 503 })), "error", 1],
      [newEnv(), async () => { throw new Error(`boom ${FIRE_TOKEN}`); }, "error", 0],
      [newEnv(), () => new Promise(() => {}), "error", 0],
      [newEnv({ GRADER_FIRE_TOKEN: "" }), stub(), "no_secret", 0],
      [newEnv({ GRADER_FIRE_URL: "https://example.com/fire" }), stub(), "bad_url", 0],
      [newEnv({ GRADER_FIRE: "dry" }), stub(), "dry", 0],
    ];
    for (const [env, f, want, calls] of cases) {
      cov(env);
      const r = await tick(env, NOW, f, { timeoutMs: 20 });
      assert.equal(r.outcome, want);
      if (f.calls) assert.equal(f.calls.length, calls, want);
      const dump = JSON.stringify(env.DB.rows("SELECT * FROM grader_fires"));
      assert.ok(!dump.includes(FIRE_TOKEN) && !JSON.stringify(r).includes(FIRE_TOKEN));
      // An attempt of any outcome covers its rows: no second attempt for them.
      assert.equal((await tick(env, NOW + 20 * MIN, stub(), { timeoutMs: 20 })).action, "none");
    }
    // Through the cron tick, a fire logs one line without the token or the URL.
    const env = { ...newEnv(), DB: zenithDb(), NEWS: newsDb(), ...TOKENS };
    cov(env, { at: iso(Date.now() - 6 * MIN) });
    const realFetch = globalThis.fetch;
    const f = stub();
    globalThis.fetch = async (url, init) => (String(url) === FIRE_URL ? f(url, init) : new Response("", { status: 404 }));
    try {
      const waits = [];
      await worker.scheduled({ cron: "*/5 * * * *", scheduledTime: Date.now() }, env, { waitUntil: (p) => waits.push(p) });
      await Promise.all(waits);
    } finally { globalThis.fetch = realFetch; }
    assert.equal(f.calls.length, 1);
    const line = logs.find((l) => l.startsWith("grader fire"));
    assert.ok(line && line.includes('"outcome":"sent"'), line);
    assert.ok(!logs.some((l) => l.includes(FIRE_TOKEN) || l.includes("trig_SynGrade01abcd")));
  } finally {
    for (const s of spies) s.mock.restore();
  }
});

test("GF-11 /v1/ops while on: caps, secrets state (never the values) and the recent rows", async () => {
  const env = { ...newEnv({ GRADER_FIRE_PER_DAY: "40" }), NEWS: newsDb(), ...TOKENS };
  fire(env, ago(70 * MIN), ago(50 * MIN), "sent");
  fire(env, ago(30 * MIN), ago(20 * MIN), "recent_run");
  fire(env, ago(3 * HOUR), ago(2 * HOUR), "dry");
  const o = await graderFireOps(env, { now: NOW });
  assert.deepEqual({ ...o, recent: o.recent.map((r) => r.outcome) }, { mode: "on", per_hour: 3, per_day: 40, cadence: "five_minute", secrets: "set", owner_list: { sources: 0, entities: 0 },
    hour_n: 1, day_n: 2, sent_24h: 1, recent: ["recent_run", "sent", "dry"] });
  const r = await worker.fetch(new Request("https://zenith.test/v1/ops", { headers: { authorization: `Bearer ${TOKENS.APP_TOKEN}` } }), env, { waitUntil() {} });
  const text = await r.text();
  assert.equal(r.status, 200);
  assert.equal(JSON.parse(text).grader_fire.mode, "on");
  assert.ok(!text.includes(FIRE_TOKEN) && !text.includes("trig_SynGrade01abcd"));
  assert.equal((await graderFireOps({ GRADER_FIRE: "dry" }, { now: NOW })).secrets, "missing");
  assert.equal((await graderFireOps({ GRADER_FIRE: "on", DB: { prepare() { throw new Error("no table"); } } })).error, "unavailable");
});

test("GF-12 decide (pure): order of the rules", () => {
  const st = (o) => ({ first_at: ago(6 * MIN), n: 1, run_at: null, last_at: null, last_outcome: null, hour_n: 0, day_n: 0, ...o });
  assert.deepEqual(decide(null, NOW), { action: "none" });
  assert.deepEqual(decide(st({ n: 0 }), NOW), { action: "none" });
  assert.deepEqual(decide(st({ first_at: ago(3 * MIN) }), NOW), { action: "wait", why: "debounce" });
  assert.deepEqual(decide(st({}), NOW), { action: "fire" });
  assert.equal(decide(st({ last_at: ago(5 * MIN), last_outcome: "sent", run_at: ago(30 * MIN), hour_n: 9 }), NOW).why, "in_flight");
  assert.equal(decide(st({ last_at: ago(5 * MIN), last_outcome: "sent", run_at: ago(4 * MIN), hour_n: 9 }), NOW).why, "recent_run");
  assert.equal(decide(st({ last_at: ago(16 * MIN), last_outcome: "sent", run_at: ago(30 * MIN), hour_n: 12 }), NOW).why, "hour_cap");
  assert.equal(decide(st({ last_at: ago(1 * MIN), last_outcome: "pending" }), NOW).why, "in_flight");
  assert.deepEqual(decide(st({ last_at: ago(3 * MIN), last_outcome: "error" }), NOW), { action: "fire" });
  assert.equal(decide(st({ day_n: 60 }), NOW).why, "day_cap");
  assert.deepEqual(decide(st({ hour_n: 3, day_n: 59 }), NOW), { action: "fire" });
  assert.deepEqual(decide(st({ hour_n: 3 }), NOW, { per_hour: 4, per_day: 30 }), { action: "fire" });
});

test("GF-13 the fixed text carries no item data and the grader's procedure needs no change", async () => {
  const { readFileSync } = await import("node:fs");
  assert.ok(FIRE_TEXT.length < 120 && !/\d/.test(FIRE_TEXT));
  assert.match(FIRE_TEXT, /grader\/GRADER\.md as usual/);
  const md = readFileSync(new URL("../grader/GRADER.md", import.meta.url), "utf8");
  assert.match(md, /node grader\/zenith\.mjs claim 20/, "the normal flow claims what is waiting first");
});

// MINUTE_TICK on or lite (minute-tick.js): the minute timing, the readiness rule, the aux claim's holds and the
// bounded runs read. MINUTE_TICK off (the tests above): the timing and the statement as before minute ticks.
const minuteEnv = (extra = {}) => newEnv({ MINUTE_TICK: "on", ...extra });
const ready = { excerpt_status: "ok" };

test("GF-14 minute timing: a slot fires on the first minute tick 40+ seconds after it arrived; a run in the last 5 minutes holds it", async () => {
  const { DEBOUNCE_MS, TICK_SLACK_MS, RECENT_RUN_MS, FIVE_MIN_DEBOUNCE_MS, FIVE_MIN_RECENT_RUN_MS, fireTiming } = F;
  assert.deepEqual([DEBOUNCE_MS, TICK_SLACK_MS, RECENT_RUN_MS, FIVE_MIN_DEBOUNCE_MS, FIVE_MIN_RECENT_RUN_MS], [MIN, 20_000, 5 * MIN, 4 * MIN, 10 * MIN]);
  for (const v of ["on", "lite", " LITE "]) assert.equal(fireTiming({ MINUTE_TICK: v }).cadence, "minute");
  for (const v of [undefined, "off", "yes"]) assert.equal(fireTiming({ MINUTE_TICK: v }).cadence, "five_minute");
  for (const mode of ["on", "lite"]) {
    const env = minuteEnv({ MINUTE_TICK: mode });
    cov(env, { at: ago(30_000), ...ready });
    const f = stub();
    assert.deepEqual(await tick(env, NOW, f), { ran: true, mode: "on", action: "wait", why: "debounce", changed: false });
    assert.equal((await tick(env, NOW + 10_000, f)).outcome, "sent", "40 seconds after the arrival");
    assert.equal(f.calls.length, 1);
  }
  const at60 = minuteEnv();
  cov(at60, { at: ago(MIN), ...ready });
  assert.equal((await tick(at60, NOW)).outcome, "sent");
  // The same arrivals under MINUTE_TICK off wait for 4 minutes.
  const off = newEnv();
  cov(off, { at: ago(MIN), ...ready });
  assert.equal((await tick(off, NOW)).why, "debounce");
  assert.equal((await tick(off, NOW + 3 * MIN)).outcome, "sent");
  // Recent run: 5 minutes with minute ticks, 10 without.
  const r = minuteEnv();
  cov(r, { at: ago(8 * MIN), ...ready });
  run(r, ago(4 * MIN));
  assert.equal((await tick(r, NOW)).why, "recent_run");
  assert.equal((await tick(r, NOW + 2 * MIN)).outcome, "sent");
  const r0 = newEnv();
  cov(r0, { at: ago(8 * MIN), ...ready });
  run(r0, ago(6 * MIN));
  assert.equal((await tick(r0, NOW)).why, "recent_run");
  const st = (o) => ({ first_at: ago(45_000), n: 1, run_at: null, last_at: null, last_outcome: null, hour_n: 0, day_n: 0, ...o });
  assert.deepEqual(decide(st({}), NOW, fireCaps({}), F.MINUTE_TIMING), { action: "fire" });
  assert.deepEqual(decide(st({ first_at: ago(39_000) }), NOW, fireCaps({}), F.MINUTE_TIMING), { action: "wait", why: "debounce" });
  assert.equal(decide(st({ run_at: ago(4 * MIN) }), NOW, fireCaps({}), F.MINUTE_TIMING).why, "recent_run");
  assert.deepEqual(decide(st({ run_at: ago(6 * MIN) }), NOW, fireCaps({}), F.MINUTE_TIMING), { action: "fire" });
  assert.equal(decide(st({}), NOW).why, "debounce", "the default timing is MINUTE_TICK off's");
});

test("GF-15 readiness (minute ticks): an unread coverage row counts once read, tried or 4 minutes old; a read after an attempt opens a slot", async () => {
  const fired = async (over, extra = {}) => { const env = minuteEnv(extra); cov(env, over); return (await tick(env, NOW)).action; };
  assert.equal(await fired({ at: ago(2 * MIN) }), "none", "unread, never tried, 2 minutes old");
  assert.equal(await fired({ at: ago(2 * MIN), excerpt_status: "feed" }), "fire");
  assert.equal(await fired({ at: ago(2 * MIN), excerpt_status: "ok" }), "fire");
  assert.equal(await fired({ at: ago(2 * MIN), excerpt_status: "http_404" }), "fire", "a final read of any status");
  assert.equal(await fired({ at: ago(2 * MIN), excerpt_tries: 1 }), "fire", "a retry is scheduled");
  assert.equal(await fired({ at: ago(4 * MIN + 1000) }), "fire", "past READ_WAIT_MS");
  assert.equal(await fired({ at: ago(2 * MIN) }, { MINUTE_TICK: "lite" }), "none");
  // MINUTE_TICK off: no readiness rule (the statement as before).
  const off = newEnv();
  cov(off, { at: ago(5 * MIN) });
  assert.equal((await tick(off, NOW)).action, "fire");
  // A row that arrived before an attempt, read after it, triggers at its read time.
  for (const [extra, want] of [[{ MINUTE_TICK: "on" }, "fire"], [{}, "none"]]) {
    const env = newEnv(extra);
    fire(env, ago(12 * MIN), ago(10 * MIN), "sent");
    run(env, ago(9 * MIN));
    cov(env, { at: ago(11 * MIN), excerpt_status: "ok", excerpt_at: ago(2 * MIN) });
    const r = await tick(env, NOW);
    assert.equal(r.action, want, JSON.stringify(extra));
    if (want === "fire") assert.equal(fires(env).find((x) => x.outcome === "sent" && x.at === iso(NOW)).slot, ago(2 * MIN));
  }
  // Read before the attempt: the attempt's own row, no new slot.
  const env = minuteEnv();
  fire(env, ago(12 * MIN), ago(10 * MIN), "sent");
  run(env, ago(9 * MIN));
  cov(env, { at: ago(13 * MIN), excerpt_status: "ok", excerpt_at: ago(12 * MIN) });
  assert.equal((await tick(env, NOW)).action, "none");
});

test("GF-16 aux claim holds (minute ticks): a war.gov digest without text, the text hold and the stub hold do not fire until the claim can take the row", async () => {
  const owner = ownerList({ sources: ["wargov_contracts"] });
  const minute = { minute: true };
  const wsql = stateSql(priorityKeys({ owner }), minute);
  const digest = (env, over = {}) => aux(env, { source: "wargov_contracts", entity: "wargov_contracts", at: ago(3 * MIN), ...over });
  const run1 = async (seed, extra = {}, sql) => { const env = minuteEnv(extra); seed(env); return (await tick(env, NOW, stub(), sql ? { sql } : {})).action; };
  assert.equal(await run1((e) => digest(e), {}, wsql), "none", "a digest inside its hold without text");
  assert.equal(await run1((e) => digest(e, { excerpt_status: "ok", excerpt: "Synthetic award text." }), {}, wsql), "fire");
  assert.equal(await run1((e) => digest(e, { at: ago(100 * MIN), nm_first_seen: ago(181 * MIN) }), {}, wsql), "fire", "past the hold");
  // MINUTE_TICK off: the old statement (the digest fires on arrival).
  { const env = newEnv(); digest(env, { at: ago(5 * MIN) }); assert.equal((await tick(env, NOW, stub(), { sql: stateSql(priorityKeys({ owner })) })).action, "fire"); }
  // The text hold, with AUX_TEXT_SHOW on: a row with no feed text and no page read waits; read after an attempt, it opens a slot.
  const show = { AUX_TEXT_SHOW: "1" };
  assert.equal(await run1((e) => aux(e, { at: ago(3 * MIN) }), show), "none");
  assert.equal(await run1((e) => aux(e, { at: ago(3 * MIN) })), "fire", "the hold is off with its switch");
  assert.equal(await run1((e) => aux(e, { at: ago(3 * MIN), excerpt_status: "feed", excerpt: "Synthetic notice text." }), show), "fire");
  {
    const env = minuteEnv(show);
    fire(env, ago(30 * MIN), ago(20 * MIN), "sent");
    run(env, ago(19 * MIN));
    aux(env, { at: ago(25 * MIN), page_status: "ok", page_at: ago(2 * MIN) });
    assert.equal((await tick(env, NOW)).action, "fire");
  }
  // The stub hold, with ROUTE_NAMED on: a coverage-subject row whose Coverage stub is not read yet waits.
  const named = { ROUTE_NAMED: "on" };
  const subject = (e, stubRead) => {
    const id = aux(e, { at: ago(3 * MIN), coverage_subject: 1 });
    const nm = e.DB.rows("SELECT nm_rowid FROM aux_items WHERE id = ?", id)[0].nm_rowid;
    cov(e, { nm_rowid: nm, source: "syn_rival_src", state: "skipped", skip_reason: "not_named", ...(stubRead ? { excerpt_status: "ok" } : {}) });
  };
  assert.equal(await run1((e) => subject(e, false), named), "none");
  assert.equal(await run1((e) => subject(e, true), named), "fire");
  assert.equal(await run1((e) => subject(e, false)), "fire", "the hold is off with its switch");
});

test("GF-17 the state read: no table scan, the runs read bounded to RUN_LOOKBACK_MS, binds match every option set", async () => {
  const env = minuteEnv();
  for (const o of [{}, { minute: true }, { minute: true, show: true }, { minute: true, named: true }, { minute: true, show: true, named: true }]) {
    const sql = stateSql(priorityKeys(), o);
    const args = F.stateArgs(NOW, o);
    const want = Math.max(...[...sql.matchAll(/\?(\d+)/g)].map((m) => Number(m[1])));
    assert.equal(args.length, want, JSON.stringify(o));
    const plan = env.DB.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...args).map((r) => r.detail).join("\n");
    if (o.minute) {
      assert.ok(!/SCAN (items|aux_items|runs|i|c)\b/.test(plan), plan);
      assert.match(plan, /SEARCH runs USING INDEX idx_runs_started/);
    } else assert.ok(!/SCAN (items|aux_items|i)\b/.test(plan), plan);
  }
  // A run that started more than 6 hours ago is not read on minute ticks.
  const old = minuteEnv();
  cov(old, { at: ago(8 * MIN), ...ready });
  old.DB.db.prepare("INSERT INTO runs (id, started_at, last_seen_at) VALUES ('run-old', ?, ?)").run(ago(7 * HOUR), ago(2 * MIN));
  assert.equal((await tick(old, NOW)).outcome, "sent");
  assert.deepEqual(F.stateOpts({ MINUTE_TICK: "off", AUX_TEXT_SHOW: "1", ROUTE_NAMED: "on" }), { minute: false, show: false, named: false });
  assert.deepEqual(F.stateOpts({ MINUTE_TICK: "lite", AUX_TEXT_SHOW: "1", ROUTE_NAMED: "on" }), { minute: true, show: true, named: true });
});

test("GF-18 the late-read trigger is bounded: only rows inside the arrival window, aux page reads only while AUX_TEXT_SHOW is on; out-of-attempts aux rows never fire; the aux rules are the claim's", async () => {
  const { auxClaimableSql, auxTextHoldSql, auxStubHoldSql } = await import("../worker/src/claimable.js");
  const { MAX_ATTEMPTS } = await import("../worker/src/lib.js");
  const attempt = (env) => { fire(env, ago(12 * MIN), ago(10 * MIN), "sent"); run(env, ago(9 * MIN)); };
  // (a) An aux row that arrived before the attempt and was page-read after it, AUX_TEXT_SHOW off: the read does not
  // change what the claim hands out, so it was the attempt's row: no slot. With AUX_TEXT_SHOW on it opens one.
  for (const [extra, want] of [[{}, "none"], [{ AUX_TEXT_SHOW: "1" }, "fire"]]) {
    const env = minuteEnv(extra);
    attempt(env);
    aux(env, { at: ago(11 * MIN), page_status: "ok", page_at: ago(2 * MIN) });
    assert.equal((await tick(env, NOW)).action, want, JSON.stringify(extra));
  }
  // (b) A coverage row that arrived 3 hours ago (outside ARRIVAL_WINDOW_MS) and was read now: no slot, whether or
  // not an attempt came after it; a backlog read belongs to the hourly run.
  for (const withAttempt of [true, false]) {
    const env = minuteEnv();
    if (withAttempt) attempt(env);
    cov(env, { at: ago(3 * HOUR), excerpt_status: "ok", excerpt_at: ago(2 * MIN) });
    assert.equal((await tick(env, NOW)).action, "none", `attempt ${withAttempt}`);
  }
  // (c) Inside the window the late read still opens a slot (GF-15), at its read time.
  { const env = minuteEnv(); attempt(env); cov(env, { at: ago(100 * MIN), excerpt_status: "ok", excerpt_at: ago(2 * MIN) });
    const r = await tick(env, NOW); assert.equal(r.outcome, "sent"); assert.ok(fires(env).some((x) => x.slot === ago(2 * MIN))); }
  // (d) Out of attempts (the claim gives these up first): no slot; one attempt short still fires.
  for (const [n, want] of [[MAX_ATTEMPTS, "none"], [MAX_ATTEMPTS - 1, "fire"]]) {
    const env = minuteEnv();
    aux(env, { at: ago(3 * MIN), attempts: n });
    assert.equal((await tick(env, NOW)).action, want, `attempts ${n}`);
  }
  // (e) The fire's aux rules are the claim's own strings (claimable.js), so the two cannot drift.
  for (const o of [{ minute: true }, { minute: true, show: true }, { minute: true, named: true }, { minute: true, show: true, named: true }]) {
    const sql = stateSql(priorityKeys(), o);
    const holdP = o.show ? "?9" : null, stubP = o.named ? (o.show ? "?10" : "?9") : null;
    const claim = auxClaimableSql({ nowP: "?N", wargovP: "?7", attemptsP: "?A", show: o.show, holdP, named: o.named, stubP });
    const wargov = "NOT (i.source_key = 'wargov_contracts' AND i.excerpt_status IS NULL AND i.nm_first_seen > ?7)";
    assert.ok(claim.includes(wargov) && sql.includes(wargov));
    assert.ok(claim.includes("NOT (i.attempts >= ?A") && sql.includes(`i.attempts < ${MAX_ATTEMPTS}`));
    for (const [on, part] of [[o.show, o.show && `NOT ${auxTextHoldSql("i.", holdP)}`], [o.named, o.named && `NOT ${auxStubHoldSql(stubP)}`]]) {
      if (on) assert.ok(claim.includes(part) && sql.includes(part), part);
    }
  }
});

test("GF-19 run open (minute ticks): a claim taken in the last 10 minutes and still out holds the fire; off timing is unchanged", async () => {
  const { LEASE_MINUTES } = await import("../worker/src/lib.js");
  const claimed = (env, table, claimAgo) => {
    const id = table === "items" ? cov(env, { at: ago(40 * MIN), ...ready }) : aux(env, { at: ago(40 * MIN) });
    env.DB.db.prepare(`UPDATE ${table} SET state = 'claimed', claim_id = 'syn-claim', claimed_until = ? WHERE id = ?`).run(iso(NOW - claimAgo + LEASE_MINUTES * MIN), id);
  };
  for (const table of ["items", "aux_items"]) {
    // A run claimed 7 minutes ago and is still grading that batch (no activity since: past RECENT_RUN_MS).
    const env = minuteEnv();
    fire(env, ago(9 * MIN), ago(8 * MIN), "sent");
    run(env, ago(7 * MIN));
    claimed(env, table, 7 * MIN);
    cov(env, { at: ago(2 * MIN), ...ready });
    const f = stub();
    const r = await tick(env, NOW, f);
    assert.deepEqual([r.action, r.why], ["skip", "run_open"], table);
    assert.equal(f.calls.length, 0);
    // Recorded once per slot and reason; later ticks may still fire it once the claim is 10 minutes old.
    assert.equal((await tick(env, NOW + MIN, f)).changed, false);
    assert.equal((await tick(env, NOW + 3 * MIN + 1000, f)).outcome, "sent");
  }
  // A claim older than RUN_OPEN_MS (a run that died) does not hold it.
  { const env = minuteEnv(); run(env, ago(11 * MIN)); claimed(env, "items", 11 * MIN); cov(env, { at: ago(2 * MIN), ...ready });
    assert.equal((await tick(env, NOW)).outcome, "sent"); }
  // decide (pure): run_open only with minute timing.
  const st = { first_at: ago(6 * MIN), n: 1, run_at: null, last_at: null, last_outcome: null, hour_n: 0, day_n: 0, run_open: 1 };
  assert.equal(decide(st, NOW, fireCaps({}), F.MINUTE_TIMING).why, "run_open");
  assert.deepEqual(decide(st, NOW, fireCaps({}), F.FIVE_MIN_TIMING), { action: "fire" });
  assert.ok(F.SKIPS.includes("run_open"));
  assert.ok(!stateSql(priorityKeys()).includes("run_open"), "off: the state read as before");
});

test("GF-20 the lock: no lock while another slot's attempt is under PENDING_MS old, so two ticks that read different slots fire once", async () => {
  const { LOCK_SQL, PENDING_MS } = F;
  const lock = (env, slot, at = NOW) => Number(env.DB.db.prepare(LOCK_SQL).run(slot, iso(at), 1, iso(at - PENDING_MS)).changes);
  for (const outcome of ["pending", "sent", "dry"]) {
    const env = newEnv();
    fire(env, ago(5 * MIN), ago(30_000), outcome);
    assert.equal(lock(env, ago(MIN)), 0, outcome);
    assert.equal(lock(env, ago(MIN), NOW + 2 * MIN), 1, `${outcome}: free again after PENDING_MS`);
  }
  // Outcomes without a live request (error, no_secret, a skip) never block, and a skipped slot still turns into the attempt.
  const env = newEnv();
  fire(env, ago(5 * MIN), ago(30_000), "error");
  fire(env, ago(2 * MIN), ago(20_000), "recent_run");
  assert.equal(lock(env, ago(2 * MIN)), 1);
  assert.equal(fires(env).find((x) => x.slot === ago(2 * MIN)).outcome, "pending");
  assert.equal(lock(env, ago(2 * MIN)), 0, "one slot never fires twice");
  // Two ticks at once whose state reads saw different first arrivals: one request.
  const two = minuteEnv();
  cov(two, { at: ago(3 * MIN), ...ready });
  const f = stub();
  const other = stateSql(priorityKeys(), { minute: true }).replace("SELECT arr.first_at,", "SELECT CASE WHEN arr.first_at IS NULL THEN NULL ELSE '2026-12-08T14:57:30.000Z' END AS first_at,");
  const [a, b] = await Promise.all([tick(two, NOW, f), tick(two, NOW, f, { sql: other })]);
  assert.equal(f.calls.length, 1);
  assert.deepEqual([a.outcome ?? a.why, b.outcome ?? b.why].sort(), ["locked", "sent"]);
});

test("GF-21 program news: a coverage_program key is a coverage priority key and its arrival fires; the same key without the flag does not", async () => {
  // A made-up catalog: one covered own channel, a coverage_program key (pn_test) and a plain program key.
  const covered = { sources: { syn_own: "TST" }, counterparty: {
    pn_test: { role: "program", affects: ["TST"], coverage_program: true },
    syn_program: { role: "program", affects: ["TST"] } } };
  const keys = priorityKeys({ covered, aux: { sources: {} }, owner: ownerList({}) });
  assert.deepEqual(keys.coverage, ["pn_test", "syn_own"]);
  // A coverage_program key that is also wide-net stays out unless the owner lists it, as every wide-net key does.
  const wide = priorityKeys({ covered: { ...covered, counterparty: { pn_test: { ...covered.counterparty.pn_test, tag_affects: true } } }, aux: { sources: {} }, owner: ownerList({}) });
  assert.deepEqual(wide.coverage, ["syn_own"]);
  // The bundled catalog: every coverage_program key is in the coverage list, and its pending row fires a run.
  const COVERED = (await import("../worker/src/covered.json", { with: { type: "json" } })).default;
  const program = Object.keys(COVERED.counterparty).filter((k) => COVERED.counterparty[k].coverage_program === true);
  assert.ok(program.length > 0, "the catalog has coverage_program keys");
  for (const k of program) assert.ok(KEYS.coverage.includes(k), k);
  const env = newEnv();
  cov(env, { source: program[0], ticker: "RCAT" });
  assert.equal((await tick(env, NOW, stub())).action, "fire");
  const plain = Object.keys(COVERED.counterparty).find((k) => COVERED.counterparty[k].role === "program" && !COVERED.counterparty[k].coverage_program
    && !KEYS.coverage.includes(k));
  assert.ok(plain, "a plain program key outside the priority list");
  const other = newEnv();
  cov(other, { source: plain, ticker: "RCAT" });
  assert.equal((await tick(other, NOW, stub())).action === "fire", false, "a plain program source's row does not fire");
});
