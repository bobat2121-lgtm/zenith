// The amounts of a text in bold, for the newer look (switch LOOK): money, percentages, multiples and counts, with their sign
// and unit, never parted. A range is one amount ("10-12%", "$805-835M"). When it is not sure that a number is an amount, it
// stays plain: a vote ("5-3"), a year, a date, a clock time, a quarter, a length of time, and the number inside the name of a
// form, part, section, item, act or product ("8-K", "Section 232", "F-35"). No word of the text is lost.
//   results: an earnings summary, dense with figures. A plain number of one or two digits stays as it is, and a hyphen before
//   a figure is drawn as the minus sign it stands for.
import { html } from "./portal-html.js";

const CODE = "(?:EUR|USD|GBP|CAD|AUD|CHF|SEK|NOK|DKK|PLN|INR|JPY|CNY|RMB|KRW|HKD|SGD|ILS)";
const UNIT = `(?:\\s?(?:%|(?:percent|bps|pts|points?|times|thousand|million|billion|trillion)\\b)|(?:x|[KMBT]|bn|mn)\\b|\\s(?:${CODE}|BTC|ETH|[kMG]Wh?)\\b)`;
const MONEY = `(?:${CODE}\\s?)?(?:(?:US|C|A|HK)?\\$|[€£¥])?`;
const PART = `(${MONEY})(\\d+(?:,\\d{3})*(?:\\.\\d+)?)(${UNIT}?)`;
const LOSS = `(?:US|C|A|HK)?\\$\\(\\d+(?:,\\d{3})*(?:\\.\\d+)?[KMB]?\\)${UNIT}?`;   // "$(0.09)"
// One figure, or two with "-" or "to" between them. Never right before or after a letter, a digit or a hyphen joined to one.
const FIGURE = new RegExp(`(?<![\\w.,:$€£¥%#]|[\\w%][-\\u2013])(?:${LOSS}|(?:[~+\\u2212]|-(?=[$€£¥\\d]))?${PART}(?:(\\s?[-\\u2013]\\s?|\\sto\\s)${PART})?(?:\\+(?!\\w))?)(?![\\w$%]|\\s?[-\\u2013][\\w$€£¥]|[.,:]\\d)`, "g");
// A slash joins two amounts ("$1.2B/$1.5B"); every other number at a slash is a date, a ratio or a name ("3/4", "24/7").
const SLASH_BEFORE = new RegExp(`(?:[$€£¥]\\d[\\d.,]*|\\d)${UNIT}/$|[$€£¥]\\d[\\d.,]*/$`), SLASH_AFTER = new RegExp(`^/(?:[$€£¥]|\\d[\\d.,]*${UNIT})`);

