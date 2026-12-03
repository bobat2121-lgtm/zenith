// Earnings summaries: the shared full-source text rule (worker/src/earnings-store.js fullSourceText / FULL_SOURCE_SQL) and
// the claim backstop's bound (worker/src/earnings-api.js BACKSTOP_TRIES).
//  - Prepared remarks that fail the company check (entity_ok 0) are never full-source text: for a watch with no
//    transcript source the event stays released, its first take fires, is claimed (also by the backstop) and posts, and
//    full is never due; remarks that name the company still make the event transcript_found and fire full only.
//  - The JS predicate and its SQL form agree on a table of every kind, source, entity_ok and watch source.
//  - The backstop hands an event out at most BACKSTOP_TRIES times per stage in 24 hours when its runs never post; a new
//    text, an owner regenerate or the other stage starts a new count; an explicit { event_id } claim is never bounded;
//    the tile lists the events given up for now (warn), and a day later the backstop tries again.
//  - Housekeeping moves an event that the old rule marked transcript_found from such remarks back to released (then
//    missing 48 h after the call); every other transcript_found event stays.
// Synthetic rows only: watches TST and TS2, company "Testco", a made-up EDGAR folder and trigger id, example.com pages and
// the verifier's Testco texts (test/fixtures/earnings/verify/). Every fetch is a stub; nothing goes to the network.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { hookJsonImports, zenithDb, newsDb, TOKENS } from "./helpers/worker-env.js";
import { insertRow, rows, addItem, filing, edgarIndexHtml, releaseHtml, remarksHtml } from "./helpers/earnings-fixtures.js";
import { seedVerifyEvent, addVerifyText, verifySummaryFor, VERIFY_TEXTS } from "./helpers/earnings-cli.js";
import { fullSourceText, FULL_SOURCE_SQL } from "../worker/src/earnings-store.js";

hookJsonImports();
const { default: worker } = await import("../worker/src/index.js");
const { earningsTick } = await import("../worker/src/earnings-tick.js");
const API = await import("../worker/src/earnings-api.js");

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const iso = (ms) => new Date(ms).toISOString();
const ETOKEN = "syn-earnings-token-0123456789abcdef-fsr";
const FIRE_URL = "https://api.anthropic.com/v1/claude_code/routines/trig_SynFullSrc01ab/fire";
const FIRE_TOKEN = "syn-fire-token-fullsource-5e2a9c";
const REL = "2026-11-10T21:05:00.000Z";          // 16:05 ET
const CALL = "2026-11-10T21:30:00.000Z";         // the release's "4:30 p.m. ET today"
const NOW = Date.parse(REL) + 10 * MIN;
const API_NOW = Date.parse("2026-03-18T16:00:00.000Z"); // the verify set's release is 2026-03-18T14:00Z
const NAMED_REMARKS = remarksHtml("Prepared remarks of the Testco Two fourth quarter 2025 earnings call.");
const OTHER_REMARKS = remarksHtml(); // names "Testco" only: fails the check for "Testco Two Inc." (alias "Testco Two", TS2)

async function frozen(fn, now) {
  mock.timers.enable({ apis: ["Date"], now });
  try { return await fn(); } finally { mock.timers.reset(); }
}
const setNow = (ms) => mock.timers.setTime(ms);
const q = (env, sql, ...a) => env.DB.rows(sql, ...a).map((r) => ({ ...r }));
const fires = (env) => q(env, "SELECT event_id, stage, attempt, reason, outcome FROM earnings_fires ORDER BY id").map((f) => [f.event_id, f.stage, f.attempt, f.reason, f.outcome]);

async function call(env, method, path, { token = ETOKEN, body } = {}) {
  const init = { method, headers: { authorization: `Bearer ${token}` } };
  if (body !== undefined) { init.body = JSON.stringify(body); init.headers["content-type"] = "application/json"; }
  const r = await worker.fetch(new Request(`https://zenith.test${path}`, init), env, { waitUntil() {} });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch { json = null; }
  return { status: r.status, json, text };
}
const claim = (env, body = {}) => call(env, "POST", "/v1/earnings/claim", { body });
const submit = (env, claimId, summary) => call(env, "POST", "/v1/earnings/summary", { body: { claim_id: claimId, summary } });
const eventView = (env, id) => call(env, "GET", `/v1/earnings?view=event&e=${id}`, { token: TOKENS.APP_TOKEN });

