// Quote fold and span search (worker/src/quote-match.js). Synthetic texts only.
//   QM-1..6   the fold: each table row, NFC only, entities, the gap character, offsets
//   QM-7..10  the match key and the boundary rules
//   QM-11..14 segments: gap markers, the exhibit label, Federal Register heads, document parts
//   QM-15     adversarial quotes never verify; unchanged spans are found
//   QM-16     a 60,000-character text is folded and searched quickly
//   QM-17     a quote copied from a printed line folds like the stored text
//   QM-18..22 currency start, signs, ranges, comma decimals, bare quotes
//   QM-23..25 seen-hit preference, chunk seams, chunked preparation
import test from "node:test";
import assert from "node:assert/strict";
import { foldText, matchKey, findQuote, prepareText, quoteKey, CHUNK_CHARS } from "../worker/src/quote-match.js";
import { judgeFacts } from "../worker/src/grade-figures.js";
import {
  release, excerptOf, secOf, FEDREG_HEAD, PDF_PAGES, fixtureSegments, text, longDoc, ODD_STRINGS, FIGURE_SENTENCES, lcg, sha,
} from "./helpers/syn-quotes.js";

const C = (s) => foldText(s).C;
const K = (s) => matchKey(C(s)).K;
const find = (quote, body, opts) => findQuote(quote, [text(body, opts)]);
const judge = (fact, texts) => judgeFacts([fact], { texts, findQuote, foldText })[0].verdict;

test("QM-1: each fold table row", () => {
  assert.equal(C("‘a’ ‚b‛ ′cʼ"), "'a' 'b' 'c'");
  assert.equal(C("“q” „q‟ ″ «q»"), '"q" "q" " "q"');
  assert.equal(C("a‐b‑c‒d–e—f―g−h﹘i﹣j－k"), "a-b-c-d-e-f-g-h-i-j-k");
  assert.equal(C("ﬀ ﬁ ﬂ ﬃ ﬄ ﬅ ﬆ"), "ff fi fl ffi ffl st st");
  assert.equal(C("１２３＄％Ａ"), "123$%a");
  assert.equal(C("soft­hy​phen﻿ ‮bidi‬ ⁦iso⁩ ؜mark"), "softhyphen bidi iso mark");
  assert.equal(C("a b c　d e f\tg\nh\u0085i\u007fj\u0090k"), "a b c d e f g h i j k");
  assert.equal(C("  Mixed   CASE  "), "mixed case");
  assert.equal(C("Äİ"), "äİ", "a lower case of more than one code point is left as it was");
  assert.equal(foldText(12), null);
  assert.equal(foldText(null), null);
});

test("QM-2: NFC only, never NFKC", () => {
  assert.equal(C("é"), "é");
  assert.notEqual(C("10²"), C("102"));
  assert.equal(C("½"), "½");
  assert.equal(C("①"), "①");
  assert.equal(C("각"), "각");
});

test("QM-3: entities are decoded in the quote and the text alike", () => {
  assert.equal(C("R&amp;D &lt;x&gt; a&nbsp;b &middot; 2&times;3 &ndash; &#39;q&#x27; &#65;"), "r&d <x> a b · 2×3 - 'q' a");
  assert.equal(C("&euro;5 &pound;6 &yen;7 &cent; &sect; &deg; &reg; &trade; &copy; &bull;"), "€5 £6 ¥7 ¢ § ° ® ™ © •");
  assert.equal(C("&bogus; &#0; &#x9; &#xD800; &#1114112;"), "&bogus; &#0; &#x9; &#xd800; &#1114112;");
  assert.equal(C("a&#x200B;b"), "ab", "a decoded format character is deleted");
  const body = "Revenue R&amp;D rose to $5 million";
  assert.ok(find("R&D rose to $5 million", body));
  assert.ok(find("R&amp;D rose to $5 million", "Revenue R&D rose to $5 million"));
});

