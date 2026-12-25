// Earnings summaries: the owner's actions (worker/src/earnings-actions.js, POST /v1/earnings/action), the "paste"
// sub-stage of the cron stage (worker/src/earnings-tick.js), owner generations in the fire due rule
// (worker/src/earnings-fire.js) and the tile (GET /v1/earnings?view=tile, worker/src/earnings-api.js).
//  EAC-1 each action's validation and status codes; EAC-2 a paste is fetched once by the next tick and answered once;
//  EAC-3 an accepted paste on a missing transcript fires the full summary (owner_url); EAC-4 regenerate opens a new
//  generation, capped 3 a day; EAC-5 mark_wrong never hides a card; EAC-6 the tile; EAC-7 off: 409 with no statement.
//  Plus the pasted-URL rules (addresses, local names, user names, ports, redirect hops).
// Synthetic rows and pages only (watches TST and TS2, company "Testco", example.com hosts, the public names
// stockanalysis.com and www.sec.gov, the generic denylisted host names); every fetch is a stub.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { hookJsonImports, zenithDb, newsDb, TOKENS } from "./helpers/worker-env.js";
import { insertRow, rows, roundTrips, TESTCO_TRANSCRIPT } from "./helpers/earnings-fixtures.js";
import { pasteUrlCheck, pasteHopProblem, fetchCapped, dropClosedBlocks, earningsHtmlText } from "../worker/src/earnings-net.js";
import { periodWritten, dateWritten, pasteSlice, pageHeader, mainSlice, firstElement } from "../worker/src/earnings-sources.js";
import { PASTE_LOCK_SQL, PASTE_TEXT_SQL } from "../worker/src/earnings-store.js";
import { fireFor, fireReason } from "../worker/src/earnings-fire.js";

hookJsonImports();
const index = await import("../worker/src/index.js");
const worker = index.default;
const { earningsTick } = await import("../worker/src/earnings-tick.js");
const { earningsAction, viaOf, PASTES_PER_DAY, REGENERATES_PER_DAY } = await import("../worker/src/earnings-actions.js");
const { nearestRank, tileOf } = await import("../worker/src/earnings-api.js");

const fixture = (name) => readFileSync(new URL(`./fixtures/earnings/${name}`, import.meta.url), "utf8");
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const iso = (ms) => new Date(ms).toISOString();
const REL = "2026-11-10T21:05:00.000Z";          // 16:05 ET
const CALL = "2026-11-10T21:30:00.000Z";
const NOW = Date.parse(REL) + 10 * MIN;
const ETOKEN = "syn-earnings-token-0123456789abcdef-act";
const FIRE_URL = "https://api.anthropic.com/v1/claude_code/routines/trig_SynTest01abcd/fire";
const SECRETS = { EARNINGS_FIRE_URL: FIRE_URL, EARNINGS_FIRE_TOKEN: "syn-fire-token-7f3a9c1e5b2d4a6f8e0c" };
const PASTE_HOST = "https://transcripts.example.com";
const PASTE_URL = `${PASTE_HOST}/calls/testco-q3-2026`;
const ROBOTS = `${PASTE_HOST}/robots.txt`;
const ROBOTS_TEXT = "User-agent: *\nDisallow: /private/\n";
const SA_PAGE = "https://stockanalysis.com/stocks/tst/transcripts/1003-q3-2026/";
const APP = TOKENS.APP_TOKEN, ADMIN = TOKENS.ADMIN_TOKEN;

async function frozen(fn, now = NOW) {
  mock.timers.enable({ apis: ["Date"], now });
  try { return await fn(); } finally { mock.timers.reset(); }
}
const setNow = (ms) => mock.timers.setTime(ms);

// A database with watch TST (own host testco.example.com, source stockanalysis:tst) and TS2 (no source), cursors set,
// terms not due, the transcript host's robots.txt fresh.
function makeEnv(mode = "detect", extra = {}) {
  const env = { DB: zenithDb(), NEWS: newsDb(), ...TOKENS, EARNINGS_TOKEN: ETOKEN, CONTACT_EMAIL: "ops@example.com", ...(mode ? { EARNINGS: mode } : {}), ...extra };
  insertRow(env.DB, "earnings_state", { key: "cursor_cov", value: "0" });
  insertRow(env.DB, "earnings_state", { key: "cursor_aux", value: "0" });
  insertRow(env.DB, "earnings_state", { key: "terms_next_at", value: iso(NOW + 30 * DAY) });
  env.tst = insertRow(env.DB, "earnings_watch", rows.watch({ transcript_status: "ok" }));
  env.ts2 = insertRow(env.DB, "earnings_watch", rows.watch({ subject: "TS2", display_name: "Testco Two Inc.", ticker: "TS2", cik: "0000000002",
    source_keys_json: JSON.stringify(["ts2"]), aliases_json: JSON.stringify(["Testco Two"]), ir_hosts_json: "[]", transcript_source: null }));
  insertRow(env.DB, "earnings_hosts", rows.host({ robots_text: "User-agent: *\nDisallow: /e/\n", robots_at: iso(NOW - HOUR), hour_key: null, hour_count: 0 }));
  return env;
}
let seq = 0;
// A released TST event (period FY2026Q3 unless given) with its release text; poll not due during the tests.
function released(env, over = {}) {
  const id = insertRow(env.DB, "earnings_events", rows.event({ watch_id: env.tst, period_key: "FY2026Q3", release_at: REL, release_src: "sec", call_at: CALL,
    call_at_source: "release", poll_next_at: iso(NOW + 5 * DAY), ...over }));
  insertRow(env.DB, "earnings_texts", rows.text({ event_id: id, item_id: 7000 + (++seq), body: `Testco Corp. release ${seq}. Revenue was $16.0 million.` }));
  return id;
}
// A request through the worker.
async function call(env, method, path, { token = APP, body, raw } = {}) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  const init = { method, headers };
  if (raw !== undefined) { init.body = raw; headers["content-type"] = "application/json"; }
  else if (body !== undefined) { init.body = JSON.stringify(body); headers["content-type"] = "application/json"; }
  const r = await worker.fetch(new Request(`https://zenith.test${path}`, init), env, { waitUntil() {} });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch { json = null; }
  return { status: r.status, json, text };
}
const act = (env, body, token = APP) => call(env, "POST", "/v1/earnings/action", { body, token });
const q = (env, sql, ...a) => env.DB.rows(sql, ...a).map((r) => ({ ...r }));
const actions = (env) => q(env, "SELECT id, event_id, summary_id, ref_id, action, actor, via, url, kind, value, note FROM earnings_actions ORDER BY id");
const results = (env) => q(env, "SELECT ref_id, value, url, kind FROM earnings_actions WHERE action = 'paste_result' ORDER BY id");
// A database that must not be touched.
function spyEnv(extra = {}) {
  const calls = [];
  const db = (name) => ({
    prepare(sql) { calls.push(`${name}: ${sql}`); throw new Error("no database access expected"); },
    batch() { calls.push(`${name}: batch`); throw new Error("no database access expected"); },
  });
  return { env: { DB: db("DB"), NEWS: db("NEWS"), ...TOKENS, EARNINGS_TOKEN: ETOKEN, ...extra }, calls };
}

// A synthetic pasted page: `lines` paragraphs naming `company` and `period` inside <main>.
function pageHtml({ company = "Testco", period = "third quarter of fiscal 2026", title = "Synthetic call notes", lines = 40, wrap = "main" } = {}) {
  const body = Array.from({ length: lines }, (_, i) => `<p>Synthetic line ${i + 1}: ${company} discussed its made-up widget orders for the ${period}.</p>`).join("\n");
  const inner = wrap ? `<${wrap}>${body}</${wrap}>` : body;
  return `<html><head><title>${title}</title><script>window.__x = "SCRIPT_MARKER";</script></head><body><nav>Synthetic nav</nav>${inner}</body></html>`;
}
// A fetch stub: routes maps a URL to { status, body, headers } (missing: 404); routine fires answer 200. Records every call.
function stub(routes = {}) {
  const calls = [];
  const fn = async (url, init = {}) => {
    const u = String(url);
    calls.push({ url: u, ua: init.headers?.["user-agent"], redirect: init.redirect, body: init.body });
    if (u.startsWith("https://api.anthropic.com/")) {
      return new Response(JSON.stringify({ type: "routine_fire", claude_code_session_id: "session_syn01", claude_code_session_url: "https://claude.ai/code/session_syn01" }),
        { status: 200, headers: { "content-type": "application/json" } });
    }
    const r = typeof routes === "function" ? routes(u) : routes[u];
    if (!r) return new Response("not found", { status: 404 });
    return new Response(r.body ?? "", { status: r.status ?? 200, headers: { "content-type": "text/html; charset=utf-8", ...(r.headers || {}) } });
  };
  fn.calls = calls;
  fn.urls = () => calls.map((c) => c.url);
  fn.fires = () => calls.filter((c) => c.url.startsWith("https://api.anthropic.com/"));
  return fn;
}
const tick = (env, fetchImpl, now = NOW, opts = {}) => earningsTick(env, { now, fetchImpl, ...opts });
// Queue a paste through earningsAction (who decides via) at `now`.
const paste = (env, eventId, url = PASTE_URL, { who = { actor: "app", via: "token" }, kind, now = NOW } = {}) =>
  earningsAction(env, { action: "paste_url", event_id: eventId, url, ...(kind ? { kind } : {}) }, who, { now }).then((r) => r.json());

