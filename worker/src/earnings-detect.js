// Earnings summaries: the pure detection rules (switch EARNINGS; earnings-tick.js runs them).
//   parseFilingTitleE / classifyItem: which collected item is an earnings release or a date notice;
//   isResultsReleaseTitle / isNoticeTitle: release and notice title wording;
//   readOpening: whether a 6-K's release document opens as results;
//   notNews: a release title of the wider wording on an old page seen late;
//   noticePeriod / noticeText: the half year a date notice speaks of, and its title with only the new day of a moved date;
//   parsePeriod: the fiscal period a release or a title names ("FY2026Q3");
//   halfPeriod / releasePeriod / samePeriod: the same for a report on a half year or nine months, which has no key;
//   parseCallTime / callAtOn / findDateInSentence: the call time a release or a notice states;
//   watchIndex / parseWatchRow: which watched name an item belongs to (by source key only).
// Pure and self-contained: imports only et.js, so the verifier and its CLI load it in plain Node.
import { etParts, etToUtc, addDays } from "./et.js";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

// --- Filing titles --------------------------------------------------------------------------------
// news-monitor's EDGAR titles: "<Company>: <FORM>[ [Items a, b]] filed YYYY-MM-DD"; older rows carry
// the items in parentheses or none at all.
export const FILING_TITLE_E = /^(.*?):\s+(8-K\/A|8-K|6-K\/A|6-K|10-Q\/A|10-Q|10-K\/A|10-K|20-F|40-F)(?:\s+[[(]Items?\s+([^\])]*)[\])])?\s+filed\s+(\d{4}-\d{2}-\d{2})\s*$/;

// -> { company, form, items: string[] | null, filed } | null
export function parseFilingTitleE(title) {
  const m = FILING_TITLE_E.exec(String(title || "").trim());
  if (!m) return null;
  const items = m[3] == null ? null : m[3].split(",").map((code) => code.trim()).filter(Boolean);
  return { company: m[1].trim(), form: m[2], items, filed: m[4] };
}

// Periodic reports: a release only when no release of the name was seen in the 21 days before filing.
export const PERIODIC_FORMS = Object.freeze(["10-Q", "10-Q/A", "10-K", "10-K/A", "20-F", "40-F"]);

