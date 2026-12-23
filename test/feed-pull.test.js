// worker/src/feed-pull.js: a copy fills its own news database from its feed, and the main Worker's is never touched.
// The feed here is the real one over an in-memory pool; made-up sources, test copies a00 and a99.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { hookJsonImports, zenithDb, newsDb } from "./helpers/worker-env.js";
import { feedEnv, subscribe, setStatus, addRow, seedAt, health, binding, mirrorDb, tap, changes, quiet, iso, DAY, TOKENS } from "./helpers/feed.js";

hookJsonImports();
const { feedPull, feedOps, askRewind, goodAnswer, isHold, HOLD_MS, PAGES_MAX, POSITIONS_MS } = await import("../worker/src/feed-pull.js");
const { ingest, sourceFirstSeen } = await import("../worker/src/ingest.js");
const { ingestAux } = await import("../worker/src/auxiliary.js");
const { copyId } = await import("../worker/src/copy-guard.js");
// The copy's id as the Worker reads it, and a guard that says ok: feed-tick.test.js runs the pull behind the real one.
const guard = { copyId, copyGuard: async () => ({ ok: true }) };
const COVERED = (await import("../worker/src/covered.json", { with: { type: "json" } })).default;

const OWN = Object.keys(COVERED.sources).filter((k) => !k.startsWith("edgar_")).slice(0, 2); // two sources this build's ingest follows
const KEY = "src_one000000001", OTHER = "src_two000000001";
const ago = (days) => iso(Date.now() - days * DAY);
const meta = (news) => Object.fromEntries(news.rows("SELECT key, value FROM mirror_meta").map((r) => [r.key, r.value]));
const source = (news, key) => ({ ...news.rows("SELECT * FROM mirror_sources WHERE source_key = ?", key)[0] });
const urls = (news) => news.rows("SELECT url FROM items ORDER BY id").map((r) => r.url);

// A copy with sealed cursors, its mirror, and the feed behind its binding.
function copyEnv(feed, copy = "a00", over = {}) {
  const db = zenithDb();
  db.exec("INSERT INTO meta (key, value) VALUES ('nm_cursor', '0'), ('aux_nm_cursor', '0'), ('aux_cs_cursor', 'done'), ('aux_rv_cursor', 'done')");
  return { DB: db, NEWS: mirrorDb(copy), FEED: binding(feed, copy), FEED_TOKEN: TOKENS[copy], FEED_PULL: "on", COPY_ID: copy, ...over };
}
function oneSource({ rows = 3 } = {}) {
  const feed = feedEnv();
  subscribe(feed, "a00", KEY);
  seedAt(feed, KEY, ago(60));
  for (let i = 0; i < rows; i++) addRow(feed, KEY);
  return { feed, env: copyEnv(feed) };
}
const run = async (env, opts) => (await quiet(() => feedPull(env, guard, opts))).out;
const trap = (name) => new Proxy({}, { get: (_, k) => { throw new Error(`${name}.${String(k)} was used`); } });

test("the main Worker: with the switch unset, with no copy id or with no guard, nothing is read, sent or logged", async () => {
  const none = { DB: trap("DB"), NEWS: trap("NEWS"), FEED: trap("FEED") };
  const cases = [[{ ...none }, guard], [{ ...none, FEED_PULL: "off", COPY_ID: "a00" }, guard], [{ ...none, FEED_PULL: "yes", COPY_ID: "a00" }, guard],
    [{ ...none, FEED_PULL: "on" }, guard], [{ ...none }, undefined], [{ ...none, FEED_PULL: "on" }, undefined], [{ ...none, FEED_PULL: "on", COPY_ID: "a00" }, null]];
  for (const [env, g] of cases) {
    const { out, lines } = await quiet(() => feedPull(env, g));
    assert.deepEqual([out, lines], [{ ran: false, pages: 0, rows: 0 }, []]);
  }
  // Given no guard it asks copy-guard.js: a bundle that was not built for the copy it is told to be reads nothing.
  assert.deepEqual((await quiet(() => feedPull({ ...none, FEED_PULL: "on", COPY_ID: "a00" }))).out, { ran: false, pages: 0, rows: 0, reason: "guard" });
});

test("the main Worker: a binding that is not a mirror gets the same first-poll statement as ever", async () => {
  const news = tap(newsDb());
  news.db.exec(`INSERT INTO items (source_key, url, first_seen) VALUES ('k1', 'u1', '2026-01-02'), ('k1', 'u2', '2026-01-01')`);
  const first = await sourceFirstSeen(news, ["k1", "k2", "k1"]);
  assert.deepEqual([...first], [["k1", "2026-01-01"], ["k2", undefined]]);
  assert.deepEqual(news.log, ["SELECT source_key, MIN(first_seen) AS f FROM items WHERE source_key IN (?,?) GROUP BY source_key"]);
});

