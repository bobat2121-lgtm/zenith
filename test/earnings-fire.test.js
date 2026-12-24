// Earnings summaries: the routine fire (worker/src/earnings-fire.js, the "fire" sub-stage of earnings-tick.js).
// Synthetic rows only (watches TST and TS2, company "Testco", example.com pages, a made-up EDGAR folder and a
// made-up trigger id); every fetch is a stub and nothing goes to the network.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { hookJsonImports, zenithDb, newsDb, TOKENS } from "./helpers/worker-env.js";
import { insertRow, rows, roundTrips, addItem, filing, edgarIndexHtml, releaseHtml, remarksHtml, TESTCO_TRANSCRIPT } from "./helpers/earnings-fixtures.js";
import { virtualTick, slow } from "./helpers/earnings-clock.js";
import { fireFor, sendFire, fireSecrets, fireStage, FIRE_BETA, FIRE_URL_RE, FIRE_TIMEOUT_MS, DUE_FIRES_SQL, RESEND_DUE_SQL } from "../worker/src/earnings-fire.js";

hookJsonImports();
const { earningsTick } = await import("../worker/src/earnings-tick.js");
const { default: worker } = await import("../worker/src/index.js");

const fixture = (name) => readFileSync(new URL(`./fixtures/earnings/${name}`, import.meta.url), "utf8");
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const iso = (ms) => new Date(ms).toISOString();
const REL = "2026-11-10T21:05:00.000Z";   // 16:05 ET
const CALL = "2026-11-10T21:30:00.000Z";
const NOW = Date.parse(REL) + 10 * MIN;
const FIRE_URL = "https://api.anthropic.com/v1/claude_code/routines/trig_SynTest01abcd/fire";
const FIRE_TOKEN = "syn-fire-token-7f3a9c1e5b2d4a6f8e0c";
const SECRETS = { EARNINGS_FIRE_URL: FIRE_URL, EARNINGS_FIRE_TOKEN: FIRE_TOKEN };
const SA = "https://stockanalysis.com";

// summarize, cursors set, TST (source stockanalysis:tst, probed ok) and TS2 (no source); the transcript host is
// paused so no probe, poll or terms request is made unless a test opens it.
function newEnv({ mode = "summarize", secrets = SECRETS, paused = true, ...extra } = {}) {
  const env = { DB: zenithDb(), EARNINGS: mode, CONTACT_EMAIL: "ops@example.com", ...secrets, ...extra };
  insertRow(env.DB, "earnings_state", { key: "cursor_cov", value: "0" });
  insertRow(env.DB, "earnings_state", { key: "cursor_aux", value: "0" });
  insertRow(env.DB, "earnings_state", { key: "terms_next_at", value: iso(NOW + 3 * DAY) });
  env.tst = insertRow(env.DB, "earnings_watch", rows.watch({ transcript_status: "ok", source_keys_json: JSON.stringify(["tst", "tst_releases", "edgar_tst"]) }));
  env.ts2 = insertRow(env.DB, "earnings_watch", rows.watch({ subject: "TS2", display_name: "Testco Two Inc.", ticker: "TS2", cik: "0000000002",
    source_keys_json: JSON.stringify(["ts2", "edgar_ts2"]), aliases_json: JSON.stringify(["Testco Two"]), ir_hosts_json: "[]", transcript_source: null }));
  if (paused) insertRow(env.DB, "earnings_hosts", rows.host({ paused_until: "9999-12-31T00:00:00Z", pause_reason: "test" }));
  return env;
}
// A released event with its release text (and optionally more texts); returns the event id.
let n = 0;
function released(env, { watch = env.tst, releaseAt = REL, state = "released", transcript = false, subject = "TST" } = {}) {
  const k = ++n;
  const id = insertRow(env.DB, "earnings_events", rows.event({ watch_id: watch, subject, period_key: `FY2026Q${(k % 4) + 1}-${k}`.slice(0, 16), state,
    release_at: releaseAt, release_src: "sec", call_at: CALL, call_at_source: "release", poll_next_at: state === "released" ? iso(NOW + 5 * DAY) : null }));
  insertRow(env.DB, "earnings_texts", rows.text({ event_id: id, item_id: 5000 + k, body: `Testco Corp. release ${k}. Revenue was $16.0 million.` }));
  if (transcript) addTranscript(env, id, k);
  return id;
}
function addTranscript(env, id, k = id) {
  return insertRow(env.DB, "earnings_texts", rows.text({ event_id: id, kind: "transcript", trust: "third_party", source: "stockanalysis", pipeline: null,
    item_id: null, url: `${SA}/stocks/tst/transcripts/${k}-q3-2026/`, body: `${TESTCO_TRANSCRIPT}\nCall ${k}.` }));
}
// A fetch stub: routine fires answer `fire` (a function of the call index or a fixed reply); other URLs from routes.
function stub({ routes = {}, fire = () => ({ status: 200, body: JSON.stringify({ type: "routine_fire", claude_code_session_id: "session_syn01",
  claude_code_session_url: "https://claude.ai/code/session_syn01" }) }) } = {}) {
  const calls = [];
  const fn = async (url, init = {}) => {
    const u = String(url);
    calls.push({ url: u, init });
    if (u.startsWith("https://api.anthropic.com/")) {
      const r = fire(calls.filter((c) => c.url.startsWith("https://api.anthropic.com/")).length);
      if (r.hang) return new Promise(() => {});
      if (r.throw) throw new Error(r.throw);
      return new Response(r.body ?? "", { status: r.status ?? 200, headers: { "content-type": "application/json" } });
    }
    const r = routes[u];
    if (!r) return new Response("not found", { status: 404 });
    return new Response(r.body ?? "", { status: r.status ?? 200, headers: { "content-type": "text/html; charset=utf-8" } });
  };
  fn.calls = calls;
  fn.fires = () => calls.filter((c) => c.url.startsWith("https://api.anthropic.com/"));
  return fn;
}
const tick = (env, fetchImpl, now = NOW) => earningsTick(env, { now, fetchImpl });
const q = (env, sql, ...a) => env.DB.rows(sql, ...a).map((r) => ({ ...r }));
const fires = (env) => q(env, "SELECT event_id, stage, gen, attempt, reason, at, outcome, http_status, session_id FROM earnings_fires ORDER BY id");

