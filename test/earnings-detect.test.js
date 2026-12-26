// Earnings summaries: the pure detection rules (worker/src/earnings-detect.js) and the EDGAR exhibit
// and large-document helpers (worker/src/earnings-net.js). Synthetic titles and pages only (Testco, TST).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as D from "../worker/src/earnings-detect.js";
import { exhibitsFromIndex, earningsHtmlText, TEXT_MAX_CHARS } from "../worker/src/earnings-net.js";
import { filing, edgarIndexHtml } from "./helpers/earnings-fixtures.js";

test("ED-0: earnings-detect.js imports only ./et.js", () => {
  const src = readFileSync(new URL("../worker/src/earnings-detect.js", import.meta.url), "utf8");
  const imports = [...src.matchAll(/^\s*import\b[^;]*?from\s+["']([^"']+)["']/gm), ...src.matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(imports)], ["./et.js"]);
});

test("ED-1: parseFilingTitleE reads bracket, parenthesis and no-item titles", () => {
  const cases = [
    ["Testco Corp.: 8-K [Items 2.02, 9.01] filed 2026-11-10", { company: "Testco Corp.", form: "8-K", items: ["2.02", "9.01"], filed: "2026-11-10" }],
    ["Testco Corp.: 8-K/A (Items 2.02) filed 2026-11-11", { company: "Testco Corp.", form: "8-K/A", items: ["2.02"], filed: "2026-11-11" }],
    ["Testco Corp.: 8-K filed 2026-09-01", { company: "Testco Corp.", form: "8-K", items: null, filed: "2026-09-01" }],
    ["Testco Holdings Ltd: 6-K filed 2026-11-12", { company: "Testco Holdings Ltd", form: "6-K", items: null, filed: "2026-11-12" }],
    ["Testco Corp.: 10-Q filed 2030-11-13", { company: "Testco Corp.", form: "10-Q", items: null, filed: "2030-11-13" }],
    ["Testco Holdings Ltd: 20-F filed 2026-04-30", { company: "Testco Holdings Ltd", form: "20-F", items: null, filed: "2026-04-30" }],
  ];
  for (const [t, want] of cases) assert.deepEqual(D.parseFilingTitleE(t), want, t);
  assert.equal(D.parseFilingTitleE("Testco Reports Third Quarter Results"), null);
  assert.equal(D.parseFilingTitleE("Testco Corp.: S-1 filed 2026-11-10"), null);
});

test("ED-2: classification of filings and IR rows", () => {
  const c = (title, source_key = "edgar_tst") => D.classifyItem({ source_key, title });
  assert.deepEqual(c("Testco Corp.: 8-K [Items 2.02, 9.01] filed 2026-11-10"), { role: "release", src: "sec", form: "8-K", filed: "2026-11-10" });
  assert.deepEqual(c("Testco Corp.: 8-K [Items 7.01, 9.01] filed 2030-11-10"), { ignored: "not_results", form: "8-K" });
  assert.deepEqual(c("Testco Corp.: 8-K filed 2026-09-01"), { ignored: "unknown_items", form: "8-K" });
  assert.equal(c("Testco Holdings Ltd: 6-K filed 2026-11-12").kind_hint, "6k");
  assert.equal(c("Testco Holdings Ltd: 6-K filed 2026-11-12").last_status, "needs_check");
  for (const f of ["10-Q", "10-K", "10-Q/A", "20-F", "40-F"]) assert.equal(c(`Testco Corp.: ${f} filed 2026-11-13`).role, "release", f);
  assert.deepEqual(c("Testco Corp.: S-1 filed 2026-11-13"), { ignored: "not_filing" });
  assert.deepEqual(c("Testco Reports Third Quarter 2026 Results", "tst_releases"), { role: "release", src: "ir", form: null });
  assert.deepEqual(c("Testco to Report Third Quarter Results on November 10", "tst_releases"), { role: "notice", src: "ir", form: null });
  assert.deepEqual(c("Testco Opens a Synthetic Widget Plant", "tst_releases"), { ignored: "not_earnings" });
});

test("ED-3: isResultsReleaseTitle positives and negatives", () => {
  for (const t of ["Testco Reports Third Quarter 2026 Results", "Testco Posts Record Q3 2026 Revenue of $167.5 Million", "Testco Third Quarter 2026 Shareholder Letter",
    "Testco Announces Fourth Quarter and Full Year 2025 Results; Conference Call Today", "Testco Reports Financial Results for Fiscal Second Quarter 2027"]) {
    assert.equal(D.isResultsReleaseTitle(t), true, t);
  }
  for (const t of ["Testco to Report Third Quarter Results on November 10", "Testco Reports Revenue Guidance for Fiscal 2027", "Testco Third Quarter 2026 Results Conference Call",
    "Testco Announces Results of Annual Meeting of Stockholders", "Testco Announces Date of Third Quarter 2026 Results", "Testco Opens a Synthetic Widget Plant"]) {
    assert.equal(D.isResultsReleaseTitle(t), false, t);
  }
});

test("ED-4: isNoticeTitle", () => {
  for (const t of ["Testco to Report Third Quarter Results on November 10", "Testco Will Announce Fiscal 2026 Earnings on March 24", "Testco Sets Earnings Release Date",
    "Testco to Host Earnings Conference Call on March 20, 2026", "Testco Third Quarter 2026 Results Conference Call"]) {
    assert.equal(D.isNoticeTitle(t), true, t);
  }
  for (const t of ["Testco Reports Third Quarter 2026 Results", "Testco Opens a Synthetic Widget Plant", "Testco Wins a Synthetic Contract"]) {
    assert.equal(D.isNoticeTitle(t), false, t);
  }
});

