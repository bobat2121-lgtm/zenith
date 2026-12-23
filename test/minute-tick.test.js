// The minute pickup (worker/src/minute-tick.js, switch MINUTE_TICK) and the fresh read (excerpt.js enrichFresh).
// Synthetic rows only: example.com pages, made-up titles and a made-up trigger id; the covered own-channel key is
// picked from the bundled catalog at run time. Every fetch is a stub.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { hookJsonImports, zenithDb, newsDb, TOKENS, request } from "./helpers/worker-env.js";

hookJsonImports();
const M = await import("../worker/src/minute-tick.js");
const { minuteMode, tickKind, takeLease, underLease, minuteTick, callHook, LEASE_KEYS, LEASE_MS, MINUTE_CRON } = M;
const X = await import("../worker/src/excerpt.js");
const { enrichFresh, freshPickSql, FRESH_PER_TICK, FRESH_SEC_PER_TICK, secLeaseUntil } = X;
const { default: worker } = await import("../worker/src/index.js");
const { ingest } = await import("../worker/src/ingest.js");
const { ingestAux } = await import("../worker/src/auxiliary.js");
const { graderFireTick, priorityKeys } = await import("../worker/src/grader-fire.js");
const { isStoryOrphanTick } = await import("../worker/src/budget.js");
const { isLedgerTick } = await import("../worker/src/ledger-checks.js");
const { isAnswerKeyTick } = await import("../worker/src/answer-key.js");
const { isSentinelTick, isWatchTick } = await import("../worker/src/compare.js");

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const T0 = Date.parse("2026-12-08T15:00:00.000Z");      // a full-tick minute
const iso = (ms) => new Date(ms).toISOString();
const OWN = priorityKeys().coverage.find((k) => !k.startsWith("edgar_"));
const FIRE_URL = "https://api.anthropic.com/v1/claude_code/routines/trig_SynMinute01abcd/fire";
const FIRE_TOKEN = "syn-minute-fire-token-7d2a";
const PAGE = `<html><body><article><h1>Synthetic release</h1>${"<p>Testco announced a synthetic order for robots worth $5 million, its largest this year, and expects delivery next quarter.</p>".repeat(6)}</article></body></html>`;

const newEnv = (extra = {}) => ({ DB: zenithDb(), NEWS: newsDb(), ...TOKENS, ...extra });
function cursors(env) {
  env.DB.db.prepare("INSERT INTO meta (key, value) VALUES ('nm_cursor', '0'), ('aux_nm_cursor', '0'), ('aux_cs_cursor', 'done'), ('aux_rv_cursor', 'done'), ('aux_owner_cleanup', 'done')").run();
  return env;
}
let seq = 0;
function nmRow(env, { source_key = OWN, first_seen, url, title } = {}) {
  seq++;
  return Number(env.NEWS.db.prepare("INSERT INTO items (source_key, url, title, published, category, first_seen, notified) VALUES (?, ?, ?, ?, NULL, ?, 1)")
    .run(source_key, url ?? `https://example.com/syn/${seq}`, title ?? `Testco synthetic release ${seq}`, first_seen, first_seen).lastInsertRowid);
}
// An earlier poll, 40 days back, so the source's later rows are not its seed.
const seedPoll = (env, at) => nmRow(env, { first_seen: iso(at - 40 * DAY), title: `Earlier poll row ${seq}` });
const items = (env) => env.DB.rows("SELECT id, nm_rowid, state, excerpt_status, excerpt_tries, excerpt_next_at, ingested_at FROM items ORDER BY id").map((r) => ({ ...r }));
const meta = (env, k) => env.DB.rows("SELECT value FROM meta WHERE key = ?", k)[0]?.value ?? null;