// --- the request -------------------------------------------------------------------------------------
test("EF-1: detect makes no fire row and no request (the stage does not run)", async () => {
  const env = newEnv({ mode: "detect" });
  released(env);
  released(env, { state: "transcript_found", transcript: true });
  const f = stub();
  const r = await tick(env, f);
  assert.equal(r.fire, null);
  assert.equal(f.fires().length, 0);
  assert.equal(fires(env).length, 0);
});

test("EF-2: summarize with a release text: exactly one POST with the exact URL, headers and body; sent, session id stored", async () => {
  const env = newEnv();
  const id = released(env);
  const f = stub();
  const r = await tick(env, f);
  assert.equal(f.calls.length, 1, "the fire only");
  const [c] = f.fires();
  assert.equal(c.url, FIRE_URL);
  assert.equal(c.init.method, "POST");
  assert.equal(c.init.redirect, "manual");
  assert.deepEqual(c.init.headers, { "Authorization": `Bearer ${FIRE_TOKEN}`, "anthropic-beta": "experimental-cc-routine-2026-04-01",
    "anthropic-version": "2023-06-01", "Content-Type": "application/json" });
  assert.equal(FIRE_BETA, "experimental-cc-routine-2026-04-01");
  assert.equal(c.init.body, `{"text":"event=${id} stage=first_take"}`);
  assert.deepEqual(fires(env), [{ event_id: id, stage: "first_take", gen: 1, attempt: 1, reason: "release", at: iso(NOW), outcome: "sent", http_status: 200,
    session_id: "session_syn01" }]);
  assert.equal(r.changed, true);
  assert.deepEqual(r.fire, { due: 1, fired: 1, outcomes: { sent: 1 }, waiting: 0, changed: true });
  // Nothing more: the next ticks send nothing while attempt 1 is younger than 10 minutes.
  await tick(env, f, NOW + 5 * MIN);
  assert.equal(f.fires().length, 1);
});

test("EF-2: an event with a summary, an old release, a disabled watch or no release text is not fired", async () => {
  const env = newEnv();
  const withSummary = released(env);
  insertRow(env.DB, "earnings_summaries", rows.summary({ event_id: withSummary }));
  released(env, { releaseAt: iso(NOW - 15 * DAY) });
  const off = insertRow(env.DB, "earnings_watch", rows.watch({ subject: "TS3", ticker: "TS3", cik: null, enabled: 0 }));
  released(env, { watch: off, subject: "TS3" });
  insertRow(env.DB, "earnings_events", rows.event({ watch_id: env.tst, period_key: "NOTEXT", release_at: REL }));
  const f = stub();
  const r = await tick(env, f);
  assert.equal(f.fires().length, 0);
  assert.equal(fires(env).length, 0);
  assert.equal(r.fire.due, 0);
  assert.equal(r.fire.changed, false);
});

test("ET-10: an idle summarize tick takes 8 round trips (the due-fires read); detect stays at 7", async () => {
  for (const [mode, want] of [["summarize", 8], ["detect", 7]]) {
    const env = newEnv({ mode });
    const id = released(env);
    insertRow(env.DB, "earnings_fires", rows.fire({ event_id: id, at: iso(NOW - 2 * MIN) }));
    const DB = roundTrips(env.DB);
    const f = stub();
    const r = await tick({ ...env, DB }, f);
    assert.equal(DB.counter.count, want, `${mode}\n${DB.counter.log.join("\n")}`);
    assert.equal(r.changed, false);
    assert.equal(f.calls.length, 0);
  }
});

// --- dedupe ------------------------------------------------------------------------------------------
test("EF-3: two isolates racing on one database send one request (the ON CONFLICT lock)", async () => {
  const env = newEnv();
  const id = released(env);
  // Both ticks read the due fires before either locks.
  let waiting = [];
  const gate = (st) => ({ ...st, bind: (...a) => gate(st.bind(...a)), all: async () => {
    const r = await st.all();
    if (st.sql === DUE_FIRES_SQL) {
      await new Promise((res) => { waiting.push(res); if (waiting.length === 2) { waiting.forEach((w) => w()); waiting = []; } });
    }
    return r;
  }, inner: st.inner ?? st, sql: st.sql });
  const DB = { ...env.DB, db: env.DB.db, rows: (...a) => env.DB.rows(...a), prepare: (sql) => gate(env.DB.prepare(sql)),
    batch: (stmts) => env.DB.batch(stmts.map((s) => s.inner ?? s)) };
  const f = stub();
  const [a, b] = await Promise.all([tick({ ...env, DB }, f), tick({ ...env, DB }, f)]);
  assert.equal(a.fire.due + b.fire.due, 2, "both saw the fire due");
  assert.equal(f.fires().length, 1, "one request");
  assert.equal(a.fire.fired + b.fire.fired, 1);
  assert.deepEqual(fires(env).map((x) => [x.event_id, x.attempt, x.outcome]), [[id, 1, "sent"]]);
});