// --- Release and notice titles --------------------------------------------------------------------
const PERIOD = "(?:first|second|third|fourth|1st|2nd|3rd|4th)\\s+(?:fiscal\\s+)?(?:\\d{4}\\s+)?(?:fiscal\\s+)?quarter|q[1-4]|(?:full|fiscal)[\\s-]+year|fiscal\\s+\\d{4}|annual";
const VERB = "\\b(?:reports?|announces?|posts?|delivers?)\\b";
const GUIDANCE = "guidance|outlook|targets?|expectations?|forecasts?|projections?|estimates?|goals?|range";
const OUTCOME = `results|revenues?(?!\\s+(?:and\\s+(?:[\\w-]+\\s+){0,3})?(?:${GUIDANCE})\\b)`;
const RESULTS_TITLE = new RegExp(`${VERB}.*(?:\\b(?:${PERIOD})\\b.*\\b(?:${OUTCOME})\\b|\\b(?:${OUTCOME})\\b.*\\b(?:${PERIOD})\\b)`, "i");
const NOT_RESULTS = /\bresults\s+(?:conference\s+call|call|webcast)\b|\bresults,\s+conference\s+call,?\s+and\b|\b(?:to|will)\s+(?:report|announce|release|host|present|discuss)\b|\b(?:date|dates|schedules?|scheduled|invit\w*|reminder|upcoming|preliminary|expects?|guidance\s+for|timing\s+(?:of|for)|vote|voting|election)\b|\b(?:annual|general|special|shareholders'?|stockholders'?)\s+meeting\b/i;
const LETTER = /\b(?:shareholder|stockholder|investor)s?['’]?\s+letter\b|\bletter\s+to\s+(?:share|stock)holders\b/i;
const CLAUSE_BREAK = /\s*;\s*|\s+[-–—|]\s+/;

// Each clause (split at ";" and spaced dashes) is read on its own: "Reports Q3 Results; Conference Call
// Today" is a release, "to Report Third Quarter Results on ..." is not.
const firstWording = (title) => String(title || "").split(CLAUSE_BREAK).some((c) => (RESULTS_TITLE.test(c) || LETTER.test(c)) && !NOT_RESULTS.test(c));

// The wider wording, for the titles firstWording leaves out: other verbs ("Releases", "Publishes", "Issues"), half years,
// nine months and a year without a quarter, a title led by its period ("H1 Revenue Surges 42%"), and a release with the
// outlook behind it ("Reports Q4 Results: Expects ..."). It reads one phrase, never "a verb somewhere before a period": every
// word between the verb and "results" or "revenue" must be a known one, so "Announces Date for Reporting ... Results",
// "Reports Safety Results" and "Provides Update on ... Results" are no phrase. What follows the phrase must be known too, so
// "... Earnings Guidance", "... Results Thursday", "... Earnings Video" and "Results of 2026 Shareholder Meeting" are none.
// When in doubt, a title is no release.
const DASHES = "\\-\\u2010-\\u2013";                // hyphen, non-breaking hyphen, figure dash, en dash
const INNER_DASH = new RegExp(`(?<=[\\p{L}\\p{N}])[${DASHES}](?=[\\p{L}\\p{N}])`, "gu");
const MONTH = "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?";
const WEEKDAY = "(?:mon|tues|wednes|thurs|fri|satur|sun)day";
const MONTH_DAY = `(?:${MONTH}\\s+\\d{1,2}(?:st|nd|rd|th)?(?!\\d)|\\d{1,2}\\s+${MONTH})`;
const UNTIL = new RegExp(`\\b(months?|year|period)\\s+to\\s+(?=${MONTH_DAY},?\\s+20\\d\\d)`, "gi");   // "for the six months to 30 June 2026"
const spaced = (s) => String(s || "").replace(INNER_DASH, " ").replace(/\s+/g, " ").trim().replace(UNTIL, "$1 ended ");
const AMOUNT = "(?:us|c|a|hk|nt|rmb)?[$€£¥]?\\d+(?:[.,]\\d+)*(?![.,]?\\d)(?:\\s?(?:%|percent|million|billion|mm|m|b|k|x)(?!\\w))?";
const SUM = `(?:(?:over|nearly|more\\s+than|a\\s+record|record)\\s+)?(?:rmb\\s*)?${AMOUNT}`;
const PERIOD_NAME = "first|second|third|fourth|1st|2nd|3rd|4th|quarter|half|semi|semiannual|annual|interim|three|six|nine|twelve|months?|year|full|fiscal"
  + `|q[1-4]|h[12]|[69]m|[1-4]q(?:\\d{2}){0,2}|[12]h(?:\\d{2}){0,2}|[fc]y(?:'?\\d{2}(?:\\d{2})?)?|end|ended|ending|period|${MONTH}`;
const PERIOD_WORD = `(?:${PERIOD_NAME}|\\d{1,2}|20\\d\\d)(?![\\w'%$])`;
const OTHER_WORD = "(?:its|the|their|our|a|and|&|of|for|in|strong|record|solid|robust|excellent|good|very|another|unaudited|audited|final|consolidated|condensed"
  + `|year\\s+to\\s+date|ytd|financial|operating|operational|business|total|net|quarterly|over|yoy|y\\/y|growth|increase|rmb|usd|cad|${AMOUNT})`;
const LEAD = `(?:(?:${PERIOD_NAME}|${OTHER_WORD})[\\s,]+)`;
const PERIOD_RUN = `${PERIOD_WORD}(?:[\\s,]+(?:(?:of|the|and)\\s+){0,2}${PERIOD_WORD})*`;
const REPORTS = "reports|announces|posts|delivers|releases|publishes|issues|shares|provides|files";
const TAIL = `(?:\\s+(?:(?:for|of|in)\\s+)?(?:(?:the|its)\\s+)?${PERIOD_RUN})?`;
const REPORTED = new RegExp(`\\b(${REPORTS}|reporting)\\s+(${LEAD}{0,16})(results|earnings(?:\\s+results)?|revenues?)\\b(${TAIL})`, "gi");
// "Reports H1 2026: Revenue of $16.0 Million", "Posts Record First Half as Revenue Doubles": the period and the revenue apart.
const REPORTED_APART = new RegExp(`\\b(?:${REPORTS}|achieves|records)\\s+(${LEAD}{0,12}?${PERIOD_WORD}(?:[\\s,]+${PERIOD_WORD})*)(?::\\s+|,\\s+|\\s+[-–—]\\s+|\\s+(?:with|as|on)\\s+)${LEAD}{0,4}revenues?\\b`, "i");
const REVENUE_IN = new RegExp(`^(?:\\s+(?:up|down)\\s+${AMOUNT})?\\s+(?:in|for|during)\\s+(?:(?:the|its)\\s+)?(${PERIOD_RUN})`, "i");
const REVENUE_SUM = new RegExp(`^(?:\\s+growth)?(?:\\s+of\\s+${SUM})?`, "i");
const PERIOD_FIRST = new RegExp(`(?<![\\w$.])(${LEAD}{1,12})revenues?\\b`, "gi");
const MOVED = new RegExp(`^\\s+(?:growth\\s+of\\s+${AMOUNT}|of\\s+${SUM}|(?:growth\\s+)?(?:up|down|surge[sd]?|soar(?:s|ed)|jump(?:s|ed)|rises|rose|grows|grew`
  + "|increase[sd]|climb(?:s|ed)|reache[sd]|double[sd]|triple[sd]|total(?:s|ed)|hits|falls|fell|decline[sd]|decrease[sd]|was)\\b)", "i");
const ATTAINS = "returns\\s+to|exceeds|beats|surpasses|tops|achieves|records|grows|increases|doubles|triples|generates";
const ATTAINED = new RegExp(`\\b(?:${ATTAINS})\\s+((?:${LEAD}|(?:all|every|previous|prior|earlier|highest|best|positive)\\s+){0,10})revenues?\\b(.{0,90}?)`
  + `\\s(?:in|for|during)\\s+(?:(?:the|its)\\s+)?(${PERIOD_RUN})`, "i");
const ATTAINED_FIRST = new RegExp(`\\b(${ATTAINS})\\s+(${LEAD}{1,12})revenues?\\b`, "i");                      // "Doubles H1 2026 Revenue to $16.0 Million"
const ATTAINED_LAST = new RegExp(`\\b(?:achieves|increases|reports|posts|announces)\\s+${LEAD}{0,6}(?:quarterly|annual)\\s+revenues?\\s+and\\s+(?:net\\s+income|profits?|earnings)`
  + "(?=\\s*$|\\s*[,(]|\\s+20\\d\\d\\s\\d\\d\\s\\d\\d\\b|\\s+(?:in|for)\\s+(?:the\\s+)?(?:first|second|third|fourth|q[1-4]|full|fiscal|20\\d\\d)\\b)", "i");
const DOCUMENT = new RegExp("^((?:\\S+\\s+){0,8}?)(?:consolidated|interim|half\\s+year|semi\\s?annual|quarterly|annual|financial)\\s+(?:financial\\s+)?results\\s+(?:announcement\\s+)?for\\s+(?:the\\s+)?(.{0,80}?)"
  + `\\bend(ed|ing)\\s+${MONTH_DAY},?\\s+20\\d\\d(?:\\s+(?:and\\s+)?20\\d\\d)?(?:\\s*$|\\s*[([].*|\\s+(?:under|in\\s+accordance)\\b.*)`, "i");
// The headline of a release document without a verb: "Testco Third Quarter 2026 Financial Results". Never a site's title: a calendar row reads the same.
const BARE_HEADLINE = new RegExp(`^((?:\\S+\\s+){0,8}?)(${LEAD}{1,12}results(?:\\s+announcement)?\\b${TAIL}|results\\s+announcement${TAIL})`, "i");

// The periods a phrase names (after spaced()): a quarter, a half year or a run of months, a full year.
const NAMES_QUARTER = /\b(?:first|second|third|fourth|1st|2nd|3rd|4th)\s+(?:fiscal\s+)?(?:20\d\d\s+)?(?:fiscal\s+)?quarter\b|\bq[1-4]\b|\b[1-4]q(?:\d{2}){0,2}\b|\bthree\s+months\b/i;
const NAMES_HALF = /\b(?:first|second|1st|2nd)\s+(?:fiscal\s+)?half\b|\bh[12]\b|\b[69]m\b|\b[12]h(?:\d{2}){0,2}\b|\bhalf\s+year\b|\b(?:six|nine|6|9)\s+months?\b/i;
const NAMES_FULL = /\bfull\s+(?:fiscal\s+)?year\b|\bfiscal\s+(?:year\s+)?20\d\d\b|\bfy\s?'?(?:20)?\d\d\b/i;
const NAMES_YEAR = /\bfull\s+(?:fiscal\s+)?year\b|\bfiscal\s+(?:year|20\d\d)\b|\byear\s+end(?:ed)?\b|\b[fc]y\s?'?(?:20)?\d\d\b|(?<!\bsemi\s+)\bannual\b/i;
const NAMES_LOOSELY = /\b(?:interim|semi\s?annual)\b(?=.*\b(?:20\d\d|financial)\b)|\b(?:20\d\d|financial)\b.*\b(?:interim|semi\s?annual)\b|\bquarterly\b|(?<![$€£¥.,\d])20\d\d(?![.,]?\d)/i;
const names = (s) => NAMES_QUARTER.test(s) || NAMES_HALF.test(s) || NAMES_YEAR.test(s);
const namesPart = (s) => NAMES_QUARTER.test(s) || NAMES_HALF.test(s) || NAMES_FULL.test(s);
// A run of months is a trial's too: "Six-Month Results" counts only with a year or a word of money.
const ONLY_MONTHS = /^(?!.*\b(?:20\d\d|financial|unaudited|interim|ended|half|quarter)\b).*\bmonths?\b/i;
// A month is no reporting period ("November 2026 Revenue"), and a day that ends none is the day of an event.
const MONTH_YEAR = new RegExp(`(?<!\\bend(?:ed|ing)\\s+(?:\\d{1,2}\\s+)?)\\b${MONTH}\\s+20\\d\\d\\b`, "gi");
const EVENT_DAY = new RegExp(`(?<!\\bend(?:ed|ing)\\s+)(?:\\b${MONTH_DAY})`, "i");
const noMonth = (s) => s.replace(MONTH_YEAR, " ");

const GUIDANCE_WORD = `${GUIDANCE}|ambitions?|views?|visibility|framework`;
const OUTLOOK = new RegExp(`\\b(?:${GUIDANCE_WORD})\\b`, "i");
// What may not stand before the phrase in its clause. The verbs are in the third person, so "to" and "will" speak only
// against a phrase that has none ("to Reach Q4 Revenue of ...") and against "reporting".
const OTHERS = "customers?|clients?|partners?|rivals?|subsidiar(?:y|ies)|affiliates?|portfolio\\s+compan(?:y|ies)|investees?|congratulates|powered|(?:joint\\s+venture|shareholders?|stockholders?)\\s*$";
const LATE = "delay\\w*|postpon\\w*|extension|late|not|non|restat\\w*|withdr\\w+|notices?|notification";
const COMING = "save\\s+the|reminders?|invit\\w+|upcoming|schedul\\w+|coming\\s+soon|calendars?|join\\s+us|advisory";
const NOT_BEFORE_VERB = new RegExp(`\\b(?:before|after|ahead|when|until|dates?|timing|expect\\w*|${OTHERS}|${LATE}|${COMING})(?!\\w)`, "i");
const NOT_BEFORE = new RegExp("\\b(?:to|will|would|could|may|might|should|sees?|project(?:s|ed|ing)|anticipat\\w+|forecasts?|guid(?:es?|ing)|target(?:s|ing)?|estimat\\w+|plans?|poised|track|pace|dates?|timing|sets?"
  + `|ahead|before|after|following|since|until|when|if|how|expect\\w*|contracts?|orders?|awards?|secures?|wins?|acquires|acquired|prior|shares\\s+(?:rise|fall|jump|climb|drop|gain)|${OTHERS}|${LATE}|${COMING})(?!\\w)`, "i");
// The same in the clauses before it ("Reminder: ...", "Mark Your Calendars: ..."); of a contract, for a phrase with no verb of its own.
const NOT_EARLIER = new RegExp(`\\b(?:${COMING}|events?|alert|presentation|transcript|webcast|podcast|video|delays?|postpones?|${OTHERS})(?!\\w)`, "i");
const NOT_EARLIER_BARE = /\b(?:contracts?|orders?|awards?|secures?|wins?|acquires|acquired|(?:on\s+)?pace|on\s+track)\b/i;
const TENTATIVE = /\b(?:preliminary(?!\s+(?:agreement|approval|injunction|settlement)\b)|prelim|pre\s?announce[sd]?|provisional|estimated|flash\s+(?:\S+\s+){0,4}(?:results|revenues?|figures))\b/i;
const STILL_EXPECTED = /(?<!\b(?:than|as)\s+)\b(?:expected|anticipated|projected)\b/i;
const OTHER_RESULTS = /\b(?:annual|general|special|extraordinary|shareholders?'?|stockholders?'?)\s+meeting\b|\bagm\b|\begm\b|\bvot(?:es?|ing)\b|\b(?:tender|exchange|rights)\s+offer(?:ing)?\b|\b(?:consent|proxy)\s+solicitation\b|\bdutch\s+auction\b|\bpro\s+forma\b/i;
const TRIAL = /\b(?:trials?|stud(?:y|ies)|clinical|patients?|survey|pilot)\b/i;
const OF_MONEY = /\b(?:quarter|q[1-4]|[1-4]q\d*|fiscal|financial|operating|consolidated|earnings|revenues?)\b/i;
const NOT_DOCUMENT = /\b(?:notices?|regarding|revis\w+|correct\w+|amend\w+|forecasts?|outlook|differences?|presentation|slides?|briefing|supplement\w*|explanat\w+|materials?|dates?|call|webcast|transcript|invit\w+|delay\w*|postpon\w*|restat\w*|reliance|withdr\w+|board|warning|to|will)\b/i;
const OF_SOMETHING = /(?:^|\s)(?:of|on|in|for|with|from|and|about|between|its|the)\s*$/i;

// What may follow. After "results": the end of the clause, a comma, or a word that goes on about them; never a call, a day, a
// file or a filing within three words of it, and no guidance ("Earnings and Revenue Guidance").
const RAISES = "raises|lifts|reaffirms|confirms|maintains|updates|provides|issues|introduces|expects";
const AFTER_RESULTS = new RegExp("^\\s*(?:$|[,([!.]|(?:and|&|plus|with|as|amid|despite|driven|highlighted|led|reflecting|showing|featuring|including|in\\s+line|above|while|following|under|up|down"
  + `|${RAISES})(?!\\w))`, "i");
const EVENT_WORD = `(?<!\\bto\\s)dates?|calls?|teleconference|webcast|webinar|livestream|briefing|publication|presentation|slides?|deck|transcript|supplement\\w*|advisory|schedule|timing|dial|embargo|sec|edgar|sedar|video|podcast`
  + `|${WEEKDAY}|today|tomorrow|(?:next|this)\\s+week|(?:before|after)\\s+(?:the\\s+)?(?:market|close|open)|${MONTH_DAY}`;
const EVENT_AFTER = new RegExp(`^(?!\\s*(?:(?:,|and|&)\\s*)*(?:holds|hosts|schedules)\\b)[\\s,([]*(?:(?:and|&|plus|with)\\s+)?(?:[^\\s,;]+\\s+){0,3}?(?:${EVENT_WORD})(?!\\w)`, "i");
const EVENT_NEXT = new RegExp(`^(?:[^\\s,;]+\\s+){0,2}?(?:${EVENT_WORD})(?!\\w)`, "i");
const GUIDANCE_AFTER = new RegExp(`^\\s*(?:and|&|,)\\s+(?!(?:${RAISES})\\b)(?:[^\\s,;]+\\s+){0,3}?(?:revenues?|sales|earnings|ebitda|eps|margin|profit|income)\\s+(?:${GUIDANCE_WORD})\\b`, "i");
const EARNINGS_AFTER = new RegExp(`^(?:\\s+per\\s+share)?(?:\\s+growth)?(?:\\s+of\\s+${SUM}(?:\\s+per\\s+share)?)?`, "i");
const afterResults = (after) => AFTER_RESULTS.test(after) && !EVENT_AFTER.test(after) && !GUIDANCE_AFTER.test(after);
// After "earnings" the bare "and Guidance" is guidance too.
const afterEarnings = (after) => { const rest = after.slice(EARNINGS_AFTER.exec(after)[0].length); return afterResults(rest) && !new RegExp(`^\\s*(?:and|&)\\s+(?:${GUIDANCE_WORD})\\b`, "i").test(rest); };
const NOT_AFTER_REVENUE = new RegExp(`^[\\s(]*(?:(?:and|&)\\s+(?!(?:${RAISES})\\b)(?:\\S+\\s+){0,3}?)?(?:${GUIDANCE_WORD}|run|backlog|opportunit\\w+|pipeline|potential|recognition|officer|model|streams?|contracts?|orders?|preliminary|call|webcast|presentation)\\b`
  + "|^\\s+(?:growth\\s+)?(?:of\\s+|up\\s+)?(?:approximately|approx|about|around|between|at\\s+least|on|in\\s+(?:the\\s+|a\\s+)?range|to(?!\\s+(?:us|c|a|hk|nt|rmb)?[$€£¥]?\\d))\\b", "i");
const AFTER_REVENUE = new RegExp(`^\\s*(?:$|[,([!.]|(?:and|&|with|as|amid|despite|driven|led|while|yoy|y\\/y|year\\s+over\\s+year|${RAISES})(?!\\w)|(?:to|by|from)\\s+${SUM})`, "i");
const afterRevenue = (after) => !NOT_AFTER_REVENUE.test(after) && !EVENT_AFTER.test(after) && (AFTER_REVENUE.test(after) || MOVED.test(after));
// A row of an event calendar opens with its day: "May 8, 2030 5:00 PM EDT : ...".
const EVENT_ROW = new RegExp(`^\\s*(?:${MONTH}\\s+\\d{1,2},?\\s+20\\d\\d|\\d{1,2}\\s+${MONTH}\\s+20\\d\\d|20\\d\\d-\\d\\d-\\d\\d)\\b`, "i");

// The words with which a title reports results in the wider wording -> { phrase, revenue, bare } | null. day: the title's own day
// ("YYYY-MM-DD", optional): revenue of a period that has not ended by then is still to come.
function reported(title, day = null) {
  const t = spaced(title);
  if (!t || EVENT_ROW.test(String(title)) || OTHER_RESULTS.test(t) || TENTATIVE.test(t)) return null;
  const parts = t.split(/(\s*;\s*|\s+[-–—|]+\s+|:\s+)/);
  const real = (hit, before) => hit && !NOT_EARLIER.test(before) && !(hit.bare && NOT_EARLIER_BARE.test(before)) && !(hit.revenue && toCome(hit.phrase, day)) ? hit : null;
  let before = "";
  for (let i = 0; i < parts.length; i += 2) {
    const c = parts[i], next = parts[i + 1] && !parts[i + 1].includes(";") ? parts[i + 2] : "";
    const hit = STILL_EXPECTED.test(c) || /\bmonthly\b/i.test(c) || EVENT_NEXT.test(next) ? null : real(clausePhrase(c, TRIAL.test(t), NOT_DOCUMENT.test(t)), before);
    if (hit) return hit;
    before += `${c} `;
  }
  const m = REPORTED_APART.exec(t);
  if (!m || !namesPart(noMonth(m[1])) || STILL_EXPECTED.test(t) || /\bmonthly\b/i.test(t)) return null;
  const at = t.slice(0, m.index), after = t.slice(m.index + m[0].length);
  return !NOT_BEFORE_VERB.test(at) && MOVED.test(after) && afterRevenue(after.replace(REVENUE_SUM, "")) ? real({ phrase: m[1], revenue: true }, at) : null;
}
const reportedPhrase = (title, day) => reported(title, day)?.phrase ?? null;

// One clause -> { phrase, revenue, bare } | null.
function clausePhrase(c, trial, notDocument) {
  for (const m of c.matchAll(REPORTED)) {
    const before = c.slice(0, m.index), after = c.slice(m.index + m[0].length);
    const [, verb, lead, what, tail] = m;
    if ((/^reporting$/i.test(verb) ? NOT_BEFORE : NOT_BEFORE_VERB).test(before)) continue;
    const revenue = /^revenue/i.test(what);
    let later = "";
    if (revenue) {
      if (NOT_AFTER_REVENUE.test(tail + after) || /\b(?:first|initial)[\s,]*$/i.test(lead)) continue;
      let rest = after.slice(REVENUE_SUM.exec(after)[0].length);
      const at = tail ? null : REVENUE_IN.exec(rest);
      if (at) { later = at[1]; rest = rest.slice(at[0].length).replace(REVENUE_SUM, ""); }
      if (!afterRevenue(rest)) continue;
    } else if (!(/^earnings$/i.test(what) ? afterEarnings : afterResults)(after)) continue;
    const phrase = `${lead}${what}${tail} ${later}`.trim(), period = noMonth(phrase);
    if ((trial && !OF_MONEY.test(phrase)) || EVENT_DAY.test(phrase) || (!revenue && ONLY_MONTHS.test(phrase))) continue;
    // No period at all: only the bare "Announces Financial Results".
    if (names(period) || NAMES_LOOSELY.test(period) || (/\bfinancial results$/i.test(phrase) && period === phrase && !after.trim())) return { phrase, revenue };
  }
  for (const m of c.matchAll(PERIOD_FIRST)) {
    const before = c.slice(0, m.index), after = c.slice(m.index + m[0].length);
    // "Another Company's Q2 Revenue ..." is not this company's.
    if (!namesPart(m[1]) || NOT_BEFORE.test(before) || /['’]s?\s*$/.test(before)) continue;
    if (MOVED.test(after) && afterRevenue(after.replace(REVENUE_SUM, ""))) return { phrase: m[0].trim(), revenue: true, bare: true };
  }
  const f = ATTAINED_FIRST.exec(c);
  if (f && namesPart(f[2]) && !NOT_BEFORE.test(c.slice(0, f.index)) && !/\bfirst[\s,]*$/i.test(f[2])) {
    const after = c.slice(f.index + f[0].length), sum = REVENUE_SUM.exec(after)[0];
    const stated = /\bof\b/i.test(sum) || MOVED.test(after) || new RegExp(`^\\s+(?:to|by)\\s+${SUM}`, "i").test(after);
    if ((stated || /^(?:achieves|records|generates)$/i.test(f[1])) && afterRevenue(after.slice(sum.length))) return { phrase: `${f[2]}revenue`, revenue: true };
  }
  const a = ATTAINED.exec(c);
  if (a && !NOT_BEFORE.test(c.slice(0, a.index)) && !/\bfirst[\s,]*$/i.test(a[1]) && !NOT_BEFORE.test(a[2]) && !OUTLOOK.test(a[2]) && !NOT_AFTER_REVENUE.test(a[2]) && namesPart(a[3])
    && !new RegExp(`^\\s+(?:of|for|from|${GUIDANCE_WORD})\\b`, "i").test(c.slice(a.index + a[0].length))) return { phrase: a[3], revenue: true };
  const l = ATTAINED_LAST.exec(c);
  if (l && !NOT_BEFORE_VERB.test(c.slice(0, l.index))) return { phrase: l[0], revenue: false };
  const d = notDocument ? null : DOCUMENT.exec(c);
  // Only a company's name may stand before it, and a year still "ending" needs the part of it that is over.
  return d && (/^summary\s+of\s*$/i.test(d[1]) || !OF_SOMETHING.test(d[1])) && (/ed/i.test(d[3]) || NAMES_QUARTER.test(d[2]) || NAMES_HALF.test(d[2])) ? { phrase: d[0].slice(d[1].length), revenue: false } : null;
}

// Whether the named period of a revenue phrase had not ended on day. A fiscal year, when the phrase says so, may run up to a year ahead.
function toCome(phrase, day) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(day || ""))) return false;
  const s = fiscalYear(spaced(phrase)), [year, month] = String(day).split("-").map(Number);
  const end = endDay(s);
  if (end) return end > day;
  const p = halfPeriod(s) || parsePeriod(s) || yearPeriod(s) || (/(?<![$€£¥.,\d])20\d\d(?![.,]?\d)/.test(s) ? { q: 4, fy: Number(/(?<![$€£¥.,\d])20\d\d(?![.,]?\d)/.exec(s)[0]) } : null);
  if (!p) return false;
  if (/\bfiscal\b|\bfy/i.test(s)) return p.fy > (NAMES_QUARTER.test(s) || p.part ? year + 1 : year);
  return p.fy > year || (p.fy === year && month <= (p.part ? PART_MONTH[p.part] : p.q * 3));
}

