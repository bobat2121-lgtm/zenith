// The copy guard: a private copy wired to a wrong database, mirror or bundle refuses every request and tick; the main
// Zenith runs exactly as it would without the guard. Also the sealed identity row, the tick minute and the SEC pace.
// Made-up copies a00 and a99, example.com, TST.
import test from "node:test";
import assert from "node:assert/strict";
import { hookJsonImports, zenithDb, newsDb, FakeD1, TOKENS } from "./helpers/worker-env.js";
import { hookCloudflareWorkers } from "./helpers/cloudflare-workers.js";
import { copyDbs, identitySql, sealRow } from "./helpers/copy-dbs.js";
import { measuredGap } from "./helpers/sec-pace.js";

hookJsonImports();
hookCloudflareWorkers(); // main.js exports the sign-in gate's entrypoint
const { makeGuard, IDENTITY_SQL, COPY_HEADER, RECHECK_MS, OWNER_READ_MS } = await import("../worker/src/copy-guard.js");
const index = await import("../worker/src/index.js");
const main = await import("../worker/src/main.js");
const { tickKind, tickOffset } = await import("../worker/src/minute-tick.js");
const { bindSecGap } = await import("../worker/src/excerpt.js");

const worker = index.default;
const BASE = "https://zenith.example.com";
// waitUntil's work, awaited by settled(), so that no statement escapes a comparison.
const later = [];
const CTX = { waitUntil(p) { later.push(Promise.resolve(p).catch(() => {})); }, passThroughOnException() {} };
const settled = async () => { while (later.length) await later.shift(); };
const AT = Date.UTC(2026, 11, 15, 12, 6); // minute 6: a00's full tick
const TICKS = [["* * * * *", AT], ["* * * * *", AT + 60_000], ["0 11,12 * * *", AT], ["30 21,22 * * *", AT], ["0 12,13 * * mon", AT]];
const ROUTES = [...Object.keys(index.ALLOW).map((k) => k.split(" ")), ["GET", "/health"], ["GET", "/"], ["GET", "/p"], ["GET", "/p/today"], ["GET", "/p/login"],
  ["POST", "/p/login"], ["GET", "/m"], ["GET", "/s/anything"], ["GET", "/no/such/page"]];

// A database that records what it is asked, over a real one.
function watched(db) {
  const seen = [];
  return { seen, db: db.db, prepare: (sql) => { seen.push(sql); return db.prepare(sql); }, batch: (s) => { seen.push("batch"); return db.batch(s); }, exec: (s) => db.exec(s) };
}
const failing = (message) => ({ prepare: () => ({ bind() { return this; }, first: async () => { throw new Error(message); }, all: async () => { throw new Error(message); }, run: async () => { throw new Error(message); } }) });
async function quiet(fn) {
  const keep = { error: console.error, log: console.log, warn: console.warn, fetch: globalThis.fetch };
  const lines = [], fetched = [];
  console.error = console.log = console.warn = (...a) => lines.push(a.join(" "));
  globalThis.fetch = async (u) => { fetched.push(String(u?.url ?? u)); return new Response("", { status: 404 }); };
  try { const out = await fn(); await settled(); return { out, lines, fetched }; }
  finally { Object.assign(console, { error: keep.error, log: keep.log, warn: keep.warn }); globalThis.fetch = keep.fetch; }
}
const call = (w, env, method, path, token = TOKENS.ADMIN_TOKEN) => w.fetch(new Request(`${BASE}${path}`, { method, headers: { authorization: `Bearer ${token}` },
  ...(method === "POST" ? { body: "{}" } : {}) }), env, CTX);
const copyEnv = (dbs, over = {}) => ({ ...TOKENS, ...dbs, COPY_ID: "a00", TICK_OFFSET_MIN: "1", MINUTE_TICK: "on", WORKER_NAME: "zn-0a0b0c0d0e0f", ...over });

