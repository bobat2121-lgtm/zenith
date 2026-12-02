// Earnings summaries: the Stock Analysis transcript adapter (worker/src/earnings-sources.js) and fetchCapped's
// size cap and charset sniffing (worker/src/earnings-net.js). Synthetic pages only (test/fixtures/earnings/:
// ticker TST, company "Testco", made-up sentences); every fetch is a stub.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { slugOf, indexUrl, parseIndex, matchEntry, pageHeader, parseTranscriptPage, decodeEntities, firstDate, mainSlice, READY_CHARS }
  from "../worker/src/earnings-sources.js";
import { fetchCapped, HOSTS } from "../worker/src/earnings-net.js";

const fixture = (name) => readFileSync(new URL(`./fixtures/earnings/${name}`, import.meta.url), "utf8");
const INDEX = fixture("tst-index.html");
const PAGE = fixture("tst-transcript.html");
const ENTRY = { label: "Earnings Call: Q3 2026", date: "2026-11-10" };
const REL = "2026-11-10T21:05:00.000Z"; // 16:05 ET

test("slugOf and indexUrl: only stockanalysis:<slug> with a short lowercase slug", () => {
  assert.equal(slugOf("stockanalysis:tst"), "tst");
  assert.equal(slugOf("stockanalysis:brk.b"), "brk.b");
  for (const s of [null, "", "stockanalysis:", "stockanalysis:TST", "stockanalysis:../x", "stockanalysis:abcdefghijklm", "fool:tst", "tst"]) assert.equal(slugOf(s), null, String(s));
  assert.equal(indexUrl("tst"), "https://stockanalysis.com/stocks/tst/transcripts/");
});

test("ESRC-1: parseIndex finds each transcript link with its label and date, de-duplicated, own slug only; only Earnings Call entries are ever matched", () => {
  const entries = parseIndex(INDEX, "tst");
  assert.deepEqual(entries.map((e) => [e.id, e.label, e.date]), [
    ["1003", "Earnings Call: Q3 2026", "2026-11-10"],
    ["1002", "Annual General Meeting 2026", "2026-06-04"],
    ["1001", "Earnings Call: Q2 2026", "2026-08-11"],
    ["1000", "Synthetic Widget Conference", "2026-03-03"],
    ["999", "Earnings Call: Q1 2026", "2026-05-12"],
  ]);
  assert.equal(entries[0].url, "https://stockanalysis.com/stocks/tst/transcripts/1003-q3-2026/");
  assert.ok(entries.every((e) => e.url.startsWith("https://stockanalysis.com/stocks/tst/transcripts/")), "another slug's link is not read");
  assert.deepEqual(parseIndex(INDEX, "ts2").map((e) => e.id), ["77"]);
  assert.deepEqual(parseIndex(INDEX, "TST"), [], "a bad slug reads nothing");
  // Non-call entries (an AGM, a conference) are never matched, even alone in the date window.
  const agm = parseIndex(INDEX, "tst").filter((e) => !e.label.startsWith("Earnings Call:"));
  assert.equal(matchEntry(agm, { period_key: "R2026-06-03", release_at: "2026-06-03T20:00:00.000Z" }), null);
  assert.equal(matchEntry(agm, { period_key: "R2026-03-02", release_at: "2026-03-02T20:00:00.000Z" }), null);
  // Only the first 400 KB are read.
  const late = `${" ".repeat(400_000)}<a href="/stocks/tst/transcripts/5-q4-2026/">Earnings Call: Q4 2026</a> Feb 10, 2027`;
  assert.deepEqual(parseIndex(late, "tst"), []);
  assert.equal(firstDate("on Feb 30, 2026"), null);
  assert.equal(firstDate("Sept. 3, 2026 and Nov 10, 2026"), "2026-09-03");
});

