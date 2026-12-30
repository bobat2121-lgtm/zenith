// Grading has stopped, and is back (grader-silent.js, switch GRADER_SILENT): one phone message each, a line on every page while
// it lasts, and nothing at all while the switch is off. Made-up items, runs and phones; no request leaves the process.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { TOKENS, hookJsonImports, zenithDb, request } from "./helpers/worker-env.js";
import { addItem, addGrade } from "./helpers/d1.js";
import { insertRow } from "./helpers/earnings-fixtures.js";
import { caught, phone, vapidKeys } from "./helpers/isolation.js";
import { spyDb } from "./helpers/portal.js";
import { NOW, lookSite } from "./helpers/look-site.js";
import { copyDbs } from "./helpers/copy-dbs.js";

hookJsonImports();
const S = await import("../worker/src/grader-silent.js");
const { SQL: PUSH_SQL, pushReady, pushTick } = await import("../worker/src/push.js");
const { HEALTH_SQL } = await import("../worker/src/ops-health.js");
const { CARRY_SQL } = await import("../worker/src/reroute-named.js");
const { PAYLOAD_MAX_BYTES } = await import("../worker/src/push-rules.js");
const { pushTopic } = await import("../worker/src/webpush.js");
const { withNotices } = await import("../worker/src/portal-notice.js");
const worker = (await import("../worker/src/index.js")).default;
const { default: COVERED } = await import("../worker/src/covered.json", { with: { type: "json" } });

const MIN = 60_000, HOUR = 60 * MIN;
const T0 = Date.parse("2026-12-15T04:37:00.000Z"); // the last run: Mon 14 Dec 23:37 ET
const iso = (ms) => new Date(ms).toISOString();
const T = COVERED.tickers[0];
const KEYS = await vapidKeys();
// push.js behind the stage, as index.js hands it in, with a stand-in for the push service.
const sender = (fetchImpl) => ({ ready: pushReady, tick: (env, deps, o) => pushTick(env, deps, { ...o, fetchImpl }) });
const rowsOf = (env, sql) => env.DB.db.prepare(sql).all().map((r) => ({ ...r }));

async function addPhone(env, name = "one", since = "2026-01-01T00:00:00.000Z") {
  const p = await phone(name);
  env.DB.db.prepare("INSERT INTO push_subs (actor, endpoint, p256dh, auth, platform, created_at) VALUES ('owner', ?, ?, ?, 'google', ?)").run(p.endpoint, p.keys.p256dh, p.keys.auth, since);
  return p;
}
const run = (env, at, last = at) => env.DB.db.prepare("INSERT INTO runs (id, started_at, last_seen_at) VALUES (?, ?, ?)").run(`r${at}`, iso(at), iso(last));
const fire = (env, at, outcome = "sent") => env.DB.db.prepare("INSERT INTO grader_fires (slot, at, outcome, n, http_status) VALUES (?, ?, ?, 1, 200)").run(iso(at - MIN), iso(at), outcome);
let nm = 9000;
const waits = (env, at, over = {}) => addItem(env.DB, { ticker: T, nm_rowid: ++nm, nm_first_seen: iso(at), ingested_at: iso(at), state: "pending", excerpt_status: "ok", ...over });
const auxWaits = (env, at, over = {}) => insertRow(env.DB, "aux_items", { nm_rowid: ++nm, entity_key: "test_entity", entity_name: "Test Entity", status: "media", source_key: "syn_press", title: `Made-up auxiliary news ${nm}`,
  url: `https://example.com/x/${nm}`, nm_first_seen: iso(at), ingested_at: iso(at), state: "pending", excerpt_status: "ok", ...over });
const graded = (env, id, at) => { env.DB.db.prepare("UPDATE items SET state = 'graded' WHERE id = ?").run(id); return addGrade(env.DB, id, { graded_at: iso(at) }); };