// summarize with the fire secrets, cursors set, one watch: TS2 (no transcript source, so no transcript host request at all).
function tickEnv() {
  const env = { DB: zenithDb(), NEWS: newsDb(), ...TOKENS, EARNINGS: "summarize", EARNINGS_TOKEN: ETOKEN, CONTACT_EMAIL: "ops@example.com",
    EARNINGS_FIRE_URL: FIRE_URL, EARNINGS_FIRE_TOKEN: FIRE_TOKEN };
  insertRow(env.DB, "earnings_state", { key: "cursor_cov", value: "0" });
  insertRow(env.DB, "earnings_state", { key: "cursor_aux", value: "0" });
  insertRow(env.DB, "earnings_watch", rows.watch({ subject: "TS2", display_name: "Testco Two Inc.", ticker: "TS2", cik: "0000000002",
    source_keys_json: JSON.stringify(["ts2", "edgar_ts2"]), aliases_json: JSON.stringify(["Testco Two"]), ir_hosts_json: "[]", transcript_source: null }));
  return env;
}
// A TS2 8-K 2.02 whose filing carries the release (EX-99.1) and prepared remarks (EX-99.2); -> the fetch stub (routine fires answer 200).
function filed(env, n, remarks) {
  const f = filing(n);
  addItem(env.DB, { source_key: "edgar_ts2", ticker: "TS2", title: "Testco Two Inc.: 8-K [Items 2.02, 9.01] filed 2026-11-10", url: f.filingUrl,
    nm_first_seen: REL, ingested_at: REL });
  const routes = {
    [f.indexUrl]: { body: edgarIndexHtml(f, [{ type: "8-K", description: "Current report", file: "tst-8k.htm" },
      { type: "EX-99.1", description: "Press release", file: "ex991.htm" }, { type: "EX-99.2", description: "Prepared remarks", file: "ex992.htm" }]) },
    [`${f.folder}ex991.htm`]: { body: releaseHtml({ headline: "Testco Two Reports Fourth Quarter 2025 Results" }) },
    [`${f.folder}ex992.htm`]: { body: remarks },
  };
  const calls = [];
  const fn = async (url) => {
    const u = String(url);
    calls.push(u);
    if (u.startsWith("https://api.anthropic.com/")) return new Response(JSON.stringify({ claude_code_session_id: "session_syn_fs" }), { status: 200 });
    const r = routes[u];
    return r ? new Response(r.body, { status: 200, headers: { "content-type": "text/html; charset=utf-8" } }) : new Response("not found", { status: 404 });
  };
  fn.fires = () => calls.filter((u) => u.startsWith("https://api.anthropic.com/"));
  fn.remarksUrl = `${f.folder}ex992.htm`;
  return fn;
}
// The 3 s wait between two transcript-host requests is not slept here (no test in this file times it).
const tick = (env, fetchImpl, now = NOW) => earningsTick(env, { now, fetchImpl, sleep: async () => {} });