test("QM-4: the ellipsis character stays and &hellip; is not decoded", () => {
  assert.equal(C("a … b"), "a … b");
  assert.equal(C("a &hellip; b"), "a &hellip; b");
  assert.equal(find("orders worth ... more", "orders worth … more"), null);
});

test("QM-5: offsets map back to the raw text", () => {
  const raw = "Pre &amp; 🚀 Orders  worth­ $1.4 million here";
  const f = foldText(raw);
  assert.equal(f.map.length, f.C.length);
  assert.equal(f.ends.length, f.C.length);
  for (let i = 0; i < f.C.length; i++) assert.ok(f.map[i] >= 0 && f.ends[i] <= raw.length && f.map[i] < f.ends[i]);
  const hit = find("orders worth $1.4 million", raw);
  assert.equal(raw.slice(hit.start, hit.end), "Orders  worth­ $1.4 million");
  const astral = "x 𝐀𝐁 orders worth $2 million";
  const h2 = find("𝐀𝐁 orders worth $2 million", astral);
  assert.equal(astral.slice(h2.start, h2.end), "𝐀𝐁 orders worth $2 million");
});

test("QM-6: map and key indexes stay in order", () => {
  for (const s of ODD_STRINGS) {
    const f = foldText(s);
    for (let i = 1; i < f.C.length; i++) assert.ok(f.map[i] >= f.map[i - 1] && f.ends[i] >= f.ends[i - 1], s);
    const { K: key, kmap } = matchKey(f.C);
    assert.equal(key.length, kmap.length);
    for (let i = 1; i < kmap.length; i++) assert.ok(kmap[i] > kmap[i - 1]);
  }
});

test("QM-7: the match key keeps a space only between two letters or two digits", () => {
  assert.equal(K("$ 12 M"), K("$12M"));
  assert.equal(K("$12 M"), K("$12M"));
  assert.equal(K("Item 2.02"), K("item2.02"));
  assert.notEqual(K("blue sky"), K("bluesky"));
  assert.notEqual(K("1 400"), K("1400"));
  assert.notEqual(K("$14 million"), K("$1 4 million"));
  assert.equal(K("é é"), "é é");
});

test("QM-8: no join or split of words or numbers", () => {
  assert.equal(find("the rapist", "the therapist said hello"), null);
  assert.equal(find("therapist", "the rapist"), null);
  assert.equal(find("1400 units", "Note 1\n400 units shipped"), null);
  assert.equal(find("$14 million", "a grant of $1 4 million"), null);
  assert.ok(find("$12M from the grant", "got $ 12 M from the grant"));
});

test("QM-9: number boundaries", () => {
  assert.equal(find("4 million", "orders of $1.4 million"), null);
  assert.equal(find("1.4", "a figure of 1.45 today"), null);
  assert.equal(find("120 units", "code 2026120 units"), null);
  assert.equal(find("400 units", "shipped 1,400 units"), null);
  assert.ok(find("1,400 units", "shipped 1,400 units."));
});

test("QM-10: word boundaries", () => {
  assert.equal(find("depot", "the depots opened"), null);
  assert.equal(find("pots opened", "the depots opened"), null);
  assert.ok(find("depots opened", "the depots opened"));
  assert.equal(find("ab", "ab ab"), null, "a key under three characters without a digit is refused");
  assert.ok(find("$5", "costs $5 today"), "two characters with a digit are searched");
  assert.equal(quoteKey("  "), null);
});

test("QM-11: a quote across a gap marker is not found in the excerpt; a stored document holding it contiguous is", () => {
  const rel = release(11, 60);
  const ex = excerptOf(rel);
  assert.ok(ex.includes(" … "), "the synthetic excerpt has gaps");
  const k = ex.indexOf(" … ");
  const left = ex.slice(0, k).split(" ").slice(-4).join(" ");
  const right = ex.slice(k + 3).split(" ").slice(0, 4).join(" ");
  const across = `${left} ${right}`;
  const t = text(ex, { segments: fixtureSegments(ex) });
  assert.equal(findQuote(across, [t]), null);
  assert.equal(findQuote(`${left} … ${right}`, [t]), null);
  const doc = text(`${left} ${right} and more`, { kind: "doc", seen: 0 });
  const hit = findQuote(across, [t, doc]);
  assert.equal(hit.index, 1);
  assert.ok(findQuote(left, [t]));
});

