// Earnings summaries: the Stock Analysis transcript adapter (pure parsers; switch EARNINGS; earnings-tick.js).
//   A watch's transcript source is "stockanalysis:<slug>"; its index page lists the calls
//   (https://stockanalysis.com/stocks/<slug>/transcripts/), each a link labelled "Earnings Call: Q3 2026"
//   followed by its date. A company listed abroad (its US ticker trades over the counter) has its calls under its home
//   listing: "stockanalysis:<exchange>/<TICKER>" (tsx/ABCD) reads /quote/tsx/ABCD/transcripts/, whose pages are titled
//   "(TSX:ABCD)"; the watch keeps its own ticker. parseIndex reads the links, matchEntry picks the event's call (same fiscal
//   period, or for an event keyed by date the first call on or after the release, within a date window),
//   parseTranscriptPage checks the page header against the index entry and joins the speaker turns.
//   The terms page text (mainSlice) is hashed weekly by the tick.
// No fetch and no statement here: the tick fetches through earnings-net.js and stores in earnings_texts.
import { parsePeriod } from "./earnings-detect.js";
import { etParts, addDays } from "./et.js";

export const SA_HOST = "stockanalysis.com";
export const SA_TERMS_URL = "https://stockanalysis.com/terms-of-use/";
export const SA_TEXT_TITLE = "Stock Analysis (data source: Quartr)";
export const INDEX_SCAN_BYTES = 400_000;
export const DATE_LOOKAHEAD = 2000;
export const READY_TURNS = 3;
export const READY_CHARS = 5000;
export const MATCH_DAYS_BEFORE = 1;
export const MATCH_DAYS_AFTER = 10;
export const PASTE_CALL_DAYS_BEFORE = 14;
const SLUG_RE = /^(?:[a-z0-9.-]{1,12}|[a-z]{2,8}\/[A-Z0-9][A-Z0-9.-]{0,11})$/;

// "stockanalysis:<slug>" -> slug, "stockanalysis:<exchange>/<TICKER>" -> "<exchange>/<TICKER>", else null.
export function slugOf(source) {
  const m = /^stockanalysis:(.*)$/.exec(String(source ?? ""));
  return m && SLUG_RE.test(m[1]) ? m[1] : null;
}
const transcriptsPath = (slug) => `/${slug.includes("/") ? "quote" : "stocks"}/${slug}/transcripts/`;
export const indexUrl = (slug) => `https://${SA_HOST}${transcriptsPath(slug)}`;
// The tickers a transcript page's title may carry for a watch: its own, and its home listing's ("TSX:ABCD") when the source names one.
export function titleTickers(w) {
  const slug = slugOf(w?.transcript_source);
  return [w?.ticker, slug?.includes("/") ? slug.replace("/", ":").toUpperCase() : null].filter(Boolean);
}

// --- Entities and dates ---------------------------------------------------------------------------
const NAMED = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
export function decodeEntities(s) {
  return String(s ?? "").replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|(amp|lt|gt|quot|apos|nbsp));/gi, (all, dec, hex, name) => {
    if (name) return NAMED[name.toLowerCase()];
    const cp = dec ? Number(dec) : parseInt(hex, 16);
    try { return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : all; } catch { return all; }
  });
}
// Each "<...>" (to the first ">" after the "<") replaced by one space, as s.replace(/<[^>]*>/g, " ") does, in linear
// time (that regex is quadratic on text of many "<" with no ">").
function dropAngles(s) {
  let out = "", pos = 0;
  for (;;) {
    const i = s.indexOf("<", pos);
    if (i === -1) break;
    const j = s.indexOf(">", i + 1);
    if (j === -1) break;
    out += s.slice(pos, i) + " ";
    pos = j + 1;
  }
  return out + s.slice(pos);
}
const clean = (s) => decodeEntities(dropAngles(String(s ?? ""))).replace(/\s+/g, " ").trim();