test("EF-4: no claim 10 minutes after attempt 1 -> one refire (attempt 2); a claim -> none; never a third", async () => {
  const env = newEnv();
  const id = released(env);
  const f = stub();
  await tick(env, f);
  await tick(env, f, NOW + 9 * MIN);
  assert.equal(f.fires().length, 1, "not before 10 minutes");
  await tick(env, f, NOW + 10 * MIN);
  assert.equal(f.fires().length, 2);
  assert.equal(f.fires()[1].init.body, `{"text":"event=${id} stage=first_take"}`);
  assert.deepEqual(fires(env).map((x) => [x.attempt, x.reason, x.outcome]), [[1, "release", "sent"], [2, "refire", "sent"]]);
  await tick(env, f, NOW + 30 * MIN);
  await tick(env, f, NOW + 3 * HOUR);
  assert.equal(f.fires().length, 2, "never a third automatic fire");

  // A claim after attempt 1: no refire.
  const env2 = newEnv();
  const id2 = released(env2);
  const g = stub();
  await tick(env2, g);
  insertRow(env2.DB, "earnings_claims", rows.claim({ event_id: id2, at: iso(NOW + 2 * MIN), lease_until: iso(NOW + 32 * MIN) }));
  await tick(env2, g, NOW + 40 * MIN);
  assert.equal(g.fires().length, 1);
  // A claim older than attempt 1 does not count.
  const env3 = newEnv();
  const id3 = released(env3);
  insertRow(env3.DB, "earnings_claims", rows.claim({ event_id: id3, at: iso(NOW - 5 * MIN), lease_until: iso(NOW - MIN) }));
  const h = stub();
  await tick(env3, h);
  await tick(env3, h, NOW + 11 * MIN);
  assert.equal(h.fires().length, 2);
});

test("EF-4: fireFor follows the due rule (pure)", () => {
  const base = { event_id: 1, gen: 1, has_release: 1, has_summary: 0, full_text_id: null, full_covered: 0, ft1_at: null, ft1_outcome: null, ft2: 0,
    ft_claim_at: null, fu1_at: null, fu1_outcome: null, fu2: 0, fu_claim_at: null };
  const t = NOW;
  assert.deepEqual(fireFor(base, t), { stage: "first_take", gen: 1, attempt: 1, reason: "release" });
  assert.equal(fireFor({ ...base, has_summary: 1 }, t), null);
  assert.equal(fireFor({ ...base, has_release: 0 }, t), null);
  assert.equal(fireFor({ ...base, ft1_at: iso(t - 9 * MIN), ft1_outcome: "sent" }, t), null);
  assert.deepEqual(fireFor({ ...base, ft1_at: iso(t - 10 * MIN), ft1_outcome: "error" }, t), { stage: "first_take", gen: 1, attempt: 2, reason: "refire" });
  assert.equal(fireFor({ ...base, ft1_at: iso(t - 20 * MIN), ft1_outcome: "no_secret" }, t), null, "recorded once");
  assert.equal(fireFor({ ...base, ft1_at: iso(t - 20 * MIN), ft1_outcome: "bad_url" }, t), null, "recorded once");
  assert.equal(fireFor({ ...base, ft1_at: iso(t - 20 * MIN), ft1_outcome: "sent", ft_claim_at: iso(t - 15 * MIN) }, t), null);
  assert.equal(fireFor({ ...base, ft1_at: iso(t - 20 * MIN), ft1_outcome: "sent", ft2: 1 }, t), null);
  // Full-source text: full, never first_take.
  assert.deepEqual(fireFor({ ...base, full_text_id: 7 }, t), { stage: "full", gen: 1, attempt: 1, reason: "transcript" });
  assert.deepEqual(fireFor({ ...base, full_text_id: 7, has_summary: 1, ft1_at: iso(t - HOUR) }, t), { stage: "full", gen: 1, attempt: 1, reason: "transcript" });
  assert.equal(fireFor({ ...base, full_text_id: 7, full_covered: 1 }, t), null);
});

// --- secrets and outcomes ----------------------------------------------------------------------------
test("EF-5: missing secrets -> no_secret, a URL of the wrong shape -> bad_url; recorded once, no request", async () => {
  const bad = ["http://api.anthropic.com/v1/claude_code/routines/trig_SynTest01abcd/fire", "https://api.anthropic.com/v1/claude_code/routines/trig_short/fire",
    "https://api.example.com/v1/claude_code/routines/trig_SynTest01abcd/fire", `${FIRE_URL}?x=1`, "https://api.anthropic.com/v1/claude_code/routines/trig_SynTest01abcd/fire/"];
  for (const u of bad) assert.equal(FIRE_URL_RE.test(u), false, u);
  assert.equal(FIRE_URL_RE.test(FIRE_URL), true);
  assert.deepEqual(fireSecrets({}), { outcome: "no_secret" });
  assert.deepEqual(fireSecrets({ EARNINGS_FIRE_URL: FIRE_URL }), { outcome: "no_secret" });
  assert.deepEqual(fireSecrets({ EARNINGS_FIRE_TOKEN: FIRE_TOKEN }), { outcome: "no_secret" });
  assert.deepEqual(fireSecrets({ EARNINGS_FIRE_URL: bad[1], EARNINGS_FIRE_TOKEN: FIRE_TOKEN }), { outcome: "bad_url" });
  for (const [secrets, outcome] of [[{}, "no_secret"], [{ EARNINGS_FIRE_URL: FIRE_URL }, "no_secret"], [{ EARNINGS_FIRE_URL: bad[2], EARNINGS_FIRE_TOKEN: FIRE_TOKEN }, "bad_url"]]) {
    const env = newEnv({ secrets });
    const id = released(env);
    const f = stub();
    const r = await tick(env, f);
    assert.equal(f.calls.length, 0, outcome);
    assert.deepEqual(fires(env).map((x) => [x.event_id, x.stage, x.attempt, x.outcome, x.http_status]), [[id, "first_take", 1, outcome, null]]);
    assert.equal(r.changed, true);
    await tick(env, f, NOW + 15 * MIN);
    await tick(env, f, NOW + 2 * HOUR);
    assert.equal(fires(env).length, 1, "recorded once per event, stage and gen");
    assert.equal(f.calls.length, 0);
  }
});