// -> "first" | "wider" | null: how a title reads as a results release.
const releaseWording = (title, day = null) => (firstWording(title) ? "first" : reported(title, day) ? "wider" : null);
export const isResultsReleaseTitle = (title, day = null) => releaseWording(title, day) != null;


const NOTICE = /\b(?:to|will)\s+(?:report|announce|release|host)\b[^;]{0,120}\b(?:results|earnings)\b|\b(?:results|earnings)\s+(?:conference\s+)?call\b|\bearnings\s+(?:release\s+)?dates?\b/i;
// More wordings of a coming date, taken only when the title itself gives the day: the text's first date is often the notice's own.
const QUARTER_OR_YEAR = "\\b(?:quarter|q[1-4]|full\\s+year|fiscal\\s+year)\\b";
const NOTICE_WIDER = new RegExp("\\b(?:to|will)\\s+(?:issue|publish|provide|share|post|hold|file)\\b[^;]{0,120}\\b(?:results|earnings)\\b"
  + "|\\b(?:announces|sets|updates|confirms|changes|moves)\\b[^;]{0,60}\\b(?:date|timing|time)\\b[^;]{0,120}\\b(?:results|earnings)\\b"
  + `|\\b(?:sets|schedules|announces|to\\s+(?:host|hold))\\b[^;]{0,80}(?:${QUARTER_OR_YEAR}[^;]{0,60}\\b(?:conference\\s+call|earnings\\s+webcast)\\b|\\bconference\\s+call\\b[^;]{0,60}${QUARTER_OR_YEAR})`, "i");