function pageFetch({ fire } = {}) {
  const calls = [];
  const fn = async (url, init = {}) => {
    calls.push(String(url));
    if (String(url) === FIRE_URL) { fire?.push(init); return new Response(JSON.stringify({ type: "routine_fire", claude_code_session_id: "session_synmin" }), { status: 200 }); }
    if (/example\.com\/syn\//.test(String(url))) return new Response(PAGE, { status: 200, headers: { "content-type": "text/html" } });
    return new Response("", { status: 404 });
  };
  fn.calls = calls;
  return fn;
}
async function withFetch(fn, body) {
  const real = globalThis.fetch;
  globalThis.fetch = fn;
  try { return await body(); } finally { globalThis.fetch = real; }
}
// Console lines (label first) while body runs.
async function captured(body) {
  const lines = [];
  const spies = ["log", "warn", "error"].map((m) => mock.method(console, m, (label, rest) => lines.push(`${m === "log" ? "" : `${m} `}${label}${rest ? ` ${rest}` : ""}`)));
  try { const out = await body(); return { out, lines }; } finally { for (const s of spies) s.mock.restore(); }
}
// Records every statement (sql and binds).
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
async function scheduled(env, cron, at) {
  const waits = [];
  await worker.scheduled({ cron, scheduledTime: at }, env, { waitUntil: (p) => waits.push(p) });
  await Promise.all(waits);
  return waits.length;
}

test("MT-1 tickKind: the every-minute cron's full ticks are exactly the 5-minute schedule; every window stage keeps its one tick", () => {
  assert.equal(MINUTE_CRON, "* * * * *");
  const day = Date.parse("2026-12-08T00:00:00.000Z");
  const preds = { isStoryOrphanTick, isLedgerTick, isAnswerKeyTick, isSentinelTick, isWatchTick };
  const hits = Object.fromEntries(Object.keys(preds).map((k) => [k, { five: 0, full: 0 }]));
  for (let m = 0; m < 1440; m++) {
    const t = day + m * MIN;
    const kind = tickKind({ cron: "* * * * *", scheduledTime: t });
    assert.equal(kind, m % 5 === 0 ? "full" : "minute", `minute ${m}`);
    assert.equal(tickKind({ cron: "*/5 * * * *", scheduledTime: t }), "full");
    for (const [k, p] of Object.entries(preds)) {
      if (m % 5 === 0 && p(t)) hits[k].five++;
      if (kind === "full" && p(t)) hits[k].full++;
    }
  }
  for (const [k, h] of Object.entries(hits)) assert.ok(h.five > 0 && h.full === h.five, `${k} ${JSON.stringify(h)}`);
  assert.equal(tickKind({ cron: " *  * * * * ", scheduledTime: day + 3 * MIN }), "minute");
  assert.equal(tickKind({ cron: "* * * * *", scheduledTime: undefined }), "minute", "unknown time: the light path");
  assert.equal(tickKind({ cron: "* * * * *", scheduledTime: day + 5 * MIN + 7 }), "full", "a few ms late is still the full tick");
  assert.equal(tickKind({}), "full");
  for (const v of [undefined, "", "off", "yes", "1", "ON!"]) assert.equal(minuteMode({ MINUTE_TICK: v }), "off");
  assert.equal(minuteMode({ MINUTE_TICK: " On " }), "on");
  assert.equal(minuteMode({ MINUTE_TICK: "lite" }), "lite");
});

test("MT-2 off (unset, off, unknown): a minute event touches nothing: no statement, no fetch, no log line, no waitUntil", async () => {
  const trap = new Proxy({}, { get() { throw new Error("binding touched while off"); } });
  for (const v of [undefined, "off", "garbage"]) {
    const env = { DB: trap, NEWS: trap, ...TOKENS, GRADER_FIRE: "on", ...(v === undefined ? {} : { MINUTE_TICK: v }) };
    const f = pageFetch();
    const { lines, out } = await captured(() => withFetch(f, () => scheduled(env, "* * * * *", T0 + 3 * MIN)));
    assert.equal(out, 0, "no waitUntil");
    assert.deepEqual(lines, []);
    assert.equal(f.calls.length, 0);
    assert.deepEqual(await minuteTick(env, { deps: {} }), { ran: false });
  }
});

test("MT-3 the full tick: '* * * * *' at :x5 is today's '*/5' tick byte for byte; MINUTE_TICK on adds only the 4 lease statements (and enrich's SEC lease check becomes a take)", async () => {
  mock.timers.enable({ apis: ["Date"], now: T0 + 5 * MIN + 43_000 });
  try {
    const run = async (cron, extra = {}) => {
      seq = 1000; // the same rows (titles and URLs) in every run
      const env = cursors(newEnv(extra));
      seedPoll(env, T0);
      nmRow(env, { first_seen: iso(T0 + 4 * MIN) });
      env.DB = recorded(env.DB);
      const { lines } = await captured(() => withFetch(pageFetch(), () => scheduled(env, cron, T0 + 5 * MIN)));
      return { log: env.DB.log, lines };
    };
    const five = await run("*/5 * * * *");
    const every = await run("* * * * *");
    assert.deepEqual(every.log, five.log);
    assert.deepEqual(every.lines, five.lines);
    assert.ok(five.lines.some((l) => l.startsWith("ingest ")) && five.lines.some((l) => l.startsWith("sec parties")));
    assert.ok(!JSON.stringify(five.log).includes("tick_lease"), "off: no lease statement");
    const on = await run("* * * * *", { MINUTE_TICK: "on" });
    const lease = on.log.filter(([sql, args]) => /tick_lease/.test(JSON.stringify(args ?? "")) || /tick_lease/.test(sql));
    assert.equal(lease.length, 4);
    // enrich takes the SEC lease around its own sec.gov reads instead of checking it (no filing here: no statement).
    const secCheck = five.log.findIndex(([sql, args]) => sql === "SELECT value FROM meta WHERE key = ?" && JSON.stringify(args).includes("sec_refresh_until"));
    assert.ok(secCheck > 0);
    assert.deepEqual(on.log.filter((x) => !lease.includes(x)), five.log.filter((_, i) => i !== secCheck));
    assert.deepEqual(on.lines, five.lines);
    const lite = await run("* * * * *", { MINUTE_TICK: "lite" });
    assert.deepEqual(lite.lines, five.lines);
  } finally { mock.timers.reset(); }
});

test("MT-4 the minute tick runs only ingest, the fresh read, aux ingest and the fire check; silent when nothing is new", async () => {
  mock.timers.enable({ apis: ["Date"], now: T0 + MIN + 43_000 });
  try {
    const env = cursors(newEnv({ MINUTE_TICK: "on", GRADER_FIRE: "dry" }));
    seedPoll(env, T0);
    nmRow(env, { first_seen: iso(T0 + 30_000) });
    env.DB = recorded(env.DB);
    const f = pageFetch();
    const { lines } = await captured(() => withFetch(f, () => scheduled(env, "* * * * *", T0 + MIN)));
    const sql = env.DB.log.map(([s, a]) => (s === "batch" ? a.map((x) => x[0]).join("\n") : s)).join("\n");
    const tables = new Set([...sql.matchAll(/\b(?:FROM|INTO|UPDATE(?!\s+SET\b)|JOIN)\s+([a-z_]+)/gi)].map((m) => m[1].toLowerCase()));
    const allowed = new Set(["meta", "source_prefs", "items", "aux_items", "grader_fires", "runs", "json_each", "b", "arr", "doc_texts", "doc_cuts"]);
    assert.deepEqual([...tables].filter((t) => !allowed.has(t)), [], "no other stage's table (the fresh read keeps its documents inline, as the admin SEC refresh does)");
    const minute = lines.filter((l) => l.startsWith("minute"));
    assert.equal(minute.length, 1, lines.join("\n"));
    assert.equal(lines.length, 1);
    const o = JSON.parse(minute[0].slice("minute ".length));
    assert.equal(o.mode, "on");
    assert.equal(o.ingest.inserted, 2);
    assert.equal(o.read.tried, 2);
    assert.equal(o.read.ok, 2);
    assert.ok(!/https?:|Testco/.test(minute[0]), "counts only");
    assert.deepEqual(items(env).map((r) => r.excerpt_status), ["ok", "ok"], "read in the same minute");
    // The next minute: the fire (dry) is the only news, one line.
    mock.timers.setTime(T0 + 2 * MIN + 43_000);
    const next = await captured(() => withFetch(f, () => scheduled(env, "* * * * *", T0 + 2 * MIN)));
    assert.equal(next.lines.length, 1);
    assert.equal(JSON.parse(next.lines[0].slice("minute ".length)).fire.outcome, "dry");
    // Nothing new: silent.
    mock.timers.setTime(T0 + 3 * MIN + 43_000);
    const again = await captured(() => withFetch(f, () => scheduled(env, "* * * * *", T0 + 3 * MIN)));
    assert.deepEqual(again.lines, []);
    assert.equal(meta(env, LEASE_KEYS.coverage), null, "leases given back");
    assert.equal(meta(env, LEASE_KEYS.aux), null);
  } finally { mock.timers.reset(); }
});

test("MT-5 leases: a held lease skips that ingest without a read; a lapsed one is retaken; release is the holder's own; renewal; concurrent ticks insert once; admin routes", async () => {
  const env = cursors(newEnv({ MINUTE_TICK: "on" }));
  const now = Date.now();
  const until = await takeLease(env.DB, LEASE_KEYS.coverage, now);
  assert.equal(until, iso(now + LEASE_MS));
  assert.equal(await takeLease(env.DB, LEASE_KEYS.coverage, now + 1000), null, "held");
  // A held coverage lease: the minute tick skips coverage ingest (no NEWS read), still runs aux and the fire check.
  const calls = [];
  const deps = { ingest: async () => { calls.push("ingest"); return {}; }, ingestAux: async () => { calls.push("aux"); return { inserted: 0 }; },
    enrichFresh: async () => { calls.push("read"); return {}; }, graderFireTick: async () => { calls.push("fire"); return { ran: false }; } };
  const { out, lines } = await captured(() => minuteTick(env, { deps }));
  assert.deepEqual(calls, ["aux", "fire"]);
  assert.deepEqual(out.ingest, { skipped: "lease" });
  assert.equal(lines.length, 1, "a lease skip is logged");
  // A lapsed lease is retaken.
  const later = await takeLease(env.DB, LEASE_KEYS.coverage, now + LEASE_MS + 1);
  assert.ok(later);
  // Release gives back only the holder's own lease.
  env.DB.db.prepare("UPDATE meta SET value = ? WHERE key = ?").run(iso(now + 10 * LEASE_MS), LEASE_KEYS.aux);
  env.DB.db.prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(LEASE_KEYS.aux, iso(now - 1));
  let inner = null;
  await underLease(env.DB, LEASE_KEYS.aux, async () => {
    inner = meta(env, LEASE_KEYS.aux);
    env.DB.db.prepare("UPDATE meta SET value = ? WHERE key = ?").run("2099-01-01T00:00:00.000Z", LEASE_KEYS.aux); // another run took it after a lapse
  });
  assert.ok(inner > iso(now));
  assert.equal(meta(env, LEASE_KEYS.aux), "2099-01-01T00:00:00.000Z", "not released: not this run's lease");
  // Renewal while a long run lasts, then release.
  const env2 = newEnv();
  const seen = [];
  await underLease(env2.DB, "tick_lease:syn", async () => {
    seen.push(meta(env2, "tick_lease:syn"));
    await new Promise((r) => setTimeout(r, 80));
    seen.push(meta(env2, "tick_lease:syn"));
  }, { renewMs: 15 });
  assert.ok(seen[1] > seen[0], "renewed");
  assert.equal(meta(env2, "tick_lease:syn"), null, "released after renewal");
  // Two concurrent minute ticks with the real ingests: rows inserted once, the cursor moves once.
  const env3 = cursors(newEnv({ MINUTE_TICK: "lite" }));
  seedPoll(env3, Date.now());
  for (let i = 0; i < 3; i++) nmRow(env3, { first_seen: iso(Date.now() - MIN) });
  const real = { ingest, ingestAux, enrichFresh, graderFireTick };
  const [a, b] = await captured(() => Promise.all([minuteTick(env3, { deps: real }), minuteTick(env3, { deps: real })])).then((r) => r.out);
  assert.deepEqual([a.ingest.skipped, b.ingest.skipped].filter(Boolean), ["lease"]);
  assert.equal(items(env3).length, 4);
  assert.equal(Number(meta(env3, "nm_cursor")), 4);
  // Admin ingest under the lease (MINUTE_TICK on or lite); off: no lease.
  const env4 = cursors(newEnv({ MINUTE_TICK: "on" }));
  await takeLease(env4.DB, LEASE_KEYS.coverage);
  const r = await request(worker, env4, "POST", "/v1/admin/ingest");
  assert.deepEqual(r.body, { skipped: "lease" });
  await takeLease(env4.DB, LEASE_KEYS.aux);
  assert.deepEqual((await request(worker, env4, "POST", "/v1/admin/aux-ingest")).body, { skipped: "lease" });
  const env5 = cursors(newEnv());
  await takeLease(env5.DB, LEASE_KEYS.coverage);
  const r5 = (await request(worker, env5, "POST", "/v1/admin/ingest")).body;
  assert.equal(r5.skipped, undefined, "off: the admin ingest runs as before");
});

test("MT-6 a full tick and a minute tick at once: each row once, the cursor never moves back, at most one fire", async () => {
  const env = cursors(newEnv({ MINUTE_TICK: "on", GRADER_FIRE: "on", GRADER_FIRE_URL: FIRE_URL, GRADER_FIRE_TOKEN: FIRE_TOKEN }));
  seedPoll(env, Date.now());
  for (let i = 0; i < 4; i++) nmRow(env, { first_seen: iso(Date.now() - 10 * MIN) });
  // A priority row already waiting and ready, so both ticks see a slot.
  env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, nm_first_seen, ingested_at, state, excerpt_status)
    VALUES (900001, ?, 'TST', 'https://example.com/old/1', 'Synthetic waiting release', ?, ?, 'pending', 'ok')`).run(OWN, iso(Date.now() - 6 * MIN), iso(Date.now() - 6 * MIN));
  const fire = [];
  const f = pageFetch({ fire });
  const base = Math.floor(Date.now() / (5 * MIN)) * 5 * MIN;
  await captured(() => withFetch(f, () => Promise.all([scheduled(env, "* * * * *", base), scheduled(env, "* * * * *", base + MIN)])));
  assert.equal(items(env).length, 6);
  assert.equal(new Set(items(env).map((r) => r.nm_rowid)).size, 6);
  assert.equal(Number(meta(env, "nm_cursor")), 5);
  assert.ok(fire.length <= 1, `fires ${fire.length}`);
  assert.equal(env.DB.rows("SELECT COUNT(*) AS n FROM grader_fires WHERE outcome = 'sent'")[0].n, fire.length);
});

test("MT-7 the fresh read: only rows this tick stored, not held, never tried; bounds; one PDF; sec.gov under the SEC lease; no table scan", async () => {
  const since = iso(Date.now() - 1000);
  const add = (env, over = {}) => {
    const r = { nm_rowid: ++seq + 500_000, source_key: OWN, ticker: "TST", url: `https://example.com/syn/f${seq}`, title: "Synthetic release",
      nm_first_seen: iso(Date.now() - 30_000), ingested_at: iso(Date.now()), state: "pending", ...over };
    const k = Object.keys(r);
    return Number(env.DB.db.prepare(`INSERT INTO items (${k.join(", ")}) VALUES (${k.map(() => "?").join(", ")})`).run(...k.map((x) => r[x])).lastInsertRowid);
  };
  const st = (env, id) => ({ ...env.DB.rows("SELECT excerpt_status, excerpt_tries, excerpt_next_at FROM items WHERE id = ?", id)[0] });
  const env = newEnv({ CONTACT_EMAIL: "ops@example.com" });
  const fresh = add(env);
  const before = add(env, { ingested_at: iso(Date.now() - 5 * MIN) });
  const held = add(env, { admit: "budget" });
  const tried = add(env, { excerpt_tries: 1 });
  const f = pageFetch();
  const r = await withFetch(f, () => enrichFresh(env, { since }));
  assert.equal(r.tried, 1);
  assert.equal(st(env, fresh).excerpt_status, "ok");
  for (const id of [before, held, tried]) assert.equal(st(env, id).excerpt_status, null);
  // Bounds: 4 pages and 2 filings a tick, newest first.
  const env2 = newEnv({ CONTACT_EMAIL: "ops@example.com" });
  for (let i = 0; i < 6; i++) add(env2, { nm_first_seen: iso(Date.now() - (10 - i) * 1000) });
  for (let i = 0; i < 3; i++) add(env2, { url: `https://www.sec.gov/Archives/edgar/data/1/00000000${i}/syn${i}.htm` });
  const r2 = await withFetch(pageFetch(), () => enrichFresh(env2, { since }));
  assert.equal(FRESH_PER_TICK + FRESH_SEC_PER_TICK, 6);
  assert.equal(r2.tried, 6);
  assert.equal(env2.DB.rows("SELECT COUNT(*) AS n FROM items WHERE excerpt_status IS NULL AND excerpt_tries = 0")[0].n, 3);
  assert.equal(meta(env2, "sec_refresh_until"), null, "the SEC lease is given back");
  // The SEC lease held by another reader: filings are left for the full tick.
  const env3 = newEnv({ CONTACT_EMAIL: "ops@example.com" });
  const sec = add(env3, { url: "https://www.sec.gov/Archives/edgar/data/1/000000009/syn9.htm" });
  env3.DB.db.prepare("INSERT INTO meta (key, value) VALUES ('sec_refresh_until', ?)").run(secLeaseUntil(iso(Date.now())));
  const f3 = pageFetch();
  const r3 = await withFetch(f3, () => enrichFresh(env3, { since, secWaitMs: 0 }));
  assert.equal(r3.sec_deferred, true);
  assert.deepEqual(st(env3, sec), { excerpt_status: null, excerpt_tries: 0, excerpt_next_at: null });
  assert.ok(!f3.calls.some((u) => u.includes("sec.gov")));
  // Two PDF rows in one minute: the first is read, the second untouched (no wait written) for the full tick.
  const env4 = newEnv();
  const p1 = add(env4, { url: "https://example.com/syn/deck1.pdf" });
  const p2 = add(env4, { url: "https://example.com/syn/deck2.pdf", nm_first_seen: iso(Date.now() - 60_000) });
  const r4 = await withFetch(pageFetch(), () => enrichFresh(env4, { since }));
  assert.equal(r4.pdf_deferred, 1);
  assert.notDeepEqual(st(env4, p1), { excerpt_status: null, excerpt_tries: 0, excerpt_next_at: null });
  assert.deepEqual(st(env4, p2), { excerpt_status: null, excerpt_tries: 0, excerpt_next_at: null });
  // Nothing to read: two picks and no write.
  const env5 = newEnv();
  env5.DB = recorded(env5.DB);
  assert.equal((await enrichFresh(env5, { since })).tried, 0);
  assert.equal(env5.DB.log.length, 2);
  // The pick's plan: no scan of items.
  for (const secOnly of [false, true]) {
    const plan = env.DB.db.prepare(`EXPLAIN QUERY PLAN ${freshPickSql(secOnly)}`).all(since, 1, since, 4).map((x) => x.detail).join("\n");
    assert.ok(!/SCAN items/.test(plan), plan);
  }
  // lite: no fresh read.
  const calls = [];
  const deps = { ingest: async () => ({ inserted: 2 }), ingestAux: async () => ({ inserted: 0 }), enrichFresh: async () => { calls.push("read"); return { tried: 0 }; },
    graderFireTick: async () => ({ ran: false }) };
  await captured(() => minuteTick({ DB: newEnv().DB, MINUTE_TICK: "lite" }, { deps }));
  assert.deepEqual(calls, []);
  await captured(() => minuteTick({ DB: newEnv().DB, MINUTE_TICK: "on" }, { deps }));
  assert.deepEqual(calls, ["read"]);
});

