// Earnings summaries: the cron stage (worker/src/earnings-tick.js) and its wiring in index.js scheduled().
// Synthetic rows only: watches TST (own host testco.example.com) and TS2 (no own host), a made-up EDGAR
// filing folder (CIK 1), example.com pages. Every fetch is a stub; nothing goes to the network.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { hookJsonImports, zenithDb, newsDb, TOKENS } from "./helpers/worker-env.js";
import { insertRow, rows, roundTrips, addItem, addAuxItem, addDocText, filing, edgarIndexHtml, releaseHtml, remarksHtml, TESTCO_RELEASE,
  EARNINGS_TABLES } from "./helpers/earnings-fixtures.js";
import { ownHost, irHostValid, hostOf } from "../worker/src/earnings-net.js";
import { PAGE_UA } from "../worker/src/excerpt.js";

hookJsonImports();
const { earningsTick, EARNINGS_MS } = await import("../worker/src/earnings-tick.js");
const { default: worker } = await import("../worker/src/index.js");

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const REL = "2026-11-10T21:05:00.000Z";          // 16:05 ET
const NOW = Date.parse(REL) + 10 * MIN;
const iso = (ms) => new Date(ms).toISOString();
const SEC_UA = "zenith-core ops@example.com";
const RESULTS_TITLE = "Testco Reports Third Quarter Fiscal 2026 Results";

function newEnv(extra = {}) {
  const env = { DB: zenithDb(), EARNINGS: "detect", CONTACT_EMAIL: "ops@example.com", ...extra };
  insertRow(env.DB, "earnings_state", { key: "cursor_cov", value: "0" });
  insertRow(env.DB, "earnings_state", { key: "cursor_aux", value: "0" });
  env.tst = insertRow(env.DB, "earnings_watch", rows.watch({ source_keys_json: JSON.stringify(["tst", "tst_releases", "tst_nasdaq", "edgar_tst"]) }));
  env.ts2 = insertRow(env.DB, "earnings_watch", rows.watch({ subject: "TS2", display_name: "Testco Two Inc.", ticker: "TS2", cik: "0000000002",
    source_keys_json: JSON.stringify(["ts2", "edgar_ts2"]), aliases_json: JSON.stringify(["Testco Two"]), ir_hosts_json: "[]", transcript_source: null }));
  // These tests cover detection and release texts: the transcript source host is paused, so the probe, poll
  // and terms stages make no request here (earnings-poll.test.js covers them).
  insertRow(env.DB, "earnings_hosts", rows.host({ paused_until: "9999-12-31T00:00:00Z", pause_reason: "test" }));
  return env;
}
// A fetch stub: routes maps a URL to { status, body, headers } (missing: 404); records every call.
function stub(routes = {}) {
  const calls = [];
  const fn = async (url, init = {}) => {
    calls.push({ url: String(url), ua: init.headers?.["user-agent"], redirect: init.redirect, at: Date.now() });
    const r = typeof routes === "function" ? routes(String(url)) : routes[String(url)];
    if (!r) return new Response("not found", { status: 404 });
    if (r.hang) return new Promise(() => {});
    return new Response(r.body ?? "", { status: r.status ?? 200, headers: { "content-type": "text/html; charset=utf-8", ...(r.headers || {}) } });
  };
  fn.calls = calls;
  return fn;
}
const tick = (env, fetchImpl = stub(), now = NOW) => earningsTick(env, { now, fetchImpl });
const q = (env, sql, ...a) => env.DB.rows(sql, ...a);
const cand = (env, id) => q(env, "SELECT * FROM earnings_candidates WHERE id = ?", id)[0];
const events = (env) => q(env, "SELECT * FROM earnings_events ORDER BY id");
const texts = (env) => q(env, "SELECT id, event_id, kind, trust, source, url, body, entity_ok, chars, bytes FROM earnings_texts ORDER BY id");
const secItem = (env, f, over = {}) => addItem(env.DB, { source_key: "edgar_tst", title: "Testco Corp.: 8-K [Items 2.02, 9.01] filed 2026-11-10", url: f.filingUrl,
  nm_first_seen: REL, ingested_at: REL, ...over });
const irItem = (env, url, over = {}) => addItem(env.DB, { source_key: "tst_releases", title: RESULTS_TITLE, url, nm_first_seen: REL, ingested_at: REL, ...over });
// An exhibit text as the doc store keeps it: filing text, "\n\n", exhibit text.
const EXHIBIT_TEXT = `${RESULTS_TITLE}\n${TESTCO_RELEASE}\nTestco will host a conference call at 4:30 p.m. ET today to discuss the results.\n${
  Array.from({ length: 60 }, (_, i) => `Synthetic sentence ${i + 1} about the Testco widget line.`).join("\n")}`;
function secDoc(env, itemId, { exhibit = EXHIBIT_TEXT, cover = "FORM 8-K CURRENT REPORT Item 2.02 Results of Operations and Financial Condition." } = {}) {
  const body = exhibit == null ? cover : `${cover}\n\n${exhibit}`;
  const parts = exhibit == null ? { filing: [0, cover.length] } : { filing: [0, cover.length], exhibit: [cover.length + 2, body.length] };
  return addDocText(env.DB, { itemId, kind: "sec", body, parts });
}
const index = (f, extra = []) => edgarIndexHtml(f, [{ type: "8-K", description: "Current report", file: "tst-8k.htm" },
  { type: "EX-99.1", description: "Press release", file: "ex991.htm" }, ...extra]);

// --- off -----------------------------------------------------------------------------------------
test("ET-1 / ET-2: off (unset, empty, off, garbage) makes no statement, no fetch and returns { ran: false }", async () => {
  for (const v of [undefined, "", "off", "OFF", "on", "yes", "detected"]) {
    const seen = [];
    const db = { prepare: (s) => { seen.push(s); throw new Error("no statement expected"); }, batch: () => { seen.push("batch"); throw new Error("no batch expected"); } };
    const f = stub();
    assert.deepEqual(await earningsTick({ DB: db, EARNINGS: v }, { now: NOW, fetchImpl: f }), { ran: false }, String(v));
    assert.deepEqual(seen, []);
    assert.equal(f.calls.length, 0);
  }
});

// --- round trips ---------------------------------------------------------------------------------
test("ET-3 / ET-10: a first run takes 8 round trips (cursors from the state read), an idle tick 7", async () => {
  const raw = zenithDb();
  for (let i = 0; i < 3; i++) addItem(raw, { source_key: "syn_other" });
  const DB = roundTrips(raw);
  const env = { DB, EARNINGS: "detect" };
  const first = await tick(env);
  assert.equal(DB.counter.count, 8, DB.counter.log.join("\n"));
  assert.equal(first.changed, false);
  assert.equal(DB.counter.log.filter((s) => /MAX\(id\)/.test(s)).length, 1, "MAX(id) only inside the state read");
  assert.deepEqual(raw.rows("SELECT key, value FROM earnings_state ORDER BY key").map((r) => ({ ...r })), [{ key: "cursor_aux", value: "0" }, { key: "cursor_cov", value: "3" }]);
  assert.equal(raw.rows("SELECT COUNT(*) n FROM earnings_candidates")[0].n, 0, "old rows are not backfilled");
  DB.counter.count = 0; DB.counter.log.length = 0;
  const idle = await tick(env);
  assert.equal(DB.counter.count, 7, DB.counter.log.join("\n"));
  assert.equal(idle.changed, false);
  assert.ok(idle.ran && idle.mode === "detect");
});

