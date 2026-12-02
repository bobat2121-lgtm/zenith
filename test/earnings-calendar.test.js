// Earnings summaries: earnings entries on GET /v1/calendar (worker/src/earnings-calendar.js and the index.js case).
//  EC-1 off (unset, empty, unknown, "OFF"): app, admin and grader answers are the plain route's bytes, headers and statements.
//  EC-2 detect, grader role: identical to off. EC-3 detect, app and admin roles: the plain entries in the same relative
//  order plus kind "earnings" entries. EC-4 fail-open after the body was read once. EC-5 ticker and covered-only filters.
//  EC-6 the ET date of an evening call decides the range, not its UTC date.
// Synthetic rows only (the earnings fixtures: TST, TS2, Testco, example.com). Route tests write their events under two
// covered tickers picked from the bundled covered.json at run time (the route keeps covered tickers only); no ticker is
// named here.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { hookJsonImports, zenithDb, newsDb, TOKENS } from "./helpers/worker-env.js";
import { insertRow, rows } from "./helpers/earnings-fixtures.js";

hookJsonImports();
const { default: worker } = await import("../worker/src/index.js");
const { calendarRoute } = await import("../worker/src/brief.js");
const { json } = await import("../worker/src/lib.js");
const C = await import("../worker/src/earnings-calendar.js");
const { default: COVERED } = await import("../worker/src/covered.json", { with: { type: "json" } });

const PLAIN = COVERED.tickers.filter((t) => /^[A-Z]{3,5}$/.test(t));
const T = PLAIN[0];
const T2 = PLAIN.find((t) => t !== T);
const NOW = Date.parse("2026-03-18T16:00:00.000Z"); // 12:00 ET; from defaults to 2026-03-18
const SYN = { tickers: ["TST", "TS2"] };

async function frozen(fn) {
  mock.timers.enable({ apis: ["Date"], now: NOW });
  try { return await fn(); } finally { mock.timers.reset(); }
}

// Records every statement run with its binds. failOn: a SQL text whose statement rejects (or, with sync, whose prepare throws).
function recorded(d, { failOn = null, sync = false } = {}) {
  const log = [];
  const wrap = (st) => ({ sql: st.sql, args: st.args, raw: st, bind: (...a) => wrap(st.bind(...a)),
    all: () => { log.push([st.sql, st.args]); return st.sql === failOn ? Promise.reject(new Error("synthetic statement failure")) : st.all(); },
    first: (c) => { log.push([st.sql, st.args]); return st.first(c); },
    run: () => { log.push([st.sql, st.args]); return st.run(); },
    runSync: () => st.runSync() });
  return { log, db: d.db, rows: (...a) => d.rows(...a),
    prepare: (sql) => { if (sync && sql === failOn) { log.push([sql, "prepare"]); throw new Error("synthetic prepare failure"); } return wrap(d.prepare(sql)); },
    batch: (stmts) => { log.push(["batch", stmts.map((s) => [s.sql, s.args])]); return d.batch(stmts.map((s) => s.raw ?? s)); } };
}

const TOKEN = { admin: TOKENS.ADMIN_TOKEN, grader: TOKENS.GRADER_TOKEN, app: TOKENS.APP_TOKEN };
async function call(env, path, role) {
  const r = await worker.fetch(new Request(`https://zenith.test${path}`, { headers: { authorization: `Bearer ${TOKEN[role]}` } }), env, { waitUntil() {} });
  return { status: r.status, headers: [...r.headers], text: await r.text() };
}
async function direct(env, path) {
  const r = await calendarRoute(env, COVERED, new URL(`https://zenith.test${path}`));
  return { status: r.status, headers: [...r.headers], text: await r.text() };
}

// A graded date notice for T on 2026-03-24 (an existing entry on the same day as an expected earnings event).
function notice(d) {
  const db = d.db;
  const seen = "2026-03-16T12:00:00.000Z";
  const item = Number(db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified, ingested_at, state,
      skip_reason, attempts, role, affects, excerpt, excerpt_status) VALUES (1, 'syn_ec', ?, 'https://example.com/syn/ec/1', ?, ?, NULL, ?, 1, ?, 'graded', NULL, 0, NULL, NULL, NULL, NULL)`)
    .run(T, "Synthwidget dated notice 2026-03-24 4:30 p.m. ET", seen, seen, seen).lastInsertRowid);
  const g = Number(db.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, flags, confidence, read_source, graded_at)
    VALUES (?, ?, 'syn_run_ec', 'r-syn', 'syn-model', 75, 'digest', 'synthetic why', '["floor:calendar"]', 0.8, 1, ?)`).run(item, T, seen).lastInsertRowid);
  db.prepare("UPDATE items SET grade_id = ? WHERE id = ?").run(g, item);
}

