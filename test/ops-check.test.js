// The alarm checker's round (ops/src/check.js) on its real tables, asking made-up Zeniths: the owner's, a00 and a99, each a
// real database behind the real reads and the real sending, with made-up keys and phones that read what they are sent.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { hookJsonImports, FakeD1, zenithDb, newsDb } from "./helpers/worker-env.js";
import { copyDbs } from "./helpers/copy-dbs.js";
import { addItem, addGrade } from "./helpers/d1.js";
import { caught, ctxOf, phone, vapidKeys } from "./helpers/isolation.js";
import { check, targetsOf } from "../ops/src/check.js";
import { insertRow, rows } from "./helpers/earnings-fixtures.js";
import ops from "../ops/src/main.js";

hookJsonImports();
const { opsBeat, opsHealth } = await import("../worker/src/ops-health.js");
const { opsAlert, opsWatchdog } = await import("../worker/src/ops-alert.js");
const { makeGuard } = await import("../worker/src/copy-guard.js");
const { default: COVERED } = await import("../worker/src/covered.json", { with: { type: "json" } });
const KEYS = await vapidKeys();
const MIN = 60_000, HOUR = 60 * MIN;
const START = Date.parse("2026-12-15T00:00:00.000Z");
const iso = (ms) => new Date(ms).toISOString();
const T = COVERED.tickers[0];

function opsDb() {
  const db = new FakeD1();
  const dir = new URL("../ops/migrations/", import.meta.url);
  for (const f of readdirSync(dir).sort()) db.exec(readFileSync(new URL(f, dir), "utf8"));
  return db;
}
// A world with a clock: w.now. Each Zenith's crons beat, its feed answers and its grader grades until a test stops one.
async function world({ copies = ["a00", "a99"], modes = { main: "on", a00: "on", a99: "on" }, push = { main: true } } = {}) {
  const w = { now: START, z: {}, calls: [], env: { DB: opsDb() }, pushes: [] };
  for (const target of ["main", ...copies]) {
    const copy = target === "main" ? null : target;
    const token = `made-up-${target}`.padEnd(43, "0");
    const dbs = copy ? copyDbs(copy) : { DB: zenithDb(), NEWS: newsDb() };
    if (!copy) dbs.NEWS.exec("CREATE TABLE source_state (key TEXT PRIMARY KEY, last_polled TEXT, last_ok TEXT, last_attempt TEXT, next_poll_at TEXT, fail_count INTEGER NOT NULL DEFAULT 0, last_error TEXT)");
    const env = { ...dbs, OPS_TOKEN: token, ...(copy ? { COPY_ID: copy } : {}), ...KEYS, ...(push[target] ? { PUSH_ENABLED: "1" } : {}) };
    // Each copy follows one source, which is polled well as long as the feed answers.
    if (copy) dbs.NEWS.exec(`INSERT INTO mirror_sources (source_key, lane, status, start_at, subscribed_at) VALUES ('src_followed', 'covered_wire', 'active', '2026-01-01', '${iso(START)}')`);
    const p = await phone(target);
    env.DB.db.prepare("INSERT INTO push_subs (actor, endpoint, p256dh, auth, platform, created_at) VALUES ('owner', ?, ?, ?, 'google', '2026-01-01T00:00:00.000Z')").run(p.endpoint, p.keys.p256dh, p.keys.auth);
    const z = w.z[target] = { env, phone: p, beats: true, feeds: true, grades: true, answers: true };
    const props = { client: "zenith-ops", ...(copy ? { copy } : {}) }, guard = makeGuard(copy).copyGuard;
    const call = (name, fn) => async (args) => {
      w.calls.push([target, name, args]);
      if (!z.answers) throw new Error("made-up: no answer");
      const out = structuredClone(await fn(env, props, structuredClone(args), { now: w.now, guard, ...(name === "alert" ? { fetchImpl: async (url, init) => { w.pushes.push([w.now, target, await p.read(init.body)]); return new Response(null, { status: 201 }); } } : {}) }));
      if (z.loses && name === "alert") { z.loses--; throw new Error("made-up: the answer got lost"); }
      return out;
    };
    const key = target.toUpperCase();
    w.env[`Z_${key}`] = { health: call("health", opsHealth), alert: call("alert", opsAlert) };
    w.env[`TOKEN_${key}`] = token;
    if (modes[target]) w.env.DB.db.prepare("INSERT INTO ops_targets VALUES (?, ?)").run(target, modes[target]);
  }
  // Every five minutes: the crons run, the feed answers, the checker checks.
  w.run = async (minutes, each = () => {}) => {
    for (const end = w.now + minutes * MIN; w.now < end; w.now += 5 * MIN) {
      await each(Math.round((w.now - START) / MIN));
      for (const z of Object.values(w.z)) {
        const ctx = ctxOf();
        if (z.beats) for (const cron of ["* * * * *", "0 11,12 * * *", "30 21,22 * * *", "0 12,13 * * mon"]) opsBeat(z.env, { cron }, ctx, w.now);
        await ctx.settled();
        if (z.env.COPY_ID && z.feeds && z.beats) {
          z.env.NEWS.db.prepare("INSERT INTO mirror_meta (key, value) VALUES ('feed_last_ok_at', ?1) ON CONFLICT (key) DO UPDATE SET value = ?1").run(iso(w.now));
          z.env.NEWS.db.prepare("INSERT INTO source_state (key, last_ok) VALUES ('src_followed', ?1) ON CONFLICT (key) DO UPDATE SET last_ok = ?1").run(iso(w.now));
        }
      }
      w.last = await caught(() => check(w.env, { now: w.now, callMs: w.callMs ?? 1000 }));
      if (w.last.out === undefined) throw new Error("no round");
    }
  };
  w.health = (target, now) => opsHealth(w.z[target].env, { client: "zenith-ops", copy: target }, { token: w.z[target].env.OPS_TOKEN }, { now, guard: makeGuard(target).copyGuard });
  w.waiting = (target, at = w.now) => addItem(w.z[target].env.DB, { ticker: T, nm_first_seen: iso(at), ingested_at: iso(at) });
  w.said = (target = "main") => w.pushes.filter(([, t]) => t === target).map(([at, , p]) => [Math.round((at - START) / MIN), p.body]);
  return w;
}
const alarms = (w) => w.env.DB.rows("SELECT target, kind, reader FROM ops_alarms WHERE open = 1 ORDER BY target, kind, reader").map((r) => `${r.target} ${r.kind} ${r.reader}`);