// A Zenith whose grader ran and graded until T0, with one phone.
async function world({ phones = 1, env: over = {} } = {}) {
  const env = { DB: zenithDb(), GRADER_SILENT: "on", PUSH_ENABLED: "1", ...KEYS, ...over };
  const w = { env, phones: [], got: [], status: 201 };
  for (let i = 0; i < phones; i++) w.phones.push(await addPhone(env, `p${i}`));
  const old = await waits(env, T0 - HOUR);
  await graded(env, old, T0 - 30 * MIN);
  run(env, T0);
  w.tick = async (now) => {
    const { out, sent } = await caught(() => S.graderSilentTick(env, { now, push: sender(async (url, init) => {
      const p = w.phones.find((x) => x.endpoint === url);
      w.got.push({ now, topic: new Headers(init.headers).get("topic"), status: w.status, ...(await p.read(init.body)) });
      return new Response(null, { status: w.status });
    }) }));
    assert.equal(sent.length, 0, "only through the given sender");
    return out;
  };
  // Every five minutes from a to b, as the full tick.
  w.run = async (a, b) => { let out; for (let t = a; t <= b; t += 5 * MIN) out = await w.tick(t); return out; };
  return w;
}

test("off, the default: no statement, no message, no key in /v1/ops and no line", async () => {
  for (const v of [undefined, "", "off", "1", "yes"]) {
    const env = { GRADER_SILENT: v, get DB() { throw new Error("read"); } };
    assert.deepEqual(await S.graderSilentTick(env, { now: T0 }), { state: "off" });
    assert.equal(await S.silentNotice(env, T0), null);
    assert.equal(await S.graderSilentOps(env), null);
  }
  assert.equal(S.graderSilentOn({ GRADER_SILENT: " ON " }), true);
  const draw = () => "";
  assert.equal(withNotices(draw, { silent: null }), draw, "a page without a line is the template's own");
});

test("a start call that was answered and that no run followed: one message after 20 minutes, one when grading is back", async () => {
  const w = await world(), { env } = w;
  const a = await waits(env, T0 + 49 * MIN), b = await waits(env, T0 + 50 * MIN);
  auxWaits(env, T0 + 10 * MIN);
  fire(env, T0 + 50 * MIN);
  assert.equal((await w.run(T0 + 5 * MIN, T0 + 65 * MIN)).state, "fine");
  assert.equal(w.got.length, 0);
  assert.deepEqual(await w.tick(T0 + 70 * MIN), { state: "silent", why: "start", waiting: 3, told: "told" });
  assert.equal(w.got.length, 1);
  const m = w.got[0];
  assert.deepEqual([m.title, m.body, m.url], ["Grading has stopped",
    "Nothing graded since Mon 14 Dec 23:07 ET. 3 items wait, the oldest since Mon 14 Dec 23:47 ET. You can read them in Latest. The usual cause: the grader's Claude account is out of usage.", "/p/coverage?mode=latest"]);
  assert.equal(m.topic, pushTopic(m.tag));
  // Twelve hours, more start calls, more items: no second message.
  for (let h = 1; h < 12; h++) { fire(env, T0 + h * HOUR + 30 * MIN); await waits(env, T0 + h * HOUR); }
  await w.run(T0 + 75 * MIN, T0 + 13 * HOUR);
  assert.equal(w.got.length, 1);
  // A run alone, with items still waiting, is not grading yet. A grade is.
  const back = T0 + 13 * HOUR + 7 * MIN;
  run(env, back);
  assert.equal((await w.tick(back + MIN)).state, "silent");
  for (const id of [a, b]) await graded(env, id, back + 2 * MIN);
  assert.deepEqual(await w.tick(back + 3 * MIN), { state: "back", waiting: 12, told: true });
  assert.equal(w.got.length, 2);
  assert.deepEqual([w.got[1].title, w.got[1].body, w.got[1].tag], ["Grading is back", "Nothing was graded for 13h 40m, since Mon 14 Dec 23:07 ET. 12 items still wait and are graded next.", m.tag]);
  assert.equal((await w.tick(back + 8 * MIN)).state, "fine");
  assert.equal(w.got.length, 2);
  assert.deepEqual(rowsOf(env, "SELECT key, alerted_at IS NOT NULL AS told, resolved_at IS NOT NULL AS over FROM incidents"), [{ key: "grader_silent", told: 1, over: 1 }]);
});