// --- Elements, in linear time ---------------------------------------------------------------------
// Upper-case ASCII letters lowered and nothing else, so every index matches the input's (a case-insensitive regex
// without the u flag never matches a non-ASCII character to an ASCII one).
const asciiLower = (s) => String(s).replace(/[A-Z]+/g, (m) => m.toLowerCase());
const WORD = /[a-z0-9_]/;
// The first <tag ...>inner</tag> element of html, the one the case-insensitive regex /<tag\b[^>]*>([\s\S]*?)<\/tag>/i
// finds, by indexOf scans (that regex is quadratic on a page of opening tags that never close).
// -> { inner, index, end } (end: just past the closing tag) | null. lower: asciiLower(html), when the caller has it.
export function firstElement(html, tag, lower = null) {
  const s = String(html ?? "");
  lower ??= asciiLower(s);
  const open = `<${tag}`, close = `</${tag}>`;
  let from = 0;
  for (;;) {
    const i = lower.indexOf(open, from);
    if (i === -1) return null;
    if (WORD.test(lower.charAt(i + open.length))) { from = i + 1; continue; }
    const gt = lower.indexOf(">", i + open.length);
    if (gt === -1) return null;                        // no later opening tag can end either
    const c = lower.indexOf(close, gt + 1);
    if (c === -1) return null;                         // nor close after a later one
    return { inner: s.slice(gt + 1, c), index: i, end: c + close.length };
  }
}

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const DATE_RE = /\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.? (\d{1,2}), (20\d\d)\b/;
// The first "Nov 10, 2026" in text -> "2026-11-10" (a real calendar date), else null.
export function firstDate(text) {
  const m = DATE_RE.exec(String(text ?? ""));
  if (!m) return null;
  const mo = MONTHS[m[1].toLowerCase()], d = Number(m[2]), y = Number(m[3]);
  const t = new Date(Date.UTC(y, mo - 1, d));
  if (t.getUTCMonth() !== mo - 1 || t.getUTCDate() !== d) return null;
  return `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

// --- Index ----------------------------------------------------------------------------------------
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// -> [{ url, id, label, date }] in page order, de-duplicated by url (first wins). Reads the first 400 KB.
export function parseIndex(html, slug) {
  if (!SLUG_RE.test(String(slug ?? ""))) return [];
  const s = String(html ?? "").slice(0, INDEX_SCAN_BYTES);
  const re = new RegExp(`<a href="(${escapeRe(transcriptsPath(slug))}(\\d{1,9})-([a-z0-9-]{1,80})\\/)"[^>]*>([^<]{1,200})<\\/a>`, "g");
  const out = [], seen = new Set();
  for (const m of s.matchAll(re)) {
    const url = `https://${SA_HOST}${m[1]}`;
    if (seen.has(url)) continue;
    seen.add(url);
    const after = s.slice(m.index + m[0].length, m.index + m[0].length + DATE_LOOKAHEAD);
    out.push({ url, id: m[2], label: decodeEntities(m[4]).replace(/\s+/g, " ").trim(), date: firstDate(after) });
  }
  return out;
}

const isCall = (label) => /^Earnings Call:/.test(String(label ?? ""));
const releaseDate = (event) => (event?.release_at && Number.isFinite(Date.parse(event.release_at)) ? etParts(Date.parse(event.release_at)).date : null);

// The index entry of the event's call, else null. Only "Earnings Call:" entries; the entry date must lie
// within [release ET date - 1 day, release ET date + 10 days]. An event keyed by fiscal period (FY2026Q3)
// takes the entry of the same period; an event keyed by date (R... / N...) the first entry dated on or
// after the release.
export function matchEntry(entries, event) {
  const rel = releaseDate(event);
  if (!rel || !Array.isArray(entries)) return null;
  const lo = addDays(rel, -MATCH_DAYS_BEFORE), hi = addDays(rel, MATCH_DAYS_AFTER);
  const key = String(event?.period_key ?? "");
  const byPeriod = /^FY\d{4}Q[1-4]$/.test(key);
  const ok = entries.filter((e) => e && isCall(e.label) && e.date && e.date <= hi
    && (byPeriod ? e.date >= lo && parsePeriod(e.label)?.key === key : e.date >= rel));
  ok.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return ok[0] || null;
}