test("ED-5: parsePeriod, each row of the table, the no-year fallbacks and fiscal forms", () => {
  const k = (s, o) => D.parsePeriod(s, o)?.key ?? null;
  assert.equal(k("Testco reported results for the third quarter of fiscal 2026."), "FY2026Q3");
  assert.equal(k("Results for the 2nd quarter of fiscal year 2027"), "FY2027Q2");
  assert.equal(k("Testco Reports Third Quarter 2026 Results"), "FY2026Q3");
  assert.equal(k("Testco Reports Fiscal 2027 First Quarter Results"), "FY2027Q1");
  assert.equal(k("Testco Reports Fiscal Year 2026 Fourth Quarter Results"), "FY2026Q4");
  assert.equal(k("Testco Reports 2026 Second Quarter Results"), "FY2026Q2");
  assert.equal(k("Testco Reports Fiscal 2026 Third Fiscal Quarter Results"), "FY2026Q3");
  assert.equal(k("Results for the first fiscal quarter of fiscal 2027"), "FY2027Q1");
  assert.equal(k("Testco Q3 2026 results"), "FY2026Q3");
  assert.equal(k("Testco Q3 FY26 results"), "FY2026Q3");
  assert.equal(k("Testco Q4'25 results"), "FY2025Q4");
  assert.equal(k("Testco Reports Fourth Quarter and Full Year 2025 Results"), "FY2025Q4");
  assert.equal(k("Testco Reports Full-Year 2025 Results"), "FY2025Q4");
  assert.equal(k("Testco Reports Year-End 2025 Results"), "FY2025Q4");
  // No year: the reference date's year; a fourth quarter reported January-April belongs to the year before.
  assert.equal(k("Testco Reports Third Quarter Results"), null);
  assert.equal(k("Testco Reports Third Quarter Results", { refDate: "2026-11-10" }), "FY2026Q3");
  assert.equal(k("Testco Reports Fourth Quarter Results", { refDate: "2026-02-20" }), "FY2025Q4");
  assert.equal(k("Testco Reports Fourth Quarter Results", { refDate: "2026-06-20" }), "FY2026Q4");
  // The earliest match wins; the title is read first.
  assert.equal(k("compared with the second quarter of 2025, the third quarter of 2026"), "FY2025Q2");
  assert.equal(k("third quarter of 2026", { title: "Testco Q2 2026 results" }), "FY2026Q2");
  const p = D.parsePeriod("  Testco reported results for the Third Quarter of Fiscal 2026 today.");
  assert.deepEqual(p, { q: 3, fy: 2026, label: "Third Quarter of Fiscal 2026", key: "FY2026Q3" });
  assert.equal(k("no period words at all"), null);
  // Only the first 3,000 characters are read.
  assert.equal(k(`${"x ".repeat(D.PERIOD_SCAN_CHARS)} third quarter of 2026`), null);
});

test("ED-6: parseCallTime and findDateInSentence", () => {
  const rel = "2030-11-12T21:05:00Z"; // 16:05 ET
  const ct = (text, releaseAt = rel) => D.parseCallTime(text, { releaseAt });
  assert.deepEqual(ct("Testco will host a conference call at 4:45 p.m. ET today."), { call_at: "2030-11-12T21:45:00.000Z", call_at_source: "release", webcast_url: null });
  assert.equal(ct("The earnings call will begin at 1:45 PM Pacific Time.").call_at, "2030-11-12T21:45:00.000Z");
  assert.equal(ct("A conference call will be held at 5:15 p.m. Eastern Time on November 12, 2030.").call_at, "2030-11-12T22:15:00.000Z");
  assert.equal(ct("Testco will hold a conference call on Nov. 13 at 8:45 a.m. ET.").call_at, "2030-11-13T13:45:00.000Z", "no year: the release year");
  assert.equal(ct("Testco will host a webcast tomorrow at 9 a.m. ET.").call_at, "2030-11-13T14:00:00.000Z");
  // A time outside release - 2 h ... + 7 days, or none at all: release + 30 minutes, assumed.
  const assumed = { call_at: "2030-11-12T21:35:00.000Z", call_at_source: "assumed", webcast_url: null };
  assert.deepEqual(ct("The conference call will be held on December 20, 2030 at 4:45 p.m. ET."), assumed);
  assert.deepEqual(ct("Testco will discuss the results on a conference call."), assumed);
  assert.deepEqual(ct("Revenue was up 42% at 4:45 p.m. ET today."), assumed, "a time outside a call sentence is not read");
  // The webcast link of a call sentence (trailing punctuation dropped).
  assert.equal(ct("The webcast is at https://testco.example.com/events/synthetic-call. Thank you.").webcast_url, "https://testco.example.com/events/synthetic-call");
  // findDateInSentence
  const f = D.findDateInSentence;
  assert.equal(f("on November 12, 2030 at 4:45 p.m.", "2030-11-11"), "2030-11-12");
  assert.equal(f("on Nov. 14", "2030-11-11"), "2030-11-14");
  assert.equal(f("on November 12th", "2030-11-11"), "2030-11-12");
  assert.equal(f("on January 5", "2030-11-11"), "2031-01-05", "no year, far before the release: next year");
  assert.equal(f("on November 9", "2030-11-11"), "2030-11-09", "within 2 days before: same year");
  assert.equal(f("on February 30", "2030-11-11"), null);
  assert.equal(f("on Smarch 5", "2030-11-11"), null);
  // A notice's time on its own date (daylight time in March).
  assert.equal(D.callAtOn("2030-03-26", "4:45 p.m. ET"), "2030-03-26T20:45:00.000Z");
  assert.equal(D.callAtOn("2030-03-26", "after market close"), null);
});

test("ED-6b: call sentences keep abbreviations together", () => {
  assert.deepEqual(D.callSentences("Call at 5:15 p.m. Eastern Time on Nov. 14. Revenue rose. Testco Inc. Today said"),
    ["Call at 5:15 p.m. Eastern Time on Nov. 14.", "Revenue rose.", "Testco Inc. Today said"]);
});

test("ED-7: exhibitsFromIndex finds the release and remarks rows of a synthetic EDGAR index", () => {
  const f = filing(7);
  const html = edgarIndexHtml(f, [
    { type: "8-K", description: "Current report", file: "tst-8k.htm" },
    { type: "EX-99.1", description: "Press release", file: "ex991.htm" },
    { type: "EX-99.2", description: "Prepared remarks", file: "ex992.htm" },
    { type: "EX-99.3", description: "", file: "ex993.htm" },
    { type: "EX-101.SCH", description: "XBRL schema", file: "tst.xsd" },
    { type: "EX-104", description: "Cover page", file: "ex104.htm" },
  ]);
  const ex = exhibitsFromIndex(html, f.indexUrl);
  assert.equal(ex.releaseExhibit.url, `${f.folder}ex991.htm`);
  assert.deepEqual(ex.remarksRows.map((r) => [r.type, r.description, r.url]), [["EX-99.2", "Prepared remarks", `${f.folder}ex992.htm`], ["EX-99.3", "", `${f.folder}ex993.htm`]]);
  assert.ok(!ex.rows.some((r) => r.type.startsWith("EX-101")), "an .xsd link is not in the filing's documents");
  // No EX-99.1: the first EX-99.x is the release.
  const only = exhibitsFromIndex(edgarIndexHtml(f, [{ type: "EX-99.2", description: "Letter", file: "ex992.htm" }]), f.indexUrl);
  assert.equal(only.releaseExhibit.url, `${f.folder}ex992.htm`);
  assert.deepEqual(only.remarksRows, []);
  // A link out of the filing folder is never taken.
  const out = exhibitsFromIndex(edgarIndexHtml(f, [{ type: "EX-99.1", description: "x", file: "../../2/ex991.htm" }]), f.indexUrl);
  assert.equal(out.releaseExhibit, null);
});

