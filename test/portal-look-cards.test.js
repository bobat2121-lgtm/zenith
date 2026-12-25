// The newer look's story card (switch LOOK, worker/src/portal-look-cards.js): what it draws from a row, its places for copies
// and extra lines, and the shape its script works on. That every page shows the same items, forms and links in both looks is
// test/portal-look.test.js. Made-up rows only (TST, example.com).
import test from "node:test";
import assert from "node:assert/strict";
import { hookJsonImports } from "./helpers/worker-env.js";

hookJsonImports();
const { lookCard, cardFor, figures, CARDS_STYLE, CARDS_JS } = await import("../worker/src/portal-look-cards.js");
const { html, itemCard } = await import("../worker/src/portal-html.js");
const { PAGE_JS } = await import("../worker/src/portal-shell.js");

const NOW = Date.parse("2026-03-18T14:00:00.000Z");
const ago = (min) => new Date(NOW - min * 60_000).toISOString();
const ROW = { id: 7, ticker: "TST", title: "Testco wins a made-up permit", url: "https://news.example.com/7", score: 88, band: "digest", event_type: "order", why: "It covers 210 miles, for $5M in 2026.", source_key: "syn_press", nm_first_seen: ago(38) };
const card = (row = {}, options = {}) => String(lookCard({ ...ROW, ...row }, { now: NOW, returnTo: "/p/coverage", ...options }));
const text = (s) => s.replace(/<svg[\s\S]*?<\/svg>/g, "").replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();

test("cardFor: the older card unless the look is on", () => {
  assert.equal(cardFor(true), lookCard);
  for (const v of [undefined, false, null, "on", 1]) assert.equal(cardFor(v), itemCard);
});

test("the head: name, ticker, source, age (marked under an hour), number, band and its class", () => {
  const c = card();
  assert.match(c, /<article class="card" id="i7"><div class="ic z-digest">/);
  assert.match(c, /<div class="src">Company newsroom, <span class="new">38 min ago<\/span><\/div>/);
  assert.match(c, /<a class="tk" href="\/p\/c\/TST">TST<\/a>/);
  assert.match(c, /<span class="n">88<\/span><span class="b"><span class="w">Digest<\/span>/);
  for (const [min, words, fresh] of [[0, "1 min ago", true], [59, "59 min ago", true], [60, "1 h ago", false], [23 * 60 + 59, "23 h ago", false], [24 * 60, "1 day ago", false], [72 * 60, "3 days ago", false]]) {
    assert.ok(card({ nm_first_seen: ago(min) }).includes(`<span${fresh ? ' class="new"' : ""}>${words}</span>`), words);
  }
  assert.match(card({ nm_first_seen: "" }), /<div class="src">Company newsroom<\/div>/, "no age, no words for it");
});

test("the headline is the link; without a web address it is plain text and nothing else opens the article", () => {
  const out = (s) => [...s.matchAll(/href="(https?:[^"]*)"/g)].map((m) => m[1]);
  assert.deepEqual(out(card()), ["https://news.example.com/7"]);
  assert.match(card(), /<h3 class="hl"><a href="https:\/\/news\.example\.com\/7" target="_blank" rel="noopener noreferrer">/);
  for (const url of [null, "", "javascript:alert(1)", "/x"]) {
    const c = card({ url });
    assert.deepEqual(out(c), []);
    assert.match(c, /<h3 class="hl">Testco wins a made-up permit<\/h3>/);
  }
});

test("a hostile row comes out as text", () => {
  const x = '<img src=x onerror="a()">';
  const c = card({ title: x, why: `${x} 5%`, headline_tag: x, card_line: null, card_watch: x }, { extra: { badges: [x, `→ ${x}`], meta: [x] } });
  assert.ok(!c.includes("<img"));
  assert.ok(c.split("&lt;img").length >= 6, "the title, the note, one tag, the dated line, a name it reaches");
  assert.doesNotMatch(c, /<[^>]*\sstyle=/);
});

test("a grade of the owner's: its number and band lead, and a line holds both", () => {
  const c = card({ score: 66, band: "borderline", owner_score: 92 });
  assert.match(c, /<div class="ic z-lead graded">/);
  assert.match(c, /<span class="n">92<\/span><span class="b"><span class="w">Lead</);
  assert.match(c, /<p class="both">Claude 66, <b>You 92 \(\+26\)<\/b><\/p>/);
  assert.match(c, /data-score="66" data-start="92"/, "the form keeps Claude's");
  assert.match(card(), /<p class="both" hidden>/);
  assert.match(card({ score: null, band: null, owner_score: 50 }), /<p class="both"><b>You 50<\/b><\/p>/);
});

