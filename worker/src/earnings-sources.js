// Earnings summaries: the Stock Analysis transcript adapter (pure parsers; switch EARNINGS; earnings-tick.js).
//   A watch's transcript source is "stockanalysis:<slug>"; its index page lists the calls
//   (https://stockanalysis.com/stocks/<slug>/transcripts/), each a link labelled "Earnings Call: Q3 2026"
//   followed by its date. parseIndex reads the links, matchEntry picks the event's call (same fiscal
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
const SLUG_RE = /^[a-z0-9.-]{1,12}$/;

// "stockanalysis:<slug>" -> slug, else null.
export function slugOf(source) {
  const m = /^stockanalysis:(.*)$/.exec(String(source ?? ""));
  return m && SLUG_RE.test(m[1]) ? m[1] : null;
}
export const indexUrl = (slug) => `https://${SA_HOST}/stocks/${slug}/transcripts/`;

// --- Entities and dates ---------------------------------------------------------------------------
const NAMED = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
export function decodeEntities(s) {
  return String(s ?? "").replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|(amp|lt|gt|quot|apos|nbsp));/gi, (all, dec, hex, name) => {
    if (name) return NAMED[name.toLowerCase()];
    const cp = dec ? Number(dec) : parseInt(hex, 16);
    try { return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : all; } catch { return all; }
  });
}
const clean = (s) => decodeEntities(String(s ?? "").replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();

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
  const re = new RegExp(`<a href="(\\/stocks\\/${escapeRe(slug)}\\/transcripts\\/(\\d{1,9})-([a-z0-9-]{1,80})\\/)"[^>]*>([^<]{1,200})<\\/a>`, "g");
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

// --- Transcript page ------------------------------------------------------------------------------
// -> { title, h1, date }: the <title> text, the <h1> text and the first date after the </h1>.
export function pageHeader(html) {
  const s = String(html ?? "");
  const title = clean(/<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(s)?.[1] ?? "");
  const h = /<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(s);
  const h1 = h ? clean(h[1]) : "";
  const date = h ? firstDate(clean(s.slice(h.index + h[0].length, h.index + h[0].length + 20_000))) : null;
  return { title, h1, date };
}

const PIECE = /<div class="text-lg font-bold[^"]*">([^<]*)<\/div>|<span class="transcript-sentence[^"]*"[^>]*>([^<]*)<\/span>/g;
// -> { status: "ok" | "not_ready", text, turns, chars, speakers } | { status: "rejected", reason: "header_mismatch" }
// The header must match the index entry: "(<TICKER>)" in the <title> when a ticker is given, the <h1> equal
// to the entry label, the first date after it equal to the entry date. Body: from aria-label="Full transcript",
// speaker headings and sentences in document order, "<Speaker>: <sentence> <sentence> ..." per turn, turns
// separated by a blank line. Ready at READY_TURNS turns and READY_CHARS characters.
export function parseTranscriptPage(html, { ticker = null, label, date } = {}) {
  const s = String(html ?? "");
  const h = pageHeader(s);
  if ((ticker && !h.title.includes(`(${ticker})`)) || h.h1 !== String(label ?? "").trim() || h.date !== date) {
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
  const m = /<main\b[^>]*>([\s\S]*?)<\/main>/i.exec(s);
  return m ? m[1] : s;
}