// Coverage events under T and T2, plus rows every filter must drop.
function events(d) {
  const ev = (over) => insertRow(d, "earnings_events", rows.event(over));
  return {
    expected: ev({ subject: T, period_key: "N2026-03-24", period_label: null, state: "expected", expected_date: "2026-03-24", expected_time: "4:30 p.m. ET" }),
    released: ev({ subject: T, period_key: "FY2026Q3", state: "released", release_at: "2026-03-20T20:05:00.000Z",
      call_at: "2026-03-20T20:30:00.000Z", call_at_source: "release" }),
    other: ev({ watch_id: 2, subject: T2, period_key: "N2026-03-25", period_label: null, state: "expected", expected_date: "2026-03-25" }),
    aux: ev({ watch_id: 3, pipeline: "aux", subject: T, period_key: "FY2026Q2", state: "expected", expected_date: "2026-03-22" }),
    uncovered: ev({ watch_id: 4, subject: "TST", period_key: "FY2026Q1", state: "expected", expected_date: "2026-03-22" }),
    later: ev({ watch_id: 5, subject: T, period_key: "FY2026Q4", state: "expected", expected_date: "2026-05-30" }),
  };
}
function setup(extra = {}) {
  const raw = zenithDb();
  notice(raw);
  const ids = events(raw);
  return { raw, ids, env: (opts) => ({ DB: recorded(raw, opts), NEWS: newsDb(), ...TOKENS, ...extra }) };
}
const earningsSql = (log) => log.filter(([sql]) => /earnings_/.test(JSON.stringify(sql)));

test("EC-1: with EARNINGS off, unset or unknown, every role gets the plain route's bytes, headers and statements", async () => {
  assert.ok(T && T2 && !COVERED.tickers.includes("TST"), "two plain covered tickers; TST is not covered");
  await frozen(async () => {
    for (const mode of [undefined, "", "garbage", "OFF", "on"]) {
      for (const path of ["/v1/calendar", `/v1/calendar?ticker=${T}`, "/v1/calendar?from=2026-03-18&days=7"]) {
        const s = setup(mode === undefined ? {} : { EARNINGS: mode });
        const base = s.env();
        const want = await direct(base, path);
        for (const role of ["app", "admin", "grader"]) {
          const env = s.env();
          const got = await call(env, path, role);
          assert.deepEqual(got, want, `${mode} ${role} ${path}`);
          assert.deepEqual(env.DB.log, base.DB.log, `${mode} ${role} ${path}: same statements`);
          assert.deepEqual(earningsSql(env.DB.log), []);
        }
        assert.match(want.text, /"kind":"graded_notice"/);
      }
    }
  });
});

test("EC-2: detect (and summarize), grader role: bytes, headers and statements identical to the plain route", async () => {
  await frozen(async () => {
    for (const mode of ["detect", "summarize"]) {
      for (const path of ["/v1/calendar", `/v1/calendar?ticker=${T}&days=60`]) {
        const s = setup({ EARNINGS: mode });
        const base = s.env();
        const want = await direct(base, path);
        const env = s.env();
        assert.deepEqual(await call(env, path, "grader"), want);
        assert.deepEqual(env.DB.log, base.DB.log);
        assert.deepEqual(earningsSql(env.DB.log), []);
      }
    }
  });
});