test("ET-11: the outer timer of an idle tick is cleared before the tick returns", async () => {
  const set = mock.method(globalThis, "setTimeout");
  const clear = mock.method(globalThis, "clearTimeout");
  try {
    await tick(newEnv());
    const outer = set.mock.calls.filter((c) => c.arguments[1] === EARNINGS_MS + 1000).map((c) => c.result);
    assert.equal(outer.length, 1);
    assert.ok(clear.mock.calls.some((c) => c.arguments[0] === outer[0]), "cleared");
  } finally { set.mock.restore(); clear.mock.restore(); }
});

// --- doc store and EDGAR -------------------------------------------------------------------------
test("ET-4: an 8-K 2.02 with an untruncated doc-store row: one released event, the exhibit slice only, the exhibit URL, call time parsed", async () => {
  const env = newEnv();
  const f = filing(4);
  const id = secItem(env, f);
  secDoc(env, id);
  const fetchImpl = stub({ [f.indexUrl]: { body: index(f, [{ type: "EX-99.2", description: "Investor presentation", file: "ex992.htm" }]) } });
  const r = await tick(env, fetchImpl);
  assert.equal(r.changed, true);
  assert.deepEqual(fetchImpl.calls.map((c) => c.url), [f.indexUrl], "the index only: the body is not re-read, a non-remarks exhibit is not fetched");
  assert.equal(fetchImpl.calls[0].ua, SEC_UA);
  const [ev] = events(env);
  assert.equal(events(env).length, 1);
  assert.equal(ev.state, "released");
  assert.equal(ev.period_key, "FY2026Q3");
  assert.equal(ev.release_at, REL);
  assert.equal(ev.release_src, "sec");
  assert.equal(ev.call_at, "2026-11-10T21:30:00.000Z");
  assert.equal(ev.call_at_source, "release");
  assert.equal(ev.poll_next_at, "2026-11-10T22:00:00.000Z");
  const [t] = texts(env);
  assert.equal(texts(env).length, 1);
  assert.equal(t.source, "doc_store");
  assert.equal(t.body, EXHIBIT_TEXT, "the exhibit slice, no cover page");
  assert.equal(t.url, `${f.folder}ex991.htm`);
  assert.equal(t.entity_ok, 1);
  assert.equal(cand(env, 1).status, "attached");
  assert.equal(cand(env, 1).event_id, ev.id);
  assert.equal(q(env, "SELECT COUNT(*) n FROM earnings_event_items WHERE event_id = ? AND role = 'release'", ev.id)[0].n, 1);

  // A sec doc row with no exhibit part: the EDGAR path (index, then the exhibit).
  const env2 = newEnv();
  const f2 = filing(41);
  secDoc(env2, secItem(env2, f2), { exhibit: null });
  const f2Impl = stub({ [f2.indexUrl]: { body: index(f2) }, [`${f2.folder}ex991.htm`]: { body: releaseHtml() } });
  await tick(env2, f2Impl);
  assert.deepEqual(f2Impl.calls.map((c) => c.url), [f2.indexUrl, `${f2.folder}ex991.htm`]);
  assert.equal(texts(env2)[0].source, "edgar");
});

test("ET-5: the EDGAR path: index then exhibit with the sec UA and pacing; no contact address; SEC lease; the per-tick budget", async () => {
  const env = newEnv();
  const f = filing(5);
  secItem(env, f);
  const routes = { [f.indexUrl]: { body: index(f) }, [`${f.folder}ex991.htm`]: { body: releaseHtml() } };
  const fetchImpl = stub(routes);
  await tick(env, fetchImpl);
  assert.deepEqual(fetchImpl.calls.map((c) => c.url), [f.indexUrl, `${f.folder}ex991.htm`]);
  assert.ok(fetchImpl.calls.every((c) => c.ua === SEC_UA && c.redirect === "manual"));
  assert.ok(fetchImpl.calls[1].at - fetchImpl.calls[0].at >= 140, "sec.gov requests are paced");
  const [t] = texts(env);
  assert.equal(t.source, "edgar");
  assert.equal(t.url, `${f.folder}ex991.htm`);
  assert.ok(t.body.includes("Revenue was $16.0 million") && !t.body.includes("SCRIPT_MARKER"));
  assert.equal(events(env)[0].call_at, "2026-11-10T21:30:00.000Z");

  // No contact address: no request, retried later without spending a try.
  const env2 = newEnv({ CONTACT_EMAIL: undefined });
  const f2 = filing(51);
  secItem(env2, f2);
  const none = stub(routes);
  await tick(env2, none);
  assert.equal(none.calls.length, 0);
  assert.equal(cand(env2, 1).status, "pending");
  assert.equal(cand(env2, 1).last_status, "no_contact");
  assert.equal(cand(env2, 1).next_at, iso(NOW + 5 * MIN));
  env2.CONTACT_EMAIL = "ops@example.com";
  const later = stub({ [f2.indexUrl]: { body: index(f2) }, [`${f2.folder}ex991.htm`]: { body: releaseHtml() } });
  await tick(env2, later, NOW + 6 * MIN);
  assert.equal(later.calls.length, 2);
  assert.equal(cand(env2, 1).status, "attached");

  // An admin refresh holds the SEC lease (checked with the ISO now): no sec.gov request this tick.
  const env3 = newEnv();
  const f3 = filing(52);
  secItem(env3, f3);
  insertRow(env3.DB, "meta", { key: "sec_refresh_until", value: iso(NOW + MIN) });
  const held = stub(routes);
  await tick(env3, held);
  assert.equal(held.calls.length, 0);
  assert.equal(cand(env3, 1).status, "pending");
  assert.equal(cand(env3, 1).tries, 0);
});

test("ET-5: sec.gov budget: 8 requests a tick, a candidate starts only with 4 left; remarks are fetched with their release", async () => {
  const env = newEnv();
  const routes = {};
  const fs = [61, 62, 63].map((n) => filing(n));
  fs.forEach((f, i) => {
    secItem(env, f, { nm_first_seen: iso(Date.parse(REL) + i * MIN) });
    routes[f.indexUrl] = { body: index(f, [{ type: "EX-99.2", description: "Prepared remarks", file: "ex992.htm" },
      { type: "EX-99.3", description: "Shareholder letter", file: "ex993.htm" }, { type: "EX-99.4", description: "Prepared remarks", file: "ex994.htm" }]) };
    routes[`${f.folder}ex991.htm`] = { body: releaseHtml() };
    routes[`${f.folder}ex992.htm`] = { body: remarksHtml(`Prepared remarks ${f.acc} of the Testco call.`) };
    routes[`${f.folder}ex993.htm`] = { body: remarksHtml(`Shareholder letter ${f.acc} from Testco.`) };
    routes[`${f.folder}ex994.htm`] = { body: remarksHtml("never read") };
  });
  const fetchImpl = stub(routes);
  await tick(env, fetchImpl, NOW + 5 * MIN);
  assert.equal(fetchImpl.calls.length, 8);
  assert.ok(!fetchImpl.calls.some((c) => c.url.endsWith("ex994.htm")), "at most two remarks exhibits");
  const [a, b, c] = [1, 2, 3].map((id) => cand(env, id));
  assert.equal(a.status, "attached");
  assert.equal(b.status, "attached");
  assert.equal(c.status, "pending", "the third waits for the next tick");
  assert.equal(c.tries, 0);
  assert.equal(c.next_at, iso(NOW + 5 * MIN), "next_at unchanged");
  assert.equal(c.updated_at, c.created_at, "untouched");
  const remarks = texts(env).filter((t) => t.kind === "remarks");
  assert.equal(remarks.length, 4, "both remarks of each attached candidate, nothing left behind");
  assert.ok(remarks.every((t) => t.source === "edgar"));
  const next = stub(routes);
  await tick(env, next, NOW + 10 * MIN);
  assert.equal(next.calls.length, 4);
  assert.equal(cand(env, 3).status, "attached");
});