test("ESRC-2: matchEntry by fiscal period inside the date window; a date-keyed event takes the first call on or after the release", () => {
  const entries = parseIndex(INDEX, "tst");
  const ev = (period_key, release_at = REL) => ({ period_key, release_at });
  assert.equal(matchEntry(entries, ev("FY2026Q3"))?.id, "1003");
  assert.equal(matchEntry(entries, ev("FY2026Q2")), null, "Q2's call (Aug 11) is outside the window of a Nov 10 release");
  assert.equal(matchEntry(entries, ev("FY2026Q2", "2026-08-11T20:00:00.000Z"))?.id, "1001");
  assert.equal(matchEntry(entries, ev("FY2026Q4")), null, "no entry of that period");
  // Window: release ET date - 1 day ... + 10 days.
  assert.equal(matchEntry(entries, ev("FY2026Q3", "2026-11-11T15:00:00.000Z"))?.id, "1003", "entry one day before the release");
  assert.equal(matchEntry(entries, ev("FY2026Q3", "2026-11-12T15:00:00.000Z")), null, "two days before");
  assert.equal(matchEntry(entries, ev("FY2026Q3", "2026-10-31T15:00:00.000Z"))?.id, "1003", "ten days after");
  assert.equal(matchEntry(entries, ev("FY2026Q3", "2026-10-30T15:00:00.000Z")), null, "eleven days after");
  // An evening release in UTC is still its ET date.
  assert.equal(matchEntry(entries, ev("FY2026Q3", "2026-11-12T03:00:00.000Z"))?.id, "1003", "Nov 11 22:00 ET");
  // Date-keyed events (R<date>, N<date>): the smallest entry date on or after the release ET date.
  const two = [...entries, { url: "https://stockanalysis.com/stocks/tst/transcripts/1004-q3-2026-b/", id: "1004", label: "Earnings Call: Q3 2026", date: "2026-11-12" }];
  assert.equal(matchEntry(two, ev("R2026-11-10"))?.id, "1003");
  assert.equal(matchEntry(two, ev("N2026-11-09", "2026-11-11T15:00:00.000Z"))?.id, "1004", "not the one before the release");
  assert.equal(matchEntry(entries, ev("R2026-11-10", null)), null, "no release time, no match");
  assert.equal(matchEntry(null, ev("FY2026Q3")), null);
});

test("ESRC-3: parseTranscriptPage joins speaker turns from the full transcript, decodes entities, checks the header and the ready threshold", () => {
  const p = parseTranscriptPage(PAGE, { ticker: "TST", ...ENTRY });
  assert.equal(p.status, "ok");
  assert.equal(p.turns, 7);
  assert.deepEqual(p.speakers, ["Operator", "Pat Example", "Sam Sample", "Speaker 4"]);
  assert.ok(p.text.startsWith("Operator: Good afternoon and welcome to the Testco third quarter 2026 earnings call. All participants"));
  assert.match(p.text, /\n\nPat Example: Thank you, and good afternoon, everyone\. /);
  assert.ok(p.text.includes("Our team's focus on quality & delivery"));
  assert.ok(p.text.includes("'next year'"));
  assert.ok(p.text.includes('"steady" demand through the next two quarters — nothing'));
  assert.ok(!p.text.includes("Summary heading") && !p.text.includes("summary sentence"), "nothing before the full transcript");
  assert.ok(!p.text.includes("SCRIPT_MARKER") && !p.text.includes("<"));
  assert.equal(p.chars, p.text.length);
  assert.ok(p.chars >= READY_CHARS);
  assert.deepEqual(pageHeader(PAGE), { title: "Testco Corp. (TST) Q3 2026 Earnings Call Transcript", h1: "Earnings Call: Q3 2026", date: "2026-11-10" });
  // Header checks.
  for (const [name, html, opts] of [
    ["title without the ticker", PAGE, { ticker: "TS2", ...ENTRY }],
    ["another h1", PAGE.replace("<h1 class=\"text-2xl\">Earnings Call: Q3 2026</h1>", "<h1>Earnings Call: Q2 2026</h1>"), { ticker: "TST", ...ENTRY }],
    ["another label", PAGE, { ticker: "TST", ...ENTRY, label: "Earnings Call: Q2 2026" }],
    ["another date", PAGE.replace("Nov 10, 2026", "Nov 11, 2026"), { ticker: "TST", ...ENTRY }],
    ["no date", PAGE.replace("Nov 10, 2026", "soon"), { ticker: "TST", ...ENTRY }],
  ]) assert.deepEqual(parseTranscriptPage(html, opts), { status: "rejected", reason: "header_mismatch" }, name);
  assert.equal(parseTranscriptPage(PAGE, { ticker: null, ...ENTRY }).status, "ok", "no ticker: the title is not checked");
  // Ready threshold: 3 turns and 5,000 characters.
  const head = PAGE.slice(0, PAGE.indexOf('aria-label="Full transcript"') + 30);
  const turn = (who, s) => `<div class="text-lg font-bold">${who}</div><p><span class="transcript-sentence">${s}</span></p>`;
  const long = "Testco made-up sentence. ".repeat(120);
  const short = parseTranscriptPage(`${head}${turn("Operator", "Welcome.")}${turn("Pat Example", "Thanks.")}${turn("Sam Sample", "Hello.")}</section>`, { ticker: "TST", ...ENTRY });
  assert.deepEqual([short.status, short.turns], ["not_ready", 3]);
  const two = parseTranscriptPage(`${head}${turn("Operator", long)}${turn("Pat Example", long)}</section>`, { ticker: "TST", ...ENTRY });
  assert.deepEqual([two.status, two.turns], ["not_ready", 2]);
  const ready = parseTranscriptPage(`${head}${turn("Operator", long)}${turn("Pat Example", long)}${turn("Sam Sample", "Thanks.")}</section>`, { ticker: "TST", ...ENTRY });
  assert.equal(ready.status, "ok");
  const none = parseTranscriptPage(PAGE.replace('aria-label="Full transcript"', 'aria-label="Other"'), { ticker: "TST", ...ENTRY });
  assert.deepEqual([none.status, none.turns], ["not_ready", 0]);
  assert.equal(decodeEntities("&amp;lt; &#65;&#x42; &bogus; &#0;"), "&lt; AB &bogus; &#0;", "decoded once, unknown names kept");
});