test("QM-12: the exhibit label is never part of a match", () => {
  const body = release(5, 30);
  const ex = "Testco signed orders worth $1.4 million with the Example Agency on May 11, 2026. " + release(9, 30);
  const s = secOf(body, ex);
  assert.ok(s.includes("\nEX-99.1: "));
  const t = text(s, { segments: fixtureSegments(s) });
  assert.equal(findQuote("EX-99.1: Testco signed orders", [t]), null);
  assert.ok(findQuote("Testco signed orders worth $1.4 million", [t]));
});

test("QM-13: Federal Register labels and joins are not source text", () => {
  const t = text(FEDREG_HEAD, { segments: fixtureSegments(FEDREG_HEAD, { kind: "fedreg" }), kind: "excerpt" });
  assert.equal(findQuote("Agency: Example Agency", [t]), null);
  assert.equal(findQuote("Example Agency; Example Office", [t]), null);
  assert.equal(findQuote("Notice: Award of test", [t]), null);
  assert.ok(findQuote("Award of test program funds", [t]));
  assert.ok(findQuote("Example Office of Trials", [t]));
  assert.equal(findQuote("Dates: Comments are due", [t]), null);
  assert.ok(findQuote("awarded orders worth $2.5 million to depot crews", [t]));
});

test("QM-14: document parts and pages are segments", () => {
  const body = PDF_PAGES.join("\f");
  const t = text(body, { kind: "doc", segments: fixtureSegments(body, { kind: "pdf" }) });
  assert.ok(findQuote("office reported fleet growth of 12%", [t]), "ligatures fold");
  assert.equal(findQuote("first half. 2) Crews installed", [t]), null);
  assert.equal(findQuote("1) The office reported", [t]), null);
  const parts = "Part one ends with orders\n\nworth $3 million in part two";
  const tp = text(parts, { kind: "doc", segments: [[0, 25], [27, parts.length]] });
  assert.equal(findQuote("orders worth $3 million", [tp]), null);
  assert.ok(findQuote("worth $3 million in part two", [tp]));
});

// One mutation of a quote, by kind; returns null when the kind does not apply.
function mutate(q, kind, rnd) {
  const digits = [...q].map((c, i) => (c >= "0" && c <= "9" ? i : -1)).filter((i) => i >= 0);
  switch (kind) {
    case "digit": {
      if (!digits.length) return null;
      const i = digits[Math.floor(rnd() * digits.length)];
      const d = (Number(q[i]) + 1 + Math.floor(rnd() * 8)) % 10;
      return q.slice(0, i) + d + q.slice(i + 1);
    }
    case "word": {
      const words = [...q.matchAll(/[a-z]{4,}/gi)];
      if (!words.length) return null;
      const w = words[Math.floor(rnd() * words.length)];
      return q.slice(0, w.index) + "zqxv" + q.slice(w.index + w[0].length);
    }
    case "currency": {
      if (q.includes("C$")) return q.replace("C$", "$");
      if (q.includes("$")) return q.replace("$", "€");
      return null;
    }
    case "split": {
      const pairs = [...q.matchAll(/\d(?=\d)/g)];
      if (!pairs.length) return null;
      const i = pairs[Math.floor(rnd() * pairs.length)].index + 1;
      return `${q.slice(0, i)} ${q.slice(i)}`;
    }
    case "join": {
      const m = /(\d) (\d)/.exec(q);
      return m ? q.slice(0, m.index + 1) + q.slice(m.index + 2) : null;
    }
    case "sign": return q.includes("-5%") ? q.replace("-5%", "5%") : null;
    case "range": return q.includes("15-20%") ? q.replace("15-", "") : null;
    default: return null;
  }
}

