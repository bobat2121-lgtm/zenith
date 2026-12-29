// Portal (Eclipse, 2026-12-02): "Next up", the upcoming CORPORATE events of the next 30 days, per tab.
//   Coverage   the sheet calendar (calendar.generated.js) and graded date notices (calendar.js gradedNotices, one
//              read) for the covered tickers, plus expected earnings while EARNINGS is not off (one more read).
//              Kept: day dates (an estimate says "About") and part-of-month dates up to 20 days long ("Mid-December").
//              Left out: council agendas, open-item review dates, status events, context lines, coarse windows
//              (month, quarter, half, year, range), index-provider events (S&P, Nasdaq-100, Russell, MSCI, FTSE
//              rebalances, reconstitutions, inclusions), other third-party votes and conditional lines ("If ...").
//              Weekly entries fold into one footer line. Titles lose internal markers (a leading date, "(snake_case)",
//              "resolves:", "group:", "open_item:", "(event YYYY-MM-DD)") and keep the company's own words.
//              Review fixes (2026-12-02): an approximate row (part of a month, "About") stays only when it is a concrete
//              corporate event (CONCRETE); recurring wording ("weekly", "monthly", "each Monday") goes to the footer, not a
//              row; expectation targets ("By <date>: ...", guidance, "expects ... before year-end") are left out, while
//              dated company items (a maturity, an acceptance deadline, an agreement end, a milestone date) stay; one
//              name's same-day rows of one type merge into one (MERGE).
//   Auxiliary  date notices read from recent auxiliary items (title and stored excerpt, then the grader's why), with
//              the coverage calendar's own notice-date parser (calendar.js noticeDate): one bounded read, plus
//              expected earnings for auxiliary names while EARNINGS is not off. A date in the excerpt that is the
//              notice's own publication day (a wire dateline, a posting stamp) is never taken for the event's date
//              (eventDate): a later date, then the why, is read instead, and with none the notice has no row.
//   Earnings   (2026-12-03) Both tabs: an earnings row needs an announced day, and none stays once the results of its
//              period are out (ANNOUNCED, REPORTED below). Approximate rows of the other CONCRETE types are unchanged.
//              While EARNINGS is not off, Coverage also reads its recent graded results releases (one more bounded
//              read, COVERAGE_RELEASES_SQL) and the earnings read reaches OUT_DAYS back, for REPORTED only.
// Every read is a SELECT, bounded, and fails open (an error drops that part, never the page). Nothing is written.
import { html, coName, shortCompany, pic, initials, glyphKind } from "./portal-html.js";
import { noticeDate, occurrences, gradedNotices, plainText, PERIOD_END } from "./calendar.js";
import { CALENDAR } from "./calendar.generated.js";
import { addDays, etParts, etToUtc, weekdayOf } from "./et.js";
import { earningsOn } from "./earnings-mode.js";
import { earningsEntry } from "./earnings-calendar.js";
import { isResultsReleaseTitle, notNews, releasePeriod } from "./earnings-detect.js";

export const NEXT_DAYS = 30;
export const RAIL_ROWS = 8;
const TITLE_MAX = 90;        // a row title, cut at a word with "…"
const NOTICE_DAYS = 120;     // graded coverage notices first seen this far back (the brief's window)
const AUX_NOTICE_DAYS = 45;  // auxiliary items first seen this far back
export const AUX_NOTICE_LIMIT = 200;
export const AUX_WIDE_NOTICE_LIMIT = 100;
const DAY = 86_400_000;
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const MON3 = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WD = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

// --- Type ------------------------------------------------------------------------------------------
export const TYPES = ["Earnings", "Investor day", "Conference", "Meeting", "Event", "Deal", "Debt", "Dividend", "Shares", "Management", "Deadline"];
export const TONE = { Earnings: "gold", "Investor day": "gold", Conference: "blue", Meeting: "blue", Event: "blue", Deal: "blue", Management: "blue",
  Debt: "grey", Dividend: "grey", Shares: "grey", Deadline: "quiet" };
const TYPE_RULES = [
  ["Investor day", /\b(investor|analyst)\s+(day|webcast|update|event)\b|\bcapital markets day\b/i],
  ["Earnings", /\b(results|earnings|quarterly report|financial report)\b|\bQ[1-4]\b[^.;]*\b(call|print|report)\b|\b(?:(?:first|second|third|fourth)[- ](?:fiscal[- ])?quarter|full[- ]year)\b[^.;]*\bcall\b/i],
  ["Conference", /\b(conferences?|summits?|symposi(?:um|a)|expos?|forums?|fireside chats?)\b|\bCES\b/i],
  ["Meeting", /\b(annual (general )?meeting|special meeting|shareholders?'? meeting|stockholders?'? meeting|AGM|EGM)\b/i],
  ["Dividend", /\bdividends?\b/i],
  ["Debt", /\b(notes?|debentures?|term loan|loan|credit facility|debt)\b[^.;]*\b(matur\w*|due|repaid|refinanc\w*)\b|\bmatur(e|es|ity)\b/i],
  ["Deal", /\b(tender|acquisition|merger|acceptance period|business combination|closing|to close|deal)\b/i],
  ["Shares", /\b(lock-?up|conversions?|warrants?|resale|offering|reverse split|split|buyback|repurchase|PRSUs?|RSUs?)\b/i],
  ["Management", /\b(CEO|CFO|COO|CTO|chief \w+ officer|director|appoint\w*|resign\w*|becomes|joins|steps down|succeed\w*|advisory role|departs|departure)\b/i],
  ["Deadline", /\b(deadline|ends|expires?|expiry|milestone|due|by)\b/i],
];
export function eventType(text) {
  const s = String(text ?? "");
  for (const [t, re] of TYPE_RULES) if (re.test(s)) return t;
  return "Event";
}
// Concrete corporate event types: an approximate row is kept only as one of these.
export const CONCRETE = new Set(["Earnings", "Investor day", "Conference", "Meeting", "Deal", "Debt", "Dividend", "Shares", "Management"]);
// A later "; " clause of an entry stays only as an event of its own of these types (else it is explanation).
const CLAUSE_TYPES = new Set(["Dividend", "Management", "Earnings", "Meeting", "Deal", "Debt"]);
// Recurring wording: the entry belongs in the footer, not a row.
const RECUR_RE = /\b(?:weekly|monthly|bi-?weekly|(?:each|every)\s+(?:week|month|(?:sun|mon|tues|wednes|thurs|fri|satur)day))\b/i;
const WEEKDAY_RE = /\b(?:each|every)\s+(sun|mon|tues|wednes|thurs|fri|satur)day\b/i;
// An expectation or target, not a corporate event (checked on rows typed Event or Deadline only).
const EXPECT_RE = /\b(?:expects?|expected to|expectations?|guidance|guided|targets?|targeted|synerg(?:y|ies)|on track|aims? to|before year-end|by year-end|said on the)\b/i;
// Reported speech or a year-end aim is an expectation whatever its words look like ("said on the Q3 call ... expects").
const SAID_RE = /\bsaid on the\b|\b(?:before|by) year-end\b|\bon track to\b/i;

// --- Exclusions --------------------------------------------------------------------------------------
// "Russell" alone is a person's name ("appoints Russell Park as CFO"); the provider is "Russell 2000", "Russell indexes".
const INDEX_RE = /\b(S&P|Nasdaq[- ]100|Russell\s+(?:\d{3,4}|indexes|indices|index|US|Microcap|reconstitution|rebalanc\w*)|MSCI|FTSE|index provider)\b|\b(rebalanc\w*|reconstitut\w*|index inclusion)\b/i;
// Third-party bodies only: a company's own board committee is not someone else's vote.
const VOTE_RE = /\b(council|board of supervisors|commissioners|county board|legislature|parliament|senate|house|congress|congressional committee|(?:assembly|parliamentary|select|appropriations|judiciary) committee)\b[^.;]*\b(vote|votes|agenda|hearing|markup|consider)\b/i;
const IF_RE = /^\s*(if|a possible|possible|possibly)\b/i;
const DROP_KINDS = new Set(["council_agenda", "open_item_target", "open_item_expiry", "status_event", "thesis"]);
export const excluded = (text) => INDEX_RE.test(text) || VOTE_RE.test(text) || IF_RE.test(text);

