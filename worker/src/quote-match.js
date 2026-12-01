// --- Quote fold and span search ------------------------------------------------
// Pure, no imports: the Worker's grade checker and the grader CLI load the same
// file, so a quote is folded and searched one way everywhere.
//
// foldText(s) folds a quote or a text the same way and keeps, for every folded
// UTF-16 unit, the raw offsets it came from:
//   1. not a string: null. Lone surrogates become U+FFFD (toWellFormed), then
//   2. every format character (\p{Cf}) is deleted and every control (\p{Cc})
//      and every space or separator (\p{Z}) becomes one space; HTML entities
//      from a fixed list and valid non-control numeric references are decoded
//      (&hellip; is not: it would read as the Worker's gap marker) and pass
//      the same delete-or-space step;
//   3. NFC (never NFKC: "10²" stays apart from "102");
//   4. quotes, primes, dashes, ligatures and full-width forms are mapped to
//      plain ones; U+2026 stays; lower case only when that is one code point;
//   5. runs of spaces become one space; the ends are trimmed.
// Deleting format characters and spacing controls first means a quote copied
// from a printed line (where they show as spaces or not at all) folds like the
// stored text.
//
// matchKey(C) drops each space unless both neighbours are letters or both are
// digits, so "$ 12 M" and "$12M" share a key while "1 400" and "1400" do not.
//
// findQuote(quote, texts) searches texts (in the order given, which is trust
// order) segment by segment, applies the word, number, currency and sign
// boundary rules, and returns the first hit lying in text the grader was shown,
// else the first hit, else null. It never throws. prepareText(text) folds a
// text once (in 50,000-character chunks with 2,000 characters of overlap) and
// keeps the result on the text object.

export const CHUNK_CHARS = 50_000;
export const CHUNK_OVERLAP = 2_000;
export const HITS_PER_SEGMENT = 50;

const ENTITIES = new Map(Object.entries({
  amp: 0x26, lt: 0x3c, gt: 0x3e, quot: 0x22, apos: 0x27, nbsp: 0xa0, middot: 0xb7, times: 0xd7,
  ndash: 0x2013, mdash: 0x2014, lsquo: 0x2018, rsquo: 0x2019, ldquo: 0x201c, rdquo: 0x201d,
  bull: 0x2022, deg: 0xb0, reg: 0xae, trade: 0x2122, copy: 0xa9, euro: 0x20ac, pound: 0xa3,
  yen: 0xa5, cent: 0xa2, sect: 0xa7,
}));
const ENTITY_MAX = 10; // "&#x10FFFF;" is the longest reference decoded

const RE_CF = /\p{Cf}/u;
const RE_CC = /\p{Cc}/u;
const RE_Z = /\p{Z}/u;
const RE_LETTER = /[\p{L}\p{M}]/u;
const RE_DIGIT = /\p{Nd}/u;
const RE_MARK = /\p{M}/u;

const DELETE = -1;
const SPACE = 0x20;

// The delete-or-space step for one code point: DELETE, SPACE or the code point.
function classOf(cp) {
  if (cp < 0x80) return cp < 0x20 || cp === 0x7f ? SPACE : cp;
  const ch = String.fromCodePoint(cp);
  if (RE_CF.test(ch)) return DELETE;
  if (RE_CC.test(ch) || RE_Z.test(ch)) return SPACE;
  return cp;
}

// Step 4's table for one code point: a string of one or more characters.
function mapChar(cp, lower) {
  let out;
  if (cp === 0x2018 || cp === 0x2019 || cp === 0x201a || cp === 0x201b || cp === 0x2032 || cp === 0x02bc) out = "'";
  else if ((cp >= 0x201c && cp <= 0x201f) || cp === 0x2033 || cp === 0xab || cp === 0xbb) out = '"';
  else if ((cp >= 0x2010 && cp <= 0x2015) || cp === 0x2212 || cp === 0xfe58 || cp === 0xfe63 || cp === 0xff0d) out = "-";
  else if (cp === 0xfb00) out = "ff";
  else if (cp === 0xfb01) out = "fi";
  else if (cp === 0xfb02) out = "fl";
  else if (cp === 0xfb03) out = "ffi";
  else if (cp === 0xfb04) out = "ffl";
  else if (cp === 0xfb05 || cp === 0xfb06) out = "st";
  else if (cp >= 0xff01 && cp <= 0xff5e) out = String.fromCharCode(cp - 0xfee0);
  else out = String.fromCodePoint(cp);
  if (!lower) return out;
  if (out.length === 1 && out.charCodeAt(0) < 0x80) return out.toLowerCase();
  let r = "";
  for (const ch of out) {
    const l = ch.toLowerCase();
    r += [...l].length === 1 ? l : ch;
  }
  return r;
}