test("EC-3: detect, app and admin roles: the plain entries in the same relative order plus earnings entries, one extra statement", async () => {
  await frozen(async () => {
    for (const role of ["app", "admin"]) {
      const s = setup({ EARNINGS: "detect" });
      const base = s.env();
      const want = await direct(base, "/v1/calendar");
      const env = s.env();
      const got = await call(env, "/v1/calendar", role);
      assert.equal(got.status, 200);
      assert.deepEqual(got.headers, want.headers);
      const plain = JSON.parse(want.text), body = JSON.parse(got.text);
      assert.deepEqual(Object.keys(body), Object.keys(plain), "response key order unchanged");
      assert.deepEqual({ ...body, entries: null }, { ...plain, entries: null });
      assert.deepEqual(body.entries.filter((e) => e.kind !== "earnings"), plain.entries, "existing entries keep their relative order");
      const earn = body.entries.filter((e) => e.kind === "earnings");
      assert.deepEqual(earn, [
        { ticker: T, kind: "earnings", start: "2026-03-20", end: "2026-03-20", precision: "day", confirmed: true, time: "16:30 ET",
          text: "third quarter of fiscal 2026: call", event_id: s.ids.released },
        { ticker: T, kind: "earnings", start: "2026-03-24", end: "2026-03-24", precision: "day", confirmed: false, time: "4:30 p.m. ET",
          text: "Results: expected", event_id: s.ids.expected },
        { ticker: T2, kind: "earnings", start: "2026-03-25", end: "2026-03-25", precision: "day", confirmed: false,
          text: "Results: expected", event_id: s.ids.other },
      ]);
      const starts = body.entries.map((e) => e.start);
      assert.deepEqual(starts, [...starts].sort(), "sorted by start");
      // Same day as the graded notice: the earnings entry comes after the existing one.
      const day = body.entries.filter((e) => e.start === "2026-03-24" && e.ticker === T).map((e) => e.kind);
      assert.deepEqual(day.slice(-2), ["graded_notice", "earnings"]);
      assert.equal(env.DB.log.length, base.DB.log.length + 1, "one extra statement");
      assert.deepEqual(env.DB.log.slice(0, base.DB.log.length), base.DB.log);
      const [sql, binds] = env.DB.log.at(-1);
      assert.equal(sql, C.EARNINGS_CALENDAR_SQL);
      assert.deepEqual(binds, ["2026-03-17T00:00:00.000Z", "2026-04-18T00:00:00.000Z", "2026-03-18", "2026-04-17"]);
    }
  });
});

test("EC-3b: detect with no earnings event in range answers the plain route's bytes", async () => {
  await frozen(async () => {
    const raw = zenithDb();
    notice(raw);
    const base = { DB: recorded(raw), NEWS: newsDb(), ...TOKENS };
    const want = await direct(base, "/v1/calendar");
    const env = { DB: recorded(raw), NEWS: newsDb(), ...TOKENS, EARNINGS: "detect" };
    assert.deepEqual(await call(env, "/v1/calendar", "app"), want);
    assert.equal(env.DB.log.length, base.DB.log.length + 1);
  });
});