// --- The copy refuses ----------------------------------------------------------------------------------------------
const a00 = () => copyDbs("a00"), a99 = () => copyDbs("a99");
const CASES = {
  "another copy's database": ["a00", () => copyEnv({ DB: a99().DB, NEWS: a00().NEWS }), "core_db"],
  "another copy's mirror": ["a00", () => copyEnv({ DB: a00().DB, NEWS: a99().NEWS }), "mirror_db"],
  "its two databases swapped": ["a00", () => { const d = a00(); return copyEnv({ DB: d.NEWS, NEWS: d.DB }); }, "core_db"],
  "another copy's bundle": ["a99", () => copyEnv(a00()), "build"],
  "no COPY_ID": ["a00", () => copyEnv(a00(), { COPY_ID: undefined }), "config"],
  "databases that were never sealed": ["a00", () => copyEnv(copyDbs("a00", { sealed: false })), "core_db"],
  "a database error": ["a00", () => copyEnv({ DB: a00().DB, NEWS: failing("D1_ERROR: internal error") }), "db_error"],
  "the main bundle on a copy's database": [null, () => ({ ...TOKENS, ...a00() }), "core_db"],
  "a copy's bundle on the main database": ["a00", () => copyEnv({ DB: zenithDb(), NEWS: newsDb() }), "core_db"],
  "a COPY_ID that is no id": ["a00", () => copyEnv(a00(), { COPY_ID: "A00" }), "config"],
  "the main bundle with a COPY_ID": [null, () => copyEnv(a00()), "build"],
};
for (const [name, [build, envOf, reason]] of Object.entries(CASES)) {
  test(`copy guard: ${name}: every route and every tick is refused (${reason})`, async () => {
    const { guardWorker } = makeGuard(build);
    const guarded = guardWorker(worker);
    const env = envOf();
    const dbs = { DB: watched(env.DB), NEWS: watched(env.NEWS) };
    const e = { ...env, ...dbs };
    // The main Zenith's own /health never reads a database, so it is the one route that answers there.
    const ownerMode = !build && !env.COPY_ID;
    const { lines, fetched } = await quiet(async () => {
      for (const [method, path] of ROUTES) {
        if (ownerMode && path === "/health") continue;
        const r = await call(guarded, e, method, path);
        assert.equal(r.status, 503, `${method} ${path}`);
        assert.deepEqual(await r.json(), { error: "copy_mismatch", reason }, `${method} ${path}`);
      }
      for (const [cron, scheduledTime] of TICKS) await guarded.scheduled({ cron, scheduledTime }, e, CTX);
    });
    assert.deepEqual(fetched, [], "nothing is fetched");
    assert.equal(lines.length, TICKS.length, "one line a tick");
    for (const l of lines) assert.equal(l, `copy guard ${JSON.stringify({ refused: reason })}`);
    for (const db of Object.values(dbs)) assert.ok(db.seen.every((s) => s === IDENTITY_SQL), "only the identity is read");
  });
}

test("copy guard: an unsealed mirror, an identity table that is missing, and a kind that does not fit", async () => {
  const bare = new FakeD1();
  const ask = async (dbs) => (await makeGuard("a00").copyGuard(copyEnv(dbs))).reason;
  assert.equal(await ask({ DB: a00().DB, NEWS: newsDb() }), "mirror_db");
  assert.equal(await ask({ DB: bare, NEWS: a00().NEWS }), "core_db");
  const wrong = newsDb(); wrong.exec(identitySql()); sealRow(wrong, "a00", "core");
  assert.equal(await ask({ DB: a00().DB, NEWS: wrong }), "mirror_db");
});

test("copy guard: a right copy answers, names itself on /health only, and reads its identity once", async () => {
  const { guardWorker, copyGuard } = makeGuard("a00");
  const guarded = guardWorker(worker);
  const d = a00();
  const env = copyEnv({ DB: watched(d.DB), NEWS: watched(d.NEWS) });
  const health = await call(guarded, env, "GET", "/health");
  assert.equal(health.status, 200);
  assert.equal(health.headers.get(COPY_HEADER), "zn-0a0b0c0d0e0f");
  const body = await health.json();
  assert.equal(body.ok, true);
  assert.doesNotMatch(JSON.stringify([[...health.headers], body]), /\ba00\b/, "a public answer never says which copy it is");
  assert.equal((await call(guarded, { ...env, WORKER_NAME: undefined }, "GET", "/health")).headers.get(COPY_HEADER), null);
  const stats = await call(guarded, env, "GET", "/v1/stats");
  assert.equal(stats.status, 200);
  assert.equal(stats.headers.get(COPY_HEADER), null);
  assert.equal((await call(guarded, env, "GET", "/v1/stats", "no-such-token")).status, 401, "the Worker's own sign-in still stands");
  assert.deepEqual(await copyGuard(env), { ok: true, copy_id: "a00", reason: null });
  for (const db of [env.DB, env.NEWS]) assert.equal(db.seen.filter((s) => s === IDENTITY_SQL).length, 1);
  d.NEWS.exec("INSERT INTO items (pool_id, source_key, url, title, first_seen) VALUES (1, 'syn_none', 'https://example.com/1', 'TST news', '2026-12-15T12:00:00.000Z')");
  const tick = await quiet(() => guarded.scheduled({ cron: "* * * * *", scheduledTime: AT }, env, CTX));
  assert.ok(tick.lines.some((l) => l.startsWith("ingest ")) && tick.lines.some((l) => l.startsWith("enrich ")), "minute 6 is the full tick of a copy with offset 1");
});