test("check: a whole day. Nothing on a good one; a grader that stops is told at once, after 1 and 4 hours, then cleared; pushes are counted", async () => {
  const w = await world();
  let next = null;
  // News every hour, graded half an hour later, until the grader of a00 stops at 06:00 and comes back at 13:00.
  await w.run(24 * 60, async (m) => {
    if (m % 60 === 0) next = [await w.waiting("a00"), await w.waiting("main")];
    const down = m >= 6 * 60 && m < 13 * 60;
    if (m % 60 === 30) {
      await addGrade(w.z.main.env.DB, next[1], { graded_at: iso(w.now) });
      if (!down) for (const { id } of w.z.a00.env.DB.rows("SELECT id FROM items WHERE state = 'pending'")) await addGrade(w.z.a00.env.DB, id, { graded_at: iso(w.now) });
    }
  });
  assert.deepEqual(w.said(), [
    [440, "a00: nothing graded for 80 minutes, 2 waiting"],
    [500, "a00: still nothing graded for 2 hours, 3 waiting"],
    [740, "a00: still nothing graded for 6 hours, 7 waiting"],
    [815, "a00: news is no longer stuck"],
  ]);
  assert.deepEqual(w.said("a00"), [], "its own push is off: the analyst's notice waits, and is no fault");
  assert.equal(w.env.DB.rows("SELECT COUNT(*) AS n FROM ops_notices WHERE receiver = 'a00' AND result = 'push_off'")[0].n > 50, true);
  assert.deepEqual(alarms(w), []);
  assert.deepEqual(w.said("a99"), []);
});

test("check: the analyst hears of their own grading and nothing else, on their own copy", async () => {
  const w = await world({ push: { main: true, a00: true, a99: true } });
  for (const t of ["a00", "a99"]) await w.waiting(t);
  w.z.a99.feeds = false;
  await w.run(110, async (m) => { if (m === 30) await addGrade(w.z.a99.env.DB, 1, { graded_at: iso(w.now) }); });
  assert.deepEqual(w.said("a00"), [[80, "Nothing graded for 80 minutes. The owner has been told. Nothing for you to do."]]);
  assert.deepEqual(w.said("a99"), []);
  assert.ok(w.said().some(([, b]) => b === "a99: the news feed has never answered"));
  for (const [t, name, args] of w.calls) if (name === "alert" && t !== "main") assert.deepEqual(args.lines.map((l) => [l.copy, l.kind]), [[t, "grading_stalled"]]);
});