test("sec.gov budget: a candidate does not start with fewer than 4 requests left, even when the one before it used fewer", async () => {
  const env = newEnv();
  const routes = {};
  const fs = [64, 65, 66].map((n) => filing(n));
  fs.forEach((f, i) => {
    secItem(env, f, { nm_first_seen: iso(Date.parse(REL) + i * MIN) });
    // The first has no remarks rows (index + exhibit = 2 requests); the others have two remarks rows (4).
    routes[f.indexUrl] = { body: i === 0 ? index(f) : index(f, [{ type: "EX-99.2", description: "Prepared remarks", file: "ex992.htm" },
      { type: "EX-99.3", description: "Shareholder letter", file: "ex993.htm" }]) };
    routes[`${f.folder}ex991.htm`] = { body: releaseHtml() };
    routes[`${f.folder}ex992.htm`] = { body: remarksHtml(`Prepared remarks ${f.acc} of the Testco call.`) };
    routes[`${f.folder}ex993.htm`] = { body: remarksHtml(`Shareholder letter ${f.acc} from Testco.`) };
  });
  const fetchImpl = stub(routes);
  await tick(env, fetchImpl, NOW + 5 * MIN);
  assert.equal(fetchImpl.calls.length, 6, "2 + 4; the third is not started with 2 left");
  assert.equal(cand(env, 1).status, "attached");
  assert.equal(cand(env, 2).status, "attached");
  const c = cand(env, 3);
  assert.equal(c.status, "pending");
  assert.equal(c.tries, 0);
  assert.equal(c.next_at, iso(NOW + 5 * MIN), "next_at unchanged");
  assert.equal(c.updated_at, c.created_at, "untouched");
  const next = stub(routes);
  await tick(env, next, NOW + 10 * MIN);
  assert.equal(next.calls.length, 4);
  assert.equal(cand(env, 3).status, "attached");
  assert.equal(texts(env).filter((t) => t.kind === "remarks").length, 4, "every remarks exhibit kept with its release");
});

test("ED-7 (tick): an EX-99.3 with no description costs one sec.gov request and is kept only when it opens as remarks", async () => {
  for (const [lead, kept] of [["Prepared remarks for the Testco third quarter call.", 1], ["Consent of the synthetic auditors of Testco.", 0]]) {
    const env = newEnv();
    const f = filing(kept ? 71 : 72);
    secItem(env, f);
    const fetchImpl = stub({ [f.indexUrl]: { body: index(f, [{ type: "EX-99.2", description: "Investor presentation", file: "ex992.htm" },
      { type: "EX-99.3", description: "", file: "ex993.htm" }]) }, [`${f.folder}ex991.htm`]: { body: releaseHtml() }, [`${f.folder}ex993.htm`]: { body: remarksHtml(lead) } });
    await tick(env, fetchImpl);
    assert.deepEqual(fetchImpl.calls.map((c) => c.url.split("/").pop()), [`${f.acc}-index.htm`, "ex991.htm", "ex993.htm"]);
    assert.equal(texts(env).filter((t) => t.kind === "remarks").length, kept, lead);
    assert.equal(cand(env, 1).status, "attached");
  }
});

test("remarks of a watch with no transcript source that name the company are full-source text: the event goes straight to transcript_found", async () => {
  // remarksHtml() names "Testco" only: it passes the company check for TST and fails it for TS2 ("Testco Two").
  const named = remarksHtml("Prepared remarks of the Testco Two fourth quarter 2025 earnings call.");
  for (const [i, [watch, remarks, entity, state]] of [["ts2", named, 1, "transcript_found"], ["ts2", remarksHtml(), 0, "released"],
    ["tst", remarksHtml(), 1, "released"]].entries()) {
    const env = newEnv();
    const f = filing(81 + i);
    addItem(env.DB, { source_key: `edgar_${watch}`, ticker: watch.toUpperCase(), title: "Testco Two Inc.: 8-K [Items 2.02, 9.01] filed 2026-11-10", url: f.filingUrl,
      nm_first_seen: REL, ingested_at: REL });
    const fetchImpl = stub({ [f.indexUrl]: { body: index(f, [{ type: "EX-99.2", description: "Prepared remarks", file: "ex992.htm" }]) },
      [`${f.folder}ex991.htm`]: { body: releaseHtml({ headline: "Testco Two Reports Fourth Quarter 2025 Results" }) }, [`${f.folder}ex992.htm`]: { body: remarks } });
    await tick(env, fetchImpl);
    const [ev] = events(env);
    const label = `${watch} remarks entity_ok ${entity}`;
    assert.deepEqual(texts(env).map((t) => [t.kind, t.entity_ok]), [["release", 1], ["remarks", entity]], label);
    // Remarks that fail the company check are stored (first-take context) but never make the event transcript_found.
    assert.equal(ev.state, state, label);
    assert.equal(ev.transcript_seen_at != null, state === "transcript_found", label);
    assert.equal(ev.poll_next_at == null, watch === "ts2", "a watch with no source never polls; one with a source keeps polling");
  }
});

// --- IR copies, notices, 6-K and periodic reports --------------------------------------------------
test("ET-6: the IR copy of the same release 20 minutes later attaches to the same event and adds a second release text", async () => {
  const env = newEnv();
  const f = filing(6);
  secItem(env, f);
  await tick(env, stub({ [f.indexUrl]: { body: index(f) }, [`${f.folder}ex991.htm`]: { body: releaseHtml() } }));
  const url = "https://ir.testco.example.com/news/q3-2026";
  irItem(env, url, { nm_first_seen: iso(Date.parse(REL) + 20 * MIN) });
  const fetchImpl = stub({ [url]: { body: releaseHtml({ extra: "<p>The IR page copy.</p>" }) } });
  await tick(env, fetchImpl, NOW + 30 * MIN);
  assert.deepEqual(fetchImpl.calls.map((c) => [c.url, c.ua]), [[url, PAGE_UA]]);
  assert.equal(events(env).length, 1);
  assert.equal(events(env)[0].release_at, REL, "release_at is not re-set");
  assert.equal(events(env)[0].release_src, "sec");
  const rel = texts(env).filter((t) => t.kind === "release");
  assert.deepEqual(rel.map((t) => t.source), ["edgar", "ir"]);
  assert.equal(rel[1].url, url);
  assert.equal(q(env, "SELECT COUNT(*) n FROM earnings_event_items")[0].n, 2);
});

