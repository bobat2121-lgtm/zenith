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
// that the headline does not hold. It may not open with a past verb.
import { figuresOf, printedFigures, missingFigure, repeatedFigure, relativeDate, holds, daysOf } from "./line-figures.js";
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
  : f.bound ? `the bound on ${f.raw.trim()} cannot be checked: write the figure itself, or "about" it`
  : f.about ? `${f.raw.trim()} is not in the printed sources, and no sum or share of two figures that the headline, the SIZE line or your line gives comes to it: name the figure it is worked out from`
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
  const twice = watch ? repeatedDate(s, String(watch), found, itemDay(printed)) : null;
  return twice ? `your dated line already gives ${twice.raw.trim()}: leave the date out of the line, or send no dated line` : null;
}

// --- The dated line ---------------------------------------------------------------------------------------------------
// The dates of a text; "by year-end" and "next quarter" as the days they stand for on the item's day.
const datesOf = (s, day) => figuresOf(s).map((f) => relativeDate(f, day)).filter((f) => f.kind === "date" || f.kind === "year" || f.kind === "period");
const itemDay = (printed) => (printed.dates || []).map((d) => String(d).slice(0, 10)).sort().pop() ?? "";
// A month, a quarter or a year that has begun counts as coming ("Vote in December 2026") unless the dated line reads as
// past ("Signed in December 2026", "Sales fell in late 2026") and has no word that puts the date ahead.
const TIME = "(?:the |about |around )?(?:(?:early|mid|late|end|year|spring|summer|fall|autumn|winter|next|this|then|jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)(?![a-z])|[qh][1-4]|\\d{1,2}(?:st|nd|rd|th)? [a-z]|20\\d\\d)";
const AHEAD_RE = new RegExp(`\\bby ${TIME}|\\b(?:before|until|till|later|due(?! to (?:an?|the|its|their) )|(?<!than )expected|planned|scheduled|slated|targeted|will|to be|rest of|starts?|begins?|opens?|closes?|ends?|expires?)\\b|\\b(?:set|delayed|moved|postponed|pushed|extended|adjourned) (?:for|to|until)\\b`, "i");
const PAST = "was|were|had|did|fell|rose|grew|sold|bought|won|lost|made|began|took|went|came|gave|got|met|paid|built|sent|led|broke|ran|became|saw|drew";
const PAST_RE = new RegExp(`\\b(?:${PAST}|hit|ago|since)\\b|\\b(?!(?:need|speed|feed|seed|shed|embed|proceed|exceed)\\b)[a-z]{2,}ed(?: [a-z]+ly)?(?=$|[.,;]| (?:in|on|at|an?|its|from|for|to|with|during|over|up|off|out|by|${TIME}))`, "i");
// "LED" is a lamp, not "led".
const readsPast = (s) => (PAST_RE.test(s.replace(/\bLED\b/g, "")) || EITHER_RE.test(opening(s))) && !AHEAD_RE.test(s);
// A dated line that opens with a past verb ("Raised $5M in December 2026") tells what is done, whatever its date.
//   NOT_VERB  open a line as an adjective or a plan ("Expected in", "Limited sale"): no verb unless "the", "a", "its" follows
//   EITHER    may be both ("Delayed trial starts", "Cut jobs"): the same, and past in a time that has begun with no word ahead
//   SAME      past and present written alike ("Set for", "Cut 40 jobs"): a verb with a figure after it too
const NOT_VERB = "expected|planned|scheduled|slated|targeted|estimated|projected|anticipated|proposed|combined|limited|unmanned|uncrewed|crewed|unnamed|united|allied|applied|advanced|automated|integrated|audited|consolidated|unsecured|detailed|required|hundred|infrared|(?!agreed|freed|guaranteed)[a-z]*eed";
const EITHER = "revised|amended|updated|restated|renewed|delayed|postponed|extended|adjourned|rescheduled|moved|pushed|reduced|increased|expanded|merged|continued|registered|accelerated|upgraded|improved";
const SAME = "cut|set|put|hit|shut|split|beat|quit|let|reset|cost|cast|recast|broadcast|offset|outbid|undercut|upset|burst|spread|bet|rid|hurt|bid", END = "(?![\\p{L}\\p{N}'’-])", EARLIER = "(?:(?:already|also|just|recently|successfully|officially|formally|finally|jointly) )?(?:co-)?";
const OPENS_PAST_RE = new RegExp(`^${EARLIER}(?:(?:${PAST}|held|upheld|kept|left|chose|wrote|flew|struck|found|brought|caught|told|said|heard|fought|spun|swung|slid|sank|spent|lent|threw|drove|stood|withdrew|withheld|laid|rebuilt|resold|sought|dealt|shrank|undertook|underwent|overtook|overcame|oversaw|froze|repaid|prepaid|overpaid|rode|rang|shook|stole|swore|swept|taught|thought|meant|tore|woke|wore|wove|knew|blew|hid|hung|dug|fled|slept|forgot|forgave|forbade|foresaw|forwent|mistook|misled|outgrew|outsold|outspent|outran|overran|oversold|undersold|underwrote|unwound|understood|withstood|rewrote|retook|remade|redid|undid|reran|resent)${END}`
  + `|(?:combined|consolidated|integrated)(?= (?:two|three|four|five|six|seven|eight|nine|ten) )|(?!(?:${NOT_VERB}|${EITHER})${END})[a-z]{2,}ed${END}|(?:[a-z]{2,}ed|${SAME})(?= (?:the|an?|its|their|his|her|all|both|another) )|(?:${SAME})(?= [$€£¥]?\\d[\\d.,]*(?![\\d.,-])))`, "u");
