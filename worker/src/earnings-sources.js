// Earnings summaries: the Stock Analysis transcript adapter (pure parsers; switch EARNINGS; earnings-tick.js).
//   A watch's transcript source is "stockanalysis:<slug>"; its index page lists the calls
//   (https://stockanalysis.com/stocks/<slug>/transcripts/), each a link labelled "Earnings Call: Q3 2026"
//   followed by its date. A company listed abroad (its US ticker trades over the counter) has its calls under its home
//   listing: "stockanalysis:<exchange>/<TICKER>" (tsx/ABCD) reads /quote/tsx/ABCD/transcripts/, whose pages are titled
//   "(TSX:ABCD)"; the watch keeps its own ticker. parseIndex reads the links, matchEntry picks the event's call (same fiscal
//   period, or for an event keyed by date the first call on or after the release, within a date window),
//   parseTranscriptPage checks the page header against the index entry and joins the speaker turns.
//   The terms page text (mainSlice) is hashed weekly by the tick.
// Everything but the terms page and the owner's pasted pages is in transcript-pages.js, which another Worker bundles too.
// No fetch and no statement here: the tick fetches through earnings-net.js and stores in earnings_texts.
import { parsePeriod } from "./earnings-detect.js";
import { addDays } from "./et.js";
import { MATCH_DAYS_AFTER, MONTHS, asciiLower, escapeRe, firstElement, isCall, releaseDate, slugOf } from "./transcript-pages.js";
export { SA_HOST, INDEX_SCAN_BYTES, DATE_LOOKAHEAD, READY_TURNS, READY_CHARS, MATCH_DAYS_BEFORE, MATCH_DAYS_AFTER, slugOf, indexUrl, decodeEntities, firstElement,
  firstDate, parseIndex, matchEntry, pageHeader, parseTranscriptPage } from "./transcript-pages.js";

export const SA_TERMS_URL = "https://stockanalysis.com/terms-of-use/";
export const SA_TEXT_TITLE = "Stock Analysis (data source: Quartr)";
export const PASTE_CALL_DAYS_BEFORE = 14;
// The tickers a transcript page's title may carry for a watch: its own, and its home listing's ("TSX:ABCD") when the source names one.
export function titleTickers(w) {
  const slug = slugOf(w?.transcript_source);
  return [w?.ticker, slug?.includes("/") ? slug.replace("/", ":").toUpperCase() : null].filter(Boolean);
}

// An owner's pasted page (its <h1> and date) for an event keyed by date: an "Earnings Call:" page dated from
// PASTE_CALL_DAYS_BEFORE days before the release's ET date (a 10-Q filed after the call) to MATCH_DAYS_AFTER days after it.
export function pastedCallOk({ label, date }, event) {
  const rel = releaseDate(event);
  if (!rel || !date || !isCall(label) || /^FY\d{4}Q[1-4]$/.test(String(event?.period_key ?? ""))) return false;
  return date >= addDays(rel, -PASTE_CALL_DAYS_BEFORE) && date <= addDays(rel, MATCH_DAYS_AFTER);
}

// --- Terms page -----------------------------------------------------------------------------------
// The <main> element's inner HTML, else the whole page.
export function mainSlice(html) {
  const s = String(html ?? "");
  const m = firstElement(s, "main");
  return m ? m.inner : s;
}

// --- Owner-pasted pages ---------------------------------------------------------------------------
// The page part a pasted page's text comes from: the <main> element's inner HTML, else the first <article>'s,
// else the whole page. Only text is ever taken from it (earningsHtmlText); nothing in it is run or followed.
export function pasteSlice(html) {
  const s = String(html ?? "");
  const lower = asciiLower(s);
  const m = firstElement(s, "main", lower) || firstElement(s, "article", lower);
  return m ? m.inner : s;
}

export const PASTE_SCAN_CHARS = 6000;
const PASTE_PERIOD_TRIES = 40;
const MONTH_DATE_RE = /\b(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(20\d\d)\b/gi;
const ISO_DATE_RE = /\b(20\d\d)-(\d{2})-(\d{2})\b/g;
const US_DATE_RE = /\b(\d{1,2})\/(\d{1,2})\/(20\d\d)\b/g;
const ymd = (y, m, d) => {
  const t = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)));
  if (t.getUTCFullYear() !== Number(y) || t.getUTCMonth() !== Number(m) - 1 || t.getUTCDate() !== Number(d)) return null;
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
};
// True when `date` (YYYY-MM-DD) is written in the first PASTE_SCAN_CHARS characters of text, as "Nov 10, 2026",
// "November 10th 2026", "2026-11-10" or "11/10/2026".
export function dateWritten(text, date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date ?? ""))) return false;
  const s = String(text ?? "").slice(0, PASTE_SCAN_CHARS);
  for (const m of s.matchAll(MONTH_DATE_RE)) if (ymd(m[3], MONTHS[m[1].slice(0, 3).toLowerCase()], m[2]) === date) return true;
  for (const m of s.matchAll(ISO_DATE_RE)) if (ymd(m[1], m[2], m[3]) === date) return true;
  for (const m of s.matchAll(US_DATE_RE)) if (ymd(m[3], m[1], m[2]) === date) return true;
  return false;
}
// True when the fiscal period `key` (FY2026Q3) is named in the first PASTE_SCAN_CHARS characters of text: each period
// parsePeriod reads there in turn (it reads the first one of its window), not only the first.
export function periodWritten(text, key, { refDate = null } = {}) {
  if (!/^FY\d{4}Q[1-4]$/.test(String(key ?? ""))) return false;
  const s = String(text ?? "").slice(0, PASTE_SCAN_CHARS);
  let pos = 0;
  for (let i = 0; i < PASTE_PERIOD_TRIES && pos < s.length; i++) {
    const rest = s.slice(pos);
    const p = parsePeriod(rest, { refDate });
    if (!p) return false;
    if (p.key === key) return true;
    // Past the period just read (its words, as written): a part of it is never read again as another period.
    const m = new RegExp(p.label.split(" ").map(escapeRe).join("\\s+"), "i").exec(rest);
    if (!m) return false;
    pos += m.index + Math.max(1, m[0].length);
  }
  return false;
}
