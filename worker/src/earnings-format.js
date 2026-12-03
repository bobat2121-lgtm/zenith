// Earnings summaries: the two card formats (switch EARNINGS; the verifier and its CLI use these).
//   FORMATS / limitsFor: bullet titles, counts and word budgets of the coverage and auxiliary formats;
//   wordCount: the words of a card or a summary (titles, texts and lines; the links line excluded);
//   foldQuotes / quotedSpans / splitUnits: quotes and clauses of one bullet line;
//   labelBans / titleBans / linkBans: wording a card never carries;
//   extraFigures: figures textExpressions does not read ("88.3M" shares, "12x");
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

// The limits a claim hands the routine.
export function limitsFor(format) {
  const f = FORMATS[format];
  if (!f) return null;
  return { words: [...f.words], bullets: [...f.bullets], bullet_words: [...BULLET_WORDS],
    quote_words_max: QUOTE_WORDS_MAX, forecast_quote_words_max: FORECAST_QUOTE_WORDS_MAX };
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

// --- Figures textExpressions does not read --------------------------------------------------------------
// "88.3M" (no currency mark) is a count times its scale; "12x" is a count (a multiple).
const EXTRA_SCALE = Object.freeze({ K: 1e3, M: 1e6, B: 1e9, T: 1e12, bn: 1e9, mn: 1e6 });
// Digit runs are bounded, so a long run of digits costs linear time, not quadratic.
const RE_SCALED = /((?:\d{1,3}(?:,\d{3}){1,6}|\d{1,15})(?:\.\d{1,15})?)\s?(K|M|B|T|bn|mn)\b/g;
const RE_MULTIPLE = /(\d{1,15}(?:\.\d{1,15})?)x\b/g;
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
    else if (!startOk(i)) continue;
    if (!RE_NUMBER_OK.test(m[1])) continue;
    if (RE_MARK_BEFORE.test(str.slice(Math.max(0, i - 4), i))) continue;
    const sg = signAt(i);
    const scale = EXTRA_SCALE[m[2]];
    const num = Number(m[1].split(",").join(""));
    const dot = m[1].indexOf(".");
    out.push({ kind: "count", value: sg.sign * num * scale, start: sg.at, end: i + m[0].length, decimals: dot < 0 ? 0 : m[1].length - dot - 1,
      printedScale: scale, extra: "scaled", text: str.slice(sg.at, i + m[0].length) });
  }
  for (const m of str.matchAll(RE_MULTIPLE)) {
    const i = m.index;
    if (!startOk(i)) continue;
    const dot = m[1].indexOf(".");
    out.push({ kind: "count", value: Number(m[1]), start: i, end: i + m[0].length, decimals: dot < 0 ? 0 : m[1].length - dot - 1,
      printedScale: 1, extra: "multiple", text: m[0] });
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
