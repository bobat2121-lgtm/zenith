// zenith-feed, pull: a copy gets its own rows and no one else's, from its start date, with positions that only rise,
// and the pool is never written. Made-up sources; a00 and a99 are test copies.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { pull, SQL, PAGE_ROWS, PAGE_CHARS } from "../feed/src/pull.js";
import { TEST_COPIES } from "../feed/src/auth.js";
import { TEST_COPIES as SCRIPT_TEST_COPIES } from "../scripts/copy/common.mjs";
import { feedEnv, subscribe, setStatus, addRow, seedAt, health, ask, tap, changes, quiet, iso, DAY, TOKENS } from "./helpers/feed.js";

const NOW = Date.now();
const ago = (days) => iso(NOW - days * DAY);
const titles = (a) => a.rows.map((r) => r.title);
// Pages through as a copy does; every row, the last answer and the number of pages.
async function drain(env, copy, positions = {}) {
  const rows = [];
  for (let pages = 1; pages < 100; pages++) {
    const a = await ask(env, copy, positions);
    rows.push(...a.rows);
    for (const [k, v] of Object.entries(a.positions)) assert.ok(v >= (positions[k] ?? 0), "a position never goes back");
    positions = a.positions;
    if (!a.more) return { rows, positions, pages, last: a };
  }
  throw new Error("never finished");
}

test("two copies that share a source each get only their own rows, keys and dates", async () => {
  const env = feedEnv();
  subscribe(env, "a00", "src_shared000001", { subscribed_at: ago(3), terms: null });
  subscribe(env, "a99", "src_shared000001", { subscribed_at: ago(1), start_at: ago(20) });
  subscribe(env, "a00", "edgar_1234", { lane: "covered_sec" });
  subscribe(env, "a99", "src_only99000001", { terms: ["zebra"] });
  for (const k of ["src_shared000001", "edgar_1234", "src_only99000001", "src_nobody000001"]) seedAt(env, k, ago(60));
  addRow(env, "src_shared000001", { title: "SHAREDWORD" });
  addRow(env, "edgar_1234", { title: "WORDFORA00" });
  addRow(env, "src_only99000001", { title: "WORDFORA99 zebra" });
  addRow(env, "src_nobody000001", { title: "WORDFORNOBODY" });
  const { out: [a, b] } = await quiet(async () => [await ask(env, "a00", { src_only99000001: 1, src_nobody000001: 1 }), await ask(env, "a99")]);
  assert.equal(a.copy, "a00");
  assert.deepEqual(titles(a), ["SHAREDWORD", "WORDFORA00"]);
  assert.deepEqual(titles(b), ["SHAREDWORD", "WORDFORA99 zebra"]);
  assert.deepEqual(a.sources.map((s) => s.source_key), ["edgar_1234", "src_shared000001"], "keys arrive unchanged");
  const [ta, tb] = [JSON.stringify(a), JSON.stringify(b)];
  for (const w of ["a99", "only99", "WORDFORA99", "zebra", "nobody", "NOBODY", ago(1), ago(20)]) assert.ok(!ta.includes(w), `a00 saw ${w}`);
  for (const w of ["a00", "edgar_1234", "WORDFORA00", "NOBODY", ago(3)]) assert.ok(!tb.includes(w), `a99 saw ${w}`);
  assert.deepEqual(Object.keys(a).sort(), ["copy", "health", "more", "positions", "rows", "sources"]);
  assert.deepEqual(Object.keys(a.rows[0]).sort(), ["body", "category", "first_seen", "pool_id", "published", "source_key", "title", "url"]);
  assert.deepEqual(Object.keys(a.health[0]).sort(), ["fail_count", "last_attempt", "last_error", "last_ok", "last_polled", "next_poll_at", "source_key"]);
});

