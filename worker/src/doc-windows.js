// Windows of a stored document: the constants, the parts a document is split into, how many windows it
// has and where each lies, the window map the more route serves, and the two switch readers of the claim's
// cut object. Pure: no Worker global, no database call, no clock, no log; it imports only the excerpt cover
// (text-segments.js) and the figure count of the cut record (cut-manifest.js), so the claim handlers, the
// more route and later readers share one definition. Document text is data: nothing here builds a pattern
// from it.
//
// Switches (Worker secrets, trimmed and lower-cased; unset or unknown = off):
//   CLAIM_CUT   off | coverage | aux | on   the cut object on claimed items (cut-line.js)
//   MORE_READS  off | coverage | aux | on   windows of the stored document may be served; cut.more is 1
import { excerptCover } from "./text-segments.js";
import { countFigures } from "./cut-manifest.js";

export const WINDOW_CHARS = 4000;
export const WINDOW_STRIDE = 3600; // 400 characters of overlap: a sentence across a boundary is whole in one window
export const WINDOWS_MAX = 64;

const norm = (v) => String(v ?? "").trim().toLowerCase();
const scopedOn = (value, pipeline) => { const v = norm(value); return v === "on" || v === pipeline; };
export const cutOn = (env, pipeline) => scopedOn(env?.CLAIM_CUT, pipeline);
export const moreOn = (env, pipeline) => scopedOn(env?.MORE_READS, pipeline);

const PART_NAMES = { sec: ["filing", "exhibit"], fedreg: ["head", "supplementary"] };
const SINGLE = { sec: "filing", fedreg: "head", pdf: "pages", page: "text", feed: "text" };
const isRange = (r) => Array.isArray(r) && r.length === 2 && r.every((n) => Number.isSafeInteger(n) && n >= 0);

// [{ part, start, end }] in UTF-16 units over a document of `chars` units. A sec or fedreg document kept with
// both parts names their two ranges, clamped to `chars` (the "\n\n" between them belongs to neither); with
// `{}` it is one part (filing / head). pdf is one part `pages`; page and feed one part `text`. Empty ranges
// are dropped. A malformed parts_json (or an unknown kind) gives one part `text` over [0, chars).
export function docParts(chars, partsJson, kind) {
  const n = Number.isSafeInteger(chars) && chars > 0 ? chars : 0;
  const whole = (part) => (n > 0 ? [{ part, start: 0, end: n }] : []);
  let parts;
  try {
    parts = typeof partsJson === "string" ? JSON.parse(partsJson) : partsJson;
  } catch {
    return whole("text");
  }
  if (!parts || typeof parts !== "object" || Array.isArray(parts) || !SINGLE[kind]) return whole("text");
  const names = PART_NAMES[kind];
  if (names && (names[0] in parts || names[1] in parts)) {
    if (!names.every((k) => isRange(parts[k]))) return whole("text");
    return names.map((part) => ({ part, start: Math.min(parts[part][0], n), end: Math.min(parts[part][1], n) }))
      .filter((p) => p.end > p.start);
  }
  return whole(SINGLE[kind]);
}

// How many windows the document has: per part of length L > 0, 1 + ceil(max(0, L - WINDOW_CHARS) / WINDOW_STRIDE),
// summed and capped at WINDOWS_MAX. Lengths only: a window edge moved by one unit to keep a surrogate pair whole
// never changes the count.
export function windowCount(chars, partsJson, kind) {
  let total = 0;
  for (const p of docParts(chars, partsJson, kind)) {
    const len = p.end - p.start;
    if (len > 0) total += 1 + Math.ceil(Math.max(0, len - WINDOW_CHARS) / WINDOW_STRIDE);
  }
  return Math.min(total, WINDOWS_MAX);
}

const isHigh = (c) => c >= 0xd800 && c <= 0xdbff;
const isLow = (c) => c >= 0xdc00 && c <= 0xdfff;

// [{ n, part, start, end }]: the windows of a stored document, numbered from 1 across its parts, at most
// WINDOWS_MAX. In each part the k-th window starts at part.start + k * WINDOW_STRIDE and ends WINDOW_CHARS
// later or at the part's end; the last starts where it reaches the end. An edge never splits a surrogate
// pair: a start on the low half moves one unit forward and an end after a high half one unit back, so the
// pair lies whole in the neighbouring window (the overlap is 400 units) and the count equals windowCount().
export function windowsOf(body, partsJson, kind) {
  const b = typeof body === "string" ? body : "";
  const out = [];
  for (const p of docParts(b.length, partsJson, kind)) {
    const len = p.end - p.start;
    const count = 1 + Math.ceil(Math.max(0, len - WINDOW_CHARS) / WINDOW_STRIDE);
    for (let k = 0; k < count; k++) {
      if (out.length >= WINDOWS_MAX) return out;
      let start = p.start + k * WINDOW_STRIDE;
      let end = Math.min(start + WINDOW_CHARS, p.end);
      if (k > 0 && isLow(b.charCodeAt(start))) start += 1;
      if (end < p.end && isHigh(b.charCodeAt(end - 1))) end -= 1;
      out.push({ n: out.length + 1, part: p.part, start, end });
    }
  }
  return out;
}

// Characters of [start, end) inside the merged intervals.
function overlap(ranges, start, end) {
  let n = 0;
  for (const [a, b] of ranges) n += Math.max(0, Math.min(b, end) - Math.max(a, start));
  return n;
}
// Positions of every form feed (pdf page breaks), found by indexOf.
function feeds(body) {
  const out = [];
  for (let i = body.indexOf(""); i !== -1; i = body.indexOf("", i + 1)) out.push(i);
  return out;
}
const before = (list, pos) => { let n = 0; for (const x of list) { if (x < pos) n++; else break; } return n; };

function entry(body, w, kind, cover, pageBreaks) {
  const e = { n: w.n, part: w.part, start: w.start, end: w.end };
  if (kind === "pdf") e.pages = [1 + before(pageBreaks, w.start), 1 + before(pageBreaks, Math.max(w.start, w.end - 1))];
  e.figures = countFigures(body.slice(w.start, w.end));
  const len = w.end - w.start;
  e.in_excerpt_pct = len > 0 ? Math.round((100 * overlap(cover, w.start, w.end)) / len) : 0;
  return e;
}

// Per window { n, part, start, end, pages?, figures, in_excerpt_pct }: pages (pdf only) the first and last
// stored page the window touches, counted by form feeds; figures the cut record's figure count of the window
// text; in_excerpt_pct the share of the window the served excerpt shows (excerptCover, a hint: a miss lowers
// it, never raises it). With `only` (a window number) just that window's entry, or null when there is none.
export function windowMap(body, partsJson, kind, excerpt, status, { only = null } = {}) {
  const b = typeof body === "string" ? body : "";
  const ws = windowsOf(b, partsJson, kind);
  const pick = only == null ? ws : ws.filter((w) => w.n === only);
  if (only != null && !pick.length) return null;
  const cover = typeof excerpt === "string" && excerpt ? excerptCover(b, excerpt, { status: status ?? null, kind: kind ?? null }) : [];
  const pageBreaks = kind === "pdf" ? feeds(b) : [];
  const out = pick.map((w) => entry(b, w, kind, cover, pageBreaks));
  return only == null ? out : out[0];
}