// --- the rule, end to end ------------------------------------------------------------------------------
test("remarks that fail the company check (watch with no transcript source): released, first take fired, claimed and served by the backstop; never full", async () => {
  const env = tickEnv();
  const fetchImpl = filed(env, 301, OTHER_REMARKS);
  await tick(env, fetchImpl);
  const [ev] = q(env, "SELECT * FROM earnings_events");
  // The tick: both texts stored, the remarks marked; the event stays released (no transcript seen, no polling: no source).
  assert.deepEqual(q(env, "SELECT kind, source, entity_ok FROM earnings_texts ORDER BY id"),
    [{ kind: "release", source: "edgar", entity_ok: 1 }, { kind: "remarks", source: "edgar", entity_ok: 0 }]);
  assert.equal(ev.state, "released");
  assert.equal(ev.transcript_seen_at, null);
  assert.equal(ev.poll_next_at, null);
  assert.equal(ev.call_at, CALL);
  // The fire: the first take, from the release.
  assert.deepEqual(fires(env), [[ev.id, "first_take", 1, "release", "sent"]]);
  assert.equal(fetchImpl.fires().length, 1);
  await frozen(async () => {
    // The claim route: full is not due; the backstop serves the first take, the failed remarks included as marked context.
    assert.deepEqual((await claim(env, { event_id: ev.id, stage: "full" })).json, { error: "stage not due", due: "first_take" });
    const c = await claim(env, {});
    assert.equal(c.status, 200, c.text);
    assert.equal(c.json.event.id, ev.id);
    assert.equal(c.json.stage, "first_take");
    assert.deepEqual(c.json.texts.map((t) => [t.kind, t.source, t.entity_ok]), [["release", "edgar", 1], ["remarks", "edgar", 0]]);
    // The read route shows no transcript for the event.
    const v = await eventView(env, ev.id);
    assert.equal(v.status, 200);
    assert.equal(v.json.transcript, null);
    assert.equal(v.json.state, "released");
  }, NOW + MIN);
  // Later ticks: the claim came, so no re-fire, and never a full fire.
  await tick(env, fetchImpl, NOW + 20 * MIN);
  assert.deepEqual(fires(env), [[ev.id, "first_take", 1, "release", "sent"]]);
  // 48 hours after the call with no full-source text: transcript_missing, as for any other event.
  await tick(env, fetchImpl, Date.parse(CALL) + 49 * HOUR);
  assert.equal(q(env, "SELECT state FROM earnings_events")[0].state, "transcript_missing");
  assert.deepEqual(fires(env), [[ev.id, "first_take", 1, "release", "sent"]]);
  assert.equal(fetchImpl.fires().length, 1);
});

test("remarks that name the company (watch with no transcript source, unchanged): transcript_found, full fired and claimed; first take never due", async () => {
  const env = tickEnv();
  const fetchImpl = filed(env, 302, NAMED_REMARKS);
  await tick(env, fetchImpl);
  const [ev] = q(env, "SELECT * FROM earnings_events");
  assert.deepEqual(q(env, "SELECT kind, entity_ok FROM earnings_texts ORDER BY id"), [{ kind: "release", entity_ok: 1 }, { kind: "remarks", entity_ok: 1 }]);
  assert.equal(ev.state, "transcript_found");
  assert.equal(ev.transcript_seen_at, iso(NOW));
  assert.equal(ev.poll_next_at, null);
  assert.deepEqual(fires(env), [[ev.id, "full", 1, "transcript", "sent"]]);
  await frozen(async () => {
    assert.deepEqual((await claim(env, { event_id: ev.id, stage: "first_take" })).json, { error: "stage not due", due: "full" });
    const c = await claim(env, {});
    assert.equal(c.status, 200, c.text);
    assert.equal(c.json.event.id, ev.id);
    assert.equal(c.json.stage, "full");
    assert.deepEqual(c.json.texts.map((t) => [t.kind, t.entity_ok]), [["release", 1], ["remarks", 1]]);
    const v = await eventView(env, ev.id);
    assert.deepEqual(v.json.transcript, { seen_at: iso(NOW), url: fetchImpl.remarksUrl, source: "edgar" });
  }, NOW + MIN);
  await tick(env, fetchImpl, NOW + 20 * MIN);
  assert.deepEqual(fires(env), [[ev.id, "full", 1, "transcript", "sent"]]);
});

test("an event whose only remarks failed the company check posts its first take; afterwards nothing is due", async () => {
  await frozen(async () => {
    const env = { DB: zenithDb(), NEWS: newsDb(), ...TOKENS, EARNINGS: "summarize", EARNINGS_TOKEN: ETOKEN };
    // Release plus another company's EDGAR remarks (entity_ok 0) for a watch with no transcript source.
    const ev = seedVerifyEvent(env.DB, { transcriptSource: null });
    const remarks = VERIFY_TEXTS.find((t) => t.kind === "remarks");
    assert.equal(remarks.entity_ok, 0);
    assert.equal(fullSourceText({ ...remarks, source: "edgar" }, { transcript_source: null }), false);
    const c = await claim(env, {});
    assert.equal(c.status, 200, c.text);
    assert.equal(c.json.event.id, ev.event);
    assert.equal(c.json.stage, "first_take");
    setNow(API_NOW + 5 * MIN);
    const r = await submit(env, c.json.claim_id, verifySummaryFor("coverage-first-take.json", ev.event));
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.stage, "first_take");
    assert.deepEqual((await claim(env, {})).json, { nothing_due: true });
    assert.deepEqual((await claim(env, { event_id: ev.event })).json, { nothing_due: true });
  }, API_NOW);
});