test("MT-8 end to end: a release stored and read at minute M fires the grader at M+1, not at M", async () => {
  const M0 = T0 + 2 * MIN;
  mock.timers.enable({ apis: ["Date"], now: M0 + 43_000 });
  try {
    const env = cursors(newEnv({ MINUTE_TICK: "on", GRADER_FIRE: "on", GRADER_FIRE_URL: FIRE_URL, GRADER_FIRE_TOKEN: FIRE_TOKEN }));
    seedPoll(env, M0);
    nmRow(env, { first_seen: iso(M0 + 20_000) });
    const fire = [];
    const f = pageFetch({ fire });
    await captured(() => withFetch(f, () => scheduled(env, "* * * * *", M0)));
    const row = items(env).find((r) => r.state === "pending");
    assert.equal(row.excerpt_status, "ok");
    assert.equal(fire.length, 0, "not at M: the debounce");
    mock.timers.setTime(M0 + MIN + 43_500);
    const { lines } = await captured(() => withFetch(f, () => scheduled(env, "* * * * *", M0 + MIN)));
    assert.equal(fire.length, 1);
    assert.ok(lines.some((l) => l.startsWith("minute") && l.includes('"outcome":"sent"')));
    assert.ok(!lines.some((l) => l.includes(FIRE_TOKEN) || l.includes("trig_SynMinute01abcd")));
  } finally { mock.timers.reset(); }
});

