// Eclipse "Next up" (worker/src/portal-nextup.js): the corporate events of the next 30 days, per tab.
//  NU-1  Coverage keeps day dates and part-of-month dates, and leaves out council agendas, open-item review dates,
//        status events, context lines, coarse windows, index-provider events, third-party votes and "If ..." lines.
//  NU-2  Titles lose internal markers (a leading date, "(snake_case)", "resolves:", "group:", "open_item:") and keep
//        the company's words; a leading date's time is kept as the row's time.
//  NU-3  The 30-day window, both ends; weekly entries fold into one footer line; per-tab (a ticker outside the tab's
//        universe is left out); a confirmed notice replaces an estimate of the same name and type.
//  NU-4  Auxiliary: dated notices read from item titles and stored excerpts with calendar.js noticeDate; a past or
//        reported event, or one more than 30 days out, is left out.
//  NU-5  Earnings rows only while EARNINGS is not off; every read fails open.
//  NU-7  Review fixes: every "; " event of an entry is kept; a person named Russell, a company's own committee, plural
//        "Conferences" and a special meeting notice; a non-Eastern time keeps its zone and counts down in it; one heading
//        per part-of-month label, and the strip's date box names the whole part ("Early–mid").
//  NU-6  Rendering: the rail's count, the first 8 rows and "Show all N"; the strip and the sheet; Today/Tomorrow; the
//        empty state; the feed tabs carry the rail and the strip.
//  NU-8  Live review (2026-12-02): two notices of one event merge into one row (time kept, shortest title, a derived
//        "Q2 FY2027 results and call"); titles lose a leading ":" and "(event YYYY-MM-DD)", explanatory clauses and
//        vote lists, and are cut at about 90 characters at a word.
//  NU-9  Approximate rows only as concrete events; recurring wording goes to the footer; expectation targets and
//        "By <date>:" entries are no rows, while dated company items (maturity, acceptance deadline, agreement end,
//        milestone date, dividend, annual meeting) stay.
//  NU-10 A non-Eastern zone stays whole ("17:00 CET", never "17:00 C ET").
//  NU-11 Auxiliary: the excerpt's publication-day dateline is never the event date; a later date, then the why, is read,
//        and a notice with no stated event date has no row.
// Synthetic entries and rows only (TST, TS2, example.com).
import test from "node:test";
import assert from "node:assert/strict";
import { loadWorkerModule, sessionEnv, sessionCookie, pfetch, spyDb } from "./helpers/portal.js";

const { worker, imp } = await loadWorkerModule();
const N = await imp("portal-nextup.js");
const { noticeDate } = await imp("calendar.js");

const TODAY = "2026-12-02";
const NOW = Date.parse("2026-12-02T14:55:00Z"); // 09:55 ET
const e = (over) => ({ ticker: "TST", kind: "catalyst", precision: "day", start: "2026-12-10", end: "2026-12-10", text: "Investor day", ...over });
const events = (entries, opts = {}) => N.coverageEvents(entries, { today: TODAY, tickers: ["TST", "TS2"], ...opts });

test("NU-1: coverage keeps company events and leaves out agendas, open items, index events, votes and coarse windows", () => {
  const keep = [
    e({ text: "2026-12-10: Investor Day in New York" }),
    e({ start: "2026-12-15", end: "2026-12-15", text: "2026-12-15: the $17.7M 2026 convertible notes mature (notes_2026)." }),
    e({ start: "2026-12-11", end: "2026-12-20", precision: "part", text: "Mid-December 2026: board decision on the special dividend" }),
    e({ start: "2026-12-29", end: "2026-12-29", approx: true, text: "About 2026-12-29: lock-up expiry for 45M shares" }),
    e({ start: "2026-12-21", end: "2026-12-21", text: "2026-12-21: annual meeting (routine, 10-20)." }),
  ];
  const drop = [
    e({ kind: "council_agenda", text: "Synthville council agenda, agenda 2026-12-10" }),
    e({ kind: "open_item_expiry", text: "Q3 revenue vs guide" }),
    e({ kind: "open_item_target", text: "Fleet reaches 40 trucks" }),
    e({ kind: "status_event", text: "de_spac_close" }),
    e({ context: true, text: "Context only: peer results" }),
    e({ start: "2026-12-04", end: "2026-12-04", approx: true, text: "About 2026-12-04: S&P 500 quarterly rebalance announcement." }),
    e({ start: "2026-12-11", end: "2026-12-20", precision: "part", text: "About mid-December 2026: Nasdaq-100 annual reconstitution announcement (open_item: nasdaq100_recon)." }),
    e({ text: "Russell reconstitution: preliminary lists" }),
    e({ text: "City council to vote on the Synthville drone contract" }),
    e({ text: "If every close is below $1, a deficiency notice is possible" }),
    e({ start: "2026-10-01", end: "2026-12-31", precision: "quarter", text: "Q4 2026: deliveries" }),
    e({ start: "2026-12-01", end: "2026-12-31", precision: "month", text: "December 2026 (estimate): results" }),
    e({ start: "2026-09-01", end: "2027-12-31", precision: "range", text: "Late 2026 to 2027: deliveries" }),
    e({ start: "2026-12-01", end: "2027-01-31", precision: "range", text: "Dec 2026 to Jan 2027: initiations" }),
  ];
  const got = events([...keep, ...drop]).events;
  assert.deepEqual(got.map((x) => x.title), [
    "Investor Day in New York", "Board decision on the special dividend", "The $17.7M 2026 convertible notes mature", "Annual meeting",
    "Lock-up expiry for 45M shares"]);
  assert.deepEqual(got.map((x) => [x.type, x.approx]), [["Investor day", null], ["Dividend", "Mid-December"], ["Debt", null], ["Meeting", null], ["Shares", "About"]]);
  for (const t of ["S&P", "Nasdaq", "Russell", "council", "deficiency", "Q4", "deliveries", "initiations", "open_item", "agenda"]) {
    assert.ok(!got.some((x) => x.title.includes(t)), t);
  }
});

