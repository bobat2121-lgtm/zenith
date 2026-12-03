// Earnings summaries: the verifier (worker/src/earnings-verify.js). Synthetic Testco texts and summaries
// only (test/fixtures/earnings/verify/): a release with an "in thousands" table and accounting parentheses,
// a call transcript, and a remarks text of another company (entity check failed).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { verifySummary, calcKindE, cardFigures, valueMatches, halfUnit, quoteMultiples, VERIFIER_VERSION } from "../worker/src/earnings-verify.js";
import { cardMarkdown } from "../worker/src/earnings-format.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const DIR = new URL("./fixtures/earnings/verify/", import.meta.url);
const readJson = (f) => JSON.parse(readFileSync(new URL(f, DIR), "utf8"));
const sha = (s) => createHash("sha256").update(s).digest("hex");
const CLAIM = readJson("claim.json");
const TEXTS = CLAIM.texts.map(({ file, ...t }) => { const body = readFileSync(new URL(file, DIR), "utf8"); return { ...t, body, sha256: sha(body) }; });
const RELEASE_ONLY = TEXTS.filter((t) => t.kind === "release");
const EVENT = CLAIM.event;
const clone = (x) => JSON.parse(JSON.stringify(x));
const cov = () => readJson("coverage-full.json");
const verify = (s, { texts = TEXTS, event = EVENT } = {}) => verifySummary(s, { event, stage: s.stage, format: s.format, texts: clone(texts) });
const classes = (r) => r.blocking.map((f) => f.class);
const bullet = (s, n) => s.bullets.find((b) => b.n === n);

// A fact added to bullet 5 (no figure there needs it): its verdict.
function verdictOf(fact, { texts = TEXTS } = {}) {
  const s = cov();
  bullet(s, 5).facts.push({ id: "probe", ...fact });
  const r = verify(s, { texts });
  assert.deepEqual(r.blocking, [], "probe summary has no blocking failure");
  return r.verdicts.find((v) => v.id === "probe");
}
const withBody = (kind, edit) => TEXTS.map((t) => (t.kind === kind ? { ...t, body: edit(t.body) } : t));

const importsOf = (file) => {
  const src = readFileSync(new URL(`../worker/src/${file}`, import.meta.url), "utf8");
  return [...new Set([...src.matchAll(/^\s*(?:import|export)\b[^;]*?from\s+["']([^"']+)["']/gm), ...src.matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)/g)].map((m) => m[1]))];
};