test("ET-7: a notice with no period words makes an expected event; the release two days earlier promotes it in place", async () => {
  const env = newEnv();
  addItem(env.DB, { source_key: "tst_releases", title: "Testco to Host Synthetic Earnings Call: Thursday, November 12, 2026, 4:30 p.m. ET",
    url: "https://testco.example.com/news/notice", published: "2026-11-01T12:00:00.000Z", nm_first_seen: "2026-11-01T12:05:00.000Z" });
  const r1 = await tick(env, stub(), Date.parse("2026-11-01T12:10:00.000Z"));
  assert.equal(r1.changed, true);
  let [ev] = events(env);
  assert.equal(ev.state, "expected");
  assert.equal(ev.period_key, "N2026-11-12");
  assert.equal(ev.expected_date, "2026-11-12");
  assert.equal(ev.call_at, "2026-11-12T21:30:00.000Z");
  assert.equal(ev.call_at_source, "notice");
  assert.equal(cand(env, 1).role, "notice");
  assert.equal(cand(env, 1).status, "attached");
  const url = "https://testco.example.com/news/q3-2026";
  irItem(env, url);
  await tick(env, stub({ [url]: { body: releaseHtml({ call: "Testco will discuss the results on a conference call." }) } }));
  assert.equal(events(env).length, 1, "no second event");
  [ev] = events(env);
  assert.equal(ev.state, "released");
  assert.equal(ev.period_key, "N2026-11-12", "the key is kept");
  assert.equal(ev.period_label, "Third Quarter Fiscal 2026");
  assert.equal(ev.release_at, REL);
  assert.equal(ev.call_at, "2026-11-12T21:30:00.000Z", "the notice's stated time beats an assumed one");
  assert.equal(ev.call_at_source, "notice");
});

test("ET-8 / ET-8b: a 6-K is a release only when its release exhibit opens as results (never judged on the cover page)", async () => {
  const sixK = { title: "Testco Holdings Ltd: 6-K filed 2026-11-10" };
  // EDGAR: the EX-99.1 is not results.
  const env = newEnv();
  const f = filing(8);
  secItem(env, f, sixK);
  assert.equal((await tick(env, stub({ [f.indexUrl]: { body: index(f) },
    [`${f.folder}ex991.htm`]: { body: releaseHtml({ headline: "Testco Announces Changes to Its Synthetic Board" }).replace(/Testco Corp\. today reported results/, "Testco Corp. today named") } }))).changed, true);
  assert.equal(cand(env, 1).status, "not_results");
  assert.equal(events(env).length, 0);
  // Doc store: cover page first (no results words), then a results exhibit: confirmed from the exhibit slice.
  const cover = "FORM 6-K REPORT OF FOREIGN PRIVATE ISSUER Commission File Number 001-00000. Indicate by check mark whether the registrant files annual reports.";
  const env2 = newEnv();
  const f2 = filing(81);
  secDoc(env2, secItem(env2, f2, sixK), { cover });
  await tick(env2, stub({ [f2.indexUrl]: { body: index(f2) } }));
  assert.equal(cand(env2, 1).status, "attached");
  assert.ok(!texts(env2)[0].body.includes("FORM 6-K"));
  // Doc store with a non-results exhibit slice.
  const env3 = newEnv();
  const f3 = filing(82);
  secDoc(env3, secItem(env3, f3, sixK), { cover, exhibit: `Testco Announces Changes to Its Synthetic Board\n${"Synthetic board sentence. ".repeat(100)}` });
  await tick(env3, stub({ [f3.indexUrl]: { body: index(f3) } }));
  assert.equal(cand(env3, 1).status, "not_results");
});

// --- Half years, nine months and the wider wording ---------------------------------------------------
const HALF_TITLE = "Testco Reports First Half 2026 Results";
const halfHtml = (headline = HALF_TITLE) => releaseHtml({ headline }).replaceAll("third quarter of fiscal 2026", "first half of 2026").replaceAll("third quarter of fiscal 2025", "first half of 2025");

test("a half-year release fills the event its notice made, and its label says which half", async () => {
  const env = newEnv();
  addItem(env.DB, { source_key: "tst_releases", title: "Testco to Report First Half 2026 Results on November 10, 2026", url: "https://testco.example.com/news/notice",
    published: "2026-11-09T12:00:00.000Z", nm_first_seen: "2026-11-09T12:05:00.000Z" });
  await tick(env, stub(), Date.parse("2026-11-09T12:10:00.000Z"));
  assert.deepEqual(events(env).map((e) => [e.state, e.period_key, e.period_label]), [["expected", "N2026-11-10", "First half 2026"]]);
  const url = "https://testco.example.com/news/h1-2026";
  irItem(env, url, { title: "Testco Reports H1 2026 Revenue of $16.0 Million", published: REL });
  await tick(env, stub({ [url]: { body: halfHtml() } }));
  assert.deepEqual(events(env).map((e) => [e.state, e.period_key, e.period_label, e.release_at]), [["released", "N2026-11-10", "First half 2026", REL]]);
});

test("one report is one event, whether a copy names the half year or the quarter, and days apart", async () => {
  const url = "https://testco.example.com/news/h1-2026", later = "2026-11-16T21:05:00.000Z";
  const sixK = { title: "Testco Holdings Ltd: 6-K filed 2026-11-16", nm_first_seen: later, ingested_at: later };
  for (const headline of [HALF_TITLE, "Testco Reports Second Quarter 2026 Results"]) {
    const env = newEnv();
    irItem(env, url, { title: "Testco Reports H1 2026 Revenue of $16.0 Million", published: REL });
    await tick(env, stub({ [url]: { body: halfHtml() } }));
    assert.deepEqual(events(env).map((e) => [e.period_key, e.period_label]), [["R2026-11-10", "First half 2026"]]);
    const f = filing(83);
    secItem(env, f, sixK);
    await tick(env, stub({ [f.indexUrl]: { body: index(f) }, [`${f.folder}ex991.htm`]: { body: halfHtml(headline).replaceAll("first half of 2026", headline === HALF_TITLE ? "first half of 2026" : "second quarter of 2026") } }), Date.parse(later) + MIN);
    assert.equal(cand(env, 2).status, "attached", headline);
    assert.equal(events(env).length, 1, headline);
  }
  // The other way round: the quarter first.
  const env = newEnv();
  irItem(env, url, { title: "Testco Reports Second Quarter 2026 Results" });
  await tick(env, stub({ [url]: { body: halfHtml("Testco Reports Second Quarter 2026 Results") } }));
  const again = "https://testco.example.com/news/interim-2026";
  irItem(env, again, { title: "Testco Publishes 2026 Interim Results", published: later, nm_first_seen: later, ingested_at: later });
  await tick(env, stub({ [again]: { body: halfHtml("Testco Publishes 2026 Interim Results") } }), Date.parse(later) + MIN);
  assert.equal(cand(env, 2).status, "attached");
  assert.deepEqual(events(env).map((e) => e.period_key), ["FY2026Q2"]);
});

test("a 6-K with interim statements is a release only when none came since those months ended; an old 6-K in other words is none", async () => {
  const head = "Testco Holdings Ltd Unaudited Interim Condensed Consolidated Financial Statements as of June 30, 2026 and for the six months ended June 30, 2026";
  const run = async (env, f, at, title) => {
    secItem(env, f, { title, nm_first_seen: at, ingested_at: at });
    await tick(env, stub({ [f.indexUrl]: { body: index(f) }, [`${f.folder}ex991.htm`]: { body: halfHtml(head) } }), Date.parse(at) + MIN);
    return q(env, "SELECT * FROM earnings_candidates ORDER BY id DESC LIMIT 1")[0];
  };
  const alone = newEnv();
  assert.equal((await run(alone, filing(84), REL, "Testco Holdings Ltd: 6-K filed 2026-11-10")).status, "attached");
  assert.deepEqual(events(alone).map((e) => [e.period_key, e.period_label]), [["R2026-11-10", "First half 2026"]]);
  const after = newEnv();
  const url = "https://testco.example.com/news/results";
  irItem(after, url, { title: "Testco Announces Financial Results", published: REL });
  await tick(after, stub({ [url]: { body: releaseHtml({ headline: "Testco Announces Financial Results" }) } }));
  const c = await run(after, filing(85), "2026-12-15T21:05:00.000Z", "Testco Holdings Ltd: 6-K filed 2026-12-15");
  assert.deepEqual([c.status, c.last_status], ["not_results", "release_seen"]);
  assert.equal(events(after).length, 1);
  const old = newEnv();
  const o = await run(old, filing(86), REL, "Testco Holdings Ltd: 6-K filed 2026-08-20");
  assert.deepEqual([o.status, o.last_status, events(old).length], ["not_results", "too_old", 0]);
});