test("EF-6: 401 and 403 -> auth, 429 -> rate_limited, 500, a redirect or a thrown fetch -> error", async () => {
  for (const [reply, outcome, http] of [[{ status: 401 }, "auth", 401], [{ status: 403 }, "auth", 403], [{ status: 429 }, "rate_limited", 429],
    [{ status: 500 }, "error", 500], [{ status: 302 }, "error", 302], [{ throw: "boom" }, "error", null], [{ status: 200, body: "not json" }, "sent", 200]]) {
    const env = newEnv();
    released(env);
    const f = stub({ fire: () => reply });
    await tick(env, f);
    const [row] = fires(env);
    assert.deepEqual([row.outcome, row.http_status, row.session_id], [outcome, http, null], JSON.stringify(reply));
  }
});

test("EF-6: a fire that never answers is abandoned at the timeout as error (no timer left pending)", async () => {
  const set = mock.method(globalThis, "setTimeout");
  const clear = mock.method(globalThis, "clearTimeout");
  try {
    let aborted = false;
    const hang = async (_url, init) => { init.signal.addEventListener("abort", () => { aborted = true; }); return new Promise(() => {}); };
    const r = await sendFire({ url: FIRE_URL, token: FIRE_TOKEN }, 3, "full", { fetchImpl: hang, timeoutMs: 30 });
    assert.deepEqual(r, { outcome: "error", http_status: null, session_id: null });
    assert.equal(aborted, true);
    const mine = set.mock.calls.filter((c) => c.arguments[1] === 30).map((c) => c.result);
    assert.equal(mine.length, 1);
    assert.ok(clear.mock.calls.some((c) => c.arguments[0] === mine[0]));
  } finally { set.mock.restore(); clear.mock.restore(); }
  const ok = await sendFire({ url: FIRE_URL, token: FIRE_TOKEN }, 3, "full", { fetchImpl: async () => new Response(JSON.stringify({ claude_code_session_id: `session_${"x".repeat(100)}` })) });
  assert.equal(ok.outcome, "sent");
  assert.equal(ok.session_id.length, 80, "at most 80 characters");
});

test("EF-7: at most 4 fires a tick and 25 in the trailing hour; over a cap nothing is written", async () => {
  const env = newEnv();
  const ids = Array.from({ length: 6 }, (_, i) => released(env, { releaseAt: iso(Date.parse(REL) + i * MIN) }));
  const f = stub();
  const r1 = await tick(env, f);
  assert.equal(f.fires().length, 4);
  assert.equal(r1.fire.waiting, 2);
  assert.deepEqual(fires(env).map((x) => x.event_id), ids.slice(0, 4), "oldest release first");
  await tick(env, f, NOW + MIN);
  assert.equal(f.fires().length, 6);

  const env2 = newEnv();
  const old = released(env2, { releaseAt: iso(NOW - 2 * DAY) });
  for (let i = 0; i < 23; i++) insertRow(env2.DB, "earnings_fires", rows.fire({ event_id: old, gen: i + 1, at: iso(NOW - 50 * MIN + i * MIN), outcome: i % 2 ? "sent" : "pending" }));
  insertRow(env2.DB, "earnings_fires", rows.fire({ event_id: old, gen: 99, at: iso(NOW - 61 * MIN) }));       // outside the hour
  insertRow(env2.DB, "earnings_fires", rows.fire({ event_id: old, gen: 98, at: iso(NOW - 5 * MIN), outcome: "error" })); // not counted
  insertRow(env2.DB, "earnings_summaries", rows.summary({ event_id: old }));
  for (let i = 0; i < 4; i++) released(env2, { releaseAt: iso(Date.parse(REL) + i * MIN) });
  const g = stub();
  const r2 = await tick(env2, g);
  assert.equal(g.fires().length, 2, "23 in the hour: room for 2");
  assert.equal(r2.fire.waiting, 2);
  const before = fires(env2).length;
  const r3 = await tick(env2, g, NOW + MIN);
  assert.equal(g.fires().length, 2, "25 in the hour: none");
  assert.equal(fires(env2).length, before, "no row written over the cap");
  assert.equal(r3.fire.capped, "hour_cap");
});

test("EF-7: a fire starts only with more than its timeout plus 0.5 s left; otherwise nothing is locked and it waits", async () => {
  const env = newEnv();
  released(env);
  released(env, { releaseAt: iso(Date.parse(REL) + MIN) });
  const f = stub();
  const ctx = (ms) => ({ now: NOW, at: iso(NOW), left: () => ms, fetchImpl: f, dry: false });
  for (const ms of [0, 4000, FIRE_TIMEOUT_MS + 500]) {
    const r = await fireStage(env, ctx(ms));
    assert.equal(f.calls.length, 0, `${ms} ms left: no request`);
    assert.equal(fires(env).length, 0, `${ms} ms left: no row`);
    assert.deepEqual(r, { due: 2, fired: 0, outcomes: {}, waiting: 2, changed: false }, `${ms} ms left`);
  }
  const r = await fireStage(env, ctx(FIRE_TIMEOUT_MS + 501));
  assert.equal(f.fires().length, 2);
  assert.equal(r.fired, 2);
  assert.deepEqual(fires(env).map((x) => x.outcome), ["sent", "sent"]);
});