test("check: two copies whose grading stops at once: each is told in a call of its own, with one line, about itself", async () => {
  const w = await world({ push: { main: true, a00: true, a99: true } });
  for (const t of ["a00", "a99"]) await w.waiting(t);
  await w.run(100, async (m) => { if (m === 90) for (const t of ["a00", "a99"]) await addGrade(w.z[t].env.DB, 1, { graded_at: iso(w.now) }); });
  for (const t of ["a00", "a99"]) {
    const calls = w.calls.filter(([to, name]) => to === t && name === "alert").map(([, , a]) => a.lines.map((l) => [l.copy, l.kind, l.state]));
    assert.deepEqual(calls, [[[t, "grading_stalled", "open"]], [[t, "grading_stalled", "cleared"]]], t);
    assert.deepEqual(w.said(t).map(([, b]) => b), ["Nothing graded for 80 minutes. The owner has been told. Nothing for you to do.", "Nothing to do."], t);
  }
  assert.deepEqual(w.said(), [[80, "a00: nothing graded for 80 minutes, 1 waiting\na99: nothing graded for 80 minutes, 1 waiting"], [95, "a00: news is no longer stuck\na99: news is no longer stuck"]]);
});

test("check: items that are given up without a grade do not end the alarm; the next grade does", async () => {
  const w = await world();
  const id = await w.waiting("a00");
  await w.run(240, async (m) => {
    if (m === 100) w.z.a00.env.DB.exec(`UPDATE items SET state = 'skipped', skip_reason = 'grading_failed' WHERE id = ${id}`);
    if (m === 200) await addGrade(w.z.a00.env.DB, await w.waiting("a00"), { graded_at: iso(w.now) });
  });
  assert.deepEqual(w.said(), [[80, "a00: nothing graded for 80 minutes, 1 waiting"], [140, "a00: still nothing graded for 2 hours"], [205, "a00: news is no longer stuck"]]);
});

test("check: nothing left to grade: the alarm ends after 4 hours beside a grader that runs each hour, and goes on beside a dead one", async () => {
  for (const runs of [true, false]) {
    const w = await world({ copies: ["a00"] }), db = w.z.a00.env.DB, id = await w.waiting("a00");
    await w.run(12 * 60, (m) => {
      if (m === 100) db.exec(`UPDATE items SET state = 'skipped', skip_reason = 'grading_failed' WHERE id = ${id}`);
      if (runs && m % 60 === 10) db.db.prepare("INSERT INTO runs (id, started_at, last_seen_at) VALUES (?1, ?2, ?2)").run(`r${m}`, iso(w.now));
    });
    const last = w.said().at(-1);
    if (runs) assert.deepEqual(last, [335, "a00: news is no longer stuck"], "opened at 90, 20 minutes after a run");
    else assert.deepEqual([last[0], last[1].startsWith("a00: still nothing graded")], [380, true]);
    assert.deepEqual(alarms(w), runs ? [] : ["a00 grading_stalled analyst", "a00 grading_stalled owner"]);
  }
});