// --- one rule, two forms -------------------------------------------------------------------------------
test("fullSourceText and FULL_SOURCE_SQL agree on every kind, source, entity_ok and watch source; entity_ok 0 never counts", () => {
  const db = zenithDb();
  const sql = `WITH t(kind, source, entity_ok) AS (VALUES (?1, ?2, ?3)), w(transcript_source) AS (VALUES (?4)) SELECT ${FULL_SOURCE_SQL} AS full FROM t, w`;
  const yes = [];
  let n = 0;
  for (const kind of ["release", "remarks", "transcript", "slides_text"]) {
    for (const source of ["doc_store", "edgar", "ir", "stockanalysis", "owner_url"]) {
      for (const entity of [0, 1]) {
        for (const ws of [null, "stockanalysis:tst"]) {
          const label = `${kind}/${source}/entity_ok ${entity}/${ws ?? "no source"}`;
          const js = fullSourceText({ kind, source, entity_ok: entity }, { transcript_source: ws });
          const got = db.rows(sql, kind, source, entity, ws)[0].full;
          assert.equal(typeof js, "boolean", label);
          assert.equal(Number(got) === 1, js, label);
          if (js) yes.push(label);
          n++;
        }
      }
    }
  }
  assert.equal(n, 80);
  const transcripts = ["doc_store", "edgar", "ir", "stockanalysis", "owner_url"].flatMap((s) => [`transcript/${s}/entity_ok 1/no source`,
    `transcript/${s}/entity_ok 1/stockanalysis:tst`]);
  assert.deepEqual(yes.sort(), [...transcripts, "remarks/edgar/entity_ok 1/no source", "remarks/owner_url/entity_ok 1/no source",
    "remarks/owner_url/entity_ok 1/stockanalysis:tst"].sort());
  // The JS form reads entity_ok as D1 returns it (an integer) or as a boolean; a missing value never counts.
  assert.equal(fullSourceText({ kind: "transcript", source: "stockanalysis", entity_ok: true }, {}), true);
  assert.equal(fullSourceText({ kind: "transcript", source: "stockanalysis" }, {}), false);
  assert.equal(fullSourceText(null, null), false);
});

// --- the backstop's bound ------------------------------------------------------------------------------
test("the backstop hands out an event whose runs never post at most BACKSTOP_TRIES times a stage; explicit claims are never bounded", async () => {
  assert.equal(API.BACKSTOP_TRIES, 3);
  assert.ok(!API.CLAIM_EVENT_SQL.includes("_spent"), "the explicit claim's statement has no bound");
  await frozen(async () => {
    const env = { DB: zenithDb(), NEWS: newsDb(), ...TOKENS, EARNINGS: "summarize", EARNINGS_TOKEN: ETOKEN };
    const a = seedVerifyEvent(env.DB, { transcriptSource: null }).event;
    let t = API_NOW;
    const pass = () => { t += API.LEASE_MS + MIN; setNow(t); };   // the run stopped: its lease ends with no summary
    const scan = () => q(env, API.BACKSTOP_EVENTS_SQL, iso(t), iso(t - API.BACKSTOP_DAYS * DAY), iso(t - API.BACKSTOP_TRIES_MS))
      .map((r) => [r.id, r.served_n, r.ft_spent, r.fu_spent]);
    const backstop = async (n, stage) => {
      for (let i = 0; i < n; i++) {
        const c = await claim(env, {});
        assert.equal(c.status, 200, c.text);
        assert.deepEqual([c.json.event.id, c.json.stage], [a, stage], `backstop claim ${i + 1}`);
        // A claim whose lease runs is not spent (and the backstop skips the leased event).
        assert.deepEqual((await claim(env, {})).json, { nothing_due: true });
        pass();
      }
    };
    await backstop(API.BACKSTOP_TRIES - 1, "first_take");
    assert.deepEqual(scan(), [[a, 2, 2, 0]]);
    await backstop(1, "first_take");
    assert.deepEqual(scan(), [], "given up: out of the scan");
    assert.deepEqual((await claim(env, {})).json, { nothing_due: true });
    // An explicit claim (a fire, an owner action) is never bounded.
    const ex = await claim(env, { event_id: a });
    assert.equal(ex.status, 200, ex.text);
    assert.equal(ex.json.stage, "first_take");
    pass();
    assert.deepEqual((await claim(env, {})).json, { nothing_due: true });
    // Another due event is still served while this one is given up.
    const b = seedVerifyEvent(env.DB, { subject: "TS5", ticker: "TS5", releaseAt: iso(t - HOUR), now: iso(t - HOUR) }).event;
    const cb = await claim(env, {});
    assert.equal(cb.json.event.id, b);
    insertRow(env.DB, "earnings_summaries", rows.summary({ event_id: b, claim_id: cb.json.claim_id, submitted_at: iso(t) }));
    pass();
    // A text the spent claims did not see starts the count again.
    const release = VERIFY_TEXTS.find((x) => x.kind === "release");
    addVerifyText(env.DB, a, "release", { source: "ir", url: "https://testco.example.com/news/q3-2026-copy", body: `${release.body}\nA synthetic later copy.\n` });
    assert.deepEqual(scan(), [[a, 3, 0, 0]]);
    await backstop(API.BACKSTOP_TRIES, "first_take");
    assert.deepEqual((await claim(env, {})).json, { nothing_due: true });
    // So does an owner regenerate newer than the spent claims.
    insertRow(env.DB, "earnings_actions", rows.action({ event_id: a, action: "regenerate", at: iso(t - MIN), value: null }));
    await backstop(API.BACKSTOP_TRIES, "first_take");
    assert.deepEqual((await claim(env, {})).json, { nothing_due: true });
    // The other stage has its own count: a transcript makes full due and the backstop serves it.
    addVerifyText(env.DB, a, "transcript");
    await backstop(API.BACKSTOP_TRIES, "full");
    assert.deepEqual((await claim(env, {})).json, { nothing_due: true });
    assert.equal((await claim(env, { event_id: a })).json.stage, "full");
    // Nothing here wrote outside earnings_claims (and the one summary row the test inserted).
    assert.equal(q(env, "SELECT COUNT(*) AS n FROM earnings_summaries")[0].n, 1);
  }, API_NOW);
});