// --- full ---------------------------------------------------------------------------------------------
test("EF-8: a transcript found by the poll fires full in the same tick (and first_take is no longer due)", async () => {
  const env = newEnv({ paused: false });
  insertRow(env.DB, "earnings_hosts", rows.host({ robots_status: "ok", robots_text: "User-agent: *\nDisallow: /e/\n", robots_at: iso(NOW - HOUR), hour_key: null, hour_count: 0 }));
  const id = insertRow(env.DB, "earnings_events", rows.event({ watch_id: env.tst, release_at: REL, release_src: "sec", call_at: CALL, call_at_source: "release",
    poll_next_at: iso(Date.parse(CALL) + 30 * MIN), transcript_candidate_url: `${SA}/stocks/tst/transcripts/1003-q3-2026/` }));
  insertRow(env.DB, "earnings_texts", rows.text({ event_id: id }));
  const T = Date.parse(CALL) + 31 * MIN;
  insertRow(env.DB, "earnings_fires", rows.fire({ event_id: id, at: iso(T - 30 * MIN) }));
  const f = stub({ routes: { [`${SA}/stocks/tst/transcripts/1003-q3-2026/`]: { body: fixture("tst-transcript.html") } } });
  const r = await tick(env, f, T);
  assert.equal(r.poll.found, 1);
  assert.equal(q(env, "SELECT state FROM earnings_events WHERE id = ?", id)[0].state, "transcript_found");
  assert.equal(f.fires().length, 1);
  assert.equal(f.fires()[0].init.body, `{"text":"event=${id} stage=full"}`);
  assert.deepEqual(fires(env).map((x) => [x.stage, x.attempt, x.reason, x.outcome]), [["first_take", 1, "release", "sent"], ["full", 1, "transcript", "sent"]]);
  // A full summary that includes the newest full-source text: nothing more is due; a newer transcript makes full due again
  // only under a new gen (owner actions), so no automatic fire.
  const tid = q(env, "SELECT id FROM earnings_texts WHERE kind = 'transcript'")[0].id;
  insertRow(env.DB, "earnings_summaries", rows.summary({ event_id: id, stage: "full", text_ids_json: JSON.stringify([1, tid]) }));
  await tick(env, f, T + HOUR);
  assert.equal(f.fires().length, 1);
});

test("EF-8: a full summary built from an older full-source text does not cover a newer transcript: one full fire", async () => {
  const env = newEnv();
  const id = released(env, { watch: env.ts2, subject: "TS2" });
  const releaseId = q(env, "SELECT id FROM earnings_texts WHERE event_id = ? AND kind = 'release'", id)[0].id;
  const remarks = insertRow(env.DB, "earnings_texts", rows.text({ event_id: id, kind: "remarks", source: "edgar", item_id: null,
    url: "https://www.sec.gov/Archives/edgar/data/2/000000000226000001/ex992.htm", body: "Testco Two prepared remarks. Revenue was $16.0 million." }));
  insertRow(env.DB, "earnings_summaries", rows.summary({ event_id: id, stage: "full", text_ids_json: JSON.stringify([releaseId, remarks]) }));
  const f = stub();
  const r1 = await tick(env, f);
  assert.equal(f.fires().length, 0, "the summary covers the newest full-source text (the remarks)");
  assert.equal(r1.fire.due, 0);
  const tid = addTranscript(env, id);
  assert.ok(tid > remarks);
  await tick(env, f, NOW + MIN);
  assert.equal(f.fires().length, 1);
  assert.equal(f.fires()[0].init.body, `{"text":"event=${id} stage=full"}`);
  assert.deepEqual(fires(env).map((x) => [x.event_id, x.stage, x.attempt, x.reason, x.outcome]), [[id, "full", 1, "transcript", "sent"]]);
});

test("EF-8: full fires before first_take, oldest release first", async () => {
  const env = newEnv();
  const a = released(env, { releaseAt: iso(Date.parse(REL) - HOUR) });
  const b = released(env, { state: "transcript_found", transcript: true });
  const f = stub();
  await tick(env, f);
  assert.deepEqual(fires(env).map((x) => [x.event_id, x.stage]), [[b, "full"], [a, "first_take"]]);
});

test("EF-9: the fire token never appears in a log line, a tick result or a stored row", async () => {
  const env = newEnv({ ...TOKENS });
  env.NEWS = newsDb();
  released(env);
  released(env, { state: "transcript_found", transcript: true });
  const lines = [];
  const spies = ["log", "warn", "error", "info"].map((k) => mock.method(console, k, (...a) => { lines.push(a.map(String).join(" ")); }));
  const realFetch = globalThis.fetch;
  const f = stub({ fire: (i) => (i === 1 ? { status: 401 } : { status: 200, body: "{}" }) });
  globalThis.fetch = f;
  try {
    const waits = [];
    await worker.scheduled({ cron: "*/5 * * * *", scheduledTime: NOW }, env, { waitUntil: (p) => waits.push(p) });
    await Promise.all(waits);
    const r = await earningsTick(env, { now: NOW + 20 * MIN, fetchImpl: f });
    lines.push(JSON.stringify(r));
  } finally { globalThis.fetch = realFetch; spies.forEach((s) => s.mock.restore()); }
  assert.ok(f.fires().length >= 2, "fires were sent");
  assert.ok(lines.some((l) => l.startsWith("earnings ")), "the earnings line was logged");
  for (const l of lines) assert.ok(!l.includes(FIRE_TOKEN) && !l.includes("syn-fire-token"), l);
  const tables = q(env, "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").map((t) => t.name);
  for (const t of tables) {
    const dump = JSON.stringify(q(env, `SELECT * FROM "${t}"`));
    assert.ok(!dump.includes(FIRE_TOKEN), t);
    assert.ok(!dump.includes(FIRE_URL), t);
  }
});

