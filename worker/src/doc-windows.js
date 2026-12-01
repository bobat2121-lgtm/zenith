// Windows of a stored document: the constants, the parts a document is split into and how many windows
// it has, and the two switch readers of the claim's cut object. Pure: no import, no Worker global, no
// database call, so the claim handlers and later readers share one definition.
//
// Switches (Worker secrets, trimmed and lower-cased; unset or unknown = off):
//   CLAIM_CUT   off | coverage | aux | on   the cut object on claimed items (cut-line.js)
//   MORE_READS  off | coverage | aux | on   windows of the stored document may be served; cut.more is 1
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