test("the backstop's count covers 24 hours: an event given up after runs that never posted is on the tile (warn) and is tried again a day after its oldest spent claim", async () => {
  assert.equal(API.BACKSTOP_TRIES_MS, DAY);
  await frozen(async () => {
    const env = { DB: zenithDb(), NEWS: newsDb(), ...TOKENS, EARNINGS: "summarize", EARNINGS_TOKEN: ETOKEN };
    const a = seedVerifyEvent(env.DB, { transcriptSource: null }).event;
    const tile = async () => (await call(env, "GET", "/v1/earnings?view=tile", { token: TOKENS.APP_TOKEN })).json;
    let t = API_NOW;
    const pass = () => { t += API.LEASE_MS + MIN; setNow(t); };   // the run stopped: its lease ends with no summary
    let tl = await tile();
    assert.equal(tl.status, "ok", JSON.stringify(tl));
    assert.deepEqual(tl.given_up_events, []);
    // An outage: the fire's own claim and then two backstop runs all stop before posting.
    const fired = await claim(env, { event_id: a });
    assert.equal(fired.status, 200, fired.text);
    const firedAt = t;
    pass();
    for (let i = 0; i < API.BACKSTOP_TRIES - 1; i++) {
      const c = await claim(env, {});
      assert.deepEqual([c.json.event?.id, c.json.stage], [a, "first_take"], `backstop claim ${i + 1}`);
      pass();
    }
    assert.deepEqual((await claim(env, {})).json, { nothing_due: true });
    // Given up for now, and shown: the tile lists the event and warns.
    tl = await tile();
    assert.equal(tl.status, "warn");
    assert.deepEqual(tl.given_up_events, [{ event_id: a, subject: "TST", period_label: "third quarter 2026", stage: "first_take" }]);
    assert.doesNotMatch(JSON.stringify(tl), /"body"/);
    // Still given up a minute before the fire's claim is a day old; tried again a minute after.
    t = firedAt + API.BACKSTOP_TRIES_MS - MIN; setNow(t);
    assert.deepEqual((await claim(env, {})).json, { nothing_due: true });
    t = firedAt + API.BACKSTOP_TRIES_MS + MIN; setNow(t);
    assert.deepEqual((await tile()).given_up_events, []);
    const again = await claim(env, {});
    assert.equal(again.status, 200, again.text);
    assert.deepEqual([again.json.event.id, again.json.stage], [a, "first_take"]);
    // This run posts: nothing is due or given up any more.
    setNow(t + 5 * MIN);
    const r = await submit(env, again.json.claim_id, verifySummaryFor("coverage-first-take.json", a));
    assert.equal(r.status, 200, r.text);
    assert.deepEqual((await claim(env, {})).json, { nothing_due: true });
    assert.deepEqual((await tile()).given_up_events, []);
  }, API_NOW);
});