test("EF-10: EX-99.2 prepared remarks: a watch with no transcript source fires full only; one with a source fires first_take and keeps polling", async () => {
  const index = (f) => edgarIndexHtml(f, [{ type: "8-K", description: "Current report", file: "tst-8k.htm" }, { type: "EX-99.1", description: "Press release", file: "ex991.htm" },
    { type: "EX-99.2", description: "Prepared remarks", file: "ex992.htm" }]);
  // remarksHtml() names "Testco" only: it passes the company check for TST and fails it for TS2 ("Testco Two"). Remarks that
  // fail it are not full-source text: that TS2 event fires its first take like any other release.
  const named = remarksHtml("Prepared remarks of the Testco Two fourth quarter 2025 earnings call.");
  for (const [i, [watch, remarks, state, stage]] of [["ts2", named, "transcript_found", "full"], ["ts2", remarksHtml(), "released", "first_take"],
    ["tst", remarksHtml(), "released", "first_take"]].entries()) {
    const env = newEnv();
    const f = filing(91 + i);
    addItem(env.DB, { source_key: `edgar_${watch}`, ticker: watch.toUpperCase(), title: "Testco Two Inc.: 8-K [Items 2.02, 9.01] filed 2026-11-10", url: f.filingUrl,
      nm_first_seen: REL, ingested_at: REL });
    const fetchImpl = stub({ routes: { [f.indexUrl]: { body: index(f) }, [`${f.folder}ex991.htm`]: { body: releaseHtml({ headline: "Testco Two Reports Fourth Quarter 2025 Results" }) },
      [`${f.folder}ex992.htm`]: { body: remarks } } });
    await tick(env, fetchImpl);
    const [ev] = q(env, "SELECT * FROM earnings_events");
    const label = `${watch} ${stage}`;
    assert.equal(ev.state, state, label);
    assert.deepEqual(q(env, "SELECT kind, source FROM earnings_texts ORDER BY id").map((t) => t.kind), ["release", "remarks"]);
    assert.deepEqual(fires(env).map((x) => [x.event_id, x.stage, x.attempt]), [[ev.id, stage, 1]], `${label}: exactly one fire`);
    assert.equal(fetchImpl.fires()[0].init.body, `{"text":"event=${ev.id} stage=${stage}"}`);
    assert.equal(ev.poll_next_at != null, watch === "tst", "polling continues only for a watch with a source");
    // Later ticks: no first_take for the no-source watch with full-source remarks, no second fire for any.
    await tick(env, fetchImpl, NOW + 5 * MIN);
    assert.equal(fires(env).length, 1);
  }
});

// --- the fire and the Stock Analysis requests --------------------------------------------------------
// The transcript host open (robots.txt fresh), events due an index read (periods the index does not list) and one whose
// index entry was found (its page is due first, on the host's page slot). Ticks on the virtual clock, every request
// (the fire too) taking 300 ms of it.
const INDEX = `${SA}/stocks/tst/transcripts/`;
const PAGE = `${SA}/stocks/tst/transcripts/1003-q3-2026/`;
const NOT_READY = fixture("tst-transcript.html").replace(/<section aria-label="Full transcript">[\s\S]*<\/section>/, '<section aria-label="Full transcript"></section>');
function openHost(env, at, polls) {
  insertRow(env.DB, "earnings_hosts", rows.host({ robots_status: "ok", robots_text: "User-agent: *\nDisallow: /e/\n", robots_at: iso(at - HOUR), hour_key: null, hour_count: 0 }));
  for (let i = 0; i < polls; i++) {
    insertRow(env.DB, "earnings_events", rows.event({ watch_id: env.tst, period_key: `FY2030Q${i + 1}`, period_label: null, release_at: REL, release_src: "sec",
      call_at: CALL, call_at_source: "release", poll_next_at: iso(at - 20 * MIN) }));
  }
  return insertRow(env.DB, "earnings_events", rows.event({ watch_id: env.tst, release_at: REL, release_src: "sec", call_at: CALL, call_at_source: "release",
    poll_next_at: iso(at - MIN), poll_last_status: "entry_found", transcript_candidate_url: PAGE }));
}

test("EF-11: transcript requests never hold a fire: a first take due while polls are due and answers are slow is sent first, every tick", async () => {
  const T = Date.parse(CALL) + 31 * MIN;
  const env = newEnv({ paused: false });
  openHost(env, T, 3);
  const f = slow(stub({ routes: { [INDEX]: { body: fixture("tst-index.html") }, [PAGE]: { body: NOT_READY } } }), 300);
  for (let k = 0; k < 4; k++) {
    const at = T + k * 5 * MIN;
    const id = released(env, { releaseAt: iso(at - MIN) });    // a new release this tick: its first take is due
    const n = f.calls.length;
    const r = await virtualTick(earningsTick, env, { now: at, fetchImpl: f });
    const sent = f.calls.slice(n).map((c) => (c.url.startsWith("https://api.anthropic.com/") ? "fire" : c.url));
    assert.equal(r.fire.fired, 1, `tick ${k}: ${JSON.stringify(r.fire)}`);
    assert.equal(sent[0], "fire", `tick ${k}: ${JSON.stringify(sent)}`);
    assert.ok(r.poll.requests >= 1, `tick ${k}: the polls go on`);
    if (k === 0) assert.deepEqual(sent, ["fire", PAGE, INDEX], "two transcript requests 3 s apart after the fire");
    assert.deepEqual(fires(env).filter((x) => x.event_id === id).map((x) => [x.stage, x.attempt, x.outcome]), [["first_take", 1, "sent"]]);
  }
});