test("without a number there is only the word", () => {
  assert.match(card({ score: null, band: null, why: null }), /<div class="ic z-waiting">[\s\S]*<span class="n"><\/span><span class="b"><span class="w">Waiting</);
  assert.doesNotMatch(card({ why: null }), /class="why"/);
});

test("tags, names it reaches, copies and the lines of the card stand in their places, and none is lost", () => {
  const extra = { badges: ["Your pick", "→ TSTB +", "→ TSTB +", "→ TSTC −"], meta: ["event Mar 24"] };
  const c = card({ headline_tag: "8-K", read_source: 0 }, { extra, copies: html`<details class="dups"><summary>+2 copies</summary></details>`, under: html`<p class="meta">Matched</p>` });
  const foot = c.slice(c.indexOf('<div class="foot">'), c.indexOf('<button type="button" class="gbtn"'));
  assert.equal(text(foot.replace(/<\/span>|<\/summary>/g, " ")), "8-K Order Your pick event Mar 24 Source not read TSTB + TSTC − +2 copies");
  assert.ok(c.indexOf("Matched") < c.indexOf('<div class="btm">'));
  assert.deepEqual(extra.badges.length, 4, "the caller's list is left alone");
});

test("a line of its own replaces the note, and the dated line is bold beside the tags; absent, neither leaves a trace", () => {
  const c = card({ card_line: "The size is 2.3 times the year.", card_watch: "First report due July 15" });
  assert.match(c, /<p class="why">The size is <b>2\.3 times<\/b> the year\.<\/p>/);
  assert.doesNotMatch(c, /210/);
  assert.match(c, /<p class="wt">First report due July 15<\/p><div class="foot">/);
  assert.doesNotMatch(card(), /class="wt"/);
});

test("a card that is twice in the page has an id of its own; an Auxiliary card keeps its letter", () => {
  assert.match(card({}, { idPrefix: "s-" }), /id="s-i7"/);
  assert.match(card({ entity_name: "Synthco", status: "private" }, { kind: "aux" }), /class="card aux" id="a7"[\s\S]*<b>Synthco<\/b> <span class="tk">Private<\/span>/);
});

test("Remove stands inside the opened card, and only when it is on", () => {
  assert.doesNotMatch(card({ owner_score: 80 }), /class="rm"/);
  const c = card({ owner_score: 80 }, { remove: true });
  assert.ok(c.indexOf('class="status"') < c.indexOf('class="rm"') && c.indexOf('class="rm"') < c.indexOf('class="shut"'));
  assert.match(card({ label: "too_high" }), /<p class="status" aria-live="polite">Labelled too high<\/p>/);
});

test("figures: amounts are bold, years, dates, times and names are not, and the text is unchanged", () => {
  const bold = (s) => figures(s).filter((x) => typeof x !== "string").map((x) => String(x).replace(/<\/?b>/g, ""));
  for (const [s, want] of [
    ["2.3 times 2026 revenue of $179M; 1,500 robots at $62 million", ["2.3 times", "$179M", "1,500", "$62 million"]],
    ["up 5% to 7%, +16% and −$5.1M vs -$2.6M, 150 bps, 3x", ["5%", "7%", "+16%", "−$5.1M", "-$2.6M", "150 bps", "3x"]],
    ["An 8-K on March 22, 2026 at 17:10; 4 April; Q3; an F-35; 400MW; a 100-day test; v1.2.3", []],
    ["", []], [null, []],
  ]) {
    assert.deepEqual(bold(s), want, String(s));
    assert.equal(figures(s).map((x) => (typeof x === "string" ? x : String(x).replace(/<\/?b>/g, ""))).join(""), s ?? "");
  }
});

test("the script parses with the parts it stands on, and finds what the card has", () => {
  assert.doesNotThrow(() => new Function(PAGE_JS.open + PAGE_JS.grade + PAGE_JS.logos + PAGE_JS.nextup + PAGE_JS.tabs + PAGE_JS.pager + CARDS_JS + PAGE_JS.close));
  const c = card({ owner_score: 80 });
  for (const cls of ["gbtn", "gp", "both", "shut", "status", "score", "n", "w", "you", "btm", "foot"]) assert.match(c, new RegExp(`class="${cls}"`), cls);
  // A finger that goes up or down over the scale scrolls the page, on every scale.
  assert.match(CARDS_STYLE, /\.sl\.on\{[^}]*touch-action:pan-y/);
  assert.doesNotMatch(CARDS_STYLE, /touch-action:none/);
});
