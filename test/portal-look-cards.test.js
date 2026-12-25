// The newer look's story card (switch LOOK, worker/src/portal-look-cards.js): what it draws from a row, its places for copies
// and extra lines, and the shape its script works on. That every page shows the same items, forms and links in both looks is
// test/portal-look.test.js. Made-up rows only (TST, example.com).
import test from "node:test";
import assert from "node:assert/strict";
import { hookJsonImports } from "./helpers/worker-env.js";

hookJsonImports();
const { lookCard, cardFor, CARDS_STYLE, CARDS_JS } = await import("../worker/src/portal-look-cards.js");
const { html, itemCard, headlined } = await import("../worker/src/portal-html.js");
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

test("the headline's larger target for a finger stays off the grade's word above it and the note under it", () => {
  const [, right, down] = /\.hl a::before,\.hl a::after\{[^}]*inset:-\d+px (\d+)px 0 0\}\.hl a::after\{inset:0 0 -(\d+)px\}/.exec(CARDS_STYLE);
  assert.ok(Number(right) >= 100 && Number(down) <= 3);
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
  assert.match(c, /<p class="meta">Matched<\/p>\s*<div class="btm">/, "the lines handed over stand before the tags");
  assert.deepEqual(extra.badges.length, 4, "the caller's list is left alone");
});

test("a line of its own replaces the note, and the dated line is bold beside the tags; absent, neither leaves a trace", () => {
  const c = card({ card_line: "The size is 2.3 times the year.", card_watch: "First report due July 15" });
  assert.match(c, /<p class="why">The size is <b class="fig">2\.3 times<\/b> the year\.<\/p>/);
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
});