test("EF-12: a transcript the poll stores fires full in the same tick (fire_late); a re-fire due waits for that pass; no request eats its time", async () => {
  const T = Date.parse(CALL) + 31 * MIN;
  for (const mode of ["summarize", "detect"]) {
    const env = newEnv({ paused: false, mode });
    const id = openHost(env, T, 2);
    insertRow(env.DB, "earnings_texts", rows.text({ event_id: id }));
    insertRow(env.DB, "earnings_fires", rows.fire({ event_id: id, at: iso(T - 30 * MIN) }));   // first take sent, no claim: a re-fire is due
    const f = slow(stub({ routes: { [INDEX]: { body: fixture("tst-index.html") }, [PAGE]: { body: fixture("tst-transcript.html") } } }), 300);
    const r = await virtualTick(earningsTick, env, { now: T, fetchImpl: f });
    assert.equal(r.poll.found, 1, mode);
    if (mode === "summarize") {
      assert.equal(r.fire.deferred, 1, "the re-fire waits for the late pass");
      assert.deepEqual([r.poll.requests, r.poll.refused], [1, "deadline"], "no index read after the find: it would leave the fire no time");
      assert.equal(r.fire_late.fired, 1);
      assert.deepEqual(fires(env).map((x) => [x.stage, x.attempt, x.reason, x.outcome]), [["first_take", 1, "release", "sent"], ["full", 1, "transcript", "sent"]],
        "full, and no first-take re-fire");
    } else {
      assert.equal(r.poll.requests, 2, "detect owes no fire: the index read goes");
      assert.equal(r.fire_late, undefined);
    }
  }
});

test("dry tick: the fire stage reports what is due and writes and sends nothing", async () => {
  const env = newEnv();
  released(env);
  const f = stub();
  const r = await earningsTick(env, { now: NOW, fetchImpl: f, dry: true });
  assert.equal(r.fire.due, 1);
  assert.equal(f.calls.length, 0);
  assert.equal(fires(env).length, 0);
});

// --- resends (EARNINGS_RETRY_MIN) ----------------------------------------------------------------------
const REFUSED = () => ({ status: 429, body: "{}" });
const RETRY = { EARNINGS_RETRY_MIN: "60" };
const START = Date.parse(REL);
// An event whose stage was started twice, the second time at `at`.
function twice(env, at, { outcome = "rate_limited", stage = "first_take", watch, subject, transcript = false, releaseAt } = {}) {
  const id = released(env, { watch, subject, transcript, releaseAt, state: transcript ? "transcript_found" : "released" });
  const reason = stage === "full" ? "transcript" : "release";
  insertRow(env.DB, "earnings_fires", rows.fire({ event_id: id, stage, reason, at: iso(at - 10 * MIN), outcome, http_status: 429, session_id: null }));
  insertRow(env.DB, "earnings_fires", rows.fire({ event_id: id, stage, attempt: 2, reason: "refire", at: iso(at), outcome, http_status: 429, session_id: null }));
  return id;
}
const claimRow = (env, id, at, over = {}) => insertRow(env.DB, "earnings_claims", rows.claim({ event_id: id, claim_id: `00000000-0000-4000-8000-${String(at).padStart(12, "0").slice(-12)}`,
  at: iso(at), lease_until: iso(at + 30 * MIN), text_ids_json: "[1]", ...over }));

test("resend: unset, 0 or any other word: the same rows, requests and statements as before, however long a stage waits", async () => {
  for (const v of [undefined, "0", "", "60m", "1441"]) {
    const env = newEnv({ EARNINGS_RETRY_MIN: v });
    twice(env, NOW);
    const before = fires(env), sql = [];
    env.DB = new Proxy(env.DB, { get: (t, k) => (k === "prepare" ? (s) => { sql.push(s); return t.prepare(s); } : typeof t[k] === "function" ? t[k].bind(t) : t[k]) });
    const f = stub({ fire: REFUSED });
    for (const h of [1, 3, 24]) await tick(env, f, NOW + h * HOUR);
    assert.equal(f.fires().length, 0, String(v));
    assert.deepEqual(fires(env), before);
    assert.ok(sql.includes(DUE_FIRES_SQL) && !sql.includes(RESEND_DUE_SQL));
  }
});

test("resend: attempt 2 goes again in its own row, 60 minutes after its last start and no sooner, refused or accepted", async () => {
  const env = newEnv(RETRY), id = twice(env, NOW);
  const f = stub({ fire: (n) => (n === 1 ? REFUSED() : { status: 200, body: JSON.stringify({ claude_code_session_id: "session_syn02" }) }) });
  await tick(env, f, NOW + 59 * MIN);
  assert.equal(f.fires().length, 0);
  const r = await tick(env, f, NOW + 60 * MIN);
  assert.equal(f.fires().length, 1);
  assert.equal(f.fires()[0].init.body, `{"text":"event=${id} stage=first_take"}`);
  assert.equal(r.fire_late.fired, 1);
  const second = () => fires(env).filter((x) => x.attempt === 2);
  assert.deepEqual(second(), [{ event_id: id, stage: "first_take", gen: 1, attempt: 2, reason: "release", at: iso(NOW + 60 * MIN), outcome: "rate_limited", http_status: 429, session_id: null }]);
  await tick(env, f, NOW + 119 * MIN);
  assert.equal(f.fires().length, 1);
  await tick(env, f, NOW + 120 * MIN);
  assert.equal(second()[0].outcome, "sent");
  assert.equal(second()[0].session_id, "session_syn02");
  await tick(env, f, NOW + 180 * MIN);
  assert.equal(f.fires().length, 3, "a start that was accepted and came to nothing goes again too");
  assert.equal(fires(env).length, 2, "still the two rows of the generation");
});