// --- pasted-URL rules -------------------------------------------------------------------------------
test("paste URL rules: https on the default port, a public host name, no address in any form, no local name, no user name", () => {
  const refused = [
    "http://testco.example.com/q3", "ftp://testco.example.com/q3", "javascript:alert(1)", "data:text/html,hi", "//testco.example.com/q3", "testco.example.com/q3",
    "https://127.0.0.1/x", "https://2130706433/x", "https://0x7f000001/x", "https://0x7f.0.0.1/x", "https://0177.0.0.1/x", "https://127.1/x", "https://10.0.0.8/x",
    "https://169.254.169.254/latest", "https://127.0.0.1./x", "https://[::1]/x", "https://[::ffff:127.0.0.1]/x", "https://[fd00::1]/x",
    "https://localhost/x", "https://LOCALHOST./x", "https://a.localhost/x", "https://printer.local/x", "https://svc.internal/x", "https://router.home.arpa/x",
    "https://intranet/x", "https://user@testco.example.com/x", "https://user:pw@testco.example.com/x", "https://testco.example.com@evil.example.net/x",
    "https://testco.example.com:8443/x", "https://testco.example.com:80/x", " https://testco.example.com/x", "https://testco.example.com/a b",
    "https://testco.example.com/x\n", "https://testco.example.com/\u0000", `https://testco.example.com/${"a".repeat(1980)}`, "", "https://",
  ];
  for (const u of refused) assert.ok(pasteUrlCheck(u).error, `accepted: ${JSON.stringify(u).slice(0, 80)}`);
  for (const v of [null, 5, {}, ["https://testco.example.com/x"]]) assert.ok(pasteUrlCheck(v).error);
  assert.deepEqual(pasteUrlCheck("https://testco.example.com/ir/q3-2026"), { url: "https://testco.example.com/ir/q3-2026" });
  // Stored as parsed: the host lowercased, the default port dropped, markup characters percent-encoded.
  assert.deepEqual(pasteUrlCheck("https://TESTCO.Example.com:443/IR?q=<b>\"x\""), { url: "https://testco.example.com/IR?q=%3Cb%3E%22x%22" });
  assert.deepEqual(pasteUrlCheck("https://www.fool.com/earnings/call-transcripts/testco-q3/"), { url: "https://www.fool.com/earnings/call-transcripts/testco-q3/" },
    "a denylisted host is accepted here; the tick decides by who pasted it");
  assert.equal(pasteUrlCheck(`https://testco.example.com/${"a".repeat(1960)}`).url.length, 1987);
  // Stock Analysis is one host: its www name is stored (and fetched) as stockanalysis.com; another name under it is refused.
  assert.deepEqual(pasteUrlCheck("https://www.stockanalysis.com/stocks/tst/transcripts/1003-q3-2026/"), { url: SA_PAGE });
  assert.deepEqual(pasteUrlCheck("https://WWW.StockAnalysis.com./stocks/tst/transcripts/1003-q3-2026/"), { url: SA_PAGE });
  for (const u of ["https://api.stockanalysis.com/x", "https://a.www.stockanalysis.com/x"]) assert.match(pasteUrlCheck(u).error, /must be stockanalysis\.com/, u);
  assert.deepEqual(pasteUrlCheck("https://notstockanalysis.com/x"), { url: "https://notstockanalysis.com/x" });
  // A private copy: of that site only the page of one call, in the two forms its lists use.
  const call = (u) => pasteUrlCheck(u, { callPage: true });
  assert.deepEqual(call("https://www.stockanalysis.com/stocks/tst/transcripts/1003-q3-2026?a=1#b"), { url: SA_PAGE });
  assert.deepEqual(call("https://stockanalysis.com/quote/tsx/TST.A/transcripts/7-q3-2026/"), { url: "https://stockanalysis.com/quote/tsx/TST.A/transcripts/7-q3-2026/" });
  for (const path of ["", "pro/anything", "stocks/tst/", "stocks/tst/transcripts/", "stocks/tst/transcripts/q3-2026/", "stocks/tst/transcripts/1-q3/../../x/", "etf/tst/transcripts/1-q3/", "e/stocks/tst/transcripts/1-q3/"]) {
    assert.match(call(`https://stockanalysis.com/${path}`).error, /only the page of one call/, path);
    assert.ok(pasteUrlCheck(`https://stockanalysis.com/${path}`).url, "the main Zenith takes any page of it, as before");
  }
  assert.deepEqual(call("https://calls.example.com/x?a=1"), { url: "https://calls.example.com/x?a=1" });
  assert.equal(pasteHopProblem(new URL("https://ir.testco.example.com/a")), null);
  assert.ok(pasteHopProblem(new URL("https://192.168.1.1/")));
  assert.ok(pasteHopProblem("https://testco.example.com/"), "a string is not a parsed URL");
});

test("paste helpers: the <main>/<article> slice, the period named anywhere in 6,000 characters, a date written there", () => {
  assert.equal(pasteSlice("<nav>n</nav><main><p>m</p></main><article>a</article>"), "<p>m</p>");
  assert.equal(pasteSlice("<nav>n</nav><article class=x><p>a</p></article>"), "<p>a</p>");
  assert.equal(pasteSlice("<p>whole</p>"), "<p>whole</p>");
  const text = `Compared with the second quarter of 2025, ${"filler words ".repeat(200)} the third quarter of fiscal 2026 was strong.`;
  assert.ok(text.indexOf("third quarter") > 2000, "past parsePeriod's own window");
  assert.equal(periodWritten(text, "FY2026Q3", { refDate: "2026-11-10" }), true);
  assert.equal(periodWritten(text, "FY2026Q4", { refDate: "2026-11-10" }), false);
  assert.equal(periodWritten(`${"x".repeat(6100)} third quarter of fiscal 2026`, "FY2026Q3"), false, "only the first 6,000 characters");
  assert.equal(periodWritten("Q3 2026 results", "R2026-11-10"), false);
  for (const s of ["call held Nov 10, 2026.", "November 10th, 2026", "on 2026-11-10", "dated 11/10/2026"]) assert.equal(dateWritten(s, "2026-11-10"), true, s);
  for (const s of ["Nov 11, 2026", "November 10, 2025", "2026-11-1", "13/10/2026", "February 30, 2026"]) assert.equal(dateWritten(s, "2026-11-10"), false, s);
});

test("page slicing is linear: the same answers as the old regexes, and a hostile page of unclosed tags reads in a moment", () => {
  // The regexes these helpers replace (quadratic on a page that repeats an opening tag and never closes it).
  const DROP_E = /<(script|style|noscript|svg|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;
  const oldEl = (s, tag) => {
    const m = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, "i").exec(s);
    return m ? { inner: m[1], index: m.index, end: m.index + m[0].length } : null;
  };
  const pieces = ["<", ">", "/", " ", "\n", "a", "S", "script", "SCRIPT", "style", "svg", "noscript", "template", "scripts", "main", "MAIN", "article",
    "title", "h1", "H1", "h12", "</", "</script", "</script >", "</SCRIPT>", "</style>", "</svg\n>", "</main>", "</article>", "</title>", "</h1>", "<main",
    "<script", "<title", "<h1", "_", "-", "İ", "ſ", "K", "Nov 10, 2026"];
  let seed = 7;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  for (let k = 0; k < 20_000; k++) {
    let s = "";
    for (let i = 1 + rnd(24); i > 0; i--) s += pieces[rnd(pieces.length)];
    assert.equal(dropClosedBlocks(s), s.replace(DROP_E, " "), JSON.stringify(s));
    for (const tag of ["main", "article", "title", "h1"]) assert.deepEqual(firstElement(s, tag), oldEl(s, tag), `${tag} ${JSON.stringify(s)}`);
  }
  assert.equal(mainSlice("<p>x</p><MAIN class=a>in</Main>"), "in");
  assert.deepEqual(pageHeader("<title>A &amp; B</title><h1>Head <b>line</b></h1><p>Nov 10, 2026</p>"), { title: "A & B", h1: "Head line", date: "2026-11-10" });
  // 1 MB of each hostile shape (the old regexes took tens of seconds on the first one).
  for (const unit of ["<main>", "<article>", "<title>", "<h1>", "<script>", "<style", "<"]) {
    const html = unit.repeat(Math.ceil(1_000_000 / unit.length));
    const t0 = Date.now();
    pageHeader(html);
    earningsHtmlText(pasteSlice(html));
    pageHeader(`<title>${html}</title><h1>${html}</h1>`);
    assert.ok(Date.now() - t0 < 3000, `${unit}: ${Date.now() - t0} ms`);
  }
});

test("redirect hops of a fetch are checked with the same rules: no request to an address, a local name or another host", async () => {
  for (const [loc, reason] of [["https://127.0.0.1/x", "bad_host"], ["https://svc.internal/x", "bad_host"], ["http://transcripts.example.com/x", "bad_host"],
    ["https://user@transcripts.example.com/x", "url_not_allowed"], ["https://transcripts.example.com:8443/x", "url_not_allowed"], ["https://other.example.com/x", "cross_host_redirect"]]) {
    const f = stub({ [PASTE_URL]: { status: 302, headers: { location: loc } } });
    const r = await fetchCapped(PASTE_URL, { ua: "t", sameHostRedirects: true, auto: false, allowUrl: (u) => !pasteHopProblem(u), fetchImpl: f });
    assert.equal(r.status, "refused", loc);
    assert.equal(r.reason, reason, loc);
    assert.deepEqual(f.urls(), [PASTE_URL], `${loc}: no request to the redirect target`);
  }
});

