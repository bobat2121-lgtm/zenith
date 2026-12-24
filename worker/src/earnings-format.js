// Earnings summaries: the two card formats (switch EARNINGS; the verifier and its CLI use these).
//   FORMATS / formatsOf / limitsFor: bullet titles, counts and word budgets of the coverage and auxiliary formats, for
//     the main Zenith's card and for the one a private copy may set (EARNINGS_CARD, earnings-settings.js);
//   wordCount: the words of a card or a summary (titles, texts and lines; the links line excluded);
//   foldQuotes / quotedSpans / splitUnits: quotes and clauses of one bullet line;
//   labelBans / titleBans / linkBans: wording a card never carries;
//   multiplesIn / extraFigures: multiples ("12x", "2-3x") and other figures textExpressions does not read ("88.3M" shares);
//   cardMarkdown: the card as markdown (the one rendering every surface starts from).
// Pure, no imports: loads in plain Node with no build step.

export const CALL_PENDING = "call pending";
export const BULLET_WORDS = Object.freeze([15, 30]);
export const BULLET_WORDS_HARD = 45;
export const TOTAL_WORDS_HARD_FACTOR = 1.15;
export const QUOTE_WORDS_MAX = 40;
// Character bounds (a 45-word text runs to a few hundred characters; these stop one huge token).
export const TITLE_CHARS_MAX = 80;
export const TEXT_CHARS_MAX = 1000;
export const LINE_CHARS_MAX = 400;
export const FORECAST_QUOTE_WORDS_MAX = 15;
export const SUMMARY_JSON_MAX = 200_000;
export const FORECAST_LINES = Object.freeze({ full: [3, 5], first_take: [1, 5] });
export const WITHHELD_NOTE = (n) => `${n} figure${n === 1 ? "" : "s"} withheld: failed source check`;

// Coverage: bullets 1-7 always, bullet 8 optional (its title is the writer's, 1-4 words).
// Auxiliary: bullets 1-4 fixed, bullet 5 titled with the chosen topic (1-3 words).
export const FORMATS = Object.freeze({
  coverage: Object.freeze({
    titles: Object.freeze(["Prints", "New", "Forecast", "Takeaways", "Easy to miss", "Highlights", "Balance sheet"]),
    bullets: Object.freeze([7, 8]),
    first_take_bullets: Object.freeze([7, 8]),
    words: Object.freeze([150, 220]),
    pending: Object.freeze([4, 5]),
    forecast: 3,
    extra_title_words: Object.freeze([1, 4]),
    prints_bullets: Object.freeze([1, 7]),
  }),
  aux: Object.freeze({
    titles: Object.freeze(["Prints", "New", "Takeaways", "Released"]),
    bullets: Object.freeze([5, 5]),
    first_take_bullets: Object.freeze([4, 5]),
    words: Object.freeze([100, 150]),
    pending: Object.freeze([3]),
    forecast: null,
    extra_title_words: Object.freeze([1, 3]),
    prints_bullets: Object.freeze([1]),
  }),
});

// The "seven_four" card: the same titles in the same order, always seven bullets for a covered company and four for
// another, with no bullet whose title the writer picks (extra_title_words null).
const SEVEN_FOUR = Object.freeze({
  coverage: Object.freeze({ ...FORMATS.coverage, bullets: Object.freeze([7, 7]), first_take_bullets: Object.freeze([7, 7]), extra_title_words: null }),
  aux: Object.freeze({ ...FORMATS.aux, bullets: Object.freeze([4, 4]), first_take_bullets: Object.freeze([4, 4]), words: Object.freeze([80, 120]),
    extra_title_words: null }),
});
export const formatsOf = (card) => (card === "seven_four" ? SEVEN_FOUR : FORMATS);

// The limits a claim hands the routine. The seven_four card's also hold its titles, its first take's bullet count and the
// bullets that say "call pending" in one, because the instructions its writer has do not carry them.
export function limitsFor(format, card = "owner") {
  const f = formatsOf(card)[format];
  if (!f) return null;
  return { words: [...f.words], bullets: [...f.bullets], bullet_words: [...BULLET_WORDS],
    quote_words_max: QUOTE_WORDS_MAX, forecast_quote_words_max: FORECAST_QUOTE_WORDS_MAX,
    ...(card === "seven_four" ? { titles: [...f.titles], first_take_bullets: [...f.first_take_bullets], pending: [...f.pending] } : {}) };
}