test("MT-9 hooks: arrivals after each ingest and before the fire, graded last; a throwing hook stops nothing", async () => {
  const order = [];
  const deps = {
    ingest: async () => { order.push("ingest"); return { inserted: 1, scanned: 1 }; },
    enrichFresh: async () => { order.push("read"); return { tried: 1 }; },
    ingestAux: async () => { order.push("aux"); return { inserted: 0, scanned: 1 }; },
    graderFireTick: async () => { order.push("fire"); return { ran: true, changed: false }; },
    arrivals: async (env, { pipeline, result, now }) => { order.push(`arrivals:${pipeline}:${result.inserted}:${typeof now}`); if (pipeline === "coverage") throw new Error("boom"); },
    graded: async () => { order.push("graded"); },
  };
  const { lines } = await captured(() => minuteTick({ DB: newEnv().DB, MINUTE_TICK: "on" }, { deps, tickStart: T0 + 61_000 }));
  // Both ingests and their arrival hooks first (arrival alerts never wait on page reads), then the fresh read.
  assert.deepEqual(order, ["ingest", "arrivals:coverage:1:number", "aux", "arrivals:aux:0:number", "read", "fire", "graded"]);
  assert.ok(lines.includes("warn tick hook failed Error"));
  // callHook: a null hook does nothing.
  await callHook(null, {}, {});
  // A failing stage does not stop the next.
  const order2 = [];
  const bad = { ...deps, arrivals: null, graded: null, ingest: async () => { throw new Error("syn ingest down"); },
    ingestAux: async () => { order2.push("aux"); return {}; }, graderFireTick: async () => { order2.push("fire"); return { ran: false }; } };
  const r = await captured(() => minuteTick({ DB: newEnv().DB, MINUTE_TICK: "on" }, { deps: bad }));
  assert.deepEqual(order2, ["aux", "fire"]);
  assert.ok(r.lines.some((l) => l.startsWith("error minute ingest failed")));
});