// A 6-K with this release exhibit on the day "at", read by one tick -> its candidate.
const HALF_TEXT = "Testco today announced its unaudited results for the six months ended June 30, 2026.";
async function sixK(env, n, at, headHtml, text = HALF_TEXT) {
  const f = filing(n);
  secItem(env, f, { title: `Testco Holdings Ltd: 6-K filed ${at.slice(0, 10)}`, nm_first_seen: at, ingested_at: at });
  const body = `<html><body>${headHtml}<p>${text}</p>${Array.from({ length: 40 }, (_, i) => `<p>Synthetic paragraph ${i} about Testco widgets.</p>`).join("")}</body></html>`;
  await tick(env, stub({ [f.indexUrl]: { body: index(f) }, [`${f.folder}ex991.htm`]: { body } }), Date.parse(at) + MIN);
  return q(env, "SELECT * FROM earnings_candidates ORDER BY id DESC LIMIT 1")[0];
}
// A title of the company's own site, read by one tick.
async function ownTitle(env, title, at, text = "Testco text.") {
  const url = `https://testco.example.com/news/${at.slice(0, 10)}`;
  irItem(env, url, { title, published: at, nm_first_seen: at, ingested_at: at });
  await tick(env, stub({ [url]: { body: `<html><body><h1>${title}</h1><p>${text}</p>${"<p>Synthetic paragraph about Testco widgets.</p>".repeat(40)}</body></html>` } }), Date.parse(at) + MIN);
}
const eventList = (env) => events(env).map((e) => [e.period_key, e.period_label, e.state === "expected" ? "expected" : String(e.release_at).slice(0, 10)]);

test("a 6-K whose headline breaks before the period, or names last year first, makes its own event, not last year's", async () => {
  const at = "2026-09-21T21:05:00.000Z", want = [["FY2025Q4", "full year 2025", "2026-04-15"], ["R2026-09-21", "First half 2026", "2026-09-21"]];
  const cases = [["<p>Testco Announces Unaudited Financial Results</p><p>for the Six Months Ended June 30, 2026</p>", `${HALF_TEXT} Revenue passed that of full year 2025.`],
    ["<p>Testco Reports Financial Results</p><p>for the First Half of 2026</p>", "For the third quarter of 2026 Testco expects growth."],
    ...["2025 AND 2026", "2026 AND 2025"].map((y) => [`<p>Testco</p><p>UNAUDITED INTERIM CONDENSED CONSOLIDATED FINANCIAL STATEMENTS</p><p>FOR THE SIX MONTHS ENDED JUNE 30, ${y}</p>`, HALF_TEXT])];
  for (const [i, [head, text]] of cases.entries()) {
    const env = newEnv();
    insertRow(env.DB, "earnings_events", rows.event({ watch_id: env.tst, period_key: "FY2025Q4", period_label: "full year 2025", state: "transcript_found", release_at: "2026-04-15T12:00:00.000Z" }));
    assert.equal((await sixK(env, 90 + i, at, head, text)).status, "attached", head);
    assert.deepEqual(eventList(env), want, head);
  }
  // The full year, led by its revenue.
  const env = newEnv();
  assert.equal((await sixK(env, 95, "2027-03-02T21:05:00.000Z", "<p>Testco Full Year 2026 Revenue Up 42% to US$16.0 Million</p>", "Outlook for the first quarter of 2027.")).status, "attached");
  assert.deepEqual(eventList(env), [["FY2026Q4", "Full Year 2026", "2027-03-02"]]);
});

test("a 6-K that only speaks of statements to come makes no event, and the report later makes its own", async () => {
  const at = "2026-08-10T21:05:00.000Z", statements = "the unaudited interim condensed consolidated financial statements of the company for the six months ended June 30, 2026";
  const env = newEnv();
  let n = 96;
  for (const [head, text] of [["NOTICE OF BOARD MEETING", `A meeting of the board will be held on August 27, 2026 to consider and approve ${statements}.`],
    ["Testco to Report First Half 2026 Results on August 27, 2026", `Testco will publish ${statements} on August 27, 2026.`],
    ["Testco Announces Pricing of Public Offering", `Details are in the prospectus, which includes ${statements}.`],
    ["Testco Issues 2027 Earnings Guidance", "Testco today gave its guidance."]]) {
    const c = await sixK(env, n++, at, `<h1>${head}</h1>`, text);
    assert.deepEqual([c.status, c.last_status], ["not_results", "not_results_6k"], head);
  }
  assert.equal(events(env).length, 0);
  await ownTitle(env, HALF_TITLE, "2026-08-27T12:00:00.000Z");
  assert.deepEqual(eventList(env), [["R2026-08-27", "First half 2026", "2026-08-27"]]);
});

test("nine months and a quarterly title do not take the full year's event", async () => {
  for (const [title, at, text, key, label] of [["Testco Reports 9M 2026 Results", "2026-11-10T12:00:00.000Z", "Testco text.", "R2026-11-10", "Nine months 2026"],
    ["Testco Announces Record Quarterly 2026 Results", "2026-08-10T12:00:00.000Z", "Results for the second quarter 2026.", "FY2026Q2", "second quarter 2026"]]) {
    const env = newEnv();
    await ownTitle(env, title, at, text);
    await ownTitle(env, "Testco Reports Full Year 2026 Results", "2027-02-20T12:00:00.000Z");
    assert.deepEqual(eventList(env), [[key, label, at.slice(0, 10)], ["FY2026Q4", "Full Year 2026", "2027-02-20"]], title);
  }
  // A title without a period: what the text reports, not its outlook.
  const env = newEnv();
  await ownTitle(env, "Testco Announces Financial Results", "2026-08-20T12:00:00.000Z", "Testco today reported results for the first half of 2026. It expects growth in the fourth quarter of 2026.");
  assert.deepEqual(eventList(env), [["R2026-08-20", "First half 2026", "2026-08-20"]]);
});

test("a notice's label comes from its words about the results, and a moved date is the new day", async () => {
  const run = async (notice, noticeAt, release, releaseAt) => { const env = newEnv(); await ownTitle(env, notice, noticeAt); await ownTitle(env, release, releaseAt); return eventList(env); };
  assert.deepEqual(await run("Testco Interim CEO to Host Earnings Call on November 5, 2026", "2026-11-01T12:00:00.000Z", "Testco Reports Third Quarter 2026 Results", "2026-11-05T12:00:00.000Z"),
    [["N2026-11-05", "Third Quarter 2026", "2026-11-05"]]);
  assert.deepEqual(await run("Testco to Report Second Half Results on March 10, 2027", "2027-03-01T12:00:00.000Z", "Testco Reports Second Half 2026 Results", "2027-03-10T12:00:00.000Z"),
    [["N2027-03-10", "Second half 2026", "2027-03-10"]]);
  const env = newEnv();
  await ownTitle(env, "Testco to Report Second Quarter 2026 Results on August 12, 2026", "2026-08-01T12:00:00.000Z");
  await ownTitle(env, "Testco Changes Date of Second Quarter 2026 Earnings Release from August 12 to August 20, 2026", "2026-08-05T12:00:00.000Z");
  assert.deepEqual(events(env).map((e) => [e.period_key, e.expected_date]), [["FY2026Q2", "2026-08-20"]]);
});

