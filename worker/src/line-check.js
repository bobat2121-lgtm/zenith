// The deterministic check of a card's line (card-lines.js): no model, no import of data. checkLine() gives null when the
// line may be stored, else a short reason for the writer.
//   shape     one line, at most LINE_MAX characters, no URL, no bracketed source tag, at most one "not given" clause, and
//             none when the text on file is missing or stops short
//   repeats   no figure of the headline comes back (within 1%; a year only when it is the same year), no three key words
//             of it in a row and at most OVERLAP_MAX of the line's key words in it, names aside. The company's own names
//             never count
//   figures   every figure is in the printed sources, whatever their number style, or is marked "about" and is one sum,
//             difference or share of two printed figures (line-figures.js)
import { figuresOf, printedFigures, missingFigure, repeatedFigure, holds } from "./line-figures.js";
import { URL_RE, CONTROL_RE } from "./lib.js";

export const LINE_MAX = 200;
export const WATCH_MAX = 70;
export const OVERLAP_MAX = 0.4;
const OVERLAP_MIN_WORDS = 3;

// --- Words ------------------------------------------------------------------------------------------------------------
const SMALL = new Set(("a an the and or but nor of in on at to for from by with without as is are was were be been being it its this that these those than then "
  + "he she his her their they them who which whose what when where will would can could may might must shall should has have had do does did not no "
  + "up out off over under after before about into per via more most less least new now still also only all any each both other such own same yet so if while during between "
  + "million billion thousand trillion percent year month week day hour quarter usd eur gbp dollar euro share said says inc corp ltd llc plc co company").split(" "));