test("MT-10 GET /v1/ops minute_tick: no key while off; the mode, the ingest leases and the last ingest times while on or lite", async () => {
  const { minuteTickOps } = M;
  const get = async (env) => JSON.parse(await (await worker.fetch(new Request("https://zenith.test/v1/ops", { headers: { authorization: `Bearer ${TOKENS.APP_TOKEN}` } }), env, { waitUntil() {} })).text());
  for (const v of [undefined, "off", "yes"]) {
    const env = newEnv(v === undefined ? {} : { MINUTE_TICK: v });
    assert.ok(!("minute_tick" in await get(env)), String(v));
    assert.equal(await minuteTickOps({ MINUTE_TICK: v, DB: new Proxy({}, { get() { throw new Error("DB touched while off"); } }) }), null);
  }
  for (const mode of ["lite", "on"]) {
    const env = newEnv({ MINUTE_TICK: mode });
    assert.deepEqual((await get(env)).minute_tick, { mode, leases: { coverage: null, aux: null }, last_ingest_at: { coverage: null, aux: null } });
    const until = iso(Date.now() + LEASE_MS);
    env.DB.db.prepare("INSERT INTO meta (key, value) VALUES (?, ?), ('last_ingest_at', '2026-12-08T15:01:43.000Z'), ('aux_last_ingest_at', '2026-12-08T15:01:44.000Z')").run(LEASE_KEYS.coverage, until);
    assert.deepEqual((await get(env)).minute_tick, { mode, leases: { coverage: until, aux: null },
      last_ingest_at: { coverage: "2026-12-08T15:01:43.000Z", aux: "2026-12-08T15:01:44.000Z" } });
  }
  assert.deepEqual(await minuteTickOps({ MINUTE_TICK: "on", DB: { prepare() { throw new Error("no table"); } } }), { mode: "on", error: "unavailable" });
});

