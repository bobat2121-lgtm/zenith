// The deterministic check of a card's line (card-lines.js): no model, no import of data. checkLine() gives null when the
// line may be stored, else a short reason for the writer.
//   shape     one line, at most LINE_MAX characters, no URL, no bracketed source tag, at most one "not given" clause, and
//             none when the text on file is missing or stops short
//   repeats   no figure of the headline comes back (within 1%; a year only when it is the same year), no three key words
//             of it in a row and at most OVERLAP_MAX of the line's key words in it, names aside. The company's own names
//             never count
//   figures   every figure is in the printed sources, whatever their number style, or is marked "about" and is one sum,
//             difference or share of two printed figures (line-figures.js)
//   dates     no date of its own dated line, in whatever spelling
// checkWatch() does the same for the dated line under it: every date in the printed sources, and one of them still to come
// that the headline does not hold.
import { figuresOf, printedFigures, missingFigure, repeatedFigure, holds, daysOf } from "./line-figures.js";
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

const NO_FIGURE = (f) => (f.bad ? `${f.raw.trim()} is no day of the calendar`
  : f.loose ? `"${f.bound === "least" ? "more" : "less"} than ${f.raw.trim()}" is true of no printed figure of that kind, nor of a sum or share of two figures that the headline, the SIZE line or your line gives: turn the bound round if it points the wrong way, name the figure it is worked out from, or write the figure itself`
  : f.about || f.bound ? `${f.raw.trim()} is not in the printed sources, and no sum or share of two figures that the headline, the SIZE line or your line gives comes to it: name the figure it is worked out from`
  : `${f.raw.trim()} is not in the printed sources; if it is a sum or share of two printed figures, mark it "about"`);
// Whether a line needs the size line for one of its figures.
export const usesSize = (line, printed) => missingFigure(line, printedFigures({ ...printed, size: "" })) !== null;

// names: the company's own names and ticker. cut: the text on file is missing or stops short. watch: the accepted dated line.
export function checkLine({ line, printed, names = [], cut = false, watch = null }) {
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
  if (missing) return NO_FIGURE(missing);
  const twice = watch ? repeatedDate(s, String(watch), found) : null;
  return twice ? `your dated line already gives ${twice.raw.trim()}: leave the date out of the line, or send no dated line` : null;
}

// --- The dated line ---------------------------------------------------------------------------------------------------
const datesOf = (s) => figuresOf(s).filter((f) => f.kind === "date" || f.kind === "year" || f.kind === "period");
const itemDay = (printed) => (printed.dates || []).map((d) => String(d).slice(0, 10)).sort().pop() ?? "";
// Words that put a month, a quarter or a year which has begun ahead of the item: "due in December", "by late 2026".
const AHEAD_RE = /\b(?:by|before|until|till|through|later?|due|expected|planned|scheduled|target(?:ed)?|will|rest of|starts?|begins?|opens?|closes?|ends?|expires?)\b/i;
const isComing = (f, s, day, found) => daysOf(f, found).some(([first, last]) => last > day && (first > day || AHEAD_RE.test(s)));

// The optional dated line under a line: short, with a date that is still to come on the item's day, in the printed
// sources and not in the headline. A past quarter or year may stand beside that date ("Q3 2026 results on Nov. 5").
export function checkWatch({ watch, printed }) {
  const s = String(watch ?? "");
  const bad = shape(s, WATCH_MAX, "the dated line");
  if (bad) return bad;
  const dated = datesOf(s);
  if (!dated.length) return "the dated line needs a date";
  const found = printedFigures(printed), day = itemDay(printed);
  const missing = missingFigure(s, found);
  if (missing) return missing.bad ? NO_FIGURE(missing) : `${missing.raw.trim()} is not in the printed sources`;
  const coming = dated.filter((f) => isComing(f, s, day, found)), past = dated.find((f) => !coming.includes(f) && (f.kind === "date" || !coming.length));
  if (past) return `${past.raw.trim()} is not still to come: the item is from ${day}`;
  // "Q4 results on February 18, 2027": the day is the date, the quarter a name.
  const next = coming.some((f) => f.kind === "date") ? coming.filter((f) => f.kind === "date") : coming;
  // The headline's own date, or one inside the month, quarter or year named here.
  const inside = (f, h) => daysOf(f, found).some(([a, b]) => daysOf(h, found).some(([c, d]) => a <= c && d <= b));
  const again = next.find((f) => found.head.some((h) => !h.label && (holds(f, h) || (/^(?:date|year|period)$/.test(h.kind) && inside(f, h)))));
  return again ? `the headline already gives the date ${again.raw.trim()}` : null;
}

// The date of a line that its dated line gives too, or null: the same days in another spelling, or a day and its month.
function repeatedDate(line, watch, found) {
  const theirs = datesOf(watch).flatMap((f) => daysOf(f, found));
  const within = ([a, b], [c, d]) => a >= c && b <= d && Date.parse(d) - Date.parse(c) <= 31 * 86_400_000;
  return datesOf(line).find((f) => !f.label && daysOf(f, found).some((x) => theirs.some((y) => (x[0] === y[0] && x[1] === y[1]) || within(x, y) || within(y, x)))) ?? null;
}