// --- Titles ------------------------------------------------------------------------------------------
const MONTH_WORD = "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
const DATEISH = new RegExp(`\\b20\\d\\d-\\d\\d(?:-\\d\\d)?\\b|\\b${MONTH_WORD}\\b\\.?(?:\\s+\\d{1,2}(?:st|nd|rd|th)?)?(?:,?\\s+20\\d\\d)?|\\b(?:early|mid|late|end)\\b|\\babout\\b|\\bby\\b|\\b20\\d\\d\\b`, "gi");
const TIMEISH = /\b\d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?)(?:\s*(?:ET|EST|EDT|Eastern))?|\b\d{1,2}:\d{2}\s*(?:CET|ET|UTC|GMT|EST|EDT)?|\b(?:after|before) (?:the )?(?:market )?(?:close|open)\b/i;
const MARKERS = [
  /\(\s*event\s+20\d\d-\d\d-\d\d\s*\)/gi,                         // (event 2026-12-03)
  /\((?:[^()]*\b[a-z0-9]+_[a-z0-9_]+\b[^()]*)\)/g,               // (snake_case_ids), (open_item: x)
  /\((?:[^()]*\b\d{1,2}-\d{1,3}\b[^()]*)\)/g,                     // (routine, 10-20), score hints
  /\((?:[^()]*\brecord date\b[^()]*)\)/gi,                         // (record date 2026-11-20)
  /\b(?:resolves|group|floor|reason):[\w-]+(?:[./][\w-]+)*/gi,    // resolves:x, group:y
  /\bopen_item:\s*[\w-]+(?:[./][\w-]+)*/gi,                        // open_item: x
  /\b[a-z0-9]+_[a-z0-9_]+\b/g,                                     // a bare snake_case id
];

// titled(s) -> { title, full }: full is the whole text, only when the title is cut (the See all list shows it).
const titled = (s) => { const title = clip(s); return title === s ? { title } : { title, full: s }; };
// clip(s): at most TITLE_MAX characters, cut at a word boundary with "…".
export function clip(s, n = TITLE_MAX) {
  if (s.length <= n) return s;
  const cut = s.slice(0, n);
  const sp = cut.lastIndexOf(" ");
  return `${(sp > n * 0.6 ? cut.slice(0, sp) : cut.slice(0, n - 1)).replace(/[\s,;:.(-]+$/, "")}…`;
}
// A vote list ("Votes on: ...", "Proposals: ...") ends the title: the meeting is the event, its agenda is detail.
const VOTE_LIST_RE = /\s*\b(?:votes? on|to vote on|proposals?|agenda)\s*:.*$/i;

// cleanTitle(text) -> { title, full?, time }: the company's words without a leading date, internal ids or grading notes;
// the first "; " clause, then each later clause that is an event of its own (CLAUSE_TYPES: a CFO change after a
// dividend change), each up to its first sentence (later sentences are context), joined with "; ", cut to TITLE_MAX
// at a word. time: a time named in the leading date part ("17:00 CET").
export function cleanTitle(text) {
  let s = plainText(text);
  let time = null;
  // A leading "<date part>: " (a date, a part of a month, "About", "By", a time): dropped, its non-date words kept.
  const m = /^((?:[^:]|:(?=\d)){1,60}?):\s+/.exec(s);
  if (m && (DATEISH.test(m[1]) || /\b20\d\d\b/.test(m[1]))) {
    DATEISH.lastIndex = 0;
    const t = TIMEISH.exec(m[1]);
    if (t) time = t[0].replace(/\s+/g, " ");
    const words = m[1].replace(TIMEISH, " ").replace(DATEISH, " ").replace(/[,()~\d-]/g, " ")
      .replace(/\b(?:to|and|through|from|of|the|until|between|on|at)\b/gi, " ").replace(/\s+/g, " ").trim();
    s = `${/^[A-Za-z]{2}/.test(words) ? `${words}: ` : ""}${s.slice(m[0].length)}`;
  }
  DATEISH.lastIndex = 0;
  for (const re of MARKERS) s = s.replace(re, " ");
  s = s.replace(/\s+([,.;:])/g, "$1").replace(/\(\s*\)/g, " ").replace(/\s+/g, " ").trim();
  s = s.replace(/^[:;,.\s-]+/, "").replace(/:\s*[.;,:]+\s*/g, ": ");
  // Each "; " clause up to its first ". " (not inside an abbreviation such as "Inc." or "U.S.").
  const parts = [];
  for (let c of s.split(/\.?;\s+/)) {
    const cut = /\.\s+(?=[A-Z(])/.exec(c);
    if (cut && cut.index > 8) c = c.slice(0, cut.index);
    // "<words>: <a date phrase>, ..." keeps the words only ("Q2 FY2027 results: early to mid December 2026, ...").
    const lead = /^([^:]{3,80}):\s+(?:about\s+)?(?:(?:early|mid|late|end)\b|\d{4}-\d\d|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b)/i.exec(c);
    if (lead) c = lead[1];
    const votes = !parts.length && VOTE_LIST_RE.test(c);
    if (votes) c = c.replace(VOTE_LIST_RE, "");
    c = c.replace(/^[\s.,;:]+|[\s.,;:]+$/g, "").trim();
    // A later clause: kept only as an event of its own, never as explanation ("Per the 8-K, the bidder may ...").
    if (c.length >= 3 && (!parts.length || CLAUSE_TYPES.has(eventType(c)))) parts.push(c);
    if (votes) break;   // the clauses after a vote list are the list
  }
  s = parts.join("; ");
  if (s) s = s[0].toUpperCase() + s.slice(1);
  return { ...titled(s), time };
}

// --- Dates -------------------------------------------------------------------------------------------
const spanDays = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY) + 1;
const part = (d) => (d <= 10 ? "early" : d <= 20 ? "mid" : "late");
const PART_RANK = { early: 0, mid: 1, late: 2 };
// The order of part-of-month groups (one key per label): the month, then the part it ends in, then the part it starts
// in ("Early-December", "Early to mid-December", "Mid-December", ...), so each label is one run under one heading.
export function partKey(start, end) {
  return `${start.slice(0, 7)}|${PART_RANK[part(Number(end.slice(8, 10)))]}|${PART_RANK[part(Number(start.slice(8, 10)))]}`;
}

// "Mid-December", "Early to mid-December" for a part-of-month span.
export function partLabel(start, end) {
  const [y, m, d1] = start.split("-").map(Number);
  const d2 = Number(end.slice(8, 10));
  const a = part(d1), b = part(d2);
  const month = MONTHS[m - 1];
  void y;
  const w = a === b ? a : `${a} to ${b}`;
  return `${w[0].toUpperCase()}${w.slice(1)}-${month}`;
}