test("reminders, preliminary figures, one month and a delay leave the event to the real release", async () => {
  for (const [title, at] of [["Reminder: Testco Announces Third Quarter 2026 Results", "2026-11-09T12:00:00.000Z"], ["Testco Reports Third Quarter 2026 Revenue of $16 Million (Preliminary)", "2026-10-10T12:00:00.000Z"],
    ["Testco Provides Third Quarter 2026 Earnings Guidance", "2026-11-08T12:00:00.000Z"], ["Testco Announces October 2026 Financial Results", "2026-11-07T12:00:00.000Z"],
    ["Testco Announces Delay in Reporting Third-Quarter 2026 Results", "2026-11-06T12:00:00.000Z"]]) {
    const env = newEnv();
    insertRow(env.DB, "earnings_events", rows.event({ watch_id: env.tst, period_key: "N2026-11-10", period_label: null, state: "expected", release_at: null, expected_date: "2026-11-10" }));
    await ownTitle(env, title, at);
    assert.deepEqual(eventList(env), [["N2026-11-10", null, "expected"]], title);
    await ownTitle(env, "Testco Reports Third Quarter 2026 Results", "2026-11-10T12:00:00.000Z");
    assert.deepEqual(eventList(env), [["N2026-11-10", "Third Quarter 2026", "2026-11-10"]], title);
  }
});

test("a source that lists years of old titles adds no release by the wider wording, on either pipeline", async () => {
  const env = newEnv();
  insertRow(env.DB, "earnings_watch", rows.watch({ pipeline: "aux", subject: "syn_aux", display_name: "Synthco Aux", ticker: null, cik: null, source_keys_json: JSON.stringify(["syn_aux"]),
    aliases_json: "[]", ir_hosts_json: JSON.stringify(["synthco.example.com"]), transcript_source: null }));
  let n = 0;
  const old = (title, over) => irItem(env, `https://testco.example.com/news/old-${++n}`, { title, ...over });
  for (const y of [2022, 2023, 2024]) for (const quarter of ["First", "Second", "Third"]) old(`Testco Releases ${quarter} Quarter ${y} Results`, { published: null, skip_reason: "archive_seed" });
  old("Testco Releases Second Quarter Results", { published: null, skip_reason: "undated_burst" });
  old("Testco Reports First Half 2025 Results", { published: null });
  old("Testco Releases Second Quarter 2026 Results", { published: "2026-08-10T12:00:00.000Z" });
  addAuxItem(env.DB, { title: "Synthco Releases Third Quarter Results", published: null, nm_first_seen: REL, ingested_at: REL, skip_reason: "archive_seed" });
  const r = await tick(env);
  assert.equal(r.detect.matched, n + 1);
  assert.equal(r.detect.releases, 0);
  assert.equal(r.detect.ignored.too_old, n + 1);
  assert.equal(q(env, "SELECT COUNT(*) n FROM earnings_candidates")[0].n, 0);
  assert.equal(events(env).length, 0);
  // Today's own release in the same words is one.
  irItem(env, "https://testco.example.com/news/new", { title: "Testco Releases Third Quarter 2026 Results", published: REL });
  assert.equal((await tick(env)).detect.releases, 1);
});

test("an item the scan has passed is never read again: a wider rule makes no late event of it", async () => {
  const env = newEnv();
  const id = irItem(env, "https://testco.example.com/news/h1-2026", { title: HALF_TITLE });
  env.DB.db.prepare("UPDATE earnings_state SET value = ? WHERE key = 'cursor_cov'").run(String(id));
  insertRow(env.DB, "earnings_events", rows.event({ watch_id: env.tst, period_key: "N2026-11-10", period_label: null, state: "expected", expected_date: "2026-11-10" }));
  const fetchImpl = stub();
  for (const h of [0, 1, 24]) assert.equal((await tick(env, fetchImpl, NOW + h * HOUR)).detect.scanned, 0);
  assert.equal(q(env, "SELECT COUNT(*) n FROM earnings_candidates")[0].n, 0);
  assert.deepEqual(events(env).map((e) => [e.state, e.release_at]), [["expected", null]]);
  assert.equal(fetchImpl.calls.length, 0);
  // The same for a 6-K once it was judged; only one still waiting for its page is read by the rule of the day, and only for 48 hours.
  const f = filing(110), routes = { [f.indexUrl]: { body: index(f) }, [`${f.folder}ex991.htm`]: { body: halfHtml() } };
  for (const [status, hours, want] of [["not_results", 1, "not_results"], ["pending", 1, "attached"], ["pending", 50, "expired"]]) {
    const e = newEnv();
    secItem(e, f, { title: "Testco Holdings Ltd: 6-K filed 2026-11-10" });
    await tick(e, stub());
    e.DB.db.prepare("UPDATE earnings_candidates SET status = ?").run(status);
    if (hours > 48) await tick(e, stub(), NOW + 49 * HOUR);
    await tick(e, stub(routes), NOW + hours * HOUR);
    assert.equal(cand(e, 1).status, want, `${status} ${hours}`);
    assert.equal(events(e).length, want === "attached" ? 1 : 0);
  }
});

test("ET-9: a 10-Q filed 10 days after a release is not a release (no fetch); with none in 21 days it is", async () => {
  const env = newEnv();
  insertRow(env.DB, "earnings_events", rows.event({ watch_id: env.tst, release_at: "2026-11-10T21:05:00.000Z", period_key: "FY2026Q3" }));
  const f = filing(9);
  secItem(env, f, { title: "Testco Corp.: 10-Q filed 2026-11-20", nm_first_seen: "2026-11-20T21:05:00.000Z" });
  const none = stub();
  await tick(env, none, Date.parse("2026-11-20T21:10:00.000Z"));
  assert.equal(none.calls.length, 0);
  assert.equal(cand(env, 1).status, "not_results");
  assert.equal(cand(env, 1).last_status, "release_seen_21d");

  const env2 = newEnv();
  const f2 = filing(91);
  secItem(env2, f2, { title: "Testco Corp.: 10-Q filed 2026-11-20", nm_first_seen: "2026-11-20T21:05:00.000Z" });
  const fetchImpl = stub({ [f2.indexUrl]: { body: edgarIndexHtml(f2, [{ type: "10-Q", description: "Quarterly report", file: "tst-10q.htm" },
    { type: "EX-31.1", description: "Certification", file: "ex311.htm" }]) }, [`${f2.folder}tst-10q.htm`]: { body: releaseHtml({ headline: "Testco Corp. Quarterly Report for the third quarter of fiscal 2026" }) } });
  await tick(env2, fetchImpl, Date.parse("2026-11-20T21:10:00.000Z"));
  assert.deepEqual(fetchImpl.calls.map((c) => c.url.split("/").pop()), [`${f2.acc}-index.htm`, "tst-10q.htm"]);
  assert.equal(cand(env2, 1).status, "attached");
  assert.equal(events(env2)[0].state, "released");
});

