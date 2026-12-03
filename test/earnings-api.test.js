// Earnings summaries: the routine's API and the read route (worker/src/earnings-api.js, the lib.js earnings role and the
// index.js cases).
//  EAPI-1 auth: the earnings token reaches the claim and summary routes only (403 with no database call on every other
//         /v1 route), other tokens are 403 there, and an EARNINGS_TOKEN shorter than 32 characters never matches.
//  EAPI-2 off: every route 409 with no statement; detect: claim and summary 409 "summaries are off", the read route works.
//  EAPI-3 the claim payload; EAPI-4 the lease; EAPI-5 the backstop; EAPI-6 the due stage; EAPI-7 the summary route;
//  EAPI-8 append-only versions and the latest card; EAPI-9 no route but the claim returns a text body;
//  EAPI-11 a no-source watch whose prepared remarks came with the release.
//  (EAPI-10, grader bytes with claims and summaries present, lives in earnings-grader-bytes.test.js.)
// Synthetic rows only: the earnings fixtures (TST, TS2, syn_aux, Testco) and the verifier's Testco texts and summaries
// (test/fixtures/earnings/verify/). The sheet test picks a covered ticker with a sheet from the bundle at run time and
// asserts the sheet by section names only.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { hookJsonImports, zenithDb, newsDb, TOKENS } from "./helpers/worker-env.js";
import { seedEarnings, insertRow, rows, roundTrips, TESTCO_RELEASE, TESTCO_TRANSCRIPT, TS2_RELEASE, SYN_AUX_RELEASE } from "./helpers/earnings-fixtures.js";
import { seedVerifyEvent, addVerifyText, verifySummaryFor, VERIFY_TEXTS } from "./helpers/earnings-cli.js";

hookJsonImports();
const index = await import("../worker/src/index.js");
const worker = index.default;
const ALLOW = index.ALLOW;
const API = await import("../worker/src/earnings-api.js");
const { limitsFor } = await import("../worker/src/earnings-format.js");
const R = await import("../worker/src/rubric.generated.js");
const { default: COVERED } = await import("../worker/src/covered.json", { with: { type: "json" } });

const ETOKEN = "syn-earnings-token-0123456789abcdef-api";
const REGISTRY = "registry-test-token-syn";
const NOW = Date.parse("2026-03-18T16:00:00.000Z");
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const iso = (ms) => new Date(ms).toISOString();
const sha = (s) => createHash("sha256").update(s).digest("hex");
const EARNINGS_KEYS = ["POST /v1/earnings/claim", "POST /v1/earnings/summary"];
const T = COVERED.tickers.filter((t) => /^[A-Z]{2,5}$/.test(t)).find((t) => typeof R.COMPANIES[t] === "string");

async function frozen(fn, now = NOW) {
  mock.timers.enable({ apis: ["Date"], now });
  try { return await fn(); } finally { mock.timers.reset(); }
}
const setNow = (ms) => mock.timers.setTime(ms);