// The fact behind each figure sentence (kind, value and a quote span).
const SENTENCE_FACTS = [
  { kind: "usd", value: 1400000, quote: "signed orders worth $1.4 million" },
  { kind: "pct", value: 15, quote: "sales rose 15-20% against the prior period" },
  { kind: "count", value: 1400, quote: "fleet grew to 1,400 units across" },
  { kind: "pct", value: -5, quote: "Margins fell -5% during the cold season" },
  { kind: "money", cur: "CAD", value: 12000000, quote: "northern grant of C$12 million covers" },
  { kind: "count", value: 3200000, quote: "Crews delivered 3.2 million parts" },
  { kind: "usd", value: 8750000000, quote: "approved a buyback of $8.75 billion" },
  { kind: "pct", value: 0.4, quote: "turns improved by 40 bps after" },
];

test("QM-15: 1,000 seeded quotes with one change never verify; every unchanged span is found", () => {
  const body = FIGURE_SENTENCES.join(" ") + " " + release(21, 20) + " The grant 1 400 units later.";
  const texts = [text(body)];
  for (const f of SENTENCE_FACTS) {
    const v = judge({ ...f, src: "excerpt" }, texts);
    if (f.quote.includes("15-20%")) assert.equal(v, "partial_range");
    else assert.equal(v, "verified", f.quote);
  }
  const kinds = ["digit", "word", "currency", "split", "join", "sign", "range"];
  const rnd = lcg(1234);
  let tried = 0, guard = 0;
  while (tried < 1000 && guard++ < 20000) {
    const f = SENTENCE_FACTS[Math.floor(rnd() * SENTENCE_FACTS.length)];
    const kind = kinds[Math.floor(rnd() * kinds.length)];
    const q = mutate(f.quote, kind, rnd);
    if (!q || q === f.quote) continue;
    tried++;
    const v = judge({ ...f, quote: q, src: "excerpt" }, texts);
    assert.ok(v !== "verified" && v !== "verified_unseen", `${kind}: ${q} → ${v}`);
  }
  assert.equal(tried, 1000);
});

test("QM-16: a 60,000-character text folds and searches 8 quotes quickly", () => {
  const body = longDoc(60_000, { marker: FIGURE_SENTENCES.join(" "), at: 30_000 });
  let ms = Infinity;
  for (let run = 0; run < 3; run++) {
    const t0 = performance.now();
    const t = text(body, { kind: "doc" });
    for (const f of SENTENCE_FACTS) assert.ok(findQuote(f.quote, [t]));
    ms = Math.min(ms, performance.now() - t0);
  }
  assert.ok(ms < 50, `took ${ms.toFixed(1)} ms`);
});

test("QM-16: a text split into thousands of short segments searches 8 absent quotes quickly", () => {
  const unit = "orders worth $1 m\n";
  const body = unit.repeat(Math.ceil(120_000 / unit.length)).slice(0, 120_000);
  const segments = [];
  for (let i = 0; i < body.length; i += unit.length) segments.push([i, Math.min(body.length, i + unit.length)]);
  const t = { trust: "worker", kind: "doc", body, segments, seen: 0 };
  prepareText(t);
  let ms = Infinity;
  for (let run = 0; run < 3; run++) {
    const t0 = performance.now();
    for (let i = 0; i < 8; i++) assert.equal(findQuote(`orders worth $${i + 2} million`, [t]), null);
    ms = Math.min(ms, performance.now() - t0);
  }
  assert.ok(ms < 120, `took ${ms.toFixed(1)} ms`);
});

// What the CLI does to a printed line: format characters gone, controls as spaces.
const deleteCf = (s) => s.replace(/\p{Cf}/gu, "");
const mapCcToSpace = (s) => s.replace(/\p{Cc}/gu, " ");
const squash = (s) => s.replace(/[\p{Cc}\p{Z}]+/gu, " ").trim();