const EITHER_RE = new RegExp(`^${EARLIER}(?:${EITHER}|${SAME.replace("|bid", "")})${END}`, "u");
// "Co-developed drone ships in", "Finally approved rule takes effect in": there the past verb only describes the thing.
const DESCRIBES_RE = /^(?:co-|(?:already|also|just|[a-z]+ly) )/;
const COMES_RE = /^ (?:(?!(?:the|an?|its|their|his|her|all|both|another|that|which|who|and|to|for|of|in|on|at|with|by|from)\b)[a-z-]+ ){1,3}(?:ships?|opens?|reopens?|starts?|begins?|closes?|ends?|expires?|flies|fly|launch(?:es)?|arrives?|enters?|takes? effect|goes? live|due)(?= )/;
// The line from its first letter, in small letters. "LED lamps" and "BID vote" open with a name.
const opening = (s) => { const t = s.replace(/^[^\p{L}\p{N}]+/u, ""); return /^\p{Lu}{2,4}(?!\p{L})/u.test(t) ? "" : t.toLowerCase(); };
// "11/12/2026" can be two days: both must be to come.
const isComing = (f, past, day, found) => !f.names && daysOf(f, found)[f.alt ? "every" : "some"](([first, last]) => last > day && (first > day || !past));
function notComing(f, past, day, found) {
  const why = `${f.raw.trim()} is not still to come: the item is from ${day}`;
  if (!daysOf(f, found).some(([, last]) => last > day)) return why;
  if (f.names) return `${f.raw.trim()} names a figure there, not a day on which something happens`;
  return why + (f.alt ? "; it can be read as two days, so write the month as a word" : past ? "; if it is, say so (\"due\", \"expected\", \"to be\")" : "");
}

// The optional dated line under a line: short, with a date that is still to come on the item's day, in the printed
// sources and not in the headline. A past quarter or year may stand beside that date ("Q3 2026 results on Nov. 5").
export function checkWatch({ watch, printed }) {
  const s = String(watch ?? "");
  const bad = shape(s, WATCH_MAX, "the dated line");
  if (bad) return bad;
  const day = itemDay(printed), dated = datesOf(s, day);
  if (!dated.length) return "the dated line needs a date";
  const found = printedFigures(printed);
  const same = (f, p) => holds(f, p) || (/^(?:date|year|period)$/.test(p.kind) && daysOf(p, found).some(([a, b]) => daysOf(f, found).some(([c, d]) => a === c && b === d)));
  const missing = missingFigure(s, found) ?? dated.find((f) => f.rel && !found.all.some((p) => same(f, p)));
  if (missing) return missing.bad || missing.bound ? NO_FIGURE(missing) : `${missing.raw.trim()} is not in the printed sources`;
  const past = readsPast(s), coming = dated.filter((f) => isComing(f, past, day, found)), gone = dated.find((f) => !coming.includes(f) && (f.kind === "date" || !coming.length));
  if (gone) return notComing(gone, past, day, found);
  const open = opening(s), verb = OPENS_PAST_RE.exec(open)?.[0];
  // Only when every date is wholly ahead: "Officially launched drone ships in December 2026" may be past.
  const describes = verb && DESCRIBES_RE.test(verb) && COMES_RE.test(open.slice(verb.length)) && coming.every((f) => daysOf(f, found).every(([first]) => first > day));
  if (verb && !describes) return `the dated line opens with a past verb ("${verb}"): write what is still to come, or send no dated line`;
  // "Q4 results on February 18, 2027": the day is the date, the quarter a name.
  const next = coming.some((f) => f.kind === "date") ? coming.filter((f) => f.kind === "date") : coming;
  // The headline's own date, or one inside the month, quarter or year named here.
  const inside = (f, h) => daysOf(f, found).some(([a, b]) => daysOf(h, found).some(([c, d]) => a <= c && d <= b));
  const again = next.find((f) => found.head.some((h) => !h.names && (holds(f, h) || (/^(?:date|year|period)$/.test(h.kind) && inside(f, h)))));
  return again ? `the headline already gives the date ${again.raw.trim()}` : null;
}

// The date of a line that its dated line gives too, or null: the same days in another spelling, or a day and its month.
function repeatedDate(line, watch, found, day) {
  const theirs = datesOf(watch, day).filter((f) => !f.names).flatMap((f) => daysOf(f, found));
  const within = ([a, b], [c, d]) => a >= c && b <= d && Date.parse(d) - Date.parse(c) <= 31 * 86_400_000;
  return datesOf(line, day).find((f) => !f.names && daysOf(f, found).some((x) => theirs.some((y) => (x[0] === y[0] && x[1] === y[1]) || within(x, y) || within(y, x)))) ?? null;
}