test("ED-8: earningsHtmlText on a 900 KB page: no text lost at part boundaries, scripts removed, capped at 250,000", () => {
  const page = (n) => {
    const blocks = [];
    for (let i = 0; i < n; i += 500) {
      const ps = [];
      for (let j = i; j < Math.min(n, i + 500); j++) ps.push(`<p class="synthetic-paragraph-style-with-a-long-name">Marker sentence ${String(j).padStart(5, "0")} of the synthetic Testco release.</p>`);
      blocks.push(`<script>var junk${i} = "SCRIPT_MARKER";</script>${ps.join("")}`);
    }
    return `<html><body>${blocks.join("")}</body></html>`;
  };
  const html = page(12_000);
  assert.ok(html.length > 850_000, String(html.length));
  // Under the cap, but over one part (280,000 characters): every marker exactly once.
  const smallHtml = page(4000);
  assert.ok(smallHtml.length > 280_000);
  const small = earningsHtmlText(smallHtml);
  assert.equal(small.truncated, 0);
  assert.ok(!small.text.includes("SCRIPT_MARKER"));
  const seen = small.text.match(/Marker sentence \d{5}/g);
  assert.equal(seen.length, 4000);
  assert.equal(new Set(seen).size, 4000, "no marker lost or doubled");
  // Over the cap.
  const big = earningsHtmlText(html);
  assert.equal(big.truncated, 1);
  assert.equal(big.chars, TEXT_MAX_CHARS);
  assert.ok(big.full_chars > TEXT_MAX_CHARS);
  assert.equal(big.bytes, Buffer.byteLength(big.text));
  const all = big.text.match(/Marker sentence \d{5}/g);
  assert.equal(new Set(all).size, all.length);
  // Every marker before the cut is there: ids run 0 .. n - 1 with no gap.
  assert.equal(all[all.length - 1], `Marker sentence ${String(all.length - 1).padStart(5, "0")}`);
  assert.ok(!big.text.includes("SCRIPT_MARKER"));
});