// An owner's pasted page (its <h1> and date) for an event keyed by date: an "Earnings Call:" page dated from
// PASTE_CALL_DAYS_BEFORE days before the release's ET date (a 10-Q filed after the call) to MATCH_DAYS_AFTER days after it.
export function pastedCallOk({ label, date }, event) {
  const rel = releaseDate(event);
  if (!rel || !date || !isCall(label) || /^FY\d{4}Q[1-4]$/.test(String(event?.period_key ?? ""))) return false;
  return date >= addDays(rel, -PASTE_CALL_DAYS_BEFORE) && date <= addDays(rel, MATCH_DAYS_AFTER);
}

// --- Transcript page ------------------------------------------------------------------------------
// -> { title, h1, date }: the <title> text, the <h1> text and the first date after the </h1>.
export function pageHeader(html) {
  const s = String(html ?? "");
  const lower = asciiLower(s);
  const t = firstElement(s, "title", lower);
  const title = clean(t ? t.inner : "");
  const h = firstElement(s, "h1", lower);
  const h1 = h ? clean(h.inner) : "";
  const date = h ? firstDate(clean(s.slice(h.end, h.end + 20_000))) : null;
  return { title, h1, date };
}

const PIECE = /<div class="text-lg font-bold[^"]*">([^<]*)<\/div>|<span class="transcript-sentence[^"]*"[^>]*>([^<]*)<\/span>/g;
// -> { status: "ok" | "not_ready", text, turns, chars, speakers } | { status: "rejected", reason: "header_mismatch" }
// The header must match the index entry: "(<TICKER>)" in the <title> when a ticker is given (a list: any of them), the <h1> equal
// to the entry label, the first date after it equal to the entry date. Body: from aria-label="Full transcript",
// speaker headings and sentences in document order, "<Speaker>: <sentence> <sentence> ..." per turn, turns
// separated by a blank line. Ready at READY_TURNS turns and READY_CHARS characters.
export function parseTranscriptPage(html, { ticker = null, label, date } = {}) {
  const s = String(html ?? "");
  const h = pageHeader(s);
  const tickers = [ticker].flat().filter(Boolean);
  if ((tickers.length && !tickers.some((t) => h.title.includes(`(${t})`))) || h.h1 !== String(label ?? "").trim() || h.date !== date) {
    return { status: "rejected", reason: "header_mismatch" };
  }
  const start = s.indexOf('aria-label="Full transcript"');
  const turns = [];
  if (start !== -1) {
    let cur = null;
    for (const m of s.slice(start).matchAll(PIECE)) {
      if (m[1] !== undefined) { cur = { speaker: decodeEntities(m[1]).replace(/\s+/g, " ").trim(), parts: [] }; turns.push(cur); continue; }
      const sentence = decodeEntities(m[2]).replace(/\s+/g, " ").trim();
      if (!sentence) continue;
      if (!cur) { cur = { speaker: "", parts: [] }; turns.push(cur); }
      cur.parts.push(sentence);
    }
  }
  const kept = turns.filter((t) => t.parts.length);
  const text = kept.map((t) => (t.speaker ? `${t.speaker}: ${t.parts.join(" ")}` : t.parts.join(" "))).join("\n\n");
  const speakers = [...new Set(kept.map((t) => t.speaker).filter(Boolean))];
  const ready = kept.length >= READY_TURNS && text.length >= READY_CHARS;
  return { status: ready ? "ok" : "not_ready", text, turns: kept.length, chars: text.length, speakers };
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