test("MT-11 the full tick's excerpt pass takes the SEC lease around its own sec.gov reads with minute ticks (one reader beside the fresh read); off: the check as before", async () => {
  const add = (env, url) => {
    const r = { nm_rowid: ++seq + 700_000, source_key: OWN, ticker: "TST", url, title: "Synthetic filing",
      nm_first_seen: iso(Date.now() - 30_000), ingested_at: iso(Date.now()), state: "pending" };
    const k = Object.keys(r);
    return Number(env.DB.db.prepare(`INSERT INTO items (${k.join(", ")}) VALUES (${k.map(() => "?").join(", ")})`).run(...k.map((x) => r[x])).lastInsertRowid);
  };
  const filing = "https://www.sec.gov/Archives/edgar/data/1/000000011/syn11.htm";
  for (const mode of ["on", "lite"]) {
    // Free: taken, read, given back.
    const env = newEnv({ MINUTE_TICK: mode, CONTACT_EMAIL: "ops@example.com" });
    add(env, filing);
    env.DB = recorded(env.DB);
    const f = pageFetch();
    const r = await withFetch(f, () => X.enrich(env));
    assert.equal(r.sec_deferred, false);
    assert.ok(f.calls.some((u) => u.includes("sec.gov")));
    const sqls = env.DB.log.map(([sql]) => String(sql));
    assert.ok(sqls.some((s) => s.startsWith("INSERT INTO meta (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value WHERE meta.value <= ?3")));
    assert.ok(!sqls.includes("SELECT value FROM meta WHERE key = ?"), "no separate check");
    assert.equal(meta(env, "sec_refresh_until"), null, "given back");
    // Held by another reader (a minute tick's fresh read): the filings wait, no sec.gov request.
    const env2 = newEnv({ MINUTE_TICK: mode, CONTACT_EMAIL: "ops@example.com" });
    const id = add(env2, filing);
    env2.DB.db.prepare("INSERT INTO meta (key, value) VALUES ('sec_refresh_until', ?)").run(secLeaseUntil(iso(Date.now())));
    const f2 = pageFetch();
    const r2 = await withFetch(f2, () => X.enrich(env2));
    assert.equal(r2.sec_deferred, true);
    assert.ok(!f2.calls.some((u) => u.includes("sec.gov")));
    assert.equal(env2.DB.rows("SELECT excerpt_tries FROM items WHERE id = ?", id)[0].excerpt_tries, 0);
    assert.notEqual(meta(env2, "sec_refresh_until"), null, "another reader's lease is left alone");
  }
  // Off: the check, never a take.
  const off = newEnv({ CONTACT_EMAIL: "ops@example.com" });
  add(off, filing);
  off.DB = recorded(off.DB);
  await withFetch(pageFetch(), () => X.enrich(off));
  const sqls = off.DB.log.map(([sql]) => String(sql));
  assert.ok(sqls.includes("SELECT value FROM meta WHERE key = ?"));
  assert.ok(!sqls.some((s) => /WHERE meta\.value <= \?3/.test(s)));
});