test("EV-0: the verifier loads in plain Node, imports only the allowed modules, and the shared judges are unchanged", () => {
  const run = spawnSync(process.execPath, ["-e", "import('./worker/src/earnings-verify.js').then((m) => console.log(typeof m.verifySummary, m.VERIFIER_VERSION))"],
    { cwd: ROOT, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout.trim(), "function ev2");
  assert.equal(VERIFIER_VERSION, "ev2");
  assert.deepEqual(importsOf("earnings-verify.js").sort(), ["./earnings-detect.js", "./earnings-format.js", "./grade-figures.js", "./quote-match.js"]);
  assert.deepEqual(importsOf("earnings-format.js"), []);
  assert.deepEqual(importsOf("earnings-detect.js"), ["./et.js"]);
  assert.deepEqual(importsOf("et.js"), []);
  assert.deepEqual(importsOf("quote-match.js"), []);
  assert.deepEqual(importsOf("grade-figures.js"), []);
  const pinned = {
    "quote-match.js": "f8b1783223ac8287f6471b4736f38c1c98a31f3ab9e6d7f1d3ca9d711511c2a9",
    "grade-figures.js": "432862f9ce831b8fae83c532b9444af16b324f1058e0cf939228375f27af96bb",
  };
  for (const [f, want] of Object.entries(pinned)) {
    const body = readFileSync(new URL(`../worker/src/${f}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
    assert.equal(sha(body), want, `${f} is byte-identical to main`);
  }
});

test("EV-1: a good coverage full summary passes with no failure and in budget", () => {
  const r = verify(cov());
  assert.equal(r.ok, true);
  assert.deepEqual(r.blocking, []);
  assert.deepEqual(r.failures, []);
  assert.deepEqual(r.withheld, []);
  assert.deepEqual(r.warnings, []);
  assert.ok(r.counts.words >= 150 && r.counts.words <= 220, String(r.counts.words));
  assert.equal(r.counts.figures_withheld, 0);
  assert.equal(r.counts.quotes_total, 3);
  assert.ok(r.counts.figures_total >= 15);
  assert.equal(r.card.alert, null);
  assert.equal(r.card.bullets.length, 7);
  assert.equal(r.card.period_label, "third quarter 2026");
  assert.deepEqual(r.card.links, {
    transcript: { url: "https://stockanalysis.com/stocks/tst/transcripts/1-q3-2026/", label: "Transcript", source: "Stock Analysis (data source: Quartr)" },
    press_release: { url: "https://testco.example.com/news/q3-2026-results", label: "Press release" },
  });
  const v = Object.fromEntries(r.verdicts.map((x) => [x.id, x]));
  assert.equal(v.rev.text_id, 31);
  assert.equal(v.rev.E, 12_040_000);
  assert.equal(v.opl.E, -1_830_000);
  assert.equal(v.ebitda.verdict, "derived");
  assert.equal(v.ebitda.E, 720_000);
  assert.equal(v.ws.text_id, 32);
  assert.deepEqual(v.rev.figures, ["$12.0M"]);
  const md = cardMarkdown(r.card);
  assert.ok(md.startsWith("1. **Prints.** Revenue $12.0M (+180% y/y);"));
  assert.ok(md.includes("\n3. **Forecast** (no formal guidance).\n   - New contract: "));
  assert.ok(md.endsWith("[Transcript](https://stockanalysis.com/stocks/tst/transcripts/1-q3-2026/) | [Press release](https://testco.example.com/news/q3-2026-results)"));
});

test("EV-2: each blocking class refuses the summary", () => {
  const cases = [
    ["missing bullet 7", (s) => { s.bullets.pop(); }, "bullets"],
    ["wrong order", (s) => { [s.bullets[1], s.bullets[2]] = [s.bullets[2], s.bullets[1]]; }, "bullets"],
    ["bullet 3 with 2 lines", (s) => { bullet(s, 3).lines.pop(); }, "forecast_lines"],
    ["(PR) label", (s) => { bullet(s, 2).text += " (PR)"; }, "label"],
    ["not like-for-like", (s) => { bullet(s, 1).text = bullet(s, 1).text.replace("no target", "not like-for-like"); }, "label"],
    ["newline in text", (s) => { bullet(s, 6).text = bullet(s, 6).text.replace("; ground", ";\nground"); }, "newline"],
    ["unbalanced quote", (s) => { bullet(s, 2).text += ' "a record'; }, "quotes"],
    ["wrong period", (s) => { s.period = "Q2 2026"; }, "period"],
    ["press release URL not in texts", (s) => { s.links.press_release = "https://testco.example.com/news/other"; }, "links"],
    ["transcript null in full stage", (s) => { s.links.transcript = null; }, "links"],
    ["event_id not the claim's", (s) => { s.event_id = 13; }, "shape"],
    ["a link in bullet text", (s) => { bullet(s, 2).text += " See https://testco.example.com/x"; }, "label"],
    ["fact with an unknown op", (s) => { bullet(s, 1).facts[2].op = "avg"; }, "facts"],
    ["fact from a later fact", (s) => { bullet(s, 1).facts[2].from = ["rev", "deal"]; }, "facts"],
    ["wrong title", (s) => { bullet(s, 2).title = "News"; }, "title"],
    ["text over 45 words", (s) => { bullet(s, 6).text += ` ${"word ".repeat(30).trim()}`; }, "words"],
    ["text over 1000 characters", (s) => { bullet(s, 5).text = "1".repeat(1001); }, "words"],
    ["forecast line over 400 characters", (s) => { bullet(s, 3).lines[0] = `New contract: "${"a".repeat(400)}"`; }, "words"],
    ["title over 80 characters", (s) => { bullet(s, 2).title = "N".repeat(81); }, "words"],
  ];
  for (const [name, edit, cls] of cases) {
    const s = cov();
    edit(s);
    const r = verify(s);
    assert.equal(r.ok, false, name);
    assert.ok(classes(r).includes(cls), `${name}: ${JSON.stringify(r.blocking)}`);
  }
  const aux = readJson("aux-full.json");
  for (const [name, title, cls] of [["bracketed aux bullet 5 title", "[Widget supply]", "label"], ["Chosen in a title", "Chosen widget supply", "label"]]) {
    const s = clone(aux);
    bullet(s, 5).title = title;
    const r = verify(s);
    assert.equal(r.ok, false, name);
    assert.ok(classes(r).includes(cls), name);
  }
  // Curly quotes fold before the balance check; a bullet of the other format's titles is refused.
  const s = cov();
  bullet(s, 2).text += ` ${String.fromCharCode(0x201c)}a record widget contract${String.fromCharCode(0x201c)}`;
  assert.ok(!classes(verify(s)).includes("quotes"));
  for (const bad of [null, 7, "x", [], { bullets: "no" }]) {
    const r = verifySummary(bad, { event: EVENT, stage: "full", format: "coverage", texts: TEXTS });
    assert.equal(r.ok, false);
    assert.ok(r.blocking.length > 0 && classes(r).every((c) => c === "shape"), JSON.stringify(r.blocking));
    assert.equal(r.card, null);
  }
});

test("EV-3: table scale and the value convention", () => {
  const table = { kind: "money", value: 12040, scale: 1000, quote: "Revenue $ 12,040", src: "release" };
  assert.equal(verdictOf(table).accepted, true);
  assert.equal(verdictOf(table).E, 12_040_000);
  const millions = withBody("release", (b) => b.replace("                              Three months", "(in millions)\n                              Three months"));
  assert.equal(verdictOf(table, { texts: millions }).verdict, "scale");
  // A scaled expression carries its scale in value.
  const q = "Record quarterly revenue of $12.0 million";
  assert.equal(verdictOf({ kind: "money", value: 12_000_000, scale: 1, quote: q, src: "release" }).accepted, true);
  assert.equal(verdictOf({ kind: "money", value: 12.0, scale: 1e6, quote: q, src: "release" }).verdict, "value_mismatch");
  assert.equal(verdictOf({ kind: "money", value: 12_000_000, scale: 1e6, quote: q, src: "release" }).verdict, "scale");
  const abbr = withBody("release", (b) => `${b}\nTestco revenue reached $12.0M in the quarter.\n`);
  const qa = "Testco revenue reached $12.0M in the quarter";
  assert.equal(verdictOf({ kind: "money", value: 12_000_000, quote: qa, src: "release" }, { texts: abbr }).accepted, true);
  assert.equal(verdictOf({ kind: "money", value: 12.0, scale: 1e6, quote: qa, src: "release" }, { texts: abbr }).verdict, "value_mismatch");
  assert.equal(verdictOf({ kind: "money", value: 12_000_000, scale: 1e6, quote: qa, src: "release" }, { texts: abbr }).verdict, "scale");
  // A scaled expression under an "(in thousands)" header still carries its own scale: scale 1000 fails.
  const underHeader = withBody("release", (b) => `${b}
(in thousands)
Testco segment revenue reached $12.0 million in the quarter.
`);
  const qh = "Testco segment revenue reached $12.0 million in the quarter";
  assert.equal(verdictOf({ kind: "money", value: 12_000_000, quote: qh, src: "release" }, { texts: underHeader }).accepted, true);
  assert.equal(verdictOf({ kind: "money", value: 12_000_000, scale: 1000, quote: qh, src: "release" }, { texts: underHeader }).verdict, "scale");
  // Basis points are percentage points.
  assert.equal(verdictOf({ kind: "pct", value: 11.60, quote: "an increase of 1,160 bps", src: "release" }).accepted, true);
  assert.equal(verdictOf({ kind: "pct", value: 1160, quote: "an increase of 1,160 bps", src: "release" }).verdict, "value_mismatch");
});

test("EV-4: the accounting sign", () => {
  const ok = verdictOf({ kind: "money", value: 1830, scale: 1000, negate: true, quote: "Operating loss (1,830)", src: "release" });
  assert.equal(ok.accepted, true);
  assert.equal(ok.E, -1_830_000);
  assert.equal(verdictOf({ kind: "money", value: 940, scale: 1000, negate: true, quote: "Depreciation 940", src: "release" }).verdict, "sign");
  // A bare parenthesised number has no label word and is refused; the number alone never matches inside "( )".
  const bare = verdictOf({ kind: "money", value: 1830, scale: 1000, negate: true, quote: "(1,830)", src: "release" });
  assert.equal(bare.accepted, false);
  assert.equal(bare.verdict, "bare");
  assert.equal(verdictOf({ kind: "money", value: 1830, scale: 1000, negate: true, quote: "1,830", src: "release" }).verdict, "not_found");
});

test("EV-5: the half-unit rule", () => {
  const fig = (s) => { const f = cardFigures(s); assert.equal(f.length, 1, s); return f[0]; };
  assert.equal(valueMatches(fig("$12.0M"), 12.04e6), true);
  assert.equal(valueMatches(fig("$12.0M"), 12.06e6), false);
  assert.equal(halfUnit(fig("$12.0M")), 0.05e6);
  assert.equal(valueMatches(fig("48.6%"), 48.64), true);
  assert.equal(valueMatches(fig("48.6%"), 48.66), false);
  assert.equal(valueMatches(fig("+180%"), 180.4), true);
  assert.equal(valueMatches(fig("~$24M"), 23.5e6), true);
  assert.equal(valueMatches(fig("~$24M"), 23.2e6), false);
  assert.equal(valueMatches(fig("2M+ units"), 2.2e6), true);
  assert.equal(valueMatches(fig("2M+ units"), 1.8e6), false);
  assert.equal(valueMatches(fig("over $400M"), 401e6), true);
  assert.equal(valueMatches(fig("under $5.0M"), 5.2e6), false);
  assert.equal(valueMatches(fig("-$3.9M"), -3.9e6), true);
  assert.equal(valueMatches(fig("-$3.9M"), 3.9e6), false);
  const bps = fig("+1,160 bps");
  assert.equal(halfUnit(bps), 0.005);
  assert.equal(valueMatches(bps, 71.4 - 59.80), true);
  assert.equal(valueMatches(bps, 11.61), false);
  // In the full run the bps figure is covered by the diff calc.
  const r = verify(cov());
  const gmBps = r.verdicts.find((v) => v.id === "gm_bps");
  assert.deepEqual(gmBps.figures, ["+1,160 bps"]);
  // A figure off by more than half a unit is withheld.
  const s = cov();
  bullet(s, 7).text = bullet(s, 7).text.replace("$88.5M", "$88.6M");
  const r2 = verify(s);
  assert.deepEqual(r2.failures.map((f) => [f.class, f.bullet, f.reason, f.snippet]), [["figure", 7, "uncovered", "$88.6M"]]);
  // A count written with a scale word reads as unmarked money; a count fact covers it.
  const s6 = cov();
  bullet(s6, 7).text = bullet(s6, 7).text.replace("shares 96.4M", "shares 96.4 million");
  const r6 = verify(s6);
  assert.deepEqual(r6.failures, []);
  assert.deepEqual(r6.verdicts.find((v) => v.id === "shares").figures, ["96.4 million"]);
  // Years, small counts, number words and quoted figures are no figures.
  assert.deepEqual(cardFigures('In 2027-28 and 2026, three units, 5 sites, "$9.9M quoted"').map((f) => f.text), []);
});

test("EV-6: computed facts", () => {
  const r = verify(cov());
  const v = Object.fromEntries(r.verdicts.map((x) => [x.id, x]));
  assert.equal(v.rev_yy.verdict, "derived");
  assert.ok(Math.abs(v.rev_yy.E - 180) < 1e-9);
  assert.equal(v.ebitda_yy.verdict, "n.m.");
  assert.deepEqual(v.ebitda_yy.figures, []);
  const s = cov();
  bullet(s, 1).facts.find((f) => f.id === "rev_yy").value = 170;
  const r2 = verify(s);
  assert.equal(r2.verdicts.find((x) => x.id === "rev_yy").verdict, "calc_mismatch");
  assert.deepEqual(r2.failures.map((f) => f.reason), ["calc_mismatch"]);
  // A figure resting on an n.m. growth covers nothing.
  const s3 = cov();
  bullet(s3, 1).text = bullet(s3, 1).text.replace("(y/y n.m.)", "(+18% y/y)");
  bullet(s3, 1).facts.find((f) => f.id === "ebitda_yy").value = 18;
  assert.deepEqual(verify(s3).failures.map((f) => f.reason), ["uncovered"]);
  // calcKindE, one case per op.
  const usd = { kind: "money", cur: "USD" }, eur = { kind: "money", cur: "EUR" }, pct = { kind: "pct", cur: null }, cnt = { kind: "count", cur: null };
  assert.deepEqual(calcKindE("sum", [usd, usd, usd]), { kind: "money", cur: "USD" });
  assert.equal(calcKindE("sum", [usd, eur]), null);
  assert.equal(calcKindE("diff", [usd, eur]), null);
  assert.deepEqual(calcKindE("diff", [pct, pct]), { kind: "pct", cur: null });
  assert.deepEqual(calcKindE("ratio_pct", [usd, usd]), { kind: "pct", cur: null });
  assert.deepEqual(calcKindE("growth_pct", [cnt, cnt]), { kind: "pct", cur: null });
  assert.deepEqual(calcKindE("ratio", [usd, usd]), { kind: "count", cur: null });
  assert.deepEqual(calcKindE("div", [usd, cnt]), { kind: "money", cur: "USD" });
  assert.deepEqual(calcKindE("mul", [usd, pct]), { kind: "money", cur: "USD" });
  assert.equal(calcKindE("mul", [usd, usd]), null);
  assert.equal(calcKindE("mul", [cnt, cnt]), null);
  assert.equal(calcKindE("mul", [pct, cnt]), null);
  // A computed fact whose kind its inputs cannot give is refused.
  const s4 = cov();
  bullet(s4, 1).facts.find((f) => f.id === "rev_yy").kind = "money";
  bullet(s4, 1).facts.find((f) => f.id === "rev_yy").value = 180;
  assert.equal(verify(s4).verdicts.find((x) => x.id === "rev_yy").verdict, "calc_kind");
});

test("EV-7: an uncovered figure withholds only its clause", () => {
  const s = cov();
  bullet(s, 5).text = "Service revenue fell to $2.1M on lower non-cash license revenue; backlog stands at $77.0M; that license expires in November and its renewal is unsettled.";
  const r = verify(s);
  assert.equal(r.ok, true);
  assert.deepEqual(r.failures, [{ class: "figure", bullet: 5, reason: "uncovered", snippet: "$77.0M" }]);
  assert.deepEqual(r.withheld, [{ bullet: 5, unit_text: "backlog stands at $77.0M", reasons: ["uncovered"], figures: ["$77.0M"] }]);
  const b5 = r.card.bullets[4];
  assert.equal(b5.text, "Service revenue fell to $2.1M on lower non-cash license revenue; that license expires in November and its renewal is unsettled.");
  assert.equal(b5.withheld_note, "1 figure withheld: failed source check");
  assert.equal(r.card.alert, null);
  assert.equal(r.counts.figures_withheld, 1);
  // With no "; " the sentence goes.
  const s2 = cov();
  bullet(s2, 2).text = "A contract worth ~$24M was signed after quarter-end. Backlog stands at $77.0M. It is not yet in RPO.";
  const r2 = verify(s2);
  assert.equal(r2.card.bullets[1].text, "A contract worth ~$24M was signed after quarter-end. It is not yet in RPO.");
  // An abbreviation's period ends no sentence: the "adj. EBITDA" sentence goes whole.
  const s4 = cov();
  bullet(s4, 1).text = "Revenue $12.0M, a record for the company this year. adj. EBITDA $0.5M was positive for the quarter overall.";
  const r4 = verify(s4);
  assert.equal(r4.card.bullets[0].text, "Revenue $12.0M, a record for the company this year.");
  assert.deepEqual(r4.withheld.map((w) => w.unit_text), ["adj. EBITDA $0.5M was positive for the quarter overall."]);
  assert.equal(r4.card.alert, "Withheld from the prints: adj. EBITDA");
  // Every unit gone: the text is empty and only the note shows.
  const s3 = cov();
  bullet(s3, 2).text = "Backlog stands at $77.0M; orders stand at $55.0M.";
  const r3 = verify(s3);
  assert.equal(r3.card.bullets[1].text, "");
  assert.equal(r3.card.bullets[1].withheld_note, "2 figures withheld: failed source check");
});

test("EV-8: a withheld revenue clause in the prints raises the alert", () => {
  const s = cov();
  bullet(s, 1).text = bullet(s, 1).text.replace("Revenue $12.0M", "Revenue $12.5M");
  const r = verify(s);
  assert.equal(r.card.alert, "Withheld from the prints: revenue");
  assert.equal(r.withheld[0].unit_text, "Revenue $12.5M (+180% y/y)");
  assert.ok(cardMarkdown(r.card).startsWith("**Withheld from the prints: revenue**\n\n1. **Prints.** adj. EBITDA"));
});

test("EV-9: card quotes", () => {
  const s = cov();
  bullet(s, 2).text += ' Management called it "a record widget deal for us".';
  const forecast = bullet(s, 3);
  forecast.lines[0] = 'New contract: "We expect the new contract to add to remaining performance obligations in the fourth quarter, said"';
  const r = verify(s);
  assert.deepEqual(r.failures.map((f) => [f.class, f.bullet, f.line ?? null, f.reason]),
    [["quote", 2, null, "quote_not_found"], ["quote", 3, 0, "quote_too_long"]]);
  assert.equal(r.card.bullets[2].lines.length, 2);
  assert.equal(r.withheld.find((w) => w.bullet === 3).line, 0);
  assert.equal(r.counts.quotes_withheld, 2);
  assert.equal(r.card.bullets[1].withheld_note, "1 figure withheld: failed source check");
});

test("EV-10: release first", () => {
  const s = cov();
  bullet(s, 1).text += "; segment share 61%";
  const r = verify(s);
  assert.deepEqual(r.failures, []);
  assert.deepEqual(r.warnings.map((w) => [w.class, w.bullet]), [["per_transcript", 1]]);
  assert.equal(r.verdicts.find((v) => v.id === "ws").per_transcript, true);
  assert.ok(!JSON.stringify(r.card).includes("per transcript"));
  const s2 = cov();
  bullet(s2, 1).text = bullet(s2, 1).text.replace("gross margin 71.4% (+1,160 bps)", "gross margin 70.9%");
  bullet(s2, 4).facts.push({ id: "gm_t", kind: "pct", value: 70.9, item: "Gross Margin", quote: "Gross margin was 70.9%", src: "transcript" });
  const r2 = verify(s2);
  assert.deepEqual(r2.failures.map((f) => [f.bullet, f.reason, f.snippet]), [[1, "release_differs", "70.9%"]]);
  assert.equal(r2.withheld[0].unit_text, "gross margin 70.9%");
  assert.equal(r2.card.alert, "Withheld from the prints: gross margin");
  assert.ok(r2.flags.includes("release_transcript_differ"));
});

test("EV-11: a fact from a text that failed the entity check fails", () => {
  const v = verdictOf({ kind: "money", value: 7_500_000, quote: "Othercorp revenue was $7.5 million", src: "remarks" });
  assert.equal(v.accepted, false);
  assert.equal(v.verdict, "not_found");
  const flipped = TEXTS.map((t) => (t.kind === "remarks" ? { ...t, entity_ok: 1 } : t));
  assert.equal(verdictOf({ kind: "money", value: 7_500_000, quote: "Othercorp revenue was $7.5 million", src: "remarks" }, { texts: flipped }).accepted, true);
});

test("EV-12: first take", () => {
  const s = readJson("coverage-first-take.json");
  const r = verify(s, { texts: RELEASE_ONLY });
  assert.deepEqual(r.blocking, []);
  assert.deepEqual(r.failures.map((f) => f.reason), []);
  assert.equal(cardMarkdown(r.card).split("\n").at(-1), "Transcript: pending | [Press release](https://testco.example.com/news/q3-2026-results)");
  // A transcript fact is refused: no transcript text is given at first take.
  const s2 = clone(s);
  bullet(s2, 6).facts.push({ id: "t", kind: "pct", value: 61, quote: "Widget Systems was 61% of revenue", src: "transcript" });
  bullet(s2, 6).text += " Widget Systems 61% of the mix.";
  const r2 = verify(s2, { texts: TEXTS });
  assert.equal(r2.verdicts.find((v) => v.id === "t").verdict, "not_found");
  assert.deepEqual(r2.failures.map((f) => f.reason), ["not_found"]);
  // Bullets 4 and 5 must read "call pending".
  const s3 = clone(s);
  bullet(s3, 4).text = "Too early to tell.";
  assert.ok(classes(verify(s3, { texts: RELEASE_ONLY })).includes("pending"));
  // A first take may have a single forecast line; a full summary may not.
  const s4 = clone(s);
  bullet(s4, 3).lines = bullet(s4, 3).lines.slice(0, 1);
  assert.deepEqual(verify(s4, { texts: RELEASE_ONLY }).blocking, []);
});

test("EV-13: auxiliary format", () => {
  const r = verify(readJson("aux-full.json"));
  assert.equal(r.ok, true);
  assert.deepEqual(r.failures, []);
  assert.deepEqual(r.warnings, []);
  assert.ok(r.counts.words >= 100 && r.counts.words <= 150, String(r.counts.words));
  assert.equal(r.card.bullets[4].title, "Widget supply");
  const ft = verify(readJson("aux-first-take.json"), { texts: RELEASE_ONLY });
  assert.deepEqual(ft.blocking, []);
  assert.deepEqual(ft.failures, []);
  assert.equal(ft.card.bullets.length, 4);
  const six = readJson("aux-full.json");
  six.bullets.push({ n: 6, title: "More", text: "x" });
  assert.ok(classes(verify(six)).includes("bullets"));
  const lower = readJson("aux-full.json");
  bullet(lower, 5).title = "widget supply";
  assert.ok(classes(verify(lower)).includes("title"));
});

test("EV-14: a bare table quote is accepted only with a label word", () => {
  const labelled = verdictOf({ kind: "money", value: 12040, scale: 1000, quote: "Revenue $ 12,040", src: "release" });
  assert.equal(labelled.verdict, "bare");
  assert.equal(labelled.accepted, true);
  const bare = verdictOf({ kind: "money", value: 12040, scale: 1000, quote: "$ 12,040", src: "release" });
  assert.equal(bare.verdict, "bare");
  assert.equal(bare.accepted, false);
});

test("EV-15: never throws on garbage", () => {
  let seed = 7;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const value = (d) => {
    const k = Math.floor(rnd() * (d > 3 ? 5 : 8));
    if (k === 0) return null;
    if (k === 1) return rnd() < 0.5;
    if (k === 2) return Math.floor(rnd() * 2000) - 1000;
    if (k === 3) return ["", "Prints", "call pending", "\n", "$1.0M", '"', "bullets"][Math.floor(rnd() * 7)];
    if (k === 4) return rnd() * 1e12;
    if (k <= 6) return Array.from({ length: Math.floor(rnd() * 4) }, () => value(d + 1));
    const keys = ["event_id", "stage", "format", "bullets", "n", "title", "text", "lines", "facts", "links", "period", "x"];
    return Object.fromEntries(Array.from({ length: Math.floor(rnd() * 6) }, () => [keys[Math.floor(rnd() * keys.length)], value(d + 1)]));
  };
  for (let i = 0; i < 200; i++) {
    const v = value(0);
    const r = verifySummary(v, { event: EVENT, stage: "full", format: "coverage", texts: TEXTS });
    assert.equal(r.ok, false);
    assert.ok(r.blocking.some((f) => f.class === "shape" || f.class === "internal"), JSON.stringify(v));
  }
  assert.equal(verifySummary(cov(), null).ok, false);
  assert.equal(verifySummary(cov(), { event: EVENT, stage: "full", format: "coverage", texts: "x" }).ok, false);
});

test("EV-16: the link rules and the IR warning", () => {
  // A remarks text that failed the entity check is never linked: a first take may leave the transcript null.
  const ft = readJson("coverage-first-take.json");
  const withOther = TEXTS.filter((t) => t.kind === "release" || t.kind === "remarks");
  assert.deepEqual(verify(ft, { texts: withOther }).blocking, []);
  const other = TEXTS.find((t) => t.kind === "remarks");
  const s = cov();
  s.links.transcript = other.url;
  assert.ok(classes(verify(s)).includes("links"));
  // The SEC copy linked while the company's own release exists: warned, whether or not texts carry a source.
  const sec = { text_id: 34, kind: "release", trust: "issuer", source: "doc_store", url: "https://www.sec.gov/Archives/edgar/data/1/000000000126000001/ex99-1.htm",
    entity_ok: 1, body: TEXTS[0].body, sha256: TEXTS[0].sha256 };
  const s2 = cov();
  s2.links.press_release = sec.url;
  const withSource = verify(s2, { texts: [...TEXTS, sec] });
  const noSource = verify(s2, { texts: [...TEXTS, sec].map(({ source, ...t }) => t) });
  assert.deepEqual(withSource.flags, ["press_release_not_ir"]);
  assert.deepEqual(noSource.flags, ["press_release_not_ir"]);
  assert.deepEqual(verify(cov(), { texts: [...TEXTS, sec] }).flags, []);
});

test("EV-17: a huge token is refused quickly", () => {
  const s = cov();
  bullet(s, 5).text = "1".repeat(150_000);
  const t = Date.now();
  const r = verify(s);
  assert.ok(Date.now() - t < 2000, `took ${Date.now() - t} ms`);
  assert.equal(r.ok, false);
  assert.ok(classes(r).includes("words"));
});

// --- Multiples ---------------------------------------------------------------------------------------------------
// Synthetic multiples appended to the release, and one to the remarks of the other company (entity check failed).
const MULTIPLES = "\nWidget orders grew nearly 12x year-over-year. Gizmo bookings grew nearly 4x year-over-year. "
  + "Testsat users grew 14 times over the year. Testco now serves 12 cities. Testco orders were 1.5x the quarter's revenue.\n";
const withMultiples = () => TEXTS.map((t) => (t.kind === "release" ? { ...t, body: t.body + MULTIPLES }
  : t.kind === "remarks" ? { ...t, body: `${t.body}\nOthercorp volume grew 12x year-over-year.\n` } : t));
const ORDERS_X = { id: "orders_x", kind: "multiple", value: 12, quote: "Widget orders grew nearly 12x year-over-year", src: "release" };
// Bullet 2 with a clause appended and facts added, checked against the texts with the multiples.
function withB2(append, facts = [], { texts = withMultiples() } = {}) {
  const s = cov();
  bullet(s, 2).text += append;
  bullet(s, 2).facts.push(...facts.map(clone));
  return verify(s, { texts });
}
const figFails = (r) => r.failures.map((f) => [f.bullet, f.reason, f.snippet]);
const verdictIn = (r, id) => r.verdicts.find((v) => v.id === id);

test("EV-18: a card multiple rests on a multiple fact whose quote states the same multiple", () => {
  // The quote side: a number followed by x (or the sign U+00D7) or by the word times; nothing glued before it.
  assert.deepEqual(quoteMultiples("grew 12x, 2.5\u00d7 and 14 times; 1,000x; 3.0x").map((m) => m.value), [12, 2.5, 14, 1000, 3]);
  assert.deepEqual(quoteMultiples("a12x, 12xyz, three times, 12 timestamps, v2.5x"), []);
  assert.deepEqual(quoteMultiples("grew 14x").map((m) => m.value), [14], "no 4x inside 14x");
  // The card side marks a multiple (even one below 10) and keeps its qualifier.
  assert.deepEqual(cardFigures("orders up ~12x y/y; 12 sites; nearly 4x").map((f) => [f.text, Boolean(f.multiple), f.qual]),
    [["12x", true, "about"], ["12", false, null], ["4x", true, "about"]]);

  // Passes: the same number, with or without a qualifier; "times" in the quote; a multiple below 10.
  for (const shown of ["~12x", "nearly 12x", "almost 12x", "12x", "12.0x"]) {
    const r = withB2(`; widget orders up ${shown} y/y`, [ORDERS_X]);
    assert.deepEqual(r.failures, [], shown);
    const v = verdictIn(r, "orders_x");
    assert.deepEqual([v.verdict, v.accepted, v.E, v.text_id], ["verified", true, 12, 31]);
    assert.deepEqual(v.figures, [shown.replace(/^\D+/, "")]);
  }
  assert.deepEqual(withB2("; Testsat users up 14x", [{ id: "users_x", kind: "multiple", value: 14, quote: "Testsat users grew 14 times over the year", src: "release" }]).failures, []);
  const small = withB2("; gizmo bookings up nearly 4x", [{ id: "book_x", kind: "multiple", value: 4, quote: "Gizmo bookings grew nearly 4x year-over-year", src: "release" }]);
  assert.deepEqual(small.failures, []);
  assert.equal(small.counts.figures_total, verify(cov()).counts.figures_total + 1, "a multiple below 10 is a figure");

  // Fails: another number, even after "~"; a quote with 4x never backs 14x, and 12x never backs 2x.
  const book4 = { id: "book_x", kind: "multiple", value: 4, quote: "Gizmo bookings grew nearly 4x year-over-year", src: "release" };
  const r14 = withB2("; gizmo bookings up 14x", [{ ...book4, value: 14 }]);
  assert.equal(verdictIn(r14, "book_x").verdict, "value_mismatch");
  assert.deepEqual(figFails(r14), [[2, "value_mismatch", "14x"]]);
  assert.deepEqual(figFails(withB2("; gizmo bookings up 14x", [book4])), [[2, "multiple_uncovered", "14x"]]);
  assert.deepEqual(figFails(withB2("; gizmo bookings up ~3.9x", [book4])), [[2, "multiple_uncovered", "3.9x"]]);
  const r39 = withB2("; gizmo bookings up ~3.9x", [{ ...book4, value: 3.9 }]);
  assert.equal(verdictIn(r39, "book_x").verdict, "value_mismatch", "a multiple fact states the quote's own number");
  assert.deepEqual(figFails(r39), [[2, "value_mismatch", "3.9x"]]);
  assert.equal(verdictIn(withB2("", [{ ...ORDERS_X, value: 2 }]), "orders_x").verdict, "value_mismatch");

  // No fact, or only a count fact (the shared judge reads no number in "12x"): the multiple's own reason,
  // never value_mismatch.
  assert.deepEqual(figFails(withB2("; widget orders up ~12x y/y")), [[2, "multiple_uncovered", "12x"]]);
  const asCount = withB2("; widget orders up ~12x y/y", [{ ...ORDERS_X, kind: "count" }]);
  assert.equal(verdictIn(asCount, "orders_x").verdict, "value_mismatch");
  assert.deepEqual(figFails(asCount), [[2, "multiple_uncovered", "12x"]]);

  // Nothing loosened: a passing count fact never backs a multiple, and a multiple fact backs no plain number.
  const cities = { id: "cities", kind: "count", value: 12, quote: "Testco now serves 12 cities", src: "release" };
  const rc = withB2("; widget orders up 12x", [cities]);
  assert.equal(verdictIn(rc, "cities").accepted, true);
  assert.deepEqual(figFails(rc), [[2, "multiple_uncovered", "12x"]]);
  assert.deepEqual(figFails(withB2("; Testco serves 12 cities", [ORDERS_X])), [[2, "uncovered", "12"]]);
  assert.deepEqual(figFails(withB2("; Testco serves 12 cities", [ORDERS_X, cities])), []);
  // A multiple fact is no input of a computed fact.
  const sum = withB2("", [ORDERS_X, { id: "twice", kind: "count", value: 24, src: "calc", op: "sum", from: ["orders_x", "orders_x"] }]);
  assert.equal(verdictIn(sum, "twice").verdict, "calc_kind");

  // The quote must be found in a text whose entity check passed, and needs a label word.
  const other = { id: "other_x", kind: "multiple", value: 12, quote: "Othercorp volume grew 12x year-over-year", src: "remarks" };
  const ro = withB2("; volume up 12x", [other]);
  assert.equal(verdictIn(ro, "other_x").verdict, "not_found");
  assert.deepEqual(figFails(ro), [[2, "not_found", "12x"]]);
  const flipped = withMultiples().map((t) => (t.kind === "remarks" ? { ...t, entity_ok: 1 } : t));
  assert.deepEqual(withB2("; volume up 12x", [other], { texts: flipped }).failures, []);
  const bare = withB2("; widget orders up 12x", [{ ...ORDERS_X, quote: "12x" }]);
  assert.equal(verdictIn(bare, "orders_x").verdict, "bare");
  assert.deepEqual(figFails(bare), [[2, "bare", "12x"]]);

  // A multiple the summary computed still rests on a ratio, to half a unit.
  const ratio = { id: "rpo_x", kind: "count", value: 1.283, src: "calc", op: "ratio", from: ["rpo", "rpo_ly"] };
  assert.deepEqual(withB2("; RPO 1.3x a year ago", [ratio]).failures, []);
  assert.deepEqual(figFails(withB2("; RPO 1.2x a year ago", [ratio])), [[2, "multiple_uncovered", "1.2x"]]);

  // A multiple fact is well formed: a quote fact, a positive value, no scale, sign, range or unit.
  for (const [name, edit] of [["computed", { src: "calc", op: "ratio", from: ["rpo", "rpo_ly"], quote: undefined }], ["scale", { scale: 1000 }],
    ["negate", { negate: true }], ["unit", { unit: "USD" }], ["zero", { value: 0 }], ["negative", { value: -12 }]]) {
    const r = withB2("", [{ ...ORDERS_X, ...edit }]);
    assert.equal(r.ok, false, name);
    assert.deepEqual(classes(r), ["facts"], name);
  }
});

test("EV-19: a share the company states draws no sizing warning; one the summary computed does", () => {
  const sizing = (r) => r.warnings.filter((w) => w.class === "sizing_comparison").map((w) => w.bullet);
  // The transcript states "Widget Systems was 61% of revenue", and fact ws covers the card's 61%.
  const stated = cov();
  bullet(stated, 4).text = bullet(stated, 4).text.replace("61% of the mix", "61% of revenue");
  const rs = verify(stated);
  assert.deepEqual(rs.failures, []);
  assert.deepEqual(sizing(rs), []);
  assert.ok(!rs.flags.includes("sizing_comparison"));
  // The deal as a share of revenue, computed by the summary: warned.
  const computed = cov();
  bullet(computed, 2).text = bullet(computed, 2).text.replace(", signed after", ", 199% of quarterly revenue, signed after");
  bullet(computed, 2).facts.push({ id: "deal_share", kind: "pct", value: 199.3, src: "calc", op: "ratio_pct", from: ["deal", "rev"] });
  const rc = verify(computed);
  assert.deepEqual(rc.failures, []);
  assert.deepEqual(sizing(rc), [2]);
  // A quote fact holding the percent but not as a share of revenue does not make it the company's comparison.
  const margin = cov();
  bullet(margin, 1).text = bullet(margin, 1).text.replace("gross margin 71.4% (+1,160 bps)", "gross profit 71.4% of revenue (+1,160 bps)");
  const rm = verify(margin);
  assert.deepEqual(rm.failures, []);
  assert.deepEqual(sizing(rm), [1]);
  // A comparison with no figure is warned; so is one whose figure no fact covers.
  const half = cov();
  bullet(half, 5).text = bullet(half, 5).text.replace("non-cash license revenue", "non-cash license revenue, about half of revenue");
  assert.deepEqual(sizing(verify(half)), [5]);
  const uncovered = cov();
  bullet(uncovered, 4).text = bullet(uncovered, 4).text.replace("61% of the mix", "62% of revenue");
  assert.deepEqual(sizing(verify(uncovered)), [4]);
  // One stated and one computed comparison in the same bullet: warned once.
  const both = clone(stated);
  bullet(both, 4).text = bullet(both, 4).text.replace("sovereign demand beat plan", "sovereign deals 199% of quarterly revenue");
  bullet(both, 4).facts.push({ id: "deal_share", kind: "pct", value: 199.3, src: "calc", op: "ratio_pct", from: ["deal", "rev"] });
  assert.deepEqual(sizing(verify(both)), [4]);
  // A multiple of revenue the company states (a multiple fact), against the same one computed.
  const multipleStated = withB2("; orders 1.5x the quarter's revenue", [{ id: "orders_rev", kind: "multiple", value: 1.5, quote: "Testco orders were 1.5x the quarter's revenue", src: "release" }]);
  assert.deepEqual(multipleStated.failures, []);
  assert.deepEqual(sizing(multipleStated), []);
  const multipleComputed = withB2("; RPO 4.4x the quarter's revenue", [{ id: "rpo_rev", kind: "count", value: 4.369, src: "calc", op: "ratio", from: ["rpo", "rev"] }]);
  assert.deepEqual(multipleComputed.failures, []);
  assert.deepEqual(sizing(multipleComputed), [2]);
});

test("EV-20: the half-unit match is inclusive, so a figure keeps every digit the text supports", () => {
  const fig = (s) => { const f = cardFigures(s); assert.equal(f.length, 1, s); return f[0]; };
  assert.equal(valueMatches(fig("$9.90M"), 9_900_000), true);
  assert.equal(valueMatches(fig("$9.90M"), 9_905_000), true, "exactly half a unit away");
  assert.equal(valueMatches(fig("$9.90M"), 9_905_001), false);
  assert.equal(valueMatches(fig("$9.9M"), 9_950_000), true);
  assert.equal(valueMatches(fig("$10.0M"), 9_950_000), true);
  assert.equal(valueMatches(fig("$9.9M"), 9_950_001), false);
  // A made-up table cell of 9,900 under "(in thousands)" backs "$9.90M" as well as "$9.9M".
  const texts = withBody("release", (b) => `${b}\nORDER BACKLOG\n(in thousands)\nOrder backlog $ 9,900\n`);
  for (const shown of ["$9.90M", "$9.9M"]) {
    const s = cov();
    bullet(s, 5).text = bullet(s, 5).text.replace("; that license", `; order backlog ${shown}; that license`);
    bullet(s, 5).facts.push({ id: "backlog", kind: "money", value: 9900, scale: 1000, quote: "Order backlog $ 9,900", src: "release" });
    const r = verify(s, { texts });
    assert.deepEqual(r.failures, [], shown);
    assert.deepEqual(r.verdicts.find((v) => v.id === "backlog").figures, [shown]);
  }
});

// The texts with the multiples above and more appended to the release.
const withExtra = (extra) => withMultiples().map((t) => (t.kind === "release" ? { ...t, body: t.body + extra } : t));
const mfact = (id, value, quote, range = false) => ({ id, kind: "multiple", value, quote, src: "release", ...(range ? { range: true } : {}) });

test("EV-21: a range of multiples is one figure: its top never passes as a single multiple, and its bottom is checked", () => {
  // Both sides read a range as one multiple, never its top as a point.
  assert.deepEqual(quoteMultiples("grew 12-15x, 2x to 3x, 2- to 3-fold, between 2 and 3 times, 12 - 15x; 4x").map((m) => (m.range ? [m.lo, m.hi] : m.value)),
    [[12, 15], [2, 3], [2, 3], [2, 3], [12, 15], 4]);
  const glued = quoteMultiples("in q2-3x");
  assert.equal(glued.length, 1);
  assert.ok(glued[0].range && Number.isNaN(glued[0].lo) && glued[0].hi === 3, "a range whose bottom is glued matches nothing");
  assert.deepEqual(cardFigures("orders up 10-15x; bookings up ~2x to 3x; units up 12\u201315x").map((f) => [f.text, f.multiple, f.range, f.lo, f.hi]),
    [["10-15x", true, true, 10, 15], ["2x to 3x", true, true, 2, 3], ["12\u201315x", true, true, 12, 15]]);

  const texts = withExtra("\nTestsat orders grew 2-3x year-over-year. Gizmo units grew 3x year-over-year. Testlab bookings grew 12-15x year-over-year. "
    + "Testpad sales grew 12 to 15x year-over-year. Testdock orders grew between 2x and 3x.\n");
  const run = (shown, facts) => withB2(`; orders up ${shown}`, facts, { texts });
  const TS = "Testsat orders grew 2-3x year-over-year", GZ = "Gizmo units grew 3x year-over-year", TL = "Testlab bookings grew 12-15x year-over-year";
  // The same range passes, however the text writes it.
  for (const [shown, f] of [["2-3x", mfact("x", [2, 3], TS, true)], ["~2-3x", mfact("x", [2, 3], TS, true)], ["12-15x", mfact("x", [12, 15], TL, true)],
    ["12-15x", mfact("x", [12, 15], "Testpad sales grew 12 to 15x year-over-year", true)], ["2-3x", mfact("x", [2, 3], "Testdock orders grew between 2x and 3x", true)],
    ["3x", mfact("x", 3, GZ)]]) {
    const r = run(shown, [f]);
    assert.deepEqual(r.failures, [], `${shown} ${f.quote}`);
    assert.equal(verdictIn(r, "x").verdict, "verified");
  }
  // Card 1-3x, text 2-3x: the bottom is checked.
  assert.deepEqual(figFails(run("1-3x", [mfact("x", [2, 3], TS, true)])), [[2, "multiple_uncovered", "1-3x"]]);
  const lo1 = run("1-3x", [mfact("x", [1, 3], TS, true)]);
  assert.equal(verdictIn(lo1, "x").verdict, "value_mismatch");
  assert.deepEqual(figFails(lo1), [[2, "value_mismatch", "1-3x"]]);
  // Card 2-3x, text 3x: a single multiple never backs a range.
  assert.deepEqual(figFails(run("2-3x", [mfact("x", 3, GZ)])), [[2, "multiple_uncovered", "2-3x"]]);
  assert.deepEqual(figFails(run("2-3x", [mfact("x", [2, 3], GZ, true)])), [[2, "value_mismatch", "2-3x"]]);
  // Card 10-15x, text 12-15x: a fact of 15 states no multiple there, and the range is not the card's.
  const top = run("10-15x", [mfact("x", 15, TL)]);
  assert.equal(verdictIn(top, "x").verdict, "value_mismatch", "a range's top is no multiple of its own");
  assert.deepEqual(figFails(top), [[2, "multiple_uncovered", "10-15x"]]);
  assert.deepEqual(figFails(run("10-15x", [mfact("x", [12, 15], TL, true)])), [[2, "multiple_uncovered", "10-15x"]]);
  // Card 3x, text 2-3x: a range shown as one multiple fails, as a point fact or as the range.
  assert.deepEqual(figFails(run("3x", [mfact("x", 3, TS)])), [[2, "value_mismatch", "3x"]]);
  assert.deepEqual(figFails(run("3x", [mfact("x", [2, 3], TS, true)])), [[2, "multiple_uncovered", "3x"]]);
  // A quote starting at the top of a range ("15x year-over-year" in "12 to 15x year-over-year") is found, but the text
  // there reads the range.
  const fromTop = run("15x", [mfact("x", 15, "15x year-over-year")]);
  assert.equal(verdictIn(fromTop, "x").verdict, "value_mismatch");
  assert.deepEqual(figFails(fromTop), [[2, "value_mismatch", "15x"]]);
  // A range fact is well formed: [lo, hi], both positive, lo below hi.
  for (const [name, value] of [["reversed", [3, 2]], ["zero", [0, 3]], ["equal", [3, 3]], ["one number", 3], ["three numbers", [1, 2, 3]]]) {
    const r = withB2("", [mfact("x", value, TS, true)], { texts });
    assert.equal(r.ok, false, name);
    assert.ok(classes(r).length > 0 && classes(r).every((c) => c === "facts"), `${name}: ${classes(r)}`);
  }
});

test("EV-22: a card multiple written as X, \u00d7, times, -fold, x after a space or with a thousands comma is a multiple, checked whatever its size", () => {
  const one = (s) => { const f = cardFigures(s); assert.equal(f.length, 1, s); return [f[0].text, f[0].value, Boolean(f[0].multiple)]; };
  for (const [s, text, value] of [["up 40X", "40X", 40], ["up 3X", "3X", 3], ["up 9,999x", "9,999x", 9999], ["up 1,000x", "1,000x", 1000],
    ["up 7 times", "7 times", 7], ["up 3\u00d7", "3\u00d7", 3], ["up 12\u00d7", "12\u00d7", 12], ["up 12 times", "12 times", 12], ["up 12-fold", "12-fold", 12],
    ["up 12 x y/y", "12 x", 12]]) {
    assert.deepEqual(one(s), [text, value, true], s); // the plain 12 textExpressions reads in "12 times" or "12x" is dropped
  }
  // A count fact never backs any of these forms; the multiple fact backs every one.
  const cities = { id: "cities", kind: "count", value: 12, quote: "Testco now serves 12 cities", src: "release" };
  for (const shown of ["12X", "12\u00d7", "12 times", "12-fold", "12 x"]) {
    assert.deepEqual(figFails(withB2(`; widget orders up ${shown} y/y`, [cities])), [[2, "multiple_uncovered", shown]], shown);
    assert.deepEqual(withB2(`; widget orders up ~${shown} y/y`, [ORDERS_X]).failures, [], shown);
  }
  // With no fact, small and large multiples alike fail.
  for (const shown of ["40X", "3X", "9,999x", "1,000x", "7 times", "3\u00d7"]) {
    assert.deepEqual(figFails(withB2(`; widget orders up ${shown}`)), [[2, "multiple_uncovered", shown]], shown);
  }
  // Past the reader's bounds (7 thousands groups, 16 digits) a multiple or scaled count still fails, never passes unread.
  for (const shown of [`1${",000".repeat(7)}x`, "1234567890123456x"]) {
    assert.deepEqual(figFails(withB2(`; widget orders up ${shown}`)), [[2, "multiple_uncovered", shown]], shown);
  }
  assert.deepEqual(figFails(withB2(`; widget units 1${",000".repeat(7)}M`)), [[2, "uncovered", `1${",000".repeat(7)}M`]]);
  // A quote may state the multiple with -fold.
  const fold = withB2("; Testpod fleet up 12x", [mfact("fold_x", 12, "The Testpod fleet grew 12-fold")], { texts: withExtra("\nThe Testpod fleet grew 12-fold in the year.\n") });
  assert.deepEqual(fold.failures, []);
});

test("EV-23: a multiple fact is read from the text as stored: a re-spaced quote, a dimension, 24x 7 and x-ray state no multiple", () => {
  assert.deepEqual(quoteMultiples("a 10x 12 foot module, 24x 7 support, 12x-ray scanners, 24 x 7"), []);
  // The card side reads them as multiples, so on a card they fail closed (no quote states them).
  assert.deepEqual(cardFigures("a 10x 12 foot module; 24x 7 support; 12x-ray scanners").filter((f) => f.multiple).map((f) => f.text), ["10x", "24x", "12x"]);
  const texts = withExtra("\nEach Testco pod is a 10 x 12 foot module. Testco offers 24 x 7 support. Testco bought 12 x-ray scanners. Testco runs 12x-ray units.\n");
  for (const [shown, quote, value] of [
    ["pods 10x", "Each Testco pod is a 10x 12 foot module", 10],
    ["pods 10x", "Each Testco pod is a 10x", 10],
    ["support 24x", "Testco offers 24x 7 support", 24],
    ["scanners 12x", "Testco bought 12x-ray scanners", 12],
    ["units 12x", "Testco runs 12x", 12],
  ]) {
    const r = withB2(`; ${shown}`, [mfact("m", value, quote)], { texts });
    assert.equal(verdictIn(r, "m").verdict, "value_mismatch", quote);
    assert.deepEqual(figFails(r), [[2, "value_mismatch", shown.split(" ")[1]]], quote);
  }
  // A quote differing from the text only in case or curly quotes still passes.
  assert.deepEqual(withB2("; widget orders up ~12x y/y", [{ ...ORDERS_X, quote: "WIDGET ORDERS grew nearly 12x year-over-year" }], { texts }).failures, []);
});

test("EV-24: a stated share silences the sizing warning only from its own bullet or for its own item, never under a computed fact, and only when the quote states a share of revenue", () => {
  const sizing = (r) => r.warnings.filter((w) => w.class === "sizing_comparison").map((w) => w.bullet);
  // The transcript's "Widget Systems was 61% of revenue" (bullet 4) covers any 61%; the deal in bullet 2 is no Widget Systems share.
  const deal = cov();
  bullet(deal, 2).text = bullet(deal, 2).text.replace(", signed after", ", 61% of quarterly revenue, signed after");
  const rd = verify(deal);
  assert.deepEqual(rd.failures, []);
  assert.deepEqual(sizing(rd), [2]);
  // The same share in another bullet whose clause names the item stays silent.
  const named = cov();
  bullet(named, 6).text = bullet(named, 6).text.replace("Record revenue;", "Record revenue; Widget Systems 61% of revenue;");
  const rn = verify(named);
  assert.deepEqual(rn.failures, []);
  assert.deepEqual(sizing(rn), []);

  const texts = withBody("release", (b) => `${b}\nService revenue was 17% of revenue. Other items were 199% of the growth in revenue. Churn rose 5% the result of lower sales. `
    + "Widget orders were 30% of revenue growth. Gizmo services were 18% of our total third quarter revenue.\n");
  const b5 = (clause, facts) => {
    const s = cov();
    bullet(s, 5).text = bullet(s, 5).text.replace("; that license", `; ${clause}; that license`);
    bullet(s, 5).facts.push(...facts.map(clone));
    return verify(s, { texts });
  };
  // A computed fact covering the figure warns, even beside a stated share in the same bullet.
  const stated17 = { id: "svc_share", kind: "pct", value: 17, quote: "Service revenue was 17% of revenue", src: "release" };
  const calc17 = { id: "svc_calc", kind: "pct", value: 17.44, src: "calc", op: "ratio_pct", from: ["svc", "rev"] };
  const rs = b5("services 17% of revenue", [stated17]);
  assert.deepEqual(rs.failures, []);
  assert.deepEqual(sizing(rs), []);
  const rc = b5("services 17% of revenue", [stated17, calc17]);
  assert.deepEqual(rc.failures, []);
  assert.equal(verdictIn(rc, "svc_calc").verdict, "derived");
  assert.deepEqual(sizing(rc), [5]);
  // A percent of something other than revenue or sales is no share of revenue.
  for (const [clause, quote, value] of [["other items 199% of revenue", "Other items were 199% of the growth in revenue", 199],
    ["churn 5% of revenue", "Churn rose 5% the result of lower sales", 5], ["widget orders 30% of revenue", "Widget orders were 30% of revenue growth", 30]]) {
    const r = b5(clause, [{ id: "q", kind: "pct", value, quote, src: "release" }]);
    assert.deepEqual(r.failures, [], quote);
    assert.deepEqual(sizing(r), [5], quote);
  }
  // A few words of a closed list may stand between "of" and "revenue".
  const total = b5("Gizmo services 18% of revenue", [{ id: "q", kind: "pct", value: 18, quote: "Gizmo services were 18% of our total third quarter revenue", src: "release" }]);
  assert.deepEqual(total.failures, []);
  assert.deepEqual(sizing(total), []);
  // A multiple of revenue written with "times" or the sign is a sizing comparison too.
  const timesStated = withB2("; orders 1.5 times the quarter's revenue", [{ id: "orders_rev", kind: "multiple", value: 1.5, quote: "Testco orders were 1.5x the quarter's revenue", src: "release" }]);
  assert.deepEqual(timesStated.failures, []);
  assert.deepEqual(sizing(timesStated), []);
  const timesComputed = withB2("; RPO 4.4\u00d7 the quarter's revenue", [{ id: "rpo_rev", kind: "count", value: 4.369, src: "calc", op: "ratio", from: ["rpo", "rev"] }]);
  assert.deepEqual(timesComputed.failures, []);
  assert.deepEqual(sizing(timesComputed), [2]);
});