test("a wrong, missing, swapped or switched-off token gets null, and so does a caller with no copy of its own", async () => {
  const env = feedEnv();
  subscribe(env, "a00", "src_one000000001");
  const asks = [[{ copy: "a00" }, "wrong"], [{ copy: "a00" }, undefined], [{ copy: "a00" }, ""], [{ copy: "a00" }, 7], [{ copy: "a00" }, TOKENS.a99],
    [{ copy: "a99" }, TOKENS.a00], [{}, TOKENS.a00], [undefined, TOKENS.a00], [{ copy: "a0" }, TOKENS.a00], [{ copy: ["a00"] }, TOKENS.a00]];
  for (const [props, token] of asks) assert.equal(await pull(env, props, { token, positions: {} }), null, JSON.stringify([props, token]));
  assert.equal(await pull(env, { copy: "a00" }, undefined), null);
  assert.equal(await ask(feedEnv({ copies: ["a00"] }), "a99"), null, "a copy that was never admitted");
  assert.ok(await ask(env, "a00"));
  env.DB.db.exec("UPDATE feed_copies SET status = 'off' WHERE copy_id = 'a00'");
  assert.equal(await ask(env, "a00"), null);
  assert.ok(await ask(env, "a99"), "the other copy goes on");
});

test("a source added late brings every article from its start date, and nothing older", async () => {
  const env = feedEnv();
  const key = "src_late00000001", start = NOW - 14 * DAY, day = (n) => iso(start + n * DAY).slice(0, 10);
  seedAt(env, key, ago(60));
  const put = (title, published, seenDaysAgo) => addRow(env, key, { title, published, first_seen: ago(seenDaysAgo) });
  put("first poll, old", "2020-01-01", 60);
  for (let d = 59; d > 14; d--) put(`old ${d}`, ago(d), d);
  put("day before", day(-1), 13.9);
  put("day of, date only", day(0), 13.9);
  put("after", day(1), 12);
  put("undated before", null, 20);
  put("undated since", null, 10);
  put("unreadable before", "some day", 20);
  put("unreadable since", "some day", 10);
  subscribe(env, "a99", key, { start_at: iso(start), subscribed_at: iso(NOW) });
  const { out } = await quiet(() => drain(env, "a99"));
  assert.deepEqual(out.rows.map((r) => r.title), ["day of, date only", "after", "undated since", "unreadable since"]);
  assert.equal(out.last.sources[0].first_poll_at, ago(60), "the true first poll, untouched");
  // An old-dated page collected after the subscription is delivered: the site published it late.
  put("old date, new here", "2021-05-05", -0.01);
  assert.deepEqual(titles((await quiet(() => ask(env, "a99", out.positions))).out), ["old date, new here"]);
});

test("a subscription older than the source's first poll: that poll's old pages stay out, anything collected later comes", async () => {
  const env = feedEnv();
  const key = "src_new000000001", first = ago(1);
  subscribe(env, "a00", key, { start_at: ago(2), subscribed_at: ago(2) });
  addRow(env, key, { title: "first poll, old", published: "2020-01-01", first_seen: first });
  addRow(env, key, { title: "first poll, that day", published: first, first_seen: first });
  addRow(env, key, { title: "first poll, undated", published: null, first_seen: first });
  seedAt(env, key, first);
  addRow(env, key, { title: "old date, collected later", published: "2020-01-02", first_seen: ago(0.5) });
  const { out } = await quiet(() => drain(env, "a00"));
  assert.deepEqual(out.rows.map((r) => r.title), ["first poll, that day", "first poll, undated", "old date, collected later"]);
});

test("a first poll is never half read: the source waits, unmoved, until its record is there or ten minutes have passed", async () => {
  const env = feedEnv();
  const key = "src_new000000001", seen = iso(NOW);
  subscribe(env, "a00", key);
  subscribe(env, "a00", "src_old000000001");
  seedAt(env, "src_old000000001", ago(60));
  addRow(env, key, { title: "first half", first_seen: seen });
  addRow(env, "src_old000000001", { title: "other" });
  const { out: a } = await quiet(() => ask(env, "a00"));
  assert.deepEqual(titles(a), ["other"]);
  assert.equal(a.positions[key], 0);
  assert.equal(a.sources.find((s) => s.source_key === key).first_poll_at, null);
  // Never recorded: after ten minutes the oldest first_seen stands in.
  const { out: later } = await quiet(() => pull(env, { copy: "a00" }, { token: TOKENS.a00, positions: a.positions }, { now: NOW + 11 * 60_000 }));
  assert.deepEqual(titles(later), ["first half"]);
  assert.equal(later.sources.find((s) => s.source_key === key).first_poll_at, seen);
  // Recorded: whole.
  addRow(env, key, { title: "second half", first_seen: seen });
  seedAt(env, key, seen);
  const { out: whole } = await quiet(() => ask(env, "a00", a.positions));
  assert.deepEqual(titles(whole), ["first half", "second half"]);
});