// A decoded entity at units[i] ('&'), or null: { cp, next }.
function entityAt(cps, i, n) {
  let j = i + 1;
  let name = "";
  while (j < n && j - i <= ENTITY_MAX + 1) {
    const c = cps[j];
    if (c === 0x3b) break;
    if (!((c >= 0x30 && c <= 0x39) || (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a) || c === 0x23)) return null;
    name += String.fromCharCode(c);
    j++;
  }
  if (j >= n || cps[j] !== 0x3b || !name) return null;
  let cp = null;
  if (name[0] === "#") {
    const hex = name[1] === "x" || name[1] === "X";
    const digits = name.slice(hex ? 2 : 1);
    if (!digits || digits.length > (hex ? 6 : 7)) return null;
    for (const d of digits) {
      const ok = hex ? /[0-9a-fA-F]/.test(d) : d >= "0" && d <= "9";
      if (!ok) return null;
    }
    cp = parseInt(digits, hex ? 16 : 10);
    if (!(cp > 0 && cp <= 0x10ffff) || (cp >= 0xd800 && cp <= 0xdfff)) return null;
    if (RE_CC.test(String.fromCodePoint(cp))) return null;
  } else {
    cp = ENTITIES.get(name) ?? null;
    if (cp == null) return null;
  }
  return { cp, next: j + 1 };
}

// NFC over a run of code points with their raw spans. A run splits before
// every ASCII code point (NFC never composes across one); inside a run that
// NFC changes, it splits again before every code point that is not a mark or a
// Hangul vowel or final, and keeps that finer split only when it gives the same
// string. Each output code point maps to the raw span of the piece it came from.
function nfcRun(cps, st, en, a, b, out) {
  let s = "";
  for (let k = a; k < b; k++) s += String.fromCodePoint(cps[k]);
  const norm = s.normalize("NFC");
  if (norm === s) {
    for (let k = a; k < b; k++) out.push(cps[k], st[k], en[k]);
    return;
  }
  const pieces = [];
  let p = a;
  for (let k = a + 1; k <= b; k++) {
    if (k === b || !(RE_MARK.test(String.fromCodePoint(cps[k])) || (cps[k] >= 0x1160 && cps[k] <= 0x11ff))) {
      pieces.push([p, k]);
      p = k;
    }
  }
  let joined = "";
  const normed = pieces.map(([x, y]) => {
    let t = "";
    for (let k = x; k < y; k++) t += String.fromCodePoint(cps[k]);
    const nt = t.normalize("NFC");
    joined += nt;
    return { x, y, t, nt };
  });
  if (joined === norm) {
    for (const { x, y, t, nt } of normed) {
      if (nt === t) for (let k = x; k < y; k++) out.push(cps[k], st[k], en[k]);
      else for (const ch of nt) out.push(ch.codePointAt(0), st[x], en[y - 1]);
    }
    return;
  }
  for (const ch of norm) out.push(ch.codePointAt(0), st[a], en[b - 1]);
}