// --- own hosts only --------------------------------------------------------------------------------
test("ET-15: third-party and not-own IR hosts make 0 fetches, retry the doc store only, and give up after 8 tries", async () => {
  const env = newEnv();
  const wire = irItem(env, "https://wire.example.com/news/testco-q3");
  addItem(env.DB, { source_key: "tst_nasdaq", title: RESULTS_TITLE, url: "https://www.nasdaq.com/press-release/testco-q3", nm_first_seen: REL, ingested_at: REL });
  addItem(env.DB, { source_key: "ts2", ticker: "TS2", title: "Testco Two Reports Fourth Quarter 2025 Results", url: "https://ts2.example.com/news/q4", nm_first_seen: REL, ingested_at: REL });
  const fetchImpl = stub(() => ({ body: releaseHtml() }));
  let now = NOW;
  await tick(env, fetchImpl, now);
  assert.equal(fetchImpl.calls.length, 0);
  for (const c of q(env, "SELECT * FROM earnings_candidates ORDER BY id")) {
    assert.equal(c.last_status, "ir_host_not_own");
    assert.equal(c.tries, 1);
    assert.equal(c.status, "pending");
    assert.equal(c.next_at, iso(now + 5 * MIN));
  }
  for (let k = 2; k <= 8; k++) {
    now = Math.max(...q(env, "SELECT next_at FROM earnings_candidates").map((r) => Date.parse(r.next_at))) + 1000;
    if (k === 5) addDocText(env.DB, { itemId: wire, kind: "page", body: EXHIBIT_TEXT });
    await tick(env, fetchImpl, now);
  }
  assert.equal(fetchImpl.calls.length, 0, "never a request");
  const all = q(env, "SELECT * FROM earnings_candidates ORDER BY id");
  assert.equal(all[0].status, "attached", "the doc-store copy that appeared later is used");
  assert.equal(texts(env)[0].source, "doc_store");
  assert.deepEqual(all.slice(1).map((c) => [c.status, c.tries]), [["gave_up", 8], ["gave_up", 8]]);

  // The EDGAR copy of the same release attaches the event in the same tick as an off-list IR copy.
  const env2 = newEnv();
  irItem(env2, "https://wire.example.com/news/testco-q3");
  const f = filing(15);
  secItem(env2, f);
  const sec = stub({ [f.indexUrl]: { body: index(f) }, [`${f.folder}ex991.htm`]: { body: releaseHtml() } });
  await tick(env2, sec);
  assert.ok(sec.calls.every((c) => hostOf(c.url) === "www.sec.gov"));
  assert.deepEqual(q(env2, "SELECT src, status, last_status FROM earnings_candidates ORDER BY id").map((r) => ({ ...r })),
    [{ src: "ir", status: "pending", last_status: "ir_host_not_own" }, { src: "sec", status: "attached", last_status: "ok" }].map((r) => ({ ...r })));
  assert.equal(events(env2)[0].state, "released");
});

test("ET-16: redirects, suffixes and schemes: only the own host is ever requested", async () => {
  const own = "https://ir.testco.example.com/news/q3";
  const env = newEnv();
  irItem(env, own);
  const fetchImpl = stub({ [own]: { status: 302, headers: { location: "https://wire.example.com/news/testco-q3" } } });
  await tick(env, fetchImpl);
  assert.deepEqual(fetchImpl.calls.map((c) => c.url), [own]);
  assert.equal(cand(env, 1).last_status, "ir_host_not_own");
  // A redirect from the own host to plain http on the same own host: refused before any request to it.
  const envHttp = newEnv();
  irItem(envHttp, own);
  const toHttp = stub({ [own]: { status: 302, headers: { location: "http://testco.example.com/news/q3" } },
    "http://testco.example.com/news/q3": { body: releaseHtml() } });
  await tick(envHttp, toHttp);
  assert.deepEqual(toHttp.calls.map((c) => c.url), [own]);
  assert.equal(cand(envHttp, 1).status, "pending");
  assert.equal(cand(envHttp, 1).last_status, "ir_host_not_own");
  for (const url of ["https://evil-testco.example.com/news/q3", "https://testco.example.com.evil.example.net/news/q3", "http://testco.example.com/news/q3"]) {
    const e = newEnv();
    irItem(e, url);
    const f = stub(() => ({ body: releaseHtml() }));
    await tick(e, f);
    assert.equal(f.calls.length, 0, url);
    assert.equal(cand(e, 1).last_status, "ir_host_not_own", url);
  }
  const list = ["testco.example.com"];
  for (const h of ["testco.example.com", "ir.testco.example.com", "IR.Testco.Example.com."]) assert.equal(ownHost(h, list), true, h);
  for (const h of ["", "evil-testco.example.com", "testco.example.com.evil.example.net", "example.com"]) assert.equal(ownHost(h, list), false, h);
  assert.equal(irHostValid("testco.example.com"), true);
  for (const h of ["Testco.example.com", "https://testco.example.com/ir", "testco.example.com/ir", "nasdaq.com", "www.nasdaq.com", "a.fool.com", "stockanalysis.com",
    "www.sec.gov", "127.0.0.1", "localhost", "x.internal", "x.local"]) assert.equal(irHostValid(h), false, h);
  assert.equal(hostOf("http://testco.example.com/x"), "");
});

// --- deadline, isolation, housekeeping ---------------------------------------------------------------
test("ET-11: a fetch that never resolves: the tick returns by 13 s with timeout: true", async () => {
  const env = newEnv();
  irItem(env, "https://ir.testco.example.com/news/q3");
  const hang = stub(() => ({ hang: true }));
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const p = earningsTick(env, { now: NOW, fetchImpl: hang });
    for (let i = 0; i < 200 && !hang.calls.length; i++) await new Promise((r) => setImmediate(r));
    assert.equal(hang.calls.length, 1);
    mock.timers.tick(EARNINGS_MS + 1000);
    const r = await p;
    assert.equal(r.timeout, true);
    assert.equal(r.ran, true);
  } finally { mock.timers.reset(); }
});

test("ET-12 / ET-13: the stage never touches NEWS and writes nothing outside earnings_* tables", async () => {
  const env = newEnv();
  env.NEWS = new Proxy({}, { get() { throw new Error("NEWS touched"); } });
  const tables = q(env, "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").map((r) => r.name)
    .filter((t) => !EARNINGS_TABLES.includes(t));
  const f = filing(13);
  secItem(env, f);
  irItem(env, "https://ir.testco.example.com/news/q3", { nm_first_seen: iso(Date.parse(REL) + 20 * MIN) });
  addItem(env.DB, { source_key: "tst_releases", title: "Testco to Report Fourth Quarter Results on February 20, 2027", url: "https://testco.example.com/news/n" });
  const snap = () => Object.fromEntries(tables.map((t) => [t, JSON.stringify(q(env, `SELECT * FROM "${t}"`))]));
  const before = snap();
  const r = await tick(env, stub({ [f.indexUrl]: { body: index(f) }, [`${f.folder}ex991.htm`]: { body: releaseHtml() },
    "https://ir.testco.example.com/news/q3": { body: releaseHtml() } }), NOW + 30 * MIN);
  assert.equal(r.changed, true);
  for (const k of ["detect", "release", "house"]) assert.ok(!r[k]?.error, `${k}: ${JSON.stringify(r[k])}`);
  assert.equal(r.release.attached, 2);
  assert.deepEqual(snap(), before);
});

