// Synthetic texts for the quote, figure, shape and entity tests. Made-up words
// only: no real text, name, title or URL. Hosts are example.com. Company sheets
// are synthetic (TST and TS2) and passed to the code under test explicitly.
//   release(seed)      a synthetic release with figures, dates and parties
//   excerptOf(text)    the real pickText() over it (gap markers " … ")
//   secOf(body, ex)    the real secExcerpt() (the "\nEX-99.1: " label)
//   FEDREG_HEAD        a synthetic Federal Register head
//   PDF_PAGES          PDF-like pages with ligatures and "N) " numbering
//   fixtureSegments    segment ranges for these fixtures (the gap marker and
//                      the exhibit label belong to no segment)
//   text(body, opts)   a texts[] element for findQuote
//   ODD_STRINGS        strings with every class the fold handles
//   SYN_SHEETS, SYN_COVERED, SYN_MATCH   synthetic sheets for TST and TS2
import { pickText, secExcerpt } from "../../worker/src/excerpt.js";
import { createHash } from "node:crypto";

export const sha = (s) => createHash("sha256").update(String(s)).digest("hex");

export function lcg(seed) {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32);
}

const WORDS = ("the unit said its pilot line will ship modules to depots across several regions after review while crews " +
  "plan wider capacity at the plant with partners under the program update network launch schedule phase design build " +
  "test supply agreement quarter office field site work order").split(" ");

function filler(rnd, n) {
  const w = [];
  for (let i = 0; i < n; i++) w.push(WORDS[Math.floor(rnd() * WORDS.length)]);
  const s = w.join(" ");
  return `${s[0].toUpperCase()}${s.slice(1)}.`;
}

// Figure sentences that each appear once; the corpus and the adversarial test use them.
export const FIGURE_SENTENCES = [
  "Testco signed orders worth $1.4 million with the Example Agency on May 11, 2026.",
  "Quarterly sales rose 15-20% against the prior period at the depot network.",
  "The pilot fleet grew to 1,400 units across northern depots.",
  "Margins fell -5% during the cold season at two depots.",
  "The northern grant of C$12 million covers sensor upgrades through 2027.",
  "Crews delivered 3.2 million parts to the assembly plant last year.",
  "The board approved a buyback of $8.75 billion over three years.",
  "Inventory turns improved by 40 bps after the warehouse move.",
];

export function release(seed = 7, sentences = 40) {
  const rnd = lcg(seed);
  const out = [];
  for (let i = 0; i < sentences; i++) {
    out.push(filler(rnd, 10 + Math.floor(rnd() * 12)));
    if (i % 5 === 2) out.push(FIGURE_SENTENCES[(i / 5 | 0) % FIGURE_SENTENCES.length]);
  }
  return out.join(" ");
}

export const excerptOf = (t, budget = 900) => pickText(t, budget, 200);
export const secOf = (body, ex, budget = 1200) => secExcerpt(body, ex, budget);

export const FEDREG_HEAD = "Notice: Award of test program funds\nAgency: Example Agency; Example Office of Trials\nDates: Comments are due June 3, 2026.\nThe Example Agency awarded orders worth $2.5 million to depot crews.";

export const PDF_PAGES = [
  "1) The ofﬁce reported ﬂeet growth of 12% in the ﬁrst half.",
  "2) Crews installed 400 units at the eastern site.",
];

// Segment ranges for the fixtures above: split at every " … " and at
// "\nEX-99.1: " (both excluded); Federal Register heads split per line with
// the "Agency: " / "Dates: " labels excluded and the Agency line split at "; ";
// PDF pages split at "\f" with a line-initial "N) " excluded.
export function fixtureSegments(body, { kind = "excerpt" } = {}) {
  const segs = [];
  const pushRange = (a, b) => { if (b > a) segs.push([a, b]); };
  if (kind === "fedreg") {
    let pos = 0;
    for (const line of body.split("\n")) {
      let a = pos;
      const end = pos + line.length;
      if (line.startsWith("Agency: ")) {
        a += 8;
        let p = a;
        for (;;) {
          const k = body.indexOf("; ", p);
          if (k < 0 || k >= end) { pushRange(p, end); break; }
          pushRange(p, k); p = k + 2;
        }
      } else if (line.startsWith("Dates: ")) pushRange(a + 7, end);
      else if (pos === 0 && line.includes(": ")) { const k = line.indexOf(": "); pushRange(a, a + k); pushRange(a + k + 2, end); }
      else pushRange(a, end);
      pos = end + 1;
    }
    return segs;
  }
  if (kind === "pdf") {
    let pos = 0;
    for (const page of body.split("\f")) {
      const m = /^\d{1,3}\) /.exec(page);
      pushRange(pos + (m ? m[0].length : 0), pos + page.length);
      pos += page.length + 1;
    }
    return segs;
  }
  const seps = [" … ", "\nEX-99.1: "];
  let a = 0;
  for (;;) {
    let best = -1, len = 0;
    for (const s of seps) { const k = body.indexOf(s, a); if (k >= 0 && (best < 0 || k < best)) { best = k; len = s.length; } }
    if (best < 0) { pushRange(a, body.length); break; }
    pushRange(a, best);
    a = best + len;
  }
  return segs;
}