test("a guard that does not say ok, or throws, stops it before any statement, request or lease", async () => {
  // Working databases and a working feed, so only the guard can be what stops it.
  for (const [copyGuard, reason] of [[async () => ({ ok: false, reason: "core_db" }), "guard"], [async () => ({}), "guard"], [async () => null, "guard"],
    [async () => { throw new Error("x"); }, "error"]]) {
    const { env } = oneSource();
    const calls = [], taps = { ...env, DB: tap(env.DB), NEWS: tap(env.NEWS), FEED: { pull: async (a) => { calls.push(a); return env.FEED.pull(a); } } };
    const before = [changes(env.DB), changes(env.NEWS)];
    const r = (await quiet(() => feedPull(taps, { copyId: guard.copyId, copyGuard }))).out;
    assert.deepEqual(r, { ran: false, pages: 0, rows: 0, reason });
    assert.deepEqual([taps.DB.log, taps.NEWS.log, calls, [changes(env.DB), changes(env.NEWS)]], [[], [], [], before]);
  }
});

test("a news database that is not this copy's sealed mirror is never written, whatever the guard says", async () => {
  const { feed } = oneSource();
  const core = mirrorDb("a00", { sealed: false });
  core.exec("INSERT INTO copy_identity VALUES (1, 'a00', 'core', 't')");
  for (const news of [newsDb(), mirrorDb("a99"), mirrorDb("a00", { sealed: false }), core]) {
    const env = copyEnv(feed, "a00", { NEWS: tap(news), FEED: trap("FEED") });
    const before = changes(news);
    assert.deepEqual(await run(env), { ran: false, pages: 0, rows: 0, reason: "mirror_db" });
    assert.equal(changes(news), before);
    for (const sql of env.NEWS.log) assert.match(sql, /^SELECT\b/);
  }
});

