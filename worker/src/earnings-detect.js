// Earnings summaries: the pure detection rules (switch EARNINGS; earnings-tick.js runs them).
//   parseFilingTitleE / classifyItem: which collected item is an earnings release or a date notice;
//   isResultsReleaseTitle / isNoticeTitle: release and notice title wording;
//   parsePeriod: the fiscal period a release or a title names ("FY2026Q3");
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
const NOT_RESULTS = /\bresults\s+(?:conference\s+call|call|webcast)\b|\b(?:to|will)\s+(?:report|announce|release|host|present|discuss)\b|\b(?:date|dates|schedules?|scheduled|invit\w*|reminder|upcoming|preliminary|expects?|guidance\s+for|vote|voting|election)\b|\b(?:annual|general|special|shareholders'?|stockholders'?)\s+meeting\b/i;
const LETTER = /\b(?:shareholder|stockholder|investor)s?['’]?\s+letter\b|\bletter\s+to\s+(?:share|stock)holders\b/i;
const CLAUSE_BREAK = /\s*;\s*|\s+[-–—|]\s+/;

// Each clause (split at ";" and spaced dashes) is read on its own: "Reports Q3 Results; Conference Call
// Today" is a release, "to Report Third Quarter Results on ..." is not.
export function isResultsReleaseTitle(title) {
  return String(title || "").split(CLAUSE_BREAK).some((c) => (RESULTS_TITLE.test(c) || LETTER.test(c)) && !NOT_RESULTS.test(c));
}

const NOTICE = /\b(?:to|will)\s+(?:report|announce|release|host)\b[^;]{0,120}\b(?:results|earnings)\b|\b(?:results|earnings)\s+(?:conference\s+)?call\b|\bearnings\s+(?:release\s+)?dates?\b/i;
export function isNoticeTitle(title) {
  const t = String(title || "");
  return !isResultsReleaseTitle(t) && NOTICE.test(t);
}

// The opening of a release document passes when one of its lines reads as a results title (a 6-K's
// EX-99.1 headline). Lines are read apart, so a later "expects" sentence does not undo the headline.
export function opensAsResults(text, chars = 600) {
  return String(text || "").slice(0, chars).split(/\n+/).some((line) => isResultsReleaseTitle(line.replace(/\s+/g, " ").trim()));
}

// --- Classification -------------------------------------------------------------------------------
// -> { role: "release" | "notice", src: "sec" | "ir", form, filed?, kind_hint?, last_status? } or { ignored: reason }.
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
  if (isResultsReleaseTitle(item?.title)) return { role: "release", src: "ir", form: null };
  if (isNoticeTitle(item?.title)) return { role: "notice", src: "ir", form: null };
  return { ignored: "not_earnings" };
}

// --- Fiscal periods -------------------------------------------------------------------------------
const QWORD = "(first|second|third|fourth|1st|2nd|3rd|4th)";
const QNUM = { first: 1, second: 2, third: 3, fourth: 4, "1st": 1, "2nd": 2, "3rd": 3, "4th": 4 };
const qOf = (w) => QNUM[String(w).toLowerCase()];
const yearOf = (y) => (String(y).length === 2 ? 2000 + Number(y) : Number(y));
// [regex, (match) -> { q, fy } | null]; the earliest match in the text wins, ties go to the earlier row.
const PERIOD_RULES = [
  [new RegExp(`\\b${QWORD}\\s+quarter\\s+(?:of\\s+)?(?:fiscal\\s+(?:year\\s+)?)?(20\\d\\d)\\b`, "i"), (m) => ({ q: qOf(m[1]), fy: yearOf(m[2]) })],
  [new RegExp(`\\bfiscal\\s+(?:year\\s+)?(20\\d\\d)\\s+${QWORD}\\s+quarter\\b`, "i"), (m) => ({ q: qOf(m[2]), fy: yearOf(m[1]) })],
  [new RegExp(`\\b(?:fiscal\\s+)?(20\\d\\d)\\s+${QWORD}\\s+(?:fiscal\\s+)?quarter\\b`, "i"), (m) => ({ q: qOf(m[2]), fy: yearOf(m[1]) })],
  [new RegExp(`\\b${QWORD}\\s+fiscal\\s+quarter\\s+(?:of\\s+)?(?:fiscal\\s+)?(20\\d\\d)\\b`, "i"), (m) => ({ q: qOf(m[1]), fy: yearOf(m[2]) })],
  [/\bQ([1-4])\s*(?:FY\s?)?'?(20\d\d|\d\d)\b/i, (m) => ({ q: Number(m[1]), fy: yearOf(m[2]) })],
  [/\b(?:fourth\s+quarter\s+and\s+)?(?:full[\s-]year|fiscal(?:\s+year)?|year[\s-]end(?:ed)?)\s+(20\d\d)\b/i, (m) => ({ q: 4, fy: yearOf(m[1]) })],
  // A quarter word with no year: the reference date's year (a fourth quarter reported in January-April
  // belongs to the year before). Needs refDate.
  [new RegExp(`\\b${QWORD}\\s+(?:fiscal\\s+)?quarter\\b`, "i"), (m, ref) => {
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
  const s = `${title ? `${title}\n` : ""}${String(text ?? "").slice(0, PERIOD_SCAN_CHARS)}`;
  const ref = /^\d{4}-\d{2}-\d{2}$/.test(String(refDate || "")) ? String(refDate) : null;
  let best = null;
  for (const [re, read] of PERIOD_RULES) {
    const m = re.exec(s);
    if (!m || (best && m.index >= best.index)) continue;
    const v = read(m, ref);
    if (!v || !v.q || !(v.fy >= 2000 && v.fy <= 2099)) continue;
    best = { index: m.index, q: v.q, fy: v.fy, label: m[0].replace(/\s+/g, " ").trim().slice(0, 80) };
  }
  return best ? { q: best.q, fy: best.fy, label: best.label, key: `FY${best.fy}Q${best.q}` } : null;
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