export function text(body, { trust = "worker", kind = "excerpt", seen = 1, segments, seen_ranges, withSha = true } = {}) {
  const t = { trust, kind, sha: withSha ? sha(body) : undefined, body, segments: segments ?? [[0, body.length]], seen };
  if (!withSha) delete t.sha;
  if (seen_ranges) t.seen_ranges = seen_ranges;
  return t;
}

// A long document of filler with a marker sentence placed so that its raw
// span crosses the given offset.
export function longDoc(length, { seed = 3, marker = null, at = null } = {}) {
  const rnd = lcg(seed);
  let s = "";
  while (s.length < length) s += `${filler(rnd, 12)} `;
  s = s.slice(0, length);
  if (marker && at !== null) {
    const m = ` ${marker} `;
    const a = at - Math.floor(m.length / 2);
    s = s.slice(0, a) + m + s.slice(a + m.length);
  }
  return s;
}

// Strings with every character class the fold touches.
export const ODD_STRINGS = [
  "plain ascii text with $12.5 million",
  "soft­hyphen and zero​width and bidi ‮marks‬ and ⁦isolates⁩ and ﻿BOM",
  "nbsp thin space em space ideographic　space line sep para sep",
  "tab\there new\nline cr\rhere vt\u000bff\u000cnel\u0085del\u007fc1\u0090end",
  "“curly” ‘single’ «guillemets» prime′ dprime″ ʼmodifier",
  "dashes ‐‑‒–—― minus − small﹘﹣ wide－",
  "ligatures ﬀ ﬁ ﬂ ﬃ ﬄ ﬅ ﬆ",
  "full-width １２３ ＡＢＣ ＄％",
  "superscript 10² and fraction ½ and circled ①",
  "entities &amp; &lt;x&gt; &nbsp; &middot; &times; &ndash; &#39; &#x41; &hellip; &bogus; &#0; &#x9;",
  "combining é and composed é and hangul 각",
  "emoji 🚀 and astral 𝐀 math",
  "lone \ud800 high and lone \udc00 low surrogate",
  "tag characters 󠁁󠁂 and arabic mark ؜",
  "  leading and trailing spaces   ",
  "INITIAL Capital ÄÖÜ and İ dotted",
];

// Synthetic company sheets (front matter only matters here).
export const SYN_SHEETS = {
  TST: [
    "```yaml",
    "---",
    "ticker: TST",
    "name: Testco Robotics, Inc.",
    "base_usd: 50_600_000             # B: synthetic",
    "aliases:",
    "  - {term: \"Testco Legacy Holdings\", context: \"legacy name\"}",
    "  - {term: \"Quillon\", case: sensitive, require_any: [\"robot\", \"depot\"]}",
    "traps:",
    "  - {term: \"Testco Capital|Testco Pay\", case: insensitive, rule: \"other companies\"}",
    "  - {term: \"Image: TST Corp\", case: sensitive, rule: \"photo credit\"}",
    "  - {term: \"TSTX / Testcorp\", case: lower, rule: \"lower-case only\"}",
    "match_traps:",
    "  - {term: \"Sprocket\", case: sensitive, rule: \"a common word\"}",
    "---",
    "```",
    "",
    "## Materiality bases",
    "",
    "## Key accounts",
  ].join("\n"),
  TS2: [
    "```yaml",
    "---",
    "ticker: TS2",
    "aliases: [\"Second Testco\", Old Testco Trust (pre-2024, closed), \"S2T\"]",
    "match_traps: [\"Second Avenue\"]",
    "---",
    "```",
    "",
    "## Materiality bases",
  ].join("\n"),
};
export const SYN_COVERED = { TST: ["Testco Robotics, Inc.", "Testco"], TS2: ["Second Testco Systems"] };
export const SYN_MATCH = { TST: { terms: ["Testco Robotics", "TST", "Lifter 5", "Sprocket", "Widget"], accounts: [] }, TS2: { terms: ["TS2"], accounts: [] } };
export const SYN_SOURCES = { sheets: SYN_SHEETS, covered: SYN_COVERED, match: SYN_MATCH };