test("feed-pull.js is the only Worker code that writes through NEWS", () => {
  const dir = new URL("../worker/src/", import.meta.url);
  const write = /(?:\bNEWS|\bnews)\.(?:prepare|exec)\(\s*[`"'](?!\s*(?:SELECT|WITH)\b)/;
  for (const f of readdirSync(dir).filter((f) => f.endsWith(".js") && !f.endsWith(".generated.js"))) {
    const code = readFileSync(new URL(f, dir), "utf8");
    assert.doesNotMatch(code, write, f);
    if (f !== "feed-pull.js") assert.doesNotMatch(code, /\b(?:INSERT|UPDATE|DELETE)\b[^;`"]*\bmirror_(?:sources|meta)\b/, f);
  }
});

test("a pull stores the rows, the sources, their health and the positions; each copy only its own", async () => {
  const feed = feedEnv();
  for (const [c, own] of [["a00", "edgar_1234"], ["a99", "src_only99000001"]]) {
    subscribe(feed, c, KEY, { subscribed_at: c === "a00" ? ago(5) : ago(2) });
    subscribe(feed, c, own, { lane: "program" });
    seedAt(feed, own, ago(60));
  }
  seedAt(feed, KEY, ago(60));
  addRow(feed, KEY, { title: "SHARED" });
  addRow(feed, "edgar_1234", { title: "FORA00", body: "text", category: "cat" });
  const last = addRow(feed, "src_only99000001", { title: "FORA99" });
  const ok = ago(0.01);
  health(feed, KEY, { last_ok: ok, last_polled: ok, last_attempt: ok });
  const envs = { a00: copyEnv(feed, "a00"), a99: copyEnv(feed, "a99") };
  for (const c of ["a00", "a99"]) assert.deepEqual(await run(envs[c]), { ran: true, pages: 1, rows: 2 });
  const dump = (d) => JSON.stringify(["items", "mirror_sources", "mirror_meta", "source_state", "copy_identity"].map((t) => d.rows(`SELECT * FROM ${t}`)));
  const [a, b] = [dump(envs.a00.NEWS), dump(envs.a99.NEWS)];
  for (const w of ["FORA99", "only99", "a99", feed.DB.rows("SELECT subscribed_at AS s FROM subscriptions WHERE copy_id = 'a99' AND source_key = ?", KEY)[0].s]) assert.ok(!a.includes(w), w);
  for (const w of ["FORA00", "edgar_1234", "a00"]) assert.ok(!b.includes(w), w);
  const news = envs.a00.NEWS;
  assert.deepEqual({ ...news.rows("SELECT id, pool_id, source_key, title, category, notified, body FROM items WHERE source_key = 'edgar_1234'")[0] },
    { id: 2, pool_id: 2, source_key: "edgar_1234", title: "FORA00", category: "cat", notified: 1, body: "text" });
  assert.deepEqual([source(news, KEY).position, source(news, KEY).status, source(news, KEY).lane], [last, "active", "aux_public"]);
  assert.deepEqual(news.rows("SELECT key, last_ok, fail_count FROM source_state ORDER BY key").map((r) => Object.values(r)), [["edgar_1234", null, 0], [KEY, ok, 0]],
    "a row for every source, with nulls when the pool has none yet");
  assert.ok(meta(news).feed_last_ok_at && !("feed_last_error" in meta(news)));
  // a00's token behind a99's binding: refused, and nothing stored.
  const crossed = copyEnv(feed, "a99", { FEED_TOKEN: TOKENS.a00 });
  assert.deepEqual(await run(crossed), { ran: true, pages: 0, rows: 0, reason: "refused" });
  assert.match(meta(crossed.NEWS).feed_last_error, /^\d{4}-\S+Z refused$/);
  assert.equal(crossed.NEWS.rows("SELECT COUNT(*) AS n FROM items")[0].n, 0);
});

test("a quiet run writes one row; positions are written when there are rows, or after fifteen minutes", async () => {
  const { feed, env } = oneSource();
  assert.equal((await run(env)).rows, 3);
  let before = changes(env.NEWS);
  assert.deepEqual(await run(env), { ran: true, pages: 1, rows: 0 });
  assert.equal(changes(env.NEWS) - before, 1, "feed_last_ok_at alone");
  // The pool moves on with another copy's rows: the position is left, until it is old.
  for (let i = 0; i < 4; i++) addRow(feed, OTHER);
  before = changes(env.NEWS);
  await run(env);
  assert.deepEqual([changes(env.NEWS) - before, source(env.NEWS, KEY).position], [1, 3]);
  env.NEWS.exec(`UPDATE mirror_meta SET value = '${iso(Date.now() - POSITIONS_MS - 1000)}' WHERE key = 'positions_at'`);
  await run(env);
  assert.equal(source(env.NEWS, KEY).position, 7);
  // A health change writes that row only.
  health(feed, KEY, { fail_count: 1, last_error: "HTTP 500" });
  before = changes(env.NEWS);
  await run(env);
  assert.equal(changes(env.NEWS) - before, 2);
});

test("a source that leaves the list is marked removed and loses its health row; its rows, position and first poll stay, and it can come back", async () => {
  const { feed, env } = oneSource();
  await run(env);
  const was = source(env.NEWS, KEY);
  setStatus(feed, "a00", KEY, "removed");
  addRow(feed, KEY, { title: "while away" });
  await run(env);
  assert.deepEqual(source(env.NEWS, KEY), { ...was, status: "removed" });
  assert.deepEqual([env.NEWS.rows("SELECT * FROM source_state"), urls(env.NEWS).length], [[], 3]);
  setStatus(feed, "a00", KEY, "active");
  assert.equal((await run(env)).rows, 1);
  assert.deepEqual([source(env.NEWS, KEY).status, env.NEWS.rows("SELECT key FROM source_state").length], ["active", 1]);
});

test("ten pages a run, and the next run goes on from there; a late source's long history does not hold another's new row", async () => {
  const feed = feedEnv();
  subscribe(feed, "a00", KEY);
  seedAt(feed, KEY, ago(60));
  feed.POOL.exec("BEGIN");
  for (let i = 0; i < 2100; i++) addRow(feed, KEY);
  feed.POOL.exec("COMMIT");
  const env = copyEnv(feed);
  assert.deepEqual(await run(env), { ran: true, pages: PAGES_MAX, rows: 2000 });
  assert.deepEqual(await run(env), { ran: true, pages: 1, rows: 100 });
  assert.deepEqual(env.NEWS.rows("SELECT COUNT(*) AS n, MAX(id) AS hi, COUNT(DISTINCT pool_id) AS d FROM items").map((r) => Object.values(r)), [[2100, 2100, 2100]]);

  seedAt(feed, OTHER, ago(400));
  feed.POOL.exec("BEGIN");
  for (let i = 0; i < 5000; i++) addRow(feed, OTHER, { published: "2024-01-01", first_seen: ago(300) });
  feed.POOL.exec("COMMIT");
  addRow(feed, OTHER, { title: "late source's own" });
  addRow(feed, KEY, { title: "fresh" });
  subscribe(feed, "a00", OTHER);
  assert.deepEqual(await run(env), { ran: true, pages: 1, rows: 2 });
});

test("a feed that hangs, fails, refuses or answers wrongly: nothing moves, the word is kept, and the call ends in time", async () => {
  const { feed, env } = oneSource();
  const good = await env.FEED.pull({ token: TOKENS.a00, positions: {} });
  const late = [];
  const bad = {
    timeout: () => new Promise((resolve) => { late.push(() => resolve(good)); }),
    feed_error: async () => { throw new Error("src_one000000001 secret"); },
    refused: async () => null,
    bad_answer: async () => ({ ...good, copy: "a99" }),
  };
  for (const [word, pull] of Object.entries(bad)) {
    const t = Date.now();
    const { out, lines } = await quiet(() => feedPull({ ...env, FEED: { pull } }, guard, { callMs: 30, runMs: 60 }));
    assert.deepEqual(out, { ran: true, pages: 0, rows: 0, reason: word });
    assert.ok(Date.now() - t < 5000);
    assert.ok(!lines.join().includes("secret") && !lines.join().includes(KEY));
    assert.ok(meta(env.NEWS).feed_last_error.endsWith(` ${word}`));
    assert.equal(meta(env.NEWS).feed_last_ok_at, undefined, "silence shows");
  }
  // The late answer arrives now: dropped.
  late.forEach((f) => f());
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual([urls(env.NEWS), env.NEWS.rows("SELECT * FROM mirror_sources")], [[], []]);
  for (const [over, word] of [[{ FEED: undefined }, "no_feed"], [{ FEED_TOKEN: undefined }, "no_token"]]) assert.equal((await run({ ...env, ...over })).reason, word);
  assert.equal((await run(env)).rows, 3, "and the feed back, everything arrives");
  assert.ok(feed);
});

test("an answer is taken only whole: another copy's id, or a row, a position or health for a source not listed, is refused", async () => {
  const { env } = oneSource();
  const a = await env.FEED.pull({ token: TOKENS.a00, positions: {} });
  assert.equal(goodAnswer(a, "a00"), true);
  const row = a.rows[0], src = a.sources[0];
  for (const over of [{ copy: "a99" }, { copy: undefined }, { rows: [{ ...row, source_key: OTHER }] }, { positions: { [OTHER]: 1 } }, { positions: { [KEY]: -1 } },
    { positions: { [KEY]: "9" } }, { positions: null }, { health: [{ ...a.health[0], source_key: OTHER }] }, { more: undefined }, { rows: null }, { sources: [src, src] },
    { sources: [{ ...src, status: "removed" }] }, { sources: [{ ...src, first_poll_at: 5 }] }, { sources: [] }, { rows: [{ ...row, pool_id: 0 }] },
    { rows: [{ ...row, first_seen: null }] }, { rows: Array(201).fill(row) }]) assert.equal(goodAnswer({ ...a, ...over }, "a00"), false, JSON.stringify(over).slice(0, 80));
  for (const v of [undefined, "x", []]) assert.equal(goodAnswer(v, "a00"), false);
});

test("a held lease skips the run, and a run gives its lease back", async () => {
  const { env } = oneSource();
  env.DB.db.prepare("INSERT INTO meta (key, value) VALUES ('tick_lease:feed', ?)").run(iso(Date.now() + 60_000));
  assert.deepEqual(await run(env), { ran: false, pages: 0, rows: 0, reason: "lease" });
  env.DB.exec("DELETE FROM meta WHERE key = 'tick_lease:feed'");
  assert.equal((await run(env)).rows, 3);
  assert.deepEqual(env.DB.rows("SELECT * FROM meta WHERE key = 'tick_lease:feed'"), []);
});

// What the feed's contract rules out, and the mirror must survive: each answer is the real one, changed.
test("a feed that answers a lower position or no first poll: the mirror keeps the position and the first poll it has", async () => {
  const { feed, env } = oneSource();
  await run(env);
  const was = source(env.NEWS, KEY);
  assert.deepEqual([was.position, Boolean(was.first_poll_at)], [3, true]);
  addRow(feed, KEY);
  const worse = { pull: async (a) => { const r = await env.FEED.pull(a); return { ...r, positions: { [KEY]: 1 }, sources: r.sources.map((s) => ({ ...s, lane: "program", first_poll_at: null })) }; } };
  assert.deepEqual(await run({ ...env, FEED: worse }), { ran: true, pages: 1, rows: 1 });
  assert.deepEqual(source(env.NEWS, KEY), { ...was, lane: "program" });
});

test("a page with no rows and more to come saves its positions, and the next run starts from them", async () => {
  const { env } = oneSource({ rows: 0 });
  await run(env);
  const sent = [];
  const long = (more) => ({ pull: async (a) => { sent.push(a.positions[KEY]); const r = await env.FEED.pull(a); return { ...r, rows: [], positions: { [KEY]: a.positions[KEY] + 200 }, more }; } });
  assert.deepEqual(await run({ ...env, FEED: long(true) }), { ran: true, pages: PAGES_MAX, rows: 0 });
  assert.equal(source(env.NEWS, KEY).position, PAGES_MAX * 200);
  await run({ ...env, FEED: long(false) });
  assert.deepEqual([sent[0], sent[1], sent.at(-1)], [0, 200, PAGES_MAX * 200]);
});

test("a source this build's catalog does not list is counted in mirror_meta and one log line, and its rows still arrive", async () => {
  const feed = feedEnv();
  for (const k of [OWN[0], KEY, OTHER]) { seedAt(feed, k, ago(60)); addRow(feed, k); }
  subscribe(feed, "a00", OWN[0]);
  const env = copyEnv(feed);
  const flagged = (lines) => lines.filter((l) => l.includes("sources_unknown"));
  const first = await quiet(() => feedPull(env, guard));
  assert.deepEqual([meta(env.NEWS).sources_unknown, flagged(first.lines)], ["0", []]);
  subscribe(feed, "a00", KEY);
  subscribe(feed, "a00", OTHER);
  const { out, lines } = await quiet(() => feedPull(env, guard));
  assert.deepEqual([out, meta(env.NEWS).sources_unknown], [{ ran: true, pages: 1, rows: 2 }, "2"]);
  assert.deepEqual(flagged(lines), ['feed pull {"sources_unknown":2}'], "a count, never a source");
  // Coverage never takes them: what the count is for.
  await quiet(() => ingest(env));
  assert.equal(env.DB.rows("SELECT COUNT(*) AS n FROM items")[0].n, 1);
  const before = changes(env.NEWS);
  assert.deepEqual(flagged((await quiet(() => feedPull(env, guard))).lines), [], "said once");
  assert.equal(changes(env.NEWS) - before, 1);
  for (const k of [KEY, OTHER]) setStatus(feed, "a00", k, "removed");
  await run(env);
  assert.equal(meta(env.NEWS).sources_unknown, "0");
});

test("a paused source the catalog does not list is not counted until it delivers", async () => {
  const feed = feedEnv();
  subscribe(feed, "a00", KEY, { origin: "ask", status: "paused" });
  const env = copyEnv(feed);
  await run(env);
  assert.equal(meta(env.NEWS).sources_unknown, "0");
  setStatus(feed, "a00", KEY, "trial");
  await run(env);
  assert.equal(meta(env.NEWS).sources_unknown, "1");
});

// --- A source again from the day it was followed ----------------------------------------------------------------------
// Two sources with words, each with a kite the words left out, and one more that has none.
async function narrowed() {
  const feed = feedEnv();
  for (const k of [KEY, OTHER]) {
    subscribe(feed, "a00", k, { terms: ["drone"], start_at: ago(10), subscribed_at: ago(5) });
    seedAt(feed, k, ago(60));
    addRow(feed, k, { title: `old kite ${k}`, first_seen: ago(20) });
    for (const what of ["kite", "drone"]) addRow(feed, k, { title: `${what} ${k}`, first_seen: ago(3) });
  }
  const env = copyEnv(feed);
  assert.equal((await run(env)).rows, 2);
  const titles = () => env.NEWS.rows("SELECT title FROM items ORDER BY id").map((r) => r.title);
  return { feed, env, titles, take: () => env.FEED.change({ token: TOKENS.a00, source_key: KEY, do: "take_everything" }), marks: () => env.DB.rows("SELECT key FROM meta WHERE key LIKE 'feed_%'").map((r) => r.key) };
}

test("rewind: what a source's words left out comes after all, from the day it was followed; nothing twice, and no other source moves", async () => {
  const { env, titles, take, marks } = await narrowed();
  const was = titles(), other = source(env.NEWS, OTHER);
  assert.deepEqual((await take()).before.words, ["drone"]);
  assert.deepEqual([(await run(env)).rows, titles()], [0, was], "without a rewind the position is past them");
  await env.DB.batch([askRewind(env.DB, KEY), askRewind(env.DB, KEY)]);
  assert.deepEqual([(await run(env)).rows, titles(), marks()], [1, [...was, `kite ${KEY}`], []]);
  assert.deepEqual([source(env.NEWS, KEY).position, source(env.NEWS, OTHER)], [6, other]);
  const before = changes(env.NEWS);
  await run(env);
  assert.equal(changes(env.NEWS) - before, 1, "a quiet run writes one row again");
});

test("rewind: kept through a held lease, a feed that does not answer and a run that stops half way", async () => {
  const { env, titles, take, marks } = await narrowed();
  await take();
  await askRewind(env.DB, KEY).run();
  const lease = iso(Date.now() + 60_000);
  env.DB.db.prepare("INSERT INTO meta (key, value) VALUES ('tick_lease:feed', ?)").run(lease);
  assert.equal((await run(env)).reason, "lease");
  assert.deepEqual([marks().length, source(env.NEWS, KEY).position], [1, 6]);
  env.DB.exec("DELETE FROM meta WHERE key = 'tick_lease:feed'");
  // The position is written, and the run stops before the row is deleted: the next one does it again.
  const db = tap(env.DB), stops = { ...db, prepare: (sql) => { if (sql.startsWith("DELETE FROM meta WHERE key IN")) throw new Error("stopped"); return db.prepare(sql); } };
  assert.equal((await run({ ...env, DB: stops })).reason, "write_failed");
  assert.deepEqual([marks().length, source(env.NEWS, KEY).position], [1, 0]);
  assert.equal((await run({ ...env, FEED: { pull: async () => { throw new Error("made up"); } } })).reason, "feed_error");
  assert.deepEqual([marks().length, source(env.NEWS, KEY).position], [0, 0], "the position itself keeps it from here");
  assert.equal((await run(env)).rows, 1);
  assert.equal(titles().at(-1), `kite ${KEY}`);
  // One the mirror does not hold is no error.
  await askRewind(env.DB, "src_nobody000001").run();
  assert.deepEqual([await run(env), marks()], [{ ran: true, pages: 1, rows: 0 }, []]);
});

test("a page is all or nothing: a write that fails leaves no row and no position, and the next run stores it once", async () => {
  const { env } = oneSource();
  const real = env.NEWS;
  let batches = 0;
  const failing = { ...tap(real), batch: async (s) => { if (++batches > 1) { await tap(real).batch([...s, { raw: real.prepare("INSERT INTO no_table VALUES (1)") }]); } return tap(real).batch(s); } };
  assert.equal((await run({ ...env, NEWS: failing })).reason, "write_failed");
  assert.deepEqual([urls(real), real.rows("SELECT * FROM mirror_sources")], [[], []]);
  assert.equal((await run(env)).rows, 3);
});

test("the mirror only ever grows: no update, delete or replacing insert changes an article or its number, or the sealed id", () => {
  const news = mirrorDb();
  const put = (word, id, pool, key, url, title) => news.db.prepare(`INSERT ${word} INTO items (id, pool_id, source_key, url, title, first_seen) VALUES (?, ?, ?, ?, ?, 't')`).run(id, pool, key, url, title);
  put("", null, 7, "k", "u", "first");
  const rows = () => news.rows("SELECT id, pool_id, title FROM items ORDER BY id").map((r) => Object.values(r));
  for (const word of ["OR REPLACE", "OR IGNORE", ""]) {
    put(word, null, 7, "k2", "u2", "same pool id");
    put(word, null, 8, "k", "u", "same address");
    put(word, 1, 9, "k3", "u3", "same id");
  }
  assert.deepEqual(rows(), [[1, 7, "first"]]);
  assert.throws(() => news.exec("UPDATE items SET title = 'x'"), /only ever added to/);
  assert.throws(() => news.exec("DELETE FROM items"), /only ever added to/);
  put("OR IGNORE", null, 10, "k", "u4", "second");
  assert.deepEqual(rows(), [[1, 7, "first"], [2, 10, "second"]], "a skipped row uses up no number");
  for (const sql of ["INSERT OR REPLACE INTO copy_identity VALUES (1, 'a99', 'mirror', 't')", "INSERT OR IGNORE INTO copy_identity VALUES (1, 'a99', 'mirror', 't')",
    "INSERT INTO copy_identity VALUES (1, 'a99', 'mirror', 't')", "UPDATE copy_identity SET copy_id = 'a99'", "DELETE FROM copy_identity"]) assert.throws(() => news.exec(sql), /sealed/, sql);
  assert.equal(news.rows("SELECT copy_id FROM copy_identity")[0].copy_id, "a00");
});

// --- A feed that says to wait ------------------------------------------------------------------------------------------
// a77 is neither test copy: its list is loaded and it holds positions when the feed starts to take test copies only.
async function onHold() {
  const feed = feedEnv({ copies: ["a00", "a99", "a77"] });
  for (const c of ["a00", "a77"]) subscribe(feed, c, KEY, { lane: "covered_release" });
  seedAt(feed, KEY, ago(60));
  for (let i = 0; i < 3; i++) addRow(feed, KEY);
  health(feed, KEY, { last_ok: iso(Date.now()) });
  const env = copyEnv(feed, "a77");
  assert.equal((await run(env)).rows, 3);
  const at = (key, min) => env.NEWS.db.prepare("UPDATE mirror_meta SET value = ? WHERE key = ?").run(iso(Date.now() - min * 60_000), key);
  return { feed, env, at };
}
const kept = (news) => ["items", "mirror_sources", "source_state"].map((t) => news.rows(`SELECT * FROM ${t}`).map((r) => ({ ...r })));

test("hold: the copy keeps only when it began and that the feed answered; its position does not move, and nothing is lost after", async () => {
  const { feed, env, at } = await onHold();
  const was = kept(env.NEWS);
  feed.TEST_COPIES_ONLY = "on";
  addRow(feed, KEY, { title: "meanwhile" });
  at("feed_last_ok_at", 3);
  let before = changes(env.NEWS);
  assert.deepEqual(await run(env), { ran: true, pages: 0, rows: 0, reason: "hold" });
  assert.equal(changes(env.NEWS) - before, 2);
  const since = meta(env.NEWS).feed_hold_since;
  assert.ok(Date.now() - Date.parse(since) < 5000 && meta(env.NEWS).feed_last_ok_at === since && !("feed_last_error" in meta(env.NEWS)));
  await new Promise((r) => setTimeout(r, 5));
  before = changes(env.NEWS);
  await run(env);
  assert.deepEqual([changes(env.NEWS) - before, meta(env.NEWS).feed_hold_since, meta(env.NEWS).feed_last_ok_at > since], [1, since, true], "the start stays, the stamp moves on");
  assert.deepEqual(kept(env.NEWS), was);
  // A test copy reads on meanwhile.
  assert.equal((await run(copyEnv(feed, "a00"))).rows, 4);
  assert.deepEqual([(await feedOps(env)).feed_hold_since, (await feedOps(env)).feed_pulled], [since, true]);

  feed.TEST_COPIES_ONLY = "off";
  assert.deepEqual(await run(env), { ran: true, pages: 1, rows: 1 });
  assert.equal(env.NEWS.rows("SELECT title FROM items ORDER BY id DESC LIMIT 1")[0].title, "meanwhile");
  assert.equal(source(env.NEWS, KEY).position, 4);
  assert.ok(!("feed_hold_since" in meta(env.NEWS)));
  assert.equal((await feedOps(env)).feed_hold_since, null);
  before = changes(env.NEWS);
  await run(env);
  assert.equal(changes(env.NEWS) - before, 1, "a quiet run writes one row again");
});

test("hold: after an hour it is no longer stamped and is kept as the error; a failure in between does not start the hour again", async () => {
  const { feed, env, at } = await onHold();
  feed.TEST_COPIES_ONLY = "on";
  await run(env);
  at("feed_hold_since", HOLD_MS / 60_000 - 1);
  at("feed_last_ok_at", 1);
  let was = meta(env.NEWS);
  assert.equal((await run({ ...env, FEED: { pull: async () => null } })).reason, "refused");
  assert.equal(meta(env.NEWS).feed_hold_since, was.feed_hold_since);
  await run(env);
  assert.ok(meta(env.NEWS).feed_last_ok_at > was.feed_last_ok_at, "59 minutes: stamped");
  at("feed_hold_since", HOLD_MS / 60_000 + 1);
  was = meta(env.NEWS);
  assert.deepEqual(await run(env), { ran: true, pages: 0, rows: 0, reason: "hold" });
  assert.deepEqual([meta(env.NEWS).feed_last_ok_at, meta(env.NEWS).feed_hold_since], [was.feed_last_ok_at, was.feed_hold_since]);
  assert.match(meta(env.NEWS).feed_last_error, /^\d{4}-\S+Z hold$/);
});

test("hold: a copy that never had a page says so, and only this copy's exact answer is a hold", async () => {
  const { feed, env } = await onHold();
  const fresh = copyEnv(feed, "a77");
  feed.TEST_COPIES_ONLY = "on";
  await run(fresh);
  const f = await feedOps(fresh);
  assert.deepEqual([f.feed_pulled, f.feed_last_ok_at === f.feed_hold_since], [false, true]);
  assert.equal(isHold({ copy: "a77", hold: true }, "a77"), true);
  for (const a of [{ copy: "a99", hold: true }, { hold: true }, { copy: "a77", hold: "on" }, { copy: "a77", hold: true, rows: [] }, { copy: "a77" }, [], null, "hold"]) assert.equal(isHold(a, "a77"), false, JSON.stringify(a));
  for (const a of [{ copy: "a99", hold: true }, { copy: "a77", hold: true, rows: [] }]) assert.equal((await run({ ...env, FEED: { pull: async () => a } })).reason, "bad_answer");
});

// --- With the real ingest --------------------------------------------------------------------------------------------
const stored = (env) => env.DB.rows("SELECT url, state, skip_reason, admit FROM items ORDER BY nm_rowid").map((r) => ({ ...r }));
async function tick(env) {
  const r = await run(env);
  await quiet(async () => { await ingest(env); await ingestAux(env); });
  return r;
}

test("ingest files a late source's history by its true first poll, not by the oldest row the mirror holds", async () => {
  const [key] = OWN;
  const feed = feedEnv();
  seedAt(feed, key, ago(60));
  const old = addRow(feed, key, { first_seen: ago(60), published: ago(60) });
  for (let d = 10; d > 0; d--) addRow(feed, key, { first_seen: ago(d), published: null });
  subscribe(feed, "a00", key);
  const env = copyEnv(feed);
  const news = tap(env.NEWS);
  env.NEWS = news;
  assert.equal((await tick(env)).rows, 10);
  assert.ok(old);
  const first = await sourceFirstSeen(news, [key, "src_unknown"]);
  assert.deepEqual([first.get(key), first.get("src_unknown")], [source(env.NEWS, key).first_poll_at, undefined]);
  assert.ok(news.log.some((s) => s.startsWith("SELECT source_key, first_poll_at AS f FROM mirror_sources")));
  assert.ok(!news.log.some((s) => /MIN\(first_seen\)/.test(s)));
  assert.equal(stored(env).length, 10);
  assert.ok(stored(env).every((r) => r.skip_reason !== "archive_seed"), "no delivered row is taken for the first poll");
});

// Both databases put back from files, as a restore does.
const copyOf = (d1, make) => {
  const back = make();
  for (const { name } of back.rows("SELECT name FROM sqlite_master WHERE type = 'trigger'")) back.exec(`DROP TRIGGER "${name}"`);
  for (const { name } of d1.rows("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")) {
    back.exec(`DELETE FROM "${name}"`);
    for (const r of d1.rows(`SELECT * FROM "${name}"`)) back.db.prepare(`INSERT INTO "${name}" (${Object.keys(r).map((c) => `"${c}"`).join(",")}) VALUES (${Object.keys(r).map(() => "?").join(",")})`).run(...Object.values(r));
  }
  back.exec("DELETE FROM sqlite_sequence");
  for (const r of d1.rows("SELECT name, seq FROM sqlite_sequence")) back.db.prepare("INSERT INTO sqlite_sequence (name, seq) VALUES (?, ?)").run(r.name, r.seq);
  for (const { sql } of d1.rows("SELECT sql FROM sqlite_master WHERE type = 'trigger'")) back.exec(sql);
  return back;
};
const save = (env) => ({ DB: copyOf(env.DB, zenithDb), NEWS: copyOf(env.NEWS, () => mirrorDb("a00", { sealed: false })) });
function ownSource() {
  const feed = feedEnv();
  seedAt(feed, OWN[0], ago(60));
  subscribe(feed, "a00", OWN[0]);
  const add = (n) => { for (let i = 0; i < n; i++) addRow(feed, OWN[0]); };
  return { feed, add, all: () => feed.POOL.rows("SELECT url FROM items ORDER BY id").map((r) => r.url) };
}

test("a pair put back together ingests every article once, the next one included, with its sequence row or without", async () => {
  for (const lost of [false, true]) {
    const { feed, add, all } = ownSource();
    const env = copyEnv(feed);
    add(5);
    await tick(env);
    const kept = save(env);
    add(4);
    await tick(env);
    assert.equal(stored(env).length, 9);
    if (lost) kept.NEWS.exec("DELETE FROM sqlite_sequence WHERE name = 'items'");
    const back = { ...env, ...kept };
    add(1);
    const r = await tick(back);
    assert.deepEqual([r.rows, r.reason], [5, undefined]);
    assert.deepEqual(stored(back).map((x) => x.url), all(), "each once, in order");
    assert.deepEqual(back.NEWS.rows("SELECT id FROM items ORDER BY id").map((x) => x.id), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    assert.equal((await tick(back)).rows, 0);
    assert.equal(stored(back).length, 10);
  }
});

test("a crash between the mirror's write and ingest loses nothing and repeats nothing", async () => {
  const { feed, add, all } = ownSource();
  const env = copyEnv(feed);
  add(3);
  await run(env); // the run ends here
  add(2);
  await tick(env);
  assert.deepEqual(stored(env).map((x) => x.url), all());
});

test("a mirror put back alone: its rows are numbered past what ingest has read, pair_gap is recorded, and nothing is lost", async () => {
  const { feed, add, all } = ownSource();
  const env = copyEnv(feed);
  add(3);
  await tick(env);
  const kept = save(env);
  add(3);
  await tick(env);
  const before = new Set(stored(env).map((x) => x.url));
  const back = { ...env, NEWS: kept.NEWS };
  add(2); // these two would take numbers 4 and 5, which ingest has passed
  const r = await tick(back);
  assert.deepEqual([r.rows, r.reason], [5, "pair_gap"]);
  assert.match(meta(back.NEWS).feed_last_error, / pair_gap$/);
  assert.deepEqual(back.NEWS.rows("SELECT id FROM items ORDER BY id").map((x) => x.id), [1, 2, 3, 7, 8, 9, 10, 11]);
  assert.equal(before.size, 6);
  assert.deepEqual([...new Set(stored(back).map((x) => x.url))].sort(), all().sort(), "every article is there");
  add(1);
  assert.deepEqual(await tick(back), { ran: true, pages: 1, rows: 1 }, "and the next run is an ordinary one");
  // The cursors cannot be read: the run goes on as usual.
  const deaf = { ...back, DB: { ...tap(back.DB), prepare: (sql) => { if (/aux_nm_cursor/.test(sql)) throw new Error("x"); return back.DB.prepare(sql); }, batch: (s) => back.DB.batch(s) } };
  add(1);
  assert.equal((await run(deaf)).rows, 1);
});