test("NU-2: titles lose internal markers and keep the company's words; a leading date's time is kept", () => {
  const c = (t) => N.cleanTitle(t);
  assert.deepEqual(c("2026-12-18, 17:00 CET: the Steyr acceptance period ends (steyr_acceptance).; The bidder may extend it."), { title: "The Steyr acceptance period ends", time: "17:00 CET" },
    "an explanatory later clause is left out (NU-8)");
  assert.deepEqual(c("2026-12-10, after the close: Q3 FY27 results (quarter ended 2026-10-31), resolves:q3_fy27_print. Watch revenue."), { title: "Q3 FY27 results", time: "after the close" });
  assert.equal(c("Mid-December 2026: STRC rate decision for January record dates, in a weekly 8-K (open_item: strc_jan_rate).").title,
    "STRC rate decision for January record dates, in a weekly 8-K");
  assert.equal(c("Q2 FY2027 results: (q2_fy27_print): early to mid December 2026, date not confirmed.").title, "Q2 FY2027 results");
  assert.equal(c("2026-12-09: first annual meeting (virtual), electing a director. Record date 10-30.").title, "First annual meeting (virtual), electing a director");
  assert.equal(c("Every Monday: weekly 8-K. group:treasury_TST for buys below 1%.").title.includes("group:"), false);
  assert.equal(c("2027-01-01: the new CFO starts (open_item: cfo_transition).; Daily dividends start.").title, "The new CFO starts; Daily dividends start", "a later clause is another event, kept");
  assert.equal(c("2026-12-16: Northland Growth Conference (virtual; promotional, 0-20)").title, "Northland Growth Conference");
  for (const t of ["2026-12-10: Investor day", "resolves:x", "group:y", "open_item: z", "(snake_case_id)"]) {
    const out = c(`${t} for the company`).title;
    assert.doesNotMatch(out, /^20\d\d-|resolves:|group:|open_item|snake_case_id/, t);
  }
  assert.equal(c("A".repeat(200)).title.length, 90, "clipped to 90 characters");
  assert.deepEqual(N.noticeTitle("TST to Announce Third Quarter Results on December 2, 2026 at 5:00 p.m. ET"), { title: "TST to Announce Third Quarter Results", time: "5:00 p.m. ET" });
});

