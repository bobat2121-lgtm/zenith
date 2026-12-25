// The figures of a card's line and of its printed sources, for the check of a line (line-check.js). Pure.
//   figuresOf(s)          the figures of a text: money, percents, counts, lengths of time, dates, months, quarters, years
//   printedFigures(...)   those of everything a claim printed for an item, in whatever number style or language
//   missingFigure(...)    the first figure of a line that is neither printed nor worked out from printed ones
//   daysOf(...)           the days a date, a month, a quarter or a year stands for
// The number scanner is the grade checks' own (grade-figures.js textExpressions); plain() first writes 9.9M, 1.234,5,
// "5 Mrd.", "two thirds" and "12月24日" the way that scanner reads.
import { textExpressions } from "./grade-figures.js";
import { foldText } from "./quote-match.js";

const DAY_MS = 86_400_000;
const NEAR_CHARS = 200;          // two figures of the text this close are about the same thing
const YEAR_REACH = 200 * DAY_MS; // "March 15" printed without a year is the March 15 nearest to the day the item was printed
const ROUND_MOST = 0.05;         // a rounded figure is at most this far from the printed one, whatever its last digit;
const ABOUT_MOST = 0.1;          // with "about"
const DERIVED_MOST = 0.15;       // a share worked out and rounded to a whole percent
const BOUND_MOST = 0.25;         // "more than", "nearly": how far beyond the bound the printed figure may lie

// --- Words the scanner does not read ------------------------------------------------------------------------------------
const NUM = "\\d(?:[\\d,.]*\\d)?";
const SCALE = "thousand|million|billion|trillion";
const SPAN = "year|yr|quarter|month|week|day|hour|minute";
const SCALE_WORDS = [["thousand", "tsd|mille|mil|хиляди"], ["million", "mio|millionen|millones|millón|milioni|milhões|mln"], ["billion", "mrd|milliarden?|milliards?|miliardi|bilhões|mld"]]
  .map(([word, forms]) => [word, new RegExp(`(${NUM})[\\s-]?(?:${forms})(?![\\p{L}])`, "gu"), forms]);
const FOREIGN_SCALE = SCALE_WORDS.map(([, , forms]) => forms).join("|");
const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const MONTH = `${MONTHS.join("|")}|jan|feb|mar|apr|jun|jul|aug|sept?|oct|nov|dec`;
const monthNo = (w) => MONTHS.findIndex((m) => m.startsWith(w.slice(0, 3))) + 1;
// German, French, Spanish, Italian, Portuguese and Dutch month names, by month.
const FOREIGN_MONTHS = new Map(["januar|janvier|enero|gennaio|janeiro|januari", "februar|février|febrero|febbraio|fevereiro|februari", "märz|mars|marzo|março|maart", "avril|abril|aprile",
  "mai|mayo|maggio|maio|mei", "juni|juin|junio|giugno|junho", "juli|juillet|julio|luglio|julho", "août|agosto|augustus", "septembre|septiembre|settembre|setembro",
  "oktober|octobre|octubre|ottobre|outubro", "novembre|noviembre|novembro", "dezember|décembre|diciembre|dicembre|dezembro"].flatMap((names, k) => names.split("|").map((n) => [n, MONTHS[k]])));
