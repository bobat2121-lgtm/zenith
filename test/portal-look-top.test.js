// The newer look's Next up, Earnings, group lines and right rail (switch LOOK, worker/src/portal-look-top.js and
// portal-look-earnings.js). What they are handed is what stands on the page: every date, bullet and link. Made-up data only.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { hookJsonImports } from "./helpers/worker-env.js";
import { loadWorkerModule } from "./helpers/portal.js";
import { NOW as SITE_NOW, lookSite } from "./helpers/look-site.js";

hookJsonImports();
const T = await import("../worker/src/portal-look-top.js");
const { lookEarningsCard, rowHead, EARN_LOOK_STYLE } = await import("../worker/src/portal-look-earnings.js");
const { html } = await import("../worker/src/portal-html.js");

const NOW = Date.UTC(2026, 2, 18, 14, 0, 0), TODAY = "2026-03-18";
const ev = (date, name, type, title, o = {}) => ({ date, approx: null, ticker: null, key: name.toLowerCase(), name, type, title, time: null, confirmed: true, part: null, href: null, ...o });
const next = (events, o = {}) => ({ kind: "coverage", today: TODAY, events, recurring: [], ...o });
const parts = (events, o) => { const p = T.nextUpParts(next(events, o), { now: NOW }); return { strip: String(p.strip), sheet: String(p.sheet) }; };
const count = (t, re) => (t.match(re) || []).length;
const cards = (t) => count(t, /<a class="ec s\d/g);
const text = (parts) => String(html`${parts}`);
const nine = Array.from({ length: 9 }, (_, i) => ev(`2026-03-${20 + i}`, `Synthetic ${i}`, "Conference", `Made-up talk ${i}`, { href: `/p/item?kind=coverage&id=${i}` }));

test("Next up: none, one and many", () => {
  const none = parts([]);
  assert.equal(cards(none.strip), 0);
  assert.match(none.strip, /class="nus-empty"/);
  assert.ok(!none.strip.includes("data-sheet"), "no way into an empty list");
  assert.match(none.strip, /class="nu-ct">0</);

  const one = parts([ev(TODAY, "Testco", "Earnings", "first quarter of 2026 results", { ticker: "TST", href: "/p/earnings?e=1" })]);
  assert.equal(cards(one.strip), 1);
  assert.match(one.strip, /data-n="1" hidden>/, "the last card has nothing more to show");
  assert.match(one.strip, />First quarter of 2026 results</);

  const many = parts(nine);
  assert.equal(cards(many.strip), 8);
  assert.match(many.strip, /data-n="9"><span>See all 9</);
  assert.equal(count(many.sheet, /class="nu-row"/g), 9, "the full list holds every date");
  for (let i = 0; i < 9; i++) assert.ok(many.sheet.includes(`href="/p/item?kind=coverage&amp;id=${i}" role="listitem" data-n="${i}"`), `date ${i} opens its own story`);
  for (let i = 0; i < 8; i++) assert.ok(many.strip.includes(`href="#nu-sheet" data-sheet="${i}"`), `card ${i} opens the list at its date`);
});

test("Next up: a date without an address is a row that opens nothing", () => {
  const { sheet } = parts([ev("2026-03-20", "Testco", "Meeting", "Annual meeting", { time: "5:00 p.m. ET" })]);
  assert.match(sheet, /<div class="nu-row" role="listitem" data-n="0">/);
  assert.ok(!sheet.includes("nu-go"));
  assert.match(sheet, /<span>5:00 p\.m\. ET<\/span>/);
});

test("Next up: orange only for a certain date of today", () => {
  const now = (e) => { const p = parts([e]); return p.strip.includes("nu-in now") || p.sheet.includes("nu-in now"); };
  assert.equal(now(ev(TODAY, "Testco", "Conference", "Talk")), true);
  assert.equal(now(ev("2026-03-19", "Testco", "Conference", "Talk")), false);
  assert.equal(now(ev(TODAY, "Testco", "Shares", "Lock-up ends", { approx: "about" })), false);
  assert.equal(now(ev(TODAY, "Testco", "Deal", "Closes", { part: ["2026-03-11", "2026-03-20"], approx: "Mid-March" })), false);
});

test("Next up: earnings and investor days are gold in the strip and the list, talks and meetings blue, the rest plain", () => {
  for (const [type, cls, hot] of [["Earnings", " gold", true], ["Investor day", " gold", true], ["Conference", " sky", false], ["Event", " sky", false], ["Meeting", " sky", false], ["Deal", "", false], ["Management", "", false], ["Dividend", " soft", false], ["Deadline", " dash", false]]) {
    const p = parts([ev("2026-03-26", "Testco", type, "A made-up date")]);
    for (const t of [p.strip, p.sheet]) assert.ok(t.includes(`<span class="ev2${cls}">${type}</span>`), type);
    assert.equal(/class="ec s\d hot"/.test(p.strip), hot, type);
    assert.equal(/class="nu-row hot"/.test(p.sheet), hot, type);
  }
});

test("Next up: an estimated day carries its sign, and a certain one does not", () => {
  assert.match(parts([ev("2026-03-26", "Testco", "Shares", "Lock-up ends", { approx: "about" })]).strip, /class="d est"><i>~<\/i>26</);
  assert.ok(!parts([ev("2026-03-26", "Testco", "Shares", "Lock-up ends")]).strip.includes("~"));
});

test("Next up: the notes stand on the page when no list can be opened, and always in the list", () => {
  const recurring = [{ weekday: 2, tickers: ["TST"], text: "Every Tuesday: a made-up register is updated" }];
  const none = parts([], { recurring });
  for (const t of [none.strip, none.sheet]) assert.ok(t.includes(recurring[0].text), "no date: the line stands on the page");
  const many = parts(nine, { recurring });
  assert.ok(!many.strip.includes(recurring[0].text) && many.sheet.includes(recurring[0].text), "with dates it is in the full list");
  for (const events of [[], [nine[0]]]) { const p = parts(events, { kind: "aux" }); assert.ok(p.strip.includes("nu-note") && p.sheet.includes("nu-note")); }
});

test("cardStep: five widths, wider for more words and never off the scale", () => {
  const w = (title) => T.cardStep(ev("2026-03-20", "Testco", "Event", title), "in 2 days");
  assert.equal(w("Visit"), 0);
  assert.equal(w("x".repeat(400)), 4);
  let last = 0;
  for (let n = 1; n < 120; n += 7) { const s = w("x".repeat(n)); assert.ok(s >= last && s <= 4); last = s; }
  for (let i = 1; i <= 4; i++) assert.ok(T.TOP_STYLE.includes(`.ec.s${i}{width:`));
});

test("the rail: For You's numbers by band, a band with none left out, none at all on Latest", () => {
  const items = ["lead", "lead", "digest", "ignore"].map((band) => ({ band }));
  const t = String(T.railBlock({ items, nu: next(nine), now: NOW }));
  assert.match(t, /<span class="z-lead"><b>2<\/b> Lead<\/span><span class="z-digest"><b>1<\/b> Digest<\/span><\/div>/);
  assert.ok(!t.includes("Borderline"));
  assert.match(t, /<section class="nus up"/);
  // The reader's own grade counts where the card shows it, as in the approved design.
  const mine = [["lead", 45], ["borderline", 95], ["digest", 20], ["digest", 5], ["digest", null], ["digest", ""]].map(([band, owner_score]) => ({ band, owner_score }));
  assert.match(String(T.railBlock({ items: mine, nu: null, now: NOW })), /<b>1<\/b> Lead<\/span><span class="z-digest"><b>2<\/b> Digest<\/span><span class="z-borderline"><b>1<\/b> Borderline<\/span><span class="z-reject"><b>2<\/b> Reject</);
  const latest = String(T.railBlock({ items: null, nu: null, now: NOW }));
  assert.equal(latest, '<div class="sum"></div>');
});

test("the lines over a group", () => {
  assert.match(String(T.groupHead("lead")), /class="group z-lead".*<b>Leads<\/b> <span>pinned first</);
  for (const [k, w] of [["rest", "Newest first"], ["today", "Today"], ["yesterday", "Yesterday"], ["earlier", "Earlier"]]) assert.equal(String(T.groupHead(k)), `<div class="group"><b>${w}</b></div>`);
});

const bullets = (n) => Array.from({ length: n }, (_, i) => ({ n: i + 1, title: `T${i + 1}.`, text: `Made-up words ${i + 1}x`, pending: false, withheld: "", lines: i === 2 ? ["a line with $5M"] : [] }));
const card = (o = {}) => String(lookEarningsCard({ id: 1, href: "/p/earnings?e=1", title: "Third quarter results", name: "Testco", avatar: "", tick: "", posted: "Wed 18 Mar 08:00 ET", full: true, flag: false, alert: "",
  bullets: bullets(7), links: [{ word: "Transcript", note: "", href: "https://example.com/t", title: "", out: true }, { word: "Press release", note: "", href: "/p/item?id=1", title: "", out: false }], compact: true, listitem: true, ...o }));

test("an earnings card opens on its first bullet and folds the rest in itself", () => {
  const t = card();
  const [open, folded] = t.split('<details class="earn-more">');
  assert.equal(count(open, /class="earn-n"/g), 1);
  assert.equal(count(folded, /class="earn-n"/g), 6);
  assert.match(folded, /All 7 bullets/);
  assert.match(card({ bullets: bullets(5) }), /All 5 bullets/);
  assert.match(t, /<a href="https:\/\/example\.com\/t" target="_blank" rel="noopener noreferrer">/);
  assert.match(t, /<a href="\/p\/item\?id=1">/);
  for (const o of [{ compact: false }, { bullets: bullets(1) }]) assert.ok(!card(o).includes("<details"), "nothing to fold");
  assert.equal(count(card({ compact: false }), /class="earn-n"/g), 7);
});

test("an earnings card says what is missing, wrong or withheld", () => {
  const t = card({ full: false, flag: true, alert: "Withheld from the prints: revenue", links: [{ word: "Transcript", note: "pending", href: "", title: "", out: false }] });
  assert.match(t, /First take/);
  assert.match(t, /Marked wrong/);
  assert.match(t, /class="earn-alert">Withheld from the prints: revenue</);
  assert.match(t, /<span><span class="w">Transcript<\/span><small>pending<\/small><\/span>/);
  assert.ok(!t.includes('<a href=""'));
});

test("the page's rules: no style attribute, words escaped, one script that parses", () => {
  const bad = '<img src=x onerror="1">';
  const p = parts([ev("2026-03-20", bad, "Event", bad, { ticker: "TST", href: "/p/item?id=1" })]);
  for (const t of [p.strip, p.sheet, card({ name: bad, title: bad, alert: bad }), String(rowHead(bad, 1))]) {
    assert.ok(!t.includes("<img"), "escaped");
    assert.ok(!/<[^>]* style=/.test(t));
  }
  new vm.Script(`(function(D,reduce,sheet,bd){${T.TOP_JS}})`);
  assert.ok(!/earn-card/.test(T.TOP_JS + T.TOP_STYLE), "a page without earnings names no earnings card");
  for (const css of [T.TOP_STYLE, EARN_LOOK_STYLE]) assert.equal(count(css, /\{/g), count(css, /\}/g));
});

test("the same earnings bullets, titles and links stand on every page with the look on and off", async () => {
  mock.timers.enable({ apis: ["Date"], now: SITE_NOW });
  const log = console.error;
  console.error = () => {};
  try {
    const { worker } = await loadWorkerModule();
    const [off, on] = [lookSite(worker, {}), lookSite(worker, { LOOK: "on" })];
    // The words alone: no markup, and a hyphen before a figure as the minus sign it stands for.
    const words = (t) => t.replace(/<[^>]*>/g, " ").replace(/\u2212/g, "-").replace(/\s+/g, " ").trim();
    const read = (t) => (t.match(/<article class="card earn-card[\s\S]*?<\/article>/g) || []).map((a) => ({
      id: a.match(/id="(earn-[^"]*)"/)[1], title: words(a.match(/<h3 class="earn-t">([\s\S]*?)<\/h3>/)[1]),
      bullets: words((a.match(/<ol class="earn-b">[\s\S]*?<\/ol>/g) || []).join(" ").replace(/<span class="earn-n">[^<]*<\/span>/g, "")).replace(/ /g, ""),
      links: (a.match(/href="[^"]*"/g) || []).filter((h) => !h.includes("/p/company")).sort().join(" "),
    }));
    let seen = 0;
    for (const name of ["coverage", "coverage-latest", "aux", "aux-latest", "today", "earnings-event", "company"]) {
      const [a, b] = await Promise.all([off, on].map(async (s) => (await s.get(s.pages[name])).text));
      const [x, y] = [read(a), read(b)];
      assert.deepEqual(y.map((c) => [c.id, c.title, c.links]), x.map((c) => [c.id, c.title, c.links]), name);
      seen += y.length;
      if (name === "coverage") assert.match(b, /<a class="see" href="\/p\/earnings[^"]*">All results<\/a>/);
      y.forEach((c, i) => assert.equal(c.bullets, x[i].bullets, `${name} ${c.id}`));
    }
    assert.ok(seen > 8, "the pages hold earnings cards");
  } finally { console.error = log; mock.timers.reset(); }
});

test("the See all list prints a title in full, the strip its short form", () => {
  const long = ev("2026-03-21", "Testco", "Event", "Testco opens a made-up plant…", { full: "Testco opens a made-up plant with four robots" });
  const p = parts([long]);
  assert.ok(p.sheet.includes(long.full) && !p.strip.includes(long.full));
});