test("paused delivers nothing and does not move; resumed, it picks up where it stopped. trial reads as active, removed leaves the list", async () => {
  const env = feedEnv();
  const key = "src_one000000001";
  subscribe(env, "a00", key, { status: "trial" });
  seedAt(env, key, ago(60));
  const first = addRow(env, key, { title: "one" });
  const a = (await quiet(() => ask(env, "a00"))).out;
  assert.deepEqual([titles(a), a.positions[key]], [["one"], first]);
  setStatus(env, "a00", key, "paused");
  addRow(env, key, { title: "two" });
  const p = (await quiet(() => ask(env, "a00", a.positions))).out;
  assert.deepEqual([titles(p), p.positions[key], p.sources[0].status, p.more], [[], first, "paused", false]);
  setStatus(env, "a00", key, "active");
  assert.deepEqual(titles((await quiet(() => ask(env, "a00", p.positions))).out), ["two"]);
  setStatus(env, "a00", key, "removed");
  assert.deepEqual(await ask(env, "a00", p.positions), { copy: "a00", sources: [], rows: [], positions: {}, health: [], more: false });
});

test("history nobody asked for takes no page: another source's fresh row arrives with the first one", async () => {
  const env = feedEnv();
  const late = "src_late00000001", live = "src_live00000001";
  seedAt(env, late, ago(400));
  seedAt(env, live, ago(400));
  env.POOL.db.exec("BEGIN");
  for (let i = 0; i < 5000; i++) addRow(env, late, { published: "2024-01-01", first_seen: ago(300) });
  env.POOL.db.exec("COMMIT");
  addRow(env, live, { title: "fresh" });
  addRow(env, late, { title: "wanted" });
  subscribe(env, "a00", late);
  subscribe(env, "a00", live);
  const { rows, pages } = (await quiet(() => drain(env, "a00", { [live]: 4990 }))).out;
  assert.deepEqual([rows.map((r) => r.title), pages], [["fresh", "wanted"], 1]);
  const plan = env.POOL.rows(`EXPLAIN QUERY PLAN ${SQL.page}`, "[]", 1, 1).map((r) => r.detail).join("\n");
  assert.match(plan, /SEARCH i USING INDEX items_source_id \(source_key=\? AND rowid>\? AND rowid<\?\)|SEARCH i USING INDEX items_source_id \(source_key=\? AND id>\? AND id<\?\)/);
});

test("pages mix new and old sources without moving any position back, losing a row or sending one twice", async () => {
  const env = feedEnv();
  const a = "src_a00000000001", b = "src_b00000000001";
  for (const k of [a, b]) { seedAt(env, k, ago(60)); subscribe(env, "a00", k); }
  const want = [];
  env.POOL.db.exec("BEGIN");
  for (let i = 0; i < 950; i++) { const id = addRow(env, i % 3 ? a : b); if (i % 3 || id > 900) want.push(id); }
  env.POOL.db.exec("COMMIT");
  const { rows, pages, positions } = (await quiet(() => drain(env, "a00", { [b]: 900 }))).out;
  assert.deepEqual(rows.map((r) => r.pool_id), want);
  assert.equal(pages, Math.ceil(want.length / PAGE_ROWS));
  assert.deepEqual(positions, { [a]: 950, [b]: 950 });
  // A limit is kept, and one past the maximum is the maximum.
  const one = (await quiet(() => ask(env, "a00", {}, { limit: 3 }))).out;
  assert.deepEqual([one.rows.length, one.more], [3, true]);
  assert.equal((await quiet(() => ask(env, "a00", {}, { limit: 100_000 }))).out.rows.length, PAGE_ROWS);
  assert.equal((await quiet(() => ask(env, "a00", {}, { limit: "x" }))).out.rows.length, PAGE_ROWS);
});

