// Earnings summaries: the card formats (worker/src/earnings-format.js). Synthetic Testco cards only.
import test from "node:test";
import assert from "node:assert/strict";
import {
  wordCount, cardMarkdown, bulletMarkdown, extraFigures, quotedSpans, splitUnits, joinUnits, labelBans, titleBans, linkBans,
  limitsFor, FORMATS, foldQuotes,
} from "../worker/src/earnings-format.js";

const PR = "https://testco.example.com/news/q3-2026-results";
const TR = "https://stockanalysis.com/stocks/tst/transcripts/1-q3-2026/";

test("EFM-1: wordCount counts tokens holding a letter or a digit", () => {
  assert.equal(wordCount("Revenue $12.0M (+180% y/y); adj. EBITDA $0.7M"), 7);
  assert.equal(wordCount("a - b -- c"), 3);
  assert.equal(wordCount("  "), 0);
  assert.equal(wordCount(["one two", "three"]), 3);
  const card = { bullets: [{ n: 1, title: "Prints", text: "Revenue $12.0M.", lines: [] }, { n: 3, title: "Forecast", text: "(no formal guidance)", lines: ['Capex: "flat in 2027"'] }] };
  assert.equal(wordCount(card), 1 + 2 + 1 + 3 + 4);
  assert.equal(wordCount(null), 0);
});

test("EFM-2: cardMarkdown renders the exact card", () => {
  const coverage = {
    format: "coverage", stage: "full", alert: null,
    bullets: [
      { n: 1, title: "Prints", text: "Revenue $12.0M (+180% y/y).", lines: [], withheld_note: null },
      { n: 3, title: "Forecast", text: "(no formal guidance)", lines: ['Capex: "flat in 2027."', 'Pipeline: "over $400 million"'], withheld_note: null },
      { n: 7, title: "Balance sheet", text: "Cash $88.5M; no ATM use.", lines: [], withheld_note: "1 figure withheld: failed source check" },
    ],
    links: { transcript: { url: TR, label: "Transcript", source: "Stock Analysis (data source: Quartr)" }, press_release: { url: PR, label: "Press release" } },
  };
  assert.equal(cardMarkdown(coverage), [
    "1. **Prints.** Revenue $12.0M (+180% y/y).",
    "3. **Forecast** (no formal guidance).",
    '   - Capex: "flat in 2027."',
    '   - Pipeline: "over $400 million"',
    "7. **Balance sheet.** Cash $88.5M; no ATM use. _1 figure withheld: failed source check_",
    "",
    `[Transcript](${TR}) | [Press release](${PR})`,
  ].join("\n"));
  const aux = {
    format: "aux", stage: "full", alert: "Withheld from the prints: revenue",
    bullets: [{ n: 5, title: "Widget supply", text: "Second unit delivered.", lines: [] }],
    links: { transcript: { url: TR, label: "Transcript" }, press_release: { url: PR, label: "Press release" } },
  };
  assert.equal(cardMarkdown(aux), `**Withheld from the prints: revenue**\n\n5. **Widget supply.** Second unit delivered.\n\n[Transcript](${TR}) | [Press release](${PR})`);
  const firstTake = { ...coverage, stage: "first_take", bullets: [{ n: 4, title: "Takeaways", text: "call pending" }], links: { transcript: null, press_release: { url: PR } } };
  assert.equal(cardMarkdown(firstTake), `4. **Takeaways.** call pending\n\nTranscript: pending | [Press release](${PR})`);
  assert.equal(cardMarkdown(firstTake, { transcriptState: "transcript_missing" }), `4. **Takeaways.** call pending\n\nTranscript: none found in 48 h | [Press release](${PR})`);
  // Bullet 3: a title note gets one closing period; an empty text renders the title alone.
  assert.equal(bulletMarkdown({ n: 3, title: "Forecast", text: "(no formal guidance)" }), "3. **Forecast** (no formal guidance).");
  assert.equal(bulletMarkdown({ n: 3, title: "Forecast", text: "(no formal guidance)." }), "3. **Forecast** (no formal guidance).");
  assert.equal(bulletMarkdown({ n: 3, title: "Forecast", text: "" }), "3. **Forecast.**");
  assert.equal(bulletMarkdown({ n: 2, title: "New.", text: "x" }), "2. **New.** x");
  // Only a text that is one bracketed note is a title note; "(a) ... (b) ..." takeaways keep the titled form.
  assert.equal(bulletMarkdown({ n: 3, title: "Forecast", text: "(no formal revenue guidance; capex only)" }), "3. **Forecast** (no formal revenue guidance; capex only).");
  assert.equal(bulletMarkdown({ n: 4, title: "Takeaways", text: "(a) Demand up. (b) Margins down." }), "4. **Takeaways.** (a) Demand up. (b) Margins down.");
  assert.equal(bulletMarkdown({ n: 3, title: "Takeaways", text: "(a) Demand up; (b) margins down" }), "3. **Takeaways.** (a) Demand up; (b) margins down");
  assert.equal(bulletMarkdown({ n: 5, title: "Easy to miss", text: "(One-off) gain of $1.2M." }), "5. **Easy to miss.** (One-off) gain of $1.2M.");
  // A URL with parentheses or spaces stays one link.
  assert.ok(cardMarkdown({ bullets: [], links: { transcript: null, press_release: { url: "https://testco.example.com/a (b)" } } })
    .endsWith("[Press release](https://testco.example.com/a%20%28b%29)"));
});