// --- EAC-1 ------------------------------------------------------------------------------------------
test("EAC-1: validation (400), unknown event or summary (404), caps (429), a body over 8 KB (413), and the 200 answers", async () => {
  await frozen(async () => {
    const env = makeEnv("summarize");
    const ev = released(env);
    const other = released(env, { period_key: "FY2026Q2" });
    const sOther = insertRow(env.DB, "earnings_summaries", rows.summary({ event_id: other, claim_id: "00000000-0000-4000-8000-0000000000d1" }));
    const bad = [
      ["not json", null], ["[]", null], [null, {}], [null, { action: "delete", event_id: ev }], [null, { action: "paste_url" }],
      [null, { action: "paste_url", event_id: 0, url: PASTE_URL }], [null, { action: "paste_url", event_id: String(ev), url: PASTE_URL }],
      [null, { action: "paste_url", event_id: 1.5, url: PASTE_URL }], [null, { action: "paste_url", event_id: ev }],
      [null, { action: "paste_url", event_id: ev, url: "http://transcripts.example.com/x" }], [null, { action: "paste_url", event_id: ev, url: "https://127.0.0.1/x" }],
      [null, { action: "paste_url", event_id: ev, url: PASTE_URL, kind: "slides" }], [null, { action: "mark_wrong", event_id: ev }],
      [null, { action: "mark_wrong", event_id: ev, summary_id: "1" }], [null, { action: "mark_wrong", event_id: ev, summary_id: 1, note: 5 }],
      [null, { action: "mark_wrong", event_id: ev, summary_id: 1, note: "n".repeat(501) }], [null, { action: "set_call_time", event_id: ev }],
      [null, { action: "set_call_time", event_id: ev, call_at: "2026-11-10T21:30:00" }], [null, { action: "set_call_time", event_id: ev, call_at: "tomorrow" }],
      [null, { action: "set_call_time", event_id: ev, call_at: iso(Date.parse(REL) - 2 * HOUR - MIN) }],
      [null, { action: "set_call_time", event_id: ev, call_at: iso(Date.parse(REL) + 7 * DAY + MIN) }],
    ];
    for (const [raw, body] of bad) {
      const r = raw != null ? await call(env, "POST", "/v1/earnings/action", { raw }) : await act(env, body);
      assert.equal(r.status, 400, `${raw ?? JSON.stringify(body)}: ${r.text}`);
      assert.equal(typeof r.json.error, "string");
    }
    assert.equal((await call(env, "POST", "/v1/earnings/action", { raw: JSON.stringify({ action: "paste_url", event_id: ev, url: PASTE_URL, pad: "x".repeat(9000) }) })).status, 413);
    for (const body of [{ action: "paste_url", event_id: 999, url: PASTE_URL }, { action: "regenerate", event_id: 999 }, { action: "mark_wrong", event_id: 999, summary_id: sOther },
      { action: "set_call_time", event_id: 999, call_at: CALL }]) {
      const r = await act(env, body);
      assert.equal(r.status, 404, JSON.stringify(body));
      assert.deepEqual(r.json, { error: "unknown event" });
    }
    const wrongSummary = await act(env, { action: "mark_wrong", event_id: ev, summary_id: sOther });
    assert.equal(wrongSummary.status, 404, "a summary of another event");
    assert.deepEqual(wrongSummary.json, { error: "unknown summary" });
    assert.equal(actions(env).length, 0, "nothing written by a refused action");

    // 200s.
    const p = await act(env, { action: "paste_url", event_id: ev, url: "https://Transcripts.Example.com/calls/q3?x=<i>", kind: "remarks" });
    assert.equal(p.status, 200, p.text);
    assert.deepEqual(Object.keys(p.json), ["action_id", "queued"]);
    assert.equal(p.json.queued, true);
    const s = insertRow(env.DB, "earnings_summaries", rows.summary({ event_id: ev }));
    const m = await act(env, { action: "mark_wrong", event_id: ev, summary_id: s, note: "  " }, ADMIN);
    assert.equal(m.status, 200);
    assert.deepEqual(Object.keys(m.json), ["action_id"]);
    const g = await act(env, { action: "regenerate", event_id: ev });
    assert.deepEqual(g.json, { action_id: g.json.action_id, gen: 2 });
    const c = await act(env, { action: "set_call_time", event_id: ev, call_at: "2026-11-10T17:00:00-05:00" });
    assert.equal(c.status, 200);
    assert.deepEqual(c.json, { action_id: c.json.action_id, call_at: "2026-11-10T22:00:00.000Z", call_at_source: "owner", poll_next_at: "2026-11-10T22:30:00.000Z" });
    const e = q(env, "SELECT call_at, call_at_source, poll_next_at FROM earnings_events WHERE id = ?", ev)[0];
    assert.deepEqual(e, { call_at: "2026-11-10T22:00:00.000Z", call_at_source: "owner", poll_next_at: "2026-11-10T22:30:00.000Z" });
    assert.deepEqual(actions(env), [
      { id: p.json.action_id, event_id: ev, summary_id: null, ref_id: null, action: "paste_url", actor: "app", via: "app",
        url: "https://transcripts.example.com/calls/q3?x=%3Ci%3E", kind: "remarks", value: null, note: null },
      { id: m.json.action_id, event_id: ev, summary_id: s, ref_id: null, action: "mark_wrong", actor: "admin", via: "admin", url: null, kind: null, value: null, note: null },
      { id: g.json.action_id, event_id: ev, summary_id: null, ref_id: null, action: "regenerate", actor: "app", via: "app", url: null, kind: null, value: null, note: null },
      { id: c.json.action_id, event_id: ev, summary_id: null, ref_id: null, action: "set_call_time", actor: "app", via: "app", url: null, kind: null,
        value: "2026-11-10T22:00:00.000Z", note: null },
    ]);
    // The event view shows the stored URL as JSON text (percent-encoded markup), never a page.
    const v = await call(env, "GET", `/v1/earnings?view=event&e=${ev}`);
    assert.equal(v.json.actions[0].url, "https://transcripts.example.com/calls/q3?x=%3Ci%3E");
    assert.doesNotMatch(v.text, /<i>/);

    // Caps: 5 pastes and 3 regenerates per event per UTC day (429, nothing written); the next UTC day opens again.
    for (let i = 1; i < PASTES_PER_DAY; i++) assert.equal((await act(env, { action: "paste_url", event_id: ev, url: `${PASTE_URL}?n=${i}` })).status, 200);
    const p6 = await act(env, { action: "paste_url", event_id: ev, url: `${PASTE_URL}?n=6` });
    assert.equal(p6.status, 429);
    assert.match(p6.json.error, /at most 5 a day/);
    assert.equal((await act(env, { action: "paste_url", event_id: other, url: PASTE_URL })).status, 200, "the cap is per event");
    for (let i = 1; i < REGENERATES_PER_DAY; i++) assert.equal((await act(env, { action: "regenerate", event_id: ev })).status, 200);
    assert.equal((await act(env, { action: "regenerate", event_id: ev })).status, 429);
    const n = actions(env).length;
    setNow(Date.parse("2026-11-11T00:00:00.000Z"));
    assert.equal((await act(env, { action: "regenerate", event_id: ev })).status, 200);
    assert.equal((await act(env, { action: "paste_url", event_id: ev, url: PASTE_URL })).status, 200);
    assert.equal(actions(env).length, n + 2);

    // set_call_time on an event not yet released: within its expected date (ET midnight) - 2 h ... + 7 days; no date at all: 409.
    const exp = insertRow(env.DB, "earnings_events", rows.event({ watch_id: env.ts2, subject: "TS2", period_key: "N2026-11-20", state: "expected", expected_date: "2026-11-20" }));
    const ok = await act(env, { action: "set_call_time", event_id: exp, call_at: "2026-11-20T21:30:00.000Z" });
    assert.deepEqual(ok.json, { action_id: ok.json.action_id, call_at: "2026-11-20T21:30:00.000Z", call_at_source: "owner", poll_next_at: null });
    assert.equal((await act(env, { action: "set_call_time", event_id: exp, call_at: "2026-11-28T06:00:00.000Z" })).status, 400);
    const bare = insertRow(env.DB, "earnings_events", rows.event({ watch_id: env.ts2, subject: "TS2", period_key: "N2026-12-01", state: "expected" }));
    assert.equal((await act(env, { action: "set_call_time", event_id: bare, call_at: "2026-11-20T21:30:00.000Z" })).status, 409);
    // Nothing to regenerate on an event with no text.
    const r0 = await act(env, { action: "regenerate", event_id: exp });
    assert.equal(r0.status, 409);
    assert.deepEqual(r0.json, { error: "nothing to regenerate" });
    // A paste on an event not yet released (expected, or closed with no release): 409, nothing written.
    const closed = insertRow(env.DB, "earnings_events", rows.event({ watch_id: env.ts2, subject: "TS2", period_key: "N2026-10-01", state: "closed" }));
    const before = actions(env).length;
    for (const id of [exp, bare, closed]) {
      const r = await act(env, { action: "paste_url", event_id: id, url: PASTE_URL });
      assert.equal(r.status, 409);
      assert.deepEqual(r.json, { error: "event not released" });
    }
    assert.equal(actions(env).length, before);
  });
});