test("no start call at all: no run for 90 minutes while something waits, or longer where runs are rarer; never while nothing waits", async () => {
  const w = await world(), { env } = w;
  assert.equal((await w.run(T0 + 5 * MIN, T0 + 5 * HOUR)).state, "fine", "a quiet night");
  await waits(env, T0 + 5 * HOUR);
  assert.deepEqual(await w.tick(T0 + 5 * HOUR + 5 * MIN), { state: "silent", why: "run", waiting: 1, told: "told" });
  assert.match(w.got[0].body, /1 item waits since Tue 15 Dec 04:37 ET\./);
  const f = { n: 1, seen: T0 }, why = (min, every = 60, start = NaN) => S.silentWhy(f, start, T0 + min * MIN, every);
  assert.deepEqual([why(89), why(90), why(149, 120), why(150, 120)], [null, "run", null, "run"]);
  assert.deepEqual([why(40, 60, T0 + 21 * MIN), why(41, 60, T0 + 21 * MIN)], [null, "start"]);
});

test("a start call that a run or a grade followed, one that was refused, and items held back on purpose are no stop", async () => {
  const w = await world(), { env } = w;
  await waits(env, T0 + 10 * MIN);
  fire(env, T0 + 10 * MIN); run(env, T0 + 11 * MIN, T0 + 12 * MIN);
  fire(env, T0 + 30 * MIN, "auth"); fire(env, T0 + 31 * MIN, "dry");
  assert.equal((await w.run(T0 + 15 * MIN, T0 + 100 * MIN)).state, "fine");
  const held = await world();
  const id = await waits(held.env, T0 + 10 * MIN);
  held.env.DB.db.prepare("UPDATE items SET admit = 'budget' WHERE id = ?").run(id);
  assert.equal((await held.run(T0 + 15 * MIN, T0 + 5 * HOUR)).state, "fine");
  assert.equal(w.got.length + held.got.length, 0);
});

test("a Zenith without a routine says nothing; one whose first start call came to nothing does", async () => {
  const env = { ...copyDbs("a00"), COPY_ID: "a00", GRADER_SILENT: "on", PUSH_ENABLED: "1", ...KEYS }, p = await addPhone(env);
  await waits(env, T0);
  const sent = [];
  const tick = (now) => caught(() => S.graderSilentTick(env, { now, push: sender(async (u, init) => { sent.push(await p.read(init.body)); return new Response(null, { status: 201 }); }) }));
  for (const h of [1, 24, 240]) assert.equal((await tick(T0 + h * HOUR)).out.state, "fine");
  assert.equal(rowsOf(env, "SELECT * FROM incidents").length, 0);
  fire(env, T0 + 300 * HOUR);
  assert.equal((await tick(T0 + 301 * HOUR)).out.why, "start");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].body, "Nothing has been graded yet. 1 item waits since Mon 14 Dec 23:37 ET. You can read them in Latest.", "an analyst is not told of the account");
});

test("a message that no phone took is tried again, and one stop never gives two messages", async () => {
  const w = await world(), { env } = w;
  await waits(env, T0 + MIN);
  w.status = 400;
  const from = T0 + 90 * MIN;
  assert.equal((await w.tick(from)).told, "sending");
  await w.run(from + 5 * MIN, from + 25 * MIN);
  assert.equal(w.got.length, 1, "a refused message waits half an hour");
  w.status = 201;
  assert.equal((await w.run(from + 30 * MIN, from + 3 * HOUR)).told, "told");
  assert.deepEqual(w.got.map((g) => g.status), [400, 201]);
  assert.equal(w.got[0].tag, w.got[1].tag);
});

test("no phone yet, or alerts off: nothing is written, and a phone added later is told", async () => {
  const w = await world({ phones: 0 }), { env } = w;
  await waits(env, T0 + MIN);
  assert.equal((await w.tick(T0 + 90 * MIN)).told, "no_device");
  env.PUSH_ENABLED = "0";
  assert.equal((await w.tick(T0 + 95 * MIN)).told, "push_off");
  assert.equal(rowsOf(env, "SELECT * FROM push_alerts").length, 0);
  assert.ok(await S.silentNotice(env, T0 + 95 * MIN), "the page says it all the same");
  env.PUSH_ENABLED = "1";
  w.phones.push(await addPhone(env, "late", iso(T0 + 96 * MIN)));
  assert.equal((await w.tick(T0 + 100 * MIN)).told, "told");
  assert.equal(w.got.length, 1);
});