// --- The wider wording ------------------------------------------------------------------------------
const WIDER = [
  "Testco Reports H1 2026 Revenue of $16.0 Million",
  "Testco H1 Revenue Surges 42% to US$16.0 Million; Raises FY2026 Revenue Outlook",
  "Testco Reports First Half 2026 Results",
  "Testco Reports $16.0 Million H1 Revenue, Up Threefold",
  "Testco Reports Record Third-Quarter 2026 Results",
  "Testco Releases Third‑Quarter 2026 Results",
  "Testco Publishes Third–Quarter 2026 Financial Results",
  "Testco Releases Q3 2026 Financial Results",
  "Testco Publishes Q3 2026 Results",
  "Testco Issues Second Quarter 2026 Results",
  "Testco Shares Fourth Quarter and Full Year 2025 Results and Provides 2026 Outlook",
  "Testco Provides Third Quarter 2026 Financial Results",
  "Testco Announces Record Quarterly Results",
  "Testco Reports 2026 Interim Results",
  "Testco Announces Financial Results",
  "Testco Announces Consolidated Financial Results",
  "Consolidated Financial Results for the Six Months Ended June 30, 2026",
  "Testco Consolidated Financial Results for the Third Quarter Ended September 30, 2026",
  "Testco Tops Its Revenue Guidance, Reporting 12% Year-over-Year Revenue Growth in Second Quarter 2026",
  "Testco Returns to Revenue Growth in Third Quarter 2026",
  "Testco Beats Every Earlier Quarterly Revenue With US$16.0 Million in Q3 2026",
  "Testco Q3 2026 Revenue Up 12%",
  "Testco Reports Solid Fourth Quarter and Full Year 2030 Results: Expects Synthetic Growth in 2031",
  "Testco Reports 2025 Results With Record Revenue",
  "Testco Reports H2 2025 Results",
  "Testco Announces Second Half 2025 Financial Results",
  "Testco Reports Nine-Month 2026 Results",
  "Testco Reports Results for the Nine Months Ended September 30, 2026",
  "Testco Announces Semi-Annual 2026 Financial Results",
  "Testco Reports Half-Year 2026 Results",
  "Testco Reports Half-Year Financial Results",
  "Testco Announces Interim Financial Results for the Six Months Ended June 30, 2026",
  "Testco Reports 3Q26 Results",
  "Testco Reports 3Q 2026 Revenue of $16.0 Million",
  "Testco Releases Q3 FY26 Results",
  "Testco Releases Year-End 2025 Results",
  "Testco Reports FY25 Results",
  "Testco Reports Second Quarter 2026 Earnings",
  "Testco Announces Third Quarter 2026 Results and Guidance for Fourth Quarter 2026",
  "Testco Reports Second Quarter Financial Results and Raises 2026 Guidance",
  "Testco Achieves Solid Quarterly Revenues and Profits",
  "Testco Reports Unaudited First Half 2026 Financial Results",
  "Testco Announces First-Half 2026 Results, Revenue Up 20%",
  "Testco Reports First Nine Months of 2026 Results",
  "Testco Reports Fiscal Year 2026 First Half Results",
  "Testco Reports Strong Results for the First Half of 2026",
  "Testco Delivers Record First-Half Revenue",
  "Testco Grows Revenue 40% in First Half of 2026",
  "Testco Achieves Record Revenue in Second Quarter 2026",
  "Testco Full Year 2026 Revenue Surges 42% to US$16.0 Million; Raises 2027 Outlook",
  "Testco FY2026 Revenue Up 42% to US$16.0 Million",
  "Testco Grows Revenue 42% in Full Year 2026",
  "Testco Doubles Revenue in Fiscal 2026",
  "Testco Reports H1 2026: Revenue of $16.0 Million",
  "Testco Reports Strong H1: Revenue Up 42% to $16.0 Million",
  "Testco Reports Record H1 2026 With Revenue of $16.0 Million",
  "Testco Posts Record First Half 2026 as Revenue Doubles",
  "Testco Doubles H1 2026 Revenue to $16.0 Million",
  "Testco Achieves Record Third Quarter with Revenue of $16.0 Million",
  "Testco Reports 9M 2026 Results",
  "Testco Releases Q3-2026 Results",
  "Testco Reports Interim Results for the Six Months to 30 June 2026",
  "Testco Announces Final Results for the Year Ended 31 December 2026",
  "Testco Reports First-Half 2026 Results, Better Than Expected",
  "Testco Issues Second Quarter 2026 Earnings of $0.12 Per Share",
  "Testco Releases Second Quarter 2026 Earnings Per Share of $0.12",
  "Testco Reports First Half 2026 Results and Schedules Conference Call",
  "Testco Publishes Second-Quarter 2026 Results; Conference Call Today at 5 p.m. ET",
  "Testco Enters Preliminary Agreement With Otherco; Releases Second Quarter 2026 Results",
  "Testco Releases Second Quarter 2026 Results and Business Update",
];
const NO_RELEASE = [
  "Testco to Issue Second Quarter 2026 Financial Results on August 12, 2026",
  "Testco to Publish H1 2026 Results on August 20",
  "Testco Will Release First Half 2026 Results on August 20",
  "Testco Announces Date for Third Quarter 2026 Results",
  "Testco Announces Date for Reporting First Half 2026 Results",
  "Testco Announces Date and Time of Third Quarter 2026 Financial Results",
  "Testco Sets Third-Quarter Conference Call",
  "Testco Sets Conference Call for Third-Quarter Results",
  "Testco Announces Timing of Third Quarter 2026 Results and Conference Call",
  "Testco Announces First Quarter 2031 Earnings Release, Conference Call, and Webcast",
  "Testco Announces Third Quarter 2026 Earnings Results, Conference Call and Webcast",
  "Testco Updates Release Date of Second Quarter 2026 Results",
  "Testco Delays Its Second Quarter 2026 Financial Results",
  "Testco Announces Third-Quarter 2026 Results Webcast",
  "Testco Announces First Half 2026 Results Presentation",
  "Testco Announces Preliminary Third-Quarter 2026 Results",
  "Testco Provides Preliminary Third Quarter Revenue",
  "Testco Preliminary Q3 Revenue Grows 12%",
  "Testco Announces Preliminary Results; Q3 2026 Revenue Up 20%",
  "Testco Reports Preliminary H1 2026 Revenue of $16 Million",
  "Testco Expects 12% Revenue Growth in Q3 2026",
  "Testco Projects 12% Year-Over-Year Q2 2026 Revenue Growth",
  "Testco Raises Q2 2026 Revenue Outlook to at Least $16 Million",
  "Testco Issues H2 2026 Revenue Guidance",
  "Testco Provides First Half 2027 Revenue Outlook",
  "Testco Expects Higher Revenue in H2 2026",
  "Rivalco's Q2 Results Show Demand for Testco Widgets",
  "Rivalco’s Q2 Revenue Falls 20% as Testco Gains Share",
  "Testco Customer Rivalco Reports H1 2026 Revenue of $16 Million",
  "Testco Shares Slide After Rivalco Releases Q2 2026 Results",
  "Testco Reports Safety Results From Phase 1 Trial",
  "Testco Reports Interim Results From Phase 2 Trial",
  "Testco Announces Interim Results of Clinical Study",
  "Testco Reports Six-Month Results of Patient Study",
  "Testco Announces 2026 Interim Results of Phase 2 Trial",
  "Testco Announces Results of Voting at 2026 Annual General Meeting",
  "Testco Announces Results of 2026 Annual Meeting of Stockholders",
  "Testco Announces Final Results of Tender Offer",
  "Testco Issues 2026 Tender Offer Results",
  "Testco Declares Quarterly Dividend",
  "Testco Releases Third Quarter 2026 Investor Presentation",
  "Q3 2026 Earnings Presentation",
  "Q3 2026 Results Presentation",
  "Fiscal Third Quarter 2026 Results Presentation",
  "May 13, 2030 6:15 PM EDT : Testco First Quarter 2026 Financial Results",
  "May 13, 2030 6:15 PM EDT : First Quarter 2030 Results and Call",
  "August 6, 2030 : Testco Releases Second Quarter 2026 Results",
  "Testco Q3 2026 Earnings Call Transcript",
  "Testco Releases Q3 2026 Earnings Call Transcript",
  "Testco Announces Q2 Production and Deliveries",
  "Testco Releases Third Quarter 2026 Production Results",
  "Testco Names Interim Chief Financial Officer",
  "Testco Issues Notice of Annual Results Announcement Date",
  "Notice Regarding Revision to Consolidated Financial Results Forecast for the Fiscal Year Ending December 31, 2026",
  "Notice Regarding Q1 FY2026 Results of the Widget Business",
  "Testco Provides Update on Fiscal Year 2024 Financial Results",
  "Testco Ships Widgets a Week After Reporting Nine-Month Revenue Growth",
  "Testco Plans New Plant Following 12% First-Half Revenue Growth",
  "Testco Widget H1 Now Shipping",
  "Testco H1 Humanoid Generates First Revenue",
  "Testco On Track to Reach Q4 Revenue of $5 Million",
  "Testco Reports Monthly Widget Results",
  "Testco Wins Contract With First Half 2027 Revenue of $20 Million",
  "Testco Outlines Q4 Priorities as Revenue Grows",
  "Testco Provides First Quarter 2026 Business Update",
  "Testco Issues Statement on Quarterly Results",
  "Testco Shares Results of Customer Survey for First Half 2026",
  "Testco Quarterly Revenue Report Delayed",
  "Testco Announces Financial Results Date",
  "Testco Releases 2026 Sustainability Results",
  "Testco Releases 2026 Survey Results",
  "Testco Issues Second Quarter 2026 Revenue Estimate",
  "Testco Releases Pro Forma First Half 2026 Results",
  "Testco Announces Third-Quarter 2026 Results on November 10",
  "What to Expect When Testco Releases Q3 Results",
  "Testco Reports 2026 Results of Field Testing",
  // Guidance and outlook, also behind "results" and "earnings".
  "Testco Issues 2027 Earnings Guidance", "Testco Provides Second Quarter 2026 Earnings Guidance", "Testco Announces Full Year 2027 Earnings Guidance",
  "Testco Provides Fiscal 2027 Earnings Forecast", "Testco Provides Q4 2026 Results Guidance", "Testco Provides Fiscal 2027 Results Outlook",
  "Testco Provides H2 2026 Earnings Estimate", "Testco Provides Q4 2026 Earnings and Revenue Guidance", "Testco Increases Annual Revenue and Earnings Per Share Guidance",
  "Testco Increases Annual Revenue and Profit Targets", "Testco Announces Fiscal 2027 Earnings Per Share Guidance", "Testco Announces 2027 Earnings Growth Targets",
  "Testco Provides Third Quarter 2026 Earnings Preview", "Testco Provides Q3 2026 Earnings and Guidance", "Testco Shares 2030 Revenue Ambition", "Testco Issues 2027 Revenue View",
  "Testco Provides 2027 Revenue and Margin Framework", "Testco Announces Fourth-Quarter 2026 Revenue Visibility of $16 Million", "Testco Reports 2027 Revenue Will Double",
  "Testco Announces H2 2026 Revenue Projected at $16 Million", "Testco Increases FY2026 Revenue Outlook 42%", "Testco Expects FY2027 Revenue Up 42%",
  "Testco Targets Full Year 2027 Revenue Growth of 42%", "Testco Announces H1: Revenue Outlook Raised", "Testco Announces H1 2027 With Revenue Target of $4 Million",
  // Preliminary figures, wherever the word stands.
  "Testco Reports Third Quarter 2026 Revenue of $16 Million (Preliminary)", "Testco Reports Third Quarter 2026 Revenue of $16 Million on a Preliminary Basis",
  "Testco Reports Q4 2026 Revenue Up 42% in Preliminary Results", "Testco Announces Fourth Quarter 2026 Revenue, Preliminary and Unaudited",
  "Testco Announces Fourth Quarter 2026 Results: Preliminary Revenue Up 42%", "Testco H1 Revenue Surges 42%, Based on Preliminary Data",
  "Testco Reports Provisional H1 2026 Revenue of $16 Million", "Testco Q4 2026 Revenue of $16 Million Expected", "Testco H1 2026 Revenue Up Approximately 42%", "Testco Releases Flash Third-Quarter 2026 Results",
  // A day to come: words before it, behind it, and the bare day.
  "Save the Date: Testco Reports Q3 2026 Results", "Reminder: Testco Announces Third Quarter 2026 Results", "Invitation: Testco Publishes Q3 2026 Results",
  "Upcoming: Testco Reports Q3 2026 Results", "Mark Your Calendars: Testco Reports H1 2026 Results", "Upcoming Events: Testco Reports Third-Quarter 2026 Results",
  "Join Us as Testco Shares Third-Quarter 2026 Results", "Testco Announces Third Quarter 2026 Earnings Announcement Date", "Testco Announces Third Quarter 2026 Results Reporting Date",
  "Testco Announces Half-Year Results Announcement Date", "Testco Announces Half-Year 2026 Results Publication Date", "Testco Announces Third Quarter 2026 Earnings Announcement and Conference Call",
  "Testco Announces Fourth Quarter 2026 Earnings Teleconference", "Testco Announces Third Quarter 2026 Earnings Investor Call", "Testco Announces Q3 2026 Earnings Dial-In Information",
  "Testco Issues Q3 2026 Earnings Media Advisory", "Testco Announces 2026 Interim Results: Conference Call on November 4", "Testco Releases Q1 2031 Results Thursday After Market Close",
  "Testco Releases Q3 2026 Results Tomorrow", "Testco Releases Q3 2026 Results Next Week", "Testco Reports Second Quarter 2026 Earnings August 4, 2026", "Testco Announces Second Quarter 2026 Earnings for August 4",
  "Testco Releases H1 2026 Results \u2013 December 14, 2026", "Nov 4, 2026 Testco Reports Third-Quarter 2026 Results", "2026-11-04: Testco Reports Third-Quarter 2026 Results", "4 Nov 2026 Testco Releases Third-Quarter 2026 Results",
  // One month.
  "Testco Reports November 2026 Revenue", "Testco Reports Net Revenue for November 2026", "Testco Announces November 2026 Financial Results", "Testco Provides November 2026 Operating Results",
  "Testco Announces Operating Results for November 2026", "Testco Achieves Record Monthly Revenue in Third Quarter 2026",
  // Late, not given, taken back.
  "Testco Announces Delay in Reporting Second-Quarter 2026 Results", "Testco Announces Delay in Reporting Half-Year 2026 Results", "Testco Delays Reporting Second Quarter 2026 Results",
  "Testco Postpones Reporting Second Quarter 2026 Results", "Testco Receives Exchange Notice for Not Reporting Third-Quarter 2026 Results", "Postponement of Consolidated Financial Results for the Six Months Ended June 30, 2026",
  "Delay in Publication of Consolidated Financial Results for the Six Months Ended June 30, 2026", "Non-Reliance on Consolidated Financial Results for the Year Ended December 31, 2025",
  "Outlook of Consolidated Financial Results for the Fiscal Year Ending March 31, 2027", "Consolidated Financial Results for the Fiscal Year Ending March 31, 2027",
  "Testco Restates Consolidated Financial Results for the Quarter Ended June 30, 2026",
  // Results of something that is no period.
  "Testco Announces Results of 2026 Shareholder Meeting", "Testco Announces Results of 2026 Extraordinary Meeting", "Testco Announces Results of 2026 Notes Tender", "Testco Announces Results of 2027 Notes Exchange Offer",
  "Testco Announces Results of 2026 Rights Offering", "Testco Announces Results of 2026 Flight Tests", "Testco Publishes Results of 2026 Workplace Safety Index", "Testco Releases Results of Annual Automation Index",
  "Testco Announces Results for the 2026 Season", "Testco Delivers Results in 2026 Robotics Competition", "Testco Reports Strong Six-Month Results",
  // Another company's.
  "Testco Portfolio Company Otherco Reports H1 2026 Revenue of $16 Million", "Testco Subsidiary Otherco Announces Half-Year 2026 Results", "Testco Affiliate Otherco Publishes 2026 Interim Results",
  "Testco Congratulates Otherco as It Reports Third-Quarter 2026 Results", "Testco Acquires Otherco, Which Reported H1 2026 Revenue of $16 Million", "Testco Acquires Otherco; Otherco H1 2026 Revenue of $16 Million",
  "Testco's Largest Shareholder Reports Half-Year 2026 Results", "Testco Joint Venture Reports Half-Year 2026 Results", "Testco Secures Order; Q1 2027 Revenue of $16 Million",
  "Testco Tops Widget Rankings by Revenue in First Half 2026", "Testco Announces First Revenue in Second Half of 2027",
  // Files that go with a release.
  "Testco Publishes Q3 2026 Earnings Prepared Remarks", "Testco Releases Third-Quarter 2026 Earnings Video", "Testco Publishes Q3 2026 Earnings Fact Sheet", "Testco Publishes Q3 2026 Results Q&A",
  "Testco Files Third-Quarter 2026 Results With SEC", "Testco Releases H1 2026 Results | Live Webcast",
];