const TITLE_DAY = new RegExp(`\\b${MONTH}\\s+\\d{1,2}(?:st|nd|rd|th)?\\b|\\b20\\d\\d-\\d\\d-\\d\\d\\b`, "i");
export function isNoticeTitle(title) {
  const t = String(title || "");
  return !isResultsReleaseTitle(t) && (NOTICE.test(t) || (TITLE_DAY.test(t) && NOTICE_WIDER.test(spaced(t)) && !OTHER_RESULTS.test(t)));
}

// The opening of a release document (a 6-K's EX-99.1) -> null, or how it reads as results: { wider, phrase, statement, end }.
// A line that reads as a results title counts. Lines are read apart, so a later "expects" sentence does not undo the headline.
// The wider wording takes only a headline (short, not a sentence), which may run over two or three lines: the lines that name
// the period win ("Announces Financial Results" / "for the Six Months Ended June 30, 2026"). It takes none when the opening
// calls its results preliminary, or gives a coming date first. statement: the heading of interim financial statements for some
// months, which follow a release more often than they are one; end: the day those months ended, or null. day: as in reported().
const HEADLINE_CHARS = 250;
const STATEMENT = /\b(?:(?:unaudited|interim|condensed|consolidated)\s+){2,}(?:financial\s+(?:statements|information|report)|statements\s+of\s+\w+)\b[^.;]{0,200}?\b(?:(?:three|six|nine)\s+(?:and\s+(?:six|nine)\s+)?months?|half\s+year)\s+(?:periods?\s+)?ended\b[^.;]{0,40}/i;
const NOT_STATEMENT = /\b(?:consider\w*|approv\w+|be|will|includ\w+|incorporat\w+|prospectus|offering|meeting|notice|publish\w*|announces?|date|review(?:ed)?|discussion|together|read)\b/i;
const NOT_RESULTS_PAPER = /\b(?:board\s+meeting|meeting\s+of\s+(?:the\s+)?board|(?:public|registered|direct|share|rights|notes?)\s+offering|prospectus|notice\s+of|profit\s+warning)\b/i;
const EVENT_LINE = new RegExp(`^(?:(?:announcement|reporting|release|publication|conference|earnings|results|live|and|the)\\s+)*(?:${EVENT_WORD.replace(`|${MONTH_DAY}`, "")})(?!\\w)`, "i");
const PAPER_LINE = /\b(?:presentation|webcast|conference\s+call|slides?|transcript|meeting|calendar)\b/i;
// "Preliminary" or "estimated" next to the figures; not "in line with the preliminary figures of ...", nor "an estimated 2 million customers".
const TENTATIVE_FIGURES = new RegExp("(?<!\\b(?:with|to|than|from|confirms?|above|versus|exceed\\w*)\\s+(?:(?:the|its|our)\\s+)?(?:previously\\s+(?:announced|published)\\s+)?)\\b(?:preliminary|prelim|provisional|estimated|flash)\\s+(?:[\\w&]+\\s+){0,5}?(?:results|revenues?|figures|earnings|financial)\\b"
  + "|\\b(?:results|revenues?|figures|information|data)\\b[^.;]{0,40}\\b(?:is|are|remains?)\\s+(?:\\w+\\s+){0,2}?(?:preliminary|provisional|estimates?)\\b", "i");
