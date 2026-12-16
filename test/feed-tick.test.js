// The two places a tick pulls the feed (index.js scheduled), before ingest on the full tick and on the minute tick, run
// on the real index.js. On the main Worker both ticks send the same statements in the same order as without the pull;
// in a copy, behind the real guard, one tick brings a pool row all the way to the grading queue.
import test from "node:test";
import assert from "node:assert/strict";
import { loadWorker } from "./helpers/worker.js";
import { hookJsonImports, zenithDb, newsDb, request, TOKENS as WORKER_TOKENS } from "./helpers/worker-env.js";
import { copyDbs } from "./helpers/copy-dbs.js";
import { feedEnv, subscribe, addRow, seedAt, binding, tap, quiet, iso, DAY, TOKENS } from "./helpers/feed.js";

hookJsonImports();
const COVERED = (await import("../worker/src/covered.json", { with: { type: "json" } })).default;
const OWN = Object.keys(COVERED.sources).find((k) => !k.startsWith("edgar_"));
// A rival's newsroom: a row of its first poll is held (seed_fresh), a later one is not.
const PEER = Object.keys(COVERED.counterparty).find((k) => !k.startsWith("edgar_") && COVERED.counterparty[k].role === "rival" && !COVERED.counterparty[k].tag_affects);

const once = (code, from, to) => { assert.equal(code.split(from).length, 2, `one place: ${from.slice(0, 60)}`); return code.replace(from, () => to); };
// The main Worker as it is, and the same with both calls taken out.
const main = () => loadWorker();
const without = () => loadWorker({ patch: (f, code) => (f !== "index.js" ? code
  : once(once(code, "await feedPull(env);", ""), "feedPull(env).then(() => minuteTick(env, { tickStart: Date.now(), deps: MINUTE_DEPS }))", "minuteTick(env, { tickStart: Date.now(), deps: MINUTE_DEPS })")) });
// The same code as a build of copy a00 bundles it.
const built = () => loadWorker({ patch: (f, code) => (f === "copy-id.generated.js" ? once(code, "BUILD_COPY_ID = null", 'BUILD_COPY_ID = "a00"') : code) });

async function tick(worker, env, at) {
  const real = globalThis.fetch, waits = [];
  globalThis.fetch = async () => new Response("", { status: 404 });
  try {
    return await quiet(async () => {
      await worker.scheduled({ cron: "* * * * *", scheduledTime: at }, env, { waitUntil: (p) => waits.push(p) });
      await Promise.all(waits);
    });
  } finally { globalThis.fetch = real; }
}
const FULL = Date.parse("2026-12-08T15:00:00.000Z"), MINUTE = FULL + 3 * 60_000;
const CURSORS = "INSERT INTO meta (key, value) VALUES ('nm_cursor', '0'), ('aux_nm_cursor', '0'), ('aux_cs_cursor', 'done'), ('aux_rv_cursor', 'done')";

test("the main Worker: both ticks send the same statements and log lines as without the pull", async () => {
  const trail = async (worker) => {
    const DB = zenithDb(), NEWS = newsDb();
    DB.exec(CURSORS);
    for (const d of [40, 0]) NEWS.db.prepare("INSERT INTO items (source_key, url, title, published, first_seen, notified) VALUES (?, ?, 'TST', ?, ?, 1)").run(OWN, `https://example.com/${d}`, iso(Date.now() - d * DAY), iso(Date.now() - d * DAY));
    const env = { DB: tap(DB), NEWS: tap(NEWS), MINUTE_TICK: "on" }, labels = [];
    for (const at of [FULL, MINUTE]) labels.push((await tick(worker, env, at)).lines.map((l) => l.split(" {")[0]));
    assert.equal(DB.rows("SELECT COUNT(*) AS n FROM items")[0].n, 2);
    return { db: env.DB.log, news: env.NEWS.log, labels };
  };
  const [now, before] = [await trail(await main()), await trail(await without())];
  assert.ok(now.db.length > 50);
  assert.deepEqual(now, before);
  assert.ok(!now.db.concat(now.news).some((sql) => /mirror_|tick_lease:feed/.test(sql)));
});