test("every device with any alert on gets it, one with all of them off does not", async () => {
  const w = await world({ phones: 3 }), { env } = w;
  const pref = (sub, cat, on) => env.DB.db.prepare("INSERT INTO push_prefs (sub_id, category, enabled, updated_at) VALUES (?, ?, ?, 'x')").run(sub, cat, on);
  for (const c of ["coverage_foryou", "coverage_latest", "aux_foryou", "aux_latest"]) { pref(1, c, c === "coverage_foryou" ? 1 : 0); pref(2, c, 0); }
  await waits(env, T0 + MIN);
  await w.tick(T0 + 90 * MIN);
  assert.equal(w.got.length, 2);
  assert.deepEqual(rowsOf(env, "SELECT sub_id FROM push_alert_sends ORDER BY sub_id").map((r) => r.sub_id), [1, 3]);
});

test("a grader that comes and goes: at most one message that it stopped in two hours, and the page says it at once", async () => {
  const w = await world(), { env } = w;
  let now = T0;
  // For a day: an item, a start call that comes to nothing, then one grade, every half hour.
  for (let i = 0; i < 48; i++) {
    const id = await waits(env, now + MIN); fire(env, now + MIN);
    await w.run(now + 5 * MIN, now + 25 * MIN);
    assert.ok(await S.silentNotice(env, now + 26 * MIN));
    await graded(env, id, now + 27 * MIN);
    now += 30 * MIN;
    assert.equal((await w.tick(now)).state, "back");
  }
  const said = (title) => w.got.filter((g) => g.title === title);
  const stops = said("Grading has stopped");
  assert.ok(stops.length >= 9 && stops.length <= 12, `${stops.length}`);
  for (let i = 1; i < stops.length; i++) assert.ok(stops[i].now - stops[i - 1].now >= S.CALM_MIN * MIN);
  assert.equal(said("Grading is back").length, stops.length, "an end is told only where its stop was");
});

test("a run with nothing left to grade also ends it; a stop message still under way is then not sent any more", async () => {
  const w = await world(), { env } = w;
  const id = await waits(env, T0 + MIN);
  w.status = 500;
  await w.tick(T0 + 90 * MIN);
  assert.equal(rowsOf(env, "SELECT status FROM push_alerts")[0].status, "partial");
  env.DB.db.prepare("UPDATE items SET state = 'skipped' WHERE id = ?").run(id);
  assert.equal((await w.tick(T0 + 95 * MIN)).state, "silent", "nothing waits, but no run came either");
  run(env, T0 + 97 * MIN);
  w.status = 201;
  assert.deepEqual(await w.tick(T0 + 100 * MIN), { state: "back", waiting: 0, told: false });
  assert.equal(rowsOf(env, "SELECT status FROM push_alerts")[0].status, "stale");
  assert.equal(w.got.length, 1);
});

test("a grade that an admin call carries over is no sign of the grader: neither before a stop nor during one", async () => {
  const w = await world(), { env } = w, db = env.DB.db;
  // A graded Coverage item parked as not named, and its Auxiliary row that waits: what reroute-named.js carries from and to.
  const carry = async (run, at) => {
    const id = await waits(env, at);
    await graded(env, id, T0 - 30 * MIN);
    db.prepare("UPDATE items SET state = 'skipped', skip_reason = 'not_named', grade_id = (SELECT id FROM grades WHERE item_id = ?1) WHERE id = ?1").run(id);
    auxWaits(env, at, { nm_rowid: nm });
    assert.equal(db.prepare(CARRY_SQL).run(id, run, "[]", iso(at)).changes, 1);
  };
  await carry("a", T0 + 60 * MIN);
  assert.equal((await w.tick(T0 + 85 * MIN)).state, "fine");
  assert.equal((await w.tick(T0 + 90 * MIN)).state, "silent", "90 minutes from the last run, not from the carried grade");
  assert.match(w.got[0].body, /^Nothing graded since Mon 14 Dec 23:07 ET\./);
  await carry("b", T0 + 100 * MIN);
  assert.equal((await w.tick(T0 + 105 * MIN)).state, "silent");
  assert.match((await S.silentNotice(env, T0 + 105 * MIN)).since, /23:07 ET/);
  insertRow(env.DB, "aux_grades", { item_id: 1, run_id: "r9", entity: "Test Entity", score: 50, band: "borderline", graded_at: iso(T0 + 106 * MIN) });
  assert.equal((await w.tick(T0 + 110 * MIN)).state, "back", "a grade of a run is one");
  assert.equal(w.got.length, 2);
});

