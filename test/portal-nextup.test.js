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
//  NU-12 (2026-12-03) Earnings rows need an announced day (no part-of-month, "About" or unconfirmed day), on both tabs,
//        the strip, the rail and See all, with the counts to match; an announced day shows through today (US Eastern)
//        and is gone the next day; once a period's results are out (a released earnings event, a results-release title,
//        an announced day that has passed) no earnings row of that name and period stays; every other row, its order
//        and its links are as before (a snapshot of the code before NU-12); EARNINGS off reads no earnings events.
//  NU-13 Review fixes to NU-12: a released event keeps taking its period's rows for 45 days (the shown rows keep their
//        LIMIT); a graded results release of the company's own sources is a signal with no earnings event (EARNINGS not
//        off); Coverage's final pass takes the notices' signals too; a notice day hedged by its own words ("on or about",
//        "the week of", "around") is no earnings row on either tab; a sheet day is unannounced by words about the day,
//        never by a hedge on the call time or on another event.
// Synthetic entries and rows only (TST, TS2, example.com).
import test from "node:test";
import assert from "node:assert/strict";
import { loadWorkerModule, sessionEnv, sessionCookie, pfetch, spyDb } from "./helpers/portal.js";
import { addItem, addGrade } from "./helpers/d1.js";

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
  // Part-of-month rows: one heading per label, whatever the gold-first and name order would do. (A gold approximate
  // row is an investor day here: an approximate earnings row is no row since NU-12.)
  const parts = events([
    e({ ticker: "TST", precision: "part", start: "2026-12-01", end: "2026-12-15", text: "Synth investor day: early to mid December 2026" }),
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
    n({ ticker: "TS2", start: "2026-12-03", end: "2026-12-03", item_id: 14, text: "Testco Two sets its investor day for December 3, 2026" }),
  ]).events;
  assert.deepEqual(got.map((x) => [x.date, x.ticker, x.type, x.title, x.time]), [
    [TODAY, "TST", "Earnings", "Q2 FY2027 results and call", "5:00 PM ET"],
    ["2026-12-03", "TS2", "Investor day", "Testco Two's Investor Day", null]]);
  assert.ok(got[0].href, "the merged row links to one of its notices");
  // Quarters that disagree, or a full year, are not derived: the shorter clean title stays.
  assert.equal(N.earningsTitle(["TST Q2 2027 results", "TST Third Quarter 2027 Earnings Call"]), null);
  assert.equal(N.earningsTitle(["TST Q4 and full-year 2026 results", "TST Q4 2026 call"]), null);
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
    e({ ticker: "TS2", precision: "part", start: "2026-12-01", end: "2026-12-15", approx: true, text: "About early to mid-December 2026: the holdings update, then monthly." }),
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
  assert.deepEqual(got.recurring.map((r) => r.text), ["Every Monday: weekly 8-K filings (TST)", "The holdings update, then monthly (TS2)"],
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
    row({ item_id: 4, entity_key: "toolco", entity: "Toolco", title: "Toolco will hold an analyst day on December 9, 2026" }),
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

// --- NU-12: earnings rows need an announced day; none once the period's results are out ---------------------------------
const DAY3 = "2026-12-03";
const NOW3 = Date.parse("2026-12-03T12:00:00Z"); // 07:00 ET
const n = (over) => ({ ticker: "TST", kind: "graded_notice", precision: "day", confirmed: true, ...over });
const ev3 = (entries, opts = {}) => N.coverageEvents(entries, { today: DAY3, tickers: ["TST", "TS2"], ...opts });
const covTitles = (list) => list.map((x) => [x.date, x.ticker, x.type, x.title]);

// A mixed coverage fixture: approximate earnings (a part of the month, an "About" day), an announced notice that replaces
// a sheet day, a notice day that has passed with a later sheet day of its period, and other types (approximate ones too).
const MIXED = [
  e({ precision: "part", start: "2026-12-01", end: "2026-12-20", text: "Q2 FY2027 results: (q2_fy27_print): early to mid December 2026, date not confirmed." }),
  e({ ticker: "TS2", start: "2026-12-10", end: "2026-12-10", approx: true, text: "About 2026-12-10: Q3 results and call." }),
  e({ ticker: "TS2", precision: "part", start: "2026-12-11", end: "2026-12-20", text: "Mid-December 2026: the January dividend declaration." }),
  e({ start: "2026-12-15", end: "2026-12-15", approx: true, text: "About 2026-12-15: lock-up expiry for 45M shares" }),
  e({ start: "2026-12-09", end: "2026-12-09", text: "2026-12-09: Investor Day in Synthville" }),
  n({ ticker: "TS2", start: "2026-12-08", end: "2026-12-08", item_id: 21, time: "5:15 p.m. ET", text: "Testco Two to Report Second Quarter 2027 Results on December 8, 2026 at 5:15 p.m. ET" }),
  e({ ticker: "TS2", start: "2026-12-08", end: "2026-12-08", text: "2026-12-08: Q2 FY2027 results and call" }),
  n({ start: "2026-12-02", end: "2026-12-02", item_id: 22, text: "Testco to Announce Q2 FY2027 Results on December 2, 2026" }),
  e({ start: "2026-12-18", end: "2026-12-18", text: "2026-12-18: Q2 FY2027 results" }),
  { ticker: "TST", kind: "catalyst", precision: "day", recur: { weekday: 1 }, text: "Every Monday: weekly 8-K (treasury)." },
  e({ ticker: "TS2", start: "2026-12-21", end: "2026-12-21", text: "2026-12-21: annual meeting." }),
  e({ precision: "part", start: "2026-12-21", end: "2026-12-31", text: "Late December 2026: special meeting of shareholders" }),
  e({ ticker: "TS2", start: "2026-12-29", end: "2026-12-29", text: "2026-12-29: Synth term loan matures." }),
];
// MIXED through the code before NU-12 (coverageEvents at 7d6944d), row for row.
const row0 = { approx: null, time: null, confirmed: false, part: null, pk: "", href: null };
const BEFORE = [
  { ...row0, date: "2026-12-03", approx: "Early to mid-December", ticker: "TST", key: "TST", name: "TST", type: "Earnings", title: "Q2 FY2027 results", part: ["2026-12-01", "2026-12-20"], pk: "2026-12|1|0" },
  { ...row0, date: "2026-12-08", ticker: "TS2", key: "TS2", name: "TS2", type: "Earnings", title: "Testco Two to Report Second Quarter 2027 Results", time: "5:15 p.m. ET", confirmed: true, href: "/p/item?kind=coverage&id=21" },
  { ...row0, date: "2026-12-09", ticker: "TST", key: "TST", name: "TST", type: "Investor day", title: "Investor Day in Synthville" },
  { ...row0, date: "2026-12-10", approx: "About", ticker: "TS2", key: "TS2", name: "TS2", type: "Earnings", title: "Q3 results and call" },
  { ...row0, date: "2026-12-11", approx: "Mid-December", ticker: "TS2", key: "TS2", name: "TS2", type: "Dividend", title: "The January dividend declaration", part: ["2026-12-11", "2026-12-20"], pk: "2026-12|1|1" },
  { ...row0, date: "2026-12-15", approx: "About", ticker: "TST", key: "TST", name: "TST", type: "Shares", title: "Lock-up expiry for 45M shares" },
  { ...row0, date: "2026-12-18", ticker: "TST", key: "TST", name: "TST", type: "Earnings", title: "Q2 FY2027 results" },
  { ...row0, date: "2026-12-21", ticker: "TS2", key: "TS2", name: "TS2", type: "Meeting", title: "Annual meeting" },
  { ...row0, date: "2026-12-21", approx: "Late-December", ticker: "TST", key: "TST", name: "TST", type: "Meeting", title: "Special meeting of shareholders", part: ["2026-12-21", "2026-12-31"], pk: "2026-12|2|2" },
  { ...row0, date: "2026-12-29", ticker: "TS2", key: "TS2", name: "TS2", type: "Debt", title: "Synth term loan matures" },
];
// The rows NU-12 removes from MIXED: both approximate earnings rows, and the sheet day of the period whose announced day passed.
const GONE = (x) => x.type === "Earnings" && (x.approx !== null || (x.ticker === "TST" && x.date === "2026-12-18"));

test("NU-12: an approximate earnings row is no row on the strip, the rail or See all; every other row is as before", () => {
  const got = ev3(MIXED);
  assert.equal(BEFORE.filter(GONE).length, 3);
  assert.deepEqual(got.events, BEFORE.filter((x) => !GONE(x)), "the rows before, in their order, with their links, less the removed ones");
  assert.deepEqual(got.recurring, [{ weekday: 1, tickers: ["TST"], text: "Every Monday: weekly 8-K filings (TST)" }]);
  // Approximate rows of the other concrete types stay as they were; the announced earnings notice stays with its link.
  assert.deepEqual(got.events.filter((x) => x.approx).map((x) => [x.type, x.approx]), [["Dividend", "Mid-December"], ["Shares", "About"], ["Meeting", "Late-December"]]);
  assert.equal(got.events.find((x) => x.type === "Earnings").href, "/p/item?kind=coverage&id=21");
  // Rendering: what the remaining rows rendered as before, and the counts next to "Next up · 30 days" follow.
  const nu = { kind: "coverage", today: DAY3, events: got.events, recurring: got.recurring };
  const was = { ...nu, events: BEFORE.filter((x) => !GONE(x)) };
  const rail = String(N.nextUpRail(nu, { now: NOW3 }));
  const { strip, sheet } = N.nextUpStrip(nu, { now: NOW3 });
  assert.equal(rail, String(N.nextUpRail(was, { now: NOW3 })));
  assert.equal(String(strip), String(N.nextUpStrip(was, { now: NOW3 }).strip));
  assert.equal(String(sheet), String(N.nextUpStrip(was, { now: NOW3 }).sheet));
  assert.match(rail, /<h3>Next up · 30 days<\/h3><span class="nu-ct" aria-label="7 events">7<\/span>/);
  assert.match(String(strip), /<h3>Next up · 30 days<\/h3><span class="nu-ct">7<\/span>/);
  assert.match(String(sheet), /Next up <span class="nu-ct">7<\/span>/);
  assert.equal((String(sheet).match(/class="nu-row/g) || []).length, 7, "See all lists 7 rows");
  assert.equal((String(strip).match(/<a class="ec[^"]*" href="#nu-sheet" data-sheet="\d+"/g) || []).length, 7);
  // The first card is the announced earnings day, not a part-of-month earnings window.
  assert.match(String(strip), /data-sheet="0" role="listitem">\s*<span class="db"><span class="m">Dec<\/span><span class="d">8<\/span>[\s\S]*?Testco Two to Report Second Quarter 2027 Results/);
  for (const html of [rail, String(strip), String(sheet)]) {
    assert.doesNotMatch(html, /Q2 FY2027 results|Q3 results and call|Early–mid|Early to mid-December/);
  }
  // Before NU-12 the same fixture showed 10 rows, the first an "Early–mid" earnings window.
  const old = N.nextUpStrip({ ...nu, events: BEFORE }, { now: NOW3 }).strip;
  assert.match(String(old), /<span class="nu-ct">10<\/span>/);
  assert.match(String(old), /data-sheet="0" role="listitem">\s*<span class="db"><span class="m">Dec<\/span><span class="d sm xs">Early–mid<\/span><span class="w">approx<\/span>/);
});

test("NU-12: an earnings row needs an announced day: a plain day, a notice or an earnings event; never a window, About or unconfirmed", () => {
  const got = ev3([
    e({ start: "2026-12-10", end: "2026-12-10", text: "2026-12-10, after the close: Q3 FY27 results (quarter ended 2026-10-31), resolves:q3_fy27_print." }),
    e({ ticker: "TS2", start: "2026-12-11", end: "2026-12-11", text: "2026-12-11: Q2 FY2027 results (date not confirmed)." }),
    e({ ticker: "TS2", start: "2026-12-14", end: "2026-12-14", text: "2026-12-14: Q2 FY2027 results, tentatively." }),
    e({ ticker: "TS2", start: "2026-12-12", end: "2026-12-12", approx: true, text: "About 2026-12-12: Q2 FY2027 results" }),
    e({ ticker: "TS2", precision: "part", start: "2026-12-11", end: "2026-12-20", text: "Q2 FY2027 results: mid-December 2026." }),
    e({ ticker: "TS2", precision: "part", start: "2027-01-01", end: "2027-01-10", text: "Early January 2027: Q4 earnings-date notice (group:earnings_calendar)." }),
    e({ ticker: "TS2", start: "2026-12-16", end: "2026-12-16", text: "2026-12-16: annual meeting, date not confirmed." }),
    e({ ticker: "TS2", precision: "part", start: "2026-12-11", end: "2026-12-20", text: "Mid-December 2026: Synth Conference in Exampleton." }),
    n({ ticker: "TS2", start: "2026-12-17", end: "2026-12-17", item_id: 31, text: "Testco Two to Report Second Quarter Fiscal 2027 Results on December 17, 2026" }),
  ]).events;
  assert.deepEqual(got.map((x) => [x.date, x.ticker, x.type, x.approx, x.title]), [
    ["2026-12-10", "TST", "Earnings", null, "Q3 FY27 results"],
    ["2026-12-11", "TS2", "Conference", "Mid-December", "Synth Conference in Exampleton"],
    ["2026-12-16", "TS2", "Meeting", null, "Annual meeting, date not confirmed"],
    ["2026-12-17", "TS2", "Earnings", null, "Testco Two to Report Second Quarter Fiscal 2027 Results"],
  ], "only the plain day and the notice are earnings rows; an approximate conference and an unconfirmed meeting stay");
  // An expected earnings event is an announced day (NU-5); its row stays.
  const rows = [{ id: 1, subject: "TST", pipeline: "coverage", state: "expected", period_label: "Q2 FY2027", expected_date: "2026-12-12", expected_time: "after the close", call_at: null }];
  assert.deepEqual(N.earningsEvents(rows, { today: DAY3, tickers: ["TST"] }).map((x) => [x.date, x.title]), [["2026-12-12", "Q2 FY2027 results"]]);
  assert.deepEqual(N.earningsSignals(rows, DAY3), [], "an expected day still ahead is no signal");
});

// A graded coverage date notice (as calendar.js gradedNotices reads them) and an earnings event, in a real D1.
async function covNotice(env, ticker, title) {
  const id = await addItem(env.DB, { ticker, title, source_key: "syn_ir", url: `https://example.com/nu12/${ticker}/${encodeURIComponent(title).slice(0, 40)}`,
    published: "2026-11-18T13:00:00.000Z", nm_first_seen: "2026-11-18T13:05:00.000Z", ingested_at: "2026-11-18T13:06:00.000Z" });
  await addGrade(env.DB, id, { score: 75, flags: JSON.stringify(["reason:calendar_card", "group:earnings_calendar"]) });
  return id;
}
function earnEvent(env, over) {
  const r = { watch_id: 1, pipeline: "coverage", subject: "TST", period_key: "FY2027Q2", period_label: "Second Quarter Fiscal 2027", state: "expected",
    expected_date: null, expected_time: null, release_at: null, call_at: null, call_at_source: null, ...over };
  env.DB.db.prepare(`INSERT INTO earnings_events (watch_id, pipeline, subject, period_key, period_label, state, expected_date, expected_time, release_at,
      call_at, call_at_source, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '2026-11-18T00:00:00Z', '2026-11-18T00:00:00Z')`)
    .run(r.watch_id, r.pipeline, r.subject, r.period_key, r.period_label, r.state, r.expected_date, r.expected_time, r.release_at, r.call_at, r.call_at_source);
}
const load = (env, now, kind = "coverage", extra = {}) => N.loadNextUp({ env: { ...env, ...extra }, now, tickers: ["TST", "TS2"] }, kind);

test("NU-12: an announced earnings day shows through that day in US Eastern time and is gone the next morning", async () => {
  const env = sessionEnv();
  await covNotice(env, "TST", "Testco to Report Second Quarter Fiscal 2027 Results on December 2, 2026 at 4:05 p.m. ET");
  await covNotice(env, "TS2", "Testco Two to Report Third Quarter 2026 Results on December 3, 2026");
  const at = async (iso) => { const nu = await load(env, Date.parse(iso)); return [nu.today, nu.events.map((x) => [x.date, x.ticker])]; };
  // 20:00 ET on 2 December is already 3 December in UTC: the day is the Eastern one.
  assert.deepEqual(await at("2026-12-03T01:00:00Z"), ["2026-12-02", [["2026-12-02", "TST"], ["2026-12-03", "TS2"]]]);
  assert.deepEqual(await at("2026-12-03T04:59:00Z"), ["2026-12-02", [["2026-12-02", "TST"], ["2026-12-03", "TS2"]]]);
  // Midnight ET: yesterday's evening release has no card; today's announced day shows.
  assert.deepEqual(await at("2026-12-03T05:00:00Z"), ["2026-12-03", [["2026-12-03", "TS2"]]]);
  assert.deepEqual(await at("2026-12-03T12:00:00Z"), ["2026-12-03", [["2026-12-03", "TS2"]]]);
  const nu = await load(env, NOW3);
  assert.match(String(N.nextUpStrip(nu, { now: NOW3 }).strip), /<h3>Next up · 30 days<\/h3><span class="nu-ct">1<\/span>/);
});

test("NU-12 released: an earnings event released or later takes its name's earnings rows of that period; EARNINGS off, detect, summarize", async () => {
  const seed = async (state) => {
    const env = sessionEnv();
    await covNotice(env, "TST", "Testco to Report Second Quarter Fiscal 2027 Results on December 3, 2026 at 4:05 p.m. ET");
    await covNotice(env, "TST", "Testco to Host Investor Day on December 10, 2026");
    await covNotice(env, "TS2", "Testco Two to Report Third Quarter 2026 Results on December 8, 2026");
    // Released before the open today; the call is this afternoon.
    earnEvent(env, { state, expected_date: DAY3, release_at: state === "expected" ? null : "2026-12-03T11:30:00Z", call_at: "2026-12-03T21:30:00Z", call_at_source: "notice" });
    auxNotice(env, 41, "Syn Widget to Report Second Quarter 2027 Results on December 3, 2026");
    auxNotice(env, 42, "Syn Widget to Host Investor Day on December 10, 2026");
    auxNotice(env, 43, "Syn Widget to Report Fourth Quarter Results in Mid-December");
    earnEvent(env, { watch_id: 2, pipeline: "aux", subject: "syn_w", period_label: "Second Quarter 2027", state, expected_date: DAY3,
      release_at: state === "expected" ? null : "2026-12-03T11:30:00Z", call_at: "2026-12-03T21:30:00Z", call_at_source: "notice" });
    return env;
  };
  const rowsOf = (nu) => nu.events.map((x) => [x.date, x.key, x.type]);
  for (const mode of ["detect", "summarize"]) {
    const env = await seed("released");
    const spy = spyDb(env.DB);
    const cov = await load({ ...env, DB: spy }, NOW3, "coverage", { EARNINGS: mode });
    assert.deepEqual(rowsOf(cov), [["2026-12-08", "TS2", "Earnings"], ["2026-12-10", "TST", "Investor day"]], `${mode}: the released name's earnings row is gone`);
    assert.equal(spy.seen.filter((s) => /FROM earnings_events/.test(s)).length, 1, `${mode}: one earnings read, as before`);
    const aux = await load(env, NOW3, "aux", { EARNINGS: mode });
    assert.deepEqual(rowsOf(aux), [["2026-12-10", "syn_w", "Investor day"]], `${mode}: aux too`);
    const { strip, sheet } = N.nextUpStrip(aux, { now: NOW3 });
    assert.match(String(strip), /<h3>Next up · 30 days<\/h3><span class="nu-ct">1<\/span>/);
    assert.match(String(N.nextUpRail(aux, { now: NOW3 })), /aria-label="1 events">1<\/span>/);
    assert.doesNotMatch(`${strip}${sheet}`, /Second Quarter|Fourth Quarter|approx/, "aux: no released row and no approximate one");
    // The same rows with the event still expected: every row stays.
    const exp = await seed("expected");
    assert.deepEqual(rowsOf(await load(exp, NOW3, "coverage", { EARNINGS: mode })),
      [["2026-12-03", "TST", "Earnings"], ["2026-12-08", "TS2", "Earnings"], ["2026-12-10", "TST", "Investor day"]]);
    assert.deepEqual(rowsOf(await load(exp, NOW3, "aux", { EARNINGS: mode })), [["2026-12-03", "syn_w", "Earnings"], ["2026-12-10", "syn_w", "Investor day"]]);
  }
  // EARNINGS off: no earnings_events read at all (as before), so no such signal; the notices stand.
  const env = await seed("released");
  for (const kind of ["coverage", "aux"]) {
    const spy = spyDb(env.DB);
    const nu = await load({ ...env, DB: spy }, NOW3, kind);
    assert.equal(spy.seen.length, 1, `${kind}: one read`);
    assert.ok(!spy.seen.some((s) => /earnings_events/.test(s)), `${kind}: no earnings read`);
    assert.equal(nu.events.filter((x) => x.type === "Earnings" && x.date === DAY3).length, 1, `${kind}: the notice row stays`);
  }
  // Sheet rows: a dated one of the period, whatever its day, and an approximate one; another period or name stays.
  const sheet = [
    e({ start: "2026-12-18", end: "2026-12-18", text: "2026-12-18: Q2 FY2027 results" }),
    e({ precision: "part", start: "2026-12-11", end: "2026-12-20", text: "Q2 FY2027 results: mid-December 2026" }),
    e({ ticker: "TS2", start: "2026-12-18", end: "2026-12-18", text: "2026-12-18: Q2 FY2027 results" }),
    e({ start: "2026-12-28", end: "2026-12-28", text: "2026-12-28: Q3 FY2027 results" }),
  ];
  // Released yesterday evening: the earnings read still returns it this morning (its call is after UTC midnight yesterday).
  const released = [{ id: 7, subject: "TST", pipeline: "coverage", state: "transcript_missing", period_label: "Second Quarter Fiscal 2027",
    expected_date: "2026-12-02", release_at: "2026-12-02T21:05:00.000Z", call_at: "2026-12-02T21:30:00.000Z", call_at_source: "release" }];
  assert.deepEqual(N.earningsSignals(released, DAY3), [{ key: "TST", date: "2026-12-02", period: { q: 2, fy: 2027 }, strong: true }]);
  assert.deepEqual(covTitles(ev3(sheet, { signals: N.earningsSignals(released, DAY3) }).events),
    [["2026-12-18", "TS2", "Earnings", "Q2 FY2027 results"], ["2026-12-28", "TST", "Earnings", "Q3 FY2027 results"]]);
  assert.deepEqual(covTitles(ev3(sheet).events),
    [["2026-12-18", "TS2", "Earnings", "Q2 FY2027 results"], ["2026-12-18", "TST", "Earnings", "Q2 FY2027 results"], ["2026-12-28", "TST", "Earnings", "Q3 FY2027 results"]],
    "without the signal the dated row stays (the approximate one never shows)");
  const live = sessionEnv();
  earnEvent(live, { state: "transcript_missing", expected_date: "2026-12-02", release_at: "2026-12-02T21:05:00.000Z", call_at: "2026-12-02T21:30:00.000Z", call_at_source: "release" });
  await covNotice(live, "TST", "Testco to Report Second Quarter Fiscal 2027 Results on December 10, 2026");
  assert.deepEqual(rowsOf(await load(live, NOW3, "coverage", { EARNINGS: "detect" })), [], "a notice day of a released period goes too");
  assert.deepEqual(rowsOf(await load(live, NOW3, "coverage")), [["2026-12-10", "TST", "Earnings"]]);
});

test("NU-12 release: a results-release title already read takes its name's earnings rows of that period", async () => {
  // Coverage: a graded notice whose title is the release itself (its own row goes too, as its results are out).
  const release = n({ start: DAY3, end: DAY3, item_id: 51, text: "Testco Reports Second Quarter Fiscal 2027 Results; Conference Call Today" });
  const rows = [
    e({ start: "2026-12-18", end: "2026-12-18", text: "2026-12-18: Q2 FY2027 results" }),
    e({ precision: "part", start: "2026-12-11", end: "2026-12-20", text: "Q2 FY2027 results: mid-December 2026" }),
    e({ start: "2026-12-09", end: "2026-12-09", text: "2026-12-09: Investor Day in Synthville" }),
    e({ ticker: "TS2", start: "2026-12-18", end: "2026-12-18", text: "2026-12-18: Q2 FY2027 results" }),
  ];
  assert.deepEqual(N.noticeSignals([release], DAY3), [{ key: "TST", date: DAY3, period: { q: 2, fy: 2027 }, strong: true }]);
  assert.deepEqual(covTitles(ev3([release, ...rows]).events),
    [["2026-12-09", "TST", "Investor day", "Investor Day in Synthville"], ["2026-12-18", "TS2", "Earnings", "Q2 FY2027 results"]]);
  assert.deepEqual(covTitles(ev3(rows).events), [["2026-12-09", "TST", "Investor day", "Investor Day in Synthville"],
    ["2026-12-18", "TS2", "Earnings", "Q2 FY2027 results"], ["2026-12-18", "TST", "Earnings", "Q2 FY2027 results"]], "without it the dated row stays");
  // Auxiliary: a release title among the aux notice rows read (45 days back), dated by its ET publication day.
  const env = sessionEnv();
  auxNotice(env, 51, "Syn Widget to Host Third Quarter 2026 Earnings Call on December 8, 2026");
  auxNotice(env, 52, "Syn Widget to Host Investor Day on December 10, 2026");
  const before = await load(env, NOW3, "aux");
  assert.deepEqual(before.events.map((x) => [x.date, x.type]), [["2026-12-08", "Earnings"], ["2026-12-10", "Investor day"]]);
  auxNotice(env, 53, "Syn Widget Reports Third Quarter 2026 Results", "2026-12-03T02:10:00.000Z");
  assert.deepEqual(N.releaseSignals([{ entity_key: "syn_w", title: "Syn Widget Reports Third Quarter 2026 Results", published: "2026-12-03T02:10:00.000Z" }]),
    [{ key: "syn_w", date: "2026-12-02", period: { q: 3, fy: 2026 }, strong: true }], "21:10 ET on 2 December");
  const after = await load(env, NOW3, "aux");
  assert.deepEqual(after.events.map((x) => [x.date, x.type]), [["2026-12-10", "Investor day"]]);
  assert.match(String(N.nextUpStrip(after, { now: NOW3 }).strip), /<span class="nu-ct">1<\/span>/);
});

test("NU-12 passed: an announced results day before today takes the sheet rows of its period, never a notice", () => {
  const passed = n({ start: "2026-12-02", end: "2026-12-02", item_id: 61, text: "Testco to Announce Q2 FY2027 Results on December 2, 2026" });
  const rows = [
    e({ start: "2026-12-18", end: "2026-12-18", text: "2026-12-18: Q2 FY2027 results" }),
    e({ start: "2026-12-28", end: "2026-12-28", text: "2026-12-28: Q3 FY2027 results" }),
    e({ start: "2026-12-21", end: "2026-12-21", text: "2026-12-21: results and call" }),
    n({ start: "2026-12-09", end: "2026-12-09", item_id: 62, text: "Testco to Report Q2 FY2027 Results on December 9, 2026" }),
    e({ ticker: "TS2", start: "2026-12-18", end: "2026-12-18", text: "2026-12-18: Q2 FY2027 results" }),
  ];
  assert.deepEqual(N.noticeSignals([passed], DAY3), [{ key: "TST", date: "2026-12-02", period: { q: 2, fy: 2027 }, strong: false }]);
  const kept = [["2026-12-09", "TST", "Earnings", "Testco to Report Q2 FY2027 Results"], ["2026-12-18", "TS2", "Earnings", "Q2 FY2027 results"],
    ["2026-12-21", "TST", "Earnings", "Results and call"], ["2026-12-28", "TST", "Earnings", "Q3 FY2027 results"]];
  assert.deepEqual(covTitles(ev3([passed, ...rows]).events), kept, "a later notice of the period (a moved date), another period, no period: kept");
  assert.deepEqual(covTitles(ev3(rows).events), [kept[0], kept[1], ["2026-12-18", "TST", "Earnings", "Q2 FY2027 results"], kept[2], kept[3]], "without it the row stays");
  // An expected earnings event whose day is before today (the earnings read returns it the day after) is the same signal.
  const expected = [{ id: 8, subject: "TST", pipeline: "coverage", state: "expected", period_label: "Q2 FY2027", expected_date: "2026-12-02",
    call_at: "2026-12-02T21:30:00.000Z", call_at_source: "notice" }];
  assert.deepEqual(N.earningsSignals(expected, DAY3), [{ key: "TST", date: "2026-12-02", period: { q: 2, fy: 2027 }, strong: false }]);
  assert.deepEqual(covTitles(ev3(rows, { signals: N.earningsSignals(expected, DAY3) }).events), kept);
  // A weak signal never takes a row after the merge (a notice or an earnings event).
  assert.deepEqual(N.withoutReported([{ key: "TST", date: "2026-12-09", type: "Earnings", title: "Q2 FY2027 results" }], N.earningsSignals(expected, DAY3)).length, 1);
});

test("NU-12: one period: the quarter (and the year when both name one); a row or signal with none, a print within 3 days", () => {
  assert.deepEqual(N.periodOf("Q2 FY2027 results"), { q: 2, fy: 2027 });
  assert.deepEqual(N.periodOf("Testco to Report Second Quarter Fiscal 2027 Results on December 2, 2026"), { q: 2, fy: 2027 });
  assert.deepEqual(N.periodOf("Q3 FY27 results (quarter ended 2026-10-31)"), { q: 3, fy: 2027 });
  assert.deepEqual(N.periodOf("Testco to Report Third Quarter Results on December 9, 2026"), { q: 3, fy: null }, "a date's year is no period year");
  assert.deepEqual(N.periodOf("Second quarter results in December 2026"), { q: 2, fy: null });
  assert.deepEqual(N.periodOf("Q4/FY2026 results and FY2027 guidance"), { q: 4, fy: 2026 });
  assert.deepEqual(N.periodOf("Q4 and full-year 2026 results"), { q: 4, fy: 2026 });
  assert.deepEqual(N.periodOf("FY2026 results and the 20-F"), { q: 4, fy: 2026 });
  assert.equal(N.periodOf("Testco to Host Earnings Call on December 9, 2026"), null);
  assert.equal(N.periodOf("Quarterly results and call"), null);
  const sig = [{ key: "TST", date: DAY3, period: { q: 2, fy: 2027 }, strong: true }];
  const r = (date, title, over = {}) => ({ key: "TST", date, type: "Earnings", title, ...over });
  const list = [r("2026-12-04", "Testco to Report Results"), r("2026-12-07", "Testco to Report Results"), r("2026-12-04", "Q3 FY2027 results"),
    r("2026-12-04", "Second quarter results"), r("2026-12-04", "Q2 FY2026 results"), r("2026-12-04", "Investor day", { type: "Investor day" }),
    r("2026-12-04", "Q2 FY2027 results", { key: "TS2" })];
  assert.deepEqual(N.withoutReported(list, sig).map((x) => [x.key, x.date, x.title]), [["TST", "2026-12-07", "Testco to Report Results"],
    ["TST", "2026-12-04", "Q3 FY2027 results"], ["TST", "2026-12-04", "Q2 FY2026 results"], ["TST", "2026-12-04", "Investor day"], ["TS2", "2026-12-04", "Q2 FY2027 results"]]);
  // A signal with no period: a print within 3 days only.
  assert.deepEqual(N.withoutReported([r("2026-12-05", "Q2 FY2027 results"), r("2026-12-10", "Q2 FY2027 results")], [{ ...sig[0], period: null }]).map((x) => x.date), ["2026-12-10"]);
  assert.equal(N.withoutReported(list, []), list, "no signal, the same list");
});

// --- NU-13: review fixes to NU-12 ----------------------------------------------------------------------------------------
const { CALENDAR } = await imp("calendar.generated.js");
// Synthetic sheet entries in the bundled calendar for one test, taken out again after it.
async function withSheet(entries, fn) {
  CALENDAR.push(...entries);
  try { return await fn(); } finally { for (const x of entries) CALENDAR.splice(CALENDAR.indexOf(x), 1); }
}
// A coverage item graded for its own ticker (flags as a results grade; nothing calendar-flagged).
async function covItem(env, ticker, title, published, { seen = published, role = null, grade = {} } = {}) {
  const id = await addItem(env.DB, { ticker, title, role, source_key: "syn_ir", url: `https://example.com/nu13/${ticker}/${encodeURIComponent(title).slice(0, 48)}`,
    published, nm_first_seen: seen, ingested_at: seen });
  return addGrade(env.DB, id, { score: 85, event_type: "results", flags: JSON.stringify(["group:earnings"]), ...grade });
}
const keys = (nu) => nu.events.map((x) => [x.date, x.key, x.type]);

test("NU-13 released: a released event keeps taking its period's rows for 45 days, not only the morning after; the shown rows keep their LIMIT", async () => {
  const env = sessionEnv();
  earnEvent(env, { state: "transcript_missing", expected_date: "2026-12-02", release_at: "2026-12-02T21:05:00.000Z", call_at: "2026-12-02T21:30:00.000Z", call_at_source: "release" });
  await covNotice(env, "TST", "Testco to Report Second Quarter Fiscal 2027 Results on December 10, 2026");
  await covNotice(env, "TS2", "Testco Two to Report Second Quarter Fiscal 2027 Results on December 15, 2026");
  earnEvent(env, { watch_id: 2, pipeline: "aux", subject: "syn_w", period_label: "Second Quarter 2027", state: "transcript_missing", expected_date: "2026-12-02",
    release_at: "2026-12-02T21:05:00.000Z", call_at: "2026-12-02T21:30:00.000Z", call_at_source: "release" });
  auxNotice(env, 91, "Syn Widget to Report Second Quarter 2027 Results on December 10, 2026");
  auxNotice(env, 92, "Syn Widget to Host Investor Day on December 21, 2026");
  const sheet = [e({ start: "2026-12-18", end: "2026-12-18", text: "2026-12-18: Q2 FY2027 results" }),
    e({ start: "2026-12-21", end: "2026-12-21", text: "2026-12-21: Investor Day in Synthville" })];
  await withSheet(sheet, async () => {
    for (const iso of ["2026-12-03T12:00:00Z", "2026-12-04T03:00:00Z", "2026-12-04T12:00:00Z", "2026-12-06T12:00:00Z", "2026-12-09T15:00:00Z"]) {
      const at = Date.parse(iso);
      assert.deepEqual(keys(await load(env, at, "coverage", { EARNINGS: "detect" })), [["2026-12-15", "TS2", "Earnings"], ["2026-12-21", "TST", "Investor day"]], iso);
      assert.deepEqual(keys(await load(env, at, "aux", { EARNINGS: "detect" })), [["2026-12-21", "syn_w", "Investor day"]], `aux ${iso}`);
    }
    // EARNINGS off reads no earnings event: the notice and the sheet day of the period stand (the request's own limit).
    assert.deepEqual(keys(await load(env, Date.parse("2026-12-06T12:00:00Z"))),
      [["2026-12-10", "TST", "Earnings"], ["2026-12-15", "TS2", "Earnings"], ["2026-12-18", "TST", "Earnings"], ["2026-12-21", "TST", "Investor day"]]);
  });
  // A wider read never pushes a shown row out of the LIMIT: the shown window comes first, in id order, then older rows.
  const many = sessionEnv();
  earnEvent(many, { subject: "TS2", period_key: "FY2026Q3", period_label: "Q3 FY2026", expected_date: "2026-12-12" });
  for (let i = 0; i < 205; i++) {
    earnEvent(many, { subject: "TS9", period_key: `P${i}`, period_label: "Q1 FY2027", state: "transcript_missing", expected_date: "2026-11-20",
      release_at: "2026-11-20T21:00:00.000Z", call_at: "2026-11-20T21:30:00.000Z", call_at_source: "release" });
  }
  earnEvent(many, { subject: "TST", period_key: "FY2027Q3", period_label: "Q3 FY2027", expected_date: "2026-12-14" });
  assert.deepEqual(keys(await load(many, NOW3, "coverage", { EARNINGS: "detect" })), [["2026-12-12", "TS2", "Earnings"], ["2026-12-14", "TST", "Earnings"]]);
  const raw = many.DB.db.prepare(N.NEXT_EARNINGS_SQL).all("2026-10-19T00:00:00.000Z", "2027-01-04T00:00:00.000Z", "2026-10-19", "2027-01-03", "coverage",
    "2026-12-02T00:00:00.000Z", DAY3);
  assert.equal(raw.length, 200);
  assert.deepEqual(raw.slice(0, 3).map((r) => [r.subject, r.cur]), [["TS2", 1], ["TST", 1], ["TS9", 0]]);
  assert.ok(raw[2].id > raw[3].id, "older rows newest first");
});

test("NU-13 release: a graded results release of the company's own sources takes its period's rows with no earnings event", async () => {
  const env = sessionEnv();
  await covItem(env, "TST", "Testco Reports Second Quarter Fiscal 2027 Results", "2026-12-02T21:05:00.000Z");
  await covNotice(env, "TST", "Testco to Report Second Quarter Fiscal 2027 Results on December 10, 2026");
  await covNotice(env, "TS2", "Testco Two to Report Second Quarter Fiscal 2027 Results on December 11, 2026");
  // No signal for TS2: a rival source's release, a grade marked off_entity or out_of_scope, a release published long ago.
  await covItem(env, "TS2", "Peerco Reports Second Quarter Fiscal 2027 Results", "2026-12-02T21:00:00.000Z", { role: "rival" });
  await covItem(env, "TS2", "Otherco Reports Second Quarter Fiscal 2027 Results", "2026-12-02T21:00:00.000Z", { grade: { event_type: "off_entity", score: 5 } });
  const oos = await addItem(env.DB, { ticker: "TS2", title: "Farco Reports Second Quarter Fiscal 2027 Results", source_key: "syn_ir", url: "https://example.com/nu13/oos",
    published: "2026-12-02T21:00:00.000Z", nm_first_seen: "2026-12-02T21:00:00.000Z", ingested_at: "2026-12-02T21:00:00.000Z" });
  const g = env.DB.db.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, rung, event_type, why, read_source, confidence, flags, graded_at)
    VALUES (?, 'TS2', 'run-1', 'r-test', 'm', 5, 'reject', 'out_of_scope', 'commentary', 'why', 1, 0.8, '[]', '2026-12-02T21:30:00.000Z')`).run(oos).lastInsertRowid;
  env.DB.db.prepare("UPDATE items SET state = 'graded', grade_id = ? WHERE id = ?").run(g, oos);
  await covItem(env, "TS2", "Testco Two Reports Second Quarter Results", "2026-09-20T20:00:00.000Z", { seen: "2026-12-02T12:00:00.000Z" });
  const sheet = [e({ start: "2026-12-18", end: "2026-12-18", text: "2026-12-18: Q2 FY2027 results" }),
    e({ start: "2026-12-09", end: "2026-12-09", text: "2026-12-09: Investor Day in Synthville" })];
  await withSheet(sheet, async () => {
    for (const mode of ["detect", "summarize"]) {
      const spy = spyDb(env.DB);
      assert.deepEqual(keys(await load({ ...env, DB: spy }, NOW3, "coverage", { EARNINGS: mode })),
        [["2026-12-09", "TST", "Investor day"], ["2026-12-11", "TS2", "Earnings"]], mode);
      assert.equal(spy.seen.length, 3, `${mode}: notices, earnings, releases`);
      assert.match(spy.seen[1], /FROM earnings_events e LEFT JOIN earnings_watch w/);
      assert.match(spy.seen[2], /FROM items i JOIN grades g ON g\.id = i\.grade_id/);
      assert.match(spy.seen[2], /LIMIT 200$/);
    }
    // EARNINGS off: one read, as before, so the release is no signal there; the rows stand.
    const spy = spyDb(env.DB);
    assert.deepEqual(keys(await load({ ...env, DB: spy }, NOW3)),
      [["2026-12-09", "TST", "Investor day"], ["2026-12-10", "TST", "Earnings"], ["2026-12-11", "TS2", "Earnings"], ["2026-12-18", "TST", "Earnings"]]);
    assert.equal(spy.seen.length, 1);
  });
  // A release is dated by its ET publication day; one published before the floor (first seen again) is no signal.
  const rel = (published) => [{ entity_key: "TST", title: "Testco Reports Second Quarter Fiscal 2027 Results", published }];
  assert.deepEqual(N.releaseSignals(rel("2026-12-03T02:10:00.000Z"), "2026-10-19T12:00:00.000Z"),
    [{ key: "TST", date: "2026-12-02", period: { q: 2, fy: 2027 }, strong: true }]);
  assert.deepEqual(N.releaseSignals(rel("2026-09-20T20:00:00.000Z"), "2026-10-19T12:00:00.000Z"), []);
  assert.equal(N.releaseSignals(rel("2026-09-20T20:00:00.000Z")).length, 1, "no floor given, as before");
});

test("NU-13 notices: Coverage's final pass takes an expected earnings event with a graded release among the notices", async () => {
  const env = sessionEnv();
  await covNotice(env, "TST", "Testco Reports Second Quarter Fiscal 2027 Results; Conference Call on December 3, 2026 at 5:00 p.m. ET");
  earnEvent(env, { period_label: "Second Quarter Fiscal 2027", expected_date: "2026-12-08" });
  earnEvent(env, { watch_id: 3, subject: "TS2", period_label: "Second Quarter Fiscal 2027", expected_date: "2026-12-09" });
  const at = Date.parse("2026-12-03T15:00:00Z");
  // With the release read failing (fail-open), the notice's own signal still takes the event's row.
  const noReleases = { prepare(sql) { if (/i\.role IS NULL/.test(sql)) throw new Error("SECRET-DB-ERROR"); return env.DB.prepare(sql); },
    batch: (s) => env.DB.batch(s), db: env.DB.db };
  assert.deepEqual(keys(await load({ ...env, DB: noReleases }, at, "coverage", { EARNINGS: "detect" })), [["2026-12-09", "TS2", "Earnings"]]);
  assert.deepEqual(keys(await load(env, at, "coverage", { EARNINGS: "detect" })), [["2026-12-09", "TS2", "Earnings"]]);
  // Both reads failing: the notices' rows only, as with EARNINGS off.
  const neither = { prepare(sql) { if (/i\.role IS NULL|earnings_events/.test(sql)) throw new Error("SECRET-DB-ERROR"); return env.DB.prepare(sql); }, db: env.DB.db };
  assert.deepEqual(keys(await load({ ...env, DB: neither }, at, "coverage", { EARNINGS: "detect" })), []);
});

test("NU-13: a notice day its own words hedge (on or about, the week of, around) is no earnings row, on either tab", () => {
  const cov = ev3([
    n({ start: "2026-12-10", end: "2026-12-10", item_id: 71, text: "Testco Expects to Report Q2 FY2027 Results on or about December 10, 2026" }),
    n({ ticker: "TS2", start: "2026-12-07", end: "2026-12-07", item_id: 72, text: "Testco Two to Report Second Quarter 2027 Results the Week of December 7, 2026" }),
    n({ ticker: "TS2", start: "2026-12-14", end: "2026-12-14", item_id: 73, text: "Testco Two to Announce Third Quarter Results Around Monday, December 14, 2026" }),
    n({ start: "2026-12-11", end: "2026-12-11", item_id: 74, text: "Testco Expects to Report Q3 FY2027 Results on December 11, 2026" }),
    n({ start: "2026-12-15", end: "2026-12-15", item_id: 75, text: "Testco to Host Investor Day on or about December 15, 2026" }),
  ]).events;
  assert.deepEqual(cov.map((x) => [x.date, x.ticker, x.type, x.href]), [["2026-12-11", "TST", "Earnings", "/p/item?kind=coverage&id=74"],
    ["2026-12-15", "TST", "Investor day", "/p/item?kind=coverage&id=75"]], "an announced day and another type's hedged day stay");
  const a = (item_id, title, excerpt = null) => ({ item_id, entity_key: "syn_w", entity: "Syn Widget", title, excerpt, published: "2026-11-30T12:00:00.000Z" });
  const aux = N.auxEvents([
    a(81, "Syn Widget Expects to Report Q2 2027 Results on or about December 10, 2026"),
    a(82, "Syn Widget to Report Second Quarter 2027 Results the Week of December 7, 2026"),
    a(83, "Syn Widget to Report Fiscal Second Quarter Results", "Synthville, Nov. 30, 2026 -- Syn Widget expects to report results around December 10, 2026."),
    a(84, "Syn Widget to Report Fiscal Third Quarter Results", "Synthville, Nov. 30, 2026 -- Syn Widget will report results on December 11, 2026 after the close."),
    a(85, "Syn Widget to Host Investor Day on or about December 15, 2026"),
  ], { today: DAY3 });
  assert.deepEqual(aux.map((x) => [x.date, x.type, x.href]), [["2026-12-11", "Earnings", "/p/item?kind=aux&id=84"], ["2026-12-15", "Investor day", "/p/item?kind=aux&id=85"]]);
  assert.equal(N.approxDay("Testco to Report Results on Thursday, December 10, 2026", "2026-12-10"), false);
  assert.equal(N.approxDay("Testco expects to report results on December 10, 2026", "2026-12-10"), false);
  assert.equal(N.approxDay("Testco to Report Results on or about Thursday, December 10, 2026", "2026-12-10"), true);
  assert.equal(N.approxDay("Results tentatively scheduled for December 10", "2026-12-10"), true);
  assert.equal(N.approxDay("Around December 9, results on December 10, 2026", "2026-12-10"), false, "the phrase that names the day");
});

test("NU-13: a sheet day is unannounced by its own words about the day, never by a hedge on the call time or another event", () => {
  const day = (ticker, d, text) => e({ ticker, start: d, end: d, text });
  const got = ev3([
    day("TST", "2026-12-10", "2026-12-10: Q2 FY2027 results (call time not yet announced)"),
    day("TS2", "2026-12-10", "2026-12-10: Q2 FY2027 results, webcast tentatively at 5 p.m."),
    day("TST", "2026-12-11", "2026-12-11: Q3 FY2027 results; annual meeting date not confirmed"),
    day("TS2", "2026-12-14", "2026-12-14: Q3 FY2027 results (TBC)"),
    day("TS2", "2026-12-15", "2026-12-15: Q3 FY2027 results, expected per last year's cadence"),
    day("TS2", "2026-12-16", "2026-12-16: Q3 FY2027 results (est.)"),
    day("TS2", "2026-12-17", "2026-12-17: Q3 FY2027 results, date to be confirmed"),
    day("TS2", "2026-12-18", "2026-12-18: Q3 FY2027 results. Date not confirmed."),
    day("TS2", "2026-12-21", "2026-12-21: Q3 FY2027 results; date not confirmed by the company"),
    day("TS2", "2026-12-22", "2026-12-22: annual meeting (date TBC)"),
  ]).events;
  assert.deepEqual(got.map((x) => [x.date, x.ticker, x.type]), [["2026-12-10", "TS2", "Earnings"], ["2026-12-10", "TST", "Earnings"],
    ["2026-12-11", "TST", "Earnings"], ["2026-12-22", "TS2", "Meeting"]]);
  for (const [raw, want] of [["2026-12-10: Q2 results (time TBD)", false], ["2026-12-10: Q2 results, venue TBD", false], ["2026-12-10: Q2 results (TBD)", true],
    ["2026-12-10: Q2 results, tentatively.", true], ["2026-12-10: Q2 results (estimated date)", true], ["2026-12-10: Q2 results and call", false],
    ["2026-12-10: Q2 results and call, date not confirmed", true], ["2026-12-10: Q2 results and call date TBC", true],
    ["2026-12-10: Q2 results; call time to be announced", false]]) {
    assert.equal(N.unannouncedDay(raw), want, raw);
  }
});

const notice = (over) => ({ item_id: 1, entity_key: "testco", entity: "Testco", status: "public", source_key: "testco", published: "2026-11-23T00:00:00Z",
  nm_first_seen: "2026-11-23T23:00:00Z", why: null, excerpt: null, ...over });

test("NU-14: the results of a shareholders' meeting are no coming event, on either tab; a meeting to come, or something announced with them, is", () => {
  const past = ["Testco Announces Results of 2026 Annual Meeting of Stockholders", "Testco Announces Voting Results from the Special Meeting", "Testco: Annual General Meeting voting results",
    "Testco Reports Results of the Shareholder Vote at Its Special Meeting"];
  const why = "The next step is dated December 15, 2026.";
  for (const title of past) {
    assert.deepEqual(N.auxEvents([notice({ title, why })], { today: TODAY }), [], title);
    assert.deepEqual(ev3([n({ start: "2026-12-15", end: "2026-12-15", item_id: 5, text: title })]).events, [], title);
  }
  for (const [title, type] of [["Testco to Hold Its Annual Meeting of Stockholders on December 15, 2026", "Meeting"], ["Testco Adjourns Special Meeting to December 15, 2026", "Meeting"],
    ["Testco Announces Results of Annual Meeting and Schedules Investor Day for December 15, 2026", "Investor day"],
    ["Testco to Report Second Quarter Results on December 15, 2026", "Earnings"], ["Testco to Announce Results of Special Meeting on December 15, 2026", "Earnings"],
    // Results still to be given, or given at a meeting that is somebody else's.
    ...["Results from Testco's Trial to Be Presented at Example Society Annual Meeting on December 15, 2026", "Testco Will Share Results of Field Trial at Example Industry Annual Meeting December 15",
      "Testco Will Publish Results of Annual Meeting on December 15, 2026", "Testco to Give Annual Meeting Results on December 15, 2026", "Results of Testco Annual Meeting to Be Announced December 15, 2026",
      "Testco Holders to Weigh Results of Strategic Review at Special Meeting on December 15", "Testco to Report Fourth Quarter Results of Operations at Annual Meeting on December 15, 2026"].map((t) => [t, "Earnings"])]) {
    assert.deepEqual(N.auxEvents([notice({ title })], { today: TODAY }).map((x) => [x.date, x.type]), [["2026-12-15", type]], title);
  }
});

test("NU-14: one company under its wide-net key and its own stands once, under its own key", () => {
  const title = "Testco to Hold Its Investor Day on December 11, 2026";
  const twice = [notice({ item_id: 1, entity_key: "wn:testco holdings", entity: "Testco Holdings, Inc.", title }), notice({ item_id: 2, entity: "Testco Holdings", title })];
  for (const rows of [twice, [...twice].reverse()]) assert.deepEqual(N.auxEvents(rows, { today: TODAY }).map((x) => x.key), ["testco"]);
  assert.deepEqual(N.auxEvents([twice[0], notice({ item_id: 3, entity_key: "otherco", entity: "Otherco", title })], { today: TODAY }).map((x) => x.key).sort(), ["otherco", "wn:testco holdings"], "another company stays");
});

test("NU-14: a key that carries many companies is never taken, so no company's event merges into another's", () => {
  const at = (who, day) => `${who} to Present at the Example Expo on December ${day}, 2026`;
  const rows = [notice({ entity_key: "trade_site", entity: "Samplebot", title: at("Samplebot", 11) }), notice({ item_id: 2, entity_key: "trade_site", title: at("Testco", 18) }),
    notice({ item_id: 3, entity_key: "wn:testco", title: at("Testco", 11) })];
  const names = (list) => N.auxEvents(list, { today: TODAY }).map((x) => `${x.name} ${x.date.slice(8)}`).sort();
  assert.deepEqual(names(rows), ["Samplebot 11", "Testco 11", "Testco 18"]);
  assert.deepEqual(names([...rows, notice({ item_id: 4, entity_key: "testco", title: at("Testco", 11) })]), ["Samplebot 11", "Testco 11", "Testco 18"], "its own key is");
  // Names in another script are names too.
  assert.deepEqual(names([notice({ entity_key: "one", entity: "例一", title: at("A", 11) }), notice({ item_id: 2, entity_key: "wn:例二", entity: "例二", title: at("B", 11) })]), ["例一 11", "例二 11"]);
});

test("NU-14: results seen out through the wide net take the row that moved to the company's own key", () => {
  const list = N.auxEvents([notice({ title: "Testco to Present at the Example Conference on December 15, 2026" }),
    notice({ item_id: 2, entity_key: "wn:testco", title: "Testco to Report Third Quarter 2026 Results on December 11, 2026" })], { today: TODAY });
  assert.deepEqual(list.map((x) => [x.key, x.type]), [["testco", "Earnings"], ["testco", "Conference"]]);
  const out = [{ key: "wn:testco", date: TODAY, period: { q: 3, fy: 2026 }, strong: true }];
  assert.deepEqual(N.withoutReported(N.dedupe(list), out).map((x) => x.type), ["Conference"]);
});

test("NU-14: a results call is Earnings, and a title leaves no broken end where its date and time stood", () => {
  for (const [t, title] of [
    ["Testco Plans Its Second Fiscal Quarter Webcast and Call for Monday, December 14, 2026, at 8:15 a.m. Eastern Time", "Testco Plans Its Second Fiscal Quarter Webcast and Call"],
    ["Testco Third Quarter Conference Call (January 7, 2027, 9:00 a.m. PT)", "Testco Third Quarter Conference Call"],
    ["Testco to Host Full-Year Call at 9 a.m. ET on January 7 to Discuss Outlook", "Testco to Host Full-Year Call to Discuss Outlook"],
    ["Testco Moves Its Third Quarter Call to January 14, 2027, 5:00 PM EST", "Testco Moves Its Third Quarter Call"],
    ["Testco Third Quarter Call January 14, 2027, 5:00 PM EST, Slides to Follow", "Testco Third Quarter Call, Slides to Follow"],
  ]) {
    assert.equal(N.eventType(t), "Earnings", t);
    assert.equal(N.noticeTitle(t).title, title);
  }
  assert.equal(N.eventType("Testco to present at the Synth Conference"), "Conference");
  assert.equal(N.noticeTitle("Testco to Report Results for the Quarter Ended December 31, 2026 on February 5, 2027").title, "Testco to Report Results for the Quarter Ended December 31, 2026");
  assert.equal(N.noticeTitle("A shelf that Testco robots are built for").title, "A shelf that Testco robots are built for", "nothing cut, nothing trimmed");
});

test("NU-14: a text cut at 90 characters is whole in the See all list, and only there", () => {
  const text = "Testco opens a first plant whose made-up second line starts with four robots, nine people and one very long list of parts";
  const list = events([e({ text }), e({ start: "2026-12-11", end: "2026-12-11", text: "Investor day" })]).events;
  const cut = list.find((x) => x.full);
  assert.ok(cut.title.endsWith("…") && cut.title.length <= 90 && cut.full.startsWith(cut.title.slice(0, -1)));
  assert.ok(!("full" in list.find((x) => x !== cut)));
  const nu = { kind: "coverage", today: TODAY, events: list, recurring: [] };
  const { sheet } = N.nextUpStrip(nu, { now: NOW });
  assert.ok(String(sheet).includes(cut.full));
  assert.ok(String(N.nextUpRail(nu, { now: NOW })).includes(cut.title));
});

test("a release in the wider wording is a signal: half years with no quarter, hyphens, 3Q26; an undated old page is none", async () => {
  assert.deepEqual(N.periodOf("Testco Reports Third-Quarter 2026 Results"), { q: 3, fy: 2026 });
  assert.deepEqual(N.periodOf("Testco Reports 3Q26 Results")?.q, 3);
  assert.equal(N.periodOf("Testco Reports First Half 2026 Results and Confirms Full Year 2026 Outlook"), null);
  assert.equal(N.periodOf("Testco Reports Nine-Month 2026 Results"), null);
  assert.deepEqual(N.periodOf("Testco Reports Second Quarter and First Half 2026 Results"), { q: 2, fy: 2026 });
  const seen = "2026-12-03T02:10:00.000Z";
  const r = (title, over = {}) => N.releaseSignals([{ entity_key: "TST", title, published: seen, nm_first_seen: seen, ...over }]);
  assert.deepEqual(r("Testco Publishes First Half 2026 Results"), [{ key: "TST", date: "2026-12-02", period: null, strong: true }]);
  assert.equal(r("Testco Releases Third Quarter Results", { published: null, skip_reason: "archive_seed" }).length, 0);
  assert.equal(r("Testco Releases Third Quarter Results", { published: null, skip_reason: null }).length, 1);
  // The graded release of the company's own source, in words the read did not take before.
  for (const title of ["Testco Publishes First Half 2026 Results", "Testco H1 Revenue Surges 12% to $16.0 Million", "Testco Releases Record Interim Results for 2026", "Testco Shares 3Q26 Earnings",
    "Testco Achieves Solid Quarterly Revenues and Profits"]) {
    const env = sessionEnv();
    await covItem(env, "TST", title, "2026-12-02T21:05:00.000Z");
    await covNotice(env, "TST", "Testco to Report Results on December 4, 2026");
    await withSheet([], async () => assert.deepEqual(keys(await load(env, NOW3, "coverage", { EARNINGS: "detect" })), [], title));
  }
});
