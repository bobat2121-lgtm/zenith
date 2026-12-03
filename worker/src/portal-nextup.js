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
// Every read is a SELECT, bounded, and fails open (an error drops that part, never the page). Nothing is written.
import { html, coName, pic, initials, glyphKind } from "./portal-html.js";
import { noticeDate, occurrences, gradedNotices, plainText } from "./calendar.js";
import { CALENDAR } from "./calendar.generated.js";
import { addDays, etParts, etToUtc, weekdayOf } from "./et.js";
import { earningsOn } from "./earnings-mode.js";
import { earningsEntry } from "./earnings-calendar.js";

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
  ["Earnings", /\b(results|earnings|quarterly report|financial report)\b|\bQ[1-4]\b[^.;]*\b(call|print|report)\b/i],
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

// clip(s): at most TITLE_MAX characters, cut at a word boundary with "…".
export function clip(s, n = TITLE_MAX) {
  if (s.length <= n) return s;
  const cut = s.slice(0, n);
  const sp = cut.lastIndexOf(" ");
  return `${(sp > n * 0.6 ? cut.slice(0, sp) : cut.slice(0, n - 1)).replace(/[\s,;:.(-]+$/, "")}…`;
}
// A vote list ("Votes on: ...", "Proposals: ...") ends the title: the meeting is the event, its agenda is detail.
const VOTE_LIST_RE = /\s*\b(?:votes? on|to vote on|proposals?|agenda)\s*:.*$/i;

// cleanTitle(text) -> { title, time }: the company's words without a leading date, internal ids or grading notes;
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
  s = clip(parts.join("; "));
  if (s) s = s[0].toUpperCase() + s.slice(1);
  return { title: s, time };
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