const ANY_MONTH = [...FOREIGN_MONTHS.keys(), ...MONTHS].join("|");
const FOREIGN_DAY_RE = new RegExp(`(?<!\\d)(\\d{1,2})(?:er|\\.|º|°)?\\s(?:de\\s)?(${ANY_MONTH})(?![\\p{L}])(?:,?\\s(?:del?\\s)?(20\\d\\d))?`, "gu");
const FOREIGN_MONTH_RE = new RegExp(`(?<![\\p{L}])(${ANY_MONTH})\\s(?:del?\\s)?(20\\d\\d)(?!\\d)`, "gu");
// Quarters and halves: English ordinals and the other languages' own.
const ORDINAL = [["first", "erste[nrs]?|premier|1er|primer|primo|primeiro"], ["second", "zweite[nrs]?|deuxième|segundo|secondo"], ["third", "dritte[nrs]?|troisième|tercer|terzo|terceiro"], ["fourth", "vierte[nrs]?|quatrième|cuarto|quarto"]];
const FOREIGN_QUARTER = ORDINAL.map(([, forms], k) => [new RegExp(`(?<![\\p{L}\\d])(?:${forms}|${k + 1}\\.) (quartal|trimestre|halbjahr|semestre)(?![\\p{L}])(?: (?:del? )?(20\\d\\d))?`, "gu"), k + 1]);
const CJK_DIGIT = { 一: 1, 二: 2, 三: 3, 四: 4 };
const CJK_SCALE = { 万: 1e4, 萬: 1e4, 만: 1e4, 亿: 1e8, 億: 1e8, 억: 1e8, 兆: 1e12, 조: 1e12 };
const ONES = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine"];
const TENS = ["twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
const TEENS = ["ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const NUMBER = new Map([...ONES.map((w, k) => [w, k + 1]), ...TEENS.map((w, k) => [w, k + 10]), ...TENS.map((w, k) => [w, 10 * (k + 2)])]);
const WORD_SCALE_RE = new RegExp(`\\b(${[...NUMBER.keys()].join("|")})[- ](?=(?:${SCALE}|percent|per cent)\\b)`, "g");
const FRACTION_RE = /\b(?:(one|two|three|four|a|an)[- ])?(half|third|quarter|fifth|sixth|eighth|tenth)(s?)\b/g;
const PARTS = { half: 2, third: 3, quarter: 4, fifth: 5, sixth: 6, eighth: 8, tenth: 10 };

function numberWords(t) {
  return t.replace(new RegExp(`\\b(${TENS.join("|")})[- ](${ONES.join("|")})\\b(?!-)`, "g"), (m, a, b) => String(NUMBER.get(a) + NUMBER.get(b)))
    .replace(/\b(?:sixty|seventy|eighty|ninety)\b/g, (w) => String(NUMBER.get(w)))
    .replace(new RegExp(`\\b(${ONES.join("|")}) hundred\\b`, "g"), (m, a) => `${NUMBER.get(a)}00`)
    .replace(WORD_SCALE_RE, (m, w) => `${NUMBER.get(w)} `)
    .replace(new RegExp(`\\bhalf an? (?=(?:${SCALE})\\b)`, "g"), "0.5 ")
    .replace(new RegExp(`\\b(\\d{1,3}|${[...NUMBER.keys()].join("|")}) and a half\\b`, "g"), (m, w) => `${NUMBER.get(w) ?? w}.5`)
    .replace(new RegExp(`\\ban? (${SPAN}) and a half\\b`, "g"), "1.5 $1s");
}
// "two thirds", "half", "a quarter of the" as a percent with four decimals, which marks it as a fraction written in words.
// "Third quarter", "a third supplier", "$2M a quarter" and "half-year" are none.
function fractionWords(t) {
  return t.replace(FRACTION_RE, (m, count, part, plural, at) => {
    const before = t.slice(Math.max(0, at - 9), at), after = t.slice(at + m.length, at + m.length + 24);
    const n = count ? NUMBER.get(count) ?? 1 : part === "half" ? 1 : 0;
    if (!n || (n > 1) !== (plural === "s")) return m;
    if (part === "half" ? /(?:first|second|last|other)[- ]$/.test(before) || /^(?:[- ](?:year|hour|day|month|time|point|life)|(?: of)?(?: fiscal)? 20\d\d)/.test(after)
      : part === "quarter" ? !(n > 1 && m.includes("-")) && !/^ of (?:the|its|an?|all|that|this|these|those|their|his|her|our|it|them|[$€£])(?![a-z])/.test(after)
        : n === 1 && !/^(?: (?:of|more|less|higher|lower|up|in|on|at|is|was|were|are|to|from|by)\b|[.,;:)]|$)/.test(after)) return m;
    return `${((n / PARTS[part]) * 100).toFixed(4)} %`;
  });
}

// "$5 to $6 million", "24 and 36 months": the unit written once belongs to both ends.
const RANGE_RE = new RegExp(`(between )?(?<![\\d.,])([$€£¥]?)(${NUM}) (to|bis|à|and|or) ([$€£¥]?)(${NUM})( ?%|[ -](?:${SCALE}|${SPAN})(?=s?\\b))`, "g");
function rangeUnits(t) {
  return t.replace(RANGE_RE, (m, between, c1, a, sep, c2, b, unit) => {
    const lo = Number(a.replace(/,/g, "")), hi = Number(b.replace(/,/g, ""));
    if (!(lo < hi) || (!c1 && /^(?:19|20)\d\d$/.test(a)) || (/and|or/.test(sep) && !between && !(c1 && c2) && !new RegExp(SPAN).test(unit))) return m;
    const u = unit.replace("-", " ");
    return `${between ?? ""}${c1}${a}${u} ${sep} ${c2 || c1}${b}${u}`;
  });
}

// Whether most of a text is English: "1.234" is then a decimal, elsewhere it may be a thousand.
const isEnglish = (t) => (t.match(/\b(?:the|and|of|to|in|for|with)\b/g) || []).length * 15 > (t.match(/\p{L}+/gu) || []).length;

const pad = (n) => String(n).padStart(2, "0");
// "The March hearing", "the May vote": a capital says month where the folded word may be a verb.
const MONTH_NOUN_RE = /(?<=(?:^|[\s(])(?:The|A|Its|Their|This|Next|\p{Ll}+)[,;]?\s)(?=(?:March|May)\s\p{Ll})|(?<=(?:^|[.;:]\s))(?=(?:March|May)\s(?:hearing|vote|meeting|deadline|trial|launch|deliver|results|report|election|ruling|decision|date|start|opening|closing|sale|shipment))/gu;
// Text as the scanner reads it.
function plain(s) {
  // Digit runs no figure has are dropped first, so no pattern below can backtrack over one. A form's number is no figure.
  // "end-2031", "post-2031", "fiscal-year-2031": a small word joined with a year. "Vision-2031" is a name.
  let t = foldText(String(s ?? "").replace(/[\d.,]{41,}/g, " ").replace(MONTH_NOUN_RE, "of ").replace(/(?<![\p{L}\d-])(\p{Ll}[\p{Ll}-]*)[-\u2010-\u2015](?=20\d\d(?!\d))/gu, "$1 ").replace(/\b(?:\d{1,2}-[KQF]|[SFN]-\d{1,2}|424B\d|13[DGF])(?:\/A)?\b/g, "form").replace(/(\d)\s?(K|M|MM|B)(?![\w])/g, (m, d, u) => `${d} ${{ K: "thousand", M: "million", MM: "million", B: "billion" }[u]}`)
    .replace(/(\d)\s?(mn|bn|tn)\b/gi, (m, d, u) => `${d} ${{ m: "million", b: "billion", t: "trillion" }[u[0].toLowerCase()]}`))?.C ?? "";
  // A loss in brackets, and a scale or a percent joined with a dash.
  t = t.replace(new RegExp(`([$€£]) ?\\( ?(${NUM}) ?\\)`, "g"), "$1$2").replace(new RegExp(`\\((${NUM})\\)(?= ?(?:%|(?:${SCALE})\\b))`, "g"), "$1")
    .replace(new RegExp(`(\\d)-(?=(?:${SCALE}|percent)\\b)`, "g"), "$1 ").replace(new RegExp(`\\b(\\d{1,2})-(${MONTH})-(?=20\\d\\d\\b)`, "g"), "$1 $2 ")
    .replace(new RegExp(`\\b(early|mid|late|end|pre|post|by)-(?=20\\d\\d|(?:${MONTH})\\b)`, "g"), "$1 ").replace(new RegExp(`\\b(${MONTH}|q[1-4]|h[12]|spring|summer|fall|autumn|winter|fiscal|year)-(?=20\\d\\d\\b)`, "g"), "$1 ").replace(/(?<![\p{L}])(?:mitte|mi|mediados de|metà) ?-?(?=20\d\d)/gu, "mid ");
  // "FY2027-28" and "2027/28" are two years; a second part of 12 or less may be a month.
  t = t.replace(/(\bfy\s?|\bfiscal (?:years? )?)?(?<![\d$€£.,/-])20(\d\d)\s?[-/]\s?(\d\d)\b(?![-/.,]?\d)/g, (m, fy = "", a, b) => (Number(a) > 12 && Number(b) > Number(a) ? `${fy}20${a} and ${fy}20${b}` : m))
    .replace(/(?<![\d-])(20\d\d)-(0[1-9]|1[0-2])\b(?!-?\d)/g, (m, y, mo) => `${MONTHS[mo - 1]} ${y}`);
  t = t.replace(/\b(20\d\d)([/.])(\d{1,2})\2(\d{1,2})\b/g, (m, y, sep, mo, d) => `${y}-${pad(mo)}-${pad(d)}`)
    .replace(/(\d{4})\s?[年년]\s?(\d{1,2})\s?[月월]\s?(\d{1,2})\s?[日일]/g, (m, y, mo, d) => ` ${y}-${pad(mo)}-${pad(d)} `)
    .replace(/(?:(\d{4})\s?[年년]\s?)?(?<!\d)(\d{1,2})\s?[月월](?:\s?(\d{1,2})\s?[日일])?/g, (m, y, mo, d) => (mo >= 1 && mo <= 12 && (y || d) ? ` ${MONTHS[mo - 1]}${d ? ` ${d}` : ""}${y ? ` ${y}` : ""} ` : m))
    .replace(/(?:(\d{4})\s?[年년]\s?)?第?\s?([1-4一二三四])\s?(?:四半期|季度|분기)/g, (m, y, q) => ` q${CJK_DIGIT[q] ?? q}${y ? ` ${y}` : ""} `)
    .replace(/(\d{4})\s?[年년]/g, " $1 ").replace(/\b(\d{1,2})\.\s?(\d{1,2})\.\s?(20\d\d)\b/g, (m, d, mo, y) => (Number(mo) <= 12 ? `${y}-${pad(mo)}-${pad(d)}` : m));
  t = t.replace(FOREIGN_DAY_RE, (m, d, w, y) => `${d} ${FOREIGN_MONTHS.get(w) ?? w}${y ? ` ${y}` : ""}`).replace(FOREIGN_MONTH_RE, (m, w, y) => `${FOREIGN_MONTHS.get(w) ?? w} ${y}`);
  for (const [re, k] of FOREIGN_QUARTER) t = t.replace(re, (m, what, y) => (/^(?:halb|sem)/.test(what) ? (k < 3 ? `h${k}` : m) : `q${k}`) + (y ? ` ${y}` : ""));
  // "In December 48 people": a count after a month, no day of it.
  t = t.replace(new RegExp(`\\b((?:${MONTH})\\.?) (?=(?:3[2-9]|[4-9]\\d)(?:[.,]\\d+)?(?: ?%| [a-z]))`, "g"), "$1, ");
  // The year written once for two dates.
  t = t.replace(new RegExp(`\\b((?:${MONTH})\\.?(?: \\d{1,2})?)( ?(?:-|to|and|or|through|until) ?)((?:${MONTH})\\.?(?: \\d{1,2})?),? (20\\d\\d)\\b`, "g"), "$1 $4$2$3 $4").replace(/\bq([1-4])( ?(?:-|to|and|or) ?)q([1-4]) (20\d\d)\b/g, "q$1 $4$2q$3 $4");
  // Thousands written 1 234 567 or 1.234.500, decimals written 12,5. One group after a dot is a thousand in a text that is
  // not English, unless an English scale word follows.
  const oneGroup = isEnglish(t) ? `(?=(?:,\\d+)? ?(?:${FOREIGN_SCALE})(?![\\p{L}]))` : `(?!(?:,\\d+)? ?(?:${SCALE})\\b)`;
  t = t.replace(/(?<![\d.,])\d{1,3}(?:[ '’]\d{3})+(?![\d])/g, (m) => m.replace(/[ '’]/g, ""))
    .replace(/(?<![\d.,])\d{1,3}(?:(?:\.\d{3}){2,}(?:,\d+)?|\.\d{3},\d+)(?![\d.,]*\d)/g, (m) => m.replace(/\./g, "").replace(",", "."))
    .replace(new RegExp(`(?<![\\d.,])(\\d{1,3})\\.(\\d{3})(?![\\d.,]*\\d)${oneGroup}`, "gu"), "$1$2")
    .replace(/(?<![\d.,])(\d+),(\d{1,2})(?![\d])/g, "$1.$2");
  // 1億2000万, 3万5000: one number.
  t = t.replace(/(?:\d[\d,.]*\s?[万萬만亿億억兆조]\s?)+(?:(?<=\S)\d[\d,]*(?![\d,]*\s?[月月월日日일%]))?/g, (m) => {
    const parts = [...m.matchAll(/(\d[\d,.]*)\s?([万萬만亿億억兆조])?/g)].map(([, n, u]) => Number(n.replace(/,/g, "")) * (u ? CJK_SCALE[u] : 1));
    return parts.every(Number.isFinite) ? ` ${parts.reduce((a, b) => a + b, 0)} ` : m;
  });
  t = t.replace(/(\d)(?=[^\x00-\x7f\d])(?=\p{L})/gu, "$1 ").replace(/(?<=[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af])(?=\d)/gu, " ");
  for (const [word, re] of SCALE_WORDS) t = t.replace(re, `$1 ${word}`);
  t = numberWords(t).replace(/(\d)\s?(?:prozent|pour cent|por ciento|por cento|per cento|percent|per cent)\b/g, "$1 %");
  return rangeUnits(fractionWords(t))
    .replace(new RegExp(`(${NUM}(?: (?:${SCALE}))?) (?:euros?|eur)\\b`, "g"), "€$1")
    .replace(new RegExp(`(${NUM}(?: (?:${SCALE}))?) (?:pounds|gbp)\\b`, "g"), "£$1")
    .replace(/\bfy\s?'?(\d{2})\b/g, "fy 20$1").replace(/\bfy(\d{4})\b/g, "fy $1")
    .replace(/\b([1-4])q\s?'?(\d{2})\b/g, "q$1 20$2").replace(/\bq([1-4])\s?'?(\d{2})\b(?!\d)/g, "q$1 20$2").replace(/\bq([1-4])(20\d\d)\b/g, "q$1 $2")
    .replace(/(\d)([a-z])/g, (m, d, c, at, all) => (/^\d(?:st|nd|rd|th)\b/.test(all.slice(at)) ? m : `${d} ${c}`));
}

// --- Figures ----------------------------------------------------------------------------------------------------------
const SPAN_RE = new RegExp(`^[\\s)-]*(${SPAN})s?\\b`);
const NOUN_RE = /^\s*(?:[a-z-]+\s)?(?:shares?|units?|warrants?|options?|employees|people|workers|jobs|users|customers|clients|subscribers|drones?|robots?|vehicles?|aircraft|homes|sites|acres|miles|tons|tonnes)\b/;
const HEDGE_RE = /(?:\b(?:about|around|roughly|approximately|approx\.?|some)|~)\s*(?:an?\s+|only\s+)?[^\s\d]{0,4}$/;
// "Not less than" and "isn't worth less than" are lower bounds, "not more than" and "not over" upper ones.
const NOT = "(?:\\bno |(?:\\b(?:not|never|cannot)|n't) (?:(?!(?:only|just)\\b)[a-z]+ )?)";
const LEAST_RE = new RegExp(`(?:${NOT}(?:less than|fewer than|under|below)|\\b(?:over|more than|at least|above))\\s+[^\\s\\d]{0,4}$`);
const MOST_RE = new RegExp(`(?:${NOT}(?:more than|over|above)|\\b(?:(?<!${NOT})(?:under|less than|fewer than|below)|nearly|almost|at most))\\s+[^\\s\\d]{0,4}$`);
const boundOf = (before) => (MOST_RE.test(before) ? "most" : LEAST_RE.test(before) ? "least" : null);
// "Over 2027 and 2028", "below 2025 levels", "spread over 2027.": a year there is a time. Before anything else it may be a
// count ("over 2000 homes", "over 2025 to 2030 units", "over 2025 level sensors", "staff is over 2025."), and after "more
// than", "at least" or "nearly" it always may.
const NO_PLURAL = "(?! [a-z-]{3,}s\\b)", LEVEL = `(?:'s\\b| (?:[a-z-]+ )?(?:levels|level${NO_PLURAL})\\b| (?:revenue|guidance|output${NO_PLURAL})\\b)`;
const YEAR_TIME_RE = new RegExp(`\\b(?:over|above|below|under) \\d{4}(?:${LEVEL}|,? (?:and |to |or |through |until )?(?:into )?20\\d\\d(?!\\d)${NO_PLURAL})|(?<!\\b(?:is|are|was|were) )\\bover (?!2000)\\d{4}(?=[.,;:)]|$)`);
// The side a text names a year on: "above 2025", "under the 2025 level". Not "over 2027" (during), "under the 2027 bill".
const LEVEL_RE = new RegExp(`^${LEVEL}`), sideOf = (before, after) => (LEVEL_RE.test(after) || /\b(?:above|below) $/.test(before) ? boundOf(before.replace(/\b(?:(?:the|its|their) )?(?:fiscal |fy ?)?$/, "")) : null);
const CAP_RE = /\bmarket (?:cap\w*|value)\b/;
// Quarters, halves and "mid 2027". The year may stand before or after.
const PERIOD_RE = /\b(?:(20\d\d)(?:'s)? )?(?:(?:fiscal )?(?:q([1-4])|h([12])|(first|second|third|fourth|1st|2nd|3rd|4th)[- ](quarter|half))(?:,? ?(?:of |in )?(?:the )?(?:(?:fiscal|calendar|fy) ?)?(?:year )?(20\d\d)\b)?|(early|mid|middle of|late|spring|summer|fall|autumn|winter) (?:in |of )?(20\d\d)\b)/g;
const NTH = { first: 1, second: 2, third: 3, fourth: 4, "1st": 1, "2nd": 2, "3rd": 3, "4th": 4 };
const QUARTER_END_RE = /\b(?:quarter|(?:three|3) months|(?:13|thirteen) weeks)[^.;]{0,12} end(?:ed|ing|s)?(?: on)? $/;
const AFTER_WORD = "end|in|by|from|since|until|till|through|before|after|early|mid|late|of|to|last|next|this";
const LONE_MONTH_RE = new RegExp(`\\b(?:(?:${AFTER_WORD}) (${MONTH})|(${MONTHS.filter((m) => m !== "may" && m !== "march").join("|")}))\\b(?! ?\\d)`, "g");
const ENDS_RE = /\b(?:end(?: of)?|year[- ]end)(?: the)?(?: year)? $/; // "the end of 2031", "year-end 2031"
// "The 2027 revenue guide", "guidance for fiscal 2027": there the year or quarter names a figure; nothing happens then.
const NAMES_AFTER_RE = /^\s(?:[a-z-]+\s){0,2}(?:revenue|sales|guid\w*|base|earnings|results|budget|nav|outlook|forecast)\b/;
const NAMES_BEFORE_RE = /\b(?:guid(?:e|es|ed|ance)|outlook|forecasts?|budget)\s(?:[^.;]{0,25}\b(?:for|of|on)\s)?(?:the\s)?(?:(?:fy|fiscal)\s)?(?:year\s)?$/;
const HAPPENS_IN_RE = /\b(?:in|by|until|before|after|from|since|through|during)\s(?:(?:fy|fiscal)\s)?$/;
const namesFigure = (t, start, end) => { const before = t.slice(Math.max(0, start - 50), start); return NAMES_BEFORE_RE.test(before) || (NAMES_AFTER_RE.test(t.slice(end, end + 40)) && !HAPPENS_IN_RE.test(before)); };
// "By year-end", "by the end of the year", "later this year", "next quarter": days that hang on the item's own (relativeDate).
const REL_END_RE = /\b(?:by|before|until|till|at|around|near|towards?|through)\s(?:the\s|about\s)?(?:year(?:-|\s|'s\s)end|(?:very\s)?end[- ]of[- ](?:(the|this|next)[- ])?(?:calendar\s)?(year|quarter|month))\b(?!'s|\s(?:20\d\d|results|sales|revenue|earnings|figures|report))/g;
const REL_PART_RE = /\b(this|next) (?:calendar )?(year|quarter|month)\b(?!'s)/g;
const AHEAD_OF_THIS_RE = /\b(?:to|will|due|expected|planned|later|late|before|by)\b[^.;]*$/;
function relativesOf(t) {
  const out = [], add = (m, unit, next, end) => out.push({ kind: "rel", unit, next, last: end, raw: m[0], start: m.index, end: m.index + m[0].length });
  for (const m of t.matchAll(REL_END_RE)) add(m, m[2] ?? "year", m[1] === "next", true);
  // "Sales are down this year" is no date of something to come.
  for (const m of t.matchAll(REL_PART_RE)) if (!out.some((r) => m.index >= r.start && m.index < r.end) && (m[1] === "next" || AHEAD_OF_THIS_RE.test(t.slice(Math.max(0, m.index - 60), m.index)))) add(m, m[2], m[1] === "next", false);
  return out;
}
// The date, quarter or year a relative one stands for on the item's day (YYYY-MM-DD), marked rel.
export function relativeDate(f, day) {
  if (f.kind !== "rel" || !day) return f;
  const months = { year: 12, quarter: 3, month: 1 }[f.unit], y0 = Number(day.slice(0, 4)), m0 = Number(day.slice(5, 7)) - 1;
  const first = Math.floor((y0 * 12 + m0) / months) * months + (f.next ? months : 0), at = first + (f.last ? months - 1 : 0);
  const y = Math.floor(at / 12), m = (at % 12) + 1, g = { raw: f.raw, start: f.start, end: f.end, rel: true };
  if (f.last) return { ...g, kind: "date", y, m, d: lastDay(y, m) };
  return f.unit === "year" ? { ...g, kind: "year", values: [y] } : f.unit === "quarter" ? { ...g, kind: "period", p: `q${(m + 2) / 3}`, y } : { ...g, kind: "date", y, m };
}
const isYear = (e) => e.kind === "num" && !e.range && Number.isInteger(e.value) && e.value >= 1900 && e.value <= 2100;

function periodsOf(t) {
  return [...t.matchAll(PERIOD_RE)].map((m) => {
    const word = m[7] === "middle of" ? "mid" : m[7] === "autumn" ? "fall" : m[7];
    const p = m[2] ? `q${m[2]}` : m[3] ? `h${m[3]}` : m[4] ? (m[5] === "half" ? `h${NTH[m[4]]}` : `q${NTH[m[4]]}`) : word;
    return { kind: "period", p, y: Number(m[6] ?? m[8] ?? m[1]) || undefined, raw: m[0], start: m.index, end: m.index + m[0].length, ends: ENDS_RE.test(t.slice(Math.max(0, m.index - 20), m.index)), names: namesFigure(t, m.index, m.index + m[0].length) };
  });
}
// A day no calendar has ("Dec. 48", "2031-02-30"), which the scanner passes over.
const lastDay = (y, m) => new Date(Date.UTC(y ?? 2028, m, 0)).getUTCDate();
const isDay = (y, m, d) => m >= 1 && m <= 12 && d >= 1 && d <= lastDay(y, m);
const MONTH_DAY_RE = new RegExp(`\\b(${MONTH})\\.? (\\d{1,2})(?:st|nd|rd|th)?(?:-(\\d{1,2})(?:st|nd|rd|th)?)?(?!\\d|[.,:]\\d|-\\d)(?:,? (20\\d\\d)\\b)?`, "g");
const DAY_MONTH_RE = new RegExp(`(?<![\\d.,/$€£-])(\\d{1,2})(?:st|nd|rd|th)? (${MONTH})\\b\\.?(?:,? (20\\d\\d)\\b)?`, "g");
function badDays(t) {
  const out = [], add = (m, mo, d, y) => out.push({ kind: "date", bad: true, m: mo, d, y, raw: m[0], start: m.index, end: m.index + m[0].length });
  for (const m of t.matchAll(MONTH_DAY_RE)) {
    const mo = monthNo(m[1]), y = m[4] ? Number(m[4]) : undefined;
    if (!isDay(y, mo, Number(m[2])) || (m[3] && !isDay(y, mo, Number(m[3])))) add(m, mo, Number(m[2]), y);
  }
  // "The 48 may be sent back": a count and a verb.
  for (const m of t.matchAll(DAY_MONTH_RE)) {
    const mo = monthNo(m[2]), y = m[3] ? Number(m[3]) : undefined, d = Number(m[1]);
    if (!isDay(y, mo, d) && (y || !(/^(?:may|march|mar)$/.test(m[2]) || (d > 31 && /^ [a-z]/.test(t.slice(m.index + m[0].length)))))) add(m, mo, d, y);
  }
  for (const m of t.matchAll(/(?<![\d-])(20\d\d)-(\d\d)-(\d\d)(?![\d-])/g)) if (!isDay(Number(m[1]), Number(m[2]), Number(m[3]))) add(m, Number(m[2]), Number(m[3]), Number(m[1]));
  for (const m of t.matchAll(/(?<![\d/])(\d{1,2})\/(\d{1,2})\/(20\d\d)(?![\d/])/g)) if (!isDay(Number(m[3]), Number(m[1]), Number(m[2])) && !isDay(Number(m[3]), Number(m[2]), Number(m[1]))) add(m, Number(m[1]), Number(m[2]), Number(m[3]));
  return out;
}
// The figures of a text, in order: { kind: money|pct|num|year|date|period|rel, values | y, m, d | p, y, raw, start, end, ... }.
//   about, bound     how the text hedges it ("about"; "least" for more than, "most" for nearly)
//   before           the words before it
//   time, side       a year with a bound that is a time all the same; the side it is named on ("above the 2025 level")
//   names            the year or quarter names a figure ("the 2027 guide"); nothing happens then
//   bad, ends        a day no calendar has; the end of that year, quarter or month
//   unit             half its last written digit, 0 for a number word
//   span, noun, cap  the unit of time after it; a thing that is counted; the figure is a market cap
export function figuresOf(s) {
  const t = plain(s);
  const periods = periodsOf(t), inPeriod = (e) => periods.some((p) => e.start < p.end && e.end > p.start);
  const out = [];
  for (const e of textExpressions(t)) {
    const raw = t.slice(e.start, e.end), before = t.slice(Math.max(0, e.start - 40), e.start), after = t.slice(e.end, e.end + 40);
    const f = { raw, start: e.start, end: e.end, about: HEDGE_RE.test(before), bound: boundOf(before), ends: ENDS_RE.test(before) };
    if (e.kind === "date") {
      out.push({ ...f, kind: "date", y: e.y, m: e.m, d: e.d, d2: e.d2, alt: e.alt });
      if (e.m % 3 === 0 && QUARTER_END_RE.test(t.slice(Math.max(0, e.start - 45), e.start))) out.push({ ...f, kind: "period", p: `q${e.m / 3}`, y: e.y });
      continue;
    }
    if (inPeriod(e)) continue;
    // A year that dates a figure beside it ("the $48M 2026 revenue guide") is no news of its own.
    if (isYear(e) && /^\d{4}$/.test(raw)) {
      out.push({ ...f, kind: "year", values: [e.value], time: YEAR_TIME_RE.test(before.slice(-12) + raw + after), side: sideOf(before, after), names: namesFigure(t, e.start, e.end), label: /(?:\bfy|\bfiscal)\s$/.test(before) || /^\s(?:[a-z-]+\s){0,2}(?:revenue|sales|guid\w*|base|earnings|results|budget|nav)\b/.test(after) });
      continue;
    }
    const digits = /\d[\d,]*(?:\.(\d+))?/.exec(raw), decimals = digits?.[1]?.length ?? 0;
    const scale = /thousand|\bk\b/.test(raw) ? 1e3 : /million/.test(raw) ? 1e6 : /billion/.test(raw) ? 1e9 : /trillion/.test(raw) ? 1e12 : 1;
    const fraction = e.kind === "pct" && decimals === 4;
    out.push({ ...f, kind: e.kind === "money" && !e.marked ? "num" : e.kind, values: (e.range ? [e.lo, e.hi] : [e.value]).map(Math.abs), cur: e.marked ? e.cur : null, word: e.word === true, scaled: scale !== 1,
      unit: e.word ? 0 : fraction ? 2 : (0.5 * scale) / 10 ** decimals, whole: e.kind === "num" && decimals === 0, zeros: e.word || decimals ? 0 : 0.5 * scale * 10 ** (/0*$/.exec(digits?.[0].replace(/,/g, "") ?? "")[0].length),
      span: e.kind === "num" ? SPAN_RE.exec(after)?.[1] ?? null : null, noun: NOUN_RE.test(after), tail: after, before, around: before + after.slice(0, 30),
      cap: /\bmarket (?:cap\w*|value)\b(?:[^.;]|\.(?=\d))*$/.test(before) || /^\s?(?:market cap\w*|market value)\b/.test(after) });
  }
  out.push(...badDays(t));
  const dated = (at) => out.some((f) => at >= f.start && at < f.end) || inPeriod({ start: at, end: at + 1 });
  for (const m of t.matchAll(LONE_MONTH_RE)) {
    const w = m[1] ?? m[2], at = m.index + m[0].length - w.length;
    if (!dated(at)) out.push({ kind: "date", m: monthNo(w), raw: w, start: at, end: at + w.length, ends: ENDS_RE.test(t.slice(Math.max(0, at - 20), at)) });
  }
  out.push(...periods, ...relativesOf(t));
  // The figure a percent is a share of: "about 25% of the $48M guide", "a third of the market cap".
  for (const f of out.filter((x) => x.kind === "pct" || x.kind === "num")) {
    const of = /^\s?(?:(?:times )?of|times(?= the\b)) ((?:[^.;]|\.(?=\d))*?)(?=[.;,]\s|[.;,]?$|\band\b)/.exec(t.slice(f.end, f.end + 90));
    if (!of) continue;
    const upTo = f.end + of[0].length;
    f.of = { figure: out.find((g) => g.values && g.kind !== "year" && g.start >= f.end && g.end <= upTo) ?? null, cap: CAP_RE.test(of[1]), base: /\b(?:revenue|sales|guid\w*|base)\b/.test(of[1]) };
  }
  return out.sort((a, b) => a.start - b.start);
}

// --- Is it printed? -----------------------------------------------------------------------------------------------------
const FAMILY = { month: ["m", 1], quarter: ["m", 3], year: ["m", 12], yr: ["m", 12], minute: ["t", 1], hour: ["t", 60], day: ["t", 1440], week: ["t", 10080] };
const sameCur = (a, b) => !a || !b || a === b || a.split("|").includes(b) || b.split("|").includes(a);
// In a source "$" may be any country's dollar, so a line may name it; the reverse is a wrong currency.
const curInSource = (line, src) => sameCur(line, src) || (src === "USD" && /^(?:CAD|AUD|NZD|HKD|TWD|SGD)$/.test(line));
const dayFits = (a, b) => [[b.m, b.d], [b.alt?.m, b.alt?.d], [b.m, b.d2]].some(([m, d]) => m !== undefined && a.m === m && (a.d === undefined || a.d === d || (a.d2 !== undefined && a.d2 === d)));
const yearFits = (a, b) => a.y === undefined || (b.y === undefined ? (b.years || []).includes(a.y) : a.y === b.y);
const sameDay = (a, b) => dayFits(a, b) && yearFits(a, b);
// What a line may call a printed part of a year.
const ALSO = { early: ["q1"], late: ["q4"], h1: ["early"], h2: ["late"] };
const samePeriod = (a, b) => (a.p === b.p || (ALSO[a.p] || []).includes(b.p)) && yearFits(a, b);

// v as the line writes it stands for the printed x.
function fits(f, v, x, most = f.about ? ABOUT_MOST : ROUND_MOST, slack = 1e-6) {
  if (f.bound) {
    if (f.against && Math.abs(x - v) <= 1e-4 * v) return false;
    return (f.bound === "least") !== Boolean(f.against) ? x >= v * 0.9999 && x <= v * (1 + BOUND_MOST) : x <= v * 1.0001 && x >= v * (1 - BOUND_MOST);
  }
  // A plain whole number is not rounded: 41 is not 41.4 of something else, 1,250 is not 1,245.
  // "About 1,200" and "about $30M" are rounded to their zeros too.
  const round = Math.max(f.whole && f.unit === 0.5 && !f.about ? 0 : Math.min(f.unit * 1.0001, most * x), f.about ? Math.min(f.zeros, ROUND_MOST * x) : 0);
  return Math.abs(v - x) <= Math.max(round, slack * x) + 1e-9;
}
// The same length of time, or a count that no unit contradicts; months and years are one family, days and weeks another.
function sameSpan(f, p) {
  if (!f.span) return 1;
  if (!p.span) return new RegExp(`\\b${f.span === "yr" ? "year" : f.span}`).test(p.around || "") ? 1 : 0;
  return FAMILY[f.span][0] === FAMILY[p.span][0] ? FAMILY[p.span][1] / FAMILY[f.span][1] : 0;
}
export function holds(f, p) {
  if (f.kind === "date") return !f.bad && p.kind === "date" && sameDay(f, p);
  if (f.kind === "period") return p.kind === "period" && samePeriod(f, p);
  if (f.kind === "year") return p.y === f.values[0] || (p.y === undefined && (p.years || []).includes(f.values[0])) || ((p.kind === "year" || p.kind === "num") && p.values.includes(f.values[0]));
  if (!p.values || p.kind === "year" || (f.kind === "pct") !== (p.kind === "pct")) return false;
  if (f.kind === "money" && p.kind === "money" && !curInSource(f.cur, p.cur)) return false;
  // Shares and people are no dollars, whichever side counts them.
  if ((f.kind === "money" && p.kind === "num" && (p.noun || p.span)) || (f.kind === "num" && p.kind === "money" && (f.noun || f.span))) return false;
  // "5% of the market cap" is not any 5% of the text.
  if (f.of?.cap && !p.of?.cap) return false;
  // "Less than $5M" in a source does not make "more than $5M" true.
  if (f.bound && p.bound && f.bound !== p.bound && !f.against) return false;
  const k = f.kind === "num" ? sameSpan(f, p) : 1;
  return k > 0 && p.values.some((x) => fits(f, f.values[0], x * k));
}
// A range ("6,000-7,000") stands when both its ends do.
const stands = (f, all) => (f.values?.length === 2 ? f.values.every((v) => all.some((p) => holds({ ...f, values: [v] }, p))) : all.some((p) => holds(f, p)));

// The two readings of a table "in thousands" or "in millions".
function withTableScale(list, text) {
  const by = [...(/\bin thousands\b(?! of)|\(000s?\)/i.test(text) ? [1e3] : []), ...(/\bin millions\b(?! of)/i.test(text) ? [1e6] : [])];
  const cells = list.filter((p) => p.values && p.kind !== "pct" && p.kind !== "year" && !p.scaled && !p.span && !p.word);
  return [...list, ...by.flatMap((k) => cells.map((p) => ({ ...p, values: p.values.map((v) => v * k) })))];
}
// A date or a quarter printed without its year gets the years that put it near a day the item was printed on.
function withYears(list, days) {
  return list.map((p) => {
    if (p.y !== undefined || (p.kind !== "date" && p.kind !== "period")) return p;
    const m = p.m ?? (/^q/.test(p.p) ? p.p[1] * 3 - 1 : /^h/.test(p.p) ? p.p[1] * 6 - 3 : null);
    const years = m ? days.flatMap((ms) => [-1, 0, 1].map((k) => new Date(ms).getUTCFullYear() + k).filter((y) => Math.abs(Date.UTC(y, m - 1, p.d ?? 15) - ms) <= YEAR_REACH)) : [];
    return years.length ? { ...p, years } : p;
  });
}
// Everything a claim printed for the item. printed: { text, size, headline, dates: [...] } -> { head, size, body: headline and text, all }.
export function printedFigures(printed) {
  const text = String(printed.text ?? ""), days = (printed.dates || []).map((d) => Date.parse(d)).filter(Number.isFinite);
  const last = days.length ? new Date(Math.max(...days)).toISOString() : "";
  const read = (s) => withYears(figuresOf(s).map((f) => relativeDate(f, last)), days);
  const head = read(printed.headline), size = read(printed.size).map((p) => ({ ...p, size: true }));
  const body = [...head, ...withTableScale(read(text), text).map((p) => ({ ...p, inText: true }))];
  return { head, size, body, days, all: [...body, ...size, ...figuresOf((printed.dates || []).join(" ; "))] };
}

// --- Which days is it? ------------------------------------------------------------------------------------------------
const PART = { q1: [1, 3], q2: [4, 6], q3: [7, 9], q4: [10, 12], h1: [1, 6], h2: [7, 12], early: [1, 4], mid: [4, 9], late: [9, 12], spring: [3, 6], summer: [6, 9], fall: [9, 12], winter: [1, 12] };
// The days a date, a month, a quarter or a year of a line stands for: [[first, last], ...] as ISO days. More than one when
// the year is left out and the printed sources (printedFigures) allow several, or when a day and a month may be swapped.
export function daysOf(f, found) {
  if (f.bad) return [];
  const own = f.kind === "year" ? f.values : f.y !== undefined ? [f.y] : null;
  const seen = own ? [] : found.all.filter((p) => holds(f, p)).flatMap((p) => (p.y !== undefined ? [p.y] : p.years || []));
  const years = own ?? (seen.length ? [...new Set(seen)] : withYears([f], found.days)[0].years || []);
  const iso = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;
  const spans = (y) => {
    if (f.kind === "date" && f.d !== undefined) return [[iso(y, f.m, f.d), iso(y, f.m, f.d2 ?? f.d)], ...(f.alt ? [[iso(y, f.alt.m, f.alt.d), iso(y, f.alt.m, f.alt.d)]] : [])];
    const [a, b] = f.kind === "year" ? [1, 12] : f.kind === "date" ? [f.m, f.m] : PART[f.p] ?? [1, 12];
    const last = iso(y, b, lastDay(y, b));
    return [[f.ends ? last : iso(y, a, 1), last]];
  };
  return years.flatMap(spans);
}

// --- Is it worked out? ----------------------------------------------------------------------------------------------------
// b, a value of q: the figure f is a share of, where the line says which one it is.
const isBase = (f, q, b) => !f.of || (f.of.figure ? holds({ ...f.of.figure, values: [f.of.figure.values[0]] }, { ...q, values: [b] }) : true) && (f.of.cap ? q.cap : !(f.of.base && q.cap));
// One sum, difference, share or multiple of two printed figures, marked "about" (or "more than", "nearly"). Both figures
// are in the headline, the SIZE line or the line itself, so that a reader can redo the sum and a long text cannot supply
// two by chance. A change needs only one of them there, with the other close to it in the text ("up about $3.3M from
// $1.2M"). Also the two shares step 6b of grader/GRADER.md asks for: one year's value of a contract of several
// years over the base, and what a trade added to the holding before it.
function derived(f, given, inText) {
  if (!(f.about || f.bound) || !f.values || f.kind === "year" || f.values.length !== 1) return false;
  const ok = (x) => Number.isFinite(x) && x > 0 && fits(f, f.values[0], x, DERIVED_MOST, 0.01);
  const one = given.filter((p) => p.values?.length && p.kind !== "year");
  const years = one.filter((p) => p.span === "year" || p.span === "yr").flatMap((p) => p.values);
  const per = /^\s?(?:\/ ?|a |per |each )(year|yr|quarter|month|week|day)\b/.exec(f.tail)?.[1];
  const times = /^\s?(?:times|x\b|-?fold)/.test(f.tail);
  if (!f.of && one.some((p) => p.inText && inText.some((q) => q.kind === p.kind && q.span === p.span && sameCur(p.cur, q.cur) && !q.cap && Math.abs(p.start - q.start) <= NEAR_CHARS
    && (f.kind === "pct" ? p.kind !== "pct" : f.kind === p.kind && f.span === p.span)
    && p.values.some((a) => q.values.some((b) => a && b && Math.abs(a - b) > 0.005 * Math.max(a, b) && (f.kind === "pct" ? ok((Math.abs(a - b) / a) * 100) || ok((Math.abs(a - b) / b) * 100) : ok(Math.abs(a - b)))))))) return true;
  for (const p of one) for (const q of one) {
    if (p === q || (p.size && q.size) || (p.kind === "pct") !== (q.kind === "pct") || (p.kind === "money" && q.kind === "money" && !sameCur(p.cur, q.cur))) continue;
    const alike = p.kind === q.kind && (p.kind !== "num" || p.span === q.span);
    for (const a of p.values) for (const b of q.values) {
      if (!a || !b || Math.abs(a - b) <= 0.005 * Math.max(a, b)) continue; // one figure printed twice is no pair
      if (f.kind === "pct") {
        if (!alike) continue;
        if (p.kind === "pct") { if (!f.of && (ok(a - b) || ok(a + b))) return true; continue; }
        if (isBase(f, q, b) && (ok((a / b) * 100) || (p.kind === "money" && years.some((n) => ok((a / n / b) * 100))))) return true;
        if (!f.of && ok((Math.abs(a - b) / b) * 100)) return true;
        if (p.kind === "num" && !p.span && (ok((a / (b - a)) * 100) || ok((a / (b + a)) * 100))) return true;
      } else if (times) {
        if (alike && isBase(f, q, b) && ok(a / b)) return true;
      } else if (f.kind === "money") {
        if (alike && p.kind === "money" && !p.cap && !q.cap && (ok(a - b) || ok(a + b))) return true;
        if (p.kind === "money" && q.kind === "num" && !per && (ok(a * b) || (!q.span && ok(a / b)))) return true;
        if (p.kind === "money" && q.kind === "num" && per && q.span && FAMILY[q.span][0] === FAMILY[per][0] && ok(a / ((b * FAMILY[q.span][1]) / FAMILY[per][1]))) return true;
      } else if (f.kind === "num") {
        if (alike && p.kind === "num" && (f.span ? p.span === f.span : !p.span) && (ok(a - b) || ok(a + b))) return true;
        if (f.span && p.kind === "money" && q.kind === "money" && ok(a / b)) return true; // how long cash lasts
      }
    }
  }
  return false;
}

// --- Bounds -----------------------------------------------------------------------------------------------------------
// "More than", "less than", "nearly" pass only close to a printed or a worked out figure, on the true side of it (fits()).
// Which figure the writer means is not guessed: one that such a figure as close would make false is refused.
function boundStands(f, all, given, inText) {
  const against = { ...f, against: true }, asPrinted = (list) => stands({ ...f, bound: null, about: false, unit: 0 }, list);
  // "Over 18 months" for a time it takes.
  if (f.span && /\bover $/.test(f.before) && asPrinted(all.filter((p) => !p.bound))) return true;
  // Also the source's own bound is refused then: "$96 million, from more than $100 million" is no "more than $100M".
  if (stands(against, all.filter((p) => f.span || !p.span)) || asPrinted(all.filter((p) => p.bound && p.bound !== f.bound))) return false;
  return asPrinted(all.filter((p) => p.bound === f.bound)) || stands(f, all) || (derived(f, given, inText) && !derived(against, given, inText));
}
// A year with a bound passes only as a time (YEAR_TIME_RE) or on the side a source names it on, and never on the other side.
function yearStands(f, all) {
  const sides = all.filter((p) => p.kind === "year" && p.side && p.values[0] === f.values[0]).map((p) => p.side);
  return (!f.bound || f.time || sides.includes(f.side)) && (!f.side || !sides.length || sides.includes(f.side)) && stands(f, all);
}
// The one bound that passes at any distance: "less than 1%" of the market cap or the revenue base, its figure named, when
// every amount of the headline and of the line is below it. Refused when one may be a price or a rate, not a size: a count
// of anything in the headline or the line, an amount under 1,000, or words such as "at", "each", "a share", "a month".
// A rate word ("monthly", "dayrate") or a loose count ("dozens of") must belong to the amount: right before or after it, or
// joined to it ("a daily rate of $500,000", "monthly lease with a port, $500,000"). "Cuts false alarm rates", "Daily
// Robotics", "to train hundreds of pilots" do not.
const RATE_RE = /\b(?:each|every|apiece|per|average|pric\w*)\b|\//;
const OFTEN = "[a-z-]*(?:(?:hour|dai|night|week|month|quarter|year)ly|annual[a-z]*)", DOZENS = "(?:scores|dozens?|hundreds?|thousands?)", MANY = `(?:several|many|few|numerous|multiple|various|pairs?|couple|handful|tens|countless|${DOZENS})`;
const RATE_BEFORE_RE = new RegExp(`\\b(?:${OFTEN}|(?:day)?rates?)(?: [a-z'-]+|(?: [a-z'-]+){0,2}(?::| (?:of|at|to|is|for|by|now|worth|hits?|tops?|reach(?:es|ed)?|above|over|under)(?: (?:about|around|roughly|nearly|almost|over|up to|more than))?))? $`
  + `|\\b${OFTEN} (?:basis|fees?|rent|leases?|contracts?|payments?|charges?)\\b[^;]*$|\\b(?:${MANY} (?:of )?|fleets? of )(?:[a-z-]+ )?$|\\b${DOZENS} (?:[a-z-]+ ){0,3}for $`);
const RATE_AFTER_RE = new RegExp(`^[\\s-]?(?:(?:in |of |as |for )?(?:an? )?${OFTEN}|an?|(?:day-?)?rates|(?:[a-z-]+ ){0,2}(?:day-?)?rate)\\b|^[^.,;]{0,30}\\b${OFTEN}(?= basis\\b|$|[.,;:)]| (?:for|to|from|under|until|through|over)\\b)|^[,;]? ${DOZENS}\\b|^ (?:[a-z-]{2,}s|(?:[a-z-]+ )?(?:drones|robots|units|vehicles|systems|trucks|planes|homes)) (?:[a-z]+ ){0,3}${DOZENS}\\b`);
const A_YEAR_RE = /^\s?(?:an?|per|each|every) year\b/;
function underOnePercent(f, given, head, own) {
  if (f.kind !== "pct" || f.bound !== "most" || f.values.length !== 1 || f.values[0] !== 1 || !/\b(?:less than|under) $/.test(f.before) || !f.of?.figure || !(f.of.cap || f.of.base)) return false;
  const bases = given.filter((q) => q.kind === "money" && q.values.every((b) => isBase(f, q, b)));
  const mine = own.filter((g) => !own.some((x) => x.of?.figure === g && (x.of.cap || x.of.base))), stated = [...mine, ...head];
  if (stated.some((p) => p.kind === "num" && !p.span && !(p.word && p.values[0] === 1))) return false;
  const amounts = stated.filter((p) => p.kind === "money");
  const isRate = (p) => p.values.some((a) => a < 1000) || (!(mine.includes(p) && A_YEAR_RE.test(p.tail)) && (/\bat\b/.test(p.before) || RATE_RE.test(p.around) || RATE_BEFORE_RE.test(p.before) || RATE_AFTER_RE.test(p.tail)));
  // "About $1M a year, less than 1% of the $240M market cap" for a contract of several years.
  const years = mine.some((p) => p.kind === "money" && A_YEAR_RE.test(p.tail)) ? head.filter((p) => /^ye?a?r$/.test(p.span ?? "")).map((p) => p.values[0]) : [];
  return amounts.length > 0 && amounts.every((p) => {
    const same = bases.filter((q) => sameCur(p.cur, q.cur)), n = head.includes(p) && years.length ? Math.min(...years) : 1;
    return !isRate(p) && same.length > 0 && same.every((q) => p.values.every((a) => q.values.every((b) => a / n < b / 100)));
  });
}

export function missingFigure(s, printed) {
  const { head, size, body, all } = printed;
  const own = figuresOf(s);
  const given = [...new Set([...head, ...size, ...own.flatMap((f) => (f.values ? all.filter((p) => p.values && holds(f, p)) : []))])];
  const inText = body.filter((p) => p.inText && p.values && p.kind !== "year");
  for (const f of own) {
    if (f.kind === "rel" || (f.word && f.values[0] === 1)) continue; // "next year"; "one of", "one-time"
    // A share of a figure of the SIZE line is worked out, never some percent of the text.
    const ofSize = f.kind === "pct" && f.of?.figure && size.some((p) => holds(f.of.figure, p)) && !body.some((p) => holds(f.of.figure, p));
    const printedOf = ofSize ? [] : all;
    if (f.kind === "year") {
      if (!yearStands(f, printedOf)) return { ...f, bound: stands(f, printedOf) ? f.side ?? f.bound : null };
      continue;
    }
    if (f.bound && f.values ? !boundStands(f, printedOf, given, inText) && !underOnePercent(f, given, head, own) : !stands(f, printedOf) && !derived(f, given, inText)) return f;
  }
  return null;
}

// The figure of a line that its headline already gives, or null. printed: printedFigures().
export function repeatedFigure(line, headline, printed) {
  const named = nameNumbers(headline), near = (v, x) => Math.abs(v - x) <= 0.01 * x + 1e-9;
  for (const f of figuresOf(line).filter((x) => !(x.kind === "num" && !x.span && named.has(x.values[0])))) for (const h of printed.head) {
    if (h.rel) continue;
    if (f.kind !== h.kind && !(f.span && h.span)) continue;
    const same = f.kind === "date" ? (f.d === undefined) === (h.d === undefined) && sameDay(f, h)
      : f.kind === "period" ? !/^[qh]/.test(f.p) && f.p === h.p && f.y === h.y
        : f.kind === "year" ? !f.label && !h.label && h.values[0] === f.values[0]
          : f.span || h.span ? Boolean(f.span && h.span) && f.values.every((v) => h.values.some((x) => near(v, x * sameSpan(f, h))))
            : (f.kind !== "num" || f.values[0] >= 10) && f.values.every((v) => h.values.some((x) => near(v, x)));
    if (same) return f;
  }
  return null;
}
// The numbers of a text that belong to a name: "Boeing 737", "Section 232". Not one after the first word of a sentence.
const nameNumbers = (s) => new Set([...String(s).matchAll(/(?<=[\p{L}\d,;:)]\s)\p{Lu}[\p{L}&.-]*\s(\d+)(?![\d.,]*\d)/gu)].map((m) => Number(m[1])));
