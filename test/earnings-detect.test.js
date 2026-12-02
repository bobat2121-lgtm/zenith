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