// --- events the old rule already marked --------------------------------------------------------------
test("housekeeping: an event found only by remarks that failed the company check goes back to released (missing 48 h after the call); other found events stay", async () => {
  const env = tickEnv();
  env.EARNINGS = "detect";
  const ts2 = q(env, "SELECT id FROM earnings_watch WHERE subject = 'TS2'")[0].id;
  const tst = insertRow(env.DB, "earnings_watch", rows.watch({ transcript_status: "disallowed" }));   // has a transcript source
  const found = (watch_id, subject, period_key, callAgo) => insertRow(env.DB, "earnings_events", rows.event({ watch_id, subject, period_key,
    state: "transcript_found", release_at: iso(NOW - callAgo - 30 * MIN), call_at: iso(NOW - callAgo), transcript_seen_at: iso(NOW - callAgo - 30 * MIN) }));
  const text = (event_id, kind, source, entity_ok, body) => insertRow(env.DB, "earnings_texts", rows.text({ event_id, kind, source, entity_ok, body,
    trust: source === "owner_url" ? "third_party" : "issuer" }));
  const old = found(ts2, "TS2", "FY2025Q3", 49 * HOUR);   // failed remarks only, call 49 h ago: released, then missing
  const recent = found(ts2, "TS2", "FY2025Q4", HOUR);     // failed remarks only: released
  const named = found(ts2, "TS2", "FY2026Q1", HOUR);      // remarks that name the company: stays found
  const pasted = found(ts2, "TS2", "FY2026Q2", HOUR);     // failed EDGAR remarks and an owner paste: stays found
  const sourced = found(tst, "TST", "FY2026Q3", HOUR);    // a watch with a transcript source: left alone
  for (const e of [old, recent, named, pasted, sourced]) text(e, "release", "edgar", 1, `Testco Two Inc. reported results (synthetic release ${e}).`);
  for (const e of [old, recent, pasted, sourced]) text(e, "remarks", "edgar", 0, `Prepared remarks of another company (synthetic ${e}).`);
  text(named, "remarks", "edgar", 1, `Prepared remarks of Testco Two (synthetic ${named}).`);
  text(pasted, "remarks", "owner_url", 1, `Prepared remarks of Testco Two, pasted (synthetic ${pasted}).`);
  const states = () => Object.fromEntries(q(env, "SELECT id, state, transcript_seen_at, updated_at FROM earnings_events").map((e) => [e.id, e]));
  const before = states();
  const none = async () => new Response("not found", { status: 404 });
  const r = await tick(env, none);
  assert.ok(!r.house?.error, JSON.stringify(r.house));
  assert.equal(r.house.reopened, 2);
  assert.equal(r.house.missing, 1);
  const after = states();
  assert.deepEqual([after[old].state, after[old].transcript_seen_at, after[old].updated_at], ["transcript_missing", null, iso(NOW)]);
  assert.deepEqual([after[recent].state, after[recent].transcript_seen_at, after[recent].updated_at], ["released", null, iso(NOW)]);
  for (const e of [named, pasted, sourced]) assert.deepEqual(after[e], before[e], `event ${e} unchanged`);
  // Once only: the next tick changes nothing.
  assert.equal((await tick(env, none, NOW + MIN)).house.reopened, 0);
  assert.deepEqual(states(), after);
  // The reopened event behaves as one with no full-source text: its first take is due, and no transcript is shown.
  env.EARNINGS = "summarize";
  await frozen(async () => {
    assert.deepEqual((await claim(env, { event_id: recent, stage: "full" })).json, { error: "stage not due", due: "first_take" });
    assert.equal((await eventView(env, recent)).json.transcript, null);
    assert.equal((await claim(env, { event_id: named })).json.stage, "full");
  }, NOW + 2 * MIN);
});