test("EAC-1: auth: app and admin only; no token 401; grader, earnings and other tokens 403 with no database call", async () => {
  assert.deepEqual(index.ALLOW["POST /v1/earnings/action"], ["app", "admin"]);
  for (const [token, status] of [[null, 401], ["not-a-token", 401], [TOKENS.GRADER_TOKEN, 403], [ETOKEN, 403]]) {
    const { env, calls } = spyEnv({ EARNINGS: "summarize" });
    const r = await call(env, "POST", "/v1/earnings/action", { raw: JSON.stringify({ action: "regenerate", event_id: 1 }), token });
    assert.equal(r.status, status, String(token));
    assert.deepEqual(calls, []);
  }
  assert.equal(viaOf({ actor: "app", via: "token" }), "app");
  assert.equal(viaOf({ actor: "admin", via: "token" }), "admin");
  assert.equal(viaOf({ actor: "app", via: "session" }), "portal");
  assert.equal(viaOf({ actor: "access:0123456789abcdef", via: "access" }), "portal");
  for (const w of [null, {}, { actor: "app" }, { actor: "grader", via: "token" }, { actor: "earnings", via: "token" }]) assert.equal(viaOf(w), "admin", JSON.stringify(w));
});

// --- EAC-7 ------------------------------------------------------------------------------------------
test("EAC-7: off (unset, off, garbage): 409 with no statement for every action and the tile; detect: regenerate 409 with none", async () => {
  for (const mode of [undefined, "", "off", "OFF", "on", "summarise"]) {
    for (const [method, path, raw] of [["POST", "/v1/earnings/action", JSON.stringify({ action: "paste_url", event_id: 1, url: PASTE_URL })],
      ["POST", "/v1/earnings/action", "not json"], ["POST", "/v1/earnings/action", "x".repeat(20_000)], ["GET", "/v1/earnings?view=tile", undefined]]) {
      const { env, calls } = spyEnv(mode === undefined ? {} : { EARNINGS: mode });
      const r = await call(env, method, path, { raw });
      assert.equal(r.status, 409, `${mode} ${method} ${path}`);
      assert.deepEqual(r.json, { error: "earnings is off" });
      assert.deepEqual(calls, []);
    }
    const { env, calls } = spyEnv(mode === undefined ? {} : { EARNINGS: mode });
    assert.equal((await earningsAction(env, { action: "mark_wrong", event_id: 1, summary_id: 1 }, { actor: "app", via: "session" })).status, 409);
    assert.deepEqual(calls, []);
  }
  const { env, calls } = spyEnv({ EARNINGS: "detect" });
  const r = await call(env, "POST", "/v1/earnings/action", { body: { action: "regenerate", event_id: 1 } });
  assert.equal(r.status, 409);
  assert.deepEqual(r.json, { error: "earnings summaries are off" });
  assert.deepEqual(calls, []);
  // detect: paste_url and set_call_time work; mark_wrong finds no summary.
  await frozen(async () => {
    const d = makeEnv("detect");
    const ev = released(d);
    assert.equal((await act(d, { action: "paste_url", event_id: ev, url: PASTE_URL })).status, 200);
    assert.equal((await act(d, { action: "set_call_time", event_id: ev, call_at: CALL })).status, 200);
    assert.equal((await act(d, { action: "mark_wrong", event_id: ev, summary_id: 1 })).status, 404);
    const t = await call(d, "GET", "/v1/earnings?view=tile");
    assert.equal(t.status, 200);
    assert.equal(t.json.mode, "detect");
  });
});

// --- EAC-2 ------------------------------------------------------------------------------------------
test("EAC-2: a paste is fetched once by the next tick (robots.txt first), stored, answered once and never fetched again", async () => {
  const env = makeEnv("detect");
  const ev = released(env);
  const queued = await paste(env, ev);
  assert.equal(queued.queued, true);
  const docTexts = q(env, "SELECT COUNT(*) n FROM doc_texts")[0].n;
  const f = stub({ [ROBOTS]: { body: ROBOTS_TEXT }, [PASTE_URL]: { body: pageHtml() } });
  const r = await tick(env, f, NOW + MIN);
  assert.deepEqual(f.urls(), [ROBOTS, PASTE_URL]);
  assert.ok(f.calls.every((c) => c.ua === "zenith-core/1.0 (research feed)" && c.redirect === "manual"));
  assert.deepEqual(r.paste, { due: 1, fetched: 1, results: { stored: 1 }, waiting: 0, changed: true });
  assert.equal(r.changed, true);
  assert.deepEqual(results(env), [{ ref_id: queued.action_id, value: "stored", url: PASTE_URL, kind: "transcript" }]);
  const t = q(env, "SELECT kind, trust, source, url, title, entity_ok, pipeline, item_id, body FROM earnings_texts WHERE source = 'owner_url'");
  assert.equal(t.length, 1);
  assert.deepEqual({ ...t[0], body: undefined }, { kind: "transcript", trust: "third_party", source: "owner_url", url: PASTE_URL, title: "Synthetic call notes",
    entity_ok: 1, pipeline: null, item_id: null, body: undefined });
  assert.match(t[0].body, /^Synthetic line 1: Testco discussed/);
  assert.doesNotMatch(t[0].body, /SCRIPT_MARKER|Synthetic nav/, "text of <main> only, scripts dropped");
  const e = q(env, "SELECT state, transcript_seen_at, poll_next_at, poll_last_status FROM earnings_events WHERE id = ?", ev)[0];
  assert.deepEqual(e, { state: "transcript_found", transcript_seen_at: iso(NOW + MIN), poll_next_at: null, poll_last_status: "owner_url" });
  assert.equal(q(env, "SELECT COUNT(*) n FROM doc_texts")[0].n, docTexts, "never in doc_texts");
  assert.equal(q(env, "SELECT COUNT(*) n FROM earnings_state WHERE substr(key, 1, 11) = 'paste_lock:'")[0].n, 0, "the lock is gone");
  // The next ticks fetch nothing and answer nothing.
  const f2 = stub({ [ROBOTS]: { body: ROBOTS_TEXT }, [PASTE_URL]: { body: pageHtml() } });
  for (const k of [2, 3]) {
    const r2 = await tick(env, f2, NOW + k * MIN);
    assert.equal(r2.paste.due, 0);
  }
  assert.deepEqual(f2.urls(), []);
  assert.equal(results(env).length, 1);
  // The read route shows the pasted text as the transcript (metadata only).
  await frozen(async () => {
    const l = await call(env, "GET", "/v1/earnings");
    assert.deepEqual(l.json.events.find((x) => x.event_id === ev).transcript, { seen_at: iso(NOW + MIN), url: PASTE_URL, source: "owner_url" });
    assert.doesNotMatch(l.text, /Synthetic line 1/);
  });
});

test("EAC-2: a failed paste is answered once and never retried; robots, host and page rules each give their answer", async () => {
  const cases = [
    { name: "http_500", page: { status: 500 }, value: "http_500", urls: [ROBOTS, PASTE_URL] },
    { name: "robots disallow", url: `${PASTE_HOST}/private/testco-q3`, value: "robots_disallowed", urls: [ROBOTS] },
    { name: "robots unreadable", robots: { status: 503 }, value: "robots_unreadable", urls: [ROBOTS] },
    { name: "robots missing", robots: { status: 404 }, value: "stored", urls: [ROBOTS, PASTE_URL] },
    { name: "wrong period", page: { body: pageHtml({ period: "second quarter of fiscal 2025" }) }, value: "rejected_period", urls: [ROBOTS, PASTE_URL] },
    { name: "other company", page: { body: pageHtml({ company: "Othercorp" }) }, value: "rejected_entity", urls: [ROBOTS, PASTE_URL] },
    { name: "too short", page: { body: pageHtml({ lines: 5 }) }, value: "too_short", urls: [ROBOTS, PASTE_URL] },
    { name: "article only", page: { body: pageHtml({ wrap: "article" }) }, value: "stored", urls: [ROBOTS, PASTE_URL] },
    { name: "too large", page: { body: "x".repeat(3_000_001) }, value: "too_large", urls: [ROBOTS, PASTE_URL] },
    { name: "redirect to another host", page: { status: 301, headers: { location: "https://other.example.com/testco" } }, value: "redirect_other_host", urls: [ROBOTS, PASTE_URL] },
    { name: "redirect to an address", page: { status: 302, headers: { location: "https://10.0.0.8/testco" } }, value: "refused", urls: [ROBOTS, PASTE_URL] },
    { name: "redirect with a user name", page: { status: 302, headers: { location: "https://u@transcripts.example.com/x" } }, value: "refused", urls: [ROBOTS, PASTE_URL] },
    { name: "same-host redirect", page: { status: 302, headers: { location: "/calls/testco-q3-2026-final" } }, extra: { [`${PASTE_HOST}/calls/testco-q3-2026-final`]: { body: pageHtml() } },
      value: "stored", urls: [ROBOTS, PASTE_URL, `${PASTE_HOST}/calls/testco-q3-2026-final`], finalUrl: `${PASTE_HOST}/calls/testco-q3-2026-final` },
    { name: "same-host redirect to a path robots.txt disallows", page: { status: 302, headers: { location: "/private/testco-q3" } },
      extra: { [`${PASTE_HOST}/private/testco-q3`]: { body: pageHtml() } }, value: "robots_disallowed", urls: [ROBOTS, PASTE_URL] },
    { name: "robots.txt redirected off the host", robots: { status: 302, headers: { location: "https://other.example.com/robots.txt" } },
      extra: { "https://other.example.com/robots.txt": { body: "User-agent: *\nAllow: /\n" } }, value: "robots_unreadable", urls: [ROBOTS] },
  ];
  for (const c of cases) {
    const env = makeEnv("detect");
    const ev = released(env);
    const url = c.url ?? PASTE_URL;
    await paste(env, ev, url);
    const routes = { [ROBOTS]: c.robots ?? { body: ROBOTS_TEXT }, [url]: c.page ?? { body: pageHtml() }, ...(c.extra || {}) };
    const f = stub(routes);
    const r = await tick(env, f, NOW + MIN);
    assert.deepEqual(f.urls(), c.urls, c.name);
    const got = results(env);
    assert.equal(got.length, 1, c.name);
    assert.equal(got[0].value, c.value, c.name);
    if (c.finalUrl) assert.equal(q(env, "SELECT url FROM earnings_texts WHERE source = 'owner_url'")[0].url, c.finalUrl, c.name);
    if (c.value !== "stored") {
      assert.equal(q(env, "SELECT COUNT(*) n FROM earnings_texts WHERE source = 'owner_url'")[0].n, 0, c.name);
      assert.equal(q(env, "SELECT state FROM earnings_events WHERE id = ?", ev)[0].state, "released", c.name);
    }
    assert.equal(r.paste.results[c.value], 1, c.name);
    const f2 = stub(routes);
    await tick(env, f2, NOW + 6 * MIN);
    assert.deepEqual(f2.urls(), [], `${c.name}: never retried`);
    assert.equal(results(env).length, 1, c.name);
  }
});