// --- Earnings: announced days only, none once the results are out -------------------------------------
// ANNOUNCED: an earnings row needs a day the company announced: a graded notice's day, an earnings event's expected or
// call day, or a sheet entry with a plain day. No earnings row, on either tab, for: a part-of-month or "About" date
// (approx); a sheet day its own words leave open (unannouncedDay); a notice day its own words hedge ("on or about
// December 10", "the week of December 7", "around December 10": approxDay). Other CONCRETE types keep their
// approximate rows.
const HEDGE = "not (?:yet )?(?:confirmed|announced|set|scheduled)|unconfirmed|tentative(?:ly)?|to be (?:confirmed|announced|determined|set)|TB[CDA]";
// A hedge on something other than the day (the call or webcast time, the venue, the details) leaves the day announced:
// "call time not yet announced", "webcast tentatively at 5 p.m.", "venue TBD". Never across a comma or the word "date"
// or "day" ("results and call, date not confirmed" hedges the day).
const OTHER_HEDGE_RE = new RegExp(`\\b(?:call|webcast|time|presentation|venue|location|details|format|dial-in|speakers?)\\b(?:(?!\\b(?:date|day)\\b)[^.;(),]){0,30}?\\b(?:${HEDGE})\\b|\\b(?:${HEDGE})\\s+(?:at|for)\\s+\\d{1,2}(?::\\d\\d)?\\s*[ap]\\.?m\\.?`, "gi");
const UNANNOUNCED_RE = new RegExp(`\\b(?:${HEDGE})\\b|\\((?:est\\.?|estimated?|estimated date)\\)|\\b(?:estimated|projected|expected|approximate)\\s+(?:date|day)\\b|\\bdate\\s+(?:est\\.?|estimated?)(?![a-z])|\\bcadence\\b|\\b(?:last|prior|previous)\\s+year['’]?s?\\s+(?:timing|date|pattern|schedule)\\b`, "i");
// unannouncedDay(raw): a sheet entry whose day is not announced ("(date not confirmed)", "(TBC)", "(est.)",
// "tentatively", "date to be confirmed", "per last year's cadence"). Read in the first "; " clause (every sentence of
// it) and each later clause that is no event of its own (a later meeting clause's "date not confirmed" is the meeting's).
export function unannouncedDay(raw) {
  return plainText(raw).split(/\.?;\s+/).some((c, i) => {
    const t = eventType(c);
    if (i && CLAUSE_TYPES.has(t) && t !== "Earnings") return false;
    return UNANNOUNCED_RE.test(c.replace(OTHER_HEDGE_RE, " "));
  });
}
// The words just before a notice's day that make it a window: "on or about", "on or around", "on or before", "no later
// than", "(the) week of", "around", "approximately", "about", "circa", "tentatively (scheduled) for". "expects to report
// ... on December 10" is an announced day.
const APPROX_LEAD_RE = /\b(?:on or (?:about|around|before)|no later than|(?:the\s+)?week\s+(?:of|beginning|starting)|around|approximately|approx\.?|about|circa|tentatively(?:\s+(?:scheduled|set|planned))?(?:\s+(?:for|on))?)\s+(?:on\s+)?(?:(?:mon|tues|wednes|thurs|fri|satur|sun)day,?\s+)?$/i;
// approxDay(text, day): the first date phrase of text that names day is led by window words. A phrase with no year
// takes day's year (calendar.js noticeDate).
export function approxDay(text, day) {
  const s = plainText(text);
  if (!s || !day) return false;
  for (const m of s.matchAll(DATE_PHRASE)) {
    if (noticeDate(m[0], null, day)?.date !== day) continue;
    return APPROX_LEAD_RE.test(s.slice(Math.max(0, m.index - 48), m.index));
  }
  return false;
}
// REPORTED: once the results of a period are out, no earnings row of that name and period stays, whatever day it
// carries. Signals, from Next up's own D1 reads (no fetch):
//   released  (strong) an earnings_events row of the earnings read (EARNINGS detect or summarize) in state released,
//             transcript_found or transcript_missing, while its call (or, with no call time, its expected day) is at
//             most OUT_DAYS back: the read reaches that far back for these (the rows it shows are unchanged).
//   release   (strong) a results-release title (earnings-detect.js isResultsReleaseTitle) first seen and published at
//             most OUT_DAYS back, among: coverage items graded for their own ticker (EARNINGS not off; their own read,
//             COVERAGE_RELEASES_SQL: the company's own sources, never a rival, program or media source, never a grade
//             marked off_entity or out_of_scope), coverage graded date notices (120 days back) and the auxiliary
//             notice reads (45 days back, bounded; titles with "results", "report", "earnings" ...).
//   passed    (weak) an announced results day before today: a coverage graded notice of type Earnings (120 days back),
//             or an expected event of the earnings read whose day is before today (at most OUT_DAYS back; housekeeping
//             closes one 14 days after its day, and a closed event, a day with no release, is no signal). It removes
//             only sheet rows (an estimate; never a notice or an earnings event, so a moved date that comes with its
//             own notice stays), and only when both name the period.
// A row and a signal are of one period when both name a quarter and it agrees, and the year agrees when both give one.
// A strong signal also takes a row when either names no period and their days are at most NEAR_DAYS apart (one print).
// Limits: with EARNINGS off there is no earnings read and no coverage release read (only the notice signals); a release
// seen only as an SEC filing title (no period, no "results") is no release signal; each read keeps its LIMIT.
const OUT_STATES = new Set(["released", "transcript_found", "transcript_missing"]);
const NEAR_DAYS = 3;
export const OUT_DAYS = 45;
const QNUM = { first: 1, second: 2, third: 3, fourth: 4, "1st": 1, "2nd": 2, "3rd": 3, "4th": 4 };

// periodOf(text) -> { q, fy } (fy null when no year is named) or null. A date in the text is no period year
// ("... on December 2, 2026", "quarter ended 2026-10-31", "in December 2026"); full-year or annual results are the
// fourth quarter; a half year or nine months has no quarter, whatever full-year outlook stands beside it (null).
const MONTH_YEAR = new RegExp(`\\b${MONTH_WORD}\\.?,?\\s+20\\d\\d\\b`, "gi");
export function periodOf(text) {
  const s = plainText(text).replace(DATE_PHRASE, " ").replace(MONTH_YEAR, " ");
  const qm = /\b(first|second|third|fourth|1st|2nd|3rd|4th)[\s\-\u2010-\u2013]+(?:fiscal\s+)?quarter\b|\bQ([1-4])\b|\b([1-4])Q(?:\d{2}){0,2}\b/i.exec(s);
  const q = qm ? (qm[1] ? QNUM[qm[1].toLowerCase()] : Number(qm[2] || qm[3])) : releasePeriod({ title: plainText(text), refDate: "2000-01-01" })?.key === null ? null
    : /\b(?:full[- ]year|annual results|year[- ]end results)\b|\bFY\s?'?(?:20)?\d\d\s+(?:results|earnings)\b/i.test(s) ? 4 : null;
  if (!q) return null;
  const ym = /\bFY\s?'?(20\d\d|\d\d)\b|\bfiscal\s+(?:year\s+)?(20\d\d)\b|\b(20\d\d)\b/i.exec(s);
  const y = ym ? ym[1] || ym[2] || ym[3] : null;
  return { q, fy: y ? (y.length === 2 ? 2000 + Number(y) : Number(y)) : null };
}
const samePeriod = (a, b) => a.q === b.q && (a.fy == null || b.fy == null || a.fy === b.fy);
// True when a signal of this name says the results of the row's period (or, strong only, of a print within
// NEAR_DAYS when either names no period) are out.
function reported(key, date, period, signals) {
  return signals.some((s) => s.key === key && (period && s.period ? samePeriod(period, s.period)
    : s.strong && Math.abs(dayN(s.date, date)) <= NEAR_DAYS));
}
// The rows of a list that no strong signal takes (the list's order and every other row unchanged).
export function withoutReported(events, signals) {
  const strong = (signals || []).filter((s) => s.strong);
  if (!strong.length) return events;
  return events.filter((e) => !(e.type === "Earnings" && [e.key, e.wide].some((k) => k && reported(k, e.date, periodOf(e.title), strong))));
}
// Signals of coverage graded notices: a results-release title (strong); an earnings notice day before today (weak).
export function noticeSignals(entries, today) {
  const out = [];
  for (const e of entries || []) {
    if (e?.kind !== "graded_notice" || !e.ticker || !e.start) continue;
    const raw = plainText(e.text);
    if (isResultsReleaseTitle(raw)) out.push({ key: e.ticker, date: e.start, period: periodOf(raw), strong: true });
    else if (e.start < today && eventType(raw) === "Earnings") out.push({ key: e.ticker, date: e.start, period: periodOf(raw), strong: false });
  }
  return out;
}
// Signals of notice or release rows read (auxiliary notices, coverage releases; key entity_key): a results-release
// title (strong), dated by the item's ET publication day. since (ISO, optional): a release published before it (an old
// release first seen again) is no signal, nor is an undated one that ingest set aside as an old page (notNews).
export function releaseSignals(rows, since = null) {
  const floor = since ? Date.parse(since) : NaN;
  const out = [];
  for (const r of rows || []) {
    const title = plainText(r.title);
    const ms = Date.parse(r.published || r.nm_first_seen || "");
    if (!Number.isFinite(ms) || ms < floor || !isResultsReleaseTitle(title, etParts(ms).date) || (!r.published && notNews({ ...r, title }))) continue;
    out.push({ key: String(r.entity_key || ""), date: etParts(ms).date, period: periodOf(title), strong: true });
  }
  return out;
}
// Signals of earnings read rows: released or later (strong, dated by the release, else the call); an expected
// event whose day is before today (weak).
export function earningsSignals(rows, today) {
  const out = [];
  for (const r of rows || []) {
    const key = String(r.subject || "");
    const period = periodOf(r.period_label);
    if (OUT_STATES.has(r.state)) {
      const ms = Date.parse(r.release_at || r.call_at || "");
      out.push({ key, date: Number.isFinite(ms) ? etParts(ms).date : String(r.expected_date || today), period, strong: true });
    } else if (r.state === "expected") {
      const e = earningsEntry(r);
      if (e && e.start < today) out.push({ key, date: e.start, period, strong: false });
    }
  }
  return out;
}