test("resend: two runs at once send one start", async () => {
  const env = newEnv(RETRY);
  twice(env, NOW);
  const f = stub(), at = NOW + 61 * MIN;
  const ctx = () => ({ now: at, at: iso(at), left: () => 60_000, fetchImpl: f, mode: "summarize" });
  // Both read the stage as due before either one's lock.
  let waiting = 0, open;
  const gate = new Promise((ok) => { open = ok; });
  const held = { ...env, DB: new Proxy(env.DB, { get: (t, k) => (k === "batch" ? async (s) => { if (++waiting === 2) open(); await gate; return t.batch(s); } : typeof t[k] === "function" ? t[k].bind(t) : t[k]) }) };
  const [a, b] = await Promise.all([fireStage(held, ctx(), { late: true }), fireStage(held, ctx(), { late: true })]);
  assert.equal(f.fires().length, 1);
  assert.deepEqual([a.fired, b.fired].sort(), [0, 1]);
});

test("resend: one a tick and 3 in any hour for the whole copy, refused ones counted; the longest waiting first", async () => {
  const env = newEnv(RETRY), ids = [0, 1, 2, 3, 4].map((k) => twice(env, NOW + k * MIN));
  const f = stub({ fire: REFUSED }), sent = () => f.fires().map((c) => Number(/event=(\d+)/.exec(c.init.body)[1]));
  const times = [];
  for (let m = 65; m <= 65 + 180; m += 5) {
    const was = f.fires().length;
    await tick(env, f, NOW + m * MIN);
    assert.ok(f.fires().length - was <= 1, "one a tick");
    if (f.fires().length > was) times.push(m);
  }
  assert.deepEqual(sent().slice(0, 6), [...ids, ids[0]], "no stage waits behind the same three");
  for (const t of times) assert.ok(times.filter((x) => x >= t && x < t + 60).length <= 3, `${times}`);
  assert.deepEqual(times.slice(0, 4), [65, 70, 75, 130]);
});

test("resend: the count of the hour holds at the lock too: a resend made after the read takes the last place", async () => {
  const env = newEnv(RETRY), at = NOW + 65 * MIN, f = stub();
  const ids = [0, 1, 2, 3].map((k) => twice(env, NOW + k * MIN));
  const resent = (list) => env.DB.db.prepare(`UPDATE earnings_fires SET reason = 'release', at = ? WHERE attempt = 2 AND event_id IN (${list.join(",")})`).run(iso(at - MIN));
  resent(ids.slice(1, 3));
  const held = { ...env, DB: new Proxy(env.DB, { get: (t, k) => (k === "batch" ? (s) => { resent([ids[3]]); return t.batch(s); } : typeof t[k] === "function" ? t[k].bind(t) : t[k]) }) };
  const r = await fireStage(held, { now: at, at: iso(at), left: () => 60_000, fetchImpl: f, mode: "summarize" }, { late: true });
  assert.deepEqual([r.due, r.fired, f.fires().length], [1, 0, 0]);
  assert.equal(fires(env).find((x) => x.event_id === ids[0] && x.attempt === 2).at, iso(NOW), "its row is untouched");
});

test("resend: none with a card, a live lease, 3 spent claims in 24 h, a disabled watch or a release over 14 days old", async () => {
  const at = NOW + 2 * HOUR;
  const go = async (set, when = at) => {
    const env = newEnv(RETRY), id = twice(env, NOW), f = stub();
    set(env, id);
    await tick(env, f, when);
    return f.fires().length;
  };
  assert.equal(await go(() => {}), 1);
  assert.equal(await go((env, id) => insertRow(env.DB, "earnings_summaries", rows.summary({ event_id: id }))), 0, "a card");
  assert.equal(await go((env, id) => claimRow(env, id, at - 10 * MIN)), 0, "a live lease");
  assert.equal(await go((env, id) => claimRow(env, id, at - 31 * MIN)), 1, "a run that claimed and died");
  assert.equal(await go((env, id) => { for (const m of [100, 70, 40]) claimRow(env, id, at - m * MIN); }), 0, "3 spent claims");
  assert.equal(await go((env, id) => { for (const m of [100, 70, 40]) claimRow(env, id, at - m * MIN); }, at + 25 * HOUR), 1, "a day later it has its tries back");
  assert.equal(await go((env) => env.DB.db.prepare("UPDATE earnings_watch SET enabled = 0").run()), 0);
  assert.equal(await go(() => {}, START + 14 * DAY - MIN), 1);
  assert.equal(await go(() => {}, START + 14 * DAY + MIN), 0);
});

test("resend: a run that claimed after attempt 1 and died is started again as attempt 2; an unclaimed one keeps today's re-fire", async () => {
  const env = newEnv(RETRY), id = released(env), f = stub();
  await tick(env, f);
  claimRow(env, id, NOW + 2 * MIN);
  await tick(env, f, NOW + 40 * MIN);
  assert.equal(f.fires().length, 1, "no re-fire after a claim, as before");
  await tick(env, f, NOW + 60 * MIN);
  assert.deepEqual(fires(env).map((x) => [x.attempt, x.reason]), [[1, "release"], [2, "release"]]);
  const other = newEnv(RETRY), g = stub({ fire: REFUSED });
  released(other);
  await tick(other, g);
  await tick(other, g, NOW + 11 * MIN);
  assert.deepEqual(fires(other).map((x) => [x.attempt, x.reason]), [[1, "release"], [2, "refire"]]);
});

test("resend: once the call is in, the full summary's stage goes again, not the first take's; a first start goes before a resend", async () => {
  const env = newEnv(RETRY), id = twice(env, NOW, { stage: "full", transcript: true }), f = stub();
  insertRow(env.DB, "earnings_summaries", rows.summary({ event_id: id }));
  const fresh = released(env);
  const r = await tick(env, f, NOW + 61 * MIN);
  assert.deepEqual(f.fires().map((c) => c.init.body), [`{"text":"event=${fresh} stage=first_take"}`, `{"text":"event=${id} stage=full"}`]);
  assert.equal(r.fire.deferred, 1);
  assert.equal(fires(env).find((x) => x.event_id === id && x.attempt === 2).reason, "transcript");
});