const stem = (w) => {
  const s = w.replace(/['’]s$/, "").replace(/ies$/, "y").replace(/(?:ing|ed|es|s|ly|ment|ments|ion|ions|er|ers)$/, "");
  return s.length >= 3 ? s.replace(/([^aeiou])\1$/, "$1").replace(/e$/, "") : w;
};
// The key words of a text in order: { stem, name (written with a capital) }.
function keyWords(s, own) {
  const out = [];
  for (const m of String(s).normalize("NFC").matchAll(/[\p{L}][\p{L}\p{N}'’.&-]*/gu)) for (const w of m[0].split("-")) {
    const low = w.toLowerCase().replace(/[.’']+$/, "");
    if (low.length < 2 || SMALL.has(low) || own.has(low) || MONTH_RE.test(low)) continue;
    const st = stem(low);
    if (!SMALL.has(st)) out.push({ stem: st, name: /^\p{Lu}/u.test(w) });
  }
  return out;
}
const MONTH_RE = /^(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec|january|february|march|april|june|july|august|september|october|november|december)$/;

// "Not given", "no value stated". Not a fact of the news: "no price cap", "no term debt", "has not provided the $6M".
const SILENT_RE = new RegExp(["\\b(?:not|never|isn't|aren't|wasn't)\\s+(?:\\w+\\s+)?(?:named|stated|disclosed|specified|reported|said|published|quantified|(?:given|provided)(?!\\s+(?:the|its|their|an?|any|it|them|him|her|[$€£\\d])))(?!\\w)",
  "\\b(?:undisclosed|unnamed|unspecified|unstated)\\b", "\\bno\\b[^.;,]*\\b(?:given|named|stated|disclosed|specified)\\b",
  "\\bno\\s+(?:\\w+\\s+)?(?:value|terms?|price|amount|size|buyer|dates?|timeline|figures?|details?)\\b(?!\\s+(?:caps?|limits?|floor|debt|loans?|sheet|increases?|rises?|cuts?|changes?|range)\\b)"].join("|"), "i");
const silentClauses = (s) => s.split(/[.;,:]\s|\s(?:and|but)\s/).filter((c) => SILENT_RE.test(c)).length;
const ANSWER_RE = /\bno text on file\b|\bnothing (?:more|else|new) in the (?:text|release|filing|page)\b/i;
const TAG_RE = /[([](?:company sheet|earlier filing|same story|size|text|source|sheet|headline)[^)\]]{0,20}[)\]]/i;

// --- The check --------------------------------------------------------------------------------------------------------
function shape(s, max, what) {
  if (/[\r\n\u0085\u2028\u2029]/.test(s) || CONTROL_RE.test(s)) return `${what} must be one line, with no line break or control character`;
  if (URL_RE.test(s)) return `${what} must not hold a URL`;
  return s.length > max ? `${what} is ${s.length} characters; the most is ${max}` : null;
}

const NO_FIGURE = (f) => (f.about || f.bound ? `${f.raw.trim()} is not in the printed sources, and no sum or share of two figures that the headline, the SIZE line or your line gives comes to it: name the figure it is worked out from`
  : `${f.raw.trim()} is not in the printed sources; if it is a sum or share of two printed figures, mark it "about"`);
// Whether a line needs the size line for one of its figures.
export const usesSize = (line, printed) => missingFigure(line, printedFigures({ ...printed, size: "" })) !== null;

// names: the company's own names and ticker. cut: the text on file is missing or stops short.
export function checkLine({ line, printed, names = [], cut = false }) {
  const s = String(line ?? "");
  const bad = shape(s, LINE_MAX, "the line");
  if (bad) return bad;
  if (TAG_RE.test(s)) return "no source tag in brackets: the source is stored beside the line";
  if (ANSWER_RE.test(s)) return "send that answer alone, in its exact words, or a line without it";
  const silent = silentClauses(s);
  if (silent > 1) return "more than one \"not given\" clause; keep one, last";
  if (silent && cut) return "it says something is not given, but the text on file is missing or stops short";
  const headline = String(printed.headline ?? "");
  const found = printedFigures(printed), again = repeatedFigure(s, headline, found);
  if (again) return `the headline already gives ${again.raw.trim()}`;
  const own = new Set(names.flatMap((n) => String(n).toLowerCase().split(/[^\p{L}\p{N}&]+/u)).filter(Boolean));
  const words = keyWords(s, own), head = keyWords(headline, own);
  for (let i = 0; i + 2 < words.length; i++) for (let j = 0; j + 2 < head.length; j++) {
    if ([0, 1, 2].every((k) => words[i + k].stem === head[j + k].stem) && ![0, 1, 2].every((k) => words[i + k].name && head[j + k].name)) {
      return `it repeats the headline's words "${[0, 1, 2].map((k) => words[i + k].stem).join(" ")}"`;
    }
  }
  // A name in both (a partner, a place) is no repeat, so it counts on neither side.
  const headName = new Set(head.filter((w) => w.name).map((w) => w.stem));
  const inHead = new Set(head.map((w) => w.stem)), distinct = [...new Set(words.filter((w) => !(w.name && headName.has(w.stem))).map((w) => w.stem))];
  const shared = distinct.filter((w) => inHead.has(w)).length;
  if (shared >= OVERLAP_MIN_WORDS && shared > OVERLAP_MAX * distinct.length) return "most of it is already in the headline: start where the headline stops";
  const missing = missingFigure(s, found);
  return missing ? NO_FIGURE(missing) : null;
}

// The optional next step: short, dated, its date in the printed sources and not in the headline.
export function checkWatch({ watch, printed }) {
  const s = String(watch ?? "");
  const bad = shape(s, WATCH_MAX, "watch");
  if (bad) return bad;
  const dated = figuresOf(s).filter((f) => f.kind === "date" || f.kind === "year" || f.kind === "period");
  if (!dated.length) return "watch needs a date";
  const found = printedFigures(printed);
  if (dated.some((f) => found.head.some((h) => holds(f, h)))) return "the headline already gives the date";
  const missing = missingFigure(s, found);
  return missing ? `${missing.raw.trim()} is not in the printed sources` : null;
}