// --- Words --------------------------------------------------------------------------------------------
const WORDISH = /[\p{L}\p{N}]/u;
const countIn = (s) => String(s).split(/\s+/).filter((t) => WORDISH.test(t)).length;

// Tokens holding a letter or a digit. A string, an array of strings, or a card / summary (titles, texts
// and lines of its bullets; the links line is not part of it).
export function wordCount(x) {
  if (typeof x === "string") return countIn(x);
  if (Array.isArray(x)) return x.reduce((a, v) => a + wordCount(v), 0);
  if (!x || typeof x !== "object") return 0;
  if (Array.isArray(x.bullets)) return x.bullets.reduce((a, b) => a + wordCount(b), 0);
  let n = 0;
  if (typeof x.title === "string") n += countIn(x.title);
  if (typeof x.text === "string") n += countIn(x.text);
  if (Array.isArray(x.lines)) n += x.lines.reduce((a, l) => a + (typeof l === "string" ? countIn(l) : 0), 0);
  return n;
}

// --- Quotes and clauses -------------------------------------------------------------------------------
// Curly and angle quotes to plain ones, one UTF-16 unit for one (offsets stay valid).
export function foldQuotes(s) {
  return String(s ?? "").replace(/[\u201c\u201d\u201e\u201f\u2033\u00ab\u00bb]/g, '"').replace(/[\u2018\u2019\u201a\u201b\u2032]/g, "'");
}

// The quoted spans of a line (between paired '"' after folding): [{ start, end, text }] where start/end
// bound the inner text. An unpaired last quote opens no span.
export function quotedSpans(s) {
  const f = foldQuotes(s);
  const out = [];
  let open = -1;
  for (let i = 0; i < f.length; i++) {
    if (f[i] !== '"') continue;
    if (open < 0) { open = i; continue; }
    out.push({ start: open + 1, end: i, text: String(s).slice(open + 1, i) });
    open = -1;
  }
  return out;
}