test("a page ends early at about two million characters, and always advances", async () => {
  const env = feedEnv();
  const key = "src_big000000001";
  seedAt(env, key, ago(60));
  subscribe(env, "a00", key);
  for (let i = 0; i < 230; i++) addRow(env, key, { body: "x".repeat(20_000) });
  const { rows, pages } = (await quiet(() => drain(env, "a00"))).out;
  assert.deepEqual([rows.length, new Set(rows.map((r) => r.pool_id)).size, pages], [230, 230, 3]);
  addRow(env, key, { title: "huge", body: "y".repeat(PAGE_CHARS + 10) });
  addRow(env, key, { title: "next" });
  const tail = (await quiet(() => drain(env, "a00", { [key]: 230 }))).out;
  assert.deepEqual([tail.rows.map((r) => r.title), tail.pages], [["huge", "next"], 2]);
});

test("terms: any one word, any case, in the title or the text, of any length; a row they drop still moves the position", async () => {
  const env = feedEnv();
  const key = "src_wire00000001", long = "a phrase well over the fifty bytes one database pattern may hold";
  seedAt(env, key, ago(60));
  subscribe(env, "a00", key, { terms: ["Synthco", long, "50% off_"] });
  addRow(env, key, { title: "SYNTHCO wins" });
  addRow(env, key, { title: "in the text", body: `... ${long.toUpperCase()} ...` });
  addRow(env, key, { title: "50 pct offer" });
  const last = addRow(env, key, { title: "nothing here", body: null });
  const a = (await quiet(() => ask(env, "a00"))).out;
  assert.deepEqual([titles(a), a.positions[key], a.more], [["SYNTHCO wins", "in the text"], last, false]);
  for (const bad of ["[]", '["", " "]', "not json", "{}"]) {
    env.DB.db.prepare("UPDATE subscriptions SET terms_json = ?").run(bad);
    assert.equal((await quiet(() => ask(env, "a00"))).out.rows.length, 4, `${bad}: everything, never nothing`);
  }
});

test("terms: full pages with no match still move on, and the one match behind them arrives", async () => {
  const env = feedEnv();
  const key = "src_wire00000001";
  seedAt(env, key, ago(60));
  subscribe(env, "a00", key, { terms: ["Synthco"] });
  env.POOL.db.exec("BEGIN");
  for (let i = 0; i < 450; i++) addRow(env, key);
  env.POOL.db.exec("COMMIT");
  const match = addRow(env, key, { title: "Synthco wins" });
  const { out } = await quiet(() => drain(env, "a00"));
  assert.deepEqual([out.rows.map((r) => r.pool_id), out.pages, out.positions[key]], [[match], 3, match]);
});

test("more than a hundred sources in one pull, and health from the copy's own lane with a row for every source", async () => {
  const env = feedEnv();
  const keys = Array.from({ length: 160 }, (_, i) => `src_${String(i).padStart(12, "0")}`);
  for (const k of keys) { seedAt(env, k, ago(60)); subscribe(env, "a00", k, { lane: "aux_fast" }); addRow(env, k); }
  const ok = iso(NOW - 60_000);
  health(env, keys[0], { last_polled: ok, last_ok: ok, last_attempt: ok, next_poll_at: "2030-01-01T00:00:00.000Z" });
  health(env, keys[1], { last_attempt: ok, fail_count: 4, last_error: "HTTP 500" });
  const a = (await quiet(() => ask(env, "a00"))).out;
  assert.deepEqual([a.rows.length, a.sources.length, a.health.length], [160, 160, 160]);
  assert.deepEqual(a.health[0], { source_key: keys[0], last_polled: ok, last_ok: ok, last_attempt: ok, next_poll_at: iso(NOW + 60_000), fail_count: 0, last_error: null });
  assert.deepEqual(a.health[1], { source_key: keys[1], last_polled: null, last_ok: null, last_attempt: ok, next_poll_at: null, fail_count: 4, last_error: "HTTP 500" });
  assert.deepEqual(a.health[2], { source_key: keys[2], last_polled: null, last_ok: null, last_attempt: null, next_poll_at: null, fail_count: 0, last_error: null });
});