// --- Coverage ----------------------------------------------------------------------------------------
// coverageEvents(entries, { today, tickers, days, signals }) -> { events, recurring: [{ weekday, tickers, text }] }
// signals: REPORTED signals read elsewhere (the earnings read's); the graded notices among entries add their own.
export function coverageEvents(entries, { today, tickers = null, days = NEXT_DAYS, signals = [] } = {}) {
  const to = addDays(today, days);
  const set = tickers ? new Set(tickers) : null;
  const sig = [...noticeSignals(entries, today), ...signals];
  const events = [];
  const weekly = new Map();
  const others = [];   // recurring wording outside a weekly entry: [{ ticker, title, weekly }]
  const addWeekly = (w, ticker, raw) => {
    if (!weekly.has(w)) weekly.set(w, { weekday: w, tickers: [], texts: [] });
    const r = weekly.get(w);
    if (!r.tickers.includes(ticker)) { r.tickers.push(ticker); r.texts.push(raw); }
  };
  for (const e of occurrences(entries.filter((x) => x && x.ticker && (!set || set.has(x.ticker))), today, to)) {
    if (DROP_KINDS.has(e.kind) || e.context) continue;
    const raw = plainText(e.text);
    if (e.recurring || e.recur) {
      addWeekly(e.recur?.weekday ?? weekdayOf(e.start), e.ticker, raw);
      continue;
    }
    if (excluded(raw)) continue;
    // "By <date>: ..." is a target the company is held to, not an event on that day.
    if (/^\s*by\s/i.test(raw)) continue;
    let date, approx = null;
    if (e.precision === "day") {
      date = e.start;
      if (e.approx) approx = "About";
    } else if (e.precision === "part" && spanDays(e.start, e.end) <= 20) {
      date = e.start < today ? today : e.start;
      approx = partLabel(e.start, e.end);
    } else continue;
    if (date < today || date > to) continue;
    const notice = e.kind === "graded_notice";
    const ahead = notice ? comingPart(raw) : raw;
    if (ahead !== raw && !NOTICE_RE.test(ahead)) continue;
    const { title, full, time } = notice ? noticeTitle(raw) : cleanTitle(raw);
    if (!title) continue;
    // The type is the first event's (a title can join several with "; ").
    const first = title.split("; ")[0];
    const kind = e.kind === "earnings" ? "Earnings" : ahead !== raw ? eventType(ahead)
      : eventType(first) === "Event" ? eventType(raw.split(/;\s/)[0]) : eventType(first);
    // Recurring wording: one footer line (a named weekday joins that day's line), never a row.
    if (!notice && e.kind !== "earnings" && RECUR_RE.test(title)) {
      const wd = WEEKDAY_RE.exec(title);
      if (wd) addWeekly(WEEKDAY_NAMES.findIndex((n) => n.toLowerCase().startsWith(wd[1].toLowerCase())), e.ticker, raw);
      else others.push({ ticker: e.ticker, title, weekly: /\bweekly\b/i.test(title) });
      continue;
    }
    // An approximate date is kept only for a concrete corporate event; an expectation or target is no event.
    if (approx && !CONCRETE.has(kind)) continue;
    // ANNOUNCED (a notice's own day not hedged), then REPORTED for a sheet row (every signal, the weak ones too).
    if (kind === "Earnings" && (approx || (notice && approxDay(raw, e.start)) || (!notice && e.kind !== "earnings"
      && (unannouncedDay(raw) || reported(e.ticker, date, periodOf(title) || periodOf(raw), sig))))) continue;
    if (!notice && e.kind !== "earnings" && (SAID_RE.test(raw) || ((kind === "Event" || kind === "Deadline") && EXPECT_RE.test(raw)))) continue;
    events.push({
      date, approx, ticker: e.ticker, key: e.ticker, name: coName(e.ticker), type: kind, title, ...(full ? { full } : {}),
      time: withZone(e.time || time || null, [raw]), confirmed: Boolean(e.confirmed), part: e.precision === "part" ? [e.start, e.end] : null,
      pk: e.precision === "part" ? partKey(e.start, e.end) : "",
      href: Number.isInteger(e.item_id) ? `/p/item?kind=coverage&id=${e.item_id}` : null,
    });
  }
  const recurring = [...weekly.values()].sort((a, b) => a.weekday - b.weekday).map((r) => ({
    weekday: r.weekday, tickers: r.tickers,
    text: `Every ${WEEKDAY_NAMES[r.weekday]}: ${r.texts.every((t) => /8-K/.test(t)) ? "weekly 8-K filings" : "recurring company items"} (${r.tickers.join(", ")})`,
  }));
  // Other recurring items, one line each (a "weekly" one of a name already in a weekday line is that line).
  const seen = new Set();
  for (const o of others) {
    if (o.weekly && recurring.some((r) => r.tickers.includes(o.ticker))) continue;
    const k = `${o.ticker}|${o.title.toLowerCase()}`;
    if (seen.has(k)) continue;
    seen.add(k);
    recurring.push({ weekday: null, tickers: [o.ticker], text: `${o.title} (${o.ticker})` });
  }
  return { events: withoutReported(dedupe(events), sig), recurring };
}

// A confirmed entry replaces an estimate of the same name and type on its day or inside its part of the month;
// then MERGE: one name's rows of one type on one day (and one part-of-month label) are one row: two notices of one
// event ("... to Announce ... Results" and "... Earnings Call"). The row keeps a time if any has one and the shortest
// title, or for earnings a derived "Q2 FY2027 results and call" when every title names the same quarter and year.
// The generic "Event" type merges only when one title holds the other (two unrelated items stay two rows).
// Earnings (EARNINGS not off): an entry from earnings_events carries eid (its event id). When the confirmed-entry rule
// drops such an entry (an expected earnings event beside a graded notice of the same name, type and day), the first
// matching confirmed entry carries that eid instead, so its row opens the event page; entries without eid are as before.
// A company of the wide net has a key made of its name ("wn:<name>"): when the list has the same company under its own key
// (its logo's too), the event stands under that one, so one event is one row. A key can also be a source's, with many
// companies: such a key is not taken, or one company's event would merge into another's. wide keeps the first key, which
// the signals of that read carry (withoutReported).
const norm = (s) => String(s).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const WIDE_KEY = /^wn:/;
const companyOf = (e) => norm(shortCompany(e.name));
function ownKeys(list) {
  if (!list.some((e) => WIDE_KEY.test(e.key))) return list;
  const names = new Map();
  for (const e of list) if (!WIDE_KEY.test(e.key)) names.set(e.key, (names.get(e.key) ?? new Set()).add(companyOf(e)));
  const own = list.filter((e) => names.get(e.key)?.size === 1);
  return list.map((e) => {
    const co = WIDE_KEY.test(e.key) && companyOf(e), same = co ? own.filter((o) => companyOf(o) === co) : [];
    const o = same.find((x) => x.date === e.date && x.type === e.type) ?? same[0];
    return o ? { ...e, key: o.key, wide: e.key } : e;
  });
}
const covers = (c, e) => c.key === e.key && c.type === e.type && (e.part ? c.date >= e.part[0] && c.date <= e.part[1] : c.date === e.date);
export function dedupe(rows) {
  const list = ownKeys(rows);
  const carry = new Map();
  for (const e of list) {
    if (e.confirmed || !e.eid) continue;
    const c = list.find((x) => x.confirmed && covers(x, e));
    if (c && !c.eid && !carry.has(c)) carry.set(c, e.eid);
  }
  const events = carry.size ? list.map((e) => (carry.has(e) ? { ...e, eid: carry.get(e) } : e)) : list;
  const confirmed = events.filter((e) => e.confirmed);
  const groups = new Map();
  for (const e of events) {
    if (!e.confirmed && confirmed.some((c) => covers(c, e))) continue;
    const k = `${e.key}|${e.date}|${e.type}|${e.approx || ""}|${e.pk || ""}`;
    if (!groups.has(k)) groups.set(k, []);
    const g = groups.get(k);
    if (e.type === "Event") {
      const t = norm(e.title);
      const same = g.find((sub) => sub.some((x) => { const u = norm(x.title); return u.includes(t) || t.includes(u); }));
      if (same) same.push(e); else g.push([e]);
    } else if (g.length) g[0].push(e); else g.push([e]);
  }
  return sortEvents([...groups.values()].flat().map(merge));
}

