// What every Zenith gives the alarm checker (ops-health.js, ops-alert.js, ops-entry.js) and what it keeps for it: counts and
// times to the right caller only, a heartbeat for each cron, words on the phone, and nothing at all while OPS_TOKEN is unset.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { hookJsonImports, zenithDb, newsDb, FakeD1 } from "./helpers/worker-env.js";
import { hookCloudflareWorkers } from "./helpers/cloudflare-workers.js";
import { copyDbs, sealRow } from "./helpers/copy-dbs.js";
import { addItem, addGrade } from "./helpers/d1.js";
import { spyDb, newDb, sessionEnv, sessionCookie, pfetch, ORIGIN } from "./helpers/portal.js";
import { loadWorker } from "./helpers/worker.js";
import { caught, ctxOf, phone, vapidKeys } from "./helpers/isolation.js";
import { TESTCO_TRANSCRIPT, insertRow, rows } from "./helpers/earnings-fixtures.js";

hookJsonImports();
hookCloudflareWorkers();
const H = await import("../worker/src/ops-health.js");
const A = await import("../worker/src/ops-alert.js");
const { OpsEntry } = await import("../worker/src/ops-entry.js");
const { pushTick, SQL: PUSH_SQL } = await import("../worker/src/push.js");
const { PAYLOAD_MAX_BYTES } = await import("../worker/src/push-rules.js");
const { pushTopic } = await import("../worker/src/webpush.js");
const { makeGuard } = await import("../worker/src/copy-guard.js");
const worker = (await import("../worker/src/index.js")).default;
const { goodAnswer, CRONS, KINDS } = await import("../ops/src/rules.js");
const { default: COVERED } = await import("../worker/src/covered.json", { with: { type: "json" } });

const MIN = 60_000, HOUR = 60 * MIN;
const NOW = Date.parse("2026-12-15T15:00:00.000Z");
const iso = (ms) => new Date(ms).toISOString();
const T = COVERED.tickers[0];
const TOKEN = "made-up-ops-token".padEnd(43, "0");
const MAIN = { client: "zenith-ops" }, COPY = { client: "zenith-ops", copy: "a00" };
const KEYS = await vapidKeys();
const copyGuard = () => makeGuard("a00").copyGuard;
const ownerEnv = (over = {}) => ({ DB: zenithDb(), NEWS: ownerNews(), OPS_TOKEN: TOKEN, ...over });
const copyEnv = (over = {}) => ({ ...copyDbs("a00"), COPY_ID: "a00", OPS_TOKEN: TOKEN, ...over });
function ownerNews() {
  const db = newsDb();
  db.exec("CREATE TABLE source_state (key TEXT PRIMARY KEY, last_polled TEXT, last_ok TEXT, last_attempt TEXT, next_poll_at TEXT, fail_count INTEGER NOT NULL DEFAULT 0, last_error TEXT)");
  return db;
}
const owner = (env, args = { token: TOKEN }, now = NOW) => H.opsHealth(env, MAIN, args, { now });
const copy = (env, args = { token: TOKEN }, now = NOW) => H.opsHealth(env, COPY, args, { now, guard: copyGuard() });
// A person's phone, as /p/api/push/subscribe stores it.
async function addPhone(env, name = "one") {
  const p = await phone(name);
  env.DB.db.prepare("INSERT INTO push_subs (actor, endpoint, p256dh, auth, platform, created_at) VALUES ('owner', ?, ?, ?, 'google', '2026-01-01T00:00:00.000Z')").run(p.endpoint, p.keys.p256dh, p.keys.auth);
  return p;
}
const line = (over = {}) => ({ copy: null, kind: "grading_stalled", state: "open", n: 12, minutes: 63, ...over });
const rowsOf = (env, sql) => env.DB.db.prepare(sql).all().map((r) => ({ ...r }));

test("health: only the named caller with the token and its own copy gets an answer; anyone else null, and a wrong one writes nothing", async () => {
  const good = ownerEnv(), mine = copyEnv();
  assert.ok(goodAnswer(await owner(good), null) && goodAnswer(await copy(mine), "a00"));
  const no = async (env, props, args, guard) => {
    const spy = { ...env, DB: spyDb(env.DB), NEWS: spyDb(env.NEWS) };
    assert.equal(await H.opsHealth(spy, props, args, { now: NOW, ...(guard ? { guard } : {}) }), null);
    assert.equal(await A.opsAlert(spy, props, { ...args, id: 1, lines: [line()] }, { now: NOW, ...(guard ? { guard } : {}) }), null);
    assert.deepEqual([...spy.DB.seen, ...spy.NEWS.seen].filter((s) => /meta|runs|grades|source_state|push_/.test(s)), [], "nothing was read or written");
  };
  for (const token of [undefined, null, "", `${TOKEN}x`, 5, {}, [TOKEN]]) { await no(good, MAIN, { token }); await no(mine, COPY, { token }, copyGuard()); }
  await no(good, MAIN, undefined);
  for (const props of [undefined, null, {}, { client: "zenith-gate" }, { client: "zenith-ops", copy: "a00" }]) await no(good, props, { token: TOKEN });
  for (const props of [undefined, MAIN, { client: "zenith-ops", copy: "a99" }, { copy: "a00" }]) await no(mine, props, { token: TOKEN }, copyGuard());
  for (const unset of [undefined, "", 7]) await no({ ...good, OPS_TOKEN: unset }, MAIN, { token: "" });
  // The copy guard refuses: another copy's database, and a copy's build without its id.
  await no({ ...mine, DB: copyDbs("a99").DB }, COPY, { token: TOKEN }, copyGuard());
  const sealed = ownerEnv(); sealRow(sealed.DB, "a00", "core");
  await no(sealed, MAIN, { token: TOKEN }, makeGuard(null).copyGuard);
});