test("release titles in other words count: half years, nine months, other verbs, hyphens, a title led by its period", () => {
  for (const t of WIDER) {
    assert.equal(D.isResultsReleaseTitle(t), true, t);
    assert.equal(D.isNoticeTitle(t), false, t);
    assert.equal(D.classifyItem({ source_key: "tst_releases", title: t }).role, "release", t);
  }
  // Non-breaking and other hyphens, and a non-breaking space.
  for (const h of ["-", "\u2010", "\u2011", "\u2012", "\u2013"]) assert.equal(D.isResultsReleaseTitle(`Testco Reports Third${h}Quarter\u00a02026 Results`), true, h);
});

test("no release: dates to come, preliminary figures, guidance, other companies, trials, votes, decks, calendar rows", () => {
  for (const t of NO_RELEASE) assert.equal(D.isResultsReleaseTitle(t), false, t);
});

test("a wider title says so, a first one does not", () => {
  const c = (title) => D.classifyItem({ source_key: "tst_releases", title });
  assert.deepEqual(c("Testco Reports H1 2026 Revenue of $16.0 Million"), { role: "release", src: "ir", form: null, wider: true });
  assert.deepEqual(c("Testco Reports Third Quarter 2026 Results"), { role: "release", src: "ir", form: null });
});

test("revenue of a period that has not ended on the title's day is still to come; a fiscal year may be a year ahead", () => {
  const role = (title, published) => D.classifyItem({ source_key: "tst_releases", title, published: `${published}T12:00:00.000Z` }).role ?? null;
  for (const t of ["Testco Announces Revenue Growth in 2027", "Testco Announces Revenues for 2027 of $16 Million", "Testco Announces Record Backlog and Second Half 2027 Revenue of $16 Million",
    "Testco H2 2026 Revenue Up 42%", "Testco Doubles Revenue in Fiscal 2027", "Testco Full Year 2026 Revenue Up 42%", "Testco Achieves Record Revenue in Fourth Quarter 2026"]) assert.equal(role(t, "2026-12-01"), null, t);
  for (const [t, day] of [["Testco H2 2026 Revenue Up 42%", "2027-02-01"], ["Testco Full Year 2026 Revenue Up 42%", "2027-02-01"], ["Testco FY2026 Revenue Up 42%", "2026-09-21"],
    ["Testco H1 2026 Revenue Up 42%", "2026-07-01"], ["Testco First Quarter Fiscal 2027 Revenue Up 42%", "2026-12-01"], ["Testco H1 Revenue Up 42%", "2026-08-20"]]) assert.equal(role(t, day), "release", t);
  // Undated: the day it was first seen.
  assert.equal(D.classifyItem({ source_key: "tst_releases", title: "Testco H2 2026 Revenue Up 42%", published: null, nm_first_seen: "2026-12-01T12:00:00.000Z" }).ignored, "not_earnings");
});

