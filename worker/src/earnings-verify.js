// Earnings summaries: the verifier (switch EARNINGS). The server runs it on every submitted summary and
// the routine's CLI runs the same module first, so both reach the same verdicts.
//
// verifySummary(summary, { event, stage, format, texts, card }) never throws (an internal error is one blocking
// failure "internal") and returns
//   { ok, blocking: [F], failures: [F], warnings: [W], verdicts: [V], withheld: [Wh], card, counts, flags }
//   F / W: { class, bullet, line?, reason, snippet }.
// texts are the claim's texts: [{ text_id, kind, trust, url, sha256, body, entity_ok }]. card: the claim's card, "owner"
// when it names none (earnings-format.js formatsOf).
//
// Blocking failures (the shape, the format, the labels, the period, the links, the facts' form) refuse the
// summary. Figure and quote failures never block: the clause (or forecast line) holding one is withheld
// from the card, the bullet stays with a note, and the removal is recorded in withheld[].
//
// Quote facts are judged by grade-figures.js judgeFacts / valueCheck over quote-match.js findQuote and
// foldText, plus the scale and sign rules below; computed facts are recomputed here (calcKindE), because
// table figures carry a scale ("in thousands") and an accounting sign. Card figures need a covering fact
// within half a unit of the last digit shown (inclusive).
// A multiple ("12x", "12 times", "2-3x") is judged here: the shared judge reads no number in "grew 12x", so a
// card multiple rests on a "multiple" fact, whose quote, and the text as stored at the matched span, state the
// same multiple (a range as a range), or on a computed ratio; never on a plain count.
// Pure: imports only quote-match.js, grade-figures.js, earnings-format.js and earnings-detect.js (et.js
// through it), so it loads in plain Node with no build step.
import { findQuote, foldText, quoteKey } from "./quote-match.js";
import { textExpressions, judgeFacts, valueCheck } from "./grade-figures.js";
import {
  formatsOf, CALL_PENDING, BULLET_WORDS, BULLET_WORDS_HARD, TOTAL_WORDS_HARD_FACTOR, QUOTE_WORDS_MAX, FORECAST_QUOTE_WORDS_MAX,
  TITLE_CHARS_MAX, TEXT_CHARS_MAX, LINE_CHARS_MAX,
  SUMMARY_JSON_MAX, FORECAST_LINES, WITHHELD_NOTE, wordCount, foldQuotes, quotedSpans, quotesBalanced, splitUnits, joinUnits,
  labelBans, titleBans, linkBans, capitalise, extraFigures, multiplesIn,
} from "./earnings-format.js";
import { parsePeriod } from "./earnings-detect.js";

// ev2: multiple facts (and multiple ranges), the text re-read under a multiple quote, the narrower sizing warning.
export const VERIFIER_VERSION = "ev2";

