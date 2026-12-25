// The figures of a text in bold, for the newer look (switch LOOK): money, percentages, multiples and amounts, with their sign
// and unit, never parted. Left alone: a year, a date, a clock time, a quarter, and the number inside a name
// or a form ("8-K", "F-35"). No word of the text is lost.
//   results: an earnings summary, dense with figures. A plain number of one or two digits stays as it is, and a hyphen before
//   a figure is drawn as the minus sign it stands for.
import { html } from "./portal-html.js";

const UNIT = "(?:\\s?(?:%|(?:percent|bps|pts|points?|times|thousand|million|billion|trillion)\\b)|(?:x|[KMBT]|bn|mn)\\b)";
const FIGURE = new RegExp(`(?<![\\w.,:/$€£¥]|[A-Za-z]-)(?:[~+\\u2212]|-(?=[$€£¥\\d]))?(?:(?:US|C|A|HK)?\\$|[€£¥])?\\d+(?:,\\d{3})*(?:\\.\\d+)?${UNIT}?(?![\\w$%]|-[A-Za-z]|[.,:/]\\d)`, "g");
const MONTH_BEFORE = /(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.? $/;
const NAMED_AFTER = /^ (?:[ap]\.?m\b|January|February|March|April|May|June|July|August|September|October|November|December)\b/;

export function figures(text, { results = false } = {}) {
  const s = String(text ?? ""), out = [];
  let from = 0;
  for (const m of s.matchAll(FIGURE)) {
    const f = m[0], end = m.index + f.length;
    if (/^\d+$/.test(f) && (/^(?:19|20)\d\d$/.test(f) || s[m.index - 1] === "-" || (results && f.length < 3) || MONTH_BEFORE.test(s.slice(Math.max(0, m.index - 12), m.index)) || NAMED_AFTER.test(s.slice(end, end + 12)))) continue;
    out.push(s.slice(from, m.index), html`<b class="fig">${results ? f.replace(/^-/, "\u2212") : f}</b>`);
    from = end;
  }
  out.push(s.slice(from));
  return out;
}