test("noticePeriod and noticeText: the half year next to the results, and the new day of a moved date", () => {
  const p = (t, refDate) => D.noticePeriod(t, { refDate })?.label ?? null;
  assert.equal(p("Testco to Report First Half 2026 Results on August 20, 2026", "2026-08-01"), "First half 2026");
  assert.equal(p("Testco to Report Second Half Results on March 10, 2027", "2027-03-01"), "Second half 2026", "the year is not the call's");
  assert.equal(p("Testco to Report Results for the Six Months Ended June 30, 2026, on August 13, 2026", "2026-08-01"), "First half 2026");
  assert.equal(p("Testco to Release 2026 Interim Results on August 20", "2026-08-01"), "First half 2026");
  assert.equal(p("Testco Interim CEO to Host Earnings Call on November 5, 2026", "2026-11-01"), null);
  assert.equal(p("Testco to Report Results on November 5, 2026 After a Strong First Half", "2026-11-01"), null);
  assert.equal(D.noticeText("Testco Changes Date of Earnings Release from August 12 to August 20, 2026"), "Testco Changes Date of Earnings Release to August 20, 2026");
  assert.equal(D.noticeText("Testco to Report Results on August 20, 2026"), "Testco to Report Results on August 20, 2026");
});

test("notices in other words count only when the title gives the day", () => {
  for (const t of ["Testco to Issue Second Quarter 2026 Financial Results on August 12, 2026", "Testco to Publish First Half 2026 Results on August 20",
    "Testco Announces Date of Third Quarter 2026 Results: November 10, 2026", "Testco Updates Release Date of First Quarter 2026 Earnings Release to Thursday, May 21, 2026",
    "Testco Sets Fiscal First Quarter 2031 Conference Call for Friday, October 11, 2030", "Testco to Host First Quarter 2026 Business Review Conference Call on May 14, 2026"]) {
    assert.equal(D.isNoticeTitle(t), true, t);
  }
  for (const t of ["Testco Announces Date of Third Quarter 2026 Results", "Testco Sets Conference Call for Third-Quarter Results", "Testco to Host H2 2026 Investor Webcast on December 14, 2026",
    "Testco to Hold Annual Meeting on May 6, 2026 to Share Results", "Testco Schedules Widget Demonstration for May 6, 2026"]) {
    assert.equal(D.isNoticeTitle(t), false, t);
  }
});

test("parsePeriod reads hyphenated quarters and 3Q26, and no growth figure as a year", () => {
  const k = (s, o) => D.parsePeriod(s, o)?.key ?? null;
  for (const h of ["-", "\u2011", "\u2013"]) assert.equal(k(`Testco Reports Third${h}Quarter 2026 Results`), "FY2026Q3", h);
  assert.equal(k("Testco fiscal 2027 first-quarter results"), "FY2027Q1");
  assert.equal(k("third-quarter revenue rose", { refDate: "2026-11-10" }), "FY2026Q3");
  assert.equal(k("Testco Reports 3Q26 Results"), "FY2026Q3");
  assert.equal(k("2Q2026 Total Revenue Reached $16.0 Million"), "FY2026Q2");
  assert.equal(k("Testco Reports Q3 22% Growth"), null);
  assert.equal(k("Testco Reports First Quarter FY27 Results", { refDate: "2026-11-10" }), "FY2027Q1");
  assert.equal(k("Testco Reports Q3-2026 Results"), "FY2026Q3");
  assert.equal(D.parsePeriod("Third-Quarter 2026").label, "Third-Quarter 2026", "the words as written");
});