const QUARTER = { first: 1, second: 2, third: 3, fourth: 4 };
// "Q2 FY2027 results and call" from earnings titles that agree on the quarter and the year; else null.
export function earningsTitle(titles) {
  let q = null, y = null, fiscal = false, call = false;
  for (const t of titles) {
    if (/\bfull[- ]year\b|\bannual results\b|\bhalf[- ]year\b|\b[HS][12]\b/i.test(t)) return null;
    const qm = /\b(first|second|third|fourth)\s+quarter\b|\bQ([1-4])\b/i.exec(t);
    if (!qm) return null;
    const tq = qm[2] ? Number(qm[2]) : QUARTER[qm[1].toLowerCase()];
    if (q !== null && q !== tq) return null;
    q = tq;
    const ym = /\bFY\s?(20\d\d|\d\d)\b|\b(20\d\d)\b/i.exec(t);
    if (ym) {
      const ty = ym[1] ? (ym[1].length === 2 ? 2000 + Number(ym[1]) : Number(ym[1])) : Number(ym[2]);
      if (y !== null && y !== ty) return null;
      y = ty;
    }
    if (/\bfiscal\b|\bFY\s?\d/i.test(t)) fiscal = true;
    if (/\b(?:call|webcast)\b/i.test(t)) call = true;
  }
  if (y === null) return null;
  return `Q${q} ${fiscal ? "FY" : ""}${y} results${call ? " and call" : ""}`;
}

// A row (or a merged group) holding an earnings event (eid) opens its event page; any other keeps its item link.
const eventLink = (eid) => `/p/earnings?e=${eid}`;
function merge(g) {
  const eid = g.find((e) => e.eid)?.eid;
  if (g.length === 1) return eid ? { ...g[0], href: eventLink(eid) } : g[0];
  const derived = g[0].type === "Earnings" ? earningsTitle(g.map((e) => e.title)) : null;
  const src = [...g].sort((a, b) => a.title.length - b.title.length)[0], wide = g.find((e) => e.wide)?.wide;
  return { ...src, ...(wide ? { wide } : {}), title: derived || src.title, ...(derived ? { full: undefined } : {}), time: src.time || g.find((e) => e.time)?.time || null,
    confirmed: g.some((e) => e.confirmed), href: eid ? eventLink(eid) : src.href || g.find((e) => e.href)?.href || null, ...(eid ? { eid } : {}) };
}

// Date, then exact before approximate, then (part-of-month rows, all dated today once their part has begun) one run
// per label, then gold first and the name.
export const sortEvents = (list) => list.sort((a, b) => a.date.localeCompare(b.date) || (a.approx ? 1 : 0) - (b.approx ? 1 : 0)
  || (a.part ? 1 : 0) - (b.part ? 1 : 0) || (a.pk || "").localeCompare(b.pk || "")
  || (TONE[a.type] === "gold" ? 0 : 1) - (TONE[b.type] === "gold" ? 0 : 1) || a.name.localeCompare(b.name));

// --- Time zones --------------------------------------------------------------------------------------
// calendar.js noticeDate keeps "ET" but drops any other zone ("10:30 a.m. PT" comes back as "10:30 a.m."). The zone is
// read back from the source text next to that time; a time with no zone stays as it is (read as Eastern).
const ZONE_WORDS = "E\\.T\\.|ET|EST|EDT|Eastern(?:\\s+Time)?|PT|PST|PDT|Pacific(?:\\s+Time)?|CT|CST|CDT|Central(?:\\s+Time)?|MT|MST|MDT|Mountain(?:\\s+Time)?|GMT|UTC|BST|CET|CEST";
const zoneOf = (w) => {
  const z = w.replace(/\s+Time$/i, "").toUpperCase();
  if (/^(E\.T\.|ET|EST|EDT|EASTERN)$/.test(z)) return "ET";
  if (/^(PT|PST|PDT|PACIFIC)$/.test(z)) return "PT";
  if (/^(CT|CST|CDT|CENTRAL)$/.test(z)) return "CT";
  if (/^(MT|MST|MDT|MOUNTAIN)$/.test(z)) return "MT";
  return z;
};
export function withZone(time, texts) {
  if (!time || !/\d/.test(time)) return time;
  // A whole Eastern zone word only: "17:00 CET" keeps its "CET" (it used to come out as "17:00 C ET").
  const bare = time.replace(/\s*\b(?:ET|EST|EDT)$|\s*\bE\.T\.$/i, "").trim();
  const esc = bare.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\\\.\s*$/, "\\.?").replace(/\s+/g, "\\s*");
  const re = new RegExp(`${esc}\\s*\\(?\\s*(${ZONE_WORDS})(?![A-Za-z])`, "i");
  for (const t of texts) {
    const m = re.exec(plainText(t));
    if (m) return `${bare} ${zoneOf(m[1])}`;
  }
  return time;
}
// Hours a US zone's wall clock is behind Eastern (the US zones change for daylight time on the same day).
const BEHIND_ET = { ET: 0, CT: 1, MT: 2, PT: 3 };

// --- Auxiliary ---------------------------------------------------------------------------------------
// Recent auxiliary items whose title reads like a dated notice. ?1 the first-seen floor. Bounded; idx aux_items_seen.
// Phase 5 (wide net): wide (vctx.wide: the wide-net keys as an SQL list, records.js wideNetListSql, passed in as
// the mute fragment is) leaves the drains' rows out of this read, so their headlines never fill its LIMIT; they
// have their own read (auxWideNoticesSql). Absent, the text is AUX_NOTICES_SQL, as before.
const NOTICE_TITLE_SQL = `(i.title LIKE '%host%' OR i.title LIKE '%report%' OR i.title LIKE '%results%' OR i.title LIKE '%earnings%'
     OR i.title LIKE '%conference%' OR i.title LIKE '%webcast%' OR i.title LIKE '%investor day%' OR i.title LIKE '%analyst day%'
     OR i.title LIKE '%meeting%' OR i.title LIKE '%present%' OR i.title LIKE '%participate%' OR i.title LIKE '%announce%')`;
const wideList = (wide) => (typeof wide === "string" && wide ? wide : null);
export const auxNoticesSql = (wide) => `SELECT i.id AS item_id, i.entity_key, COALESCE(g.entity, i.entity_name) AS entity, i.status, i.source_key, i.title,
       i.published, i.nm_first_seen, i.skip_reason, g.why, substr(i.excerpt, 1, 1200) AS excerpt
  FROM aux_items i LEFT JOIN aux_grades g ON g.id = i.grade_id
 WHERE i.nm_first_seen >= ?1${wideList(wide) ? ` AND i.source_key NOT IN ${wideList(wide)}` : ""}
   AND ${NOTICE_TITLE_SQL}
 ORDER BY i.nm_first_seen DESC, i.id DESC LIMIT ${AUX_NOTICE_LIMIT}`;
export const AUX_NOTICES_SQL = auxNoticesSql(null);
// Phase 5 (wide net): the wide-net drains' notices, under a LIMIT of their own, graded rows only: the drain's
// own name is generic, so the event takes the company the grader named (its key "wn:<name>", which never
// matches a catalog key). null with no wide list.
export const auxWideNoticesSql = (wide) => wideList(wide) && `SELECT i.id AS item_id, 'wn:' || lower(g.entity) AS entity_key, g.entity AS entity, NULL AS status,
       i.source_key, i.title, i.published, i.nm_first_seen, g.why, substr(i.excerpt, 1, 1200) AS excerpt
  FROM aux_items i JOIN aux_grades g ON g.id = i.grade_id
 WHERE i.nm_first_seen >= ?1 AND i.source_key IN ${wideList(wide)} AND i.state != 'skipped' AND trim(COALESCE(g.entity, '')) != ''
   AND ${NOTICE_TITLE_SQL}
 ORDER BY i.nm_first_seen DESC, i.id DESC LIMIT ${AUX_WIDE_NOTICE_LIMIT}`;
// A wide-net title's leading "[T]" tag (ingest.js tagRoute) is routing, not the notice's words.
const LEAD_TAG = /^\s*\[[^\]]*\]\s*/;