export const quotesBalanced = (s) => (foldQuotes(s).match(/"/g) || []).length % 2 === 0;

// A period that ends an abbreviation ("adj.", "vs.", "approx.", "U.S.", "e.g.") ends no sentence.
const ABBREV = /(?:^|[\s(])(?:adj|vs|approx|incl|excl|est|avg|no|inc|corp|co|ltd|mr|ms|dr|st|jr|[a-z](?:\.[a-z])*)$/i;

// The clauses of a bullet text: split at "; " outside quotes; a text with no such split is split into
// sentences at ". " outside quotes (not after an abbreviation). -> { sep, units: [{ start, end, text }] }
// (offsets into s).
export function splitUnits(s) {
  const str = String(s ?? "");
  const f = foldQuotes(str);
  const cuts = (sep) => {
    const at = [];
    let inQ = false;
    for (let i = 0; i < f.length; i++) {
      if (f[i] === '"') inQ = !inQ;
      else if (!inQ && f.startsWith(sep, i) && !(sep === ". " && ABBREV.test(f.slice(Math.max(0, i - 12), i)))) at.push(i);
    }
    return at;
  };
  let sep = "; ";
  let at = cuts(sep);
  if (!at.length) { sep = ". "; at = cuts(sep); }
  const units = [];
  let a = 0;
  for (const c of at) {
    units.push({ start: a, end: sep === ". " ? c + 1 : c, text: str.slice(a, sep === ". " ? c + 1 : c) });
    a = c + sep.length;
  }
  units.push({ start: a, end: str.length, text: str.slice(a) });
  return { sep, units };
}

// The text left after removing some units (by index) of splitUnits(s).
export function joinUnits(split, drop) {
  const keep = split.units.filter((_, k) => !drop.has(k)).map((u) => u.text.trim()).filter(Boolean);
  if (!keep.length) return "";
  return split.sep === ". " ? keep.join(" ") : keep.join("; ");
}

// --- Bans ---------------------------------------------------------------------------------------------
const DASH = "[-\\u2010-\\u2015\\u2212\\s]";
const LABEL_BANS = Object.freeze([
  ["(PR)", /\(\s*PR\s*\)/i],
  ["(Call)", /\(\s*call\s*\)/i],
  ["(computed)", /\(\s*computed\s*\)/i],
  ["(calc)", /\(\s*calc\s*\)/i],
  ["(per transcript)", /\(\s*per\s+transcript\s*\)/i],
  ["like-for-like", new RegExp(`\\blike${DASH}+for${DASH}+like\\b`, "i")],
]);
// Source labels and methodology caveats: never in a card.
export const labelBans = (s) => LABEL_BANS.filter(([, re]) => re.test(String(s ?? ""))).map(([name]) => name);
// A bullet title has no brackets and never the word "Chosen".
export function titleBans(s) {
  const t = String(s ?? "");
  const out = [];
  if (/[[\]]/.test(t)) out.push("[ ]");
  if (/\bchosen\b/i.test(t)) out.push("Chosen");
  return out;
}
// Bullet texts and lines carry no URL and no markdown link (links live in the links line only).
export function linkBans(s) {
  const t = String(s ?? "");
  const out = [];
  if (/\bhttps?\b|\bwww\./i.test(t)) out.push("url");
  if (/\]\s*\(/.test(t)) out.push("markdown link");
  return out;
}

export const capitalise = (s) => { const t = String(s ?? "").trim(); return t ? t[0].toUpperCase() + t.slice(1) : t; };

// --- Multiples ------------------------------------------------------------------------------------------
// A multiple is a number followed by "x" ("X", or the sign U+00D7), by the word "times" or by "-fold": "12x",
// "1,000x", "2.5 times", "12-fold". A range ("2-3x", "2x-3x", "2 to 3x", "2- to 3-fold", "between 2 and 3x") is one
// multiple { range: true, lo, hi }, so its top is never read as a point. A range whose bottom is glued to a letter or
// digit ("Q2-3x") is { range: true, lo: NaN }: it matches no fact.
// strict (a quote, folded): "10x 12", "24x 7" and "12x-ray" state no multiple. The card side reads them (and "12 x")
// as multiples, so such a card figure needs a multiple fact, which no quote gives: it fails closed.
// Digit runs and thousands groups are bounded (at most 6 groups, as in RE_SCALED below), so a long run of digits or
// of ",000" groups costs linear time, not quadratic. A number past those bounds (or with a broken group: "1,0000x")
// is read from where the reader could start, just after a digit or a digit and comma: that is a multiple with no
// value, spanning the whole number, so a card figure fails closed (it matches no fact) instead of passing unread.
const MULT_NUM = String.raw`(?:\d{1,3}(?:,\d{3}){1,6}|\d{1,15})(?:\.\d{1,15})?`;
const MULT_TAIL = String.raw`(?:[x\u00d7]|\s?times\b|-fold\b)`;
const MULT_DASH = String.raw`[-\u2010-\u2015\u2212]`;
const MULT_HEAD = String.raw`(?:(between\s)(${MULT_NUM})${MULT_TAIL}?\sand\s|(${MULT_NUM})${MULT_TAIL}?\s?(?:${MULT_DASH}\s?to|${MULT_DASH}|to)\s?)`;
const RE_MULT_STRICT = new RegExp(String.raw`${MULT_HEAD}?(${MULT_NUM})${MULT_TAIL}(?![\p{L}\p{N}]|\s?\d|${MULT_DASH}\p{L})`, "dgiu");
const RE_MULT_CARD = new RegExp(String.raw`${MULT_HEAD}?(${MULT_NUM})(?:${MULT_TAIL}|\s[x\u00d7](?=[\s,.;:)]|$))(?![\p{L}\p{N}])`, "dgiu");
// The bottom of a range just before a number the head above did not take.
const RE_RANGE_BEFORE = new RegExp(String.raw`\d${MULT_TAIL}?\s?(?:${MULT_DASH}\s?to|${MULT_DASH}|to)\s?$`, "iu");
// True when the number read at i runs on to the left (a digit, or a digit and a comma, just before it): the bounded
// readers could not take it whole. numberStart: where that number starts (its run of digits, commas and points).
// A read ends on a letter (x, times, -fold, a scale), so the runs scanned are disjoint: linear time in all.
const isDigit = (c) => c !== undefined && c >= "0" && c <= "9";
const runsOnLeft = (str, i) => i > 0 && (isDigit(str[i - 1]) || (str[i - 1] === "," && isDigit(str[i - 2])));
function numberStart(str, i) {
  let k = i;
  while (k > 0 && (isDigit(str[k - 1]) || str[k - 1] === "," || str[k - 1] === ".")) k--;
  while (k < i && !isDigit(str[k])) k++;
  return k;
}

// The multiples of a string: [{ start, end, text, range, value, lo, hi, decimals }] (value: the point, or lo).
export function multiplesIn(s, { strict = false } = {}) {
  const str = String(s ?? "");
  const out = [];
  const num = (t) => Number(t.split(",").join(""));
  const decimalsOf = (t) => { const d = t.indexOf("."); return d < 0 ? 0 : t.length - d - 1; };
  for (const m of str.matchAll(strict ? RE_MULT_STRICT : RE_MULT_CARD)) {
    const i = m.index;
    const end = i + m[0].length;
    const hiAt = m.indices[4][0];
    const loText = m[2] ?? m[3];
    const glued = i > 0 && /[\p{L}\p{N}.,]/u.test(str[i - 1]);
    const hi = num(m[4]);
    const decimals = decimalsOf(m[4]);
    if (loText === undefined) {
      if (runsOnLeft(str, i)) {
        // Over 15 digits or 6 thousands groups ("1" + ",000" x 7 + "x"): a multiple with no value over the whole number.
        const from = numberStart(str, i);
        out.push({ start: from, end, text: str.slice(from, end), range: false, value: NaN, decimals });
        continue;
      }
      if (glued) continue; // "a12x", "FY27x": no multiple
      if (RE_RANGE_BEFORE.test(str.slice(Math.max(0, hiAt - 40), hiAt))) {
        out.push({ start: hiAt, end, text: str.slice(hiAt, end), range: true, value: NaN, lo: NaN, hi, decimals });
      } else out.push({ start: i, end, text: m[0], range: false, value: hi, decimals });
    } else if (glued) {
      out.push({ start: hiAt, end, text: str.slice(hiAt, end), range: true, value: NaN, lo: NaN, hi, decimals });
    } else {
      const lo = num(loText);
      out.push({ start: i, end, text: m[0], range: true, value: lo, lo, hi, decimals });
    }
  }
  return out;
}

// --- Figures textExpressions does not read --------------------------------------------------------------
// "88.3M" (no currency mark) is a count times its scale; "12x" (any multiple above) is a count marked as a multiple.
const EXTRA_SCALE = Object.freeze({ K: 1e3, M: 1e6, B: 1e9, T: 1e12, bn: 1e9, mn: 1e6 });
const RE_SCALED = /((?:\d{1,3}(?:,\d{3}){1,6}|\d{1,15})(?:\.\d{1,15})?)\s?(K|M|B|T|bn|mn)\b/g;
const RE_NUMBER_OK = /^(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/;
const RE_MARK_BEFORE = /(?:[$\u20ac\u00a3\u00a5]|\b(?:usd|eur|gbp|jpy|cny|chf|cad|aud))\s?$/i;

export function extraFigures(s) {
  const str = String(s ?? "");
  const out = [];
  const startOk = (i) => i === 0 || !/[\p{L}\p{N}.,]/u.test(str[i - 1]);
  const signAt = (i) => {
    const c = str[i - 1];
    if ((c === "-" || c === "+" || c === "\u2212") && (i - 1 === 0 || /[\s(]/.test(str[i - 2]))) return { sign: c === "+" ? 1 : -1, at: i - 1 };
    return { sign: 1, at: i };
  };
  for (const m of str.matchAll(RE_SCALED)) {
    const i = m.index;
    if (/[-+\u2212]/.test(str[i - 1] || "")) { if (signAt(i).at === i) continue; }
    else if (!startOk(i)) {
      // Over 15 digits or 6 thousands groups ("1" + ",000" x 7 + "M"): a count with no value over the whole number,
      // so the card figure fails closed. A currency mark before it leaves it to textExpressions, as below.
      if (runsOnLeft(str, i)) {
        const from = numberStart(str, i), to = i + m[0].length;
        if (!RE_MARK_BEFORE.test(str.slice(Math.max(0, from - 4), from))) {
          out.push({ kind: "count", value: NaN, start: from, end: to, decimals: 0, printedScale: EXTRA_SCALE[m[2]], extra: "scaled", text: str.slice(from, to) });
        }
      }
      continue;
    }
    if (!RE_NUMBER_OK.test(m[1])) continue;
    if (RE_MARK_BEFORE.test(str.slice(Math.max(0, i - 4), i))) continue;
    const sg = signAt(i);
    const scale = EXTRA_SCALE[m[2]];
    const num = Number(m[1].split(",").join(""));
    const dot = m[1].indexOf(".");
    out.push({ kind: "count", value: sg.sign * num * scale, start: sg.at, end: i + m[0].length, decimals: dot < 0 ? 0 : m[1].length - dot - 1,
      printedScale: scale, extra: "scaled", text: str.slice(sg.at, i + m[0].length) });
  }
  for (const x of multiplesIn(str)) {
    const fig = { kind: "count", value: x.value, start: x.start, end: x.end, decimals: x.decimals, printedScale: 1, extra: "multiple", text: x.text };
    if (x.range) Object.assign(fig, { range: true, lo: x.lo, hi: x.hi });
    out.push(fig);
  }
  return out.sort((a, b) => a.start - b.start);
}

// --- Rendering ----------------------------------------------------------------------------------------
const mdUrl = (u) => String(u ?? "").replace(/[()\s<>]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`);

// One bullet: "N. **Title.** text"; a text that is one bracketed note (a title note, "(no formal guidance)")
// renders "N. **Title** (note)." with one closing period, while a text that only opens with a bracket
// ("(a) ... (b) ...") keeps the titled form; an empty text renders "N. **Title.**". A withheld note follows in italics.
const TITLE_NOTE = /^\([^()]*\)\.?$/;
export function bulletMarkdown(b) {
  const title = String(b?.title ?? "").trim().replace(/\.+$/, "");
  const text = String(b?.text ?? "").trim();
  let line;
  if (!text) line = `${b.n}. **${title}.**`;
  else if (TITLE_NOTE.test(text)) line = `${b.n}. **${title}** ${text.endsWith(".") ? text : `${text}.`}`;
  else line = `${b.n}. **${title}.** ${text}`;
  if (b?.withheld_note) line += ` _${b.withheld_note}_`;
  const lines = Array.isArray(b?.lines) ? b.lines.map((l) => `   - ${l}`) : [];
  return [line, ...lines].join("\n");
}

// The links line: "[Transcript](url) | [Press release](url)"; with no transcript link,
// "Transcript: pending" or, for an event whose transcript never appeared, "Transcript: none found in 48 h".
export function linksMarkdown(links, { transcriptState = null } = {}) {
  const t = links?.transcript;
  const p = links?.press_release;
  const missing = transcriptState === "missing" || transcriptState === "transcript_missing";
  const left = t && t.url ? `[${t.label || "Transcript"}](${mdUrl(t.url)})` : missing ? "Transcript: none found in 48 h" : "Transcript: pending";
  const right = p && p.url ? `[${p.label || "Press release"}](${mdUrl(p.url)})` : "Press release: none";
  return `${left} | ${right}`;
}

// The whole card: the alert line first when set, the bullets, a blank line, the links line.
export function cardMarkdown(card, { transcriptState = null } = {}) {
  const out = [];
  if (card?.alert) out.push(`**${card.alert}**`, "");
  for (const b of Array.isArray(card?.bullets) ? card.bullets : []) out.push(bulletMarkdown(b));
  out.push("", linksMarkdown(card?.links, { transcriptState }));
  return out.join("\n");
}