test("EAC-2: a denylisted host pasted on an owner surface (portal, app) is fetched once; pasted with the admin token: denylisted, no request", async () => {
  const FOOL = "https://www.fool.com/earnings/call-transcripts/2026/11/10/testco-q3-2026/";
  const routes = { "https://www.fool.com/robots.txt": { body: "User-agent: *\nDisallow: /secure/\n" }, [FOOL]: { body: pageHtml() } };
  for (const [who, via] of [[{ actor: "app", via: "session" }, "portal"], [{ actor: "app", via: "token" }, "app"]]) {
    const env = makeEnv("detect");
    const ev = released(env);
    await paste(env, ev, FOOL, { who });
    assert.equal(actions(env)[0].via, via);
    const f = stub(routes);
    await tick(env, f, NOW + MIN);
    assert.deepEqual(f.urls(), ["https://www.fool.com/robots.txt", FOOL], via);
    assert.equal(f.urls().filter((u) => u === FOOL).length, 1, "the page once");
    assert.equal(results(env)[0].value, "stored", via);
  }
  const env = makeEnv("detect");
  const ev = released(env);
  const r = await act(env, { action: "paste_url", event_id: ev, url: FOOL }, ADMIN);
  assert.equal(r.status, 200);
  assert.equal(actions(env)[0].via, "admin");
  const f = stub(routes);
  const t = await tick(env, f, NOW + MIN);
  assert.deepEqual(f.urls(), [], "no request at all, robots.txt included");
  assert.deepEqual(results(env).map((x) => x.value), ["denylisted"]);
  assert.equal(t.paste.fetched, 0);
  // The same rule for every denylisted name and its subdomains.
  for (const host of ["seekingalpha.com", "www.investing.com", "roic.ai", "a.b.earningswhispers.com"]) {
    const e2 = makeEnv("detect");
    const id = released(e2);
    await paste(e2, id, `https://${host}/testco-q3`, { who: { actor: "admin", via: "token" } });
    const g = stub({});
    await tick(e2, g, NOW + MIN);
    assert.deepEqual(g.urls(), [], host);
    assert.equal(results(e2)[0].value, "denylisted", host);
  }
});

test("EAC-2: a Stock Analysis page goes through its parser, the host's robots cache and caps; remarks on an own host are issuer text", async () => {
  const env = makeEnv("detect");
  const ev = released(env);
  await paste(env, ev, SA_PAGE);
  const f = stub({ [SA_PAGE]: { body: fixture("tst-transcript.html") } });
  const r = await tick(env, f, NOW + MIN);
  assert.deepEqual(f.urls(), [SA_PAGE], "robots.txt from the fresh cache");
  assert.equal(r.paste.results.stored, 1);
  const t = q(env, "SELECT kind, trust, source, title, body FROM earnings_texts WHERE source = 'owner_url'")[0];
  assert.equal(t.title, "Stock Analysis (data source: Quartr)");
  assert.equal(t.trust, "third_party");
  assert.match(t.body, /^Operator: Good afternoon and welcome to the Testco third quarter 2026 earnings call\./);
  assert.equal(q(env, "SELECT hour_count FROM earnings_hosts WHERE host = 'stockanalysis.com'")[0].hour_count, 1, "the hourly cap counts it");
  // A paused host: answered host_paused with no request.
  const p2 = makeEnv("detect");
  p2.DB.db.prepare("UPDATE earnings_hosts SET paused_until = '9999-12-31T00:00:00Z', pause_reason = 'terms_changed'").run();
  await paste(p2, released(p2), SA_PAGE);
  const g = stub({ [SA_PAGE]: { body: fixture("tst-transcript.html") } });
  await tick(p2, g, NOW + MIN);
  assert.deepEqual(g.urls(), []);
  assert.equal(results(p2)[0].value, "host_paused");
  // The www name is the same host: stored as stockanalysis.com, so the pause holds it too.
  const p4 = makeEnv("detect");
  p4.DB.db.prepare("UPDATE earnings_hosts SET paused_until = '9999-12-31T00:00:00Z', pause_reason = 'terms_changed'").run();
  await paste(p4, released(p4), "https://www.stockanalysis.com/stocks/tst/transcripts/1003-q3-2026/");
  assert.equal(actions(p4)[0].url, SA_PAGE);
  const g4 = stub({});
  await tick(p4, g4, NOW + MIN);
  assert.deepEqual(g4.urls(), []);
  assert.equal(results(p4)[0].value, "host_paused");
  // A redirect to a path the cached robots.txt disallows (/e/): robots_disallowed, no request to it.
  const p5 = makeEnv("detect");
  await paste(p5, released(p5), SA_PAGE);
  const g5 = stub({ [SA_PAGE]: { status: 302, headers: { location: "/e/tst-q3" } }, "https://stockanalysis.com/e/tst-q3": { body: fixture("tst-transcript.html") } });
  await tick(p5, g5, NOW + MIN);
  assert.deepEqual(g5.urls(), [SA_PAGE]);
  assert.equal(results(p5)[0].value, "robots_disallowed");
  // A page of another call: header_mismatch.
  const p3 = makeEnv("detect");
  await paste(p3, released(p3), SA_PAGE);
  await tick(p3, stub({ [SA_PAGE]: { body: fixture("tst-transcript.html").replace("(TST)", "(TS9)") } }), NOW + MIN);
  assert.equal(results(p3)[0].value, "header_mismatch");
  // Remarks on the watch's own host: issuer; the same page on another host: third party.
  for (const [url, trust] of [["https://ir.testco.example.com/q3-remarks", "issuer"], [PASTE_URL, "third_party"]]) {
    const e = makeEnv("detect");
    const id = released(e);
    await paste(e, id, url, { kind: "remarks" });
    const host = new URL(url).origin;
    await tick(e, stub({ [`${host}/robots.txt`]: { status: 404 }, [url]: { body: pageHtml() } }), NOW + MIN);
    assert.deepEqual(q(e, "SELECT kind, trust, source FROM earnings_texts WHERE source = 'owner_url'"), [{ kind: "remarks", trust, source: "owner_url" }], url);
    assert.equal(q(e, "SELECT state FROM earnings_events WHERE id = ?", id)[0].state, "transcript_found", "owner remarks are full-source text");
  }
});