// --- Coverage ----------------------------------------------------------------------------------------
// coverageEvents(entries, { today, tickers, days }) -> { events, recurring: [{ weekday, tickers, text }] }
export function coverageEvents(entries, { today, tickers = null, days = NEXT_DAYS } = {}) {
  const to = addDays(today, days);
  const set = tickers ? new Set(tickers) : null;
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
    const { title, time } = notice ? noticeTitle(raw) : cleanTitle(raw);
    if (!title) continue;
    // The type is the first event's (a title can join several with "; ").
    const first = title.split("; ")[0];
    const kind = e.kind === "earnings" ? "Earnings"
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
    if (!notice && e.kind !== "earnings" && (SAID_RE.test(raw) || ((kind === "Event" || kind === "Deadline") && EXPECT_RE.test(raw)))) continue;
    events.push({
      date, approx, ticker: e.ticker, key: e.ticker, name: coName(e.ticker), type: kind, title,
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
  return { events: dedupe(events), recurring };
}

// A confirmed entry replaces an estimate of the same name and type on its day or inside its part of the month;
// then MERGE: one name's rows of one type on one day (and one part-of-month label) are one row: two notices of one
// event ("... to Announce ... Results" and "... Earnings Call"). The row keeps a time if any has one and the shortest
// title, or for earnings a derived "Q2 FY2027 results and call" when every title names the same quarter and year.
// The generic "Event" type merges only when one title holds the other (two unrelated items stay two rows).
// Earnings (EARNINGS not off): an entry from earnings_events carries eid (its event id). When the confirmed-entry rule
// drops such an entry (an expected earnings event beside a graded notice of the same name, type and day), the first
// matching confirmed entry carries that eid instead, so its row opens the event page; entries without eid are as before.
const norm = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const covers = (c, e) => c.key === e.key && c.type === e.type && (e.part ? c.date >= e.part[0] && c.date <= e.part[1] : c.date === e.date);
export function dedupe(list) {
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
  const src = [...g].sort((a, b) => a.title.length - b.title.length)[0];
  return { ...src, title: derived || src.title, time: src.time || g.find((e) => e.time)?.time || null,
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
       i.published, i.nm_first_seen, g.why, substr(i.excerpt, 1, 1200) AS excerpt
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
const NOTICE_TYPES = new Set(["Earnings", "Investor day", "Conference", "Meeting", "Event"]);
const shortName = (s) => String(s ?? "").split(" (", 1)[0].trim();
// Drops the date and time phrases a notice title carries ("on Friday, March 5, 2027", "at 9:00 a.m. ET").
const DATE_TAIL = new RegExp(`\\s*(?:,|\\bon|\\bfor|\\bat)?\\s*(?:(?:mon|tues|wednes|thurs|fri|satur|sun)day,?\\s+)?\\b${MONTH_WORD}\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?(?:,?\\s+20\\d\\d)?`, "gi");

// A notice's own title without its date and time ("... Results on December 2, 2026 at 5:00 p.m. ET").
export function noticeTitle(text) {
  const raw = plainText(text);
  const t = TIMEISH.exec(raw);
  let s = raw.replace(MARKERS[0], " ").replace(DATE_TAIL, "").replace(new RegExp(TIMEISH.source, "gi"), "").replace(/\s+(?:at|on)\s*$/i, "")
    .replace(/\s+/g, " ").replace(/[\s,;:.-]+$/, "").replace(/^[\s,;:.\-–—|]+/, "").trim();
  return { title: clip(s || raw), time: t ? t[0].replace(/\s+/g, " ") : null };
}

// The event's date (and time) in a notice: the first date (calendar.js noticeDate) of the title, then the stored
// excerpt, then the grader's why. The excerpt opens with the release's own publication day (a posting stamp
// "November 24, 2026 at 2:00 PM EST", a wire dateline "Nov. 24, 2026--"): every phrase naming that day is taken out
// of it first, so the event date later in the text (or else the why) is read, never the publication day. The title
// and the why name the event itself. No date stated: null (a date is never guessed).
const DATE_PHRASE = new RegExp(`\\b20\\d\\d-\\d\\d-\\d\\d\\b|\\b${MONTH_WORD}\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?\\b(?:,?\\s+20\\d\\d)?`, "gi");
export function eventDate({ title, excerpt, why }, ref, published) {
  const ms = Date.parse(published || "");
  const pub = Number.isFinite(ms) ? new Set([new Date(ms).toISOString().slice(0, 10), etParts(ms).date]) : null;
  let ex = plainText(excerpt);
  if (pub && ex) ex = ex.replace(DATE_PHRASE, (m) => (pub.has(noticeDate(m, null, ref)?.date) ? " " : m));
  for (const s of [plainText(title), ex, plainText(why)]) {
    const d = s ? noticeDate(s, null, ref) : null;
    if (d) return d;
  }
  return null;
}

// auxEvents(rows, { today, days }) -> events
export function auxEvents(rows, { today, days = NEXT_DAYS } = {}) {
  const to = addDays(today, days);
  const out = [];
  for (const r of rows || []) {
    const title = plainText(r.title);
    if (!NOTICE_RE.test(title) || excluded(title)) continue;
    const type = eventType(title);
    if (!NOTICE_TYPES.has(type)) continue;
    const ref = r.published || r.nm_first_seen;
    const d = eventDate({ title, excerpt: r.excerpt, why: r.why }, ref, r.published);
    if (!d || d.date < today || d.date > to) continue;
    const name = shortName(r.entity) || String(r.entity_key || "");
    const t = noticeTitle(title).title;
    out.push({
      date: d.date, approx: null, ticker: null, key: String(r.entity_key || ""), name, type, title: t || title,
      time: withZone(d.time || null, [title, r.excerpt, r.why]), confirmed: true, part: null, status: r.status || null, source_key: r.source_key || null,
      href: Number.isInteger(r.item_id) ? `/p/item?kind=aux&id=${r.item_id}` : null,
    });
  }
  return dedupe(out);
}

// --- Earnings (EARNINGS not off) -----------------------------------------------------------------------
// Expected and released earnings events of one pipeline in the window, with the watch row's display name.
// ?1 ?2 the call_at window (one day wider each side: call_at is UTC), ?3 ?4 the expected_date window, ?5 the pipeline.
export const NEXT_EARNINGS_SQL = `SELECT e.id, e.subject, e.pipeline, e.state, e.period_label, e.expected_date, e.expected_time, e.release_at, e.call_at,
       e.call_at_source, w.display_name, w.ticker AS watch_ticker
  FROM earnings_events e LEFT JOIN earnings_watch w ON w.id = e.watch_id
 WHERE e.pipeline = ?5 AND ((e.call_at IS NOT NULL AND e.call_at >= ?1 AND e.call_at < ?2)
     OR (e.call_at IS NULL AND e.expected_date >= ?3 AND e.expected_date < ?4))
 ORDER BY e.id LIMIT 200`;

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
  const r = await db.prepare(NEXT_EARNINGS_SQL)
    .bind(`${addDays(today, -1)}T00:00:00.000Z`, `${addDays(today, NEXT_DAYS + 2)}T00:00:00.000Z`, today, addDays(today, NEXT_DAYS + 1), pipeline).all();
  return r?.results || [];
}

// loadNextUp(vctx, kind) -> { kind, today, events, recurring }
export async function loadNextUp(vctx, kind) {
  const { env, now } = vctx;
  const db = env?.DB;
  const today = etParts(now).date;
  const tickers = Array.isArray(vctx.tickers) ? vctx.tickers : [];
  const earn = env && earningsOn(env);
  if (kind === "aux") {
    let events = [];
    try {
      const rows = (await db.prepare(auxNoticesSql(vctx.wide)).bind(new Date(now - AUX_NOTICE_DAYS * DAY).toISOString()).all())?.results || [];
      events = auxEvents(rows, { today });
    } catch { console.error("portal view failed", "next up aux notices"); }
    // Phase 5 (wide net): the drains' graded notices, their own read; fail-open on its own.
    const wideSql = auxWideNoticesSql(vctx.wide);
    if (wideSql) {
      try {
        const wide = (await db.prepare(wideSql).bind(new Date(now - AUX_NOTICE_DAYS * DAY).toISOString()).all())?.results || [];
        if (wide.length) events = dedupe([...events, ...auxEvents(wide.map((r) => ({ ...r, title: String(r.title ?? "").replace(LEAD_TAG, "") })), { today })]);
      } catch { console.error("portal view failed", "next up wide-net notices"); }
    }
    if (earn) {
      try { events = dedupe([...events, ...earningsEvents(await earningsRows(db, today, "aux"), { today, pipeline: "aux" })]); } catch { /* fail-open */ }
    }
    return { kind, today, events, recurring: [] };
  }
  let notices = [];
  try { notices = await gradedNotices(db, { sinceIso: new Date(now - NOTICE_DAYS * DAY).toISOString() }); } catch { console.error("portal view failed", "next up notices"); }
  const { events, recurring } = coverageEvents([...CALENDAR, ...notices], { today, tickers });
  let all = events;
  if (earn) {
    try { all = dedupe([...events, ...earningsEvents(await earningsRows(db, today, "coverage"), { today, tickers })]); } catch { /* fail-open */ }
  }
  return { kind, today, events: all, recurring };
}

// --- Rendering -------------------------------------------------------------------------------------------
const dayN = (today, date) => Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / DAY);
const dayParts = (date) => { const [, m, d] = date.split("-").map(Number); return { wd: WD[weekdayOf(date)], d, mo: MON3[m - 1] }; };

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

function dayHead(e, today) {
  const p = dayParts(e.date);
  if (e.part) return { k: `p:${e.approx}`, label: e.approx, sub: "approximate" };
  const n = dayN(today, e.date);
  if (e.approx) return { k: `${e.date}~`, label: `About ${p.wd} ${p.d} ${p.mo}`, sub: "" };
  if (n === 0) return { k: e.date, label: "Today", sub: `${p.wd} ${p.d} ${p.mo}` };
  if (n === 1) return { k: e.date, label: "Tomorrow", sub: `${p.wd} ${p.d} ${p.mo}` };
  return { k: e.date, label: `${p.wd} ${p.d} ${p.mo}`, sub: "" };
}

const evPic = (e) => pic(e.key, e.ticker || initials(e.name), { glyph: e.ticker ? null : glyphKind(e.source_key, e.status) });
const hot = (e) => TONE[e.type] === "gold";

function row(e, n, { lim = 0, now, today }) {
  const x = lim && n >= lim;
  const inner = html`<span class="nu-av">${evPic(e)}</span><span class="nu-who"><b>${e.name}</b>${e.ticker ? html`<span class="tick">${e.ticker}</span>` : ""}</span>
<span class="nu-in${hot(e) ? " g" : ""}">${countdown(e, now, today)}</span><span class="nu-t">${e.title}</span>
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

function notes(nu) {
  if (nu.kind === "aux") return html`<div class="nu-note">${IC_INFO}<span>${AUX_LINE}</span></div>`;
  return nu.recurring.map((r) => html`<div class="nu-note">${IC_REPEAT}<span>${r.text}</span></div>`);
}

// The laptop rail's panel: count, the first RAIL_ROWS rows, "Show all N".
export function nextUpRail(nu, { now }) {
  const N = nu.events.length;
  return html`<section class="panel nu" aria-label="Next up"><div class="nu-hd"><h3>Next up · 30 days</h3><span class="nu-ct" aria-label="${`${N} events`}">${N}</span></div>
${N ? html`<div class="nu-body" role="list">${list(nu.events, { lim: RAIL_ROWS, now, today: nu.today })}</div>` : html`<div class="nu-empty">${EMPTY}</div>`}
${notes(nu)}${N > RAIL_ROWS ? html`<div class="nu-foot"><button type="button" class="nu-more" aria-expanded="false" data-n="${N}"><span>Show all ${N}</span>${IC_DOWN}</button></div>` : ""}</section>`;
}

function dateBox(e, today) {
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
${N ? html`<div class="strip" role="list">${cards}${tail}</div>` : html`<p class="nus-empty">${EMPTY}</p>`}${nu.kind === "aux" ? html`<div class="nu-note">${IC_INFO}<span>${AUX_LINE}</span></div>` : ""}</section>`;
  const sheet = html`<div class="sheet-bd"></div><div class="sheet" id="nu-sheet" role="dialog" aria-modal="true" aria-labelledby="nu-sheet-t" tabindex="-1"><div class="grab" aria-hidden="true"></div>
<div class="sheet-hd"><div><h2 id="nu-sheet-t">Next up <span class="nu-ct">${N}</span></h2><span class="sub">Next 30 days · ${tab}</span></div><a class="x" href="#" aria-label="Close">${IC_X}</a></div>
<div class="nu-body" role="list">${N ? list(nu.events, { now, today: nu.today }) : html`<div class="nu-empty">${EMPTY}</div>`}${notes(nu)}</div></div>`;
  return { strip, sheet };
}