test("NU-3: the 30-day window, weekly entries in one footer line, per tab, and a confirmed notice replacing an estimate", () => {
  const got = events([
    e({ start: "2026-12-01", end: "2026-12-01", text: "2026-12-01: yesterday's conference" }),
    e({ start: TODAY, end: TODAY, text: "Today: company event in Synthville" }),
    e({ start: "2027-01-01", end: "2027-01-01", text: "2027-01-01: the last day in the window" }),
    e({ start: "2027-01-02", end: "2027-01-02", text: "2027-01-02: one day past the window" }),
    { ticker: "TST", kind: "catalyst", precision: "day", recur: { weekday: 1 }, text: "Every Monday: weekly 8-K (treasury)." },
    { ticker: "TS2", kind: "catalyst", precision: "day", recur: { weekday: 1 }, text: "Weekly: 8-Ks each Monday." },
    e({ ticker: "OUT", text: "2026-12-10: an event of a name outside the tab" }),
    e({ start: "2026-12-01", end: "2026-12-20", precision: "part", text: "Q2 results: early to mid December 2026, date not confirmed." }),
    { ticker: "TST", kind: "graded_notice", precision: "day", start: "2026-12-08", end: "2026-12-08", confirmed: true, item_id: 7,
      text: "TST to Report Second Quarter Results on December 8, 2026" },
  ]);
  assert.deepEqual(got.events.map((x) => x.date), [TODAY, "2026-12-08", "2027-01-01"]);
  assert.ok(!got.events.some((x) => /yesterday|past the window|outside/.test(x.title)));
  assert.equal(got.events.filter((x) => x.type === "Earnings").length, 1, "the confirmed notice replaced the estimate");
  assert.equal(got.events[1].href, "/p/item?kind=coverage&id=7");
  assert.equal(got.events[1].title, "TST to Report Second Quarter Results");
  assert.deepEqual(got.recurring, [{ weekday: 1, tickers: ["TS2", "TST"], text: "Every Monday: weekly 8-K filings (TS2, TST)" }]);
  assert.equal(events([e({ ticker: "TS2" })], { tickers: ["TST"] }).events.length, 0, "the tab's own tickers only");
});

test("NU-4: auxiliary notices are dated with calendar.js noticeDate from the title, then the stored excerpt, then the why", () => {
  const row = (over) => ({ item_id: 1, entity_key: "synthco", entity: "Synthco (synthetic parent; note)", status: "public", source_key: "synthco",
    title: "Synthco to Hold Its Investor Day on December 11, 2026", published: "2026-11-23T00:00:00Z", nm_first_seen: "2026-11-23T23:00:00Z", why: null, excerpt: null, ...over });
  const rows = [
    row({}),
    row({ item_id: 2, entity_key: "widgetco", entity: "Widgetco", title: "Widgetco to Report Fiscal Second Quarter Results",
      excerpt: "Widgetco plans to report results after the market closes on Monday, December 7, 2026, with a call at 4:30 p.m. Eastern." }),
    row({ item_id: 3, title: "Synthco reported third quarter results on November 5" }),
    row({ item_id: 4, title: "Synthco to present at the Synth Conference on January 20, 2027" }),
    row({ item_id: 5, title: "Synthco to host webcast", why: "Webcast set for December 15, 2026 at 10:00 a.m. ET." }),
    row({ item_id: 6, title: "Synthco to Hold Its Investor Day on December 11, 2026" }),
  ];
  const got = N.auxEvents(rows, { today: TODAY });
  assert.deepEqual(got.map((x) => [x.date, x.key, x.type, x.title]), [
    ["2026-12-07", "widgetco", "Earnings", "Widgetco to Report Fiscal Second Quarter Results"],
    ["2026-12-11", "synthco", "Investor day", "Synthco to Hold Its Investor Day"],
    ["2026-12-15", "synthco", "Event", "Synthco to host webcast"],
  ]);
  assert.equal(got[0].time, "4:30 p.m. ET", "the time noticeDate reads after the date, with its zone");
  assert.equal(got[1].name, "Synthco", "the name without its peer-note tags");
  assert.equal(got[1].href, "/p/item?kind=aux&id=1");
  assert.deepEqual(noticeDate("Synthco to Hold Its Investor Day on December 11, 2026", null, "2026-11-23"), { date: "2026-12-11", time: null }, "the same parser");
  assert.match(N.AUX_NOTICES_SQL, /FROM aux_items i LEFT JOIN aux_grades g ON g\.id = i\.grade_id/);
  assert.match(N.AUX_NOTICES_SQL, /LIMIT 200$/, "bounded");
  assert.doesNotMatch(N.AUX_NOTICES_SQL, /\b(INSERT|UPDATE|DELETE)\b/);
});

// A synthetic aux notice row in the database.
function auxNotice(env, n, title, seen = "2026-11-30T12:00:00.000Z") {
  const id = Number(env.DB.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, published, category, nm_first_seen,
      ingested_at, state, skip_reason, attempts, coverage_subject) VALUES (?, 'syn_w', 'syn_w', 'Syn Widget', 'private', ?, ?, ?, NULL, ?, ?, 'pending', NULL, 0, 0)`)
    .run(880_000 + n, `https://example.com/nu/${n}`, title, seen, seen, seen).lastInsertRowid);
  return id;
}