test("EAC-2: an event keyed by date needs its release date written; the same text twice is a duplicate; a lock is honoured", async () => {
  const env = makeEnv("detect");
  const ev = released(env, { period_key: "R2026-11-10", period_label: null });
  await paste(env, ev, PASTE_URL);
  await paste(env, ev, `${PASTE_URL}?again=1`);
  const page = pageHtml({ period: "call held on November 10, 2026" });
  const f = stub({ [ROBOTS]: { body: ROBOTS_TEXT }, [PASTE_URL]: { body: page }, [`${PASTE_URL}?again=1`]: { body: page } });
  await tick(env, f, NOW + MIN);
  assert.deepEqual(results(env).map((x) => x.value), ["stored", "duplicate"]);
  assert.equal(q(env, "SELECT COUNT(*) n FROM earnings_texts WHERE source = 'owner_url'")[0].n, 1);
  const e2 = makeEnv("detect");
  const id2 = released(e2, { period_key: "R2026-11-10", period_label: null });
  await paste(e2, id2);
  await tick(e2, stub({ [ROBOTS]: { body: ROBOTS_TEXT }, [PASTE_URL]: { body: pageHtml({ period: "call held on November 12, 2026" }) } }), NOW + MIN);
  assert.equal(results(e2)[0].value, "rejected_period");

  // A lock taken by another tick a moment ago: not fetched here. A lock two minutes old with no answer: "interrupted".
  const e3 = makeEnv("detect");
  const id3 = released(e3);
  const p = await paste(e3, id3);
  insertRow(e3.DB, "earnings_state", { key: `paste_lock:${p.action_id}`, value: iso(NOW + MIN - 30_000) });
  const g = stub({ [ROBOTS]: { body: ROBOTS_TEXT }, [PASTE_URL]: { body: pageHtml() } });
  const r1 = await tick(e3, g, NOW + MIN);
  assert.deepEqual(g.urls(), []);
  assert.equal(results(e3).length, 0);
  assert.equal(r1.paste.changed, false);
  await tick(e3, g, NOW + MIN + 2 * MIN);
  assert.deepEqual(g.urls(), []);
  assert.deepEqual(results(e3).map((x) => x.value), ["interrupted"]);
  assert.equal(q(e3, "SELECT COUNT(*) n FROM earnings_state WHERE key = ?", `paste_lock:${p.action_id}`)[0].n, 0);

  // No time for the page this tick: the lock is dropped, nothing answered, the next tick fetches it once.
  const e4 = makeEnv("detect");
  await paste(e4, released(e4));
  const h = stub({ [ROBOTS]: { body: ROBOTS_TEXT }, [PASTE_URL]: { body: pageHtml() } });
  const short = await tick(e4, h, NOW + MIN, { deadlineMs: 8000 });
  assert.equal(short.paste.waiting, 1);
  assert.deepEqual(h.urls(), []);
  assert.equal(results(e4).length, 0);
  assert.equal(q(e4, "SELECT COUNT(*) n FROM earnings_state WHERE substr(key, 1, 11) = 'paste_lock:'")[0].n, 0);
  await tick(e4, h, NOW + 6 * MIN);
  assert.deepEqual(h.urls(), [ROBOTS, PASTE_URL]);
  assert.deepEqual(results(e4).map((x) => x.value), ["stored"]);

  // A dry run (admin tick) reads only.
  const e5 = makeEnv("detect");
  await paste(e5, released(e5));
  const d = stub({});
  const dry = await tick(e5, d, NOW + MIN, { dry: true });
  assert.equal(dry.paste.due, 1);
  assert.deepEqual(d.urls(), []);
  assert.equal(results(e5).length, 0);
});

// A D1 wrapper: hook(stmt) runs before each statement's run() (statements in a batch: batchHook(list) before the batch).
function hooked(d, { run = null, batch = null } = {}) {
  const wrap = (st) => ({
    sql: st.sql, inner: st,
    bind: (...a) => wrap(st.bind(...a)),
    all: () => st.all(), first: (c) => st.first(c), raw: (...a) => st.raw(...a),
    run: async () => { if (run) await run(st); return st.run(); },
  });
  return { db: d.db, rows: (...a) => d.rows(...a), exec: (s) => d.exec(s), prepare: (sql) => wrap(d.prepare(sql)),
    batch: async (stmts) => { const inner = stmts.map((s) => s.inner ?? s); if (batch) await batch(inner); return d.batch(inner); } };
}

test("EAC-2: two ticks at once: one that read the paste before the other answered it takes no lock and makes no request", async () => {
  const env = makeEnv("detect");
  const ev = released(env);
  await paste(env, ev);
  const routes = { [ROBOTS]: { body: ROBOTS_TEXT }, [PASTE_URL]: { body: pageHtml() } };
  const fa = stub(routes), fb = stub(routes);
  // Tick B has read the paste (no answer, no lock); tick A then takes it, fetches it, answers it and drops its lock;
  // only then does B ask for the lock.
  let ra = null;
  const DB = hooked(env.DB, { run: async (st) => { if (st.sql === PASTE_LOCK_SQL && !ra) ra = await tick(env, fa, NOW + MIN); } });
  const rb = await tick({ ...env, DB }, fb, NOW + MIN);
  assert.deepEqual(ra.paste.results, { stored: 1 });
  assert.deepEqual(fa.urls(), [ROBOTS, PASTE_URL]);
  assert.deepEqual(fb.urls(), [], "the page is requested once in all");
  assert.equal(rb.paste.due, 1);
  assert.equal(rb.paste.fetched, 0);
  assert.deepEqual(rb.paste.results, {});
  assert.deepEqual(results(env).map((x) => x.value), ["stored"]);
  assert.equal(q(env, "SELECT COUNT(*) n FROM earnings_state WHERE substr(key, 1, 11) = 'paste_lock:'")[0].n, 0, "no lock left");
  assert.equal(q(env, "SELECT COUNT(*) n FROM earnings_texts WHERE source = 'owner_url'")[0].n, 1);
});

test("EAC-2: each paste is locked just before its own work: a refused text write answers it 'error' and the next paste is still fetched", async () => {
  const env = makeEnv("detect");
  const ev = released(env);
  const p1 = await paste(env, ev);
  const p2 = await paste(env, ev, `${PASTE_URL}?again=1`);
  const page = pageHtml();
  const f = stub({ [ROBOTS]: { body: ROBOTS_TEXT }, [PASTE_URL]: { body: page }, [`${PASTE_URL}?again=1`]: { body: page } });
  let refused = 0;
  const locksAt = [];
  const DB = hooked(env.DB, {
    run: async (st) => { if (st.sql === PASTE_LOCK_SQL) locksAt.push(f.urls().length); },
    batch: async (list) => { if (!refused && list.some((s) => s.sql === PASTE_TEXT_SQL)) { refused++; throw new Error("D1_ERROR: synthetic refusal"); } },
  });
  const warn = mock.method(console, "warn", () => {});
  let r;
  try { r = await tick({ ...env, DB }, f, NOW + MIN); } finally { warn.mock.restore(); }
  assert.equal(refused, 1);
  assert.deepEqual(locksAt, [0, 2], "the second lock is taken after the first paste's two requests");
  assert.deepEqual(f.urls(), [ROBOTS, PASTE_URL, ROBOTS, `${PASTE_URL}?again=1`]);
  assert.deepEqual(results(env).map((x) => [x.ref_id, x.value]), [[p1.action_id, "error"], [p2.action_id, "stored"]]);
  assert.deepEqual(r.paste.results, { error: 1, stored: 1 });
  assert.equal(q(env, "SELECT COUNT(*) n FROM earnings_state WHERE substr(key, 1, 11) = 'paste_lock:'")[0].n, 0);
});

test("EAC-2: sec.gov pastes: the contact user agent only (none: no_contact, no request), the SEC lease, robots.txt on the host only", async () => {
  const SEC_PAGE = "https://www.sec.gov/Archives/edgar/data/1/000000000126000001/ex992.htm";
  const SEC_ROBOTS = "https://www.sec.gov/robots.txt";
  const routes = { [SEC_ROBOTS]: { body: "User-agent: *\nDisallow: /cgi-bin/\n" }, [SEC_PAGE]: { body: pageHtml() } };
  // No CONTACT_EMAIL: answered no_contact with no request.
  const e1 = makeEnv("detect", { CONTACT_EMAIL: undefined });
  delete e1.CONTACT_EMAIL;
  await paste(e1, released(e1), SEC_PAGE, { kind: "remarks" });
  const f1 = stub(routes);
  await tick(e1, f1, NOW + MIN);
  assert.deepEqual(f1.urls(), []);
  assert.deepEqual(results(e1).map((x) => x.value), ["no_contact"]);
  // An admin SEC refresh holds the lease: the paste waits (no request, no answer), then is fetched with the contact agent.
  const e2 = makeEnv("detect");
  await paste(e2, released(e2), SEC_PAGE, { kind: "remarks" });
  insertRow(e2.DB, "meta", { key: "sec_refresh_until", value: iso(NOW + 2 * MIN) });
  const f2 = stub(routes);
  const w = await tick(e2, f2, NOW + MIN);
  assert.deepEqual(f2.urls(), []);
  assert.equal(w.paste.waiting, 1);
  assert.equal(results(e2).length, 0);
  assert.equal(q(e2, "SELECT COUNT(*) n FROM earnings_state WHERE substr(key, 1, 11) = 'paste_lock:'")[0].n, 0);
  await tick(e2, f2, NOW + 3 * MIN);
  assert.deepEqual(f2.urls(), [SEC_ROBOTS, SEC_PAGE]);
  assert.ok(f2.calls.every((c) => c.ua === "zenith-core ops@example.com"), "the contact agent on both requests");
  assert.deepEqual(results(e2).map((x) => x.value), ["stored"]);
  // robots.txt redirected off sec.gov: not followed (the contact agent never leaves the host): robots_unreadable.
  const e3 = makeEnv("detect");
  await paste(e3, released(e3), SEC_PAGE);
  const f3 = stub({ [SEC_ROBOTS]: { status: 302, headers: { location: "https://other.example.com/robots.txt" } }, "https://other.example.com/robots.txt": { body: "" } });
  await tick(e3, f3, NOW + MIN);
  assert.deepEqual(f3.urls(), [SEC_ROBOTS]);
  assert.deepEqual(results(e3).map((x) => x.value), ["robots_unreadable"]);
});

