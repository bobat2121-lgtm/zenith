// Text segments: where the Worker inserted text of its own into a text it stores or serves, so a quote
// is matched only inside one stretch of source text. Pure, no imports: the Worker's quote checker and the
// grader CLI load the same file. Every rule here only splits; splitting more can only turn a match into a
// miss, never a miss into a match (fail closed). Segments are half-open [start, end) offsets in UTF-16
// units of the raw string; empty segments are dropped. Text is data: no pattern is built from it, and
// every scan below is a linear walk or indexOf.
//   excerptSegments(text, { status, kind, url })  a served excerpt: " … " gap markers and the
//            "\nEX-99.1: " exhibit label belong to no segment; a Federal Register excerpt (kind fedreg or
//            a federalregister.gov URL) is one segment a line, with its "Agency: " / "Dates: " labels
//            left out, its first line split at the first ": " and its Agency line at each "; "; a pdf
//            excerpt (status pdf) leaves out the "N) " the reader writes for a line-initial "N. ".
//   docSegments(body, { source_kind, parts_json })  a stored document: sec and fedreg by their part
//            ranges (the "\n\n" join belongs to no segment; every "\n\n" splits), a fedreg head as an
//            excerpt's head lines; pdf split at each form feed; page and feed one segment.
//   lineSegments(text)   one segment a line (the autonomy block, sheet lines).
//   wholeSegment(text)   the whole text (a title, a grader's source text).
//   excerptCover(body, excerpt, opts)  the intervals of a document an excerpt shows: each excerpt
//            segment of at least 40 characters (trimmed) found in the body by indexOf, else each of its
//            lines of at least 40 characters; merged. A hint: a miss lowers coverage, never raises it.
//   DISPLAY_BREAK, DISPLAY_DROP, DISPLAY_SPACE  the character classes the CLI's display transform uses
//            to print untrusted text one line at a time (the CLI holds copies of these sources).

export const DISPLAY_BREAK = /\r\n|[\n\r\v\f\u0085\u2028\u2029]/;
export const DISPLAY_DROP = /\p{Cf}/gu;
export const DISPLAY_SPACE = /[\u0000-\u0008\u000e-\u001f\u007f-\u009f\t]/g;

const GAP = " \u2026 ";
const EX_LABEL = "\nEX-99.1: ";
const COVER_MIN = 40;
const BREAKS = new Set(["\n", "\r", "\v", "\f", "\u0085", "\u2028", "\u2029"]);

const str = (s) => (typeof s === "string" ? s : "");

// Every occurrence of a fixed needle, as excluded ranges.
function excludeAll(text, needle, out, from = 0, to = text.length) {
  let i = text.indexOf(needle, from);
  while (i !== -1 && i + needle.length <= to) {
    out.push([i, i + needle.length]);
    i = text.indexOf(needle, i + 1);
  }
}

// The parts of [from, to) not covered by the excluded ranges, in order, empty ones dropped.
function complement(excluded, from, to) {
  const ex = excluded.filter(([a, b]) => b > from && a < to).sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  const out = [];
  let at = from;
  for (const [a, b] of ex) {
    if (a > at) out.push([at, Math.min(a, to)]);
    if (b > at) at = b;
    if (at >= to) break;
  }
  if (at < to) out.push([at, to]);
  return out.filter(([a, b]) => b > a);
}

// Line starts and ends within [from, to): a line ends before a "\n".
function linesOf(text, from, to) {
  const out = [];
  let s = from;
  for (let i = from; i < to; i++) {
    if (text[i] === "\n") { out.push([s, i]); s = i + 1; }
  }
  out.push([s, to]);
  return out;
}

// Federal Register head lines within [from, to): every "\n" splits; a leading "Agency: " or "Dates: " is
// left out; the first line splits at its first ": "; an Agency line splits at each "; ".
function fedregLines(text, from, to, out) {
  const lines = linesOf(text, from, to);
  lines.forEach(([a, b], k) => {
    if (b < to) out.push([b, b + 1]);
    if (text.startsWith("Agency: ", a) && a + 8 <= b) {
      out.push([a, a + 8]);
      excludeAll(text, "; ", out, a + 8, b);
    } else if (text.startsWith("Dates: ", a) && a + 7 <= b) {
      out.push([a, a + 7]);
    }
    if (k === 0) {
      const c = text.indexOf(": ", a);
      if (c !== -1 && c + 2 <= b) out.push([c, c + 2]);
    }
  });
}