test("a label of the reader's without a grade is said in plain words; a grade of theirs, or no label, leaves the paragraph empty for the script", () => {
  const said = (row, options) => { const all = [...card(row, options).matchAll(/<p class="status" aria-live="polite">([^<]*)<\/p>/g)]; assert.equal(all.length, 1); return all[0][1]; };
  for (const [label, words] of [["high", "You marked this high"], ["medium", "You marked this medium"], ["low", "You marked this low"], ["noise", "You marked this noise"], ["too_high", "You marked the grade too high"], ["too_low", "You marked the grade too low"]]) {
    assert.equal(said({ label }), words);
    assert.equal(said({ label, entity_name: "Synthco", status: "private" }, { kind: "aux" }), words);
    assert.equal(said({ label, owner_score: 80 }), "", "the number says it already");
  }
  for (const label of [undefined, null, ""]) assert.equal(said({ label }), "");
  assert.match(CARDS_STYLE, /\.ic>\.status\{/);
  assert.match(PAGE_JS.grade, /card\.querySelector\("\.status"\)[\s\S]*status\.textContent = "Not saved: "[\s\S]*status\.textContent = text/, "the script's messages go there");
  // The older look keeps its own words.
  assert.match(String(itemCard({ ...ROW, label: "medium" }, { now: NOW })), /<p class="status" aria-live="polite">Labelled medium<\/p>/);
});

test("on a laptop a card is a little narrower the lower its band, a Lead as wide as the list; below that every card is as wide", () => {
  const [below, laptop] = CARDS_STYLE.split("@media (min-width:1120px){");
  const width = (sel) => Number(new RegExp(`\\.card:has\\(>\\.ic${sel}\\)\\{width:(\\d+)%`).exec(laptop)[1]);
  assert.deepEqual([width("\\.z-lead"), width("\\.z-digest"), width(""), width(":is\\(\\.z-reject,[^)]*\\)")], [100, 96, 91, 86]);
  assert.doesNotMatch(below, /\.card:has\(>\.ic[^{]*\{[^}]*(?<!-)width:/);
});

test("the script parses with the parts it stands on, and finds what the card has", () => {
  assert.doesNotThrow(() => new Function(PAGE_JS.open + PAGE_JS.grade + PAGE_JS.logos + PAGE_JS.nextup + PAGE_JS.tabs + PAGE_JS.pager + PAGE_JS.counts + PAGE_JS.pagerEnd + CARDS_JS + PAGE_JS.close));
  const c = card({ owner_score: 80 });
  for (const cls of ["gbtn", "gp", "both", "shut", "status", "score", "n", "w", "you", "btm", "foot"]) assert.match(c, new RegExp(`class="${cls}"`), cls);
  // A finger that goes up or down over the scale scrolls the page, on every scale.
  assert.match(CARDS_STYLE, /\.sl\.on\{[^}]*touch-action:pan-y/);
  assert.doesNotMatch(CARDS_STYLE, /touch-action:none/);
});

test("the graded headline leads and the title as published stands in the opened card, in both looks; codes are characters", () => {
  const raw = "TESTCO&rsquo;S FORM 8-K <b>&lt;i&gt;</b>", row = headlined({ ...ROW, title: raw, headline: "Testco wins a permit", headline_tag: "8-K" });
  const c = card(row), old = String(itemCard(row, { now: NOW }));
  const shown = "TESTCO’S FORM 8-K &lt;b&gt;&lt;i&gt;&lt;/b&gt;";
  for (const t of [c, old]) assert.match(t, /<h3 class="hl"><a [^>]*>Testco wins a permit<\/a><\/h3>/);
  assert.ok(c.includes(`<p class="ft">Full title: ${shown}</p>`) && c.indexOf('class="ft"') < c.indexOf("<form"));
  assert.match(CARDS_STYLE, /\.js \.ic:not\(\.open\)>\.ft\{display:none\}/);
  assert.ok(old.includes(`<details class="dups"><summary>Full title</summary>${shown}</details>`), "a line 44 px high to tap (portal-shell.js .dups)");
  assert.equal(row.orig_title, raw, "the holding label reads the title as stored");
  for (const r of [{ ...ROW }, { ...ROW, headline: ROW.title }, { ...ROW, headline: " " }]) assert.equal(headlined(r), r);
  assert.ok(!card().includes("Full title"));
  assert.ok(card({ title: raw }).includes(`>${shown}</a>`));
});

test("a grade given on the page, or more cards loaded, moves the rail's numbers", () => {
  const src = /var sums = function \(\) \{[\s\S]*?\n  \};/.exec(CARDS_JS)[0];
  const node = (cls, text = "") => ({ cls, kids: [], textContent: text, appendChild(k) { this.kids.push(k); }, get firstChild() { return this.first ?? this.kids[0]; } });
  const run = (first, more = []) => {
    const sum = Object.assign(node("sum"), { first });
    const cards = ["ic z-lead graded", "ic z-digest", "ic z-digest open", "ic z-data graded", "ic z-waiting", ...more].map((className) => ({ className }));
    const D = { querySelector: () => sum, querySelectorAll: () => cards, createTextNode: (t) => t };
    new Function("D", "el", `${src} sums();`)(D, (tag, cls, text) => node(cls, text));
    return sum.kids.map((k) => `${k.cls} ${k.kids[0].textContent}${k.kids[1]}`);
  };
  assert.deepEqual(run({}), ["z-lead 1 Lead", "z-digest 2 Digest", "z-reject 1 Reject"]);
  assert.deepEqual(run({}, ["ic z-digest", "ic z-borderline"]), ["z-lead 1 Lead", "z-digest 3 Digest", "z-borderline 1 Borderline", "z-reject 1 Reject"], "a card graded down stays counted");
  assert.deepEqual(run(null), [], "Latest has no numbers");
});

test("the grade's colour: a wash on a Lead, a Digest and a Borderline and on nothing else, an edge on a Lead only, all by the class a grade moves", () => {
  const wash = [...CARDS_STYLE.matchAll(/([^{}\n]*)\{background:radial-gradient/g)].map((m) => m[1]);
  assert.deepEqual(wash, [".card:has(>.ic:is(.z-lead,.z-digest,.z-borderline))"]);
  const edge = [...CARDS_STYLE.matchAll(/([^{}\n]*)::before\{[^}]*--edge-1/g)].map((m) => m[1]);
  assert.deepEqual(edge, [".card:has(>.ic.z-lead)"]);
  assert.match(card({ owner_score: 95 }), /class="ic z-lead graded"/, "the grade the card shows");
});

test("a duplicate is short until opened: the note, the tags and the rest wait; the head, the headline and the arrow stay", () => {
  const c = card({ band: "duplicate", score: null, dup_of: "3" });
  assert.match(c, /<div class="ic z-duplicate">/);
  for (const part of ['class="ct"', 'class="hl"', 'class="why"', 'class="foot"', 'class="gbtn" aria-expanded="false" hidden']) assert.ok(c.includes(part), `${part} is in the page: without script the whole card shows`);
  const rules = [...CARDS_STYLE.matchAll(/([^{}\n]*z-duplicate:not\(\.open\)[^{}]*)\{([^}]*)\}/g)];
  assert.ok(rules.length >= 5);
  for (const [, sel] of rules) for (const one of sel.split(/,(?=\.js)/)) assert.match(one, /^\.js /, "with script only");
  const hidden = rules.filter((r) => r[2] === "display:none").map((r) => r[1]).join(" ");
  for (const cls of [".why", ".both", ".meta", ".wt", ".foot"]) assert.ok(hidden.includes(cls), cls);
  for (const cls of [".ct", ".hl", ".gbtn", ".score", ".status"]) assert.ok(!hidden.includes(cls), cls);
  // The line under the headline stands in the note's place, and the dated line in the arrow's block: both wait too.
  const l = card({ band: "duplicate", score: null, dup_of: "3", card_line: "A made-up line.", card_watch: "Made-up vote on April 9, 2026" });
  assert.match(l, /<p class="why">A made-up line\.<\/p>[^]*<div class="btm"><p class="wt">Made-up vote on April 9, 2026<\/p><div class="foot">/);
  // Another band, and a duplicate the reader has graded, are cards like the others.
  assert.match(card({ band: "duplicate", score: null, dup_of: "3", owner_score: 82 }), /class="ic z-digest graded"/);
  assert.match(card({ band: "covered", score: null }), /class="ic z-covered"/);
});

test("a card whose key has no logo names its company's other keys", () => {
  const c = String(lookCard({ ...ROW, ticker: undefined, entity_key: "widenet_syn", entity_name: "Sample Made-up Works", status: "private" }, { kind: "aux", now: NOW }));
  assert.match(c, /<div class="av" data-lk="sample_made_up_works samplemadeupworks"><span class="pic mono [^>]*data-logo="widenet_syn"/);
  const icon = String(lookCard({ ...ROW, ticker: undefined, entity_key: "widenet_syn", entity_name: "Sample Made-up Works", status: "media" }, { kind: "aux", now: NOW }));
  assert.match(icon, /<div class="av" data-lk="[^"]+" data-logo=""><span class="pic glyph">/);
});