test("EAC-2: a paste row on an event with no release (filed before the route refused it) is answered not_released with no request", async () => {
  const env = makeEnv("detect");
  const exp = insertRow(env.DB, "earnings_events", rows.event({ watch_id: env.tst, period_key: "N2026-11-20", state: "expected", expected_date: "2026-11-20" }));
  insertRow(env.DB, "earnings_actions", { event_id: exp, action: "paste_url", actor: "app", via: "app", at: iso(NOW), url: PASTE_URL, kind: "transcript" });
  const f = stub({ [ROBOTS]: { body: ROBOTS_TEXT }, [PASTE_URL]: { body: pageHtml() } });
  await tick(env, f, NOW + MIN);
  assert.deepEqual(f.urls(), []);
  assert.deepEqual(results(env).map((x) => x.value), ["not_released"]);
  assert.equal(q(env, "SELECT state FROM earnings_events WHERE id = ?", exp)[0].state, "expected");
});

test("EAC-2: the paste stage writes only earnings_* tables and reads NEWS never", async () => {
  const env = makeEnv("detect");
  const ev = released(env);
  await paste(env, ev);
  const tables = env.DB.rows("SELECT name FROM sqlite_master WHERE type = 'table'").map((r) => r.name).filter((n) => !/^(?:sqlite_|earnings_|_cf_)/.test(n));
  const counts = () => Object.fromEntries(tables.map((t) => [t, env.DB.rows(`SELECT COUNT(*) n FROM "${t}"`)[0].n]));
  const before = counts();
  const news = { prepare() { throw new Error("NEWS touched"); }, batch() { throw new Error("NEWS touched"); } };
  await tick({ ...env, NEWS: news }, stub({ [ROBOTS]: { body: ROBOTS_TEXT }, [PASTE_URL]: { body: pageHtml() } }), NOW + MIN);
  assert.equal(results(env)[0].value, "stored");
  assert.deepEqual(counts(), before);
});

// --- EAC-3 ------------------------------------------------------------------------------------------
test("EAC-3: an accepted paste on a transcript_missing event: transcript_found and a full fire (owner_url) under a new generation", async () => {
  const env = makeEnv("summarize", SECRETS);
  const T = Date.parse(CALL) + 50 * HOUR;
  const ev = released(env, { state: "transcript_missing", poll_next_at: null });
  insertRow(env.DB, "earnings_summaries", rows.summary({ event_id: ev, submitted_at: iso(Date.parse(REL) + 12 * MIN) }));
  insertRow(env.DB, "earnings_fires", rows.fire({ event_id: ev, at: iso(Date.parse(REL) + MIN) }));
  const p = await paste(env, ev, PASTE_URL, { now: T - MIN });
  const f = stub({ [ROBOTS]: { body: ROBOTS_TEXT }, [PASTE_URL]: { body: pageHtml() } });
  const r = await tick(env, f, T);
  assert.equal(r.paste.results.stored, 1);
  assert.equal(q(env, "SELECT state FROM earnings_events WHERE id = ?", ev)[0].state, "transcript_found");
  assert.deepEqual(f.fires().map((c) => c.body), [`{"text":"event=${ev} stage=full"}`]);
  assert.deepEqual(q(env, "SELECT stage, gen, attempt, reason, outcome FROM earnings_fires WHERE event_id = ? ORDER BY id", ev),
    [{ stage: "first_take", gen: 1, attempt: 1, reason: "release", outcome: "sent" }, { stage: "full", gen: 2, attempt: 1, reason: "owner_url", outcome: "sent" }]);
  assert.equal(results(env)[0].ref_id, p.action_id);
  // The claim gives the full stage with the pasted text.
  await frozen(async () => {
    const c = await call(env, "POST", "/v1/earnings/claim", { body: { event_id: ev }, token: ETOKEN });
    assert.equal(c.json.stage, "full");
    assert.ok(c.json.texts.some((t) => t.source === "owner_url" && t.kind === "transcript"));
  }, T + MIN);
});

// --- EAC-4 ------------------------------------------------------------------------------------------
test("EAC-4: regenerate fires the due stage under a new generation each time (owner_regenerate); capped 3 a UTC day", async () => {
  const env = makeEnv("summarize", SECRETS);
  const ev = released(env, { state: "transcript_found", poll_next_at: null });
  const tr = insertRow(env.DB, "earnings_texts", rows.text({ event_id: ev, kind: "transcript", trust: "third_party", source: "stockanalysis", pipeline: null,
    item_id: null, url: SA_PAGE, body: TESTCO_TRANSCRIPT }));
  const relId = q(env, "SELECT id FROM earnings_texts WHERE event_id = ? AND kind = 'release'", ev)[0].id;
  const R = Date.parse(REL);
  insertRow(env.DB, "earnings_summaries", rows.summary({ event_id: ev, submitted_at: iso(R + 12 * MIN), text_ids_json: JSON.stringify([relId]) }));
  insertRow(env.DB, "earnings_summaries", rows.summary({ event_id: ev, version: 2, stage: "full", claim_id: "00000000-0000-4000-8000-0000000000c2",
    submitted_at: iso(R + 40 * MIN), text_ids_json: JSON.stringify([relId, tr]) }));
  insertRow(env.DB, "earnings_fires", rows.fire({ event_id: ev, at: iso(R + MIN) }));
  insertRow(env.DB, "earnings_fires", rows.fire({ event_id: ev, stage: "full", reason: "transcript", at: iso(R + 30 * MIN) }));
  const fires = () => q(env, "SELECT stage, gen, attempt, reason FROM earnings_fires WHERE event_id = ? ORDER BY id", ev).map((x) => [x.stage, x.gen, x.attempt, x.reason]);
  const f = stub({});
  // Nothing due before the owner asks.
  await tick(env, f, R + 50 * MIN);
  assert.equal(f.fires().length, 0);
  const g1 = await frozen(() => act(env, { action: "regenerate", event_id: ev }), R + 55 * MIN);
  assert.deepEqual(g1.json, { action_id: g1.json.action_id, gen: 2 });
  await tick(env, f, R + 56 * MIN);
  assert.deepEqual(fires().slice(2), [["full", 2, 1, "owner_regenerate"]]);
  // The claim route gives the same stage.
  await frozen(async () => {
    const c = await call(env, "POST", "/v1/earnings/claim", { body: { event_id: ev }, token: ETOKEN });
    assert.equal(c.json.stage, "full");
  }, R + 57 * MIN);
  // A summary after it: nothing more due; a second regenerate opens generation 3 (never taken for the first one).
  insertRow(env.DB, "earnings_summaries", rows.summary({ event_id: ev, version: 3, stage: "full", claim_id: "00000000-0000-4000-8000-0000000000c3",
    submitted_at: iso(R + 70 * MIN), text_ids_json: JSON.stringify([relId, tr]) }));
  await tick(env, f, R + 75 * MIN);
  assert.equal(fires().length, 3);
  const g2 = await frozen(() => act(env, { action: "regenerate", event_id: ev }), R + 80 * MIN);
  assert.equal(g2.json.gen, 3);
  await tick(env, f, R + 81 * MIN);
  assert.deepEqual(fires().slice(3), [["full", 3, 1, "owner_regenerate"]]);
  // Third today: allowed; fourth: 429, nothing written.
  assert.equal((await frozen(() => act(env, { action: "regenerate", event_id: ev }), R + 85 * MIN)).status, 200);
  const n = actions(env).length;
  const over = await frozen(() => act(env, { action: "regenerate", event_id: ev }), R + 90 * MIN);
  assert.equal(over.status, 429);
  assert.equal(actions(env).length, n);
  assert.equal(REGENERATES_PER_DAY, 3);
});

test("EAC-4: a regenerate on a first take with no full-source text fires first_take again; the pure rule", async () => {
  const env = makeEnv("summarize", SECRETS);
  const ev = released(env);
  const R = Date.parse(REL);
  insertRow(env.DB, "earnings_summaries", rows.summary({ event_id: ev, submitted_at: iso(R + 12 * MIN) }));
  insertRow(env.DB, "earnings_fires", rows.fire({ event_id: ev, at: iso(R + MIN) }));
  const f = stub({});
  await frozen(() => act(env, { action: "regenerate", event_id: ev }), R + 20 * MIN);
  await tick(env, f, R + 21 * MIN);
  assert.deepEqual(q(env, "SELECT stage, gen, attempt, reason FROM earnings_fires WHERE event_id = ? ORDER BY id", ev).map((x) => [x.stage, x.gen, x.reason]),
    [["first_take", 1, "release"], ["first_take", 2, "owner_regenerate"]]);
  assert.deepEqual(f.fires().map((c) => c.body), [`{"text":"event=${ev} stage=first_take"}`]);
  // Pure: reasons follow the newest owner action after the newest summary.
  const base = { event_id: 1, gen: 3, has_release: 1, has_summary: 1, last_summary_at: "2026-11-10T22:00:00.000Z", full_text_id: 9, full_covered: 1,
    regen_due: 1, regen_at: "2026-11-10T23:00:00.000Z", paste_at: null, fu1_at: null, fu2: 0, ft1_at: null, ft2: 0 };
  assert.deepEqual(fireFor(base, NOW), { stage: "full", gen: 3, attempt: 1, reason: "owner_regenerate" });
  assert.equal(fireReason({ ...base, paste_at: "2026-11-10T23:30:00.000Z" }, "full"), "owner_url");
  assert.equal(fireReason({ ...base, paste_at: "2026-11-10T22:30:00.000Z" }, "full"), "owner_regenerate");
  assert.equal(fireReason({ ...base, regen_due: 0, paste_at: "2026-11-10T21:00:00.000Z" }, "full"), "transcript", "a paste older than the summary");
  assert.equal(fireReason({ ...base, regen_due: 0, last_summary_at: null, paste_at: "2026-11-10T21:00:00.000Z" }, "full"), "owner_url");
  assert.equal(fireFor({ ...base, regen_due: 0 }, NOW), null);
  assert.deepEqual(fireFor({ ...base, full_text_id: null, full_covered: 0 }, NOW), { stage: "first_take", gen: 3, attempt: 1, reason: "owner_regenerate" });
});