test("a stop that nobody looked at for over two hours is closed without a message; one that was watched, or still lasts, is told as it is", async () => {
  for (const [gap, told] of [[2 * HOUR, true], [2 * HOUR + 5 * MIN, false], [9 * 24 * HOUR, false]]) {
    const w = await world(), { env } = w, id = await waits(env, T0 + MIN), last = T0 + 5 * HOUR;
    await w.run(T0 + 90 * MIN, last);
    // Then the switch is off; grading comes back meanwhile.
    env.GRADER_SILENT = "off";
    await graded(env, id, last + 30 * MIN); run(env, last + 30 * MIN);
    assert.equal((await w.tick(last + 60 * MIN)).state, "off");
    env.GRADER_SILENT = "on";
    assert.deepEqual(await w.tick(last + gap), { state: "back", waiting: 0, told }, `${gap / MIN}`);
    assert.equal(w.got.length, told ? 2 : 1);
    assert.deepEqual(rowsOf(env, "SELECT resolved_at IS NOT NULL AS over, recovery_detail FROM incidents"), [{ over: 1, recovery_detail: JSON.stringify({ waiting: 0, ...(told ? {} : { unwatched: true }) }) }]);
    assert.equal((await w.tick(last + gap + 5 * MIN)).state, "fine");
  }
  // Nothing was graded while nobody looked: the stop goes on, and its length is true.
  const w = await world(), { env } = w, id = await waits(env, T0 + MIN);
  await w.tick(T0 + 90 * MIN);
  assert.equal((await w.tick(T0 + 20 * HOUR)).state, "silent");
  await graded(env, id, T0 + 20 * HOUR + 2 * MIN);
  assert.equal((await w.tick(T0 + 20 * HOUR + 5 * MIN)).told, true);
  assert.match(w.got[1].body, /^Nothing was graded for 20h 35m, since Mon 14 Dec 23:07 ET\./);
});

test("an item that is old in the queue, sent back for a new grade, does not say it waited for weeks", async () => {
  const w = await world(), { env } = w;
  await waits(env, T0 - 20 * 24 * HOUR);
  await w.tick(T0 + 90 * MIN);
  assert.match(w.got[0].body, /1 item waits since Mon 14 Dec 23:07 ET/);
});

test("the notification fits, whatever the numbers; its reads use their indexes", () => {
  const f = { coverage: 123456, aux: 123456, n: 246912, graded: T0, first: T0 };
  for (const p of [S.stoppedPayload(123456700, f), S.backPayload(123456799, f, T0 - 99 * 24 * HOUR, T0)]) assert.ok(new TextEncoder().encode(JSON.stringify(p)).length <= PAYLOAD_MAX_BYTES);
  assert.equal(S.stoppedPayload(1, { ...f, coverage: 0 }).url, "/p/aux?mode=latest");
  const plan = (sql, ...a) => zenithDb().rows(`EXPLAIN QUERY PLAN ${sql}`, ...a).map((r) => r.detail).join(" | ");
  assert.match(plan(S.SILENT_SQL.open), /idx_incidents_open/);
  // The newest grade from the end of the table, with nothing sorted, as the read with the carried ones has it.
  assert.equal(plan(HEALTH_SQL.auxGiven), plan(HEALTH_SQL.auxGraded));
  assert.doesNotMatch(plan(HEALTH_SQL.auxGiven), /TEMP B-TREE/);
  assert.match(plan(S.SILENT_SQL.start, ""), /grader_fires_at/);
  assert.match(plan(PUSH_SQL.dueOps, "x", "x"), /push_alerts_due/);
});