// A stub fetch: one route, recorded.
function serve(body, headers = {}) {
  const calls = [];
  const fn = async (url, init = {}) => { calls.push({ url: String(url), ua: init.headers?.["user-agent"] }); return new Response(body, { status: 200, headers }); };
  fn.calls = calls;
  return fn;
}
const SA = HOSTS["stockanalysis.com"];
const PAGE_URL = "https://stockanalysis.com/stocks/tst/transcripts/1003-q3-2026/";

test("ESRC-4: a 1.2 MB page is read and parsed under the 2 MB cap; a 2.1 MB page is too_large", async () => {
  const sentence = (i) => `<span class="transcript-sentence">Synthetic Testco sentence number ${i} about made-up widgets.</span> `;
  const pad = (bytes) => {
    let s = "", i = 0;
    while (s.length < bytes) s += sentence(i++);
    return s;
  };
  const at = PAGE.indexOf("</section>\n</main>");
  const big = `${PAGE.slice(0, at)}<div class="text-lg font-bold">Speaker 5</div><p>${pad(1_200_000)}</p>${PAGE.slice(at)}`;
  assert.ok(big.length > 1_200_000 && big.length < SA.maxBytes);
  const r = await fetchCapped(PAGE_URL, { ua: "zenith-core/1.0 (research feed)", maxBytes: SA.maxBytes, timeoutMs: 8000, sameHostRedirects: true, fetchImpl: serve(big, { "content-type": "text/html; charset=utf-8" }) });
  assert.equal(r.status, "ok");
  assert.equal(r.bytes, Buffer.byteLength(big));
  const p = parseTranscriptPage(r.html, { ticker: "TST", ...ENTRY });
  assert.equal(p.status, "ok");
  assert.equal(p.turns, 8);
  assert.ok(p.chars > 600_000, String(p.chars));
  const huge = `${PAGE.slice(0, at)}<p>${pad(2_100_000)}</p>${PAGE.slice(at)}`;
  const t = await fetchCapped(PAGE_URL, { maxBytes: SA.maxBytes, fetchImpl: serve(huge) });
  assert.equal(t.status, "too_large");
  const declared = await fetchCapped(PAGE_URL, { maxBytes: SA.maxBytes, fetchImpl: serve("x", { "content-length": "2100000" }) });
  assert.equal(declared.status, "too_large", "a declared length over the cap is not read");
});

test("ESRC-5: fetchCapped decodes by the Content-Type charset, else the <meta> charset, else UTF-8", async () => {
  const bytes = (head) => new Uint8Array([...Buffer.from(`<html><head>${head}</head><body>Caf`), 0xe9, ...Buffer.from("</body></html>")]);
  const header = await fetchCapped(PAGE_URL, { fetchImpl: serve(bytes(""), { "content-type": "text/html; charset=iso-8859-1" }) });
  assert.match(header.html, /Café/);
  const meta = await fetchCapped(PAGE_URL, { fetchImpl: serve(bytes('<meta charset="ISO-8859-1">'), { "content-type": "text/html" }) });
  assert.match(meta.html, /Café/);
  const equiv = await fetchCapped(PAGE_URL, { fetchImpl: serve(bytes('<meta http-equiv="Content-Type" content="text/html; charset=windows-1252">'), { "content-type": "text/html" }) });
  assert.match(equiv.html, /Café/);
  const utf8 = await fetchCapped(PAGE_URL, { fetchImpl: serve(Buffer.from("<html><body>Café</body></html>"), { "content-type": "text/html" }) });
  assert.match(utf8.html, /Café/);
  const unknown = await fetchCapped(PAGE_URL, { fetchImpl: serve(Buffer.from("<html><body>Café</body></html>"), { "content-type": "text/html; charset=x-made-up" }) });
  assert.match(unknown.html, /Café/, "an unknown label reads as UTF-8");
});

test("mainSlice: the <main> element only, else the whole page", () => {
  const terms = fixture("sa-terms.html");
  assert.ok(mainSlice(terms).includes("These synthetic terms exist only for tests."));
  assert.ok(!mainSlice(terms).includes("Synthetic navigation"));
  assert.equal(mainSlice("<p>no main</p>"), "<p>no main</p>");
});