export const FACT_KINDS = Object.freeze(["money", "pct", "count", "date", "multiple"]);
export const FACT_SRCS = Object.freeze(["release", "transcript", "remarks", "calc"]);
export const CALC_OPS = Object.freeze({ sum: [2, 4], diff: [2, 2], ratio_pct: [2, 2], growth_pct: [2, 2], ratio: [2, 2], div: [2, 2], mul: [2, 2] });
export const SCALES = Object.freeze([1, 1e3, 1e6, 1e9]);
const SCALE_WORDS = Object.freeze({ thousands: 1e3, millions: 1e6, billions: 1e9 });
const ACCEPTED = new Set(["verified", "verified_unseen"]);
const TEXT_KINDS = Object.freeze(["release", "remarks", "transcript"]); // trust order
const SCALE_BACK_CHARS = 30_000;
const FORECAST_LINE = /^[^:"\n]{2,60}: "[^"\n]+"\.?$/;
const SIZING = /\b(?:\d+(?:\.\d+)?%|\d+(?:\.\d+)?(?:x|\u00d7|\s?times)|(?:a|one)[- ](?:third|quarter|half)|half|twice|double)\s+(?:of|the)\s+(?:(?:its|the|Q[1-4]|quarterly|annual|9M|nine-month|full-year|FY\d{2,4}|period|quarter'?s?)\s+){0,2}revenue\b/i;
const SIZING_ALL = new RegExp(SIZING.source, "gi");
// After a share in a folded quote: "of revenue", "of our third quarter revenue", "of total sales"; a multiple may also
// take "the" ("1.5x the quarter's revenue"). Never "of the growth in revenue" or "of revenue growth".
const SHARE_WORDS = String.raw`(?:(?:our|its|the|total|net|consolidated|quarterly|annual|fiscal|q[1-4]|first|second|third|fourth|full-year|quarter'?s?|company'?s|group'?s)\s){0,4}(?:revenues?|sales)(?![\p{L}\p{N}])(?!\s(?:growth|increase|increases|decline|declines|decrease|decreases|change)\b)`;
const SHARE_TAIL_PCT = new RegExp(String.raw`^\s?of\s${SHARE_WORDS}`, "u");
const SHARE_TAIL_MULT = new RegExp(String.raw`^\s?(?:of|the)\s${SHARE_WORDS}`, "u");
// Words that name no item in a quote stating a share ("Widget Systems was 61% of revenue": the item is widget systems).
const SHARE_STOP = new Set(["the", "and", "for", "our", "its", "was", "were", "are", "has", "had", "have", "from", "with", "this", "that", "these",
  "those", "which", "while", "total", "net", "revenue", "revenues", "sales", "quarter", "quarters", "quarterly", "annual", "year", "years", "fiscal",
  "first", "second", "third", "fourth", "full", "approximately", "about", "nearly", "roughly", "around", "almost", "over", "more", "than",
  "represented", "represent", "represents", "representing", "accounted", "account", "accounts", "comprised", "comprise", "comprises", "made",
  "make", "makes", "share", "consolidated", "company", "during", "period", "contributed", "contribute", "contributes", "now", "also", "all",
  "combined", "been", "being", "will"]);
// The text around a multiple quote's span re-read for the multiple (enough for a range's bottom and a trailing "-ray").
const MULT_CONTEXT = 48;
const LOSS_WORDS = /loss|negative|outflow|used in|deficit/;
const NOT_LABEL = new Set(["thousand", "thousands", "million", "millions", "billion", "billions", "trillion", "percent", "per", "cent",
  "pct", "bps", "basis", "points", "usd", "dollar", "dollars"]);
const PRINT_ITEMS = Object.freeze([["revenue", /revenue/i], ["adj. EBITDA", /ebitda/i], ["gross margin", /gross\s+margin/i]]);

const snip = (s) => String(s ?? "").slice(0, 80);
const isObj = (x) => x !== null && typeof x === "object" && !Array.isArray(x);
const words = (s) => wordCount(String(s ?? ""));
const fail = (cls, bullet, reason, snippet, line) => {
  const f = { class: cls, bullet: bullet ?? null };
  if (line != null) f.line = line;
  f.reason = reason;
  f.snippet = snip(snippet);
  return f;
};
const hostOfUrl = (u) => { try { return new URL(String(u)).hostname.toLowerCase(); } catch { return ""; } };
const isSecUrl = (u) => { const h = hostOfUrl(u); return h === "sec.gov" || h.endsWith(".sec.gov"); };

function result({ blocking = [], failures = [], warnings = [], verdicts = [], withheld = [], card = null, counts = null, flags = [] } = {}) {
  return {
    ok: blocking.length === 0, blocking, failures, warnings, verdicts, withheld, card,
    counts: counts || { words: 0, figures_total: 0, figures_withheld: 0, quotes_total: 0, quotes_withheld: 0 }, flags,
  };
}

export function verifySummary(summary, ctx) {
  try {
    return run(summary, isObj(ctx) ? ctx : {});
  } catch {
    return result({ blocking: [fail("internal", null, "internal error", "")] });
  }
}

// --- Computed facts -------------------------------------------------------------------------------------
// The kind a computed fact may have from its inputs ({ kind, cur }), or null (refused). The rules of
// grade-figures.js calcResult (not exported there), with growth_pct added.
export function calcKindE(op, inputs) {
  if (!Array.isArray(inputs) || inputs.length < 2) return null;
  const kinds = inputs.map((f) => f.kind);
  if (!kinds.every((k) => k === "money" || k === "pct" || k === "count")) return null;
  const sameKind = kinds.every((k) => k === kinds[0]);
  const sameCur = inputs.every((f) => (f.kind === "money" ? f.cur === inputs[0].cur : true));
  if (op === "sum" || op === "diff") return sameKind && sameCur ? { kind: kinds[0], cur: kinds[0] === "money" ? inputs[0].cur : null } : null;
  if (op === "ratio_pct" || op === "growth_pct") return sameKind && sameCur ? { kind: "pct", cur: null } : null;
  if (op === "ratio") return sameKind && sameCur ? { kind: "count", cur: null } : null;
  if (op === "div") {
    if (sameKind && sameCur) return { kind: "count", cur: null };
    if (kinds[0] === "money" && kinds[1] === "count") return { kind: "money", cur: inputs[0].cur };
    return null;
  }
  if (op === "mul") {
    const scalars = inputs.filter((f) => f.kind === "count" || f.kind === "pct");
    if (scalars.length !== 1) return null;
    const other = inputs.find((f) => f.kind !== "count" && f.kind !== "pct");
    return { kind: other.kind, cur: other.kind === "money" ? other.cur : null };
  }
  return null;
}

// The value of a computed fact over its inputs' effective values: a number, "n.m." or NaN.
export function calcValueE(op, inputs) {
  const v = inputs.map((f) => f.E);
  switch (op) {
    case "sum": return v.reduce((a, b) => a + b, 0);
    case "diff": return v[0] - v[1];
    case "ratio_pct": return v[1] === 0 ? NaN : (100 * v[0]) / v[1];
    case "growth_pct": return v[1] <= 0 ? "n.m." : (100 * (v[0] - v[1])) / Math.abs(v[1]);
    case "ratio": case "div": return v[1] === 0 ? NaN : v[0] / v[1];
    case "mul": return inputs.reduce((a, f) => a * (f.kind === "pct" ? f.E / 100 : f.E), 1);
    default: return NaN;
  }
}

// --- Card figures ---------------------------------------------------------------------------------------
const SCALE_WORD_AFTER = /(thousand|million|billion|trillion|bn|mn|mm|tn|k|m|b|t)\s*$/i;
const PRINTED_SCALE = { thousand: 1e3, million: 1e6, billion: 1e9, trillion: 1e12, k: 1e3, m: 1e6, b: 1e9, t: 1e12, mn: 1e6, mm: 1e6, bn: 1e9, tn: 1e12 };

// Half a unit of the last digit shown, times the printed scale.
export function halfUnit(fig) {
  if (!fig || fig.kind === "date") return 0;
  return 0.5 * 10 ** -(fig.decimals || 0) * (fig.printedScale || 1);
}

function qualifierOf(s, start, end) {
  const before = s.slice(Math.max(0, start - 24), start);
  if (/(?:~|\b(?:about|approximately|around|roughly|nearly))\s*$/i.test(before)) return "about";
  if (/\b(?:over|more\s+than|north\s+of|above)\s*$/i.test(before) || s[end] === "+") return "over";
  if (/\b(?:under|below|less\s+than)\s*$/i.test(before)) return "under";
  return null;
}

const isYear = (v) => Number.isInteger(v) && v >= 1990 && v <= 2100;

// The figures of one card line (a bullet text or a forecast line), quoted spans excluded.
export function cardFigures(str) {
  const s = foldQuotes(str);
  const spans = quotedSpans(s);
  const inQuote = (a, b) => spans.some((q) => a >= q.start - 1 && b <= q.end + 1);
  const extras = extraFigures(s);
  const out = [];
  for (const e of textExpressions(s)) {
    if (inQuote(e.start, e.end)) continue;
    if (extras.some((x) => x.start < e.end && e.start < x.end)) continue;
    const text = s.slice(e.start, e.end);
    if (e.kind === "num") {
      if (e.word) continue;
      if (!e.range && isYear(e.value) && !text.includes(",")) continue;
      if (e.range && isYear(e.lo) && (isYear(e.hi) || /^20\d\d\s*[-\u2010-\u2015\u2212]\s*\d\d$/.test(text))) continue;
      if (!e.range && Math.abs(e.value) < 10) continue;
      if (e.range && Math.abs(e.hi) < 10) continue;
    }
    const lit = /\d[\d,]*(?:\.(\d+))?/.exec(text);
    const fig = { kind: e.kind === "num" ? "count" : e.kind, start: e.start, end: e.end, text, decimals: lit && lit[1] ? lit[1].length : 0 };
    if (e.kind === "date") Object.assign(fig, { y: e.y, m: e.m, d: e.d });
    else {
      Object.assign(fig, { value: e.value, range: Boolean(e.range), lo: e.lo, hi: e.hi });
      if (e.range && e.value < 0) { fig.lo = -e.lo; fig.hi = -e.hi; }
      if (e.kind === "money") {
        fig.marked = e.marked; fig.cur = e.cur;
        const w = e.scaled ? SCALE_WORD_AFTER.exec(text.replace(/\s+(?:usd|dollars?)\s*$/i, "")) : null;
        fig.printedScale = w ? PRINTED_SCALE[w[1].toLowerCase()] : 1;
      } else if (e.kind === "pct") fig.printedScale = /bps|basis/i.test(text) ? 0.01 : 1;
      else fig.printedScale = 1;
    }
    out.push(fig);
  }
  for (const x of extras) {
    if (inQuote(x.start, x.end)) continue;
    const fig = { kind: "count", start: x.start, end: x.end, text: x.text, decimals: x.decimals, value: x.value, range: false, printedScale: x.printedScale };
    if (x.extra === "multiple") {
      fig.multiple = true;
      if (x.range) Object.assign(fig, { range: true, lo: x.lo, hi: x.hi });
    }
    out.push(fig);
  }
  out.sort((a, b) => a.start - b.start);
  for (const f of out) f.qual = qualifierOf(s, f.start, f.end);
  return out;
}

// True when the effective value E (a number, or [lo, hi] for a range fact) covers the card figure.
export function valueMatches(fig, E) {
  const hu = halfUnit(fig);
  const within = (F, e) => {
    if (!Number.isFinite(e)) return false;
    const eps = 1e-9 * Math.max(1, Math.abs(F));
    if (fig.qual === "about") return Math.abs(e - F) <= Math.max(hu, 0.025 * Math.abs(F)) + eps;
    // "over $400M", "1M+" and "under $5.0M" state a bound: the value must lie on its side of it.
    if (fig.qual === "over") return e >= F - eps;
    if (fig.qual === "under") return e <= F + eps;
    return Math.abs(e - F) <= hu + eps;
  };
  if (fig.range) return Array.isArray(E) && within(fig.lo, E[0]) && within(fig.hi, E[1]);
  if (Array.isArray(E)) return within(fig.value, E[0]) || within(fig.value, E[1]);
  return within(fig.value, E);
}

// The multiples a folded quote states ("12x", "12 times", "12-fold"; a range "2-3x" as one, never its top as a
// point): [{ value, start, end, range, lo, hi }] (earnings-format.js multiplesIn, strict). A number word ("three
// times"), a number glued to a letter, a point or a comma after a non-digit before it, "10x 12", "24x 7" and "12x-ray" are none; a number the
// reader cannot take whole (over 15 digits, over 6 thousands groups, a broken group) is one multiple with no value,
// which states no fact.
export function quoteMultiples(C) {
  return multiplesIn(C, { strict: true });
}

const sameNumber = (a, b) => typeof a === "number" && typeof b === "number" && Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(b));
// True when a multiple read from a quote (or a text) is the one a multiple fact states: a point as a point, a range
// as a range with the same ends.
const statesMultiple = (m, f) => (f.range === true
  ? m.range && Array.isArray(f.value) && sameNumber(m.lo, f.value[0]) && sameNumber(m.hi, f.value[1])
  : !m.range && sameNumber(m.value, f.value));

function figureMatches(fig, r) {
  const f = r.fact;
  // A card multiple: a multiple fact with the same number (a qualifier such as "~" or "nearly" never allows
  // another number), or a multiple the summary computed (a ratio), to half a unit. A range ("2-3x") needs a
  // multiple fact with that range. A multiple fact covers nothing else.
  if (fig.multiple) {
    if (f.kind === "multiple") {
      if (fig.range) return Array.isArray(r.E) && sameNumber(r.E[0], fig.lo) && sameNumber(r.E[1], fig.hi);
      return sameNumber(r.E, fig.value);
    }
    return !fig.range && f.src === "calc" && (f.op === "ratio" || f.op === "div") && f.kind === "count"
      && typeof r.E === "number" && valueMatches(fig, r.E);
  }
  if (f.kind === "multiple") return false;
  if (fig.kind === "date") {
    if (f.kind !== "date" || typeof f.value !== "string") return false;
    const [y, m, d] = f.value.split("-").map(Number);
    if (fig.y !== undefined && fig.y !== y) return false;
    if (fig.m !== undefined && fig.m !== m) return false;
    if (fig.d !== undefined && fig.d !== d) return false;
    return true;
  }
  // An unmarked money figure ("96.4 million") may be a count: a count fact covers it as well as a money one.
  const unmarkedMoney = fig.kind === "money" && !fig.marked;
  if (fig.kind !== f.kind && !(unmarkedMoney && f.kind === "count")) return false;
  if (fig.kind === "money" && fig.marked && fig.cur && !String(fig.cur).split("|").includes(r.cur)) return false;
  return r.E !== null && r.E !== "n.m." && valueMatches(fig, r.E);
}

// A failing fact still names the figure it was meant for: by its computed or its declared value.
function failingMatches(fig, r) {
  if (r.accepted || r.E === "n.m.") return false;
  if (figureMatches(fig, r)) return true;
  return r.Ed !== null && r.Ed !== undefined && figureMatches(fig, { ...r, E: r.Ed });
}

// --- The run --------------------------------------------------------------------------------------------
function run(summary, { event, stage, format, texts, card: cardForm }) {
  const blocking = [];
  const B = (cls, bullet, reason, snippet, line) => blocking.push(fail(cls, bullet, reason, snippet, line));
  const F = formatsOf(cardForm)[format];
  if (!F) return result({ blocking: [fail("shape", null, "unknown format", format)] });
  if (stage !== "first_take" && stage !== "full") return result({ blocking: [fail("shape", null, "unknown stage", stage)] });
  const ev = isObj(event) ? event : {};
  const claimTexts = (Array.isArray(texts) ? texts : []).filter(isObj);

  // 1. Shape.
  if (!isObj(summary)) return result({ blocking: [fail("shape", null, "summary is not an object", typeof summary)] });
  let size = Infinity;
  try { size = new TextEncoder().encode(JSON.stringify(summary)).length; } catch { /* not serialisable */ }
  if (!(size <= SUMMARY_JSON_MAX)) return result({ blocking: [fail("shape", null, "summary over 200 KB", String(size))] });
  if (summary.event_id !== ev.id) B("shape", null, "event_id is not the claim's event", String(summary.event_id));
  if (summary.stage !== stage) B("shape", null, "stage is not the claim's stage", String(summary.stage));
  if (summary.format !== format) B("shape", null, "format is not the claim's format", String(summary.format));
  if (!Array.isArray(summary.bullets)) { B("shape", null, "bullets is not an array", ""); return result({ blocking }); }
  const bullets = [];
  for (const [k, b] of summary.bullets.entries()) {
    const ok = isObj(b) && Number.isInteger(b.n) && typeof b.title === "string" && typeof b.text === "string"
      && (b.lines === undefined || (Array.isArray(b.lines) && b.lines.every((l) => typeof l === "string")))
      && (b.facts === undefined || (Array.isArray(b.facts) && b.facts.every(isObj)));
    if (!ok) { B("shape", isObj(b) && Number.isInteger(b.n) ? b.n : null, `bullet ${k + 1} is malformed`, ""); continue; }
    bullets.push({ n: b.n, title: b.title, text: b.text, lines: b.lines || [], facts: b.facts || [] });
  }
  if (blocking.some((f) => f.class === "shape" && /bullets|malformed/.test(f.reason))) return result({ blocking });

  // 2. Bullets: numbers, order and titles.
  const ns = bullets.map((b) => b.n);
  const [minB, maxB] = stage === "first_take" ? F.first_take_bullets : F.bullets;
  const inOrder = ns.every((n, k) => n === k + 1);
  if (!inOrder || ns.length < minB || ns.length > maxB) {
    B("bullets", null, `bullets must be numbered 1-${minB}${maxB > minB ? ` (or 1-${maxB})` : ""} in order`, ns.join(","));
  }
  const pending = stage === "first_take" ? F.pending : [];
  for (const b of bullets) {
    const title = b.title.trim().replace(/\.+$/, "");
    if (b.n >= 1 && b.n <= F.titles.length) {
      if (title !== F.titles[b.n - 1]) B("title", b.n, `bullet ${b.n} title must be "${F.titles[b.n - 1]}"`, b.title);
    } else if (F.extra_title_words) {
      const w = words(title);
      if (w < F.extra_title_words[0] || w > F.extra_title_words[1]) B("title", b.n, `bullet ${b.n} title must be ${F.extra_title_words.join("-")} words`, b.title);
      if (format === "aux" && b.n === 5) {
        const tag = typeof summary.chosen_tag === "string" ? summary.chosen_tag.trim() : "";
        if (!tag || title.toLowerCase() !== tag.toLowerCase() || title !== capitalise(title)) {
          B("title", b.n, "bullet 5 title must be chosen_tag, capitalised", b.title);
        }
      }
    }
    if (pending.includes(b.n)) {
      if (b.text !== CALL_PENDING) B("pending", b.n, `first take: bullet ${b.n} text must be "${CALL_PENDING}"`, b.text);
      if (b.facts.length) B("pending", b.n, `first take: bullet ${b.n} has no facts`, "");
    }
  }

  // A card with no topic bullet has no topic: a chosen_tag would be stored with nothing on the card to show for it.
  if (format === "aux" && !F.extra_title_words && summary.chosen_tag != null) {
    B("title", null, "this card has no topic bullet: leave chosen_tag out", String(summary.chosen_tag));
  }

  // 3. One line each; word limits.
  const isForecast = (b) => F.forecast === b.n;
  for (const b of bullets) {
    for (const [what, s] of [["title", b.title], ["text", b.text], ...b.lines.map((l, i) => [`line ${i + 1}`, l])]) {
      if (/[\r\n\u2028\u2029]/.test(s)) B("newline", b.n, `newline in ${what}`, s);
    }
    if (words(b.text) > BULLET_WORDS_HARD) B("words", b.n, `bullet text over ${BULLET_WORDS_HARD} words`, b.text);
    if (b.title.length > TITLE_CHARS_MAX) B("words", b.n, `title over ${TITLE_CHARS_MAX} characters`, b.title);
    if (b.text.length > TEXT_CHARS_MAX) B("words", b.n, `bullet text over ${TEXT_CHARS_MAX} characters`, b.text);
    b.lines.forEach((l, i) => { if (l.length > LINE_CHARS_MAX) B("words", b.n, `line over ${LINE_CHARS_MAX} characters`, l, i); });
  }
  // A text over its character bound is not judged further (its figures and quotes are never scanned).
  if (blocking.some((f) => f.class === "words" && / characters$/.test(f.reason))) return result({ blocking });
  const totalWords = wordCount(bullets);
  const hardMax = TOTAL_WORDS_HARD_FACTOR * F.words[1];
  if (totalWords > hardMax) B("words", null, `summary over ${Math.floor(hardMax)} words`, String(totalWords));

  // 4. Forecast lines (coverage bullet 3); no lines on other bullets.
  for (const b of bullets) {
    if (isForecast(b)) {
      if (pending.includes(b.n)) continue;
      const [lo, hi] = FORECAST_LINES[stage];
      if (b.lines.length < lo || b.lines.length > hi) B("forecast_lines", b.n, `bullet ${b.n} needs ${lo}-${hi} lines`, String(b.lines.length));
      b.lines.forEach((l, i) => { if (!FORECAST_LINE.test(foldQuotes(l))) B("forecast_lines", b.n, 'line must read <item>: "<quote>"', l, i); });
    } else if (b.lines.length) B("lines", b.n, `bullet ${b.n} has no lines`, b.lines[0]);
  }

  // 5. Label bans; 6. balanced quotes.
  for (const b of bullets) {
    for (const ban of titleBans(b.title)) B("label", b.n, `title carries ${ban}`, b.title);
    const parts = [["title", b.title, null], ["text", b.text, null], ...b.lines.map((l, i) => ["line", l, i])];
    for (const [what, s, i] of parts) {
      for (const ban of labelBans(s)) B("label", b.n, `card carries ${ban}`, s, i);
      if (what !== "title") for (const ban of linkBans(s)) B("label", b.n, `card carries a ${ban}`, s, i);
      if (what !== "title" && !quotesBalanced(s)) B("quotes", b.n, "unbalanced quotes", s, i);
    }
  }

  // 7. Period (events keyed by a release or notice date have no period to compare).
  if (/^FY\d{4}Q[1-4]$/.test(String(ev.period_key ?? ""))) {
    const refDate = typeof ev.release_at === "string" ? ev.release_at.slice(0, 10) : null;
    const p = typeof summary.period === "string" ? parsePeriod(summary.period, { refDate }) : null;
    if (!p || p.key !== ev.period_key) B("period", null, `period is not ${ev.period_key}`, String(summary.period ?? ""));
  }

  // 8. Links.
  const links = isObj(summary.links) ? summary.links : {};
  const releaseUrls = claimTexts.filter((t) => t.kind === "release").map((t) => t.url);
  // A transcript or remarks text that failed the entity check is no evidence, so it is never linked.
  const transcriptTexts = claimTexts.filter((t) => (t.kind === "transcript" || t.kind === "remarks") && (t.entity_ok === 1 || t.entity_ok === true));
  const pr = links.press_release;
  if (typeof pr !== "string" || !releaseUrls.includes(pr)) B("links", null, "press_release is not a release text of the claim", String(pr ?? ""));
  const tr = links.transcript;
  if (tr === null || tr === undefined) {
    if (stage === "full") B("links", null, "full stage needs the transcript link", "");
    else if (transcriptTexts.length) B("links", null, "transcript link is null but the claim has a transcript or remarks text", "");
  } else if (typeof tr !== "string" || !transcriptTexts.some((t) => t.url === tr)) {
    B("links", null, "transcript is not a transcript or remarks text of the claim", String(tr));
  }

  // 9. Facts well formed.
  const facts = [];
  const byId = new Map();
  for (const b of bullets) {
    for (const f of b.facts) {
      const gi = facts.length;
      const bad = (why) => B("facts", b.n, `fact ${gi}${typeof f.id === "string" ? ` (${f.id})` : ""}: ${why}`, typeof f.quote === "string" ? f.quote : "");
      facts.push({ gi, bullet: b.n, fact: f });
      if (f.id !== undefined) {
        if (typeof f.id !== "string" || !f.id || f.id.length > 64) bad("id must be a string");
        else if (byId.has(f.id)) bad("id not unique");
        else byId.set(f.id, gi);
      }
      if (!FACT_KINDS.includes(f.kind)) { bad("unknown kind"); continue; }
      if (!FACT_SRCS.includes(f.src)) { bad("unknown src"); continue; }
      const scale = f.scale ?? 1;
      if (!SCALES.includes(scale)) bad("scale must be 1, 1000, 1e6 or 1e9");
      if (f.negate !== undefined && typeof f.negate !== "boolean") bad("negate must be true or false");
      if (f.range !== undefined && typeof f.range !== "boolean") bad("range must be true or false");
      if (f.unit !== undefined && !(typeof f.unit === "string" && /^[A-Z]{3}$/.test(f.unit))) bad("unit must be an ISO currency");
      if (f.item !== undefined && typeof f.item !== "string") bad("item must be a string");
      const valueOk = (v) => (f.kind === "date" ? typeof v === "string" && validDate(v) : typeof v === "number" && Number.isFinite(v));
      if (f.range === true) {
        if (!(Array.isArray(f.value) && f.value.length === 2 && f.value.every(valueOk))) bad("range value must be [lo, hi]");
      } else if (!valueOk(f.value)) bad(f.kind === "date" ? "date value must be YYYY, YYYY-MM or YYYY-MM-DD" : "value must be a finite number");
      if (f.kind === "date" && (scale !== 1 || f.negate === true)) bad("a date has no scale or sign");
      if (f.kind === "pct" && scale !== 1) bad("a percent has no scale");
      if (f.kind === "multiple") {
        if (f.src === "calc") { bad("a multiple is a quote fact (a computed multiple is a ratio, kind count)"); continue; }
        const vs = f.range === true ? (Array.isArray(f.value) ? f.value : []) : [f.value];
        if (scale !== 1 || f.negate === true || f.unit !== undefined) bad("a multiple has no scale, sign or unit");
        else if (!(vs.length === (f.range === true ? 2 : 1) && vs.every((v) => typeof v === "number" && v > 0) && (vs.length === 1 || vs[0] < vs[1]))) {
          bad("a multiple's value is the positive number before x or times (a range: [lo, hi], lo below hi)");
        }
      }
      if (f.src === "calc") {
        if (!Object.hasOwn(CALC_OPS, f.op)) { bad("unknown op"); continue; }
        if (f.range === true || scale !== 1 || f.negate === true || f.kind === "date") bad("a computed fact has no range, scale, sign or date");
        const [lo, hi] = CALC_OPS[f.op];
        if (!Array.isArray(f.from) || f.from.length < lo || f.from.length > hi) { bad(`${f.op} takes ${lo === hi ? lo : `${lo}-${hi}`} inputs`); continue; }
        const from = f.from.map((x) => (typeof x === "string" ? (byId.has(x) ? byId.get(x) : -1) : Number.isInteger(x) ? x : -1));
        if (!from.every((x) => x >= 0 && x < gi)) bad("from must name earlier facts");
        facts[gi].from = from;
      } else {
        if (typeof f.quote !== "string" || !f.quote.trim()) bad("quote must be a string");
        else if (words(f.quote) > QUOTE_WORDS_MAX) bad(`quote over ${QUOTE_WORDS_MAX} words`);
      }
    }
  }
  if (blocking.some((f) => f.class === "facts")) return result({ blocking });

  // --- Fact verdicts ---------------------------------------------------------------------------------
  const kindsAllowed = stage === "first_take" ? ["release", "remarks"] : TEXT_KINDS;
  const judgeTexts = claimTexts
    .map((t, k) => ({ t, k }))
    .filter(({ t }) => (t.entity_ok === 1 || t.entity_ok === true) && typeof t.body === "string" && kindsAllowed.includes(t.kind)
      && (t.trust === "issuer" || t.trust === "third_party"))
    .sort((a, b) => TEXT_KINDS.indexOf(a.t.kind) - TEXT_KINDS.indexOf(b.t.kind) || a.k - b.k)
    .map(({ t }) => ({ trust: t.trust, kind: t.kind, sha: t.sha256 ?? null, body: t.body, seen: 1, text_id: t.text_id ?? null }));

  const results = facts.map((x) => judgeFact(x, judgeTexts));
  function judgeFact(x, allTexts) {
    const f = x.fact;
    const base = { i: x.gi, id: f.id ?? null, bullet: x.bullet, src: f.src, kind: f.kind, item: typeof f.item === "string" ? f.item : null, fact: f,
      cur: f.kind === "money" ? f.unit || "USD" : null, E: null, Ed: declaredE(f), accepted: false, transcript: f.src === "transcript" };
    if (f.src === "calc") return base;
    base.quote = f.quote;
    const allowed = allTexts.filter((t) => t.kind === f.src);
    const fq = foldText(f.quote);
    if (!fq || !quoteKey(f.quote)) return { ...base, verdict: "bad_shape" };
    if (words(f.quote) > QUOTE_WORDS_MAX) return { ...base, verdict: "quote_too_long" };
    if (f.kind === "multiple") {
      const hit = findQuote(f.quote, allowed);
      if (!hit) return { ...base, verdict: "not_found" };
      const m = quoteMultiples(fq.C).find((x) => statesMultiple(x, f));
      // The match ignores a space between a digit and a letter, so "10x 12" matches the text "10 x 12": the text as
      // stored, with its context (a range's bottom before the span, "-ray" after it), must state the same multiple
      // inside the matched span too.
      if (!m || !textStatesMultiple(allowed[hit.index].body, hit, f)) return { ...base, verdict: "value_mismatch" };
      if (!labelWordOutside(fq.C, m)) return { ...base, verdict: "bare" };
      return { ...base, verdict: hit.seen ? "verified" : "verified_unseen", text_id: allowed[hit.index].text_id, start: hit.start, end: hit.end,
        E: f.value, accepted: true };
    }
    const scale = f.scale ?? 1;
    const sign = f.negate === true ? -1 : 1;
    const marked = textExpressions(fq.C).some((e) => e.kind === "money" && e.marked);
    const jkind = f.kind === "money" ? (marked ? "money" : "count") : f.kind;
    const values = f.range === true ? f.value : [f.value];
    let hit = null;
    for (const val of values) {
      const jf = { kind: jkind, cur: base.cur || undefined, value: val, quote: f.quote, src: f.src };
      const v = judgeFacts([jf], { texts: allowed, findQuote, foldText })[0] || { verdict: "error" };
      const x = valueCheck(jf, fq.C).expr;
      let ok = ACCEPTED.has(v.verdict) || (f.range === true && v.verdict === "partial_range");
      if (!ok && v.verdict === "bare" && labelWordOutside(fq.C, x)) ok = true;
      if (!ok) return { ...base, verdict: v.verdict };
      const t = allowed[v.text_index];
      if (scale !== 1) {
        if (!x || !(x.kind === "num" || (x.kind === "money" && !x.scaled))) return { ...base, verdict: "scale" };
        const back = t.body.slice(Math.max(0, v.start - SCALE_BACK_CHARS), v.start);
        let last = null;
        for (const m of back.matchAll(/\bin\s+(thousands|millions|billions)\b/gi)) last = m;
        if (!last || SCALE_WORDS[last[1].toLowerCase()] !== scale) return { ...base, verdict: "scale" };
      }
      if (f.negate === true) {
        let p = x ? x.start - 1 : -1;
        while (p >= 0 && fq.C[p] === " ") p--;
        if (!(p >= 0 && fq.C[p] === "(") && !LOSS_WORDS.test(fq.C)) return { ...base, verdict: "sign" };
      }
      if (!hit) hit = { verdict: v.verdict === "partial_range" ? "verified" : v.verdict, text_id: t.text_id, start: v.start, end: v.end };
    }
    const E = f.kind === "date" ? f.value : f.range === true ? f.value.map((v) => sign * v * scale) : sign * f.value * scale;
    return { ...base, ...hit, E, accepted: true };
  }
  // Computed facts, in order.
  for (const x of facts) {
    if (x.fact.src !== "calc") continue;
    const r = results[x.gi];
    const f = x.fact;
    const inputs = x.from.map((k) => results[k]);
    r.from = x.from;
    r.transcript = inputs.some((i) => i.transcript);
    if (!inputs.every((i) => i.accepted && i.E !== "n.m." && typeof i.E === "number")) { r.verdict = "input_failed"; continue; }
    const kind = calcKindE(f.op, inputs.map((i) => ({ kind: i.kind, cur: i.cur })));
    if (!kind || kind.kind !== f.kind || (f.kind === "money" && kind.cur !== r.cur)) { r.verdict = "calc_kind"; continue; }
    const xv = calcValueE(f.op, inputs);
    if (xv === "n.m.") { Object.assign(r, { verdict: "n.m.", E: "n.m." }); continue; }
    if (!Number.isFinite(xv)) { r.verdict = "calc_mismatch"; continue; }
    const tol = Math.max(0.005 * Math.abs(xv), f.kind === "pct" ? 0.05 : 0) + 1e-9;
    if (Math.abs(f.value - xv) <= tol) Object.assign(r, { verdict: "derived", E: xv, accepted: true });
    else Object.assign(r, { verdict: "calc_mismatch", E: xv });
  }

  // --- Card lines: figures and quotes ------------------------------------------------------------------
  const failures = [];
  const warnings = [];
  const W = (cls, bullet, reason, snippet, line) => warnings.push(fail(cls, bullet, reason, snippet, line));
  const quoteTexts = judgeTexts;
  const perTranscript = new Set();
  const differ = new Set();
  const coveredBy = results.map(() => []);
  let figuresTotal = 0, quotesTotal = 0;
  const lineFailures = []; // { bullet, line, pos, reason, text, cls }
  const figKey = (n, li, start) => `${n}|${li ?? "t"}|${start}`;
  const accOf = new Map(); // figKey -> the accepted facts covering that card figure
  for (const b of bullets) {
    if (pending.includes(b.n)) continue;
    const units = [[b.text, null], ...(isForecast(b) ? b.lines.map((l, i) => [l, i]) : [])];
    for (const [s, li] of units) {
      for (const fig of cardFigures(s)) {
        figuresTotal++;
        const order = [...results.filter((r) => r.bullet === b.n), ...results.filter((r) => r.bullet !== b.n)];
        const acc = order.filter((r) => r.accepted && figureMatches(fig, r));
        accOf.set(figKey(b.n, li, fig.start), acc);
        if (!acc.length) {
          const failing = order.find((r) => failingMatches(fig, r));
          // A multiple no multiple fact was written for gets its own reason: a count fact never backs it.
          const reason = failing ? failing.verdict ?? "error" : fig.multiple ? "multiple_uncovered" : "uncovered";
          lineFailures.push({ cls: "figure", bullet: b.n, line: li, pos: fig.start, reason, text: fig.text });
          continue;
        }
        const pick = acc.find((r) => !r.transcript) || acc[0];
        if (pick.transcript) {
          const key = pick.item ? pick.item.trim().toLowerCase() : null;
          const rival = key ? results.find((r) => r.accepted && r.item && r.item.trim().toLowerCase() === key
            && (r.src === "release" || r.src === "remarks") && typeof r.E === "number" && typeof pick.E === "number"
            && Math.abs(r.E - pick.E) > halfUnit(fig)) : null;
          if (rival) {
            differ.add(b.n);
            lineFailures.push({ cls: "figure", bullet: b.n, line: li, pos: fig.start, reason: "release_differs", text: fig.text });
            continue;
          }
          if (F.prints_bullets.includes(b.n)) { perTranscript.add(b.n); pick.per_transcript = true; }
        }
        coveredBy[pick.i].push(fig.text);
      }
      const isLine = li !== null;
      const qmax = isLine ? FORECAST_QUOTE_WORDS_MAX : QUOTE_WORDS_MAX;
      for (const q of quotedSpans(s)) {
        quotesTotal++;
        if (words(q.text) > qmax) lineFailures.push({ cls: "quote", bullet: b.n, line: li, pos: q.start, reason: "quote_too_long", text: q.text });
        else if (!findQuote(q.text, quoteTexts)) lineFailures.push({ cls: "quote", bullet: b.n, line: li, pos: q.start, reason: "quote_not_found", text: q.text });
      }
    }
  }
  for (const lf of lineFailures) failures.push(fail(lf.cls, lf.bullet, lf.reason, lf.text, lf.line));

  // --- Withholding ------------------------------------------------------------------------------------
  const withheld = [];
  const alertItems = new Set();
  const cardBullets = bullets.map((b) => {
    const mine = lineFailures.filter((lf) => lf.bullet === b.n);
    let text = b.text.trim();
    let lines = isForecast(b) ? b.lines.slice() : [];
    if (mine.length) {
      const onText = mine.filter((lf) => lf.line === null);
      if (onText.length) {
        const split = splitUnits(b.text);
        const drop = new Map();
        for (const lf of onText) {
          let k = split.units.findIndex((u) => lf.pos >= u.start && lf.pos < u.end);
          if (k < 0) k = split.units.length - 1;
          if (!drop.has(k)) drop.set(k, []);
          drop.get(k).push(lf);
        }
        for (const [k, lfs] of [...drop.entries()].sort((a, c) => a[0] - c[0])) {
          const unit = split.units[k].text.trim();
          withheld.push({ bullet: b.n, unit_text: unit, reasons: lfs.map((l) => l.reason), figures: lfs.map((l) => l.text) });
          if (b.n === 1) for (const [name, re] of PRINT_ITEMS) if (re.test(unit)) alertItems.add(name);
        }
        text = joinUnits(split, new Set(drop.keys()));
      }
      const onLines = new Map();
      for (const lf of mine.filter((l) => l.line !== null)) {
        if (!onLines.has(lf.line)) onLines.set(lf.line, []);
        onLines.get(lf.line).push(lf);
      }
      for (const [li, lfs] of [...onLines.entries()].sort((a, c) => a[0] - c[0])) {
        withheld.push({ bullet: b.n, line: li, unit_text: b.lines[li], reasons: lfs.map((l) => l.reason), figures: lfs.map((l) => l.text) });
      }
      lines = lines.filter((_, i) => !onLines.has(i));
    }
    return { n: b.n, title: b.title.trim().replace(/\.+$/, ""), text, lines, withheld_note: mine.length ? WITHHELD_NOTE(mine.length) : null };
  });
  const alert = alertItems.size ? `Withheld from the prints: ${PRINT_ITEMS.map(([n]) => n).filter((n) => alertItems.has(n)).join(", ")}` : null;

  // --- Card -------------------------------------------------------------------------------------------
  const trText = typeof tr === "string" ? transcriptTexts.find((t) => t.url === tr) : null;
  const card = {
    format, stage, period_label: typeof ev.period_label === "string" ? ev.period_label : typeof summary.period === "string" ? summary.period : null,
    alert,
    bullets: cardBullets,
    links: {
      transcript: trText ? { url: trText.url, label: "Transcript", source: transcriptSource(trText) } : null,
      press_release: typeof pr === "string" ? { url: pr, label: "Press release" } : null,
    },
  };

  // --- Warnings ---------------------------------------------------------------------------------------
  const [wlo, whi] = F.words;
  if (stage === "full" ? totalWords < wlo || totalWords > whi : totalWords > whi) {
    W("words_total", null, stage === "full" ? `summary should be ${wlo}-${whi} words` : `first take should be at most ${whi} words`, String(totalWords));
  }
  for (const b of bullets) {
    if (pending.includes(b.n) && b.text === CALL_PENDING) continue;
    if (isForecast(b)) continue;
    const w = words(b.text);
    if (w < BULLET_WORDS[0] || w > BULLET_WORDS[1]) W("bullet_words", b.n, `bullet should be ${BULLET_WORDS.join("-")} words`, String(w));
  }
  for (const n of perTranscript) W("per_transcript", n, "a print rests on the transcript only", "");
  for (const n of differ) W("release_transcript_differ", n, "release and transcript differ on the same item; the release wins", "");
  // A comparison with revenue is the company's own when its figure rests on a quote fact whose quote states that
  // share ("Widget Systems was 61% of revenue"), attached to the same bullet or naming every item word of that quote
  // in the card's clause, and no computed fact covers the figure. One the summary computed, one with no figure, and
  // one whose figure only happens to equal a share stated for another item are warned.
  const companyStated = (b, li, s, at) => {
    const fig = cardFigures(s).find((x) => x.start <= at && at < x.end);
    if (!fig) return false;
    const acc = accOf.get(figKey(b.n, li, fig.start)) || [];
    if (acc.some((r) => r.src === "calc")) return false;
    const unit = li === null ? splitUnits(s).units.find((u) => fig.start >= u.start && fig.start < u.end) : null;
    const clause = new Set([...String(unit ? unit.text : s).toLowerCase().matchAll(/\p{L}{3,}/gu)].map((m) => m[0]));
    return acc.some((r) => {
      const share = shareIn(r);
      if (!share) return false;
      if (r.bullet === b.n) return true;
      const item = shareItemWords(share);
      return item.length > 0 && item.every((w) => clause.has(w));
    });
  };
  for (const b of bullets) {
    for (const [s, li] of [[b.text, null], ...b.lines.map((l, i) => [l, i])]) {
      if ([...s.matchAll(SIZING_ALL)].some((m) => !companyStated(b, li, s, m.index))) {
        W("sizing_comparison", b.n, "a sizing comparison against revenue", s);
        break;
      }
    }
  }
  const releaseTexts = claimTexts.filter((t) => t.kind === "release");
  // Decided by URL only (an SEC copy may come from EDGAR or the document store), so the result does not
  // depend on whether the caller passes each text's source.
  const irRelease = releaseTexts.some((t) => !isSecUrl(t.url));
  const linked = releaseTexts.find((t) => t.url === pr);
  if (irRelease && linked && isSecUrl(linked.url)) {
    W("press_release_not_ir", null, "the company's own release exists; the SEC copy was linked", String(pr));
  }

  // --- Verdicts and counts ----------------------------------------------------------------------------
  const verdicts = results.map((r) => {
    const v = { i: r.i, id: r.id, bullet: r.bullet, src: r.src, kind: r.kind, item: r.item, verdict: r.verdict ?? "error", accepted: r.accepted };
    if (r.quote !== undefined) v.quote = r.quote;
    if (r.from) v.from = r.from;
    v.text_id = r.text_id ?? null;
    v.start = r.start ?? null;
    v.end = r.end ?? null;
    v.E = r.E ?? null;
    v.per_transcript = Boolean(r.per_transcript);
    v.figures = coveredBy[r.i];
    return v;
  });
  const quotesWithheld = lineFailures.filter((l) => l.cls === "quote").length;
  const counts = {
    words: wordCount(card),
    figures_total: figuresTotal,
    figures_withheld: lineFailures.length - quotesWithheld,
    quotes_total: quotesTotal,
    quotes_withheld: quotesWithheld,
  };
  const flags = [...new Set(warnings.map((w) => w.class))];
  return result({ blocking, failures, warnings, verdicts, withheld, card, counts, flags });
}

// A fact's effective value as declared (before any check): the value a failing fact was meant to give.
function declaredE(f) {
  if (f.src === "calc" || f.kind === "date") return f.value;
  const k = (f.negate === true ? -1 : 1) * (f.scale ?? 1);
  return f.range === true ? f.value.map((v) => k * v) : k * f.value;
}

function validDate(v) {
  const m = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/.exec(v);
  if (!m) return false;
  if (m[2] === undefined) return true;
  const mo = Number(m[2]);
  if (mo < 1 || mo > 12) return false;
  if (m[3] === undefined) return true;
  const d = Number(m[3]);
  const dim = new Date(Date.UTC(Number(m[1]), mo, 0)).getUTCDate();
  return d >= 1 && d <= dim;
}

// A word of three or more letters outside the expression the value came from (a row label such as
// "Revenue" in "Revenue $ 16,040"); scale, currency and percent words do not count.
function labelWordOutside(C, x) {
  const a = x ? x.start : 0, b = x ? x.end : 0;
  for (const m of String(C).matchAll(/\p{L}{3,}/gu)) {
    const s = m.index, e = s + m[0].length;
    if (s < b && e > a) continue;
    if (NOT_LABEL.has(m[0].toLowerCase())) continue;
    return true;
  }
  return false;
}

// True when the stored text states the fact's multiple inside the matched span [hit.start, hit.end), read with
// MULT_CONTEXT characters on each side (so a range's bottom before the span, or "-ray" after it, counts).
function textStatesMultiple(body, hit, f) {
  if (typeof body !== "string") return false;
  const a = Math.max(0, hit.start - MULT_CONTEXT), b = Math.min(body.length, hit.end + MULT_CONTEXT);
  const t = foldText(body.slice(a, b));
  if (!t || !t.C) return false;
  return quoteMultiples(t.C).some((m) => statesMultiple(m, f) && a + t.map[m.start] >= hit.start && a + t.ends[m.end - 1] <= hit.end);
}

// Where an accepted quote fact states its value as a share of revenue (or sales): the percent followed by "of", at
// most four closed-list words ("our", "total", "third", "quarter", ...), then "revenue" or "sales" (a multiple may
// also take "the": "1.5x the quarter's revenue"), not then "growth" or the like. -> { C, start, end } or null.
function shareIn(r) {
  if (!r.accepted || r.src === "calc" || typeof r.quote !== "string" || typeof r.E !== "number") return null;
  const C = foldText(r.quote)?.C ?? "";
  const xs = r.kind === "pct" ? textExpressions(C).filter((e) => e.kind === "pct" && !e.range && Math.abs(e.value - r.E) <= 0.05 + 1e-9)
    : r.kind === "multiple" ? quoteMultiples(C).filter((m) => !m.range && sameNumber(m.value, r.E)) : [];
  const tail = r.kind === "pct" ? SHARE_TAIL_PCT : SHARE_TAIL_MULT;
  for (const x of xs) {
    const t = tail.exec(C.slice(x.end));
    if (t) return { C, start: x.start, end: x.end + t[0].length };
  }
  return null;
}

// The item a share-stating quote names: its words before the share (else after it), less SHARE_STOP and NOT_LABEL.
function shareItemWords(share) {
  const pick = (s) => [...s.matchAll(/\p{L}{3,}/gu)].map((m) => m[0]).filter((w) => !SHARE_STOP.has(w) && !NOT_LABEL.has(w));
  const before = pick(share.C.slice(0, share.start));
  return before.length ? before : pick(share.C.slice(share.end));
}

function transcriptSource(t) {
  const h = hostOfUrl(t.url);
  if (h === "stockanalysis.com" || h.endsWith(".stockanalysis.com")) return "Stock Analysis (data source: Quartr)";
  if (t.kind === "remarks") return "Company prepared remarks";
  return h || null;
}