test("NU-5: aux reads one bounded statement (plus earnings only while EARNINGS is on); every read fails open", async () => {
  const env = sessionEnv();
  auxNotice(env, 1, "Syn Widget to Host Investor Day on December 10, 2026");
  const spy = spyDb(env.DB);
  const nu = await N.loadNextUp({ env: { ...env, DB: spy }, now: NOW, tickers: ["TST"] }, "aux");
  assert.deepEqual(nu.events.map((x) => [x.date, x.type]), [["2026-12-10", "Investor day"]]);
  assert.equal(spy.seen.length, 1);
  assert.match(spy.seen[0], /FROM aux_items/);
  const spy2 = spyDb(env.DB);
  await N.loadNextUp({ env: { ...env, DB: spy2, EARNINGS: "detect" }, now: NOW, tickers: ["TST"] }, "aux");
  assert.equal(spy2.seen.length, 2);
  assert.match(spy2.seen[1], /FROM earnings_events e LEFT JOIN earnings_watch w/);
  const cov = spyDb(env.DB);
  const c = await N.loadNextUp({ env: { ...env, DB: cov }, now: NOW, tickers: ["TST"] }, "coverage");
  assert.equal(cov.seen.length, 1, "coverage: the graded-notice read only (EARNINGS off)");
  assert.ok(Array.isArray(c.events));
  const broken = { prepare() { throw new Error("SECRET-DB-ERROR"); } };
  for (const kind of ["coverage", "aux"]) {
    const out = await N.loadNextUp({ env: { DB: broken, EARNINGS: "summarize" }, now: NOW, tickers: ["TST"] }, kind);
    assert.ok(Array.isArray(out.events), `${kind}: fail-open`);
  }
  const rows = [{ id: 1, subject: "TST", pipeline: "coverage", state: "expected", period_label: "Q4 FY26", expected_date: "2026-12-12", expected_time: "after the close", call_at: null },
    { id: 2, subject: "OUT", pipeline: "coverage", state: "expected", period_label: "Q4", expected_date: "2026-12-12", call_at: null },
    { id: 3, subject: "TST", pipeline: "coverage", state: "closed", period_label: "Q3", expected_date: "2026-12-12", call_at: null }];
  assert.deepEqual(N.earningsEvents(rows, { today: TODAY, tickers: ["TST"] }).map((x) => [x.date, x.title, x.time, x.type]),
    [["2026-12-12", "Q4 FY26 results", "after the close", "Earnings"]]);
});