test("EC-4: the earnings statement failing, or a body that is not JSON, gives the plain route's status, bytes and headers", async () => {
  await frozen(async () => {
    for (const sync of [false, true]) {
      const s = setup({ EARNINGS: "summarize" });
      const want = await direct(s.env(), "/v1/calendar");
      const env = s.env({ failOn: C.EARNINGS_CALENDAR_SQL, sync });
      const got = await call(env, "/v1/calendar", "app");
      assert.deepEqual(got, want, sync ? "prepare throws" : "statement rejects");
      assert.equal(earningsSql(env.DB.log).length, 1, "the earnings statement was tried");
    }
  });
  // Direct: a body that is not JSON (and a JSON body without entries) comes back byte for byte with its own headers, no statement.
  for (const text of ["{not json", "null", JSON.stringify({ from: "2026-03-18", days: 30 })]) {
    const seen = [];
    const env = { DB: { prepare: (sql) => { seen.push(sql); throw new Error("no statement"); } } };
    const res = new Response(text, { status: 200, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-syn": "1" } });
    const out = await C.earningsCalendar(env, res, new URL("https://zenith.test/v1/calendar"), SYN);
    assert.equal(out.status, 200);
    assert.equal(await out.text(), text);
    assert.deepEqual([...out.headers], [["cache-control", "no-store"], ["content-type", "application/json; charset=utf-8"], ["x-syn", "1"]]);
    assert.deepEqual(seen, []);
  }
});

test("EC-5: the ticker filter and the covered-only filter", async () => {
  await frozen(async () => {
    const s = setup({ EARNINGS: "detect" });
    const got = JSON.parse((await call(s.env(), `/v1/calendar?ticker=${T}`, "app")).text);
    const earn = got.entries.filter((e) => e.kind === "earnings");
    assert.deepEqual(earn.map((e) => e.event_id), [s.ids.released, s.ids.expected]);
    assert.ok(got.entries.every((e) => e.ticker === T));
    const all = JSON.parse((await call(s.env(), "/v1/calendar?days=120", "app")).text).entries.filter((e) => e.kind === "earnings");
    assert.deepEqual(all.map((e) => e.event_id), [s.ids.released, s.ids.expected, s.ids.other, s.ids.later], "aux and uncovered events never show");
  });
  // Direct, synthetic covered list: TST and TS2 are covered here, the aux row and a row for an uncovered name are not shown.
  const d = zenithDb();
  const ev = (over) => insertRow(d, "earnings_events", rows.event(over));
  const tst = ev({ state: "expected", period_key: "N2026-03-20", period_label: null, expected_date: "2026-03-20" });
  const ts2 = ev({ watch_id: 2, subject: "TS2", state: "expected", period_key: "N2026-03-21", period_label: null, expected_date: "2026-03-21" });
  ev({ watch_id: 3, subject: "TS9", state: "expected", period_key: "N2026-03-21", period_label: null, expected_date: "2026-03-21" });
  ev({ watch_id: 4, pipeline: "aux", subject: "syn_aux", state: "expected", period_key: "N2026-03-21", period_label: null, expected_date: "2026-03-21" });
  const plain = (ticker) => json({ calendar_version: "syn", from: "2026-03-18", days: 7, ticker, entries: [] });
  const ids = async (ticker) => JSON.parse(await (await C.earningsCalendar({ DB: d }, plain(ticker), null, SYN)).text()).entries.map((e) => e.event_id);
  assert.deepEqual(await ids(null), [tst, ts2]);
  assert.deepEqual(await ids("TS2"), [ts2]);
  assert.deepEqual(await ids("TS9"), []);
});

test("EC-6: an evening ET call on the last day of the range is in, one on the evening before from is out", async () => {
  const d = zenithDb();
  const ev = (over) => insertRow(d, "earnings_events", rows.event({ state: "released", call_at_source: "release", ...over }));
  const last = ev({ period_key: "FY2026Q3", call_at: "2026-03-25T01:00:00.000Z" }); // 21:00 ET on 2026-03-24, the last day of from=03-18, days=7
  ev({ watch_id: 2, period_key: "FY2026Q2", call_at: "2026-03-18T01:00:00.000Z" }); // 21:00 ET on 2026-03-17, the day before from
  ev({ watch_id: 3, period_key: "FY2026Q4", call_at: "2026-03-26T01:00:00.000Z" }); // 21:00 ET on 2026-03-25, past the range
  ev({ watch_id: 5, period_key: "FY2025Q4", call_at: "2026-03-25T14:00:00.000Z" }); // 10:00 ET on 2026-03-25 (= from + days): inside the widened statement window, out by its ET date
  const assumed = ev({ watch_id: 4, period_key: "FY2026Q1", call_at: "2026-03-19T20:35:00.000Z", call_at_source: "assumed" });
  const res = json({ calendar_version: "syn", from: "2026-03-18", days: 7, ticker: null, entries: [{ ticker: "TST", kind: "sheet", start: "2026-03-24", end: "2026-03-24", precision: "day", text: "synthetic" }] });
  const body = JSON.parse(await (await C.earningsCalendar({ DB: d }, res, null, SYN)).text());
  assert.deepEqual(body.entries.map((e) => [e.kind, e.start, e.event_id, e.time]), [
    ["earnings", "2026-03-19", assumed, undefined], // an assumed call time is not shown as a time
    ["sheet", "2026-03-24", undefined, undefined],
    ["earnings", "2026-03-24", last, "21:00 ET"],
  ]);
  assert.equal(body.entries[2].text, "third quarter of fiscal 2026: call");
});

test("EC-7: an expected event closed for no release is not shown as a call", async () => {
  const d = zenithDb();
  const ev = (over) => insertRow(d, "earnings_events", rows.event(over));
  const open = ev({ state: "expected", period_key: "N2026-03-20", period_label: null, expected_date: "2026-03-20", release_at: null, call_at: null });
  ev({ watch_id: 2, state: "closed", close_reason: "no_release", period_key: "N2026-03-21", period_label: null, expected_date: "2026-03-21",
    release_at: null, call_at: null });
  ev({ watch_id: 3, state: "closed", close_reason: "no_release", period_key: "N2026-03-22", period_label: null, expected_date: "2026-03-22",
    expected_time: "4:30 p.m. ET", release_at: null, call_at: "2026-03-22T20:30:00.000Z", call_at_source: "notice" });
  const res = json({ calendar_version: "syn", from: "2026-03-18", days: 7, ticker: null, entries: [] });
  const body = JSON.parse(await (await C.earningsCalendar({ DB: d }, res, null, SYN)).text());
  assert.deepEqual(body.entries.map((e) => [e.event_id, e.confirmed, e.text]), [[open, false, "Results: expected"]]);
  assert.equal(C.earningsEntry({ id: 1, subject: "TST", state: "closed", expected_date: "2026-03-21", call_at: null }), null);
});