test("copy guard: a refusal is looked at again after 30 seconds", async () => {
  let t = 1_000;
  const d = copyDbs("a00", { sealed: false });
  const { copyGuard } = makeGuard("a00", { now: () => t });
  assert.equal((await copyGuard(copyEnv(d))).reason, "core_db");
  sealRow(d.DB, "a00", "core"); sealRow(d.NEWS, "a00", "mirror");
  t += RECHECK_MS - 1;
  assert.equal((await copyGuard(copyEnv(d))).ok, false);
  t += 2;
  assert.equal((await copyGuard(copyEnv(d))).ok, true);
});

test("copy guard: an ok holds only for the databases it was given for: after a swap every route and tick is refused and nothing is written", async () => {
  for (const [name, swap, reason] of [["core", (o) => ({ DB: o.DB }), "core_db"], ["mirror", (o) => ({ NEWS: o.NEWS }), "mirror_db"], ["both", (o) => o, "core_db"], ["both and the id", (o) => ({ ...o, COPY_ID: "a99" }), "build"]]) {
    const guarded = makeGuard("a00").guardWorker(worker), env = copyEnv(a00());
    assert.equal((await call(guarded, env, "GET", "/v1/stats")).status, 200, name);
    const other = a99(), seen = { DB: watched(other.DB), NEWS: watched(other.NEWS) }, wrong = { ...env, ...swap(seen) };
    const { lines } = await quiet(async () => {
      for (const [method, path] of [...ROUTES, ["GET", "/p/ask"], ["POST", "/p/ask"], ["POST", "/v1/ask"], ["GET", "/v1/ask"]]) {
        const r = await call(guarded, wrong, method, path);
        assert.deepEqual([r.status, await r.json()], [503, { error: "copy_mismatch", reason }], `${name}: ${method} ${path}`);
      }
      for (const [cron, scheduledTime] of TICKS) await guarded.scheduled({ cron, scheduledTime }, wrong, CTX);
    });
    assert.equal(lines.length, TICKS.length, name);
    for (const db of Object.values(seen)) assert.ok(db.seen.every((s) => s === IDENTITY_SQL), `${name}: only the identity is read`);
    assert.equal((await call(guarded, env, "GET", "/v1/stats")).status, 200, `${name}: put right, it answers at once`);
  }
});

test("copy guard: a new binding object for the same database is read again and answers", async () => {
  const { copyGuard } = makeGuard("a00"), d = a00(), reads = [];
  for (let i = 0; i < 3; i++) { const env = copyEnv({ DB: watched(d.DB), NEWS: watched(d.NEWS) }); assert.equal((await copyGuard(env)).ok, true); assert.equal((await copyGuard({ ...env })).ok, true); reads.push(env.DB.seen.length, env.NEWS.seen.length); }
  assert.deepEqual(reads, [1, 1, 1, 1, 1, 1], "one read each, however often it is asked");
});

test("copy guard: the main Zenith reads its identity once, also when its binding objects are new", async () => {
  const { copyGuard } = makeGuard(null), first = watched(zenithDb()), second = watched(zenithDb());
  for (const DB of [first, second]) assert.deepEqual(await copyGuard({ ...TOKENS, DB, NEWS: newsDb() }), { ok: true, copy_id: null, reason: null });
  assert.deepEqual([first.seen.length, second.seen.length], [1, 0]);
});