// A title that announces a coming event (not one that reports a past one).
const NOTICE_RE = /\b(?:to|will)\s+(?:host|hold|report|announce|release|present|participate|webcast|attend|ring)\b|\bto present at\b|\bconference call\b|\b(?:investor|analyst) day\b|\b(?:annual|special|extraordinary)(?: general)? meeting\b|\b(?:shareholders?|stockholders?)'? meeting\b|\bfireside chat\b|\bdate (?:for|of)\b|\bschedul\w+\b/i;
// comingPart(title): the title without the words that report the results of a shareholders' meeting: that meeting is over. The
// rest may still announce something ("... and Sets Conference Call"); a meeting adjourned to a new day is still to come, and so
// are results a title says will be given ("to Publish Results of ...", "Results of ... to Be Announced"). Results of anything
// else, only given at a meeting ("Results of a Trial at the Example Society Annual Meeting"), are not the meeting's.
const MEETING = "(?:(?:annual|special|extraordinary)(?: general)?|general|shareholders?['’]?|stockholders?['’]?)\\s+meeting(?:\\s+of\\s+(?:share|stock|unit)holders)?|\\b[AE]GM";
const OTHER_RESULTS = "quarter|earnings|financial|operations|trials?|stud(?:y|ies)|tests?|survey|review|and|to|in|for|during|before|ahead";
const MEETING_RESULTS = new RegExp(`(?<!\\b(?:quarter|year|financial|earnings)\\s+)\\bresults\\s+(?:of|from)\\s+(?:(?:(?!\\b(?:${OTHER_RESULTS}|at)\\b)[^.;,])*?\\b(?:vot(?:es?|ing|ed)|elections?|ballots?)\\b[^.;,]*?\\bat\\b)?(?:(?!\\b(?:${OTHER_RESULTS}|at)\\b)[^.;,])*?\\b(?:${MEETING})\\b|\\b(?:${MEETING})\\s+(?:(?:final|voting|vote|election)\\s+)*results\\b`, "gi");
const TO_COME = /\b(?:will|shall|expects?|awaits?|to\s+(?!(?:the|its|an?|our|board|\w*holders)\b)\w+)\b[^.;,]*$/i;
const STILL_TO_COME = /^\s*(?:to be|will|due|expected|scheduled)\b/i;
export const comingPart = (title) => (/\b(?:adjourn|postpone|reconvene)/i.test(title) ? title
  : title.replace(MEETING_RESULTS, (m, at) => (TO_COME.test(title.slice(0, at)) || STILL_TO_COME.test(title.slice(at + m.length)) ? m : " ")));
const NOTICE_TYPES = new Set(["Earnings", "Investor day", "Conference", "Meeting", "Event"]);
const shortName = (s) => String(s ?? "").split(" (", 1)[0].trim();
// Drops the date and time phrases a notice title carries ("on Friday, March 5, 2027", "at 9:00 a.m. ET").
// The day an accounting period ended is no such date: it stays.
const DATE_TAIL = new RegExp(`(${PERIOD_END})?\\s*(?:,|\\bon|\\bfor|\\bat)?\\s*(?:(?:mon|tues|wednes|thurs|fri|satur|sun)day,?\\s+)?\\b${MONTH_WORD}\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?(?:,?\\s+20\\d\\d)?`, "gi");

// The time with the words that belong to it, from "at" or a comma before it to the zone after it.
const TIME_TAIL = new RegExp(`(?:\\s*,?\\s*\\b(?:at|from|starting at|beginning at)\\s+|\\s*,\\s*)?(?:${TIMEISH.source})(?:\\s*(?:${ZONE_WORDS})(?![A-Za-z]))?(?:\\s+(?:Standard |Daylight )?Time\\b)?`, "gi");

// A notice's own title without its date and time ("... Results on December 2, 2026 at 5:00 p.m. ET").
export function noticeTitle(text) {
  const raw = plainText(text);
  const t = TIMEISH.exec(raw);
  const plain = raw.replace(MARKERS[0], " ");
  let s = plain.replace(DATE_TAIL, (m, period) => (period ? m : "")).replace(TIME_TAIL, "").replace(/\([\s,;]*\)/g, " ");
  // A word left open by the cut goes with it ("... Conference Call, at").
  if (s !== plain) s = s.replace(/[\s,;:-]+(?:at|on|to|from|for|and)[\s,;:-]*$/i, "");
  s = s.replace(/\s+/g, " ").replace(/[\s,;:.-]+$/, "").replace(/^[\s,;:.\-–—|]+/, "").trim();
  return { ...titled(s || raw), time: t ? t[0].replace(/\s+/g, " ") : null };
}

// The event's date (and time) in a notice: the first date (calendar.js noticeDate) of the title, then the stored
// excerpt, then the grader's why. The excerpt opens with the release's own publication day (a posting stamp
// "November 24, 2026 at 2:00 PM EST", a wire dateline "Nov. 24, 2026--"): every phrase naming that day is taken out
// of it first, so the event date later in the text (or else the why) is read, never the publication day. The title
// and the why name the event itself. No date stated: null (a date is never guessed).
const DATE_PHRASE = new RegExp(`\\b20\\d\\d-\\d\\d-\\d\\d\\b|\\b${MONTH_WORD}\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?\\b(?:,?\\s+20\\d\\d)?`, "gi");
// -> { d, text }: the date and the text it was read in (the excerpt without its publication-day phrases), or null.
function eventDateIn({ title, excerpt, why }, ref, published) {
  const ms = Date.parse(published || "");
  const pub = Number.isFinite(ms) ? new Set([new Date(ms).toISOString().slice(0, 10), etParts(ms).date]) : null;
  let ex = plainText(excerpt);
  if (pub && ex) ex = ex.replace(DATE_PHRASE, (m) => (pub.has(noticeDate(m, null, ref)?.date) ? " " : m));
  for (const s of [plainText(title), ex, plainText(why)]) {
    const d = s ? noticeDate(s, null, ref) : null;
    if (d) return { d, text: s };
  }
  return null;
}
export const eventDate = (parts, ref, published) => eventDateIn(parts, ref, published)?.d ?? null;

// auxEvents(rows, { today, days }) -> events
export function auxEvents(rows, { today, days = NEXT_DAYS } = {}) {
  const to = addDays(today, days);
  const out = [];
  for (const r of rows || []) {
    const title = plainText(r.title);
    const ahead = comingPart(title);
    if (!NOTICE_RE.test(ahead) || excluded(title)) continue;
    const type = eventType(ahead);
    if (!NOTICE_TYPES.has(type)) continue;
    const ref = r.published || r.nm_first_seen;
    const hit = eventDateIn({ title, excerpt: r.excerpt, why: r.why }, ref, r.published);
    const d = hit?.d;
    if (!d || d.date < today || d.date > to) continue;
    // ANNOUNCED: an earnings day the notice's own words hedge ("on or about", "the week of", "around") is no row.
    if (type === "Earnings" && approxDay(hit.text, d.date)) continue;
    const name = shortName(r.entity) || String(r.entity_key || "");
    const { title: t, full } = noticeTitle(title);
    out.push({
      date: d.date, approx: null, ticker: null, key: String(r.entity_key || ""), name, type, title: t || title, ...(full ? { full } : {}),
      time: withZone(d.time || null, [title, r.excerpt, r.why]), confirmed: true, part: null, status: r.status || null, source_key: r.source_key || null,
      href: Number.isInteger(r.item_id) ? `/p/item?kind=aux&id=${r.item_id}` : null,
    });
  }
  return dedupe(out);
}