test("releasePeriod: a half year or nine months has a label and no key; a quarter named with it wins", () => {
  const p = (title, text = null, refDate = "2026-11-10") => { const r = D.releasePeriod({ title, text, refDate }); return r && [r.key, r.label]; };
  assert.deepEqual(p("Testco Reports H1 2026 Revenue of $16.0 Million"), [null, "First half 2026"]);
  assert.deepEqual(p("Testco H1 Revenue Surges 42%; Raises FY2027 Revenue Outlook"), [null, "First half 2026"]);
  assert.deepEqual(p("Testco Reports First Half of Fiscal 2027 Results"), [null, "First half of fiscal 2027"]);
  assert.deepEqual(p("Testco Reports 2026 Interim Results"), [null, "First half 2026"]);
  assert.deepEqual(p("Testco Reports H2 Results", null, "2026-03-10"), [null, "Second half 2025"]);
  assert.deepEqual(p("Testco Reports Results for the Nine Months Ended September 30, 2026"), [null, "Nine months 2026"]);
  assert.deepEqual(p("Testco Reports Financial Results for the Six Months Ended 30 June 2026"), [null, "First half 2026"]);
  assert.deepEqual(p("Testco Reports Financial Results for the Six Months Ended September 30, 2026"), [null, "Six months ended September 30, 2026"]);
  assert.equal(D.releasePeriod({ title: "Testco Reports First Half and Second Quarter 2026 Results" }).key, "FY2026Q2");
  assert.deepEqual(p("Testco Releases Second Quarter and First Half 2026 Results", "for the second quarter of 2026"), ["FY2026Q2", "second quarter of 2026"]);
  // The period reported, never the one of the outlook behind it.
  assert.deepEqual(p("Testco Releases Second Quarter Results and Raises Fiscal 2027 Outlook", "Results for the second quarter of 2026."), ["FY2026Q2", "second quarter of 2026"]);
  assert.deepEqual(p("Testco Reports 2025 Results With Record Revenue"), ["FY2025Q4", "Full year 2025"]);
  // Nine months in short, and a quarterly report that does not say which: never the full year.
  assert.deepEqual(p("Testco Reports 9M 2026 Results"), [null, "Nine months 2026"]);
  for (const t of ["Testco Announces Record Quarterly 2026 Results", "Testco Reports Strong Quarterly FY2026 Results", "Testco Releases Quarterly Fiscal 2026 Results"]) assert.equal(p(t), null, t);
  assert.deepEqual(p("Testco Announces Record Quarterly 2026 Results", "Results for the third quarter of 2026."), ["FY2026Q3", "third quarter of 2026"]);
  assert.deepEqual(p("Consolidated Financial Results for the First Quarter of the Fiscal Year Ending March 31, 2027"), ["FY2027Q1", "First Quarter of fiscal 2027"]);
  assert.deepEqual(p("Interim Results Announcement for the 9-Month Period Ended September 30, 2031 (Third Quarter)"), [null, "Nine months 2031"]);
  // Two years side by side: the later one is reported.
  for (const y of ["2025 and 2026", "2026 and 2025"]) assert.deepEqual(p(`Testco Announces Financial Results for the Six Months Ended June 30, ${y}`), [null, "First half 2026"]);
  // A title without a period: what the text reports first, not the quarter of its outlook.
  const bare = "Testco Announces Financial Results";
  assert.deepEqual(p(bare, "Testco today reported results for the first half of 2026. It expects growth in the fourth quarter of 2026."), [null, "First half 2026"]);
  assert.deepEqual(p(bare, "Testco announced its results for the six months ended June 30, 2026. The outlook for the third quarter of 2026 is strong."), [null, "First half 2026"]);
  assert.deepEqual(p(bare, "Testco today reported results for the third quarter of 2026 and the first nine months of 2026."), ["FY2026Q3", "third quarter of 2026"]);
  assert.equal(p(bare, "Testco today reported its results."), null);
  // Three and six months: the quarter when the text names it, else the six months.
  const both = "Testco Announces Financial Results for the Three and Six Months Ended June 30, 2026";
  assert.deepEqual(p(both), [null, "First half 2026"]);
  assert.deepEqual(p(both, "Highlights of the second quarter of 2026"), ["FY2026Q2", "second quarter of 2026"]);
  assert.deepEqual(p(both, "Outlook for the third quarter of 2026"), [null, "First half 2026"]);
  // A filing's headline over two lines.
  assert.deepEqual(p(null, "Testco Announces Unaudited Financial Results\nfor the Six Months Ended June 30, 2026\nRevenue passed that of full year 2025."), [null, "First half 2026"]);
  assert.deepEqual(p(null, "Testco Reports Financial Results\nfor the First Half of 2026\nFor the third quarter of 2026 Testco expects growth."), [null, "First half 2026"]);
  // A filing has no title of its own: the headline of its text, else the text as before.
  assert.deepEqual(p(null, "Testco Reports First Half 2026 Results\nTestco expects the fourth quarter of 2026 to be strong."), [null, "First half 2026"]);
  assert.deepEqual(p(null, "Testco today reported results for the third quarter of fiscal 2026."), ["FY2026Q3", "third quarter of fiscal 2026"]);
});

test("samePeriod: one report under a quarter and under a half year is one", () => {
  const half = D.releasePeriod({ title: "Testco Reports First Half 2026 Results" }), q2 = D.parsePeriod("Second Quarter 2026"), q3 = D.parsePeriod("Third Quarter 2026");
  const nine = D.releasePeriod({ title: "Testco Reports Nine-Month 2026 Results" });
  const halfEvent = { period_key: "R2026-08-18", period_label: "First half 2026" }, q2Event = { period_key: "FY2026Q2", period_label: "Second Quarter 2026" };
  assert.equal(D.samePeriod(q2Event, half), true);
  assert.equal(D.samePeriod(halfEvent, q2), true);
  assert.equal(D.samePeriod(halfEvent, half), true);
  assert.equal(D.samePeriod({ period_key: "FY2026Q3", period_label: "Third Quarter 2026" }, nine), true);
  for (const [e, p] of [[halfEvent, q3], [halfEvent, nine], [q2Event, nine], [{ ...halfEvent, period_label: "First half 2025" }, half], [{ ...halfEvent, period_label: null }, half], [halfEvent, null]]) {
    assert.equal(D.samePeriod(e, p), false, JSON.stringify([e, p]));
  }
  const odd = D.releasePeriod({ title: "Testco Reports Financial Results for the Six Months Ended September 30, 2026" });
  assert.equal(D.samePeriod({ period_key: "R2026-11-20", period_label: odd.label }, odd), true, "a label read back");
  assert.equal(D.samePeriod(halfEvent, odd), false);
});