// --- The main Zenith is unchanged ------------------------------------------------------------------------------------
const stall = () => ({ first: () => new Promise(() => {}) });
// The main database, with another answer to the identity read.
const ownerDb = (identity) => {
  const real = zenithDb();
  const seen = [];
  return { seen, db: real.db, batch: (s) => { seen.push("batch"); return real.batch(s); },
    prepare: (sql) => { seen.push(sql); return sql === IDENTITY_SQL && identity ? identity(real) : real.prepare(sql); } };
};
const OWNER = {
  "an empty table": null,
  "no table": () => { throw new Error("D1_ERROR: no such table: copy_identity"); },
  "a failing read": () => ({ first: async () => { throw new Error("D1_ERROR: internal error"); } }),
  "a slow read": stall,
};
const PATHS = [["GET", "/health"], ["GET", "/v1/stats"], ["GET", "/v1/ops"], ["GET", "/v1/feed"], ["GET", "/v1/rubric"], ["GET", "/v1/nothing"], ["POST", "/v1/admin/ingest"], ["GET", "/p/login"], ["GET", "/nope"]];
// Answers and statements with every time, nonce and lease value made the same.
const plain = (s) => String(s).replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "<time>").replace(/nonce(=|-)"?[\w+/=-]+"?/g, "<nonce>");
async function walk(w, env) {
  const out = [];
  for (const [m, p] of PATHS) { const r = await call(w, env, m, p); out.push([p, r.status, plain(JSON.stringify([...r.headers])), plain(await r.text())]); await settled(); }
  for (const [cron, scheduledTime] of TICKS) { await w.scheduled({ cron, scheduledTime }, env, CTX); await settled(); }
  return out;
}
for (const [name, identity] of Object.entries(OWNER)) {
  test(`copy guard: the main Zenith with ${name}: the same answers and statements as without the guard`, async () => {
    const env = (db) => ({ ...TOKENS, DB: db, NEWS: newsDb() });
    const bare = ownerDb(null), guardedDb = ownerDb(identity);
    const without = await quiet(() => walk(worker, env(bare)));
    const { guardWorker } = makeGuard(null, { ownerReadMs: 50 });
    const withIt = await quiet(() => walk(guardWorker(worker), env(guardedDb)));
    assert.deepEqual(withIt.out, without.out);
    assert.deepEqual(withIt.fetched, without.fetched);
    assert.deepEqual(guardedDb.seen.filter((s) => s !== IDENTITY_SQL), bare.seen, "the same statements in the same order");
    assert.equal(guardedDb.seen.filter((s) => s === IDENTITY_SQL).length, 1, "one read more for the isolate");
    assert.ok(!withIt.out.some(([, , h]) => h.includes(COPY_HEADER)), "no new header");
  });
}

test("copy guard: the main Zenith: /health reads nothing, the wait is 2 seconds, and a failed read is tried again later", async () => {
  assert.equal(OWNER_READ_MS, 2_000);
  const db = ownerDb(null);
  assert.equal((await call(makeGuard(null).guardWorker(worker), { ...TOKENS, DB: db }, "GET", "/health")).status, 200);
  assert.deepEqual(db.seen, []);
  let t = 0, reads = 0, fails = true;
  const { copyGuard } = makeGuard(null, { now: () => t });
  const flaky = { prepare: () => ({ first: async () => { reads++; if (fails) throw new Error("x"); return null; } }) };
  for (let i = 0; i < 3; i++) assert.equal((await copyGuard({ DB: flaky })).ok, true);
  assert.equal(reads, 1);
  t = RECHECK_MS + 1; fails = false;
  for (let i = 0; i < 3; i++) { assert.equal((await copyGuard({ DB: flaky })).ok, true); t += 10 * RECHECK_MS; }
  assert.equal(reads, 2, "a clean empty read is kept for good");
});

test("copy guard: the main Zenith goes ahead when the guard itself throws; a copy never does", async () => {
  const broken = () => { throw new Error("guard bug"); };
  const owner = makeGuard(null, { now: broken });
  assert.equal((await owner.copyGuard({ DB: zenithDb() })).ok, true);
  assert.equal((await call(owner.guardWorker(worker), { ...TOKENS, DB: zenithDb(), NEWS: newsDb() }, "GET", "/v1/stats")).status, 200);
  assert.deepEqual(await makeGuard("a00", { now: broken }).copyGuard(copyEnv(copyDbs("a00", { sealed: false }))), { ok: false, copy_id: "a00", reason: "db_error" });
});

test("copy guard: the Worker's entry is the main one behind the guard, and the repo's bundle is no copy's", async () => {
  const { BUILD_COPY_ID } = await import("../worker/src/copy-id.generated.js");
  assert.equal(BUILD_COPY_ID, null);
  assert.deepEqual(Object.keys(main).sort(), ["OpsEntry", "PortalEntry", "default"]);
  assert.deepEqual(Object.keys(main.default).sort(), [...new Set([...Object.keys(worker), "fetch", "scheduled"])].sort());
  assert.equal((await main.default.fetch(new Request(`${BASE}/health`), { ...TOKENS, DB: zenithDb() }, CTX)).status, 200);
  const refused = await main.default.fetch(new Request(`${BASE}/health`), copyEnv(a00()), CTX);
  assert.deepEqual([refused.status, (await refused.json()).reason], [503, "build"], "the guard is in front");
});