// --- Earnings (EARNINGS not off) -----------------------------------------------------------------------
// Expected and released earnings events of one pipeline in the window, with the watch row's display name.
// ?1 ?2 the call_at window, ?3 ?4 the expected_date window, ?5 the pipeline. The window reaches OUT_DAYS back (REPORTED:
// a period's release keeps taking its rows), while a row is shown only from today on (earningsEvents). The rows of the
// shown window (?6: call_at from UTC midnight of the day before today, one day wider as call_at is UTC; ?7: expected
// date from today) come first, in id order, so the LIMIT keeps every row it kept before; the older ones follow, newest
// first.
export const NEXT_EARNINGS_SQL = `SELECT e.id, e.subject, e.pipeline, e.state, e.period_label, e.expected_date, e.expected_time, e.release_at, e.call_at,
       e.call_at_source, w.display_name, w.ticker AS watch_ticker,
       CASE WHEN e.call_at >= ?6 OR (e.call_at IS NULL AND e.expected_date >= ?7) THEN 1 ELSE 0 END AS cur
  FROM earnings_events e LEFT JOIN earnings_watch w ON w.id = e.watch_id
 WHERE e.pipeline = ?5 AND ((e.call_at IS NOT NULL AND e.call_at >= ?1 AND e.call_at < ?2)
     OR (e.call_at IS NULL AND e.expected_date >= ?3 AND e.expected_date < ?4))
 ORDER BY cur DESC, CASE WHEN cur = 1 THEN e.id ELSE -e.id END LIMIT 200`;

// Coverage items graded for their own ticker whose title may be a results release (REPORTED "release"), first seen
// from ?1 on: the company's own sources only (role NULL: no rival, program or media source), never a grade marked
// off_entity or out_of_scope. The title words narrow the read to what isResultsReleaseTitle can pass ("results",
// "revenue" or "earnings" with a reporting verb or a period, or a shareholder letter). Read only while EARNINGS is not off.
// Bounded; idx_items_seen.
export const COVERAGE_RELEASES_SQL = `SELECT i.id AS item_id, i.ticker AS entity_key, i.title, i.published, i.nm_first_seen
  FROM items i JOIN grades g ON g.id = i.grade_id
 WHERE i.nm_first_seen >= ?1 AND i.role IS NULL
   AND COALESCE(g.event_type, '') != 'off_entity' AND COALESCE(g.rung, '') != 'out_of_scope'
   AND (((i.title LIKE '%result%' OR i.title LIKE '%revenue%')
     AND (i.title LIKE '%report%' OR i.title LIKE '%announce%' OR i.title LIKE '%post%' OR i.title LIKE '%deliver%'))
     OR ((i.title LIKE '%result%' OR i.title LIKE '%revenue%' OR i.title LIKE '%earnings%')
     AND (i.title LIKE '%quarter%' OR i.title LIKE '%half%' OR i.title LIKE '%month%' OR i.title LIKE '%year%' OR i.title LIKE '%annual%' OR i.title LIKE '%interim%'
       OR i.title GLOB '*[QqHh][1-4]*' OR i.title GLOB '*[1-4][QqHh]*' OR i.title LIKE '% 20__ %' OR i.title LIKE '%releases%'))
     OR i.title LIKE '%letter%')
 ORDER BY i.nm_first_seen DESC, i.id DESC LIMIT 200`;

export function earningsEvents(rows, { today, days = NEXT_DAYS, pipeline = "coverage", tickers = null } = {}) {
  const to = addDays(today, days);
  const out = [];
  for (const r of rows || []) {
    if (pipeline === "coverage" && tickers && !tickers.includes(r.subject)) continue;
    const e = earningsEntry(r);
    if (!e || e.start < today || e.start > to) continue;
    const aux = pipeline === "aux";
    // The row opens the event page (/p/earnings?e=<id>) when the id is a positive integer.
    const eid = Number.isInteger(r.id) && r.id > 0 ? r.id : null;
    out.push({
      date: e.start, approx: null, ticker: aux ? r.watch_ticker || null : r.subject, key: String(r.subject || ""),
      name: aux ? shortName(r.display_name) || String(r.subject) : coName(r.subject), type: "Earnings",
      title: `${r.period_label || "Quarterly"} results${r.state === "expected" ? "" : " and call"}`, time: e.time || null,
      confirmed: r.state !== "expected", part: null, href: eid ? eventLink(eid) : null, ...(eid ? { eid } : {}),
    });
  }
  return out;
}

// --- Loading (fail-open reads) ---------------------------------------------------------------------------
async function earningsRows(db, today, pipeline) {
  const from = addDays(today, -OUT_DAYS);
  const r = await db.prepare(NEXT_EARNINGS_SQL)
    .bind(`${from}T00:00:00.000Z`, `${addDays(today, NEXT_DAYS + 2)}T00:00:00.000Z`, from, addDays(today, NEXT_DAYS + 1), pipeline,
      `${addDays(today, -1)}T00:00:00.000Z`, today).all();
  return r?.results || [];
}
async function coverageReleases(db, sinceIso) {
  return (await db.prepare(COVERAGE_RELEASES_SQL).bind(sinceIso).all())?.results || [];
}

// loadNextUp(vctx, kind) -> { kind, today, events, recurring }
export async function loadNextUp(vctx, kind) {
  const { env, now } = vctx;
  const db = env?.DB;
  const today = etParts(now).date;
  const tickers = Array.isArray(vctx.tickers) ? vctx.tickers : [];
  const earn = env && earningsOn(env);
  const outSince = new Date(now - OUT_DAYS * DAY).toISOString();
  if (kind === "aux") {
    let events = [];
    const sig = [];   // REPORTED signals of the rows read
    try {
      const rows = (await db.prepare(auxNoticesSql(vctx.wide)).bind(new Date(now - AUX_NOTICE_DAYS * DAY).toISOString()).all())?.results || [];
      events = auxEvents(rows, { today });
      sig.push(...releaseSignals(rows, outSince));
    } catch { console.error("portal view failed", "next up aux notices"); }
    // Phase 5 (wide net): the drains' graded notices, their own read; fail-open on its own.
    const wideSql = auxWideNoticesSql(vctx.wide);
    if (wideSql) {
      try {
        const wide = (await db.prepare(wideSql).bind(new Date(now - AUX_NOTICE_DAYS * DAY).toISOString()).all())?.results || [];
        const tidy = wide.map((r) => ({ ...r, title: String(r.title ?? "").replace(LEAD_TAG, "") }));
        if (wide.length) events = dedupe([...events, ...auxEvents(tidy, { today })]);
        sig.push(...releaseSignals(tidy, outSince));
      } catch { console.error("portal view failed", "next up wide-net notices"); }
    }
    if (earn) {
      try {
        const rows = await earningsRows(db, today, "aux");
        events = dedupe([...events, ...earningsEvents(rows, { today, pipeline: "aux" })]);
        sig.push(...earningsSignals(rows, today));
      } catch { /* fail-open */ }
    }
    return { kind, today, events: withoutReported(events, sig), recurring: [] };
  }
  let notices = [];
  try { notices = await gradedNotices(db, { sinceIso: new Date(now - NOTICE_DAYS * DAY).toISOString() }); } catch { console.error("portal view failed", "next up notices"); }
  // The earnings read (EARNINGS not off; still the second statement) and, with it, the coverage release read are made
  // before the rows are built, so their REPORTED signals reach the sheet and notice rows too. Each fails open alone.
  let rows = null, releases = [];
  if (earn) {
    [rows, releases] = await Promise.all([
      earningsRows(db, today, "coverage").catch(() => null),
      coverageReleases(db, outSince).catch(() => { console.error("portal view failed", "next up releases"); return []; }),
    ]);
  }
  const sig = [...(rows ? earningsSignals(rows, today) : []), ...releaseSignals(releases, outSince)];
  const { events, recurring } = coverageEvents([...CALENDAR, ...notices], { today, tickers, signals: sig });
  let all = events;
  if (rows) {
    // The final pass takes every strong signal, the graded notices' too (coverageEvents applies them to its own rows).
    try { all = withoutReported(dedupe([...events, ...earningsEvents(rows, { today, tickers })]), [...noticeSignals(notices, today), ...sig]); } catch { /* fail-open */ }
  }
  return { kind, today, events: all, recurring };
}

// --- Rendering (the newer look, portal-look-top.js, draws from the same small parts) ------------------------
export const dayN = (today, date) => Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / DAY);
export const dayParts = (date) => { const [, m, d] = date.split("-").map(Number); return { wd: WD[weekdayOf(date)], d, mo: MON3[m - 1] }; };