test("a database that fails says nothing and breaks nothing", async () => {
  const env = { GRADER_SILENT: "on", DB: { prepare: () => { throw new Error("no such table"); }, batch: async () => { throw new Error("no such table"); } } };
  const { out } = await caught(async () => [await S.graderSilentTick(env, { now: T0 }), await S.silentNotice(env, T0), await S.graderSilentOps(env)]);
  assert.deepEqual(out, [{ state: "failed" }, null, { error: "unavailable" }]);
});

// --- The pages ------------------------------------------------------------------------------------------------------
const BARE = new Set(["missing"]);
const frozen = (name, fn) => test(name, async () => {
  mock.timers.enable({ apis: ["Date"], now: NOW });
  try { await fn(); } finally { mock.timers.reset(); }
});
frozen("every page of both looks says it once while it lasts, with the way to the items that wait; not before and not after", async () => {
  for (const LOOK of ["on", "off"]) {
    const site = lookSite(worker, { LOOK, GRADER_SILENT: "on" }), db = site.env.DB;
    const says = async () => { const out = {}; for (const [name, path] of Object.entries(site.pages)) out[name] = await site.get(path); return out; };
    for (const [name, r] of Object.entries(await says())) assert.doesNotMatch(r.text, /data-grading/, `${LOOK} ${name}`);
    db.db.prepare("INSERT INTO incidents (key, opened_at, detail) VALUES ('grader_silent', ?, '{}')").run(iso(NOW - HOUR));
    for (const [name, r] of Object.entries(await says())) {
      const n = r.text.match(/data-grading="stopped"/g)?.length ?? 0;
      assert.equal(n, BARE.has(name) || r.status >= 300 ? 0 : 1, `${LOOK} ${name} ${r.status}`);
      if (n) assert.ok(r.text.indexOf('data-grading="stopped"') < r.text.indexOf("</main>") && r.text.indexOf('data-grading="stopped"') > r.text.indexOf("</header>"), name);
    }
    const text = (await site.get(site.pages.coverage)).text;
    assert.match(text, /<b>Grading has stopped\.<\/b> Nothing graded since [^<]+ ET\. (1 item waits|\d+ items wait, the oldest) since [^<]+ ET\. Read them in Latest: <a href="\/p\/(coverage|aux)\?mode=latest">\d+ in (Coverage|Auxiliary)<\/a>/);
    db.exec("UPDATE incidents SET resolved_at = '2026-12-31T00:00:00.000Z'");
    assert.doesNotMatch((await site.get(site.pages.coverage)).text, /data-grading/);
  }
});

frozen("while it lasts a card that waits says that it is not graded yet, on every page, from the page's one read of the stop", async () => {
  for (const LOOK of ["on", "off"]) {
    const site = lookSite(worker, { LOOK, GRADER_SILENT: "on" }), db = site.env.DB, spy = spyDb(db);
    site.env.DB = spy;
    const paths = ["/p/coverage?mode=latest&wide=low", `/p/item?kind=coverage&id=${site.ids.wait}`, "/p/search?q=synthetic+notice", ...Object.values(site.pages)];
    const texts = async () => { const out = {}; for (const p of paths) out[p] = (await site.get(p)).text; return out; };
    const n = (t, re) => t.match(re)?.length ?? 0;
    const fine = await texts();
    db.db.prepare("INSERT INTO incidents (key, opened_at, detail) VALUES ('grader_silent', ?, '{}')").run(iso(NOW - HOUR));
    const stopped = await texts();
    for (const p of paths) {
      assert.equal(n(stopped[p], /grading…/g), 0, `${LOOK} ${p}`);
      assert.equal(n(stopped[p], />not graded yet</g), n(fine[p], />grading…</g), `${LOOK} ${p}`);
    }
    for (const p of ["/p/coverage?mode=latest", "/p/aux?mode=latest"]) {
      assert.equal(n(stopped[p], />not graded yet</g), 1, p);
      assert.match(fine[p], /<span>0 low relevance · 0 awaiting grade<\/span>/);
      assert.match(stopped[p], /<span>0 low relevance · none waiting in the wide net<\/span>/, "no 0 that waits below a line that counts what waits");
      spy.seen.length = 0;
      await site.get(p);
      for (const q of [S.SILENT_SQL.open, HEALTH_SQL.auxGiven]) assert.equal(spy.seen.filter((x) => x === q).length, 1, p);
    }
  }
});