test("EFM-3: extraFigures reads unmarked scaled counts and multiples", () => {
  const f = extraFigures("basic weighted shares 88.3M, token volume up ~12x y/y, $5M deal, 1,500K units, -2.5bn swing");
  assert.deepEqual(f.map((x) => [x.text, x.value, x.decimals, x.printedScale]), [
    ["88.3M", 88.3e6, 1, 1e6], ["12x", 12, 0, 1], ["1,500K", 1.5e6, 0, 1e3], ["-2.5bn", -2.5e9, 1, 1e9],
  ]);
  assert.deepEqual(extraFigures("Q3M, FY27x, US$7M, EUR 9M"), []);
  assert.deepEqual(extraFigures("trades at 12.5x sales").map((x) => [x.text, x.value, x.decimals]), [["12.5x", 12.5, 1]]);
  // A long digit run costs linear time.
  const t = Date.now();
  assert.deepEqual(extraFigures(`${"1".repeat(100_000)} ${"1,".repeat(50_000)}x`), []);
  assert.ok(Date.now() - t < 1000, `took ${Date.now() - t} ms`);
});

test("EFM-4: quotes, clauses and bans", () => {
  const open = String.fromCharCode(0x201c), close = String.fromCharCode(0x201d);
  assert.equal(foldQuotes(`${open}a${close}`), '"a"');
  assert.deepEqual(quotedSpans(`said ${open}flat; up${close} and "x"`).map((q) => q.text), ["flat; up", "x"]);
  const split = splitUnits('A $1M; B "c; d" e; F');
  assert.equal(split.sep, "; ");
  assert.deepEqual(split.units.map((u) => u.text), ["A $1M", 'B "c; d" e', "F"]);
  assert.equal(joinUnits(split, new Set([1])), "A $1M; F");
  const sentences = splitUnits("One. Two. Three.");
  assert.deepEqual(sentences.units.map((u) => u.text), ["One.", "Two.", "Three."]);
  assert.equal(joinUnits(sentences, new Set([2])), "One. Two.");
  assert.deepEqual(splitUnits("Up. adj. EBITDA rose vs. plan. U.S. sales e.g. widgets. Done.").units.map((u) => u.text),
    ["Up.", "adj. EBITDA rose vs. plan.", "U.S. sales e.g. widgets.", "Done."]);
  assert.deepEqual(labelBans("Revenue (PR) up; RPO not like for like (computed)"), ["(PR)", "(computed)", "like-for-like"]);
  assert.deepEqual(labelBans("Revenue up"), []);
  assert.deepEqual(titleBans("[Chosen] topic"), ["[ ]", "Chosen"]);
  assert.deepEqual(linkBans("see www.example.com and [x](y)"), ["url", "markdown link"]);
  assert.deepEqual(limitsFor("coverage"), { words: [150, 220], bullets: [7, 8], bullet_words: [15, 30], quote_words_max: 40, forecast_quote_words_max: 15 });
  assert.deepEqual(limitsFor("aux").bullets, [5, 5]);
  assert.equal(limitsFor("other"), null);
  assert.deepEqual(FORMATS.coverage.titles, ["Prints", "New", "Forecast", "Takeaways", "Easy to miss", "Highlights", "Balance sheet"]);
});