test("health: waiting counts from the queue, both lists, never held or another copy's ticker; the newest grade and run of either list", async () => {
  const env = ownerEnv();
  const at = (min) => iso(NOW - min * MIN);
  const none = { waiting: 0, oldest_at: null, graded_at: null };
  assert.deepEqual((await owner(env)).grading, { coverage: none, aux: none, run_at: null });
  // First seen two weeks ago, queued 20 minutes ago: the clock says 20 minutes.
  await addItem(env.DB, { ticker: T, nm_first_seen: at(14 * 24 * 60), ingested_at: at(20) });
  const released = await addItem(env.DB, { ticker: T, ingested_at: at(500) });
  env.DB.db.prepare("UPDATE items SET released_at = ? WHERE id = ?").run(at(30), released);
  const held = await addItem(env.DB, { ticker: T, ingested_at: at(900) });
  env.DB.db.prepare("UPDATE items SET state = 'skipped', skip_reason = 'syn_held' WHERE id = ?").run(held);
  await addItem(env.DB, { ticker: "TST", ingested_at: at(900) });
  const coverage = { waiting: 2, oldest_at: at(30), graded_at: null };
  assert.deepEqual((await owner(env)).grading, { coverage, aux: none, run_at: null });
  env.DB.db.prepare("INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, nm_first_seen, ingested_at, state) VALUES (1, 'src', 'syn', 'Synthetic', 'public', 'https://example.com/a', 'T', ?, ?, 'pending')").run(at(40), at(40));
  const aux = { waiting: 1, oldest_at: at(40), graded_at: null };
  assert.deepEqual((await owner(env)).grading, { coverage, aux, run_at: null });
  const done = await addItem(env.DB, { ticker: T, ingested_at: at(600) });
  await addGrade(env.DB, done, { graded_at: at(90) });
  for (const [id, min] of [["r1", 300], ["r2", 8]]) env.DB.db.prepare("INSERT INTO runs (id, started_at, last_seen_at) VALUES (?, ?, ?)").run(id, at(min + 5), at(min));
  assert.deepEqual((await owner(env)).grading, { coverage: { ...coverage, graded_at: at(90) }, aux, run_at: at(8) });
});

// What the claims hold back on purpose is not waiting, and neither is what they give up; what they handed out still is.
const addAux = (env, over = {}) => {
  const r = { nm_rowid: 9000 + env.DB.rows("SELECT COUNT(*) AS n FROM aux_items")[0].n, source_key: "src", entity_key: "syn", entity_name: "Synthetic", status: "public", title: "T", state: "pending", ...over };
  r.url ??= `https://example.com/aux/${r.nm_rowid}`;
  const cols = Object.keys(r);
  return Number(env.DB.db.prepare(`INSERT INTO aux_items (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`).run(...Object.values(r)).lastInsertRowid);
};
const set = (env, table, id, over) => env.DB.db.prepare(`UPDATE ${table} SET ${Object.keys(over).map((c) => `${c} = ?`).join(", ")} WHERE id = ?`).run(...Object.values(over), id);

test("health: a row the gate holds is not waiting, in either list, and its age is not the oldest", async () => {
  const env = ownerEnv(), at = (min) => iso(NOW - min * MIN);
  for (const [min, over] of [[900, { admit: "held" }], [20, {}]]) {
    set(env, "items", await addItem(env.DB, { ticker: T, nm_first_seen: at(min), ingested_at: at(min) }), { attempts: 0, ...over });
    addAux(env, { nm_first_seen: at(min), ingested_at: at(min), ...over });
  }
  const one = { waiting: 1, oldest_at: at(20), graded_at: null };
  assert.deepEqual((await owner(env)).grading, { coverage: one, aux: one, run_at: null });
  for (const t of ["items", "aux_items"]) env.DB.exec(`UPDATE ${t} SET released_at = '${at(10)}' WHERE admit = 'held'`);
  const two = { ...one, waiting: 2 };
  assert.deepEqual((await owner(env)).grading, { coverage: two, aux: two, run_at: null }, "released: it waits from then");
});