test("QM-17: N(delete Cf(map Cc to space(s))) = N(s), and squash and trim change nothing", () => {
  const rnd = lcg(99);
  const pool = [...ODD_STRINGS];
  for (let k = 0; k < 400; k++) {
    let s = "";
    const n = 1 + Math.floor(rnd() * 24);
    for (let i = 0; i < n; i++) {
      const r = rnd();
      const cp = r < 0.4 ? 0x20 + Math.floor(rnd() * 0x5f)
        : r < 0.6 ? Math.floor(rnd() * 0x30)
          : r < 0.8 ? 0x80 + Math.floor(rnd() * 0x2f80)
            : Math.floor(rnd() * 0x10ffff);
      s += cp >= 0xd800 && cp <= 0xdfff ? "\ud800" : String.fromCodePoint(cp);
    }
    pool.push(s);
  }
  pool.push("a&am​p;b", "x&a\tmp;y", "&#x2009;&nbsp;&#8203;");
  for (const s of pool) {
    const n = foldText(s).C;
    assert.equal(foldText(deleteCf(mapCcToSpace(s))).C, n, JSON.stringify(s));
    assert.equal(foldText(squash(s)).C, n, JSON.stringify(s));
    assert.equal(foldText(`| ${s}`).C, n ? `| ${n}` : "|", `the printed prefix is kept, not stripped: ${JSON.stringify(s)}`);
  }
});

test("QM-18: a currency symbol never starts a match inside a longer currency mark", () => {
  for (const pre of ["C$", "NT$", "US$", "HK$"]) {
    assert.equal(find("$12 million in grants", `a ${pre}12 million in grants`), null, pre);
  }
  assert.ok(find("$12 million in grants", "a $12 million in grants"));
});

test("QM-19: a number never starts right after a sign or inside brackets", () => {
  assert.equal(find("5% this quarter", "margins fell -5% this quarter"), null);
  assert.equal(find("5% this quarter", "margins fell −5% this quarter"), null);
  assert.equal(find("20% this year", "sales rose 15-20% this year"), null);
  assert.equal(find("12", "net (12)"), null);
  assert.ok(find("fell -5% this quarter", "margins fell −5% this quarter"));
});

test("QM-20: ranges give partial_range", () => {
  const t = [text("Sales rose 15–20% at depots; grants of $10–12 million followed.")];
  assert.equal(judge({ kind: "pct", value: 20, quote: "Sales rose 15–20% at depots", src: "excerpt" }, t), "partial_range");
  assert.equal(judge({ kind: "usd", value: 12000000, quote: "grants of $10–12 million followed", src: "excerpt" }, t), "partial_range");
  assert.equal(judge({ kind: "usd", value: 10000000, quote: "grants of $10–12 million followed", src: "excerpt" }, t), "partial_range");
});

test("QM-21: a comma decimal parses to nothing", () => {
  const t = [text("Testco won a grant of €1,4 million from depots.")];
  assert.equal(judge({ kind: "money", cur: "EUR", value: 1400000, quote: "won a grant of €1,4 million", src: "excerpt" }, t), "value_mismatch");
  assert.equal(judge({ kind: "money", cur: "EUR", value: 1.4, quote: "won a grant of €1,4 million", src: "excerpt" }, t), "value_mismatch");
});

test("QM-22: bare quotes", () => {
  const t = [text("The depot crews won $3 million in grants and two contracts.")];
  assert.equal(judge({ kind: "usd", value: 3000000, quote: "$3 million", src: "excerpt" }, t), "bare");
  assert.equal(judge({ kind: "count", value: 2, quote: "two", src: "excerpt" }, t), "bare");
  assert.equal(judge({ kind: "usd", value: 3000000, quote: "won $3 million in grants", src: "excerpt" }, t), "verified");
  assert.equal(judge({ kind: "count", value: 2, quote: "grants and two contracts", src: "excerpt" }, t), "verified");
});