export function readOpening(text, chars = 600, day = null) {
  const head = String(text || "").slice(0, chars);
  const lines = head.split(/\n+/).map((line) => line.replace(/\s+/g, " ").trim()).filter(Boolean);
  const first = lines.find(firstWording);
  if (first) return { wider: false, phrase: reportedPhrase(first), statement: false, end: null };
  if (TENTATIVE_FIGURES.test(spaced(head))) return null;
  const joined = (i, n) => (i + n <= lines.length ? lines.slice(i, i + n).join(" ") : "");
  const short = (line) => line && line.length <= HEADLINE_CHARS && !/[^.]\.$/.test(line);
  const headline = (line) => (short(line) && !isNoticeTitle(line) ? line : "");
  for (let i = 0; i < lines.length; i++) {
    if (short(lines[i]) && isNoticeTitle(lines[i])) return null;
    const found = [1, 2, 3].map((n) => [n, reportedPhrase(headline(joined(i, n)), day) || (i < 6 ? barePhrase(headline(joined(i, n)), lines) : null)]).filter(([, phrase]) => phrase);
    const hit = found.find(([, phrase]) => names(phrase) || /20\d\d/.test(phrase)) || found[0];
    // "Announces Half-Year 2026 Results" / "Reporting Date": the next line says what it is.
    if (hit) return EVENT_LINE.test(lines[i + hit[0]] || "") ? null : { wider: true, phrase: hit[1], statement: false, end: null };
  }
  const all = spaced(head);
  if (OTHER_RESULTS.test(all) || NOT_RESULTS_PAPER.test(all)) return null;
  for (let i = 0; i < lines.length; i++) {
    for (let n = 1; n <= 4; n++) {
      const line = spaced(headline(joined(i, n))), st = NOT_STATEMENT.test(line) ? null : STATEMENT.exec(line);
      if (st) return { wider: true, phrase: st[0], statement: true, end: endDay(st[0]) };
    }
  }
  return null;
}
export const opensAsResults = (text, chars) => readOpening(text, chars) != null;
// The phrase of a headline without a verb, with its year, on a paper that is no deck, call or meeting -> string | null.
function barePhrase(line, lines) {
  const t = spaced(line);
  if (!t || t.length > 140 || OTHER_RESULTS.test(t) || TENTATIVE.test(t) || TRIAL.test(t) || STILL_EXPECTED.test(t) || EVENT_ROW.test(line) || lines.some((l) => l.length <= 100 && PAPER_LINE.test(l))) return null;
  const c = t.split(/\s*;\s*|\s+[-–—|]+\s+|:\s+(?!.*\bresults\b)/i)[0].replace(/:\s+/g, " ");
  const m = BARE_HEADLINE.exec(c);
  if (!m || OF_SOMETHING.test(m[1]) || /\b(?:drill\w*|tests?|safety|production|deliver\w+|sales|field)\s*$/i.test(m[1]) || /['’]s?\s/.test(m[1]) || NOT_BEFORE.test(m[1]) || NOT_DOCUMENT.test(t) || EVENT_DAY.test(m[2]) || !afterResults(c.slice(m[0].length))) return null;
  return (namesPart(m[2]) || /\byear\s+ended\b|\binterim\b|\bsemi\s?annual\b/i.test(m[2])) && /20\d\d|\bfy\s?'?\d\d\b|\b\dq\d\d\b/i.test(m[2]) && !ONLY_MONTHS.test(m[2]) ? m[2] : null;
}

// A date notice: the half year or nine months its words next to "results" or "earnings" name (halfPeriod's answer or null). Its own
// day is taken out first, so that no year is read from it; an "Interim CEO" is no interim period.
const NOTICE_DAY = new RegExp(`(?<!\\bend(?:ed|ing)\\s+)\\b(?:${MONTH_DAY}(?:,?\\s+20\\d\\d)?|20\\d\\d-\\d\\d-\\d\\d)`, "gi");
const NOTICE_WORDS = new RegExp(`((?<!\\w)${LEAD}{0,16})(?:results|earnings)\\b(${TAIL})`, "i");
export function noticePeriod(title, { refDate = null } = {}) {
  const m = NOTICE_WORDS.exec(spaced(spaced(title).replace(NOTICE_DAY, " ")));
  return m && halfPeriod(`${m[1]}results${m[2]}`, { refDate });
}
// The title of a notice without the old day of a moved date: "... from August 12 to August 20" -> "... to August 20".
const OLD_DAY = new RegExp(`\\bfrom\\s+(?:${WEEKDAY},?\\s+)?${MONTH_DAY}(?:,?\\s+20\\d\\d)?,?\\s+to\\s+(?=(?:${WEEKDAY},?\\s+)?${MONTH_DAY})`, "i");
export const noticeText = (title) => String(title || "").replace(OLD_DAY, "to ");

// A release title of the wider wording that is no news: an old page seen late (a source just added lists years of them). Its
// own date is more than OLD_DAYS before it was first seen; or it has none and ingest set it aside with a batch of old pages, or
// it names a period long over. An undated title may end in its own day ("... 2030 01 27"); one that names no later year than the
// last ("2025", "FY25", "4Q25") is old from July on. A title of the first wording is taken whatever its date.
export const OLD_DAYS = 14;
const OLD_PAGES = new Set(["archive_seed", "undated_burst"]);
const YEARS = /(?<![\w$€£¥.,])20\d\d(?![\w%]|[.,]\d)|(?<!\w)(?:[fc]y\s?'?|[1-4]q|[12]h|[qh][1-4]\s?')(?:20)?\d\d(?![\w%])/gi;
export function notNews(row) {
  const seen = Date.parse(row?.nm_first_seen || row?.ingested_at || "");
  if (releaseWording(row?.title) !== "wider") return false;
  const own = /\b(20\d\d)[\s-](\d\d)[\s-](\d\d)\s*$/.exec(String(row.title));
  const pub = Date.parse(row.published || (own ? own.slice(1).join("-") : ""));
  if (Number.isFinite(pub) && seen - pub > OLD_DAYS * DAY) return true;
  if (!Number.isFinite(pub) && OLD_PAGES.has(row.skip_reason)) return true;
  if (!Number.isFinite(seen)) return false;
  const at = new Date(seen), year = at.getUTCFullYear();
  const latest = Math.max(...[...String(row.title).matchAll(YEARS)].map((m) => 2000 + Number(m[0].slice(-2))));
  if (!Number.isFinite(pub) && latest > 0 && latest < (at.getUTCMonth() >= 6 ? year : year - 1)) return true;
  const p = releasePeriod({ title: row.title, refDate: at.toISOString().slice(0, 10) });
  if (!p) return false;
  // A fiscal year can be a year ahead of the calendar; the last part of a year is reported in the next one.
  const last = p.q === 4 || p.part === "H2";
  return p.fy > year + 1 || p.fy < year - 1 || (p.fy === year - 1 && !last && at.getUTCMonth() >= 4);
}


// --- Classification -------------------------------------------------------------------------------
// -> { role: "release" | "notice", src: "sec" | "ir", form, wider?, filed?, kind_hint?, last_status? } or { ignored: reason }.
export function classifyItem(item) {
  const key = String(item?.source_key || "");
  if (key.startsWith("edgar_")) {
    const p = parseFilingTitleE(item?.title);
    if (!p) return { ignored: "not_filing" };
    if (p.form === "8-K" || p.form === "8-K/A") {
      if (p.items == null) return { ignored: "unknown_items", form: p.form };
      return p.items.includes("2.02") ? { role: "release", src: "sec", form: p.form, filed: p.filed } : { ignored: "not_results", form: p.form };
    }
    if (p.form === "6-K" || p.form === "6-K/A") return { role: "release", src: "sec", form: p.form, filed: p.filed, kind_hint: "6k", last_status: "needs_check" };
    if (PERIODIC_FORMS.includes(p.form)) return { role: "release", src: "sec", form: p.form, filed: p.filed, kind_hint: "periodic" };
    return { ignored: "other_form" };
  }
  const wording = releaseWording(item?.title, String(item?.published || item?.nm_first_seen || item?.ingested_at || "").slice(0, 10));
  if (wording) return { role: "release", src: "ir", form: null, ...(wording === "wider" ? { wider: true } : {}) };
  if (isNoticeTitle(item?.title)) return { role: "notice", src: "ir", form: null };
  return { ignored: "not_earnings" };
}

// --- Fiscal periods -------------------------------------------------------------------------------
const QWORD = "(first|second|third|fourth|1st|2nd|3rd|4th)";
const QNUM = { first: 1, second: 2, third: 3, fourth: 4, "1st": 1, "2nd": 2, "3rd": 3, "4th": 4 };
const qOf = (w) => QNUM[String(w).toLowerCase()];
const yearOf = (y) => (String(y).length === 2 ? 2000 + Number(y) : Number(y));
// [regex, (match) -> { q, fy } | null]; the earliest match in the text wins, ties go to the earlier row.
const GAP = `[\\s${DASHES}]+`;   // "third quarter", "third-quarter"
const PERIOD_RULES = [
  [new RegExp(`\\b${QWORD}${GAP}quarter\\s+(?:of\\s+)?(?:fiscal\\s+(?:year\\s+)?)?(20\\d\\d)\\b`, "i"), (m) => ({ q: qOf(m[1]), fy: yearOf(m[2]) })],
  [new RegExp(`\\b${QWORD}${GAP}quarter\\s+(?:of\\s+)?FY\\s?'?(20\\d\\d|\\d\\d)\\b`, "i"), (m) => ({ q: qOf(m[1]), fy: yearOf(m[2]) })],
  [new RegExp(`\\bfiscal\\s+(?:year\\s+)?(20\\d\\d)\\s+${QWORD}${GAP}quarter\\b`, "i"), (m) => ({ q: qOf(m[2]), fy: yearOf(m[1]) })],
  [new RegExp(`\\b(?:fiscal\\s+)?(20\\d\\d)\\s+${QWORD}${GAP}(?:fiscal\\s+)?quarter\\b`, "i"), (m) => ({ q: qOf(m[2]), fy: yearOf(m[1]) })],
  [new RegExp(`\\b${QWORD}${GAP}fiscal\\s+quarter\\s+(?:of\\s+)?(?:fiscal\\s+)?(20\\d\\d)\\b`, "i"), (m) => ({ q: qOf(m[1]), fy: yearOf(m[2]) })],
  [/\bQ([1-4])\s*(?:FY\s?)?'?(20\d\d|\d\d(?!\s?%))\b/i, (m) => ({ q: Number(m[1]), fy: yearOf(m[2]) })],
  [/\bQ([1-4])[-\u2010-\u2013](20\d\d)\b/i, (m) => ({ q: Number(m[1]), fy: yearOf(m[2]) })],
  [/\b([1-4])Q\s?(?:FY\s?)?'?(20\d\d|\d\d(?!\s?%))\b/i, (m) => ({ q: Number(m[1]), fy: yearOf(m[2]) })],
  [/\b(?:fourth\s+quarter\s+and\s+)?(?:full[\s-]year|fiscal(?:\s+year)?|year[\s-]end(?:ed)?)\s+(20\d\d)\b/i, (m) => ({ q: 4, fy: yearOf(m[1]) })],
  // A quarter word with no year: the reference date's year (a fourth quarter reported in January-April
  // belongs to the year before). Needs refDate.
  [new RegExp(`\\b${QWORD}${GAP}(?:fiscal\\s+)?quarter\\b`, "i"), (m, ref) => {
    if (!ref) return null;
    const q = qOf(m[1]);
    const [y, mo] = ref.split("-").map(Number);
    return { q, fy: q === 4 && mo <= 4 ? y - 1 : y };
  }],
];
export const PERIOD_SCAN_CHARS = 3000;

// -> { q, fy, label, key } | null. refDate: "YYYY-MM-DD" (needed only for a quarter with no year).
// title (optional) is read first, then the first PERIOD_SCAN_CHARS characters of text.
export function parsePeriod(text, { refDate = null, title = null } = {}) {
  const best = firstPeriod(`${title ? `${title}\n` : ""}${String(text ?? "").slice(0, PERIOD_SCAN_CHARS)}`, refDate);
  return best ? { q: best.q, fy: best.fy, label: best.label, key: `FY${best.fy}Q${best.q}` } : null;
}
// The earliest quarter or full year a text names -> { index, q, fy, label } | null.
function firstPeriod(s, refDate) {
  const ref = /^\d{4}-\d{2}-\d{2}$/.test(String(refDate || "")) ? String(refDate) : null;
  let best = null;
  for (const [re, read] of PERIOD_RULES) {
    const m = re.exec(s);
    if (!m || (best && m.index >= best.index)) continue;
    const v = read(m, ref);
    if (!v || !v.q || !(v.fy >= 2000 && v.fy <= 2099)) continue;
    best = { index: m.index, q: v.q, fy: v.fy, label: m[0].replace(/\s+/g, " ").trim().slice(0, 80) };
  }
  return best;
}

// A report on a half year or nine months. It has no quarter, so its event is keyed by its date (R...) and labelled in words:
// "First half 2026", "Nine months of fiscal 2026", "Six months ended September 30, 2026".
const PART_QUARTER = { H1: 2, H2: 4, "9M": 3 };
const PART_NAME = { H1: "First half", H2: "Second half", "9M": "Nine months" };
const PART_MONTH = { H1: 6, H2: 12, "9M": 9 };
// "ended June 30, 2025 and 2026": the later year is the one reported.
const END_DAY = new RegExp(`\\bend(?:ed|ing)\\s+(?:(${MONTH})\\s+(\\d{1,2}),?\\s+(20\\d\\d)|(\\d{1,2})\\s+(${MONTH}),?\\s+(20\\d\\d))(?:\\s*(?:,|and|&)\\s*(20\\d\\d)\\b)?`, "i");
function endOf(s) {
  const m = END_DAY.exec(s);
  return m && { month: (m[1] || m[5]).replace(".", ""), mon: MONTHS[(m[1] || m[5]).slice(0, 3).toLowerCase()], day: Number(m[2] || m[4]), year: Math.max(Number(m[3] || m[6]), Number(m[7] || 0)) };
}
function endDay(s) {
  const e = endOf(s);
  return e && `${e.year}-${pad(e.mon)}-${pad(e.day)}`;
}
// "for the three and six months ended ..." is a quarter's report that names no quarter: it is read as the longer run of months.
const WITH_THREE = /\bthree\s+(?:months?\s+)?and\s+(?:the\s+)?(?=(?:six|nine)\s+months?\b)/gi;
// "the First Quarter of the Fiscal Year Ending March 31, 2027" -> "the First Quarter of fiscal 2027". A year that ends in January or February is
// often named for the year before: left as it is.
const YEAR_ENDING = new RegExp(`\\b(?:the\\s+)?(?:fiscal\\s+|financial\\s+)?year\\s+ending\\s+(?!jan|feb|\\d{1,2}\\s+(?:jan|feb))${MONTH_DAY},?\\s+(20\\d\\d)`, "gi");
const fiscalYear = (s) => s.replace(YEAR_ENDING, "fiscal $1");
// phrase: the reporting words of a title, or an event's label (never a whole text). refDate as in parsePeriod.
// -> { q: null, fy, part: "H1" | "H2" | "9M" | null, label, key: null } | null (it names a quarter or a full year, or no part of one).
export function halfPeriod(phrase, { refDate = null } = {}) {
  const s = fiscalYear(spaced(phrase)).replace(WITH_THREE, "");
  if (NAMES_QUARTER.test(s) || /\bfull\s+(?:fiscal\s+)?year\b|\byear\s+end|(?<!\bsemi\s+)\bannual\b/i.test(s)) return null;
  const months = /\b(?:(six|nine|6|9)\s+months?|([69])m)\b/i.exec(s)?.slice(1).find(Boolean).toLowerCase();
  const part = months ? (months === "nine" || months === "9" ? "9M" : "H1")
    : /\b(?:second|2nd)\s+(?:fiscal\s+)?half\b|\bh2\b|\b2h(?:\d{2}){0,2}\b/i.test(s) ? "H2"
      : NAMES_HALF.test(s) || /\binterim\b|\bsemi\s?annual\b/i.test(s) ? "H1" : null;
  if (!part) return null;
  const end = endOf(s);
  if (end && end.mon !== PART_MONTH[part]) {
    return { q: null, fy: end.year, part: null, label: `${months && part === "H1" ? "Six months" : PART_NAME[part]} ended ${end.month} ${end.day}, ${end.year}`, key: null };
  }
  const y = end?.year || /(?<![$€£¥.,\d])(20\d\d)(?![.,]?\d|\s?%)/.exec(s)?.[1] || /\b(?:[12]h|h[12]\s?'?|[fc]y\s?'?)(20\d\d|\d\d)\b(?!\s?%)/i.exec(s)?.[1];
  const [ry, rm] = /^\d{4}-\d{2}-\d{2}$/.test(String(refDate || "")) ? String(refDate).split("-").map(Number) : [];
  const fy = y ? yearOf(y) : ry ? (part === "H2" && rm <= 6 ? ry - 1 : ry) : null;
  return fy && { q: null, fy, part, label: `${PART_NAME[part]} ${/\bfiscal\b|\bfy/i.test(s) ? "of fiscal " : ""}${fy}`, key: null };
}

// A phrase with a year and no part of it ("2025 Results", "FY25 Results", "Results for the Year Ended December 31, 2025") -> as parsePeriod | null.
const YEAR_RESULTS = /\b(20\d\d)\s+(?:(?:annual|year\s+end|financial|operating|consolidated)\s+)*(?:results|earnings)\b|\b[fc]y\s?'?(20\d\d|\d\d)\b|\byear\s+ended\s+dec\w*\.?\s+\d{1,2},?\s+(20\d\d)\b|\byear\s+ended\s+\d{1,2}\s+dec\w*\.?,?\s+(20\d\d)\b/i;
const partOfYear = (s) => NAMES_QUARTER.test(s) || NAMES_HALF.test(s) || /\b(?:quarterly|monthly|interim|semi\s?annual)\b/i.test(s);
function yearPeriod(phrase) {
  const y = partOfYear(phrase) ? null : YEAR_RESULTS.exec(noMonth(phrase));
  const fy = y && yearOf(y[1] || y[2] || y[3] || y[4]);
  return fy && { q: 4, fy, label: `Full year ${fy}`, key: `FY${fy}Q4` };
}
// The period the reporting words themselves name, in the wider wording. "Quarterly Fiscal 2026 Results" names no quarter, and not the year;
// a run of months with its quarter in brackets, and no year beside it, is read by its months.
const phrasePeriod = (phrase, refDate) => halfPeriod(phrase, { refDate }) || (partOfYear(phrase) && !NAMES_QUARTER.test(phrase) ? null : parsePeriod(fiscalYear(phrase))) || yearPeriod(phrase)
  || (/\(/.test(phrase) ? halfPeriod(phrase.replace(/\([^)]*\)?/g, " "), { refDate }) : null);

// The period of a release: a half year or nine months when its reporting words name that and no quarter; else the period of the
// title; else, with a text, the same of the text's headline and then the text itself. title: null for a filing (its title names
// none). -> parsePeriod's or halfPeriod's answer.
export function releasePeriod({ title = null, text = null, refDate = null }) {
  const wider = title != null && releaseWording(title) === "wider", phrase = title ? reportedPhrase(title) : null;
  let p = phrase && (wider ? phrasePeriod(phrase, refDate) : halfPeriod(phrase, { refDate }));
  // In the wider wording the rest of the title may speak of another period ("... and Raises Fiscal 2027 Outlook").
  if (!p && title && !wider) p = parsePeriod(title) || (phrase && yearPeriod(phrase));
  const whole = (half) => {   // three and six months: the quarter the text names, when it is the one those months end with
    if (!half || half.key || !new RegExp(WITH_THREE.source, "i").test(spaced(phrase || headline?.phrase))) return half;
    const q = text == null ? null : parsePeriod(text, { refDate });
    return q && samePeriod({ period_key: q.key }, half) ? q : half;
  };
  const headline = text == null ? null : readOpening(text);
  if (p) return whole(p);
  if (text == null) return null;
  const quarter = phrase && (NAMES_QUARTER.test(phrase) || NAMES_YEAR.test(phrase) || /\bquarterly\b/i.test(phrase));
  if (headline?.phrase && !quarter) {
    const own = headline.wider ? phrasePeriod(headline.phrase, refDate) : halfPeriod(headline.phrase, { refDate });
    if (own) return whole(own);
  }
  return (!quarter && (phrase || headline?.wider) && textHalf(text, refDate)) || parsePeriod(text, { refDate });
}
// "... results for the first half of 2026 ... expects growth in the fourth quarter": the half year a text reports before it names any quarter.
const HALF_REPORTED = /\b(?:results|revenues?|earnings|figures|statements)\b[^.;]{0,100}?(?<!\band\s+)\b((?:(?:first|second|1st|2nd)\s+(?:fiscal\s+)?half|h[12]|half\s+year|(?:first\s+)?(?:six|nine)\s+months?)\b[^.;]{0,60})/i;
function textHalf(text, refDate) {
  const s = spaced(String(text).slice(0, PERIOD_SCAN_CHARS)), m = HALF_REPORTED.exec(s), q = firstPeriod(s, refDate);
  return m && (!q || m.index + m[0].length - m[1].length < q.index) ? halfPeriod(q ? s.slice(m.index + m[0].length - m[1].length, Math.min(m.index + m[0].length, q.index)) : m[1], { refDate }) : null;
}


// Whether an event is on the period p (releasePeriod): the same key, or one names a half year or nine months and the other the
// same or the quarter it ends with. One report comes as "First Half Results" and as "Second Quarter and First Half Results".
export function samePeriod(event, p) {
  if (!p) return false;
  if (p.key && event?.period_key === p.key) return true;
  const h = halfPeriod(event?.period_label);
  if (p.key) return Boolean(h?.part) && p.key === `FY${h.fy}Q${PART_QUARTER[h.part]}`;
  if (h && h.label.toLowerCase() === p.label.toLowerCase()) return true;
  return Boolean(p.part) && (event?.period_key === `FY${p.fy}Q${PART_QUARTER[p.part]}` || (h?.part === p.part && h.fy === p.fy));
}

// --- Call time ------------------------------------------------------------------------------------
const CALL_SENTENCE = /conference call|earnings call|webcast|call to discuss|will host a call/i;
const TIME_RE = /\b(\d{1,2})(?::(\d{2}))?\s*(a\.?\s?m\.?|p\.?\s?m\.?)\s*\(?\s*(ET|EST|EDT|E\.T\.|Eastern(?:\s+(?:Standard|Daylight))?(?:\s+Time)?|PT|PST|PDT|Pacific(?:\s+Time)?|CT|CST|CDT|Central(?:\s+Time)?|MT|MST|MDT|Mountain(?:\s+Time)?|UTC|GMT|BST|CET|CEST)?\b/i;
const DATE_RE = /\b(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(20\d\d))?\b/i;
const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const pad = (n) => String(n).padStart(2, "0");
export const CALL_SCAN_CHARS = 20_000;
export const ASSUMED_CALL_MINUTES = 30;

// The first month-day(-year) date of a sentence, as "YYYY-MM-DD", or null. With no year: the release's
// ET year, plus one when the date falls more than 2 days before the release date. Not a real date: null.
export function findDateInSentence(sentence, releaseEtDate) {
  const m = DATE_RE.exec(String(sentence || ""));
  if (!m) return null;
  const mon = MONTHS[m[1].slice(0, 3).toLowerCase()];
  const day = Number(m[2]);
  if (!mon || day < 1 || day > 31) return null;
  const rel = /^\d{4}-\d{2}-\d{2}$/.test(String(releaseEtDate || "")) ? String(releaseEtDate) : null;
  let year = m[3] ? Number(m[3]) : rel ? Number(rel.slice(0, 4)) : null;
  if (!year) return null;
  const real = (y) => { const d = new Date(Date.UTC(y, mon - 1, day)); return d.getUTCFullYear() === y && d.getUTCMonth() === mon - 1 && d.getUTCDate() === day; };
  if (!real(year)) return null;
  let date = `${year}-${pad(mon)}-${pad(day)}`;
  if (!m[3] && rel && date < addDays(rel, -2)) {
    year += 1;
    if (!real(year)) return null;
    date = `${year}-${pad(mon)}-${pad(day)}`;
  }
  return date;
}

// Hours a zone's wall clock is behind ET (PT 3, CT 1, MT 2), or a fixed UTC offset for the rest.
function zoneOf(z) {
  const s = String(z || "").toUpperCase().replace(/\./g, "");
  if (!s || s === "ET" || s.startsWith("E")) return { et: 0 };
  if (s.startsWith("P")) return { et: 3 };
  if (s.startsWith("C") && s !== "CET" && s !== "CEST") return { et: 1 };
  if (s.startsWith("M")) return { et: 2 };
  if (s === "UTC" || s === "GMT") return { utc: 0 };
  if (s === "BST" || s === "CET") return { utc: 1 };
  if (s === "CEST") return { utc: 2 };
  return { et: 0 };
}

// UTC ms of "h[:mm] am|pm [zone]" on an ET calendar date, or null.
function timeOn(date, m) {
  let h = Number(m[1]);
  const min = m[2] == null ? 0 : Number(m[2]);
  if (!(h >= 1 && h <= 12) || !(min >= 0 && min <= 59)) return null;
  const pm = /^p/i.test(m[3]);
  if (pm && h !== 12) h += 12;
  if (!pm && h === 12) h = 0;
  const z = zoneOf(m[4]);
  if (z.utc != null) {
    const [y, mo, d] = date.split("-").map(Number);
    return Date.UTC(y, mo - 1, d, h, min) - z.utc * HOUR;
  }
  let total = h * 60 + min + z.et * 60;
  let day = date;
  if (total >= 24 * 60) { total -= 24 * 60; day = addDays(date, 1); }
  return etToUtc(day, Math.floor(total / 60), total % 60);
}

// A notice's call time ("4:30 p.m. ET") on its date, as an ISO instant, or null ("after market close").
export function callAtOn(date, timeText) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || ""))) return null;
  const m = TIME_RE.exec(String(timeText || ""));
  const ms = m ? timeOn(date, m) : null;
  return ms == null ? null : new Date(ms).toISOString();
}

// Sentences: split at newlines and at ". " before a capital letter, except after an abbreviation
// ("p.m. Eastern", "Nov. 10", "Inc. The" stays split only when the word is not an abbreviation).
const ABBREV = /(?:^|[\s(])(?:a\.m|p\.m|a\.\s?m|p\.\s?m|e\.t|u\.s|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec|inc|corp|co|ltd|mr|ms|mrs|dr|no|st|vs)$/i;
export function callSentences(text) {
  const out = [];
  for (const line of String(text || "").slice(0, CALL_SCAN_CHARS).split(/\n+/)) {
    let from = 0;
    for (const m of line.matchAll(/\.\s+(?=[A-Z])/g)) {
      const before = line.slice(from, m.index);
      if (ABBREV.test(before)) continue;
      out.push(line.slice(from, m.index + 1));
      from = m.index + m[0].length;
    }
    out.push(line.slice(from));
  }
  return out.map((s) => s.trim()).filter(Boolean);
}

// -> { call_at, call_at_source: "release" | "assumed", webcast_url }. Reads only the sentences of the
// first CALL_SCAN_CHARS characters that speak of the call; a time outside release - 2 h ... release
// + 7 days is not taken. No usable time: release + 30 minutes, "assumed".
export function parseCallTime(text, { releaseAt } = {}) {
  const rel = typeof releaseAt === "number" ? releaseAt : Date.parse(releaseAt);
  if (!Number.isFinite(rel)) return { call_at: null, call_at_source: null, webcast_url: null };
  const relDate = etParts(rel).date;
  let callMs = null, webcast = null;
  for (const s of callSentences(text)) {
    if (!CALL_SENTENCE.test(s)) continue;
    if (webcast == null) {
      const u = /https:\/\/\S+/.exec(s);
      if (u) {
        const url = u[0].replace(/[.,;)]+$/, "");
        if (url.length <= 2000) webcast = url;
      }
    }
    if (callMs != null) continue;
    const t = TIME_RE.exec(s);
    if (!t) continue;
    const date = /\btoday\b/i.test(s) ? relDate : /\btomorrow\b/i.test(s) ? addDays(relDate, 1) : findDateInSentence(s, relDate) || relDate;
    const ms = timeOn(date, t);
    if (ms != null && ms >= rel - 2 * HOUR && ms <= rel + 7 * DAY) callMs = ms;
  }
  return callMs != null
    ? { call_at: new Date(callMs).toISOString(), call_at_source: "release", webcast_url: webcast }
    : { call_at: new Date(rel + ASSUMED_CALL_MINUTES * MIN).toISOString(), call_at_source: "assumed", webcast_url: webcast };
}

// --- Watch matching -------------------------------------------------------------------------------
const jsonList = (s) => {
  try { const v = JSON.parse(s); return Array.isArray(v) ? v.filter((x) => typeof x === "string") : []; } catch { return []; }
};

// An earnings_watch row with its JSON lists parsed (unparsable lists read as []).
export function parseWatchRow(row) {
  return { ...row, source_keys: jsonList(row?.source_keys_json), aliases: jsonList(row?.aliases_json), ir_hosts: jsonList(row?.ir_hosts_json),
    enabled: Number(row?.enabled ?? 1) === 1 };
}

const indexKey = (pipeline, sourceKey) => `${pipeline}|${sourceKey}`;
// Map "<pipeline>|<source_key>" -> watch (parsed) over the enabled rows; the first row (by id) wins a key.
// Detection only: a key makes its items candidates; it never makes a host fetchable.
export function watchIndex(rows) {
  const idx = new Map();
  for (const r of [...(rows || [])].sort((a, b) => Number(a.id) - Number(b.id))) {
    const w = r.source_keys ? r : parseWatchRow(r);
    if (!w.enabled) continue;
    for (const k of w.source_keys) if (!idx.has(indexKey(w.pipeline, k))) idx.set(indexKey(w.pipeline, k), w);
  }
  return idx;
}
// The watch an item of a pipeline belongs to: its source key in the watch's keys, same pipeline. Else null.
export const matchWatch = (idx, pipeline, sourceKey) => idx.get(indexKey(pipeline, String(sourceKey || ""))) || null;