test("a pool behind a copy's position leaves one line of counts and is answered as usual", async () => {
  const env = feedEnv();
  subscribe(env, "a00", "src_one000000001");
  seedAt(env, "src_one000000001", ago(60));
  addRow(env, "src_one000000001");
  const { out, lines } = await quiet(() => ask(env, "a00", { src_one000000001: 500, src_elsewhere0001: 900 }));
  assert.deepEqual([out.rows, out.positions], [[], { src_one000000001: 500 }]);
  assert.deepEqual(lines, ['pool_behind {"copy":"a00","sources":1}']);
  for (const bad of [-5, 1.5, "7", null, NaN]) assert.equal((await quiet(() => ask(env, "a00", { src_one000000001: bad }))).out.rows.length, 1);
});

test("pull writes nothing in either database, and the feed's code never writes the pool", async () => {
  const env = feedEnv();
  subscribe(env, "a00", "src_one000000001");
  addRow(env, "src_one000000001", { first_seen: ago(1) });
  const before = [changes(env.DB), changes(env.POOL)];
  const taps = { ...env, DB: tap(env.DB), POOL: tap(env.POOL) };
  assert.equal((await quiet(() => ask(taps, "a00"))).out.rows.length, 1);
  assert.deepEqual([changes(env.DB), changes(env.POOL)], before);
  for (const sql of [...taps.DB.log, ...taps.POOL.log]) assert.match(sql, /^SELECT\b/);
  assert.ok(taps.POOL.log.length >= 5);
  const src = new URL("../feed/src/", import.meta.url);
  const files = readdirSync(src);
  assert.ok(files.includes("pull.js"));
  for (const f of files) {
    const code = readFileSync(new URL(f, src), "utf8");
    if (/\.POOL\b/.test(code)) assert.equal(f, "pull.js", "only pull.js reads the pool");
    if (!["propose.js", "change.js", "desk.js", "transcripts.js"].includes(f)) assert.doesNotMatch(code.replace(/\/\/.*$/gm, ""), /\b(?:INSERT|UPDATE|DELETE|REPLACE|CREATE|DROP|ALTER)\s/);
  }
  const uses = readFileSync(new URL("pull.js", src), "utf8").match(/POOL\.(\w+)/g);
  assert.deepEqual([...new Set(uses)], ["POOL.prepare"]);
});

test("a failure leaves as one fixed word: no SQL, source or token in the error or the log", async () => {
  const env = feedEnv();
  subscribe(env, "a00", "src_one000000001");
  env.POOL.exec("DROP TABLE source_state");
  const { out, lines } = await quiet(() => ask(env, "a00").catch((e) => e));
  assert.equal(out.message, "feed_error");
  assert.deepEqual(lines, ["feed pull failed Error"]);
});

test("TEST_COPIES_ONLY: a copy that is not a test copy gets its id and the word, before any of its rows is read; the test copies read on", async () => {
  assert.deepEqual([...TEST_COPIES].sort(), [...SCRIPT_TEST_COPIES].sort());
  const env = feedEnv({ copies: ["a00", "a99", "a77"] }), key = "src_one000000001";
  for (const c of ["a00", "a99", "a77"]) subscribe(env, c, key);
  seedAt(env, key, ago(60));
  addRow(env, key);
  for (const word of ["on", " ON "]) {
    const taps = { ...env, TEST_COPIES_ONLY: word, DB: tap(env.DB), POOL: tap(env.POOL) };
    assert.deepEqual(await ask(taps, "a77", { [key]: 0 }), { copy: "a77", hold: true });
    assert.deepEqual([taps.DB.log.length, taps.POOL.log], [1, []], "only whose token it is was read");
    assert.match(taps.DB.log[0], /FROM feed_copies\b/);
    for (const c of ["a00", "a99"]) assert.equal((await quiet(() => ask(taps, c))).out.rows.length, 1, c);
    assert.equal(await pull(taps, { copy: "a77" }, { token: TOKENS.a00 }), null, "a wrong token is refused as ever");
  }
  for (const word of [undefined, "", "off", "1"]) assert.equal((await quiet(() => ask({ ...env, TEST_COPIES_ONLY: word }, "a77"))).out.rows.length, 1, String(word));
});