// --- The seal ----------------------------------------------------------------------------------------------------------
test("copy identity: the table is empty at first, and a written row can never be changed, removed or replaced", () => {
  const db = zenithDb();
  assert.equal(db.rows("SELECT COUNT(*) AS n FROM copy_identity")[0].n, 0);
  db.exec(identitySql()); // again: no change
  const run = (sql) => db.db.prepare(sql).run();
  assert.throws(() => run("INSERT INTO copy_identity VALUES (2, 'a00', 'core', 't')"), /CHECK/);
  assert.throws(() => run("INSERT INTO copy_identity VALUES (1, 'a00', 'news', 't')"), /CHECK/);
  sealRow(db, "a00", "core");
  for (const sql of [
    "UPDATE copy_identity SET copy_id = 'a99'", "DELETE FROM copy_identity",
    "INSERT OR REPLACE INTO copy_identity VALUES (1, 'a99', 'core', 't')", "REPLACE INTO copy_identity VALUES (1, 'a99', 'core', 't')",
    "INSERT INTO copy_identity VALUES (1, 'a99', 'core', 't') ON CONFLICT (one) DO UPDATE SET copy_id = excluded.copy_id",
    "INSERT OR IGNORE INTO copy_identity VALUES (1, 'a99', 'core', 't')", "UPDATE OR REPLACE copy_identity SET copy_id = 'a99'",
  ]) assert.throws(() => run(sql), /copy_identity is sealed/, sql);
  assert.deepEqual({ ...db.rows("SELECT copy_id, kind FROM copy_identity")[0] }, { copy_id: "a00", kind: "core" });
});

// --- Tick minute and SEC pace ----------------------------------------------------------------------------------------
test("tick minute: unset or unreadable is today's minute 0; 1 to 4 move the one full tick of each five", () => {
  const at = (m, env) => tickKind({ cron: "* * * * *", scheduledTime: Date.UTC(2026, 0, 5, 9, m, 3) }, env);
  for (const env of [undefined, null, {}, { TICK_OFFSET_MIN: "" }, { TICK_OFFSET_MIN: "5" }, { TICK_OFFSET_MIN: "-1" }, { TICK_OFFSET_MIN: "1.5" }, { TICK_OFFSET_MIN: "x" }]) {
    assert.equal(tickOffset(env), 0);
    for (let m = 0; m < 60; m++) assert.equal(at(m, env), m % 5 === 0 ? "full" : "minute");
  }
  for (const o of [0, 1, 2, 3, 4]) for (let m = 0; m < 60; m++) assert.equal(at(m, { TICK_OFFSET_MIN: String(o) }), m % 5 === o ? "full" : "minute");
  assert.equal(tickKind({ cron: "*/5 * * * *", scheduledTime: 60_000 }, { TICK_OFFSET_MIN: "3" }), "full", "any other cron stays full");
});

test("SEC pace: 150 ms for the main Zenith, 5000 ms in a copy without a usable value, else the set one", () => {
  for (const v of [undefined, "", "149", "x", "60001", "150.5", "-1"]) {
    assert.equal(bindSecGap({ SEC_GAP_MS: v }), 150);
    assert.equal(bindSecGap({ COPY_ID: "a00", SEC_GAP_MS: v }), 5000);
  }
  assert.equal(bindSecGap({ COPY_ID: "a00", SEC_GAP_MS: "2500" }), 2500);
  assert.equal(bindSecGap({ SEC_GAP_MS: "150" }), 150);
  assert.equal(bindSecGap({}), 150);
});

test("SEC pace: a guarded request and a guarded tick each set the pause that requests to sec.gov really keep", async (t) => {
  const inner = { fetch: async () => new Response("ok"), scheduled: async () => {} };
  const copy = makeGuard("a00").guardWorker(inner), owner = makeGuard(null).guardWorker(inner);
  const dbs = a00(), slow = { SEC_GAP_MS: "2500" };
  const mine = { ...TOKENS, DB: zenithDb(), NEWS: newsDb() };
  const ask = (w, env) => w.fetch(new Request(`${BASE}/v1/stats`), env, CTX);
  const tick = (w, env) => w.scheduled({ cron: "* * * * *", scheduledTime: AT }, env, CTX);
  // Each step starts from another pause than the one it must set.
  for (const [what, run, w, env, want] of [
    ["a copy's request", ask, copy, copyEnv(dbs), 5000], ["the main Zenith's request", ask, owner, mine, 150],
    ["a copy's tick", tick, copy, copyEnv(dbs), 5000], ["the main Zenith's tick", tick, owner, mine, 150],
    ["a request with its own pause", ask, copy, copyEnv(dbs, slow), 2500], ["the main Zenith's request after it", ask, owner, mine, 150],
    ["a tick with its own pause", tick, copy, copyEnv(dbs, slow), 2500], ["the main Zenith's tick after it", tick, owner, mine, 150],
  ]) {
    await run(w, env);
    assert.equal(await measuredGap(t), want, what);
  }
});