// A healthy grader that runs each hour, two minutes late, through a quiet night.
test("check: an hourly grader raises nothing: not for an item it just missed, one that comes out of a hold, or an old one asked for again", async () => {
  const w = await world({ copies: ["a00"] });
  const db = w.z.a00.env.DB;
  const add = (over) => addItem(db, { ticker: T, nm_first_seen: iso(w.now), ingested_at: iso(w.now), ...over });
  const old = await add({});
  await addGrade(db, old, { graded_at: iso(w.now) });
  const aux = () => db.db.prepare("INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, nm_first_seen, ingested_at, state) VALUES (1, 'wargov_contracts', 'syn', 'Synthetic', 'public', 'https://example.com/a', 'T', ?1, ?1, 'pending')").run(iso(w.now));
  const most = { coverage: 0, aux: 0 };
  await w.run(16 * 60, async (m) => {
    if (m === 185) await add({});                                        // just missed
    if (m === 320) await add({ source_key: "drv_govinfo_defense_bills" }); // held for 90 minutes
    if (m === 485) aux();                                                // held for 3 hours
    if (m === 845) db.exec(`UPDATE items SET state = 'pending' WHERE id = ${old}`); // a new grade is asked for
    // The run of each hour starts 2 minutes late, takes what the claim gives it then, and has its grades in 8 minutes later.
    if (m % 60 !== 10) return;
    const run = w.now - 8 * MIN;
    db.db.prepare("INSERT INTO runs (id, started_at, last_seen_at) VALUES (?, ?, ?)").run(`r${m}`, iso(run), iso(w.now));
    const g = (await w.health("a00", run)).grading;
    for (const l of ["coverage", "aux"]) most[l] = Math.max(most[l], g[l].waiting);
    if (g.coverage.waiting) for (const { id } of db.rows("SELECT id FROM items WHERE state = 'pending'")) await addGrade(db, id, { run_id: `r${m}`, graded_at: iso(w.now) });
    if (g.aux.waiting) db.exec("UPDATE aux_items SET state = 'graded'");
  });
  assert.deepEqual(most, { coverage: 1, aux: 1 }, "each of them did wait for a run");
  assert.deepEqual([w.said(), db.rows("SELECT id FROM items WHERE state = 'pending'"), w.env.DB.rows("SELECT * FROM ops_waits")], [[], [], []]);
});

test("check: an item that comes out of its hold and is not graded then is an alarm 80 minutes later", async () => {
  const w = await world({ copies: ["a00"] });
  await addItem(w.z.a00.env.DB, { ticker: T, source_key: "drv_govinfo_defense_bills", nm_first_seen: iso(w.now), ingested_at: iso(w.now) });
  await w.run(200);
  assert.deepEqual(w.said(), [[170, "a00: nothing graded for 80 minutes, 1 waiting"]]);
});

test("check: a feed that dies, comes back and dies again is told each time, the second time at once", async () => {
  const w = await world({ copies: ["a00"] });
  await w.run(600, (m) => { w.z.a00.feeds = !(m >= 5 && m < 310) && !(m >= 320 && m < 520); });
  assert.deepEqual(w.said().map(([m, b]) => [m, b.replace(/ for .*/, "")]), [[10, "a00: no news feed"], [70, "a00: still no news feed"], [310, "a00: still no news feed"], [315, "a00: news feed is back"],
    [325, "a00: no news feed"], [385, "a00: still no news feed"], [555, "a00: news feed is back"]]);
});

test("check: a copy whose sources are all taken out is told to the owner, and its end", async () => {
  const w = await world({ push: { main: true, a00: true } });
  const all = (status) => w.z.a00.env.NEWS.exec(`UPDATE mirror_sources SET status = '${status}'`);
  await w.run(60, (m) => { if (m === 10) all("removed"); if (m === 30) all("active"); });
  assert.deepEqual([w.said(), w.said("a00")], [[[10, "a00: follows no covered source"], [35, "a00: follows sources again"]], []]);
});

test("check: one list that is never graded beside one that is graded each hour is told to the owner", async () => {
  const w = await world({ copies: ["a00"], push: { main: true, a00: true } }), db = w.z.a00.env.DB;
  db.db.prepare("INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, nm_first_seen, ingested_at, state) VALUES (1, 'src', 'syn', 'Synthetic', 'public', 'https://example.com/a', 'T', ?1, ?1, 'pending')").run(iso(w.now));
  await w.run(210, async (m) => { if (m % 60 === 30) await addGrade(db, await w.waiting("a00"), { graded_at: iso(w.now) }); });
  assert.deepEqual([w.said(), w.said("a00")], [[[180, "a00: one of its two lists not graded for 3 hours, 1 waiting"]], []]);
});

test("check: a copy that stops dead is one alarm, whatever else that makes old; it clears once, and what is really wrong then shows", async () => {
  const w = await world();
  await w.run(30);
  assert.deepEqual(w.pushes, []);
  Object.assign(w.z.a00, { beats: false });
  await w.run(60);
  assert.deepEqual(w.said().map(([m]) => m), [40], JSON.stringify(w.said()));
  assert.match(w.said()[0][1], /^a00: a cron stopped, last run 15 minutes ago$/);
  w.z.a00.beats = true;
  w.z.a00.env.NEWS.exec(`INSERT INTO mirror_sources (source_key, lane, status, start_at, subscribed_at) VALUES ('src_made_up', 'covered_wire', 'active', '2026-01-01', '${iso(START)}')`);
  await w.run(30);
  assert.deepEqual(w.said().slice(1).map(([, b]) => b), ["a00: crons run again", "a00: 1 covered source late"]);
  // No answer at all: nothing else is judged, and the same for a copy whose guard refuses.
  w.z.a99.answers = false;
  const was = w.said().length;
  await w.run(60);
  assert.deepEqual(w.said().slice(was).map(([, b]) => b).filter((b) => b.includes("a99")), ["a99: no answer"]);
  assert.deepEqual(alarms(w), ["a00 sources_late owner", "a99 no_answer owner"]);
});