// The fold. Returns { C, map, ends } (map[i] / ends[i]: the raw start / end of
// C's unit i) or null when s is not a string or anything fails.
export function foldText(s, { lower = true } = {}) {
  if (typeof s !== "string") return null;
  try {
    const n = s.length;
    // Code points, well formed, after the delete-or-space step.
    const cps = [], st = [], en = [];
    for (let i = 0; i < n;) {
      let cp = s.charCodeAt(i);
      let w = 1;
      if (cp >= 0xd800 && cp <= 0xdbff && i + 1 < n) {
        const lo = s.charCodeAt(i + 1);
        if (lo >= 0xdc00 && lo <= 0xdfff) { cp = 0x10000 + ((cp - 0xd800) << 10) + (lo - 0xdc00); w = 2; }
        else cp = 0xfffd;
      } else if (cp >= 0xd800 && cp <= 0xdfff) cp = 0xfffd;
      const c = classOf(cp);
      if (c !== DELETE) { cps.push(c); st.push(i); en.push(i + w); }
      i += w;
    }
    // Entities, decoded once, then the same step.
    const dc = [], ds = [], de = [];
    for (let i = 0; i < cps.length;) {
      if (cps[i] === 0x26) {
        const e = entityAt(cps, i, cps.length);
        if (e) {
          const c = classOf(e.cp);
          if (c !== DELETE) { dc.push(c); ds.push(st[i]); de.push(en[e.next - 1]); }
          i = e.next;
          continue;
        }
      }
      dc.push(cps[i]); ds.push(st[i]); de.push(en[i]);
      i++;
    }
    // NFC, run by run.
    const flat = [];
    let ascii = true;
    for (const c of dc) if (c >= 0x80) { ascii = false; break; }
    if (ascii) {
      for (let k = 0; k < dc.length; k++) flat.push(dc[k], ds[k], de[k]);
    } else {
      let a = 0;
      for (let k = 1; k <= dc.length; k++) {
        if (k === dc.length || dc[k] < 0x80) { nfcRun(dc, ds, de, a, k, flat); a = k; }
      }
    }
    // Tables, lower case, space squash and trim.
    const parts = [];
    const map = [], ends = [];
    let lastSpace = true; // drops leading spaces
    for (let k = 0; k < flat.length; k += 3) {
      const cp = flat[k], rs = flat[k + 1], re = flat[k + 2];
      if (cp === SPACE) {
        if (lastSpace) continue;
        parts.push(" "); map.push(rs); ends.push(re);
        lastSpace = true;
        continue;
      }
      const out = mapChar(cp, lower);
      for (let u = 0; u < out.length; u++) { map.push(rs); ends.push(re); }
      parts.push(out);
      lastSpace = false;
    }
    if (parts.length && parts[parts.length - 1] === " ") { parts.pop(); map.pop(); ends.pop(); }
    const C = parts.join("");
    return { C, map: Int32Array.from(map), ends: Int32Array.from(ends) };
  } catch {
    return null;
  }
}

// The code point starting at i / ending just before i, or -1.
function cpAt(C, i) {
  if (i < 0 || i >= C.length) return -1;
  return C.codePointAt(i);
}
function cpBefore(C, i) {
  if (i <= 0) return -1;
  const lo = C.charCodeAt(i - 1);
  if (lo >= 0xdc00 && lo <= 0xdfff && i >= 2) {
    const hi = C.charCodeAt(i - 2);
    if (hi >= 0xd800 && hi <= 0xdbff) return C.codePointAt(i - 2);
  }
  return lo;
}
export function isLetter(cp) {
  if (cp < 0) return false;
  if (cp < 0x80) return (cp >= 0x41 && cp <= 0x5a) || (cp >= 0x61 && cp <= 0x7a);
  return RE_LETTER.test(String.fromCodePoint(cp));
}
export function isDigit(cp) {
  if (cp < 0) return false;
  if (cp < 0x80) return cp >= 0x30 && cp <= 0x39;
  return RE_DIGIT.test(String.fromCodePoint(cp));
}
const isWordChar = (cp) => isLetter(cp) || isDigit(cp);

// The match key of a folded string: { K, kmap } (kmap[k] = the C index of K[k]).
export function matchKey(C) {
  const out = [], kmap = [];
  for (let i = 0; i < C.length; i++) {
    if (C.charCodeAt(i) === SPACE) {
      const p = cpBefore(C, i), q = cpAt(C, i + 1);
      if (!((isLetter(p) && isLetter(q)) || (isDigit(p) && isDigit(q)))) continue;
    }
    out.push(C[i]); kmap.push(i);
  }
  return { K: out.join(""), kmap: Int32Array.from(kmap) };
}

// The raw chunk ranges of a text of n units, aligned to code points.
function chunkRange(body, k) {
  const n = body.length;
  let a = k * CHUNK_CHARS;
  let b = Math.min(n, (k + 1) * CHUNK_CHARS + CHUNK_OVERLAP);
  const low = (i) => i > 0 && i < n && body.charCodeAt(i) >= 0xdc00 && body.charCodeAt(i) <= 0xdfff
    && body.charCodeAt(i - 1) >= 0xd800 && body.charCodeAt(i - 1) <= 0xdbff;
  if (low(a)) a -= 1;
  if (low(b)) b += 1;
  return [a, b];
}

const isEntityNameUnit = (c) => (c >= 0x30 && c <= 0x39) || (c >= 0x61 && c <= 0x7a) || c === 0x23;
const isJoiner = (cp) => cp >= 0 && (RE_MARK.test(String.fromCodePoint(cp)) || (cp >= 0x1160 && cp <= 0x11ff));