function makeEnv(mode = "summarize", extra = {}) {
  return { DB: zenithDb(), NEWS: newsDb(), ...TOKENS, REGISTRY_TOKEN: REGISTRY, EARNINGS_TOKEN: ETOKEN, ...(mode ? { EARNINGS: mode } : {}), ...extra };
}
// A database that must not be touched: every prepare and batch is recorded and throws.
function spyEnv(extra = {}) {
  const calls = [];
  const db = (name) => ({
    prepare(sql) { calls.push(`${name}: ${sql}`); throw new Error("no database access expected"); },
    batch() { calls.push(`${name}: batch`); throw new Error("no database access expected"); },
    exec() { calls.push(`${name}: exec`); },
  });
  return { env: { DB: db("DB"), NEWS: db("NEWS"), ...TOKENS, REGISTRY_TOKEN: REGISTRY, EARNINGS_TOKEN: ETOKEN, ...extra }, calls };
}
async function call(env, method, path, { token = ETOKEN, body, raw, headers: more = {} } = {}) {
  const headers = { ...more };
  if (token) headers.authorization = `Bearer ${token}`;
  const init = { method, headers };
  if (raw !== undefined) { init.body = raw; headers["content-type"] = "application/json"; }
  else if (body !== undefined) { init.body = JSON.stringify(body); headers["content-type"] = "application/json"; }
  const r = await worker.fetch(new Request(`https://zenith.test${path}`, init), env, { waitUntil() {} });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch { json = null; }
  return { status: r.status, json, text, type: r.headers.get("content-type") };
}
const claim = (env, body = {}, token = ETOKEN) => call(env, "POST", "/v1/earnings/claim", { body, token });
const submit = (env, claimId, summary, token = ETOKEN) => call(env, "POST", "/v1/earnings/summary", { body: { claim_id: claimId, summary }, token });
const list = (env, q = "", token = TOKENS.APP_TOKEN) => call(env, "GET", `/v1/earnings${q}`, { token });
const count = (env, table, where = "1", ...a) => env.DB.rows(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`, ...a)[0].n;

// --- EAPI-1 ---------------------------------------------------------------------------------------
test("EAPI-1: the earnings token is 403 with no database call on every /v1 route but the claim and summary routes", async () => {
  const keys = Object.keys(ALLOW).filter((k) => !EARNINGS_KEYS.includes(k));
  assert.ok(keys.length >= 45);
  assert.ok(keys.includes("GET /v1/earnings") && keys.includes("GET /v1/admin/earnings") && keys.includes("POST /v1/admin/earnings"));
  for (const key of keys) {
    assert.ok(!ALLOW[key].includes("earnings"), key);
    const { env, calls } = spyEnv({ EARNINGS: "summarize" });
    const [method, path] = key.split(" ");
    const r = await call(env, method, path, method === "GET" ? {} : { raw: "{}" });
    assert.equal(r.status, 403, key);
    assert.deepEqual(r.json, { error: "forbidden" }, key);
    assert.deepEqual(calls, [], `${key}: database touched`);
  }
  for (const key of EARNINGS_KEYS) assert.deepEqual(ALLOW[key], ["earnings", "admin"], key);
  assert.deepEqual(ALLOW["GET /v1/earnings"], ["app", "admin"]);
});

test("EAPI-1: no token 401; the grader, app and registry tokens 403 on the claim and summary routes, with no database call", async () => {
  for (const key of EARNINGS_KEYS) {
    const [method, path] = key.split(" ");
    for (const [token, status] of [[null, 401], ["not-a-token", 401], [TOKENS.GRADER_TOKEN, 403], [TOKENS.APP_TOKEN, 403], [REGISTRY, 403]]) {
      const { env, calls } = spyEnv({ EARNINGS: "summarize" });
      const r = await call(env, method, path, { raw: "{}", token });
      assert.equal(r.status, status, `${key} ${token}`);
      assert.deepEqual(calls, [], key);
    }
  }
  // The portal and the phone page never take the earnings token: the same answer as no token.
  for (const path of ["/m", "/m/api/feed", "/p", "/p/today"]) {
    const a = spyEnv({ EARNINGS: "summarize" }), b = spyEnv({ EARNINGS: "summarize" });
    const none = await call(a.env, "GET", path, { token: null });
    const earn = await call(b.env, "GET", path);
    const plain = (s) => s.replace(/nonce-[A-Za-z0-9+/=_-]+|nonce="[^"]*"/g, "nonce");
    assert.equal(earn.status, none.status, path);
    assert.equal(plain(earn.text), plain(none.text), path);
    assert.deepEqual(b.calls, a.calls, path);
  }
});

test("EAPI-1: an EARNINGS_TOKEN shorter than 32 characters never matches; a prefix or a longer token never matches", async () => {
  const short = "s".repeat(31);
  const { env, calls } = spyEnv({ EARNINGS_TOKEN: short });
  assert.equal((await claim(env, {}, short)).status, 401);
  assert.equal((await call(env, "POST", "/v1/earnings/summary", { raw: "{}", token: short })).status, 401);
  const ok = "k".repeat(32);
  const e32 = spyEnv({ EARNINGS_TOKEN: ok });
  assert.deepEqual((await claim(e32.env, {}, ok)).json, { error: "earnings is off" }, "a 32-character token is the earnings role");
  for (const bad of [ok.slice(0, 31), `${ok}k`, ` ${ok}x`]) assert.equal((await claim(e32.env, {}, bad)).status, 401, bad);
  assert.deepEqual([...calls, ...e32.calls], []);
  const { roleFor } = await import("../worker/src/lib.js");
  const req = (t) => new Request("https://zenith.test/v1/earnings/claim", { headers: { authorization: `Bearer ${t}` } });
  assert.equal(roleFor(req(ok), { EARNINGS_TOKEN: ok }), "earnings");
  assert.equal(roleFor(req(short), { EARNINGS_TOKEN: short }), null);
  assert.equal(roleFor(req(""), { EARNINGS_TOKEN: "" }), null);
  assert.equal(roleFor(req(ok), {}), null);
  assert.equal(roleFor(req(TOKENS.ADMIN_TOKEN), { ...TOKENS, EARNINGS_TOKEN: ok }), "admin");
});

// --- EAPI-2 ---------------------------------------------------------------------------------------
test("EAPI-2: EARNINGS off (unset, empty, unknown): every earnings route is 409 with no statement", async () => {
  for (const extra of [{}, { EARNINGS: "" }, { EARNINGS: "on" }, { EARNINGS: "OFF" }]) {
    for (const [method, path, token] of [["POST", "/v1/earnings/claim", ETOKEN], ["POST", "/v1/earnings/summary", ETOKEN],
      ["POST", "/v1/earnings/claim", TOKENS.ADMIN_TOKEN], ["GET", "/v1/earnings", TOKENS.APP_TOKEN], ["GET", "/v1/earnings?view=event&e=1", TOKENS.ADMIN_TOKEN]]) {
      const { env, calls } = spyEnv(extra);
      const r = await call(env, method, path, method === "GET" ? { token } : { token, raw: JSON.stringify({ event_id: 1 }) });
      assert.equal(r.status, 409, `${method} ${path} ${JSON.stringify(extra)}`);
      assert.deepEqual(r.json, { error: "earnings is off" });
      assert.deepEqual(calls, []);
    }
  }
});

test("EAPI-2: EARNINGS=detect: claim and summary are 409 'summaries are off' with no statement; the read route answers", async () => {
  for (const [path, body] of [["/v1/earnings/claim", {}], ["/v1/earnings/claim", { event_id: 3 }], ["/v1/earnings/summary", { claim_id: "x", summary: {} }]]) {
    for (const token of [ETOKEN, TOKENS.ADMIN_TOKEN]) {
      const { env, calls } = spyEnv({ EARNINGS: "detect" });
      const r = await call(env, "POST", path, { body, token });
      assert.equal(r.status, 409);
      assert.deepEqual(r.json, { error: "earnings summaries are off" });
      assert.deepEqual(calls, []);
    }
  }
  await frozen(async () => {
    const env = makeEnv("detect");
    const ids = seedEarnings(env.DB, { now: iso(NOW) });
    const r = await list(env);
    assert.equal(r.status, 200);
    assert.equal(r.json.mode, "detect");
    assert.deepEqual(r.json.events.map((e) => e.event_id), [ids.evAux, ids.evTst]);
  });
});

// --- EAPI-3 ---------------------------------------------------------------------------------------
test("EAPI-3: claim with an event id: the payload, the lease row, texts in trust order, the sheet of a covered ticker", async () => {
  assert.ok(T, "a covered ticker with a sheet");
  await frozen(async () => {
    const env = makeEnv();
    const ev = seedVerifyEvent(env.DB, { subject: T, ticker: T, kinds: [] });
    // Stored newest-kind first, served release, remarks, transcript.
    const tr = addVerifyText(env.DB, ev.event, "transcript");
    const rm = addVerifyText(env.DB, ev.event, "remarks");
    const rel = addVerifyText(env.DB, ev.event, "release");
    const r = await claim(env, { event_id: ev.event });
    assert.equal(r.status, 200, r.text);
    const c = r.json;
    assert.deepEqual(Object.keys(c), ["claim_id", "lease_until", "stage", "format", "verifier_version", "event", "texts", "first_take", "sheet", "limits"]);
    assert.match(c.claim_id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    assert.equal(c.lease_until, iso(NOW + 30 * MIN));
    assert.equal(c.stage, "full");
    assert.equal(c.format, "coverage");
    assert.equal(c.verifier_version, "ev2");
    assert.deepEqual(c.event, { id: ev.event, pipeline: "coverage", subject: T, display_name: "Testco Corp.", ticker: T, period_key: "FY2026Q3",
      period_label: "third quarter 2026", release_at: "2026-03-18T14:00:00.000Z", call_at: "2026-03-18T15:30:00.000Z", call_at_source: "release", state: "released" });
    assert.deepEqual(c.texts.map((t) => [t.text_id, t.kind]), [[rel, "release"], [rm, "remarks"], [tr, "transcript"]]);
    for (const t of c.texts) {
      assert.deepEqual(Object.keys(t), ["text_id", "kind", "trust", "source", "url", "title", "fetched_at", "sha256", "chars", "truncated", "entity_ok", "body"]);
      const src = VERIFY_TEXTS.find((x) => x.kind === t.kind);
      assert.equal(t.body, src.body);
      assert.equal(t.sha256, sha(src.body));
      assert.equal(t.entity_ok, src.entity_ok);
    }
    assert.equal(c.texts[1].entity_ok, 0, "an issuer text that failed the entity check is served, marked");
    assert.equal(c.first_take, null);
    assert.deepEqual(c.limits, limitsFor("coverage"));
    assert.deepEqual(c.limits, { words: [150, 220], bullets: [7, 8], bullet_words: [15, 30], quote_words_max: 40, forecast_quote_words_max: 15 });
    // The sheet: front matter and the named sections (asserted by name only).
    assert.equal(typeof c.sheet.front_matter, "string");
    assert.ok(c.sheet.front_matter.length > 20);
    const names = Object.keys(c.sheet.sections);
    assert.ok(names.includes("What the stock trades on") && names.includes("Catalyst calendar"), names.join(" | "));
    for (const n of names) assert.ok(API.SHEET_SECTIONS.includes(n) || n.includes("Driver"), n);
    for (const n of names) assert.ok(c.sheet.sections[n].length > 0, n);
    // The lease row.
    const lease = env.DB.rows("SELECT * FROM earnings_claims");
    assert.equal(lease.length, 1);
    assert.deepEqual({ ...lease[0] }, { id: 1, event_id: ev.event, stage: "full", claim_id: c.claim_id, actor: "earnings", at: iso(NOW),
      lease_until: iso(NOW + 30 * MIN), text_ids_json: JSON.stringify([rel, rm, tr]) });
    // An admin claim records the admin actor.
    const ev2 = seedVerifyEvent(env.DB, { subject: "TS3", ticker: "TS3" });
    const a = await claim(env, { event_id: ev2.event }, TOKENS.ADMIN_TOKEN);
    assert.equal(a.status, 200);
    assert.equal(a.json.stage, "first_take");
    assert.equal(a.json.sheet, null, "no sheet for a ticker the bundle has none for");
    assert.equal(env.DB.rows("SELECT actor FROM earnings_claims WHERE claim_id = ?", a.json.claim_id)[0].actor, "admin");
    // Aux: aux format and limits, no sheet.
    const aux = seedVerifyEvent(env.DB, { pipeline: "aux", subject: "syn_aux_api", ticker: null, transcriptSource: null });
    const x = await claim(env, { event_id: aux.event });
    assert.equal(x.status, 200);
    assert.equal(x.json.format, "aux");
    assert.equal(x.json.sheet, null);
    assert.deepEqual(x.json.limits, limitsFor("aux"));
  });
});

test("EAPI-3: claim bodies: 400 on a bad body, 404 on an unknown event, 413 past 4 KB", async () => {
  await frozen(async () => {
    const env = makeEnv();
    for (const raw of ["[1]", "nope", "7", '{"event_id":"12"}', '{"event_id":0}', '{"event_id":1.5}', '{"event_id":1,"stage":"draft"}', '{"stage":"full"}']) {
      const r = await call(env, "POST", "/v1/earnings/claim", { raw });
      assert.equal(r.status, 400, raw);
    }
    assert.deepEqual((await claim(env, { event_id: 999 })).json, { error: "unknown event" });
    assert.equal((await claim(env, { event_id: 999 })).status, 404);
    assert.equal((await call(env, "POST", "/v1/earnings/claim", { raw: JSON.stringify({ pad: "x".repeat(5000) }) })).status, 413);
    assert.deepEqual((await call(env, "POST", "/v1/earnings/claim", { raw: "" })).json, { nothing_due: true }, "an empty body is the backstop");
  });
});

// --- EAPI-4 ---------------------------------------------------------------------------------------
test("EAPI-4: a second claim while the lease runs is 409 claimed; after the lease a new claim is issued", async () => {
  await frozen(async () => {
    const env = makeEnv();
    const ev = seedVerifyEvent(env.DB);
    const a = await claim(env, { event_id: ev.event });
    assert.equal(a.status, 200);
    const b = await claim(env, { event_id: ev.event });
    assert.equal(b.status, 409);
    assert.deepEqual(b.json, { error: "claimed", lease_until: a.json.lease_until });
    setNow(NOW + 29 * MIN);
    assert.equal((await claim(env, { event_id: ev.event, stage: "first_take" })).status, 409);
    setNow(NOW + 30 * MIN + 1);
    const c = await claim(env, { event_id: ev.event });
    assert.equal(c.status, 200);
    assert.notEqual(c.json.claim_id, a.json.claim_id);
    assert.equal(c.json.lease_until, iso(NOW + 60 * MIN + 1));
    assert.equal(count(env, "earnings_claims"), 2);
    // The claim route never writes outside earnings_claims.
    assert.equal(count(env, "earnings_summaries"), 0);
  });
});

test("EAPI-4: two claims racing on one event: the conditional insert gives one lease", async () => {
  await frozen(async () => {
    const env = makeEnv();
    const ev = seedVerifyEvent(env.DB);
    const [a, b] = await Promise.all([claim(env, { event_id: ev.event }), claim(env, { event_id: ev.event })]);
    assert.deepEqual([a.status, b.status].sort(), [200, 409]);
    assert.equal(count(env, "earnings_claims"), 1);
    const lost = a.status === 409 ? a : b;
    assert.equal(lost.json.error, "claimed");
    assert.equal(lost.json.lease_until, iso(NOW + 30 * MIN));
  });
});

// --- EAPI-5 ---------------------------------------------------------------------------------------
test("EAPI-5: the backstop claims the oldest due event released in the last 14 days, skipping leased ones; then nothing_due", async () => {
  await frozen(async () => {
    const env = makeEnv();
    const mk = (subject, ago, over = {}) => seedVerifyEvent(env.DB, { subject, ticker: subject, releaseAt: iso(NOW - ago), ...over }).event;
    const old = mk("TS4", 20 * DAY);                       // outside the window
    const a = mk("TS5", 3 * DAY);
    const b = mk("TS6", 2 * DAY);
    const done = mk("TS7", 4 * DAY);                       // already summarized: nothing due
    insertRow(env.DB, "earnings_summaries", rows.summary({ event_id: done, claim_id: "00000000-0000-4000-8000-00000000d001", submitted_at: iso(NOW - DAY) }));
    const off = mk("TS8", 5 * DAY);                        // a disabled watch
    env.DB.db.prepare("UPDATE earnings_watch SET enabled = 0 WHERE subject = 'TS8'").run();
    const first = await claim(env, {});
    assert.equal(first.status, 200);
    assert.equal(first.json.event.id, a);
    assert.equal((await claim(env, {})).json.event.id, b);
    assert.deepEqual((await claim(env, {})).json, { nothing_due: true });
    assert.equal((await claim(env, {})).status, 200);
    // The explicit claim still reaches an event outside the window or of a disabled watch.
    assert.equal((await claim(env, { event_id: old })).json.stage, "first_take");
    assert.equal((await claim(env, { event_id: off })).json.stage, "first_take");
    assert.deepEqual((await claim(env, { event_id: done })).json, { nothing_due: true });
    // Nothing at all in the database: nothing_due.
    assert.deepEqual((await claim(makeEnv(), {})).json, { nothing_due: true });
  });
});

test("EAPI-5: more summarized events than the scan holds never hide a due one; the oldest due release goes first whatever the id order", async () => {
  await frozen(async () => {
    const env = makeEnv();
    const mk = (subject, ago) => seedVerifyEvent(env.DB, { pipeline: "aux", subject, ticker: null, releaseAt: iso(NOW - ago), kinds: ["release"] }).event;
    // Seeded first (lowest ids): two due events, the newer one first.
    const newer = mk("syn_bs_newer", DAY);
    const older = mk("syn_bs_older", 2 * DAY);
    // Then more summarized events than the scan holds, all released before both.
    const n = API.BACKSTOP_SCAN + 5;
    for (let i = 0; i < n; i++) {
      const id = mk(`syn_bs_done_${String(i).padStart(2, "0")}`, 10 * DAY + i * MIN);
      insertRow(env.DB, "earnings_summaries", rows.summary({ event_id: id, claim_id: `00000000-0000-4000-8000-0000000d${String(i).padStart(4, "0")}`,
        submitted_at: iso(NOW - 9 * DAY) }));
    }
    assert.equal(count(env, "earnings_events"), n + 2);
    // The scan query itself returns only due events, oldest release first.
    const scan = env.DB.rows(API.BACKSTOP_EVENTS_SQL, iso(NOW), iso(NOW - 14 * DAY), iso(NOW - DAY));
    assert.deepEqual(scan.map((r) => r.id), [older, newer]);
    for (const r of scan) assert.equal(API.dueStage(r), "first_take");
    const first = await claim(env, {});
    assert.equal(first.status, 200, first.text);
    assert.equal(first.json.event.id, older);
    assert.equal((await claim(env, {})).json.event.id, newer);
    assert.deepEqual((await claim(env, {})).json, { nothing_due: true });
  });
});

// --- EAPI-6 ---------------------------------------------------------------------------------------
test("EAPI-6: the due stage: first take from the release, full on a full-source text, again on a newer one, and after a regenerate", async () => {
  await frozen(async () => {
    const env = makeEnv();
    const ev = seedVerifyEvent(env.DB);
    let k = 0;
    const sum = (stage, textIds, at) => insertRow(env.DB, "earnings_summaries", rows.summary({ event_id: ev.event, stage, version: ++k,
      claim_id: `00000000-0000-4000-8000-0000000e00${String(k).padStart(2, "0")}`, submitted_at: at, text_ids_json: JSON.stringify(textIds) }));
    const due = async (stage) => {
      const r = await claim(env, { event_id: ev.event, stage });
      return r.status === 409 && r.json.error === "stage not due" ? `not due (${r.json.due})` : r.json.nothing_due ? "nothing" : r.json.stage;
    };
    // Release (and another company's remarks) only: first take; full is not due.
    assert.equal(await due("full"), "not due (first_take)");
    assert.equal(await due(), "first_take");
    sum("first_take", [ev.texts.release], iso(NOW + MIN));
    assert.equal(await due(), "nothing");
    assert.equal(await due("first_take"), "not due (null)");
    // A transcript: full, with the first take in the payload.
    const tr = addVerifyText(env.DB, ev.event, "transcript");
    const f = await claim(env, { event_id: ev.event });
    assert.equal(f.json.stage, "full");
    assert.equal(f.json.first_take.summary_id, 1);
    assert.equal(f.json.first_take.version, 1);
    assert.equal(f.json.first_take.card.format, "coverage");
    sum("full", [ev.texts.release, tr], iso(NOW + 2 * MIN));
    assert.equal(await due(), "nothing");
    // A newer transcript text (another copy): full is due again.
    const tr2 = addVerifyText(env.DB, ev.event, "transcript", { body: `${VERIFY_TEXTS.find((t) => t.kind === "transcript").body}\nOperator: A synthetic closing line.\n` });
    setNow(NOW + 31 * MIN);
    assert.equal(await due(), "full");
    sum("full", [ev.texts.release, tr2], iso(NOW + 32 * MIN));
    setNow(NOW + 62 * MIN);
    assert.equal(await due(), "nothing");
    // An owner regenerate older than the newest summary changes nothing; a newer one makes full due again.
    insertRow(env.DB, "earnings_actions", rows.action({ event_id: ev.event, action: "regenerate", at: iso(NOW + 30 * MIN), value: null }));
    assert.equal(await due(), "nothing");
    insertRow(env.DB, "earnings_actions", rows.action({ event_id: ev.event, action: "regenerate", at: iso(NOW + 40 * MIN), value: null }));
    assert.equal(await due(), "full");
  });
  // Pure: a regenerate with no full-source text gives the first take again.
  assert.equal(API.dueStage({ has_release: 1, full_text_id: null, last_summary_at: "2026-03-18T16:00:00.000Z", regen_at: "2026-03-18T17:00:00.000Z" }), "first_take");
  assert.equal(API.dueStage({ has_release: 1, full_text_id: null, last_summary_at: "2026-03-18T16:00:00.000Z", regen_at: null }), null);
  assert.equal(API.dueStage({ has_release: 0, full_text_id: null, last_summary_at: null, regen_at: null }), null);
  assert.equal(API.dueStage({ has_release: 1, full_text_id: 7, full_covered: 0, last_summary_at: null, regen_at: null }), "full");
  assert.equal(API.dueStage({ has_release: 1, full_text_id: 7, full_covered: 1, last_summary_at: "x", regen_at: null }), null);
});

// --- EAPI-7 / EAPI-8 --------------------------------------------------------------------------------
test("EAPI-7/8: summaries: blocking 422 stores nothing; first take v1; duplicate; other sha 409; full v2; versions never updated", async () => {
  await frozen(async () => {
    const env = makeEnv();
    const DB = roundTrips(env.DB);
    const renv = { ...env, DB };
    const ev = seedVerifyEvent(env.DB);
    DB.counter.count = 0;
    const c1 = await claim(renv, { event_id: ev.event });
    assert.equal(c1.json.stage, "first_take");
    assert.equal(DB.counter.count, 3, `claim round trips: ${DB.counter.log.join(" | ")}`);
    const good = verifySummaryFor("coverage-first-take.json", ev.event);
    // Blocking: 422, nothing stored.
    const bad = structuredClone(good);
    bad.bullets[1].title = "News";
    const r422 = await submit(renv, c1.json.claim_id, bad);
    assert.equal(r422.status, 422);
    assert.equal(r422.json.error, "blocking");
    assert.equal(r422.json.failures[0].class, "title");
    assert.equal(count(env, "earnings_summaries"), 0);
    assert.equal(env.DB.rows("SELECT first_take_at FROM earnings_events WHERE id = ?", ev.event)[0].first_take_at, null);
    // Good: version 1, first_take_at set.
    setNow(NOW + 5 * MIN);
    DB.counter.count = 0;
    const r1 = await submit(renv, c1.json.claim_id, good);
    assert.equal(r1.status, 200, r1.text);
    assert.equal(DB.counter.count, 3, `submit round trips: ${DB.counter.log.join(" | ")}`);
    assert.deepEqual(r1.json, { summary_id: 1, version: 1, stage: "first_take", words: 130, figures_total: 15, figures_withheld: 0, quotes_total: 2,
      quotes_withheld: 0, withheld: [], warnings: [], alert: null });
    const ev1 = env.DB.rows("SELECT first_take_at, full_at FROM earnings_events WHERE id = ?", ev.event)[0];
    assert.deepEqual({ ...ev1 }, { first_take_at: iso(NOW + 5 * MIN), full_at: null });
    const s1 = env.DB.rows("SELECT * FROM earnings_summaries WHERE id = 1")[0];
    assert.equal(s1.claim_id, c1.json.claim_id);
    assert.equal(s1.summary_sha, sha(JSON.stringify(good)));
    assert.equal(s1.verifier_version, "ev2");
    assert.equal(s1.format, "coverage");
    assert.equal(s1.text_ids_json, JSON.stringify([ev.texts.release, ev.texts.remarks]));
    assert.equal(s1.submitted_json, JSON.stringify(good));
    assert.equal(JSON.parse(s1.card_json).bullets.length, 7);
    assert.equal(JSON.parse(s1.facts_json).length, good.bullets.reduce((a, b) => a + (b.facts || []).length, 0));
    assert.deepEqual(JSON.parse(s1.detail_json), good.detail);
    // The same claim and summary again: the stored row, marked duplicate. Another summary on the same claim: 409.
    const dup = await submit(env, c1.json.claim_id, good);
    assert.equal(dup.status, 200);
    assert.deepEqual(dup.json, { ...r1.json, duplicate: true });
    const other = structuredClone(good);
    other.gaps = ["synthetic gap"];
    assert.deepEqual((await submit(env, c1.json.claim_id, other)).json, { error: "claim already used" });
    assert.equal(count(env, "earnings_summaries"), 1);
    // Full: a transcript arrives; the full claim; version 2, full_at set; a figure that fails is withheld, not blocking.
    addVerifyText(env.DB, ev.event, "transcript");
    const c2 = await claim(env, { event_id: ev.event });
    assert.equal(c2.json.stage, "full");
    assert.equal(c2.json.first_take.summary_id, 1);
    const full = verifySummaryFor("coverage-full.json", ev.event);
    full.bullets[1].text = full.bullets[1].text.replace("~$24M", "~$29M");
    setNow(NOW + 20 * MIN);
    const r2 = await submit(env, c2.json.claim_id, full);
    assert.equal(r2.status, 200, r2.text);
    assert.equal(r2.json.version, 2);
    assert.equal(r2.json.stage, "full");
    assert.equal(r2.json.figures_withheld, 1);
    assert.equal(r2.json.withheld.length, 1);
    assert.equal(r2.json.withheld[0].bullet, 2);
    const ev2 = env.DB.rows("SELECT first_take_at, full_at FROM earnings_events WHERE id = ?", ev.event)[0];
    assert.deepEqual({ ...ev2 }, { first_take_at: iso(NOW + 5 * MIN), full_at: iso(NOW + 20 * MIN) });
    const card2 = JSON.parse(env.DB.rows("SELECT card_json FROM earnings_summaries WHERE version = 2")[0].card_json);
    assert.equal(card2.bullets[1].withheld_note, "1 figure withheld: failed source check");
    assert.doesNotMatch(card2.bullets[1].text, /29M/);
    // EAPI-8: the versions are sealed; the latest card is the highest version.
    assert.throws(() => env.DB.db.prepare("UPDATE earnings_summaries SET words = 0 WHERE id = 1").run(), /append-only/);
    assert.throws(() => env.DB.db.prepare("DELETE FROM earnings_summaries WHERE id = 1").run(), /append-only/);
    for (const sql of DB.counter.log) assert.doesNotMatch(sql, /UPDATE earnings_summaries|DELETE FROM/i);
    const l = await list(env);
    assert.equal(l.status, 200);
    const row = l.json.events.find((e) => e.event_id === ev.event);
    assert.equal(row.latest.version, 2);
    assert.equal(row.latest.stage, "full");
    assert.equal(row.latest.summary_id, 2);
    assert.equal(row.latest.marked_wrong, false);
    assert.ok(row.latest.markdown.startsWith("1. **Prints.** Revenue $12.0M"));
    assert.ok(row.latest.markdown.endsWith("[Transcript](https://stockanalysis.com/stocks/tst/transcripts/1-q3-2026/) | [Press release](https://testco.example.com/news/q3-2026-results)"));
    assert.deepEqual(row.transcript, { seen_at: null, url: "https://stockanalysis.com/stocks/tst/transcripts/1-q3-2026/", source: "stockanalysis" });
    assert.equal(row.first_take_at, iso(NOW + 5 * MIN));
    assert.equal(row.full_at, iso(NOW + 20 * MIN));
    // The stored first take posted again after the full one: still answered as the stored row.
    assert.deepEqual((await submit(env, c1.json.claim_id, good)).json, { ...r1.json, duplicate: true });
    assert.equal(count(env, "earnings_summaries"), 2);
  });
});

test("EAPI-7: the summary route's refusals: lease expired, unknown claim, bad bodies, 413 past 256 KB", async () => {
  await frozen(async () => {
    const env = makeEnv();
    const ev = seedVerifyEvent(env.DB);
    const c = await claim(env, { event_id: ev.event });
    const good = verifySummaryFor("coverage-first-take.json", ev.event);
    // Unknown claim id; the claim of another event or stage.
    assert.deepEqual((await submit(env, "00000000-0000-4000-8000-0000000000ff", good)).json, { error: "unknown claim" });
    assert.deepEqual((await submit(env, c.json.claim_id, { ...good, event_id: ev.event + 1 })).json, { error: "unknown claim" });
    assert.deepEqual((await submit(env, c.json.claim_id, { ...good, stage: "full" })).json, { error: "unknown claim" });
    // Bad bodies.
    for (const raw of ["nope", "[]", JSON.stringify({ summary: good }), JSON.stringify({ claim_id: "short", summary: good }), JSON.stringify({ claim_id: c.json.claim_id, summary: [] })]) {
      assert.equal((await call(env, "POST", "/v1/earnings/summary", { raw })).status, 400, raw.slice(0, 40));
    }
    // 300 KB: refused by its declared length before the body is read; a streamed body past 256 KB as it arrives.
    const big = JSON.stringify({ claim_id: c.json.claim_id, summary: { ...good, gaps: ["x".repeat(300 * 1024)] } });
    const r413 = await call(env, "POST", "/v1/earnings/summary", { raw: big });
    assert.equal(r413.status, 413);
    assert.deepEqual(r413.json, { error: "body over 256 KB" });
    const enc = new TextEncoder().encode(big);
    const stream = new ReadableStream({ start(ctl) { for (let i = 0; i < enc.length; i += 16384) ctl.enqueue(enc.slice(i, i + 16384)); ctl.close(); } });
    const streamed = await API.readCapped(new Request("https://zenith.test/x", { method: "POST", body: stream, duplex: "half" }), API.SUMMARY_BODY_MAX);
    assert.deepEqual(streamed, { tooLarge: true });
    assert.deepEqual(await API.readCapped(new Request("https://zenith.test/x", { method: "POST", body: "{}" }), API.SUMMARY_BODY_MAX), { text: "{}" });
    // Lease plus 10 minutes: still taken at the edge, refused after it.
    setNow(NOW + 40 * MIN + 1);
    assert.deepEqual((await submit(env, c.json.claim_id, good)).json, { error: "lease expired" });
    setNow(NOW + 40 * MIN);
    const ok = await submit(env, c.json.claim_id, good);
    assert.equal(ok.status, 200);
    assert.equal(count(env, "earnings_summaries"), 1);
    // A claim whose summary was stored no longer holds its lease: nothing due now, and a later full claim is free.
    assert.deepEqual((await claim(env, { event_id: ev.event })).json, { nothing_due: true });
  });
});

test("EAPI-7: a first take posted after the event's full summary is refused (409 stage not due): the full card stays the latest", async () => {
  await frozen(async () => {
    const env = makeEnv();
    const ev = seedVerifyEvent(env.DB);
    const ft = await claim(env, { event_id: ev.event });
    assert.equal(ft.json.stage, "first_take");
    // The transcript lands while the first take is still being written; the full claim has its own lease.
    setNow(NOW + 5 * MIN);
    addVerifyText(env.DB, ev.event, "transcript");
    const fu = await claim(env, { event_id: ev.event });
    assert.equal(fu.status, 200, fu.text);
    assert.equal(fu.json.stage, "full");
    assert.equal(fu.json.first_take, null);
    setNow(NOW + 15 * MIN);
    const full = verifySummaryFor("coverage-full.json", ev.event);
    const r1 = await submit(env, fu.json.claim_id, full);
    assert.equal(r1.status, 200, r1.text);
    assert.equal(r1.json.version, 1);
    // The late first take, inside its lease: refused, nothing stored, first_take_at untouched.
    setNow(NOW + 25 * MIN);
    const late = await submit(env, ft.json.claim_id, verifySummaryFor("coverage-first-take.json", ev.event));
    assert.equal(late.status, 409);
    assert.deepEqual(late.json, { error: "stage not due" });
    assert.equal(count(env, "earnings_summaries"), 1);
    const e = env.DB.rows("SELECT first_take_at, full_at FROM earnings_events WHERE id = ?", ev.event)[0];
    assert.deepEqual({ ...e }, { first_take_at: null, full_at: iso(NOW + 15 * MIN) });
    const row = (await list(env)).json.events.find((x) => x.event_id === ev.event);
    assert.equal(row.latest.version, 1);
    assert.equal(row.latest.stage, "full");
    assert.deepEqual((await claim(env, { event_id: ev.event })).json, { nothing_due: true });
    // The full summary posted again is still the stored row.
    assert.deepEqual((await submit(env, fu.json.claim_id, full)).json, { ...r1.json, duplicate: true });
  });
});

// --- GET /v1/earnings -------------------------------------------------------------------------------
test("EAPI-8: GET /v1/earnings: params, filters, the event view (metadata only), marked wrong never hides a card", async () => {
  await frozen(async () => {
    const env = makeEnv();
    const ids = seedEarnings(env.DB, { now: iso(NOW) });
    for (const q of ["?view=x", "?days=0", "?days=91", "?days=x", "?pipeline=other", "?ticker=tst", "?ticker=TOOLONGTICKER1", "?e=abc", "?view=event", "?view=event&e=0"]) {
      const r = await list(env, q);
      assert.equal(r.status, 400, q);
    }
    assert.equal((await list(env, "?view=event&e=999")).status, 404);
    assert.equal((await list(env, "", ETOKEN)).status, 403, "the earnings token never reads");
    const all = await list(env, "?days=90", TOKENS.ADMIN_TOKEN);
    assert.equal(all.status, 200);
    assert.deepEqual(all.json.events.map((e) => e.event_id), [ids.evAux, ids.evTst], "released events, newest release first (expected ones have no release)");
    assert.deepEqual((await list(env, "?pipeline=aux")).json.events.map((e) => e.event_id), [ids.evAux]);
    assert.deepEqual((await list(env, "?ticker=TST")).json.events.map((e) => e.event_id), [ids.evTst]);
    assert.deepEqual((await list(env, "?ticker=TS2")).json.events, []);
    const tst = all.json.events.find((e) => e.event_id === ids.evTst);
    assert.deepEqual(Object.keys(tst), ["event_id", "pipeline", "subject", "display_name", "ticker", "period_label", "state", "release_at", "call_at",
      "first_take_at", "full_at", "transcript", "latest", "expected_date", "expected_time"]);
    assert.deepEqual(tst.transcript, { seen_at: iso(NOW - 10 * MIN), url: "https://stockanalysis.com/stocks/tst/transcripts/1-q3-2026/", source: "stockanalysis" });
    assert.equal(tst.latest.summary_id, ids.summary);
    assert.equal(tst.latest.marked_wrong, false);
    assert.equal(all.json.events.find((e) => e.event_id === ids.evAux).latest, null);
    // Released before the window: not listed.
    assert.deepEqual((await list(env, "?days=1")).json.events.map((e) => e.event_id), [ids.evAux, ids.evTst]);
    setNow(NOW + 2 * DAY);
    assert.deepEqual((await list(env, "?days=1")).json.events, []);
    setNow(NOW);
    // Marked wrong: the card stays, flagged.
    insertRow(env.DB, "earnings_actions", rows.action({ event_id: ids.evTst, summary_id: ids.summary, action: "mark_wrong", value: null, note: "synthetic note" }));
    const marked = (await list(env)).json.events.find((e) => e.event_id === ids.evTst);
    assert.equal(marked.latest.marked_wrong, true);
    assert.equal(marked.latest.card.bullets[0].text, "Revenue $16.0M (+42% y/y).");
    // The event view.
    const v = await list(env, `?view=event&e=${ids.evTst}`);
    assert.equal(v.status, 200);
    const keys = Object.keys(v.json);
    for (const k of ["mode", "event_id", "latest", "versions", "facts", "detail", "texts", "fires", "actions", "timing", "notice_item_id", "release_item_id"]) assert.ok(keys.includes(k), k);
    assert.deepEqual([v.json.release_item_id, v.json.notice_item_id], [9001, null], "the event's items (the portal's item links)");
    const ts2 = await list(env, `?view=event&e=${ids.evTs2}`);
    assert.deepEqual([ts2.json.expected_date, ts2.json.expected_time, ts2.json.notice_item_id, ts2.json.release_item_id], ["2026-03-24", "4:30 p.m. ET", 9002, null]);
    assert.equal(v.json.versions.length, 1);
    assert.equal(v.json.versions[0].marked_wrong, true);
    assert.deepEqual(v.json.versions[0].counts, { figures_total: 2, figures_withheld: 0, quotes_total: 0, quotes_withheld: 0 });
    assert.deepEqual(v.json.texts.map((t) => t.kind), ["release", "transcript"]);
    for (const t of v.json.texts) assert.ok(!("body" in t), "metadata only");
    assert.deepEqual(v.json.fires.map((f) => [f.stage, f.outcome]), [["first_take", "sent"], ["full", "sent"]]);
    for (const f of v.json.fires) assert.ok(!("session_id" in f));
    assert.deepEqual(v.json.actions.map((a) => a.action), ["mark_wrong"]);
    assert.deepEqual(v.json.timing, { release_at: iso(NOW - 120 * MIN), ingested_at: iso(NOW - 118 * MIN), first_take_at: iso(NOW - 100 * MIN),
      call_at: iso(NOW - 60 * MIN), transcript_seen_at: iso(NOW - 10 * MIN), full_at: null });
  });
});

// --- EAPI-9 ---------------------------------------------------------------------------------------
// Every string in an answer, recursively.
function strings(x, out = []) {
  if (typeof x === "string") out.push(x);
  else if (Array.isArray(x)) for (const v of x) strings(v, out);
  else if (x && typeof x === "object") for (const v of Object.values(x)) strings(v, out);
  return out;
}
// 100-character pieces of a body (every 50 characters): no answer string may hold one.
const pieces = (body) => { const out = []; for (let i = 0; i + 100 <= body.length; i += 50) out.push(body.slice(i, i + 100)); return out; };

test("EAPI-9: no read answer carries a text body (list and event views, every event, with summaries present)", async () => {
  await frozen(async () => {
    const env = makeEnv();
    const ids = seedEarnings(env.DB, { now: iso(NOW) });
    const ev = seedVerifyEvent(env.DB, { subject: "TS3", ticker: "TS3", kinds: ["release", "remarks", "transcript"] });
    const c = await claim(env, { event_id: ev.event });
    assert.equal(c.json.stage, "full");
    assert.equal((await submit(env, c.json.claim_id, verifySummaryFor("coverage-full.json", ev.event))).status, 200);
    const bodies = [TESTCO_RELEASE, TESTCO_TRANSCRIPT, TS2_RELEASE, SYN_AUX_RELEASE, ...VERIFY_TEXTS.map((t) => t.body)];
    const sentences = [TESTCO_RELEASE, TESTCO_TRANSCRIPT].flatMap((b) => b.split(/(?<=\.)\s+|\n/)).filter((s) => s.length >= 30);
    const answers = [await list(env, "?days=90"), await list(env, "?days=90", TOKENS.ADMIN_TOKEN)];
    for (const e of [ids.evTst, ids.evTs2, ids.evAux, ev.event]) answers.push(await list(env, `?view=event&e=${e}`));
    for (const a of answers) {
      assert.equal(a.status, 200, a.text);
      const ss = strings(a.json);
      for (const b of bodies) for (const p of pieces(b)) assert.ok(!ss.some((s) => s.includes(p)), `a body piece in a read answer: ${p.slice(0, 40)}`);
      for (const s of sentences) assert.ok(!a.text.includes(s), s);
      assert.doesNotMatch(a.text, /"body"/);
    }
    // The claim is the one route that does.
    assert.ok(c.json.texts.every((t) => typeof t.body === "string" && t.body.length > 0));
  });
});

// --- EAPI-11 ---------------------------------------------------------------------------------------
test("EAPI-11: a no-source watch whose release came with prepared remarks: full is the only stage; a full summary linking the remarks posts", async () => {
  await frozen(async () => {
    const env = makeEnv();
    const ev = seedVerifyEvent(env.DB, { transcriptSource: null, kinds: ["release"] });
    const remarksUrl = "https://www.sec.gov/Archives/edgar/data/1/000000000126000001/ex99-2.htm";
    const rm = addVerifyText(env.DB, ev.event, "transcript", { kind: "remarks", trust: "issuer", source: "edgar", url: remarksUrl, entity_ok: 1 });
    const ft = await claim(env, { event_id: ev.event, stage: "first_take" });
    assert.equal(ft.status, 409);
    assert.deepEqual(ft.json, { error: "stage not due", due: "full" });
    const c = await claim(env, { event_id: ev.event });
    assert.equal(c.status, 200);
    assert.equal(c.json.stage, "full");
    assert.deepEqual(c.json.texts.map((t) => [t.text_id, t.kind, t.source, t.entity_ok]), [[ev.texts.release, "release", "ir", 1], [rm, "remarks", "edgar", 1]]);
    for (const t of c.json.texts) assert.ok(Object.hasOwn(t, "entity_ok"));
    const full = verifySummaryFor("coverage-full.json", ev.event);
    for (const b of full.bullets) for (const f of b.facts || []) if (f.src === "transcript") f.src = "remarks";
    full.links.transcript = remarksUrl;
    setNow(NOW + 10 * MIN);
    const r = await submit(env, c.json.claim_id, full);
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.version, 1);
    assert.equal(r.json.stage, "full");
    assert.equal(r.json.figures_withheld, 0);
    const e = env.DB.rows("SELECT first_take_at, full_at FROM earnings_events WHERE id = ?", ev.event)[0];
    assert.deepEqual({ ...e }, { first_take_at: null, full_at: iso(NOW + 10 * MIN) });
    const card = JSON.parse(env.DB.rows("SELECT card_json FROM earnings_summaries WHERE event_id = ?", ev.event)[0].card_json);
    assert.deepEqual(card.links.transcript, { url: remarksUrl, label: "Transcript", source: "Company prepared remarks" });
    assert.deepEqual((await claim(env, { event_id: ev.event })).json, { nothing_due: true });
  });
});

// --- Pure helpers --------------------------------------------------------------------------------------
test("sheetOf: front matter and the listed sections only, headings inside a code fence ignored", () => {
  const md = ["```yaml", "---", "ticker: TST", "name: Testco Corp.", "# a yaml comment", "---", "```", "# TST", "", "## Identity & matching", "skip",
    "## What the stock trades on", "Widget orders.", "### Detail", "More.", "```", "## Not a heading", "```", "## Driver lines (synthetic)", "Line A.",
    "## Catalyst calendar", "2027 launch.", "## Grader notes", "skip"].join("\n");
  const s = API.sheetOf(md);
  assert.equal(s.front_matter, "ticker: TST\nname: Testco Corp.\n# a yaml comment");
  assert.deepEqual(Object.keys(s.sections), ["What the stock trades on", "Driver lines (synthetic)", "Catalyst calendar"]);
  assert.equal(s.sections["What the stock trades on"], "Widget orders.\n### Detail\nMore.\n```\n## Not a heading\n```");
  assert.equal(s.sections["Catalyst calendar"], "2027 launch.");
  assert.equal(API.sheetOf(""), null);
  assert.equal(API.sheetOf(null), null);
});