test("check: two failed rounds make no answer, one does not; nor does an answer of another copy or with a word in it count", async () => {
  const w = await world({ copies: ["a00"] });
  await w.run(10);
  const real = w.env.Z_A00.health;
  for (const bad of [async () => { throw new Error("x"); }, async () => null, async (a) => ({ ...await real(a), copy: "a99" }), async (a) => ({ ...await real(a), title: "Testco" }), () => new Promise(() => {})]) {
    w.env.Z_A00.health = bad;
    w.callMs = 30;
    await w.run(5);
    assert.deepEqual(alarms(w), []);
    await w.run(5);
    assert.deepEqual(alarms(w), ["a00 no_answer owner"]);
    w.env.Z_A00.health = real;
    w.callMs = null;
    await w.run(15);
    assert.deepEqual(alarms(w), []);
  }
});

test("check: push off keeps the notice; switched on, what is still open goes out, once, in one notice", async () => {
  const w = await world({ push: {} });
  w.z.a00.feeds = false;
  await w.run(120, (m) => { if (m === 60) w.z.a99.feeds = false; });
  assert.deepEqual(w.pushes, []);
  assert.equal(new Set(w.env.DB.rows("SELECT id FROM ops_notices WHERE receiver = 'main'").map((r) => r.id)).size, 24, "a new number each time");
  w.z.main.env.PUSH_ENABLED = "1";
  await w.run(20);
  assert.equal(w.said().length, 1);
  assert.match(w.said()[0][1], /^a00: the news feed has never answered\na99: no news feed for 65 minutes$/);
});

test("check: an answer that gets lost is asked for again under the same number, and the phone gets one push", async () => {
  const w = await world({ copies: ["a00"] });
  w.z.a00.feeds = false; w.z.main.loses = 1;
  await w.run(5);
  const sent = w.calls.filter(([, n]) => n === "alert").map(([, , a]) => a.id);
  assert.deepEqual([sent.length, new Set(sent).size, w.pushes.length], [2, 1, 1]);
  assert.equal(w.env.DB.rows("SELECT result FROM ops_notices ORDER BY id DESC LIMIT 1")[0].result, "sent");
  // Lost twice: not known to be sent, so it is said again under a new number.
  const x = await world({ copies: ["a00"] });
  x.z.a00.feeds = false; x.z.main.loses = 2;
  await x.run(10);
  assert.equal(x.pushes.length, 2);
});

test("check: each Zenith has its switch. No row is dry: the state is kept and logged, nothing is sent; off forgets; on tells what is open", async () => {
  const w = await world({ modes: { a99: "off" } });
  w.z.a00.feeds = w.z.a99.feeds = false;
  for (const t of ["a00", "a99"]) await w.waiting(t);
  await w.run(30);
  const seen = () => w.env.DB.rows("SELECT target, list, since FROM ops_waits").map((r) => ({ ...r }));
  assert.deepEqual(seen(), [{ target: "a00", list: "coverage", since: START }]);
  assert.deepEqual([alarms(w), w.calls.filter(([, n]) => n === "alert").length], [["a00 feed_stale owner"], 0]);
  assert.deepEqual(w.last.out, { asked: 3, answered: 3, open: { a00: { feed_stale: null } }, notices: {} });
  w.env.DB.exec("INSERT INTO ops_targets VALUES ('a00', 'on')");
  await w.run(10);
  assert.deepEqual(w.said().map(([, b]) => b), ["a00: the news feed has never answered"]);
  w.env.DB.exec("UPDATE ops_targets SET mode = 'off'");
  await w.run(20);
  assert.deepEqual(seen(), []);
  assert.deepEqual([alarms(w), w.said().length, w.env.DB.rows("SELECT * FROM ops_alarms WHERE target <> 'main'").length], [[], 1, 0]);
  assert.ok(w.calls.filter(([t, n]) => t === "main" && n === "health").length === 12, "the owner's Zenith is asked every time");
});