frozen("the switch off: the page is byte for byte what it was, with a stop on record", async () => {
  const strip = (t) => t.replace(/nonce="[^"]+"|data-rm-at="[^"]+"/g, "");
  const site = lookSite(worker, { LOOK: "on" });
  site.env.DB.db.prepare("INSERT INTO incidents (key, opened_at, detail) VALUES ('grader_silent', ?, '{}')").run(iso(NOW - HOUR));
  const spy = spyDb(site.env.DB), env = { ...site.env, ...TOKENS, DB: spy }, clean = lookSite(worker, { LOOK: "on" });
  const { text } = await site.get(site.pages.search);
  assert.doesNotMatch(text, /data-grading|\.nt\.gs/);
  assert.equal(strip(text), strip((await clean.get(site.pages.search)).text));
  assert.equal((await request(worker, env, "GET", "/v1/ops")).status, 200);
  assert.deepEqual(spy.seen.filter((s) => /grader_silent/.test(s)), []);
});

frozen("items that wait stay in Latest of both tabs, however long the grader is still", async () => {
  const site = lookSite(worker, { LOOK: "on", GRADER_SILENT: "on" }), db = site.env.DB, at = NOW - 13 * HOUR;
  await addItem(db, { ticker: T, nm_rowid: 880001, title: "Made-up waiting coverage news", url: "https://example.com/wait/c", nm_first_seen: iso(at), ingested_at: iso(at), published: iso(at), state: "pending" });
  auxWaits(site.env, at, { nm_rowid: 880002, title: "Made-up waiting auxiliary news", url: "https://example.com/wait/a", published: iso(at) });
  db.db.prepare("INSERT INTO incidents (key, opened_at, detail) VALUES ('grader_silent', ?, '{}')").run(iso(at));
  assert.match((await site.get("/p/coverage?mode=latest")).text, /Made-up waiting coverage news/);
  assert.match((await site.get("/p/aux?mode=latest")).text, /Made-up waiting auxiliary news/);
});

test("/v1/ops says that the switch is on, and since when grading has stopped", async () => {
  const w = await world(), env = { ...lookSite(worker).env, ...TOKENS, ...w.env };
  const ops = async () => (await request(worker, env, "GET", "/v1/ops")).body.grader_silent;
  assert.deepEqual(await ops(), { open: null });
  await waits(env, T0 + MIN);
  await w.tick(T0 + 90 * MIN);
  assert.deepEqual(await ops(), { open: { since: iso(T0 + 90 * MIN), why: "run", told_at: iso(T0 + 90 * MIN) } });
});

test("the full tick looks at it, and the minute tick does not", async () => {
  const w = await world(), db = w.env.DB, at = Date.now() - 3 * HOUR;
  db.exec("DELETE FROM runs");
  run(w.env, at); await waits(w.env, at);
  const site = lookSite(worker), env = { ...site.env, DB: db, GRADER_SILENT: "on", MINUTE_TICK: "lite" };
  const open = () => rowsOf(env, "SELECT COUNT(*) AS n FROM incidents")[0].n;
  const cron = async (minute) => { const jobs = []; await worker.scheduled({ cron: "* * * * *", scheduledTime: Date.parse(`2026-12-15T10:0${minute}:00Z`) }, env, { waitUntil: (p) => jobs.push(p) }); await Promise.all(jobs); };
  await caught(() => cron(1));
  assert.equal(open(), 0);
  Object.assign(env, w.env, { GRADER_SILENT: "on" });
  const { sent } = await caught(() => cron(5));
  assert.equal(open(), 1);
  assert.equal(sent.filter((s) => s.url === w.phones[0].endpoint).length >= 1, true, "the tick sends it");
  assert.deepEqual(rowsOf(env, "SELECT status FROM push_alerts WHERE category = 'grader_silent'"), [{ status: "sent" }]);
});