test("a copy: one minute tick, or one full tick, brings a pool row to the queue; a feed that fails never stops ingest", async () => {
  const worker = await built();
  for (const at of [MINUTE, FULL]) {
    const feed = feedEnv();
    subscribe(feed, "a00", OWN, { lane: "covered_release" });
    subscribe(feed, "a00", PEER);
    for (const k of [OWN, PEER]) seedAt(feed, k, iso(Date.now() - 60 * DAY));
    addRow(feed, OWN, { title: "TST release" });
    addRow(feed, PEER, { title: "Synthetic rival news" });
    const { DB, NEWS } = copyDbs("a00");
    DB.exec(CURSORS);
    const env = { DB, NEWS: tap(NEWS), FEED: binding(feed, "a00"), FEED_TOKEN: TOKENS.a00, FEED_PULL: "on", COPY_ID: "a00", MINUTE_TICK: "on" };
    await tick(worker, env, at);
    assert.deepEqual(DB.rows("SELECT nm_rowid, title, state FROM items WHERE source_key = ?", OWN).map((r) => ({ ...r })), [{ nm_rowid: 1, title: "TST release", state: "pending" }]);
    // The rival was in the pool long before: its first row here is news, not a first poll. Ingest asked the mirror for
    // the true first poll, and never took the oldest row the mirror holds.
    assert.deepEqual(DB.rows("SELECT title, state, admit FROM items WHERE source_key = ?1 AND state = 'pending' UNION ALL SELECT title, state, admit FROM aux_items WHERE source_key = ?1", PEER).map((r) => ({ ...r })),
      [{ title: "Synthetic rival news", state: "pending", admit: null }]);
    assert.ok(env.NEWS.log.some((s) => s.startsWith("SELECT source_key, first_poll_at AS f FROM mirror_sources")));
    assert.ok(!env.NEWS.log.some((s) => /MIN\(first_seen\)/.test(s)));
    const before = DB.rows("SELECT value FROM meta WHERE key = 'last_ingest_at'")[0].value;
    env.NEWS.db.prepare("INSERT INTO items (pool_id, source_key, url, title, published, first_seen) VALUES (900, ?, 'https://example.com/waiting', 'TST waiting', ?, ?)").run(OWN, iso(Date.now()), iso(Date.now()));
    env.FEED = { pull: async () => { throw new Error("down"); } };
    await tick(worker, env, at);
    assert.equal(DB.rows("SELECT COUNT(*) AS n FROM items WHERE source_key = ?", OWN)[0].n, 2, "what the mirror already held is ingested");
    assert.ok(DB.rows("SELECT value FROM meta WHERE key = 'last_ingest_at'")[0].value >= before);
  }
});

test("a copy: an ingest with no pull before it reads the true first poll from the mirror, never the oldest row", async () => {
  for (const [path, state] of [["/v1/admin/ingest", "held lease"], ["/v1/admin/ingest", "pull off"], ["/v1/admin/aux-ingest", "held lease"], ["/v1/admin/aux-ingest", "pull off"]]) {
    const worker = await built(); // a fresh isolate: nothing has marked the binding
    const { DB, NEWS } = copyDbs("a00");
    DB.exec(CURSORS);
    const env = { ...WORKER_TOKENS, DB, NEWS: tap(NEWS), FEED: binding(feedEnv(), "a00"), FEED_TOKEN: TOKENS.a00, FEED_PULL: state === "pull off" ? "off" : "on", COPY_ID: "a00", MINUTE_TICK: "on" };
    // A source the pool has read for two months, followed since today: its first row here is news.
    NEWS.db.prepare("INSERT INTO mirror_sources VALUES (?, 1, 'aux_fast', 'active', ?, ?, ?)").run(PEER, iso(Date.now() - DAY), iso(Date.now() - DAY), iso(Date.now() - 60 * DAY));
    NEWS.db.prepare("INSERT INTO items (pool_id, source_key, url, title, published, first_seen) VALUES (1, ?, 'https://example.com/late', 'Synthetic rival news', ?, ?)").run(PEER, iso(Date.now()), iso(Date.now()));
    if (state === "held lease") DB.db.prepare("INSERT INTO meta (key, value) VALUES ('tick_lease:feed', ?)").run(iso(Date.now() + 60_000));
    const r = (await quiet(() => request(worker, env, "POST", path))).out;
    assert.equal(r.status, 200, `${path} ${JSON.stringify(r.body)}`);
    const T = path.includes("aux") ? "aux_items" : "items";
    assert.deepEqual(DB.rows(`SELECT admit FROM ${T} WHERE source_key = ? AND admit IS NOT NULL`, PEER), [], `${path}, ${state}: not filed as a first poll`);
    assert.equal(DB.rows(`SELECT COUNT(*) AS n FROM ${T} WHERE source_key = ?`, PEER)[0].n, 1, `${path}, ${state}`);
    assert.ok(env.NEWS.log.some((sql) => sql.startsWith("SELECT source_key, first_poll_at AS f FROM mirror_sources")), `${path}, ${state}`);
    assert.ok(!env.NEWS.log.some((sql) => /MIN\(first_seen\)/.test(sql)));
  }
});

test("GET /v1/ops: the main Worker's answer has no feed key and reads no mirror table", async () => {
  const env = { ...WORKER_TOKENS, DB: zenithDb(), NEWS: tap(newsDb()), MINUTE_TICK: "on" };
  const r = await request(await main(), env, "GET", "/v1/ops");
  assert.equal(r.status, 200);
  assert.ok(!("feed" in r.body));
  assert.ok(!env.NEWS.log.some((sql) => /mirror_meta/.test(sql)));
});