test("a candidate that throws spends a try and moves on; the next candidate in the same tick still attaches", async () => {
  const env = newEnv();
  const bad = "https://ir.testco.example.com/news/bad";
  const good = "https://ir.testco.example.com/news/q3";
  irItem(env, bad, { nm_first_seen: "not a date" });
  irItem(env, good);
  const fetchImpl = stub({ [bad]: { body: releaseHtml() }, [good]: { body: releaseHtml() } });
  const warn = mock.method(console, "warn", () => {});
  let r;
  try { r = await tick(env, fetchImpl); } finally { warn.mock.restore(); }
  assert.ok(!r.release?.error, JSON.stringify(r.release));
  assert.equal(r.release.attached, 1);
  assert.equal(r.release.failed, 1);
  const c1 = cand(env, 1);
  assert.deepEqual([c1.status, c1.tries, c1.last_status, c1.next_at], ["pending", 1, "error_internal", iso(NOW + 5 * MIN)]);
  assert.equal(cand(env, 2).status, "attached");
  assert.deepEqual(fetchImpl.calls.map((c) => c.url), [good]);
  // Not re-tried until its next_at; given up after the last try.
  const idle = stub();
  await tick(env, idle, NOW + MIN);
  assert.equal(cand(env, 1).tries, 1);
  let now = NOW;
  for (let k = 2; k <= 8; k++) {
    now = Date.parse(cand(env, 1).next_at) + 1000;
    const w2 = mock.method(console, "warn", () => {});
    try { await tick(env, idle, now); } finally { w2.mock.restore(); }
  }
  assert.deepEqual([cand(env, 1).status, cand(env, 1).tries], ["gave_up", 8]);
  assert.equal(idle.calls.length, 0);
});

test("an own-host redirect to an own-host URL too long to store keeps the candidate's URL and attaches", async () => {
  const env = newEnv();
  const own = "https://ir.testco.example.com/news/q3";
  const long = `https://ir.testco.example.com/news/${"a".repeat(2100)}`;
  irItem(env, own);
  const fetchImpl = stub({ [own]: { status: 302, headers: { location: long } }, [long]: { body: releaseHtml() } });
  const r = await tick(env, fetchImpl);
  assert.ok(!r.release?.error, JSON.stringify(r.release));
  assert.equal(fetchImpl.calls.length, 2);
  assert.equal(cand(env, 1).status, "attached");
  assert.equal(texts(env)[0].url, own);
});

test("house: expected events with no release in 14 days close, releases with no transcript 48 h after the call are missing, candidates expire after 48 h", async () => {
  const env = newEnv();
  insertRow(env.DB, "earnings_events", rows.event({ watch_id: env.tst, period_key: "N2026-10-20", state: "expected", expected_date: "2026-10-26" }));
  insertRow(env.DB, "earnings_events", rows.event({ watch_id: env.tst, period_key: "N2026-10-30", state: "expected", expected_date: "2026-10-27" }));
  insertRow(env.DB, "earnings_events", rows.event({ watch_id: env.ts2, period_key: "FY2026Q2", state: "released", call_at: iso(NOW - 49 * HOUR) }));
  insertRow(env.DB, "earnings_events", rows.event({ watch_id: env.ts2, period_key: "FY2026Q3", state: "released", call_at: iso(NOW - 47 * HOUR) }));
  insertRow(env.DB, "earnings_candidates", rows.candidate({ watch_id: env.tst, item_id: 1, next_at: iso(NOW + DAY), created_at: iso(NOW - 49 * HOUR) }));
  insertRow(env.DB, "earnings_candidates", rows.candidate({ watch_id: env.tst, item_id: 2, next_at: iso(NOW + DAY), created_at: iso(NOW - 47 * HOUR) }));
  const r = await tick(env);
  assert.deepEqual(r.house, { closed: 1, missing: 1, expired: 1, reopened: 0, changed: true });
  assert.deepEqual(events(env).map((e) => [e.period_key, e.state]), [["N2026-10-20", "closed"], ["N2026-10-30", "expected"], ["FY2026Q2", "transcript_missing"], ["FY2026Q3", "released"]]);
  assert.deepEqual(q(env, "SELECT status FROM earnings_candidates ORDER BY id").map((c) => c.status), ["expired", "pending"]);
});

// --- scheduled() ----------------------------------------------------------------------------------
const ORDER = ["ingest", "delivery", "enrich", "bill lines", "aux ingest", "wargov excerpts", "gate budget", "aux text", "expansion backfill", "brief store", "sec parties"];
const SUNDAY_15Z = Date.UTC(2026, 0, 4, 15, 0);
async function cron(env, { fetchImpl = async () => new Response("offline", { status: 404 }), at = SUNDAY_15Z, drive = false } = {}) {
  const lines = [], sql = [];
  const raw = env.DB;
  env.DB = { db: raw.db, rows: (...a) => raw.rows(...a), exec: (s) => raw.exec(s), prepare: (s) => { sql.push(s); return raw.prepare(s); }, batch: (s) => raw.batch(s) };
  const log = mock.method(console, "log", (label) => { lines.push(String(label)); });
  const warn = mock.method(console, "warn", (label) => { lines.push(`warn ${label}`); });
  const error = mock.method(console, "error", (label) => { lines.push(`error ${label}`); });
  const realFetch = globalThis.fetch;
  globalThis.fetch = fetchImpl;
  if (drive) mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const waits = [];
    await worker.scheduled({ cron: "*/5 * * * *", scheduledTime: at }, env, { waitUntil: (p) => waits.push(p) });
    let done = false;
    const all = Promise.all(waits).finally(() => { done = true; });
    if (drive) while (!done) { await new Promise((r) => setImmediate(r)); mock.timers.tick(250); }
    await all;
  } finally {
    if (drive) mock.timers.reset();
    log.mock.restore(); warn.mock.restore(); error.mock.restore();
    globalThis.fetch = realFetch;
    env.DB = raw;
  }
  return { lines, sql };
}
const plainEnv = (extra = {}) => ({ DB: zenithDb(), NEWS: newsDb(), ...TOKENS, ...extra });

test("ET-14: scheduled() with EARNINGS unset logs today's order, no earnings line and no earnings statement; detect with nothing new stays silent", async () => {
  const off = await cron(plainEnv());
  assert.deepEqual(off.lines.filter((l) => !l.startsWith("warn") && !l.startsWith("error")), ORDER);
  assert.ok(!off.sql.some((s) => /earnings_/.test(s)), "zero earnings statements");
  const garbage = await cron(plainEnv({ EARNINGS: "on" }));
  assert.deepEqual(garbage.sql, off.sql, "a garbage value is off: the same statements");
  const detect = await cron(plainEnv({ EARNINGS: "detect" }));
  assert.deepEqual(detect.lines.filter((l) => !l.startsWith("warn") && !l.startsWith("error")), ORDER);
  assert.ok(detect.sql.some((s) => /earnings_state/.test(s)), "the stage ran");
  assert.ok(!detect.lines.some((l) => /earnings/.test(l)));
});

test("ET-11: scheduled() with a hanging IR fetch completes; the earnings line comes last", async () => {
  const env = { ...newEnv(), NEWS: newsDb(), ...TOKENS };
  irItem(env, "https://ir.testco.example.com/news/q3");
  // A fetch that never answers but honours its abort signal (as the runtime's does).
  const hanging = (url, init = {}) => new Promise((_, reject) => { init.signal?.addEventListener("abort", () => reject(new Error("timeout"))); });
  const { lines } = await cron(env, { fetchImpl: hanging, at: NOW, drive: true });
  const order = lines.filter((l) => !l.startsWith("warn") && !l.startsWith("error"));
  assert.deepEqual(order, [...ORDER, "earnings"]);
  assert.equal(cand(env, 1).last_status, "error_timeout");
});