test("QM-23: a seen hit is preferred to an earlier unseen one", () => {
  const span = "orders worth $4 million for depots";
  const doc = text(`Intro text. ${span}. More text.`, { kind: "doc", seen: 0 });
  const win = text(`Window: ${span}.`, { kind: "window", seen: 1 });
  const hit = findQuote(span, [doc, win]);
  assert.equal(hit.index, 1);
  assert.equal(hit.seen, 1);
  const only = findQuote(span, [doc, text("unrelated text here", { seen: 1 })]);
  assert.equal(only.index, 0);
  assert.equal(only.seen, 0);
  const a = doc.body.indexOf(span);
  const covered = text(doc.body, { kind: "doc", seen: 0, seen_ranges: [[a - 2, a + span.length + 1]] });
  const h3 = findQuote(span, [covered]);
  assert.equal(h3.seen, 1);
  const partly = text(doc.body, { kind: "doc", seen: 0, seen_ranges: [[a + 3, a + span.length + 5]] });
  assert.equal(findQuote(span, [partly]).seen, 0);
});

test("QM-24: chunk seams", () => {
  const marker = "The crews signed orders worth $6.5 million at the river depot.";
  const body = longDoc(120_000, { marker, at: CHUNK_CHARS });
  const a = body.indexOf(marker);
  assert.ok(a < CHUNK_CHARS && a + marker.length > CHUNK_CHARS);
  const t = text(body, { kind: "doc" });
  const hit = findQuote("signed orders worth $6.5 million at the river depot", [t]);
  assert.equal(hit.start, a + "The crews ".length);
  assert.equal(hit.end, a + marker.length - 1);
  assert.equal(t.folded.chunks.length, 3);
  // Entity-heavy raw text across the seam.
  const heavy = "orders&nbsp;of&nbsp;$7&nbsp;million&nbsp;from&nbsp;the&nbsp;lake&nbsp;depot";
  const body2 = longDoc(120_000, { marker: heavy, at: CHUNK_CHARS });
  const t2 = text(body2, { kind: "doc" });
  const h2 = findQuote("orders of $7 million from the lake depot", [t2]);
  assert.ok(h2);
  assert.equal(body2.slice(h2.start, h2.end), heavy);
  // A hit cut by an inner chunk edge is not taken from that chunk: a quote
  // ending exactly at the end of the first chunk's fold is still found once,
  // from the second chunk, with full offsets.
  const edgeBody = longDoc(CHUNK_CHARS + CHUNK_CHARS / 2, { seed: 5 });
  const tail = "zeta depot crews shipped 900 units";
  const cut = CHUNK_CHARS + 2_000;
  const eb = `${edgeBody.slice(0, cut - tail.length - 1)} ${tail}.${edgeBody.slice(cut + 1)}`;
  const te = text(eb, { kind: "doc" });
  const he = findQuote("crews shipped 900 units", [te]);
  assert.equal(eb.slice(he.start, he.end), "crews shipped 900 units");
  prepareText(te);
  assert.equal(te.folded.chunks[0].ends.at(-1), cut);
  const key = matchKey(foldText("crews shipped 900 units").C).K;
  assert.ok(te.folded.chunks[0].K.endsWith(key), "the first chunk holds the hit at its edge");
  assert.ok(te.folded.chunks[1].K.includes(key), "the second chunk holds it away from the edge");
  // A hit whose boundary context is cut by an inner chunk edge is not taken
  // from that chunk: the neighbour chunk sees the whole number and refuses it.
  const filler = (n) => longDoc(n, { seed: 7 }).replace(/[0-9.,&;$]/g, "x");
  const at = (pos, s, len = 120_000) => {
    const f = filler(len);
    return `${f.slice(0, pos - 1)} ${s} ${f.slice(pos + s.length + 1)}`;
  };
  const comma = "The company shipped 1,234 robots to depot customers today";
  const cb = at(CHUNK_CHARS - "The company shipped 1".length, comma);
  assert.equal(cb[CHUNK_CHARS], ",");
  assert.equal(find("234 robots to depot customers", cb), null, "a ',' as the first unit of a later chunk");
  const dot = "The agency bought 12.5 thousand drones for the fleet";
  const db = at(CHUNK_CHARS + 2_000 - 1 - "The agency bought 12".length, dot);
  assert.equal(db[CHUNK_CHARS + 2_000 - 1], ".");
  assert.equal(find("The agency bought 12", db), null, "a '.' as the last unit of an earlier chunk");
  const ent = "won orders worth $1.4&#53; million in the quarter";
  const nb = at(CHUNK_CHARS + 2_000 - 2 - "won orders worth $1.4".length, ent);
  assert.equal(nb[CHUNK_CHARS + 2_000 - 2], "&");
  assert.equal(find("won orders worth $1.4", nb), null, "an entity cut by the chunk end");
  assert.ok(find("won orders worth $1.45 million", nb));
  const longer = "won orders worth $1.45 million in the quarter";
  const lb = at(CHUNK_CHARS + 2_000 - "won orders worth $1.4".length, longer);
  assert.equal(find("orders worth $1.4", lb), null, "the chunk ends inside a longer number");
  assert.ok(find("orders worth $1.45 million", lb));
  // A text a little longer than one chunk, its quote ending at the text end.
  const endq = "the company won orders worth $1.4 million in the quarter";
  for (const len of [CHUNK_CHARS + 26, 2 * CHUNK_CHARS + 46, CHUNK_CHARS + 1_999]) {
    const eb2 = filler(len - endq.length - 1) + " " + endq;
    const h = find(endq, eb2);
    assert.ok(h, `text of ${len} chars`);
    assert.deepEqual([h.start, h.end], [len - endq.length, len]);
  }
  // A hit followed by a long run of spaces up to past the first chunk's end.
  const sq = "crews shipped 900 units";
  const sb0 = filler(120_000);
  const sa = CHUNK_CHARS - 1_000;
  const sb = `${sb0.slice(0, sa - 1)} ${sq}${" ".repeat(CHUNK_CHARS + 2_500 - sa - sq.length)}${sb0.slice(CHUNK_CHARS + 2_500)}`;
  const hs = find(sq, sb);
  assert.ok(hs, "a hit followed by spaces to the chunk end");
  assert.deepEqual([hs.start, hs.end], [sa, sa + sq.length]);
  // prepareText twice folds once.
  const chunks = t.folded.chunks;
  assert.equal(prepareText(t), true);
  assert.equal(t.folded.chunks, chunks);
});