test("health: waiting is what a real claim hands out, before and after each hold, and what a run has out; a row out of attempts waits until a claim gives it up", async () => {
  // Every hold in its own database, asked just inside it and just after it, at the real time, as the claim route reads its own clock.
  const now = Date.now(), at = (min) => iso(now - min * MIN), H_AUX = { AUX_TEXT_SHOW: "1", AUX_TEXT_PER_TICK: "2" };
  const waits = async (env, list) => (await owner(env, { token: TOKEN }, Date.now())).grading[list].waiting;
  const claim = async (env, list) => (await (await worker.fetch(new Request(`https://zenith.example.com/v1/${list === "aux" ? "aux" : "queue"}/claim`, { method: "POST",
    headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" }, body: "{}" }), env, ctxOf())).json()).items.length;
  const bill = (env, min, over = {}) => addItem(env.DB, { ticker: T, source_key: "drv_govinfo_defense_bills", nm_first_seen: at(min), ingested_at: at(min) }).then((id) => (Object.keys(over).length && set(env, "items", id, over), id));
  const auxRow = (over) => async (env, min) => addAux(env, { nm_first_seen: at(min), ingested_at: at(min), ...over });
  const cases = [
    ["coverage", {}, bill, 90],
    ["aux", {}, auxRow({ source_key: "wargov_contracts" }), 180],
    ["aux", H_AUX, auxRow({}), 45],
    ["aux", { ROUTE_NAMED: "on" }, async (env, min) => { // its Coverage copy is not read yet
      const id = await addItem(env.DB, { ticker: T, nm_first_seen: at(min), ingested_at: at(min), state: "skipped", skip_reason: "not_named" });
      const { nm_rowid } = env.DB.rows(`SELECT nm_rowid FROM items WHERE id = ${id}`)[0];
      return addAux(env, { nm_rowid, coverage_subject: 1, affects: T, nm_first_seen: at(min), ingested_at: at(min) });
    }, 45],
  ];
  for (const [list, over, add, hold] of cases) for (const [min, n] of [[hold - 1, 0], [hold + 1, 1]]) {
    const env = ownerEnv({ GRADER_TOKEN: TOKEN, ...over }), name = `${list} ${JSON.stringify(over)} ${min}`;
    await add(env, min);
    assert.equal(await waits(env, list), n, name);
    assert.equal(await claim(env, list), n, `${name}: the claim`);
    assert.equal(await waits(env, list), n, `${name}: handed out and not graded is still waiting`);
    if (!n) continue;
    const t = list === "aux" ? "aux_items" : "items";
    env.DB.exec(`UPDATE ${t} SET claimed_until = '${at(1)}' WHERE state = 'claimed'`);
    assert.equal(await waits(env, list), 1, `${name}: its lease ran out`);
    env.DB.exec(`UPDATE ${t} SET attempts = 4 WHERE state = 'claimed'`);
    assert.equal(await waits(env, list), 1, `${name}: out of attempts and not given up yet`);
    assert.equal(await claim(env, list), 0, name);
    assert.equal(await waits(env, list), 0, `${name}: that claim gave it up`);
  }
  // A hold is off while its switch is: the row waits at once.
  for (const [, , add] of cases.slice(2)) { const env = ownerEnv(); await add(env, 1); assert.equal(await waits(env, "aux"), 1); }
  // The bill's lines are read, so its hold ends early.
  const env = ownerEnv(); await bill(env, 5, { bill_lines: '{"status":"ok"}' });
  assert.equal(await waits(env, "coverage"), 1);
});

test("health, a copy: a covered source is late after 30 minutes, SEC after 135; a paused one and other lanes never; one never polled counts from when it was followed", async () => {
  const env = copyEnv();
  let n = 0;
  const put = (lane, okMin, { status = "active", since = 10_000 } = {}) => {
    const key = `src_made_up_${++n}`;
    env.NEWS.db.prepare("INSERT INTO mirror_sources (source_key, position, lane, status, start_at, subscribed_at) VALUES (?, 0, ?, ?, '2026-01-01', ?)").run(key, lane, status, iso(NOW - since * MIN));
    if (okMin !== null) env.NEWS.db.prepare("INSERT INTO source_state (key, last_ok) VALUES (?, ?)").run(key, iso(NOW - okMin * MIN));
  };
  const sources = async () => (await copy(env)).sources;
  put("covered_release", 30); put("covered_wire", 30); put("covered_sec", 135); put("covered_wire", null, { since: 30 }); put("covered_release", 29, { status: "trial" });
  assert.deepEqual(await sources(), { followed: 5, late: 0 });
  put("covered_release", 31); put("covered_wire", 31, { status: "trial" }); put("covered_sec", 136); put("covered_wire", null, { since: 31 });
  assert.deepEqual(await sources(), { followed: 9, late: 4 });
  put("covered_wire", 9000, { status: "paused" }); put("program", 9000); put("aux_public", null);
  assert.deepEqual(await sources(), { followed: 9, late: 4 });
  assert.deepEqual((await copy(env)).feed, { ok_at: null, unknown: 0 });
  env.NEWS.exec(`INSERT INTO mirror_meta (key, value) VALUES ('feed_last_ok_at', '${iso(NOW - MIN)}'), ('sources_unknown', '2'), ('feed_last_error', 'made up')`);
  assert.deepEqual((await copy(env)).feed, { ok_at: iso(NOW - MIN), unknown: 2 });
});

test("health, the main Zenith: a covered source is late 15 minutes past its next poll, or failing without a good poll for 2 hours; it stamps when it was asked", async () => {
  const env = ownerEnv(), keys = Object.keys(COVERED.sources);
  const put = (key, { next = -5, ok = 1, fails = 0 } = {}) => env.NEWS.db.prepare("INSERT INTO source_state (key, last_ok, next_poll_at, fail_count, last_error) VALUES (?, ?, ?, ?, 'made up')").run(key, ok === null ? null : iso(NOW - ok * MIN), iso(NOW - next * MIN), fails);
  put(keys[0], { next: 15 }); put(keys[1], { fails: 3, ok: 120 }); put(keys[2], { ok: 999 }); put("syn_other_company", { next: 500, fails: 9, ok: null });
  assert.deepEqual((await owner(env)).sources, { followed: keys.length, late: 0 });
  put(keys[3], { next: 16 }); put(keys[4], { fails: 1, ok: 121 }); put(keys[5], { fails: 1, ok: null });
  const a = await owner(env);
  assert.deepEqual([a.sources, a.feed, a.copy], [{ followed: keys.length, late: 3 }, null, null]);
  assert.deepEqual(rowsOf(env, "SELECT * FROM meta WHERE key LIKE 'ops%'"), [{ key: "ops_seen_at", value: iso(NOW) }]);
  const mine = copyEnv(); await copy(mine);
  assert.deepEqual(rowsOf(mine, "SELECT * FROM meta WHERE key LIKE 'ops%'"), [], "a copy writes nothing");
});

// A word in every text column of every table that has any, so that one which leaks is seen.
function fill(db, word) {
  const skip = /^(copy_identity|meta|mirror_meta|d1_migrations|sqlite_)/;
  let filled = 0;
  for (const { name } of db.rows("SELECT name FROM sqlite_master WHERE type = 'table'").filter((t) => !skip.test(t.name))) {
    const cols = db.rows(`SELECT name, type, pk FROM pragma_table_info('${name}')`);
    const text = cols.filter((c) => /TEXT/i.test(c.type));
    if (!text.length) continue;
    const made = new Set(db.rows(`SELECT name FROM pragma_table_xinfo('${name}') WHERE hidden > 0`).map((c) => c.name));
    // CHECK lists and foreign keys are not this test's matter.
    db.exec("PRAGMA foreign_keys = OFF; PRAGMA ignore_check_constraints = ON");
    const use = cols.filter((c) => !made.has(c.name));
    db.db.prepare(`INSERT INTO "${name}" (${use.map((c) => `"${c.name}"`).join(", ")}) VALUES (${use.map(() => "?").join(", ")})`).run(...use.map((c) => (/TEXT/i.test(c.type) ? `${word} ${name}.${c.name}` : 1)));
    filled += text.length;
  }
  return filled;
}
test("health: a word in every text column of both databases shows in no answer and no log line", async () => {
  for (const [env, ask, id] of [[ownerEnv(), owner, null], [copyEnv(), copy, "a00"]]) {
    assert.ok(fill(env.DB, "mkword") > 200);
    assert.ok(fill(env.NEWS, "mkword") > 4);
    // The states are real ones, so that the rows are counted.
    for (const t of ["items", "aux_items"]) env.DB.exec(`UPDATE ${t} SET state = 'pending', skip_reason = NULL${t === "items" ? `, ticker = '${T}'` : ""}`);
    const { out, lines } = await caught(() => ask(env));
    const one = { waiting: 1, oldest_at: null, graded_at: null };
    assert.ok(!lines.join("\n").includes("mkword"));
    // The time columns hold the word too, and what is no time never leaves.
    assert.ok(!JSON.stringify(out).includes("mkword"), JSON.stringify(out));
    assert.deepEqual(out.grading, { coverage: one, aux: one, run_at: null });
    assert.ok(goodAnswer(out, id));
  }
  // Fixed columns only: no statement names one that holds words.
  for (const [k, sql] of Object.entries(H.HEALTH_SQL)) assert.doesNotMatch(sql, /\b(title|url|body|text|why|reason|note|headline|last_error|SELECT \*)\b/i, k);
});

test("the heartbeat: one row a cron, at most one write a minute, on a tick whose minute work is off too, and the first time kept; unset token: nothing", async () => {
  const worker = await loadWorker();
  const configs = ["wrangler.toml", "wrangler.copy.template.toml"].map((f) => [...readFileSync(new URL(`../worker/${f}`, import.meta.url), "utf8").match(/^crons = \[(.*)\]/m)[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]));
  for (const crons of configs) assert.deepEqual(crons.map(H.beatOf), ["tick", "am", "pm", "week"], "every cron that is configured has its own row");
  assert.deepEqual(Object.keys(CRONS).sort(), [...H.BEAT_NAMES].sort());
  assert.equal(H.beatOf("0 0 1 1 *"), null);
  const env = ownerEnv({ NEWS: ownerNews() });
  const tick = (cron) => caught(async () => { const ctx = ctxOf(); await worker.scheduled({ cron, scheduledTime: NOW + 3 * MIN }, env, ctx); await ctx.settled(); });
  const beats = () => Object.fromEntries(rowsOf(env, "SELECT key, value FROM meta WHERE key LIKE 'ops_beat:%' ORDER BY key").map((r) => [r.key.slice(9), r.value]));
  await tick("* * * * *");
  assert.deepEqual(Object.keys(beats()), ["since", "tick"], "MINUTE_TICK is off and the tick left its mark");
  // Written once a minute.
  const ctx = ctxOf(), was = beats();
  H.opsBeat(env, { cron: "* * * * *" }, ctx, Date.parse(was.tick)); await ctx.settled();
  assert.deepEqual(beats(), was);
  H.opsBeat(env, { cron: "* * * * *" }, ctx, Date.parse(was.tick) + MIN); await ctx.settled();
  H.opsBeat(env, { cron: "0 12,13 * * MON" }, ctx, Date.parse(was.tick) + MIN); await ctx.settled();
  assert.deepEqual([beats().since, beats().tick, Object.keys(beats())], [was.since, iso(Date.parse(was.tick) + MIN), ["since", "tick", "week"]]);
  assert.deepEqual((await owner(env, { token: TOKEN }, Date.parse(was.tick))).crons, { since: was.since, tick: beats().tick, am: null, pm: null, week: beats().week });
  // A database that fails never reaches the tick.
  const { lines } = await caught(async () => { const c = ctxOf(); H.opsBeat({ OPS_TOKEN: TOKEN, DB: { prepare() { throw new Error("made-up"); } } }, { cron: "* * * * *" }, c); await c.settled(); });
  assert.deepEqual(lines, ["ops beat failed Error"]);
  const spy = { DB: spyDb(zenithDb()) }, c2 = ctxOf();
  H.opsBeat(spy, { cron: "* * * * *" }, c2); await A.opsWatchdog(spy); await c2.settled();
  assert.deepEqual(spy.DB.seen, []);
});

// --- Alerts -----------------------------------------------------------------------------------------------------------
const pushEnv = (over = {}) => ownerEnv({ PUSH_ENABLED: "1", ...KEYS, ...over });
const alert = (env, id, lines, now = NOW) => caught(() => A.opsAlert(env, MAIN, { token: TOKEN, id, lines }, { now }));

test("alert: the words are written here, encrypted, and read by the phone; the same number twice is one row and one push", async () => {
  const env = pushEnv(), p = await addPhone(env);
  const lines = [line({ state: "cleared", kind: "feed_stale", copy: "a99", n: null, minutes: null }), line(), line({ copy: "a00", kind: "sources_late", state: "still", n: 1, minutes: null })];
  const { out, sent } = await alert(env, 71, lines);
  assert.deepEqual(out, { sent: true });
  assert.equal(sent.length, 1);
  assert.deepEqual(await p.read(sent[0].body), { v: 2, url: "/p/alerts", tag: "ops71", renotify: true, title: "Zenith needs a look",
    body: "Your Zenith: nothing graded for 63 minutes, 12 waiting\na00: still 1 covered source late\na99: news feed is back" });
  assert.deepEqual(rowsOf(env, "SELECT category, item_id, status FROM push_alerts"), [{ category: "ops_alarm", item_id: 71, status: "sent" }]);
  const again = await alert(env, 71, lines);
  assert.deepEqual([again.out, again.sent.length, rowsOf(env, "SELECT id FROM push_alerts").length], [{ sent: true, again: true }, 0, 1]);
});

test("alert: every kind and state has its words, they fit in one push however many there are, and the lists are the checker's", () => {
  assert.deepEqual(A.ALARM_KINDS, KINDS);
  for (const kind of A.ALARM_KINDS) for (const state of A.ALARM_STATES) for (const [n, minutes] of [[null, null], [1, 1], [400, 100_000]]) {
    const p = A.alarmPayload(1, [line({ kind, state, n, minutes })]);
    assert.doesNotMatch(JSON.stringify(p), /undefined|null|NaN/);
    assert.equal(p.title, state === "cleared" ? "Zenith: cleared" : "Zenith needs a look");
  }
  const many = Array.from({ length: 99 }, (_, i) => line({ copy: `a${String(i).padStart(2, "0")}` }));
  const p = A.alarmPayload(Number.MAX_SAFE_INTEGER, many);
  assert.ok(Buffer.byteLength(JSON.stringify(p)) <= PAYLOAD_MAX_BYTES);
  assert.match(p.body, /^a00: nothing graded for 63 minutes, 12 waiting\n[\s\S]*\nand \d+ more$/);
  assert.equal(p.body.split("\n").length - 1 + Number(/and (\d+) more/.exec(p.body)[1]), 99);
});

test("alert: push off and no phone each say so and write no row; switched on later, the next call arrives", async () => {
  const env = pushEnv({ PUSH_ENABLED: undefined });
  assert.deepEqual((await alert(env, 1, [line()])).out, { sent: false, why: "push_off" });
  env.PUSH_ENABLED = "1";
  assert.deepEqual((await alert(env, 2, [line()])).out, { sent: false, why: "no_device" });
  const p = await addPhone(env);
  env.DB.exec("INSERT INTO push_prefs (sub_id, category, enabled, updated_at) VALUES (1, 'ops_alarm', 0, 'x')");
  assert.deepEqual((await alert(env, 3, [line()])).out, { sent: false, why: "no_device" }, "the phone does not want them");
  env.DB.exec("UPDATE push_prefs SET enabled = 1");
  env.DB.exec("UPDATE push_subs SET revoked_at = 'x'");
  assert.deepEqual((await alert(env, 4, [line()])).out, { sent: false, why: "no_device" });
  assert.equal(rowsOf(env, "SELECT * FROM push_alerts").length, 0);
  env.DB.exec("UPDATE push_subs SET revoked_at = NULL");
  const { out, sent } = await alert(env, 5, [line()]);
  assert.deepEqual([out, (await p.read(sent[0].body)).title], [{ sent: true }, "Zenith needs a look"]);
});

test("alert: anything but codes and numbers is refused, whole", async () => {
  const env = pushEnv(); await addPhone(env);
  const bad = [[], "x", null, [null], [line({ kind: "lead" })], [line({ state: "new" })], [line({ copy: "main" })], [line({ n: "12" })], [line({ n: -1 })], [line({ minutes: 1.5 })], [line({ text: "Testco" })],
    [{ kind: "no_answer", state: "open" }], [line(), line({ copy: "Testco" })], Array.from({ length: A.LINES_MAX + 1 }, () => line())];
  for (const lines of bad) { const { out, sent } = await alert(env, 9, lines); assert.deepEqual([out, sent.length], [null, 0], JSON.stringify(lines)?.slice(0, 80)); }
  for (const id of [0, -1, 1.5, "7", null, undefined]) assert.equal((await alert(env, id, [line()])).out, null);
  assert.equal(rowsOf(env, "SELECT * FROM push_alerts").length, 0);
});

test("alert, an analyst's copy: only that its own grading stopped, with the step to take and no copy id", async () => {
  const env = copyEnv({ PUSH_ENABLED: "1", ...KEYS }), p = await addPhone(env);
  const ask = (lines, id = 5) => caught(() => A.opsAlert(env, COPY, { token: TOKEN, id, lines }, { now: NOW, guard: copyGuard() }));
  for (const lines of [[line({ copy: "a99" })], [line()], ...A.ALARM_KINDS.filter((k) => k !== "grading_stalled").map((kind) => [line({ copy: "a00", kind })]), [line({ copy: "a00" }), line({ copy: "a00" })]]) {
    assert.equal((await ask(lines)).out, null);
  }
  const { out, sent } = await ask([line({ copy: "a00" })]);
  assert.deepEqual(out, { sent: true });
  assert.deepEqual(await p.read(sent[0].body), { v: 2, url: "/p/alerts", tag: "ops5", renotify: true, title: "Your news is not being graded",
    body: "Nothing graded for 63 minutes. The owner has been told. Nothing for you to do." });
  const over = await ask([line({ copy: "a00", state: "cleared" })], 6);
  assert.equal((await p.read(over.sent[0].body)).title, "Your news is no longer stuck");
});

test("sending: the owner's cron dead for a day and the alarm still goes out; other waiting alerts are left for the cron", async () => {
  const env = pushEnv(); await addPhone(env);
  env.DB.exec(`INSERT INTO meta (key, value) VALUES ('push_seen_at', '${iso(NOW - 24 * HOUR)}')`);
  env.DB.db.prepare("INSERT INTO push_alerts (category, item_id, status, payload, next_at, created_at) VALUES ('coverage_latest', 1, 'pending', '{}', ?, ?)").run(iso(NOW - MIN), iso(NOW - MIN));
  assert.equal((await alert(env, 8, [line()])).sent.length, 1);
  assert.deepEqual(rowsOf(env, "SELECT category, status FROM push_alerts ORDER BY id"), [{ category: "coverage_latest", status: "pending" }, { category: "ops_alarm", status: "sent" }]);
  assert.equal(rowsOf(env, "SELECT value FROM meta WHERE key = 'push_seen_at'")[0].value, iso(NOW - 24 * HOUR), "the tick's own cursor is untouched");
});

test("sending: a tick's sweep that meets the row first sends it, to every phone that wants it, and a failed try is tried again", async () => {
  for (const scope of ["all", "ops"]) {
    const env = pushEnv(), one = await addPhone(env, "one"); await addPhone(env, "two");
    env.DB.exec("INSERT INTO push_prefs (sub_id, category, enabled, updated_at) VALUES (2, 'ops_alarm', 0, 'x')");
    const feeds = Object.fromEntries(["coverage", "aux"].map((p) => [p, async () => new Response('{"items":[]}')]));
    await pushTick(env, { feeds }, { now: NOW - 5 * MIN, fetchImpl: null }); // a first run sets the tick's cursors
    env.DB.db.prepare(A.ALERT_SQL.add).run(3, JSON.stringify(A.alarmPayload(3, [line()])), iso(NOW - MIN));
    let status = 500;
    const calls = [];
    const fetchImpl = async (url, init) => { calls.push({ url, body: init.body, topic: new Headers(init.headers).get("topic") }); return new Response(null, { status }); };
    const go = (now) => caught(() => pushTick(env, { feeds }, { now, scope, fetchImpl }));
    await go(NOW);
    assert.deepEqual([calls.length, calls[0].topic, rowsOf(env, "SELECT status FROM push_alerts")[0].status], [1, pushTopic("ops3"), "partial"], scope);
    status = 201;
    await go(NOW + 2 * MIN);
    assert.deepEqual([calls.length, rowsOf(env, "SELECT status FROM push_alerts")[0].status], [2, "sent"], scope);
    assert.equal((await one.read(calls[1].body)).tag, "ops3");
  }
  assert.match(zenithDb().rows(`EXPLAIN QUERY PLAN ${PUSH_SQL.dueOps}`, "x", "x").map((r) => r.detail).join(), /push_alerts_due/);
});

test("the watchdog: 20 minutes without a call is one alarm in a half day; never called, a copy or an unset token is none", async () => {
  const env = pushEnv(), p = await addPhone(env);
  const bark = (now, e = env) => caught(() => A.opsWatchdog(e, { now }));
  assert.equal((await bark(NOW)).sent.length, 0, "never called");
  await owner(env);
  assert.equal((await bark(NOW + 20 * MIN)).sent.length, 0);
  const first = await bark(NOW + 21 * MIN);
  assert.deepEqual([first.sent.length, (await p.read(first.sent[0].body)).body], [1, "The alarm checker has been silent for 21 minutes, so no other alarm can reach you."]);
  for (let m = 26; m < 9 * 60; m += 5) assert.equal((await bark(NOW + m * MIN)).sent.length, 0, String(m));
  assert.equal((await bark(NOW + 10 * HOUR)).sent.length, 1, "the next half day");
  assert.ok(rowsOf(env, "SELECT item_id FROM push_alerts").every((r) => r.item_id < 0), "never a notice's number");
  const was = rowsOf(env, "SELECT * FROM push_alerts").length;
  await owner(env, { token: TOKEN }, NOW + 25 * HOUR);
  await bark(NOW + 25 * HOUR); await bark(NOW + 40 * HOUR, { ...env, COPY_ID: "a00" }); await bark(NOW + 40 * HOUR, { ...env, OPS_TOKEN: undefined });
  assert.equal(rowsOf(env, "SELECT * FROM push_alerts").length, was);
});

test("the entrypoint: both calls behind the binding's own props; no fetch handler; only main.js exports it", async () => {
  const env = ownerEnv(), entry = (props) => new OpsEntry({ props }, env);
  const out = await caught(async () => [await entry(MAIN).health({ token: TOKEN }), await entry({}).health({ token: TOKEN }), await entry(undefined).alert({ token: TOKEN, id: 1, lines: [line()] }), await entry(MAIN).alert({ token: TOKEN, id: 1, lines: [line()] })]);
  assert.ok(goodAnswer(out.out[0], null));
  assert.deepEqual(out.out.slice(1), [null, null, { sent: false, why: "push_off" }]);
  assert.deepEqual(Object.getOwnPropertyNames(OpsEntry.prototype).sort(), ["alert", "constructor", "health"]);
  assert.equal((await import("../worker/src/main.js")).OpsEntry, OpsEntry);
});

// --- Unset, every Zenith is what it was -------------------------------------------------------------------------------------
const once = (code, from) => { assert.equal(code.split(from).length, 2, from); return code.replace(from, ""); };
test("OPS_TOKEN unset: the ticks send the same statements and log lines as without the two calls, and GET /v1/ops the same statements and bytes", async () => {
  const trail = async (worker) => {
    const DB = spyDb(zenithDb()), NEWS = spyDb(ownerNews());
    DB.exec("INSERT INTO meta (key, value) VALUES ('nm_cursor', '0'), ('aux_nm_cursor', '0'), ('aux_cs_cursor', 'done'), ('aux_rv_cursor', 'done')");
    const env = { DB, NEWS, MINUTE_TICK: "on", ADMIN_TOKEN: TOKEN, PUSH_ENABLED: "1", ...KEYS }, labels = [];
    for (const [cron, at] of [["* * * * *", NOW], ["* * * * *", NOW + 3 * MIN], ["0 11,12 * * *", NOW], ["0 12,13 * * mon", NOW]]) {
      const ctx = ctxOf();
      labels.push((await caught(async () => { await worker.scheduled({ cron, scheduledTime: at }, env, ctx); await ctx.settled(); })).lines.map((l) => l.split(" {")[0]));
    }
    const { out } = await caught(async () => (await worker.fetch(new Request("https://zenith.example.com/v1/ops", { headers: { authorization: `Bearer ${TOKEN}` } }), env, ctxOf())).json());
    return { db: DB.seen, news: NEWS.seen, labels, ops: Object.keys(out).sort() };
  };
  const now = await trail(await loadWorker());
  const before = await trail(await loadWorker({ patch: (f, code) => (f !== "index.js" ? code : once(once(code, "opsBeat(env, event, ctx);"), "await opsWatchdog(env);")) }));
  assert.ok(now.db.length > 80);
  assert.deepEqual(now, before);
  assert.ok(!now.db.concat(now.news).some((s) => /ops_(beat|seen|alarm)/.test(s)));
});

test("OPS_TOKEN unset: /p/alerts and the choices know no Operations; set: one more choice, on by default and kept for each phone", async () => {
  const at = async (over) => {
    const env = sessionEnv({ DB: newDb(), PUSH_ENABLED: "1", ...KEYS, ...over }), cookie = await sessionCookie(env, Date.now());
    const p = await phone("page");
    const call = async (path, body) => {
      const r = (await caught(() => pfetch(worker, env, path, { cookie, ...(body ? { method: "POST", origin: ORIGIN, json: body } : {}) }))).out;
      return { status: r.status, text: r.text };
    };
    const page = (await call("/p/alerts")).text;
    const sub = JSON.parse((await call("/p/api/push/subscribe", { endpoint: p.endpoint, keys: p.keys })).text);
    const set = await call("/p/api/push/prefs", { endpoint: p.endpoint, prefs: { ops_alarm: false } });
    return { env, page, sub, set, state: JSON.parse((await call("/p/api/push/state", { endpoint: p.endpoint })).text) };
  };
  const off = await at({}), on = await at({ OPS_TOKEN: TOKEN });
  const four = ["coverage_foryou", "coverage_latest", "aux_foryou", "aux_latest", "show_score"];
  assert.ok(off.page.includes("Lock screen") && !/Operations|ops_alarm/.test(off.page));
  assert.deepEqual(Object.keys(off.sub.prefs), four);
  assert.deepEqual([off.set.status, JSON.parse(off.set.text)], [400, { error: `unknown choice: use ${four.join(", ")}` }]);
  assert.equal(rowsOf(off.env, "SELECT * FROM push_prefs").length, 5);
  assert.match(on.page, /<h2>Operations<\/h2><ul class="al-list"><li><label class="al-row"><input type="checkbox" data-pref="ops_alarm" checked disabled>/);
  assert.deepEqual(on.sub.prefs, { ...off.sub.prefs, ops_alarm: true });
  assert.deepEqual([on.set.status, on.state.prefs.ops_alarm], [200, false]);
  // Apart from that one block the page is the same.
  const same = (t) => t.replace(/\n<h2>Operations<\/h2>.*?<\/ul>/, "").replace(/,&quot;ops_alarm&quot;:true/, "").replace(/nonce[-=]["']?[\w+/=-]+/g, "").replace(/\d\d:\d\d/g, "");
  assert.equal(same(on.page), same(off.page));
  const copyPage = await at({ OPS_TOKEN: TOKEN, COPY_ID: "a00" });
  assert.ok(copyPage.page.includes("News is waiting and nothing has been graded for over an hour."));
});

test("health, a copy on hold: no source is late while the feed says to wait, in the same shape; left on past its hour it is a silent feed and nothing else", async () => {
  const { judge } = await import("../ops/src/rules.js");
  const env = copyEnv(), set = (key, min) => env.NEWS.db.prepare("INSERT INTO mirror_meta (key, value) VALUES (?1, ?2) ON CONFLICT (key) DO UPDATE SET value = ?2").run(key, iso(NOW - min * MIN));
  env.NEWS.exec(`INSERT INTO mirror_sources (source_key, position, lane, status, start_at, subscribed_at) VALUES ('src_made_up', 0, 'covered_wire', 'active', '2026-01-01', '2026-01-01')`);
  env.NEWS.exec(`INSERT INTO source_state (key, last_ok) VALUES ('src_made_up', '${iso(NOW - 45 * MIN)}')`);
  env.DB.exec(`INSERT INTO meta (key, value) VALUES ('ops_beat:since', '${iso(NOW - 2 * HOUR)}'), ('ops_beat:tick', '${iso(NOW)}')`);
  const wrong = async () => { const a = await copy(env); assert.ok(goodAnswer(a, "a00")); const j = judge(a, NOW); return Object.keys(j).filter((k) => j[k]); };
  set("feed_last_ok_at", 1);
  assert.deepEqual(await wrong(), ["sources_late"]);
  set("feed_hold_since", 40);
  assert.deepEqual([await wrong(), (await copy(env)).sources], [[], { followed: 1, late: 0 }]);
  set("feed_hold_since", 64); set("feed_last_ok_at", 4);
  assert.deepEqual(await wrong(), []);
  set("feed_hold_since", 66); set("feed_last_ok_at", 6);
  assert.deepEqual(await wrong(), ["feed_stale"]);
});

// --- Earnings ---------------------------------------------------------------------------------------------------------------
const keeps = (env, key, value) => env.DB.db.prepare("INSERT INTO earnings_state (key, value) VALUES (?1, ?2) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(key, typeof value === "string" ? value : JSON.stringify(value));
const NONE = { stuck: null, cards: { late: 0, oldest_at: null } };

test("health, earnings: off it is null and reads no earnings table; detect counts no card; the answer is one the checker takes", async () => {
  for (const [make, ask, id] of [[ownerEnv, owner, null], [copyEnv, copy, "a00"]]) for (const [EARNINGS, want, reads] of [[undefined, null, 0], ["off", null, 0], ["detect", NONE, 1], ["summarize", NONE, 2]]) {
    const env = make({ EARNINGS }), spy = { ...env, DB: spyDb(env.DB) };
    const a = await ask(spy);
    assert.deepEqual([a.earnings, spy.DB.seen.filter((s) => /earnings_/.test(s)).length], [want, reads], `${id} ${EARNINGS}`);
    assert.ok(goodAnswer(a, id));
    assert.equal(rowsOf(env, "SELECT * FROM meta WHERE key = 'ops_seen_at'").length, id ? 0 : 1, "the stamp is written beside them");
  }
});

test("health, the main Zenith: a stuck transcript reader has the lowest number that holds, just after its limit; a pause that is over is none", async () => {
  const env = ownerEnv({ EARNINGS: "detect" }), at = (min) => iso(NOW - min * MIN), H6 = 6 * 60;
  const stuck = async (row) => { keeps(env, "desk", row); return (await owner(env)).earnings.stuck; };
  const pause = (since, reason = "http_429 step 2", until = -60) => ({ since: at(since), until: at(until), reason });
  const terms = { since: at(2), until: "9999-12-31T00:00:00Z", reason: "terms_changed" };
  for (const [row, want] of [
    [{}, null], [{ waiting_since: at(500), alone_since: null, own: null, desk: null, unconfirmed: [] }, null],
    [{ own: terms }, { cause: 1, since: at(2) }],
    [{ own: pause(H6) }, null], [{ own: pause(H6 + 1) }, { cause: 2, since: at(H6 + 1) }], [{ own: pause(H6 + 1, "http_429 step 2", 1) }, null],
    [{ own: { ...terms, until: at(1) } }, null],
    [{ desk: pause(H6) }, null], [{ desk: pause(H6 + 1) }, { cause: 3, since: at(H6 + 1) }], [{ desk: pause(H6 + 1, "http_403", 1) }, null],
    [{ waiting_since: at(65), alone_since: at(5) }, { cause: 4, since: at(65) }], [{ alone_since: at(5) }, { cause: 4, since: at(5) }],
    [{ own: pause(H6 + 1), desk: pause(H6 + 9), alone_since: at(5) }, { cause: 2, since: at(H6 + 1) }],
    [{ own: pause(5), desk: pause(H6 + 9), alone_since: at(5) }, { cause: 3, since: at(H6 + 9) }],
    [{ own: terms, desk: pause(H6 + 9) }, { cause: 1, since: at(2) }],
    ["not JSON", null], ["null", null], ["5", null], [{ own: "mkword", desk: ["mkword"], alone_since: "mkword" }, null],
    [{ own: { since: "mkword", until: at(-60), reason: "mkword" } }, null], [{ own: { ...terms, since: "mkword" } }, { cause: 1, since: null }],
  ]) assert.deepEqual(await stuck(row), want, JSON.stringify(row));
  keeps(env, "desk", {}); keeps(env, "reader", { why: "stopped", since: at(999), at: at(1) });
  assert.equal((await owner(env)).earnings.stuck, null, "a copy's row says nothing here");
});

test("health, a copy: only \"no owner\" and \"stopped\", for over 6 hours and heard in the last 15 minutes, are a stuck reader", async () => {
  const env = copyEnv({ EARNINGS: "detect" }), at = (min) => iso(NOW - min * MIN);
  const stuck = async (why, since, last) => { keeps(env, "reader", { why, since: at(since), at: at(last) }); return (await copy(env)).earnings.stuck; };
  for (const [why, cause] of [["no_owner", 5], ["stopped", 6]]) {
    assert.deepEqual(await stuck(why, 361, 14), { cause, since: at(361) });
    assert.deepEqual([await stuck(why, 360, 1), await stuck(why, 361, 15)], [null, null]);
  }
  for (const why of ["wait", "paused", "constructor", null]) assert.equal(await stuck(why, 999, 1), null, String(why));
  env.DB.exec("DELETE FROM earnings_state");
  keeps(env, "desk", { alone_since: at(5) });
  assert.equal((await copy(env)).earnings.stuck, null, "the owner's row says nothing here");
});

test("health, late cards: a due card counts 12 hours after its text was stored; the clock is of what is not written, and a claim that failed changes nothing", async () => {
  const at = (min) => iso(NOW - min * MIN), H12 = 12 * 60;
  let env, n;
  const fresh = (over = {}, watch = {}) => {
    env = ownerEnv({ EARNINGS: "summarize" }); n = 0;
    insertRow(env.DB, "earnings_watch", rows.watch(watch));
    insertRow(env.DB, "earnings_events", rows.event({ release_at: at(20 * 60), release_text_at: at(H12 + 1), ...over }));
  };
  const text = (min, over = {}) => insertRow(env.DB, "earnings_texts", rows.text({ fetched_at: at(min), body: `Testco made-up text ${++n}.`, ...over }));
  const call = (min, over = {}) => text(min, { kind: "transcript", trust: "third_party", source: "stockanalysis", body: `${TESTCO_TRANSCRIPT} ${++n}`, ...over });
  const card = (min, stage, ids) => insertRow(env.DB, "earnings_summaries", rows.summary({ version: ++n, stage, claim_id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`, submitted_at: at(min), text_ids_json: JSON.stringify(ids) }));
  const again = (min) => insertRow(env.DB, "earnings_actions", rows.action({ action: "regenerate", value: null, at: at(min) }));
  const late = async () => (await owner(env)).earnings.cards;
  const none = NONE.cards, one = (min) => ({ late: 1, oldest_at: at(min) });

  fresh(); assert.deepEqual(await late(), none, "no text yet");
  text(5 * 24 * 60); assert.deepEqual(await late(), one(H12 + 1), "from when it was stored, not from when the page was first read");
  insertRow(env.DB, "earnings_claims", rows.claim({ at: at(700), lease_until: at(670) }));
  text(60); assert.deepEqual(await late(), one(H12 + 1), "a later copy of the release does not start the clock again");
  call(30); assert.deepEqual(await late(), one(H12 + 1), "nor does the call, while there is no card at all");
  again(10); assert.deepEqual(await late(), one(H12 + 1), "nor does asking again");
  card(5, "first_take", [1]); assert.deepEqual(await late(), none, "the call's card is due, for 30 minutes");

  fresh({ release_text_at: at(H12) }); text(H12); assert.deepEqual(await late(), none, "12 hours to the minute");
  // A first take is there; the call's text waits. Then a full card used it, and a newer text comes.
  fresh(); const r = text(H12 + 60); card(H12 + 50, "first_take", [r]);
  assert.deepEqual(await late(), none);
  const c1 = call(H12 + 40); call(H12 - 5); assert.deepEqual(await late(), one(H12 + 40));
  card(H12, "full", [r, c1]); assert.deepEqual(await late(), none, "the text that no full card used is under 12 hours old");
  // Written, and asked to be written again.
  fresh(); const r2 = text(H12 + 90), c2 = call(H12 + 80); card(H12 + 70, "full", [r2, c2]); assert.deepEqual(await late(), none);
  again(H12 + 5); assert.deepEqual(await late(), one(H12 + 5));
  card(3, "full", [r2, c2]); assert.deepEqual(await late(), none);
  // What a claim would not hand out does not count.
  fresh(); text(H12 + 1, { kind: "remarks" }); assert.deepEqual(await late(), none, "remarks alone");
  fresh({ release_at: at(14 * 24 * 60 + 1) }); text(H12 + 1); assert.deepEqual(await late(), none, "released over 14 days ago");
  fresh({}, { enabled: 0 }); text(H12 + 1); assert.deepEqual(await late(), none, "no longer followed");
  // Two late ones: the count, and the older time. Detect writes no cards.
  fresh(); text(H12 + 1);
  insertRow(env.DB, "earnings_events", rows.event({ period_key: "FY2026Q2", release_at: at(30 * 60), release_text_at: at(29 * 60) })); text(29 * 60, { event_id: 2 });
  assert.deepEqual(await late(), { late: 2, oldest_at: at(29 * 60) });
  env.EARNINGS = "detect"; assert.deepEqual(await late(), none);
});

test("health, earnings on: a word in every text column, and in the reader's own row, shows in no answer and no log line", async () => {
  const hold = { since: "mkword", until: iso(NOW + HOUR), reason: "mkword" };
  for (const [env, ask, id] of [[ownerEnv({ EARNINGS: "summarize" }), owner, null], [copyEnv({ EARNINGS: "summarize" }), copy, "a00"]]) {
    fill(env.DB, "mkword");
    keeps(env, "desk", { waiting_since: "mkword", alone_since: iso(NOW), own: hold, desk: hold }); keeps(env, "reader", { why: "stopped", since: iso(NOW - 7 * HOUR), at: iso(NOW), note: "mkword" });
    const { out, lines } = await caught(() => ask(env));
    assert.ok(!`${JSON.stringify(out)}${lines.join()}`.includes("mkword"), JSON.stringify(out));
    assert.deepEqual([out.earnings.stuck.cause, goodAnswer(out, id)], [id ? 6 : 4, true]);
  }
});

test("alert: a stuck reader says its cause in words, a late card how long; a number without words says only that it is stuck", () => {
  const body = (over) => A.alarmPayload(1, [line(over)]).body;
  const says = [1, 2, 3, 4, 5, 6].map((n) => body({ kind: "reader_stuck", n, minutes: 400 }));
  assert.equal(new Set(says).size, 6);
  for (const s of says) assert.match(s, /^Your Zenith: transcript reading is stuck for 7 hours: [a-zZ' ,]+$/);
  assert.match(says[0], /terms page changed/); assert.match(says[5], /stopped by hand/);
  assert.equal(body({ kind: "reader_stuck", state: "still", n: 7, minutes: null }), "Your Zenith: transcript reading is still stuck");
  assert.equal(body({ kind: "cards_waiting", state: "still", copy: "a00", n: 2, minutes: 780 }), "a00: still 2 earnings cards not written for 13 hours, the text is ready");
});