const MONTHS = "(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*";
const MONTH = new RegExp(`\\b${MONTHS}\\.?\\s(?:\\d{1,2}(?:,\\s(?:and\\s)?|\\s(?:and|or|to|&)\\s))*$`);   // "Dec 11, 16 and 21"
// The words whose number is a name: "Section 232", "items 5.02 and 7.01", "No. 4".
const LABEL = /(?:\b(?:form|part|section|sec|item|amendment|act|law|title|rule|phase|series|type|block|class|chapter|article|no|number|lot|tier|level|version|model|mark|gen|page|top|round|route|flight|room|suite|floor|booth|hall|figure|table|exhibit|step|stage|clause|paragraph|bill|rept|resolution|file|docket)s?\.?|§|\b[HS]\.\s?(?:R|J|Con|Res)?\.?)\s(?:\d[\w.()]*(?:,?\s(?:and|or|to|&)\s|,\s))*$/i;
// A word with a capital right before a plain number may be a name ("Gizmo 3", "Fortune 500"); these are not.
const NAME = /(?:^|[\s("“])(?!(?:About|Around|Over|Nearly|Some|The|All|Only)\s$)[^\s("“]*[A-Z]\S*(?<![:;,.)]|['’]s)\s$/;
// What makes a plain number a count: the thing counted, or a rate. A length of time, a vote and a verb do not. A name or a short
// form may stand before the thing ("100 Testco robots"), never a month or a clock's zone.
const SMALL = "(?:in|of|on|at|to|and|or|by|for|from|with|the|an?|vs|per|as|is|was|were|are|but|that|after|before|since|under|over|into|than|now|also|not|no)";
const NO_THING = "(?:is|was|has|as|its|this|us|plus|less|versus|across|does|various|previous|days|weeks|months|years|hours|minutes|seconds|quarters|decades|votes|says|adds|covers|begins|starts|ends|repeats|names|lists|shows)";
const COUNTED = new RegExp(`^\\s(?:(?!(?:${SMALL}|${NO_THING}|${MONTHS}|[AP]M|[ECMP][SD]?T|GMT|UTC)\\b)[A-Za-z][\\w-]*\\s){0,2}(?!${NO_THING}\\b)[a-z]*[a-rt-z]s\\b|^\\sa(?:n hour| day| week| month| quarter| year)\\b`);

const YEAR = /^(?:19|20)\d\d$/;
const FIXED = /^(?:911|360|7[0-8]7)$/;   // an emergency call, a view all round, an airliner
const PICTURE = /^\s(?:[\w-]+\s)?(?:cameras?|videos?|displays?|screens?|sensors?|streams?)\b/;   // "4K cameras"
const num = (n) => Number(n.replace(/,/g, ""));
// Is this figure an amount? before and after: the text on its two sides.
function amount({ money, n, unit, low }, before, after, results) {
  if (money || /%|percent|bps|pts/.test(unit)) return true;
  if (LABEL.test(before)) return false;
  const counted = COUNTED.test(after);
  if (/^(?:3M|6K|8K|10K|20K|40K)$/.test(n + unit)) return counted && !PICTURE.test(after);   // a company and forms, unless something is counted
  if (/^[45]K$/.test(n + unit) && PICTURE.test(after)) return false;
  if (unit) return !/^(?:[KMBTx]|bn|mn|\s?(?:point|times))/.test(unit) || !(/\d $/.test(before) || NAME.test(before));   // "Samplebot 2.1 8B"
  if (low === undefined && n.includes(",")) return true;
  if (YEAR.test(n) || FIXED.test(n) || /\d\+? of $/.test(before) || MONTH.test(before) || NAME.test(before)) return false;
  if (low !== undefined && !(num(low) < num(n) && num(n) <= 10 * num(low))) return false;   // "5-3", "333-1234"
  return counted && !(results && n.length < 3);
}

export function figures(text, { results = false } = {}) {
  const s = String(text ?? ""), out = [];
  const re = new RegExp(FIGURE);
  let from = 0;
  for (let m; (m = re.exec(s)); ) {
    let [f, money, n, unit, sep, money2, n2, unit2] = m;
    const before = s.slice(Math.max(0, m.index - 80), m.index);
    // "5% to 7%" is two amounts; "5 to 7%" is one.
    if (sep === " to " && (unit || n.includes(",") || YEAR.test(n) || (money ? !unit2 : money2))) {
      f = f.slice(0, f.indexOf(sep));
      sep = undefined;
      re.lastIndex = m.index + f.length;
    }
    const end = m.index + f.length, after = s.slice(end, end + 60);
    if (n === undefined) {   // a loss in brackets
      out.push(s.slice(from, m.index), html`<b class="fig">${f}</b>`);
      from = end;
      continue;
    }
    if ((/\/$/.test(before) && !SLASH_BEFORE.test(before)) || (/^\/[\d$€£¥]/.test(after) && !(SLASH_AFTER.test(after) && (money || unit)))) continue;
    const figure = sep ? { money: money || money2, n: n2, unit: unit2 || unit, low: n } : { money, n, unit };
    if (!amount(figure, before, after, results)) continue;
    out.push(s.slice(from, m.index), html`<b class="fig">${results ? f.replace(/^-/, "\u2212") : f}</b>`);
    from = end;
  }
  out.push(s.slice(from));
  return out;
}