// --- EAC-5 ------------------------------------------------------------------------------------------
test("EAC-5: mark_wrong never hides the card: the list still returns it, flagged, with the note in the event view", async () => {
  await frozen(async () => {
    const env = makeEnv("summarize");
    const ev = released(env);
    const s = insertRow(env.DB, "earnings_summaries", rows.summary({ event_id: ev }));
    const before = (await call(env, "GET", "/v1/earnings")).json.events.find((x) => x.event_id === ev);
    assert.equal(before.latest.marked_wrong, false);
    const m = await act(env, { action: "mark_wrong", event_id: ev, summary_id: s, note: "Synthetic note: revenue <b>looks</b> off" });
    assert.equal(m.status, 200);
    const after = (await call(env, "GET", "/v1/earnings")).json.events.find((x) => x.event_id === ev);
    assert.equal(after.latest.marked_wrong, true);
    assert.deepEqual(after.latest.card, before.latest.card, "the card is unchanged");
    assert.equal(after.latest.summary_id, s);
    const v = await call(env, "GET", `/v1/earnings?view=event&e=${ev}`);
    assert.equal(v.json.versions[0].marked_wrong, true);
    assert.deepEqual(v.json.actions.map((a) => [a.action, a.via, a.summary_id, a.note]), [["mark_wrong", "app", s, "Synthetic note: revenue <b>looks</b> off"]]);
    assert.equal(v.json.latest.card.bullets[0].text, "Revenue $16.0M (+42% y/y).");
  });
});

// --- EAC-6 ------------------------------------------------------------------------------------------
test("EAC-6: nearest-rank percentiles", () => {
  assert.equal(nearestRank([], 50), null);
  assert.equal(nearestRank([7], 50), 7);
  assert.equal(nearestRank([7], 90), 7);
  assert.equal(nearestRank([50, 10, 40, 20, 30], 50), 30);
  assert.equal(nearestRank([50, 10, 40, 20, 30], 90), 50);
  assert.equal(nearestRank([1, 2, 3, 4], 50), 2);
  assert.equal(nearestRank([1, 2, 3, 4], 90), 4);
  assert.equal(nearestRank(Array.from({ length: 10 }, (_, i) => i + 1), 90), 9);
  assert.equal(nearestRank(Array.from({ length: 20 }, (_, i) => i + 1), 90), 18);
  assert.equal(nearestRank([3, NaN, 1], 50), 1);
});

test("EAC-6: the tile on fixtures: lags over 30 days by nearest rank, missing, withheld, fires, hosts and the warn rules", async () => {
  const env = makeEnv("summarize");
  const at = (ms) => iso(ms);
  let k = 0;
  const event = (over) => insertRow(env.DB, "earnings_events", rows.event({ watch_id: env.tst, period_key: `T${++k}`, ...over }));
  // release -> first take: 10, 20, 30, 40, 50 minutes (p50 30, p90 50); call -> full: 100, 200, 300 (p50 200, p90 300);
  // call -> transcript: 60, 70, 80, 90 (p50 70, p90 90).
  [10, 20, 30, 40, 50].forEach((m, i) => {
    const rel = NOW - (i + 1) * DAY;
    const call = rel + 30 * MIN;
    event({ state: i < 3 ? "transcript_found" : "released", release_at: at(rel), call_at: at(call), first_take_at: at(rel + m * MIN),
      full_at: i < 3 ? at(call + [100, 200, 300][i] * MIN) : null, transcript_seen_at: i < 4 ? at(call + [60, 70, 80, 90][i] * MIN) : null });
  });
  event({ state: "transcript_missing", release_at: at(NOW - 10 * DAY), call_at: at(NOW - 10 * DAY + 30 * MIN), first_take_at: at(NOW - 10 * DAY + 999 * MIN) });
  // Outside the 30 days: not counted.
  event({ state: "transcript_missing", release_at: at(NOW - 31 * DAY), call_at: at(NOW - 31 * DAY), first_take_at: at(NOW - 31 * DAY + 5000 * MIN), full_at: at(NOW - 30 * DAY) });
  event({ state: "expected", expected_date: "2026-11-20" });
  const e1 = event({ state: "released", release_at: at(NOW - HOUR) });
  insertRow(env.DB, "earnings_summaries", rows.summary({ event_id: e1, submitted_at: at(NOW - DAY), figures_withheld: 2 }));
  insertRow(env.DB, "earnings_summaries", rows.summary({ event_id: e1, version: 2, claim_id: "00000000-0000-4000-8000-0000000000e2", submitted_at: at(NOW - 8 * DAY), figures_withheld: 5 }));
  for (const [outcome, ago, gen] of [["sent", HOUR, 1], ["sent", 2 * HOUR, 2], ["auth", 3 * HOUR, 3], ["rate_limited", 4 * HOUR, 4], ["error", 2 * DAY, 5], ["pending", MIN, 6]]) {
    insertRow(env.DB, "earnings_fires", rows.fire({ event_id: e1, gen, outcome, at: at(NOW - ago) }));
  }
  env.DB.db.prepare("UPDATE earnings_hosts SET paused_until = ?, pause_reason = 'http_429', terms_changed_at = ? WHERE host = 'stockanalysis.com'").run(at(NOW + HOUR), at(NOW - 2 * DAY));
  insertRow(env.DB, "earnings_hosts", rows.host({ host: "www.sec.gov", paused_until: at(NOW - HOUR), pause_reason: "errors", robots_status: null, robots_text: null }));
  const r = await frozen(() => call(env, "GET", "/v1/earnings?view=tile"));
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.json, {
    status: "warn", mode: "summarize", open_events: 4,
    release_to_first_take_min: { p50: 30, p90: 999, n: 6 },
    call_to_full_min: { p50: 200, p90: 300, n: 3 },
    call_to_transcript_min: { p50: 70, p90: 90, n: 4 },
    transcript_missing_30d: 1, withheld_figures_7d: 2,
    fires_24h: { sent: 2, error: 0, auth: 1, rate_limited: 1, no_secret: 0, bad_url: 0 },
    hosts: [{ host: "stockanalysis.com", paused: true, reason: "http_429", terms_changed_at: at(NOW - 2 * DAY) },
      { host: "www.sec.gov", paused: false, reason: null, terms_changed_at: null }],
    given_up_events: [],
  });
  assert.deepEqual(Object.keys(r.json), ["status", "mode", "open_events", "release_to_first_take_min", "call_to_full_min", "call_to_transcript_min",
    "transcript_missing_30d", "withheld_figures_7d", "fires_24h", "hosts", "given_up_events"]);
  // The tile reads in one round trip and never carries a text body.
  const DB = roundTrips(env.DB);
  await frozen(() => call({ ...env, DB }, "GET", "/v1/earnings?view=tile"));
  assert.equal(DB.counter.count, 1);
  assert.doesNotMatch(r.text, /Testco Corp\. release|"body"/);
});

test("EAC-6: warn rules one by one (pure), and an empty tile", () => {
  const now = NOW;
  const clean = tileOf({ mode: "detect", now });
  assert.deepEqual(clean, { status: "ok", mode: "detect", open_events: 0, release_to_first_take_min: { p50: null, p90: null, n: 0 },
    call_to_full_min: { p50: null, p90: null, n: 0 }, call_to_transcript_min: { p50: null, p90: null, n: 0 }, transcript_missing_30d: 0,
    withheld_figures_7d: 0, fires_24h: { sent: 0, error: 0, auth: 0, rate_limited: 0, no_secret: 0, bad_url: 0 }, hosts: [], given_up_events: [] });
  assert.equal(tileOf({ mode: "summarize", now, fires: [{ outcome: "sent", n: 4 }, { outcome: "error", n: 1 }, { outcome: "rate_limited", n: 2 }] }).status, "ok");
  for (const [name, over] of [["auth", { fires: [{ outcome: "auth", n: 1 }] }], ["no_secret", { fires: [{ outcome: "no_secret", n: 1 }] }],
    ["bad_url", { fires: [{ outcome: "bad_url", n: 1 }] }], ["paused", { hosts: [{ host: "stockanalysis.com", paused_until: iso(now + MIN) }] }],
    ["missing", { events: [{ state: "transcript_missing" }] }], ["withheld", { withheld: 1 }],
    ["given_up", { givenUp: [{ id: 7, subject: "TST", period_label: null, has_release: 1, last_summary_at: null }] }]]) {
    assert.equal(tileOf({ mode: "summarize", now, ...over }).status, "warn", name);
  }
  assert.equal(tileOf({ mode: "summarize", now, hosts: [{ host: "stockanalysis.com", paused_until: iso(now - MIN), pause_reason: "http_403" }] }).hosts[0].reason, null);
});
