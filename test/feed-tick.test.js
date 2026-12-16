// The two places a tick pulls the feed (index.js scheduled), before ingest on the full tick and on the minute tick.
// index.js does not hold those lines yet, so this test adds them to a copy of it in a temp folder and runs that. With
// the switch unset both ticks send the same statements in the same order as with a pull that does nothing; in a copy,
// one minute tick brings a pool row all the way to the grading queue.
import test from "node:test";
import assert from "node:assert/strict";
import { loadWorker } from "./helpers/worker.js";
import { hookJsonImports, zenithDb, newsDb } from "./helpers/worker-env.js";
import { feedEnv, subscribe, addRow, seedAt, binding, mirrorDb, tap, quiet, iso, DAY, TOKENS } from "./helpers/feed.js";
import { guard } from "./stubs/copy-guard.js";

hookJsonImports();
const COVERED = (await import("../worker/src/covered.json", { with: { type: "json" } })).default;
const OWN = Object.keys(COVERED.sources).find((k) => !k.startsWith("edgar_"));
// A rival's newsroom: a row of its first poll is held (seed_fresh), a later one is not.
const PEER = Object.keys(COVERED.counterparty).find((k) => !k.startsWith("edgar_") && COVERED.counterparty[k].role === "rival" && !COVERED.counterparty[k].tag_affects);
globalThis.synGuard = guard;

const once = (code, from, to) => { assert.equal(code.split(from).length, 2, `one place: ${from.slice(0, 60)}`); return code.replace(from, () => to); };
const wired = (pull) => loadWorker({ patch: (f, code) => {
  if (f !== "index.js") return code;
  const head = pull ? 'import { feedPull } from "./feed-pull.js";\n' : "const feedPull = async () => {};\n";
  const full = once(code, "const tickStart = Date.now();\n      let cov = null", "await feedPull(env, globalThis.synGuard);\n      const tickStart = Date.now();\n      let cov = null");
  return head + once(full, "ctx.waitUntil(minuteTick(env, { tickStart: Date.now(), deps: MINUTE_DEPS })",
    "ctx.waitUntil(feedPull(env, globalThis.synGuard).then(() => minuteTick(env, { tickStart: Date.now(), deps: MINUTE_DEPS }))");
} });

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

test("the main Worker: both ticks send the same statements and log lines with the pull wired in as without it", async () => {
  const trail = async (worker) => {
    const DB = zenithDb(), NEWS = newsDb();
    DB.exec(CURSORS);
    for (const d of [40, 0]) NEWS.db.prepare("INSERT INTO items (source_key, url, title, published, first_seen, notified) VALUES (?, ?, 'TST', ?, ?, 1)").run(OWN, `https://example.com/${d}`, iso(Date.now() - d * DAY), iso(Date.now() - d * DAY));
    const env = { DB: tap(DB), NEWS: tap(NEWS), MINUTE_TICK: "on" }, labels = [];
    for (const at of [FULL, MINUTE]) labels.push((await tick(worker, env, at)).lines.map((l) => l.split(" {")[0]));
    assert.equal(DB.rows("SELECT COUNT(*) AS n FROM items")[0].n, 2);
    return { db: env.DB.log, news: env.NEWS.log, labels };
  };
  const [withPull, without] = [await trail(await wired(true)), await trail(await wired(false))];
  assert.ok(withPull.db.length > 50);
  assert.deepEqual(withPull, without);
});

test("a copy: one minute tick, or one full tick, brings a pool row to the queue; a feed that fails never stops ingest", async () => {
  const worker = await wired(true);
  for (const at of [MINUTE, FULL]) {
    const feed = feedEnv();
    subscribe(feed, "a00", OWN, { lane: "covered_release" });
    subscribe(feed, "a00", PEER);
    for (const k of [OWN, PEER]) seedAt(feed, k, iso(Date.now() - 60 * DAY));
    addRow(feed, OWN, { title: "TST release" });
    addRow(feed, PEER, { title: "Synthetic rival news" });
    const DB = zenithDb();
    DB.exec(CURSORS);
    const env = { DB, NEWS: tap(mirrorDb()), FEED: binding(feed, "a00"), FEED_TOKEN: TOKENS.a00, FEED_PULL: "on", COPY_ID: "a00", MINUTE_TICK: "on" };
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