test("MT-12 the graded hook wakes last on the full tick and after each accepted grade submit; push off: no waitUntil", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("../worker/src/index.js", import.meta.url), "utf8");
  const sched = src.slice(src.indexOf("async scheduled(event, env, ctx)"));
  const fire = sched.indexOf("await graderFireTick(env)"), graded = sched.indexOf("await callHook(GRADED, env, { now: tickStart })");
  assert.ok(fire > 0 && graded > fire, "the full tick calls GRADED after its fire check");
  assert.match(src, /const GRADED = async \(env, \{ pipeline \} = \{\}\) => \{\n  if \(!pushOn\(env\)\) return;/, "push off: the hook returns at once");
  for (const [route, pipeline] of [["POST /v1/grades", "coverage"], ["POST /v1/aux/grades", "aux"]]) {
    const body = src.slice(src.indexOf(`case "${route}": {`), src.indexOf("return role", src.indexOf(`case "${route}": {`)));
    assert.ok(body.includes(`wakeGraded(env, ctx, "${pipeline}")`), route);
  }
  assert.match(src, /const wakeGraded = \(env, ctx, pipeline\) => \{ if \(GRADED && pushOn\(env\)\) /, "push off: no waitUntil");
});

// A clock the test moves: runs fn with setTimeout and Date in hand, a tenth of a second at a time, until it is done.
// Each run starts an hour after the one before: the SEC pause remembers its last request.
let clock = Date.now();
async function onClock(t, fn) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: (clock += HOUR) });
  try {
    let done = false;
    const work = Promise.resolve(fn()).finally(() => { done = true; });
    for (let i = 0; !done && i < 12_000; i++) {
      for (let k = 0; k < 4; k++) await new Promise((r) => setImmediate(r));
      if (!done) t.mock.timers.tick(100);
    }
    assert.ok(done, "still running after 20 minutes");
    return await work;
  } finally { t.mock.timers.reset(); }
}
const secFiling = (env, n, over = {}) => {
  const r = { nm_rowid: ++seq + 900_000, source_key: OWN, ticker: "TST", url: `https://www.sec.gov/Archives/edgar/data/1/00000000012600000${n}/syn${n}.htm`, title: "Synthetic filing",
    nm_first_seen: iso(Date.now() - 30_000), ingested_at: iso(Date.now()), state: "pending", ...over };
  const k = Object.keys(r);
  return Number(env.DB.db.prepare(`INSERT INTO items (${k.join(", ")}) VALUES (${k.map(() => "?").join(", ")})`).run(...k.map((x) => r[x])).lastInsertRowid);
};
// sec.gov as three requests a filing: the document, its index and its exhibit. wait: how long each answer takes.
function secFetch(starts, wait) {
  const body = (inner) => new Response(`<html><body>${inner}</body></html>`, { headers: { "content-type": "text/html" } });
  return async (url, init) => {
    const u = String(url);
    starts.push({ u, at: Date.now() });
    await new Promise((ok, no) => { setTimeout(ok, wait); init?.signal?.addEventListener("abort", () => no(new Error("timeout"))); });
    if (/ex99/.test(u)) return body("<p>Testco announced a synthetic order for robots worth $5 million, its largest this year.</p>".repeat(5));
    if (/-index/.test(u)) return body(`<table><tr><td>1</td><td>Press release</td><td><a href="${u.replace(/[^/]*$/, "ex99.htm")}">ex99.htm</a></td><td>EX-99.1</td></tr></table>`);
    return body("<p>Item 7.01 Regulation FD Disclosure. A press release is furnished as Exhibit 99.1.</p>".repeat(4));
  };
}