// True when raw units [i, j) of body hold a character the fold turns into a
// space (such a character ends any entity and any composition).
function holdsSpace(body, i, j) {
  for (let k = i; k < j;) {
    const cp = body.codePointAt(k);
    if (classOf(cp) === SPACE) return true;
    k += cp > 0xffff ? 2 : 1;
  }
  return false;
}

// The C range of a chunk whose fold equals the whole text's fold, with two code
// units of context, as [lo, hi]: a hit [a, b) is taken from the chunk only when
// lo <= a and b <= hi. A cut can leave the rest of an entity ("53;") or a
// combining mark at the head of a chunk, and the start of an entity ("&#5") or
// a letter that composes with the next chunk's mark at its tail; and the two
// units beside a hit decide the number rules. A cut preceded (or followed) by
// a space inside the chunk changes nothing, since the space ends both.
function reliableRange(body, a, b, C, map, ends) {
  const n = C.length;
  let lo = 0, hi = n;
  if (a > 0 && !holdsSpace(body, a, map[0])) {
    let i = 0;
    for (let j = 0; j < Math.min(n, ENTITY_MAX + 2); j++) {
      const c = C.charCodeAt(j);
      if (c === 0x3b) { i = j + 1; break; }
      if (!isEntityNameUnit(c)) break;
    }
    while (i < n && isJoiner(cpAt(C, i))) i += C.codePointAt(i) > 0xffff ? 2 : 1;
    lo = i + 2;
  }
  if (b < body.length && !holdsSpace(body, ends[n - 1], b)) {
    let t = n;
    for (let j = n - 1; j >= Math.max(0, n - ENTITY_MAX - 2); j--) {
      const c = C.charCodeAt(j);
      if (c === 0x26) { t = j; break; }
      if (!isEntityNameUnit(c)) break;
    }
    while (t > 0 && isJoiner(cpBefore(C, t))) t -= cpBefore(C, t) > 0xffff ? 2 : 1;
    if (t > 0) t -= cpBefore(C, t) > 0xffff ? 2 : 1;
    hi = t - 2;
  }
  return [lo, hi];
}

// Folds a text's body once and keeps it on text.folded = { chunks, next }.
// { chunk: true } folds exactly one more raw chunk; returns true when the whole
// text is folded. A text whose body is not a string counts as folded (empty).
export function prepareText(text, { chunk = false } = {}) {
  if (!text || typeof text !== "object") return true;
  const body = typeof text.body === "string" ? text.body : "";
  const total = Math.max(1, Math.ceil(body.length / CHUNK_CHARS));
  if (!text.folded || !Array.isArray(text.folded.chunks)) text.folded = { chunks: [], next: 0 };
  const f = text.folded;
  while (f.next < total) {
    const [a, b] = chunkRange(body, f.next);
    const folded = foldText(body.slice(a, b));
    if (folded) {
      const map = folded.map, ends = folded.ends;
      for (let i = 0; i < map.length; i++) { map[i] += a; ends[i] += a; }
      const { K, kmap } = matchKey(folded.C);
      const [lo, hi] = folded.C.length ? reliableRange(body, a, b, folded.C, map, ends) : [0, 0];
      f.chunks.push({ k: f.next, lo, hi, C: folded.C, map, ends, K, kmap });
    }
    f.next += 1;
    if (chunk) break;
  }
  return f.next >= total;
}

// First index i in arr (nondecreasing) with arr[i] >= v (or > v when strict).
function lowerBound(arr, v, strict = false) {
  let lo = 0, hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (strict ? arr[mid] > v : arr[mid] >= v) hi = mid; else lo = mid + 1;
  }
  return lo;
}

const CURRENCY = new Set([0x24, 0x20ac, 0xa3, 0xa5]); // $ € £ ¥
const SIGN = new Set([0x2d, 0x2b]); // - +