// "in 7 h", "today", "in 3 days", "about 27 days", "approx."
export function countdown(e, now, today) {
  const n = dayN(today, e.date);
  if (e.part) return "approx.";
  if (e.approx) return n <= 0 ? "about today" : `about ${n} day${n === 1 ? "" : "s"}`;
  if (n === 0) {
    const t = /\b(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m\.?(?:\s+([A-Z]{2,4}))?/i.exec(String(e.time || ""));
    // A US zone (or none: Eastern) or UTC/GMT counts down in hours; any other zone just says "today".
    const z = t ? (t[4] || "ET").toUpperCase() : null;
    if (t && (z in BEHIND_ET || z === "UTC" || z === "GMT")) {
      const h = (Number(t[1]) % 12) + (t[3].toLowerCase() === "p" ? 12 : 0);
      const m = Number(t[2] || 0);
      const at = z in BEHIND_ET ? etToUtc(e.date, h, m) + BEHIND_ET[z] * 3_600_000 : Date.parse(`${e.date}T00:00:00Z`) + (h * 60 + m) * 60_000;
      const mins = Math.round((at - now) / 60_000);
      if (mins > 0) return mins < 60 ? `in ${mins} min` : `in ${Math.round(mins / 60)} h`;
    }
    return "today";
  }
  return n === 1 ? "in 1 day" : `in ${n} days`;
}

export function dayHead(e, today) {
  const p = dayParts(e.date);
  if (e.part) return { k: `p:${e.approx}`, label: e.approx, sub: "approximate" };
  const n = dayN(today, e.date);
  if (e.approx) return { k: `${e.date}~`, label: `About ${p.wd} ${p.d} ${p.mo}`, sub: "" };
  if (n === 0) return { k: e.date, label: "Today", sub: `${p.wd} ${p.d} ${p.mo}` };
  if (n === 1) return { k: e.date, label: "Tomorrow", sub: `${p.wd} ${p.d} ${p.mo}` };
  return { k: e.date, label: `${p.wd} ${p.d} ${p.mo}`, sub: "" };
}

export const evPic = (e) => pic(e.key, e.ticker || initials(e.name), { glyph: e.ticker ? null : glyphKind(e.source_key, e.status) });
export const hot = (e) => TONE[e.type] === "gold";

function row(e, n, { lim = 0, now, today }) {
  const x = lim && n >= lim, title = lim ? e.title : e.full || e.title;
  const inner = html`<span class="nu-av">${evPic(e)}</span><span class="nu-who"><b>${e.name}</b>${e.ticker ? html`<span class="tick">${e.ticker}</span>` : ""}</span>
<span class="nu-in${hot(e) ? " g" : ""}">${countdown(e, now, today)}</span><span class="nu-t">${title}</span>
<span class="nu-m"><span class="ev2 t-${TONE[e.type] || "grey"}">${e.type}</span>${e.time ? html`<span>${e.time}</span>` : ""}</span>`;
  const cls = `nu-row${hot(e) ? " hot" : ""}${x ? " x" : ""}`;
  return e.href ? html`<a class="${cls}" href="${e.href}" role="listitem" data-n="${n}">${inner}</a>` : html`<div class="${cls}" role="listitem" data-n="${n}">${inner}</div>`;
}

function list(events, { lim = 0, now, today }) {
  const out = [];
  let g = null;
  events.forEach((e, n) => {
    const d = dayHead(e, today);
    if (!g || g.k !== d.k) {
      g = d;
      out.push(html`<div class="nu-day${lim && n >= lim ? " x" : ""}" role="presentation">${d.label}${d.sub ? html`<em>${d.sub}</em>` : ""}</div>`);
    }
    out.push(row(e, n, { lim, now, today }));
  });
  return out;
}

const IC_REPEAT = html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 2l4 4-4 4"/><path d="M3 11V9a3 3 0 0 1 3-3h15"/><path d="M7 22l-4-4 4-4"/><path d="M21 13v2a3 3 0 0 1-3 3H3"/></svg>`;
const IC_INFO = html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5v.5"/></svg>`;
const IC_DOWN = html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>`;
const IC_RIGHT = html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>`;
const IC_ARROW = html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>`;
const IC_X = html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>`;
export const EMPTY = "Nothing scheduled in the next 30 days.";
export const AUX_LINE = "More dates show up here as new notices from these companies are read.";

export function notes(nu) {
  // setup: a copy that is not ready, which reads no notices yet (portal-feed.js sets it).
  if (nu.kind === "aux") return nu.setup ? "" : html`<div class="nu-note">${IC_INFO}<span>${AUX_LINE}</span></div>`;
  return nu.recurring.map((r) => html`<div class="nu-note">${IC_REPEAT}<span>${r.text}</span></div>`);
}

// The laptop rail's panel: count, the first RAIL_ROWS rows, "Show all N".
export function nextUpRail(nu, { now }) {
  const N = nu.events.length;
  return html`<section class="panel nu" aria-label="Next up"><div class="nu-hd"><h3>Next up · 30 days</h3><span class="nu-ct" aria-label="${`${N} events`}">${N}</span></div>
${N ? html`<div class="nu-body" role="list">${list(nu.events, { lim: RAIL_ROWS, now, today: nu.today })}</div>` : html`<div class="nu-empty">${EMPTY}</div>`}
${notes(nu)}${N > RAIL_ROWS ? html`<div class="nu-foot"><button type="button" class="nu-more" aria-expanded="false" data-n="${N}"><span>Show all ${N}</span>${IC_DOWN}</button></div>` : ""}</section>`;
}

export function dateBox(e, today) {
  const p = dayParts(e.date);
  if (e.part) {
    // "Early to mid-December" -> "Early–mid"; "Mid-December" -> "Mid".
    const w = e.approx.replace(/-[A-Za-z]+$/, "").replace(/ to /, "–");
    return html`<span class="m">${MON3[Number(e.part[0].slice(5, 7)) - 1]}</span><span class="d sm${w.length > 5 ? " xs" : ""}">${w}</span><span class="w">approx</span>`;
  }
  if (e.approx) return html`<span class="m">${p.mo}</span><span class="d">~${p.d}</span><span class="w">${p.wd}</span>`;
  const n = dayN(today, e.date);
  return html`<span class="m">${p.mo}</span><span class="d">${p.d}</span><span class="w${n === 0 ? " now" : ""}">${n === 0 ? "Today" : p.wd}</span>`;
}

// The phone and narrow-width strip (under For You / Latest) and its bottom sheet with every row.
export function nextUpStrip(nu, { now }) {
  const N = nu.events.length;
  const tab = nu.kind === "aux" ? "Auxiliary" : "Coverage";
  const cards = nu.events.slice(0, RAIL_ROWS).map((e, n) => html`<a class="ec${hot(e) ? " hot" : ""}" href="#nu-sheet" data-sheet="${n}" role="listitem">
<span class="db">${dateBox(e, nu.today)}</span><span class="ec-b"><span class="ec-who"><span class="nu-av">${evPic(e)}</span><b>${e.name}</b>${
  e.ticker ? html`<span class="tick">${e.ticker}</span>` : ""}</span><span class="ec-t">${e.title}</span>
<span class="ec-m"><span class="ev2 t-${TONE[e.type] || "grey"}">${e.type}</span><span class="nu-in${hot(e) ? " g" : ""}">${countdown(e, now, nu.today)}</span></span></span></a>`);
  const tail = N > RAIL_ROWS ? html`<a class="ec more" href="#nu-sheet" data-sheet="-1">${IC_ARROW}See all ${N}</a>` : "";
  const strip = html`<section class="nus" aria-label="Next up"><div class="nus-hd"><h3>Next up · 30 days</h3><span class="nu-ct">${N}</span>${
    N ? html`<a class="see" href="#nu-sheet" data-sheet="-1">See all${IC_RIGHT}</a>` : ""}</div>
${N ? html`<div class="strip" role="list">${cards}${tail}</div>` : html`<p class="nus-empty">${EMPTY}</p>`}${nu.kind === "aux" ? notes(nu) : ""}</section>`;
  const sheet = html`<div class="sheet-bd"></div><div class="sheet" id="nu-sheet" role="dialog" aria-modal="true" aria-labelledby="nu-sheet-t" tabindex="-1"><div class="grab" aria-hidden="true"></div>
<div class="sheet-hd"><div><h2 id="nu-sheet-t">Next up <span class="nu-ct">${N}</span></h2><span class="sub">Next 30 days · ${tab}</span></div><a class="x" href="#" aria-label="Close">${IC_X}</a></div>
<div class="nu-body" role="list">${N ? list(nu.events, { now, today: nu.today }) : html`<div class="nu-empty">${EMPTY}</div>`}${notes(nu)}</div></div>`;
  return { strip, sheet };
}