test("MT-12 five filings in a full tick at a private copy's pace, and one that arrives in the next minute: the new one is read in that minute, and all six are stored", async (t) => {
  const env = newEnv({ MINUTE_TICK: "on", CONTACT_EMAIL: "ops@example.com" });
  X.bindSecGap({ COPY_ID: "a00", SEC_GAP_MS: "5000" });
  const starts = [], stored = () => env.DB.rows("SELECT COUNT(*) AS n FROM items WHERE excerpt_status = 'ok'")[0].n;
  try {
    const out = await withFetch(secFetch(starts, 400), () => onClock(t, async () => {
      const t0 = Date.now();
      for (let n = 1; n <= 5; n++) secFiling(env, n);
      const full = X.enrich(env).then((r) => ({ ...r, took: Date.now() - t0 }));
      await new Promise((r) => setTimeout(r, 20_000));
      const early = stored();
      const since = iso(Date.now()), late = secFiling(env, 9), from = Date.now();
      const r = await enrichFresh(env, { since }), took = Date.now() - from;
      return { full: await full, early, fresh: r, took, late: env.DB.rows("SELECT excerpt_status FROM items WHERE id = ?", late)[0].excerpt_status };
    }));
    assert.ok(out.early >= 1, "a filing's text is stored when it is read, not after the last one");
    assert.deepEqual([out.fresh.tried, out.fresh.sec_deferred, out.late], [1, false, "ok"]);
    assert.ok(out.took < 60_000, `the new filing took ${out.took} ms`);
    assert.deepEqual([out.full.tried, out.full.ok, out.full.sec_deferred], [5, 5, false], "the full tick waits for the other reader and goes on");
    assert.equal(stored(), 6);
    assert.equal(starts.length, 18);
    for (let i = 1; i < starts.length; i++) assert.ok(starts[i].at - starts[i - 1].at >= 5000, "the pause holds across both readers");
    assert.equal(meta(env, "sec_refresh_until"), null, "every lease is given back");
  } finally { X.bindSecGap({}); }
});

test("MT-13 one filing at the slowest answers ends well inside its lease; a lease held for good is asked for 20 seconds", async (t) => {
  const env = newEnv({ MINUTE_TICK: "on", CONTACT_EMAIL: "ops@example.com" });
  X.bindSecGap({ COPY_ID: "a00", SEC_GAP_MS: "5000" });
  try {
    const slow = await withFetch(secFetch([], 8_900), () => onClock(t, async () => {
      secFiling(env, 1);
      const from = Date.now();
      return { ...await X.enrich(env), took: Date.now() - from };
    }));
    assert.equal(slow.ok, 1);
    assert.ok(slow.took < 60_000, `${slow.took} ms`);
    const held = newEnv({ MINUTE_TICK: "on", CONTACT_EMAIL: "ops@example.com" }), starts = [];
    const out = await withFetch(secFetch(starts, 400), () => onClock(t, async () => {
      held.DB.db.prepare("INSERT INTO meta (key, value) VALUES ('sec_refresh_until', ?)").run(secLeaseUntil(iso(Date.now())));
      const from = Date.now();
      secFiling(held, 2);
      return { ...await enrichFresh(held, { since: iso(from) }), took: Date.now() - from };
    }));
    assert.deepEqual([out.tried, out.sec_deferred, starts.length], [0, true, 0]);
    assert.ok(out.took >= X.SEC_LEASE_WAIT_MS && out.took < X.SEC_LEASE_WAIT_MS + 2_000, `${out.took} ms`);
    assert.notEqual(meta(held, "sec_refresh_until"), null, "the other reader's lease is left alone");
  } finally { X.bindSecGap({}); }
});