function hostOf(url) {
  if (typeof url !== "string" || !url) return "";
  try { return new URL(url).hostname.toLowerCase(); } catch { return ""; }
}
const isFedreg = (kind, url) => {
  if (kind === "fedreg") return true;
  const h = hostOf(url);
  return h === "federalregister.gov" || h.endsWith(".federalregister.gov");
};
const isDigit = (c) => c >= "0" && c <= "9";

export function excerptSegments(text, { status = null, kind = null, url = null } = {}) {
  const t = str(text);
  if (!t) return [];
  const ex = [];
  excludeAll(t, GAP, ex);
  excludeAll(t, EX_LABEL, ex);
  if (isFedreg(kind, url)) fedregLines(t, 0, t.length, ex);
  if (status === "pdf") {
    for (const [a, b] of linesOf(t, 0, t.length)) {
      let i = a;
      while (i < b && i - a < 3 && isDigit(t[i])) i++;
      if (i > a && t[i] === ")" && t[i + 1] === " " && i + 2 <= b) ex.push([a, i + 2]);
    }
  }
  return complement(ex, 0, t.length);
}

function partsOf(parts_json) {
  let p = parts_json;
  if (typeof p === "string") { try { p = JSON.parse(p); } catch { return null; } }
  return p && typeof p === "object" && !Array.isArray(p) ? p : null;
}
const validRange = (v, n) => Array.isArray(v) && v.length === 2 && Number.isSafeInteger(v[0]) && Number.isSafeInteger(v[1])
  && v[0] >= 0 && v[0] <= v[1] && v[1] <= n;

export function docSegments(body, { source_kind = null, parts_json = null } = {}) {
  const t = str(body);
  if (!t) return [];
  const ex = [];
  if (source_kind === "pdf") {
    excludeAll(t, "\f", ex);
    return complement(ex, 0, t.length);
  }
  if (source_kind !== "sec" && source_kind !== "fedreg") return [[0, t.length]];
  const parts = partsOf(parts_json);
  const named = parts ? Object.entries(parts).filter(([, v]) => validRange(v, t.length)) : [];
  if (named.length) {
    // Only the part ranges hold source text; whatever lies between or around them (the join) is left out.
    const ranges = named.map(([, v]) => v).sort((x, y) => x[0] - y[0]);
    let at = 0;
    for (const [a, b] of ranges) { if (a > at) ex.push([at, a]); at = Math.max(at, b); }
    if (at < t.length) ex.push([at, t.length]);
  }
  excludeAll(t, "\n\n", ex);
  if (source_kind === "fedreg") {
    const head = named.find(([k]) => k === "head")?.[1] ?? (named.length ? null : [0, t.length]);
    if (head) fedregLines(t, head[0], head[1], ex);
  }
  return complement(ex, 0, t.length);
}

export function lineSegments(text) {
  const t = str(text);
  if (!t) return [];
  const ex = [];
  for (let i = 0; i < t.length; i++) if (BREAKS.has(t[i])) ex.push([i, i + 1]);
  return complement(ex, 0, t.length);
}

export function wholeSegment(text) {
  const t = str(text);
  return t ? [[0, t.length]] : [];
}

function merge(ranges) {
  const r = ranges.slice().sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  const out = [];
  for (const [a, b] of r) {
    const last = out[out.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

export function excerptCover(body, excerpt, opts = {}) {
  const b = str(body), e = str(excerpt);
  if (!b || !e) return [];
  const found = [];
  for (const [s, t] of excerptSegments(e, opts)) {
    const seg = e.slice(s, t).trim();
    if (seg.length < COVER_MIN) continue;
    const at = b.indexOf(seg);
    if (at !== -1) { found.push([at, at + seg.length]); continue; }
    for (const raw of seg.split("\n")) {
      const line = raw.trim();
      if (line.length < COVER_MIN) continue;
      const i = b.indexOf(line);
      if (i !== -1) found.push([i, i + line.length]);
    }
  }
  return merge(found);
}