// The boundary rules for a hit [a, b) of C inside the segment's C range
// [lo, hi): the segment's edges count as the ends of the text.
function boundariesHold(C, a, b, lo, hi) {
  const first = cpAt(C, a);
  const last = cpBefore(C, b);
  const prev = a > lo ? cpBefore(C, a) : -1;
  const prev2 = a - 1 > lo ? cpBefore(C, a - 1) : -1;
  const next = b < hi ? cpAt(C, b) : -1;
  const next2 = b + 1 < hi ? cpAt(C, b + 1) : -1;
  // word start and end
  if (isWordChar(first) && isWordChar(prev)) return false;
  if (isWordChar(last) && isWordChar(next)) return false;
  // number start and end: never inside "1.4" or "1,400"
  if (isDigit(first) && (prev === 0x2e || prev === 0x2c) && isDigit(prev2)) return false;
  if (isDigit(last) && (next === 0x2e || next === 0x2c) && isDigit(next2)) return false;
  // a currency symbol or a sign starts a hit only after a non-word character
  if ((CURRENCY.has(first) || SIGN.has(first)) && isWordChar(prev)) return false;
  // a number never starts right after a sign, nor inside "(...)" as a whole
  if (isDigit(first) && SIGN.has(prev)) return false;
  if (isDigit(first) && prev === 0x28 && next === 0x29) return false;
  return true;
}

function inSeen(t, start, end) {
  if (t.seen === 1) return true;
  if (!Array.isArray(t.seen_ranges)) return false;
  for (const r of t.seen_ranges) {
    if (Array.isArray(r) && r[0] <= start && end <= r[1]) return true;
  }
  return false;
}

// The folded quote's key, or null when it is too short to search.
export function quoteKey(quote) {
  const f = foldText(quote);
  if (!f) return null;
  const { K } = matchKey(f.C);
  let digit = false;
  for (const ch of K) if (isDigit(ch.codePointAt(0))) { digit = true; break; }
  if (K.length < (digit ? 2 : 3)) return null;
  return { C: f.C, K };
}

// Every accepted hit of the key in one text, in raw order, de-duplicated by
// raw start: [{ seg, start, end }].
function hitsIn(t, Kq) {
  const body = typeof t.body === "string" ? t.body : "";
  const segs = Array.isArray(t.segments) && t.segments.length ? t.segments : [[0, body.length]];
  const byStart = new Map();
  segs.forEach((sg, si) => {
    if (!Array.isArray(sg)) return;
    const s = Number(sg[0]), e = Number(sg[1]);
    if (!(Number.isInteger(s) && Number.isInteger(e) && s >= 0 && e > s)) return;
    let count = 0;
    for (const ch of t.folded.chunks) {
      if (count >= HITS_PER_SEGMENT) break;
      const { C, map, ends, K, kmap } = ch;
      if (!C.length || map[0] >= e || ends[ends.length - 1] <= s) continue;
      const cLo = lowerBound(map, s);
      const cHi = lowerBound(ends, e, true);
      if (cHi <= cLo) continue;
      const kLo = lowerBound(kmap, cLo);
      const kHi = lowerBound(kmap, cHi);
      // Search only the segment's part of the key, so many segments cost no
      // more than one.
      const Ks = K.slice(kLo, kHi);
      let p = Ks.indexOf(Kq);
      while (p !== -1 && count < HITS_PER_SEGMENT) {
        count++;
        const pos = kLo + p;
        const a = kmap[pos];
        const b = kmap[pos + Kq.length - 1] + 1;
        // A hit near an inner chunk edge is left to the neighbour chunk,
        // which holds it with its full context.
        const edge = a < ch.lo || b > ch.hi;
        if (!edge && boundariesHold(C, a, b, cLo, cHi)) {
          const start = map[a], end = ends[b - 1];
          if (!byStart.has(start)) byStart.set(start, { seg: si, start, end });
        }
        p = Ks.indexOf(Kq, p + 1);
      }
    }
  });
  return [...byStart.values()].sort((x, y) => x.start - y.start);
}

// The one search entry point. texts: [{ trust, kind, sha, body, segments,
// seen, seen_ranges? }] in trust order. Returns { index, trust, text_sha, seg,
// start, end, seen } (raw offsets) or null; never throws.
export function findQuote(quote, texts) {
  try {
    const q = quoteKey(quote);
    if (!q || !Array.isArray(texts)) return null;
    let first = null;
    for (let i = 0; i < texts.length; i++) {
      const t = texts[i];
      if (!t || typeof t !== "object" || typeof t.body !== "string") continue;
      prepareText(t);
      for (const h of hitsIn(t, q.K)) {
        const seen = inSeen(t, h.start, h.end) ? 1 : 0;
        const hit = { index: i, trust: t.trust ?? null, text_sha: t.sha ?? null, seg: h.seg, start: h.start, end: h.end, seen };
        if (seen) return hit;
        if (!first) first = hit;
      }
    }
    return first;
  } catch {
    return null;
  }
}