test("readOpening: how foreign filers open a results exhibit", () => {
  const wide = (t) => D.readOpening(t)?.wider ?? null;
  assert.equal(wide("Testco Holdings Reports Third Quarter 2026 Results\nMore text."), false);
  assert.equal(wide("Testco Holdings Reports First Half 2026 Results\nMore text."), true);
  assert.equal(wide("TESTCO HOLDINGS ANNOUNCES UNAUDITED FINANCIAL RESULTS\nFOR THE SIX MONTHS ENDED JUNE 30, 2026\nHONG KONG, August 20, 2026"), true);
  assert.equal(wide("Testco Holdings Ltd\nINTERIM RESULTS ANNOUNCEMENT\nFOR THE SIX MONTHS ENDED 30 JUNE 2026"), true);
  const st = D.readOpening("TESTCO HOLDINGS LTD\nUNAUDITED INTERIM CONDENSED CONSOLIDATED FINANCIAL STATEMENTS\nAS OF JUNE 30, 2026 AND FOR THE SIX MONTHS ENDED JUNE 30, 2026");
  assert.deepEqual([st.wider, st.statement, st.end], [true, true, "2026-06-30"]);
  for (const y of ["2025 AND 2026", "2026 AND 2025"]) {
    assert.equal(D.readOpening(`TESTCO LTD\nUNAUDITED INTERIM CONDENSED CONSOLIDATED FINANCIAL STATEMENTS\nFOR THE SIX MONTHS ENDED JUNE 30, ${y}`).end, "2026-06-30", y);
    assert.equal(D.readOpening(`TESTCO LTD\nUNAUDITED INTERIM CONDENSED CONSOLIDATED FINANCIAL STATEMENTS\nFOR THE THREE AND SIX MONTHS ENDED JUNE 30, ${y}`).end, "2026-06-30", y);
  }
  // A headline without a verb, and words about figures that are not the headline's.
  for (const t of ["Exhibit 99.1\nTestco Third Quarter 2026 Financial Results\nCITY, November 10, 2026", "Testco Group: Half-Year 2026 Results\nCITY", "RESULTS ANNOUNCEMENT FOR THE THREE AND NINE MONTHS ENDED SEPTEMBER 30, 2026",
    "Testco Reports $16.0 Million H1 Revenue, Up Threefold\nTestco serves an estimated 2 million customers.", "Testco Reports H1 2026 Results\nRevenue was in line with the preliminary figures of August 3."]) assert.equal(wide(t), true, t);
  for (const t of ["Testco Reports H1 2026 Results\nThese results are preliminary and unaudited.", "Testco Reports H1 2026 Results\nTestco announced preliminary unaudited results today.",
    "Testco Third Quarter 2026 Results\nInvestor Presentation\nNovember 2026", "Testco Third Quarter 2026 Results\nConference Call", "Testco Announces Half-Year 2026 Results\nReporting Date",
    "Testco Issues 2027 Earnings Guidance\nCITY", "Testco Reports November 2026 Revenue\nCITY", "Testco Announces Results of 2026 Rights Offering\nCITY",
    "NOTICE OF BOARD MEETING\nThe board will meet on August 27, 2026 to consider and approve the unaudited interim condensed consolidated financial statements for the six months ended June 30, 2026.",
    "Testco to Report First Half 2026 Results on August 27, 2026\nTestco will publish its unaudited interim condensed consolidated financial statements for the six months ended June 30, 2026 on August 27, 2026.",
    "Testco Announces Pricing of Public Offering\nThe prospectus includes the unaudited interim condensed consolidated financial statements for the six months ended June 30, 2026."]) assert.equal(D.readOpening(t), null, t);
  for (const t of ["Testco to Announce First Half 2026 Results on August 20\nTestco will host a call.", "Testco Announces Preliminary Results\nQ2 2026 Revenue Up 20%",
    "Testco Holdings Ltd\nNOTICE OF ANNUAL GENERAL MEETING\nto adopt the unaudited condensed consolidated financial statements for the six months ended June 30, 2026",
    "UNAUDITED PRO FORMA CONDENSED CONSOLIDATED FINANCIAL STATEMENTS\nfor the six months ended June 30, 2026", "Testco Holdings Names a Synthetic Director"]) {
    assert.equal(D.readOpening(t), null, t);
  }
});

test("notNews: only a title of the wider wording can be an old page", () => {
  const row = (title, published, over = {}) => ({ title, published, nm_first_seen: "2026-11-22T12:00:00.000Z", ...over });
  const wider = "Testco Releases Third Quarter 2026 Results";
  assert.equal(D.notNews(row(wider, "2026-11-20T12:00:00.000Z")), false);
  assert.equal(D.notNews(row(wider, "2026-11-01T12:00:00.000Z")), true, "its own date");
  assert.equal(D.notNews(row(wider, null)), false);
  assert.equal(D.notNews(row(wider, null, { skip_reason: "archive_seed" })), true, "set aside with a batch of old pages");
  assert.equal(D.notNews(row(wider, null, { skip_reason: "undated_burst" })), true);
  assert.equal(D.notNews(row(wider, "2026-11-20T12:00:00.000Z", { skip_reason: "muted_source" })), false);
  assert.equal(D.notNews(row("Testco Releases First Quarter Fiscal 2023 Results", null)), true, "a period long over");
  assert.equal(D.notNews(row("Testco Reports H1 2025 Revenue of $16.0 Million", null)), true);
  assert.equal(D.notNews(row("Testco Releases Fourth Quarter 2025 Results", null, { nm_first_seen: "2026-02-20T12:00:00.000Z" })), false);
  assert.equal(D.notNews(row("Testco Releases Fiscal 2027 First Quarter Results", null)), false, "a fiscal year ahead");
  assert.equal(D.notNews(row("Testco Achieves Solid Quarterly Revenues and Profits 2026 07 14", null)), true, "the day at its end");
  assert.equal(D.notNews(row("Testco Achieves Solid Quarterly Revenues and Profits 2026 11 20", null)), false);
  assert.equal(D.notNews(row("Testco Releases Second Quarter Results and Raises Guidance for 2025", null)), true, "no year later than the last");
  assert.equal(D.notNews(row("Testco Releases Full Year 2025 Results", null)), true);
  for (const y of ["Q4 FY25", "4Q25", "CY25", "2H25"]) {
    assert.equal(D.notNews(row(`Testco Releases ${y} Results`, null)), true, y);
    assert.equal(D.notNews(row(`Testco Releases ${y} Results`, null, { nm_first_seen: "2026-02-20T12:00:00.000Z" })), false, y);
  }
  assert.equal(D.notNews(row("Testco Releases Q4 FY26 Results", null)), false);
  assert.equal(D.notNews(row("Testco Releases Full Year 2025 Results", null, { nm_first_seen: "2026-04-20T12:00:00.000Z" })), false);
  assert.equal(D.notNews(row("Testco Releases Full Year 2025 Results", "2026-11-20T12:00:00.000Z")), false, "a late filer, dated today");
  assert.equal(D.notNews(row("Testco Reports Third Quarter 2022 Results", "2022-11-10T12:00:00.000Z")), false, "the first wording: as before");
});

test("a long run of figures is read in no time, and a figure is still read whole", () => {
  const run = Array.from({ length: 240 }, (_, i) => 1000 + i), t0 = Date.now();
  for (const s of ["Testco reports " + run.join(","), "Testco reports $" + run.join(" $"), "Testco Reports Q3 2026 Revenue of " + run.join(","), "Testco reports " + "1.".repeat(500)]) {
    D.isResultsReleaseTitle(s); D.isNoticeTitle(s); D.readOpening(s + "\n" + s, 6000);
  }
  assert.ok(Date.now() - t0 < 2000, String(Date.now() - t0));
  for (const m of ["$1.58 Million", "$1,580,000", "€12.5M", "$12"]) assert.equal(D.isResultsReleaseTitle("Testco Reports H1 2026 Revenue of " + m), true, m);
});

test("a very long title is read in no time", () => {
  const t0 = Date.now();
  for (const s of ["first ", "Reports 1, 2, ", "exceeds revenue in ", "consolidated financial results for the ", "reports first half and ",
    "reports h1 2026, ", "achieves record first ", "results for the first half ", "interim condensed consolidated ", "three and six months ended june 30, "]) {
    const long = s.repeat(1000);
    D.isResultsReleaseTitle(long); D.isNoticeTitle(long); D.noticePeriod(long); D.readOpening(long);
    D.releasePeriod({ title: "Testco Announces Financial Results", text: long, refDate: "2026-08-20" });
  }
  assert.ok(Date.now() - t0 < 2000, String(Date.now() - t0));
});