test("NU-6: rendering: the rail (count, first 8, Show all), the strip and sheet, Today and Tomorrow, the empty state", () => {
  const many = Array.from({ length: 11 }, (_, i) => ({ date: `2026-12-${String(2 + i).padStart(2, "0")}`, approx: null, ticker: "TST", key: "TST", name: "Testco",
    type: i === 0 ? "Earnings" : "Event", title: `Synthetic event ${i}`, time: i === 0 ? "5:00 PM ET" : null, part: null, href: null }));
  const nu = { kind: "coverage", today: TODAY, events: many, recurring: [{ weekday: 1, tickers: ["TST"], text: "Every Monday: weekly 8-K filings (TST)" }] };
  const rail = String(N.nextUpRail(nu, { now: NOW }));
  assert.match(rail, /<h3>Next up · 30 days<\/h3><span class="nu-ct" aria-label="11 events">11<\/span>/);
  assert.equal((rail.match(/class="nu-row[^"]*"/g) || []).length, 11);
  assert.equal((rail.match(/class="nu-row[^"]* x"/g) || []).length, 3, "rows past the first 8 wait for Show all");
  assert.match(rail, /<button type="button" class="nu-more" aria-expanded="false" data-n="11"><span>Show all 11<\/span>/);
  assert.match(rail, /<div class="nu-day" role="presentation">Today<em>Wed 2 Dec<\/em><\/div>/);
  assert.match(rail, /<div class="nu-day" role="presentation">Tomorrow<em>Thu 3 Dec<\/em><\/div>/);
  assert.match(rail, /<span class="nu-in g">in 7 h<\/span>/, "today's 5:00 PM ET countdown");
  assert.match(rail, /<span class="ev2 t-gold">Earnings<\/span><span>5:00 PM ET<\/span>/);
  assert.match(rail, /Every Monday: weekly 8-K filings \(TST\)/);
  assert.doesNotMatch(rail, /grading scale|Highly impactful/, "no grading-scale panel in the rail");
  const { strip, sheet } = N.nextUpStrip(nu, { now: NOW });
  assert.equal((String(strip).match(/<a class="ec[^"]*" href="#nu-sheet" data-sheet="\d+"/g) || []).length, 8);
  assert.match(String(strip), /<a class="ec more" href="#nu-sheet" data-sheet="-1">[\s\S]*See all 11<\/a>/);
  assert.match(String(sheet), /<div class="sheet" id="nu-sheet" role="dialog" aria-modal="true" aria-labelledby="nu-sheet-t" tabindex="-1">/);
  assert.match(String(sheet), /<span class="sub">Next 30 days · Coverage<\/span>/);
  assert.equal((String(sheet).match(/class="nu-row/g) || []).length, 11, "the sheet lists every row");
  const empty = { kind: "aux", today: TODAY, events: [], recurring: [] };
  assert.match(String(N.nextUpRail(empty, { now: NOW })), /<div class="nu-empty">Nothing scheduled in the next 30 days\.<\/div>/);
  assert.match(String(N.nextUpStrip(empty, { now: NOW }).strip), /<p class="nus-empty">Nothing scheduled in the next 30 days\.<\/p>/);
  assert.deepEqual(N.TYPES, ["Earnings", "Investor day", "Conference", "Meeting", "Event", "Deal", "Debt", "Dividend", "Shares", "Management", "Deadline"]);
  for (const t of N.TYPES) assert.ok(N.TONE[t], t);
  assert.equal(N.partLabel("2026-12-11", "2026-12-20"), "Mid-December");
  assert.equal(N.partLabel("2026-12-01", "2026-12-20"), "Early to mid-December");
  assert.equal(N.countdown({ date: "2026-12-29", approx: "About" }, NOW, TODAY), "about 27 days");
});

test("NU-7: the feed tabs carry the rail and the strip with the tab's own events; other pages do not", async () => {
  const env = sessionEnv();
  auxNotice(env, 2, "Syn Widget to Host Investor Day on " + new Date(Date.now() + 5 * 86_400_000).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "America/New_York" }),
    new Date(Date.now() - 86_400_000).toISOString());
  const cookie = await sessionCookie(env);
  const aux = await pfetch(worker, env, "/p/aux", { cookie });
  assert.equal(aux.status, 200);
  assert.match(aux.text, /<main class="has-rail">/);
  assert.match(aux.text, /<aside class="rail" aria-label="Summary">[\s\S]*<section class="panel nu" aria-label="Next up">/);
  assert.match(aux.text, /<section class="nus" aria-label="Next up">/);
  assert.match(aux.text, /Syn Widget to Host Investor Day/);
  const cov = await pfetch(worker, env, "/p/coverage", { cookie });
  assert.doesNotMatch(cov.text, /Syn Widget to Host Investor Day/, "an aux notice is not a Coverage event");
  const today = await pfetch(worker, env, "/p/today", { cookie });
  assert.doesNotMatch(today.text, /class="rail"|class="nus"/);
});

test("NU-7: several events in one entry, the narrower rules, time zones and part-of-month headings", () => {
  // Every "; " event of an entry stays in its title; the type is the first event's.
  const multi = events([
    e({ start: "2026-12-31", end: "2026-12-31", text: "2026-12-31: Quarterly dividends (record date 2026-12-15): TSTA $2.50.; Kim's advisory role ends." }),
    e({ start: "2026-12-30", end: "2026-12-30", text: "By 2026-12-30: Driver-out service on Route 9 (driver_out_ye26); Fleet to the mid-40s (fleet_mid40s)" }),
  ]).events;
  // (A "By <date>:" target is no event: NU-8.)
  assert.deepEqual(multi.map((x) => [x.title, x.type]), [
    ["Quarterly dividends: TSTA $2.50; Kim's advisory role ends", "Dividend"]]);
  // A person named Russell, a company's own board committee: kept. The index provider and a legislature: left out.
  assert.equal(N.excluded("Testco appoints Russell Park as CFO"), false);
  assert.equal(N.excluded("Testco compensation committee to consider the CEO award"), false);
  assert.equal(N.excluded("Russell 2000 reconstitution: preliminary lists"), true);
  assert.equal(N.excluded("Russell US indexes annual review"), true);
  assert.equal(N.excluded("Senate committee to vote on the drone bill"), true);
  assert.equal(N.excluded("House Armed Services Committee markup of the NDAA"), true);
  assert.equal(N.eventType("Testco to Participate in Upcoming Investor Conferences"), "Conference");
  assert.equal(N.eventType("Testco appoints Russell Park as CFO"), "Management");
  // Auxiliary: a special meeting notice is read; a Pacific time keeps its zone and counts down in Pacific time.
  const row = (over) => ({ item_id: 1, entity_key: "synthco", entity: "Synthco", status: "public", source_key: "synthco", published: "2026-11-23T00:00:00Z",
    nm_first_seen: "2026-11-23T23:00:00Z", why: null, excerpt: null, ...over });
  const aux = N.auxEvents([
    row({ title: "Synthco Announces Special Meeting of Shareholders", excerpt: "The special meeting will be held on December 18, 2026." }),
    row({ item_id: 2, title: "Synthco to Participate in Upcoming Investor Conferences", excerpt: "Synthco will present on December 9, 2026 at 11:00 a.m. Pacific Time." }),
    row({ item_id: 3, title: "Synthco to present at the 2026 Synth Technology Conference", excerpt: "on December 2, 2026 at 10:30 a.m. PT" }),
    row({ item_id: 4, title: "Synthco to Report Results", excerpt: "on Wednesday, December 2, 2026, with a call at 4:30 p.m. Eastern." }),
  ], { today: TODAY });
  assert.deepEqual(aux.map((x) => [x.date, x.type, x.time]), [
    ["2026-12-02", "Earnings", "4:30 p.m. ET"], ["2026-12-02", "Conference", "10:30 a.m. PT"],
    ["2026-12-09", "Conference", "11:00 a.m. PT"], ["2026-12-18", "Meeting", null]]);
  // NOW is 09:55 ET: 10:30 a.m. PT is 13:30 ET (in 4 h, not "in 35 min"); 4:30 p.m. ET is in 7 h.
  assert.equal(N.countdown(aux[1], NOW, TODAY), "in 4 h");
  assert.equal(N.countdown(aux[0], NOW, TODAY), "in 7 h");
  assert.equal(N.countdown({ ...aux[1], time: "10:30 a.m. CET" }, NOW, TODAY), "today", "a zone outside the US is not guessed");
  assert.equal(N.withZone("8:30 a.m. ET", ["at 8:30 a.m. ET"]), "8:30 a.m. ET");
  assert.equal(N.withZone("9:00 a.m.", ["no zone given at 9:00 a.m. here"]), "9:00 a.m.");
  // Part-of-month rows: one heading per label, whatever the gold-first and name order would do.
  const parts = events([
    e({ ticker: "TST", precision: "part", start: "2026-12-01", end: "2026-12-15", text: "Q2 FY2027 results: early to mid December 2026" }),
    e({ ticker: "TS2", precision: "part", start: "2026-12-01", end: "2026-12-10", text: "Early December 2026: special dividend declaration" }),
    e({ ticker: "TS2", precision: "part", start: "2026-12-01", end: "2026-12-15", text: "About early to mid-December 2026: the annual meeting" }),
  ]).events;
  assert.deepEqual(parts.map((x) => x.approx), ["Early-December", "Early to mid-December", "Early to mid-December"]);
  const nu = { kind: "coverage", today: TODAY, events: parts, recurring: [] };
  const rail = String(N.nextUpRail(nu, { now: NOW }));
  assert.equal(rail.split(">Early to mid-December<").length - 1, 1, "one heading for the label");
  assert.equal(rail.split(">Early-December<").length - 1, 1);
  const { strip } = N.nextUpStrip(nu, { now: NOW });
  assert.match(String(strip), /<span class="d sm xs">Early–mid<\/span>/);
  assert.match(String(strip), /<span class="d sm">Early<\/span>/);
});

test("NU-8: two notices of one event merge; titles lose a leading colon, event markers, explanation and vote lists", () => {
  const n = (over) => ({ ticker: "TST", kind: "graded_notice", precision: "day", start: TODAY, end: TODAY, confirmed: true, ...over });
  const got = events([
    n({ item_id: 11, text: "TST to Announce Financial Results for Fiscal Second Quarter 2027 on December 2, 2026" }),
    n({ item_id: 12, time: "5:00 PM EST", text: "December 2, 2026 5:00 PM EST : TST Second Quarter 2027 Earnings Call" }),
    n({ ticker: "TS2", start: "2026-12-03", end: "2026-12-03", item_id: 13, text: "Testco Two's Investor Day (event 2026-12-03)" }),
    n({ ticker: "TS2", start: "2026-12-03", end: "2026-12-03", item_id: 14, text: "Testco Two to Host Investor Day on December 3, 2026" }),
  ]).events;
  assert.deepEqual(got.map((x) => [x.date, x.ticker, x.type, x.title, x.time]), [
    [TODAY, "TST", "Earnings", "Q2 FY2027 results and call", "5:00 PM ET"],
    ["2026-12-03", "TS2", "Investor day", "Testco Two's Investor Day", null]]);
  assert.ok(got[0].href, "the merged row links to one of its notices");
  // Quarters that disagree, or a full year, are not derived: the shorter clean title stays.
  assert.equal(N.earningsTitle(["TST Q2 2027 results", "TST Third Quarter 2027 Earnings Call"]), null);
  assert.equal(N.earningsTitle(["TST to Report Fourth Quarter and Full Year 2026 Results", "TST Q4 2026 call"]), null);
  assert.equal(N.earningsTitle(["TST to Report Third Quarter 2026 Results", "TST Q3 2026 results"]), "Q3 2026 results");
  // Two unrelated generic events on one day stay two rows; two of one other type merge.
  const two = events([e({ text: "2026-12-10: Testco product demo, Synthville" }), e({ text: "2026-12-10: Testco plant tour, Exampleton" }),
    e({ text: "2026-12-10: special meeting of shareholders" }), e({ text: "2026-12-10: special meeting (virtual)" })]).events;
  assert.deepEqual(two.map((x) => x.type).sort(), ["Event", "Event", "Meeting"]);
  assert.equal(two.find((x) => x.type === "Meeting").title, "Special meeting (virtual)");
  // Leading punctuation and the event marker go; an explanatory later clause and a vote list go; another event stays.
  assert.equal(N.noticeTitle(": TST Investor Webcast").title, "TST Investor Webcast");
  assert.equal(N.noticeTitle("- TST Investor Day (event 2026-12-09)").title, "TST Investor Day");
  const c = (t) => N.cleanTitle(t).title;
  assert.equal(c("2026-12-18: the Synth tender offer expires.; Per the 8-K, the bidder may extend it by 4 weeks.; The bidder may also waive a condition."),
    "The Synth tender offer expires");
  assert.equal(c("AGM 2026-12-22: (record date 2026-11-20). Votes on: authorized shares from 1M to 9M.; The 2026 equity plan.; Directors: A, B and C."), "AGM");
  assert.equal(c("2026-12-31: Quarterly dividend of $0.10.; Testco's CFO departs.; An unchanged rate is routine."),
    "Quarterly dividend of $0.10; Testco's CFO departs");
  // About 90 characters, cut at a word with an ellipsis.
  const long = c("2026-12-10: Testco hosts its synthetic product showcase for customers, partners and analysts at the Exampleton campus with demos");
  assert.ok(long.length <= 90 && long.endsWith("…") && !/\s…$/.test(long), long);
  assert.match(long, /^Testco hosts its synthetic product showcase for customers, partners and analysts at the\b/);
});

test("NU-9: approximate rows only as concrete events; recurring wording to the footer; expectation targets are no rows", () => {
  const got = events([
    e({ precision: "part", start: "2026-12-01", end: "2026-12-10", text: "Early December 2026: plant reaches 20 units/week (units_20wk)." }),
    e({ ticker: "TS2", precision: "part", start: "2026-12-01", end: "2026-12-15", approx: true, text: "About early to mid-December 2026: the Nov-30 NAV, then monthly." }),
    e({ precision: "part", start: "2026-12-11", end: "2026-12-20", text: "Mid-December 2026: rate decision for January, in a weekly 8-K (open_item: rate_jan)." }),
    { ticker: "TST", kind: "catalyst", precision: "day", recur: { weekday: 1 }, text: "Every Monday: weekly 8-K (treasury)." },
    e({ precision: "part", start: "2026-12-11", end: "2026-12-20", text: "Mid-December 2026: the January dividend declaration." }),
    e({ start: "2026-12-29", end: "2026-12-29", approx: true, text: "About 2026-12-29: synthetic milestone" }),
    e({ start: "2026-12-30", end: "2026-12-30", approx: true, text: "About 2026-12-30: warrant conversions start" }),
    e({ start: "2026-12-31", end: "2026-12-31", text: "By 2026-12-31: driver-out service on Route 9; fleet to the mid-40s" }),
    e({ start: "2026-12-31", end: "2026-12-31", text: "2026-12-31: the CEO said on the Q3 call that he expects two more contracts before year-end." }),
    e({ start: "2027-01-01", end: "2027-01-01", text: "2027-01-01: more than $10M of synergies due to be actioned (syn_10m)." }),
    e({ start: "2026-12-31", end: "2026-12-31", text: "2026-12-31: Synth term loan matures (synth_loan)." }),
    e({ start: "2026-12-18", end: "2026-12-18", text: "2026-12-18: the Synth acceptance period ends." }),
    e({ start: "2026-12-31", end: "2026-12-31", text: "2026-12-31: the CEO services agreement with Exampleco runs to this date." }),
    e({ start: "2026-12-31", end: "2026-12-31", text: "2026-12-31 (synth_prsu): milestone date for the Synth PRSUs." }),
    e({ start: "2026-12-21", end: "2026-12-21", text: "2026-12-21: annual meeting." }),
  ]);
  assert.deepEqual(got.events.map((x) => [x.date, x.approx, x.type, x.title]), [
    ["2026-12-11", "Mid-December", "Dividend", "The January dividend declaration"],
    ["2026-12-18", null, "Deal", "The Synth acceptance period ends"],
    ["2026-12-21", null, "Meeting", "Annual meeting"],
    ["2026-12-30", "About", "Shares", "Warrant conversions start"],
    ["2026-12-31", null, "Debt", "Synth term loan matures"],
    ["2026-12-31", null, "Management", "The CEO services agreement with Exampleco runs to this date"],
    ["2026-12-31", null, "Shares", "Milestone date for the Synth PRSUs"],
  ]);
  assert.deepEqual(got.recurring.map((r) => r.text), ["Every Monday: weekly 8-K filings (TST)", "The Nov-30 NAV, then monthly (TS2)"],
    "a weekly item of a name already in a weekday line is that line; a monthly one is its own footer line");
  // A weekday named in the wording joins that weekday's line.
  const wd = events([e({ ticker: "TS2", start: "2026-12-10", end: "2026-12-10", text: "2026-12-10: holdings update, then each Friday" })]);
  assert.deepEqual([wd.events.length, wd.recurring.map((r) => [r.weekday, r.tickers])], [0, [[5, ["TS2"]]]]);
});

test("NU-10: a non-Eastern zone stays whole", () => {
  assert.equal(N.withZone("17:00 CET", ["2026-12-18, 17:00 CET: the offer period ends"]), "17:00 CET");
  assert.equal(N.withZone("9:00 CEST", ["at 9:00 CEST"]), "9:00 CEST");
  assert.equal(N.withZone("14:00 BST", ["14:00 BST"]), "14:00 BST");
  assert.equal(N.withZone("5:00 PM EST", ["5:00 PM EST: call"]), "5:00 PM ET");
  assert.equal(N.withZone("10:30 a.m. ET", ["at 10:30 a.m. PT"]), "10:30 a.m. PT");
  const got = events([e({ start: "2026-12-18", end: "2026-12-18", text: "2026-12-18, 17:00 CET: the Synth acceptance period ends." })]).events;
  assert.equal(got[0].time, "17:00 CET");
  const rail = String(N.nextUpRail({ kind: "coverage", today: TODAY, events: got, recurring: [] }, { now: NOW }));
  assert.match(rail, /<span>17:00 CET<\/span>/);
  assert.doesNotMatch(rail, /C ET/);
});

test("NU-11: auxiliary: the excerpt's publication day is never the event date; no stated date, no row", () => {
  const row = (over) => ({ item_id: 1, entity_key: "synthco", entity: "Synthco", status: "public", source_key: "synthco",
    published: "2026-11-24T19:00:00.000Z", nm_first_seen: "2026-11-24T19:30:00.000Z", why: null, excerpt: null, ...over });
  const stamp = (who) => `November 24, 2026 at 2:00 PM EST General EXAMPLETON, Va.--(BUSINESS WIRE)--Nov. 24, 2026-- ${who}`;
  const got = N.auxEvents([
    // The stamp and the dateline are the publication day; the event date follows in the excerpt.
    row({ title: "Synthco to Announce Second Quarter Results and Host Conference Call",
      excerpt: `${stamp("Synthco")} will report its results after the close on Tuesday, December 8, 2026, with a call at 4:30 p.m. ET.` }),
    // Only the publication day in the excerpt: the why is read.
    row({ item_id: 2, entity_key: "widgetco", entity: "Widgetco", title: "Widgetco to Host Investor Day",
      excerpt: `${stamp("Widgetco")} announced an investor day.`, why: "Investor day on December 10, 2026." }),
    // Only the publication day anywhere: no row (the date is never guessed).
    row({ item_id: 3, entity_key: "gadgetco", entity: "Gadgetco", title: "Gadgetco to Participate in Upcoming Investor Conferences",
      excerpt: `${stamp("Gadgetco")} will take part in investor conferences.` }),
    // A date the title states is the event's own.
    row({ item_id: 4, entity_key: "toolco", entity: "Toolco", title: "Toolco to Host Analyst Day on December 9, 2026" }),
  ], { today: TODAY });
  assert.deepEqual(got.map((x) => [x.date, x.key, x.type, x.time]), [
    ["2026-12-08", "synthco", "Earnings", "4:30 p.m. ET"],
    ["2026-12-09", "toolco", "Investor day", null],
    ["2026-12-10", "widgetco", "Investor day", null]]);
  assert.equal(N.eventDate({ title: "Synthco notice", excerpt: stamp("Synthco"), why: null }, "2026-11-24T19:00:00.000Z", "2026-11-24T19:00:00.000Z"), null);
  // Two aux notices of one event merge too.
  const two = N.auxEvents([
    row({ title: "Synthco to Host Investor Day on December 11, 2026" }),
    row({ item_id: 5, title: "Synthco Investor Day to be held on December 11, 2026 at 10:00 a.m. ET" }),
  ], { today: TODAY });
  assert.deepEqual(two.map((x) => [x.date, x.type, x.time]), [["2026-12-11", "Investor day", "10:00 a.m. ET"]]);
});