test("QM-25: chunked preparation reports done, and finds what one full preparation finds", () => {
  const marker = "The crews signed orders worth $6.5 million at the river depot.";
  const body = longDoc(120_000, { marker, at: 99_990 });
  const t = { trust: "worker", kind: "doc", sha: sha(body), body, segments: [[0, body.length]], seen: 0 };
  assert.equal(prepareText(t, { chunk: true }), false);
  assert.equal(prepareText(t, { chunk: true }), false);
  assert.equal(prepareText(t, { chunk: true }), true);
  const before = t.folded.chunks;
  assert.equal(prepareText(t, { chunk: true }), true);
  assert.equal(t.folded.chunks, before);
  assert.equal(t.folded.chunks.length, 3);
  const plain = { ...t, folded: undefined };
  prepareText(plain);
  const q = "orders worth $6.5 million at the river depot";
  const h1 = findQuote(q, [t]);
  const h2 = findQuote(q, [plain]);
  assert.deepEqual([h1.index, h1.start, h1.end], [h2.index, h2.start, h2.end]);
  assert.equal(h1.text_sha, sha(body));
  const noSha = { trust: "worker", kind: "excerpt", body: "orders worth $6.5 million at the river depot", seen: 1 };
  assert.equal(findQuote(q, [noSha]).text_sha, null);
});

test("findQuote never throws", () => {
  assert.equal(findQuote(null, []), null);
  assert.equal(findQuote("orders of $5 million", null), null);
  assert.equal(findQuote("orders of $5 million", [null, 3, { body: 4 }, { body: "x", segments: "bad" }]), null);
  const bad = { body: "orders of $5 million", segments: [[5, 2], ["a", "b"], [0, 1e9]] };
  assert.ok(findQuote("orders of $5 million", [bad]));
  const throwing = { get body() { throw new Error("no"); } };
  assert.equal(findQuote("orders of $5 million", [throwing]), null);
});