test("check: with its own database broken nobody is asked, so the owner's watchdog alarms; a remade database starts above its old numbers", async () => {
  const w = await world({ copies: [] });
  await w.run(10);
  const calls = w.calls.length;
  await assert.rejects(check({ ...w.env, DB: { prepare: () => ({}), batch: async () => { throw new Error("made-up"); } } }, { now: w.now }));
  assert.equal(w.calls.length, calls);
  const { sent } = await caught(() => opsWatchdog(w.z.main.env, { now: w.now + 30 * MIN }));
  assert.equal(sent.length, 1);
  const first = opsDb().rows("SELECT MAX(id) AS id FROM ops_notices")[0].id;
  assert.ok(Math.abs(first - Date.now() / MIN) < 5);
});

test("zenith-ops: it keeps and logs counts and fixed words only, answers 404 to everyone, and its targets are its bindings", async () => {
  const w = await world({ push: { main: true, a00: true } });
  await addItem(w.z.a00.env.DB, { ticker: T, title: "mkword", nm_first_seen: iso(w.now), ingested_at: iso(w.now) });
  await w.run(90);
  const tables = ["ops_targets", "ops_alarms", "ops_waits", "ops_notices"].map((t) => JSON.stringify(w.env.DB.rows(`SELECT * FROM ${t}`))).join();
  assert.ok(w.pushes.length >= 2);
  assert.ok(!`${tables}${w.last.lines.join()}${JSON.stringify(w.pushes)}`.includes("mkword"));
  assert.match(w.last.lines[0], /^ops check \{"asked":3,"answered":3,"open":\{"a00":\{"grading_stalled":1\}\},"notices":\{\}\}$/);
  assert.equal((await ops.fetch(new Request("https://ops.example.com/"))).status, 404);
  const ctx = ctxOf(), { lines } = await caught(async () => { ops.scheduled({}, w.env, ctx); await ctx.settled(); });
  assert.equal(lines.length, 1);
  assert.deepEqual(targetsOf({ DB: 1, Z_A99: {}, Z_MAIN: {}, Z_A00: {}, TOKEN_A00: "t", Z_OTHER: {} }).map((t) => [t.target, t.copy, t.token]), [["main", null, undefined], ["a00", "a00", "t"], ["a99", "a99", undefined]]);
  for (const f of ["main.js", "check.js", "rules.js"]) assert.doesNotMatch(readFileSync(new URL(`../ops/src/${f}`, import.meta.url), "utf8"), /cloudflare:workers|discord|\bfetch\(/i, f);
});

// --- Earnings ----------------------------------------------------------------------------------------------------------
// What a Zenith's transcript reader keeps about itself: "desk" in the owner's, "reader" in a copy.
const keeps = (w, target, key, value) => w.z[target].env.DB.db.prepare("INSERT INTO earnings_state (key, value) VALUES (?1, ?2) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(key, JSON.stringify(value));
const drops = (w, target, key) => w.z[target].env.DB.exec(`DELETE FROM earnings_state WHERE key = '${key}'`);
async function earningsWorld(over = {}) {
  const w = await world(over);
  for (const z of Object.values(w.z)) z.env.EARNINGS = "detect";
  return w;
}
const refused = (w, target, why) => keeps(w, target, "reader", { why, since: iso(START), at: iso(w.now) });
const STUCK_5 = "Your Zenith: transcript reading is stuck for 6 hours: the analysts' reader hears nothing from your Zenith";

test("check: the owner's Zenith without its line to the shared reader for 7 hours is one alarm after 6, however many copies report it, and one end", async () => {
  const w = await earningsWorld({ push: { main: true, a00: true, a99: true } });
  await w.run(9 * 60, (m) => { for (const t of ["a00", "a99"]) (m < 8 * 60 ? refused(w, t, "no_owner") : drops(w, t, "reader")); });
  assert.deepEqual(w.said(), [[365, STUCK_5], [425, STUCK_5.replace("is stuck for 6", "is still stuck for 7")], [485, "Your Zenith: transcript reading is no longer stuck"]]);
  assert.deepEqual([w.said("a00"), w.said("a99")], [[], []], "no analyst is told");
  assert.deepEqual(w.env.DB.rows("SELECT target, reader FROM ops_alarms WHERE kind = 'reader_stuck'").map((r) => ({ ...r })), [{ target: "main", reader: "owner" }]);
});

test("check: a reader stopped by hand with a transcript due in one copy is told after 6 hours; with earnings off it is not", async () => {
  for (const on of [true, false]) {
    const w = await earningsWorld();
    if (!on) for (const z of Object.values(w.z)) z.env.EARNINGS = "off";
    await w.run(380, () => refused(w, "a00", "stopped"));
    assert.deepEqual(w.said(), on ? [[365, "Your Zenith: transcript reading is stuck for 6 hours: the analysts' reader is stopped by hand"]] : []);
  }
});

test("check: a terms pause is told at once, and stays the one alarm when copies report too; switched off it ends", async () => {
  const w = await earningsWorld();
  keeps(w, "main", "desk", { own: { since: iso(START + 10 * MIN), until: "9999-12-31T00:00:00Z", reason: "terms_changed" } });
  await w.run(60, () => refused(w, "a00", "no_owner"));
  assert.deepEqual(w.said(), [[0, "Your Zenith: transcript reading is stuck: the site's terms page changed and nobody has read it yet"]]);
  assert.deepEqual(w.last.out.open, { main: { reader_stuck: 1 } });
  w.z.main.env.EARNINGS = "off";
  await w.run(10);
  assert.equal(w.said().at(-1)[1], "Your Zenith: transcript reading is no longer stuck");
});

test("check: whoever told of the stuck reader stops answering: the alarm does not end for that; a silent owner's Zenith does not hide it", async () => {
  const w = await earningsWorld();
  await w.run(370, () => refused(w, "a00", "no_owner"));
  w.z.a00.answers = false;
  await w.run(30);
  assert.deepEqual(alarms(w), ["a00 no_answer owner", "main reader_stuck owner"]);
  drops(w, "a00", "reader"); w.z.a00.answers = true;
  await w.run(10);
  assert.deepEqual(alarms(w), []);
  const x = await earningsWorld();
  x.env.Z_MAIN.health = async () => null;
  await x.run(370, () => refused(x, "a99", "no_owner"));
  assert.ok(x.said().some(([m, b]) => m === 365 && b === STUCK_5), JSON.stringify(x.said()));
});

test("check: a copy that is not \"on\" is logged when it reports the stuck reader and opens nothing; the owner's switch decides what is told", async () => {
  const w = await earningsWorld({ modes: { main: "on", a99: "on" } });
  await w.run(370, () => refused(w, "a00", "stopped"));
  assert.deepEqual([w.said(), alarms(w), w.last.out.open], [[], [], { a00: { reader_stuck: 6 } }]);
  const x = await earningsWorld({ modes: { a00: "on" } });
  await x.run(370, () => refused(x, "a00", "stopped"));
  assert.deepEqual([x.said(), alarms(x)], [[], ["main reader_stuck owner"]]);
});

test("check: a card that waits 12 hours with its text ready is told of the Zenith it is in, the owner's too", async () => {
  const w = await earningsWorld({ push: { main: true, a00: true } });
  for (const t of ["main", "a00"]) {
    const { DB } = w.z[t].env;
    w.z[t].env.EARNINGS = "summarize";
    insertRow(DB, "earnings_watch", rows.watch());
    insertRow(DB, "earnings_events", rows.event({ release_at: iso(START - HOUR), release_text_at: iso(START) }));
    insertRow(DB, "earnings_texts", rows.text({ fetched_at: iso(START) }));
  }
  await w.run(13 * 60, (m) => { if (m === 750) insertRow(w.z.a00.env.DB, "earnings_summaries", rows.summary({ submitted_at: iso(w.now) })); });
  const late = "1 earnings card not written for 12 hours, the text is ready";
  assert.deepEqual(w.said(), [[725, `Your Zenith: ${late}\na00: ${late}`], [755, "a00: no earnings card is late now"]]);
  assert.deepEqual(w.said("a00"), []);
});

test("check: Zeniths of an older version beside new ones: each answer counts, and nothing opens", async () => {
  const w = await earningsWorld();
  for (const key of ["Z_MAIN", "Z_A00"]) {
    const real = w.env[key].health;
    w.env[key].health = async (args) => { const { earnings, ...old } = await real(args); assert.notEqual(earnings, undefined); return old; };
  }
  await w.run(60);
  assert.deepEqual([w.last.out.answered, w.last.out.open, w.said()], [3, {}, []]);
});
