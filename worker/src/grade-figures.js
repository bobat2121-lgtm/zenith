// --- Figures: the number scanner, fact values, verdicts and figure cover --------
// Pure, no imports: the grader CLI loads it through grounding-shape.js. The
// fold and the span search live in quote-match.js; the functions here that need
// them take them as arguments.
//
// textExpressions(s) is a linear scanner (no backtracking pattern) that finds
// the money, percent, count and date expressions of a string: a folded quote,
// a folded text, or the grader's own why / headline / note_hook. Numbers take
// "," thousands and "." decimals only; a digit run over 40 characters is
// skipped; a number glued to a letter or to "." / "," is no expression; a
// sign counts only at the start or after a space or "("; a digit-dash-digit
// run is one range whose currency and scale apply to both ends; an abbreviated
// scale (k m b t mn mm bn tn) counts only after a currency mark.
//
// judgeFacts(facts, { texts, findQuote, foldText }) gives each grader fact a
// verdict; coverFigures(figures, facts, verdicts) says which figure of the grade
// each fact covers. Facts never change a grade: these are records only.

export const MAX_DIGIT_RUN = 40;
export const FIGURES_MAX = 12;
export const FIGURE_TEXT_MAX = 20;

// Counted as quoted (facts_ok); counted as bad (facts_bad); able to cover a figure.
export const QUOTED = Object.freeze(["verified", "derived", "computed_text", "verified_base", "verified_unseen"]);
export const BAD = Object.freeze(["value_mismatch", "not_found", "bad_shape"]);
export const COVERING = Object.freeze(["verified", "derived", "computed_text", "verified_unseen"]);
export const VERDICTS = Object.freeze(["verified", "derived", "computed_text", "partial", "value_mismatch", "grader_only",
  "not_found", "no_text", "derived_unverified", "bad_shape", "error", "partial_range", "verified_base", "rule_text",
  "bare", "verified_unseen"]);

const MONTHS = new Map([["january", 1], ["jan", 1], ["february", 2], ["feb", 2], ["march", 3], ["mar", 3],
  ["april", 4], ["apr", 4], ["may", 5], ["june", 6], ["jun", 6], ["july", 7], ["jul", 7], ["august", 8],
  ["aug", 8], ["september", 9], ["sep", 9], ["sept", 9], ["october", 10], ["oct", 10], ["november", 11],
  ["nov", 11], ["december", 12], ["dec", 12]]);
const WORD_SCALE = new Map([["thousand", 1e3], ["million", 1e6], ["billion", 1e9], ["trillion", 1e12]]);
const ABBR_SCALE = new Map([["k", 1e3], ["m", 1e6], ["b", 1e9], ["t", 1e12], ["mn", 1e6], ["mm", 1e6], ["bn", 1e9], ["tn", 1e12]]);
const NUMBER_WORDS = new Map([["one", 1], ["two", 2], ["three", 3], ["four", 4], ["five", 5], ["six", 6], ["seven", 7],
  ["eight", 8], ["nine", 9], ["ten", 10], ["eleven", 11], ["twelve", 12], ["thirteen", 13], ["fourteen", 14],
  ["fifteen", 15], ["sixteen", 16], ["seventeen", 17], ["eighteen", 18], ["nineteen", 19], ["twenty", 20],
  ["thirty", 30], ["forty", 40], ["fifty", 50], ["hundred", 100], ["dozen", 12]]);
const ORDINALS = new Set(["st", "nd", "rd", "th"]);
const USD_WORDS = new Set(["usd", "dollars", "dollar"]);
// Currency marks before a number, longest first: [mark, currency].
const MARKS = [["us$", "USD"], ["ca$", "CAD"], ["au$", "AUD"], ["nz$", "NZD"], ["hk$", "HKD"], ["nt$", "TWD"],
  ["usd", "USD"], ["cad", "CAD"], ["aud", "AUD"], ["eur", "EUR"], ["gbp", "GBP"], ["jpy", "JPY"], ["cny", "CNY"],
  ["chf", "CHF"], ["c$", "CAD"], ["a$", "AUD"], ["s$", "SGD"], ["$", "USD"], ["€", "EUR"], ["£", "GBP"], ["¥", "JPY|CNY"]];
// Words that do not count toward the two words a quote needs besides its figure.
const NOT_WORDS = new Set([...WORD_SCALE.keys(), ...ABBR_SCALE.keys(), ...NUMBER_WORDS.keys(), ...USD_WORDS,
  "eur", "euro", "euros", "gbp", "pound", "pounds", "jpy", "cny", "yen", "yuan", "chf", "cad", "aud", "francs",
  "percent", "per", "cent", "pct", "bps", "basis", "points"]);

const RE_LETTER = /[\p{L}\p{M}]/u;
const RE_DIGIT = /\p{Nd}/u;
const letterCp = (cp) => (cp < 0x80 ? (cp >= 0x41 && cp <= 0x5a) || (cp >= 0x61 && cp <= 0x7a) : RE_LETTER.test(String.fromCodePoint(cp)));
const digitCp = (cp) => (cp < 0x80 ? cp >= 0x30 && cp <= 0x39 : RE_DIGIT.test(String.fromCodePoint(cp)));
const isSpaceCode = (c) => c === 0x20 || (c >= 9 && c <= 13) || c === 0x85 || c === 0xa0 || c === 0x1680
  || (c >= 0x2000 && c <= 0x200a) || c === 0x2028 || c === 0x2029 || c === 0x202f || c === 0x205f || c === 0x3000;
const isDashCode = (c) => c === 0x2d || (c >= 0x2010 && c <= 0x2015) || c === 0x2212 || c === 0xfe58 || c === 0xfe63 || c === 0xff0d;

function daysIn(m, y) {
  if (m === 2) return y == null || (y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0)) ? 29 : 28;
  return [4, 6, 9, 11].includes(m) ? 30 : 31;
}
const validDay = (y, m, d) => Number.isInteger(m) && m >= 1 && m <= 12 && Number.isInteger(d) && d >= 1 && d <= daysIn(m, y);

// "1,400.5" → 1400.5; anything else (not "," thousands and "." decimal) → null.
function numValue(str) {
  if (!str) return null;
  const dot = str.indexOf(".");
  if (dot !== str.lastIndexOf(".")) return null;
  const intPart = dot < 0 ? str : str.slice(0, dot);
  const frac = dot < 0 ? null : str.slice(dot + 1);
  const digits = (t) => t.length > 0 && [...t].every((c) => c >= "0" && c <= "9");
  if (frac !== null && !digits(frac)) return null;
  if (intPart.includes(",")) {
    const groups = intPart.split(",");
    if (!digits(groups[0]) || groups[0].length > 3) return null;
    for (let g = 1; g < groups.length; g++) if (groups[g].length !== 3 || !digits(groups[g])) return null;
  } else if (!digits(intPart)) return null;
  const v = Number(intPart.split(",").join("") + (frac !== null ? `.${frac}` : ""));
  return Number.isFinite(v) ? v : null;
}

// Every expression of s, in order: { kind: "money"|"pct"|"num"|"date", start, end, ... }.
export function textExpressions(s) {
  const out = [];
  if (typeof s !== "string") return out;
  const n = s.length;
  const code = (i) => (i >= 0 && i < n ? s.charCodeAt(i) : -1);
  const ad = (i) => { const c = code(i); return c >= 48 && c <= 57; };
  const cpAt = (i) => (i >= 0 && i < n ? s.codePointAt(i) : -1);
  const letterAt = (i) => { const cp = cpAt(i); return cp >= 0 && letterCp(cp); };
  const wordAt = (i) => { const cp = cpAt(i); return cp >= 0 && (letterCp(cp) || digitCp(cp)); };
  const letterRun = (i) => { let j = i; while (j < n && letterAt(j)) j += cpAt(j) > 0xffff ? 2 : 1; return j; };
  const digitRun = (i) => { let j = i; while (ad(j)) j++; return j; };
  const wordFrom = (i) => { const e = letterRun(i); return { w: s.slice(i, e).toLowerCase(), e }; };

  // A number at i: { value, end, runEnd } or { skip } or null.
  const numberAt = (i) => {
    let j = i;
    while (j < n && (ad(j) || code(j) === 46 || code(j) === 44)) j++;
    if (j - i > MAX_DIGIT_RUN) return { skip: j };
    let e = j;
    while (e > i && (code(e - 1) === 46 || code(e - 1) === 44)) e--;
    const value = numValue(s.slice(i, e));
    return value === null ? { skip: j } : { value, end: e, runEnd: j };
  };
  const markBefore = (i) => {
    let q = i;
    if (q > 0 && isSpaceCode(code(q - 1))) q -= 1;
    for (const [m, cur] of MARKS) {
      const a = q - m.length;
      if (a < 0 || s.slice(a, q).toLowerCase() !== m) continue;
      if (a > 0 && wordAt(a - 1)) continue;
      return { start: a, cur, text: m };
    }
    return null;
  };
  const yearAt = (i) => (digitRun(i) - i === 4 && !letterAt(i + 4) ? Number(s.slice(i, i + 4)) : null);

  // Dates that start with a number.
  const isoDate = (i) => {
    if (digitRun(i) - i !== 4 || code(i + 4) !== 45 || digitRun(i + 5) - (i + 5) !== 2 || code(i + 7) !== 45
      || digitRun(i + 8) - (i + 8) !== 2 || wordAt(i + 10)) return null;
    const y = Number(s.slice(i, i + 4)), m = Number(s.slice(i + 5, i + 7)), d = Number(s.slice(i + 8, i + 10));
    return validDay(y, m, d) ? { kind: "date", y, m, d, start: i, end: i + 10 } : { skip: i + 10 };
  };
  const slashDate = (i) => {
    const e1 = digitRun(i);
    if (e1 - i < 1 || e1 - i > 2 || code(e1) !== 47) return null;
    const e2 = digitRun(e1 + 1);
    if (e2 - (e1 + 1) < 1 || e2 - (e1 + 1) > 2 || code(e2) !== 47) return null;
    const y = yearAt(e2 + 1);
    if (y === null) return null;
    const a = Number(s.slice(i, e1)), b = Number(s.slice(e1 + 1, e2));
    const md = validDay(y, a, b), dm = validDay(y, b, a);
    const end = e2 + 5;
    if (md && dm && a !== b) return { kind: "date", y, m: a, d: b, alt: { m: b, d: a }, start: i, end };
    if (md) return { kind: "date", y, m: a, d: b, start: i, end };
    if (dm) return { kind: "date", y, m: b, d: a, start: i, end };
    return { skip: end };
  };
  // "11 May 2026", "11th May", "11 May, 2026".
  const dayMonth = (i) => {
    const e1 = digitRun(i);
    if (e1 - i < 1 || e1 - i > 2) return null;
    let p = e1;
    if (letterAt(p)) { const { w, e } = wordFrom(p); if (!ORDINALS.has(w)) return null; p = e; }
    if (code(p) !== 32 || !letterAt(p + 1)) return null;
    const { w, e } = wordFrom(p + 1);
    const m = MONTHS.get(w);
    if (!m) return null;
    let end = e;
    if (code(end) === 46 && w.length <= 4) end += 1;
    const d = Number(s.slice(i, e1));
    let y = null;
    let q = end;
    if (code(q) === 44) q += 1;
    if (code(q) === 32 && yearAt(q + 1) !== null) { y = yearAt(q + 1); end = q + 5; }
    return validDay(y, m, d) ? { kind: "date", y: y ?? undefined, m, d, start: i, end } : { skip: end };
  };
  // "May 11", "May 11th, 2026", "May 11-14, 2026", "May 2026", "May, 2026".
  const monthDate = (i, wEnd, m, w) => {
    let p = wEnd;
    if (code(p) === 46 && w.length <= 4) p += 1;
    if (code(p) === 32 && ad(p + 1)) {
      const e1 = digitRun(p + 1);
      if (e1 - (p + 1) <= 2) {
        const d = Number(s.slice(p + 1, e1));
        let q = e1;
        if (letterAt(q)) { const r = wordFrom(q); if (!ORDINALS.has(r.w)) return null; q = r.e; }
        let d2 = null;
        if (isDashCode(code(q)) && ad(q + 1)) {
          const e2 = digitRun(q + 1);
          if (e2 - (q + 1) <= 2) {
            let q2 = e2;
            if (letterAt(q2)) { const r = wordFrom(q2); q2 = ORDINALS.has(r.w) ? r.e : -1; }
            if (q2 > 0) { d2 = Number(s.slice(q + 1, e2)); q = q2; }
          }
        }
        if (wordAt(q)) return null;
        let y = null, end = q;
        let r = q;
        if (code(r) === 44) r += 1;
        if (code(r) === 32 && yearAt(r + 1) !== null) { y = yearAt(r + 1); end = r + 5; }
        if (!validDay(y, m, d) || (d2 !== null && !validDay(y, m, d2))) return { skip: end };
        const e = { kind: "date", y: y ?? undefined, m, d, start: i, end };
        if (d2 !== null) e.d2 = d2;
        return e;
      }
    }
    let q = p;
    if (code(q) === 44) q += 1;
    if (code(q) === 32 && yearAt(q + 1) !== null) return { kind: "date", y: yearAt(q + 1), m, start: i, end: q + 5 };
    return null;
  };

  const signBefore = (at) => {
    const c = code(at - 1);
    if (c === 43 || isDashCode(c)) {
      const p = at - 2;
      if (p < 0 || isSpaceCode(code(p)) || code(p) === 40) return { sign: c === 43 ? 1 : -1, at: at - 1 };
      return { glued: true };
    }
    return null;
  };

  let i = 0;
  while (i < n) {
    if (ad(i)) {
      const pc = code(i - 1);
      if (pc === 46 || pc === 44 || (i > 0 && digitCp(cpBefore(s, i)))) { i = digitRun(i); continue; }
      const date = isoDate(i) || slashDate(i) || dayMonth(i);
      if (date) { if (!date.skip) out.push(date); i = date.skip ?? date.end; continue; }
      const num = numberAt(i);
      if (num.skip) { i = num.skip; continue; }
      const mark = markBefore(i);
      if (!mark && letterAt(i - 1)) { i = num.runEnd; continue; }
      let sg = signBefore(mark ? mark.start : i);
      if (sg?.glued) { if (!mark) { i = num.runEnd; continue; } sg = null; }
      let lo = num.value, hi = null, k = num.end, runEnd = num.runEnd;
      if (k === runEnd && isDashCode(code(k))) {
        let r = k + 1;
        if (mark && !ad(r) && s.slice(r, r + mark.text.length).toLowerCase() === mark.text) r += mark.text.length;
        if (ad(r)) {
          const b = numberAt(r);
          if (!b.skip) { hi = b.value; k = b.end; runEnd = b.runEnd; }
        }
      }
      let unit = null, scale = 1, scaleWord = false, end = k, reject = false;
      if (k === runEnd) {
        const spaced = isSpaceCode(code(k));
        const p = spaced ? k + 1 : k;
        if (code(p) === 37) { unit = "pct"; end = p + 1; }
        else if (letterAt(p)) {
          const { w, e } = wordFrom(p);
          const after = (x, word) => {
            if (code(x) !== 32 || !letterAt(x + 1)) return -1;
            const r = wordFrom(x + 1);
            return r.w === word ? r.e : -1;
          };
          if (WORD_SCALE.has(w)) {
            scale = WORD_SCALE.get(w); scaleWord = true; end = e;
            if (code(end) === 32 && letterAt(end + 1)) {
              const r = wordFrom(end + 1);
              if (USD_WORDS.has(r.w)) { unit = "usd"; end = r.e; }
            }
          } else if (ABBR_SCALE.has(w) && mark) { scale = ABBR_SCALE.get(w); end = e; }
          else if (w === "percent" || w === "pct") { unit = "pct"; end = e; }
          else if (w === "per" && after(e, "cent") > 0) { unit = "pct"; end = after(e, "cent"); }
          else if (w === "bps") { unit = "bps"; end = e; }
          else if (w === "basis" && after(e, "points") > 0) { unit = "bps"; end = after(e, "points"); }
          else if (USD_WORDS.has(w)) { unit = "usd"; end = e; }
          else if (!spaced) { reject = true; end = e; }
        }
        if (!reject && end > k && wordAt(end)) reject = true;
      }
      if (reject) { i = Math.max(end, runEnd); continue; }
      const sign = sg ? sg.sign : 1;
      const start = sg ? sg.at : mark ? mark.start : i;
      const range = hi !== null;
      if (unit === "pct" || unit === "bps") {
        const f = unit === "bps" ? 0.01 : 1;
        out.push({ kind: "pct", value: sign * lo * f, lo: range ? lo * f : undefined, hi: range ? hi * f : undefined, range, start, end });
      } else if (mark || unit === "usd" || scaleWord) {
        out.push({ kind: "money", cur: mark ? mark.cur : unit === "usd" ? "USD" : null, marked: Boolean(mark || unit === "usd"),
          scaled: scale !== 1, value: sign * lo * scale, lo: range ? lo * scale : undefined, hi: range ? hi * scale : undefined, range, start, end });
      } else {
        out.push({ kind: "num", value: sign * lo, lo: range ? lo : undefined, hi: range ? hi : undefined, range, start, end });
      }
      i = Math.max(end, runEnd);
      continue;
    }
    if (letterAt(i)) {
      const { w, e } = wordFrom(i);
      const m = MONTHS.get(w);
      if (m) {
        const date = monthDate(i, e, m, w);
        if (date) { if (!date.skip) out.push(date); i = date.skip ?? date.end; continue; }
      }
      if (NUMBER_WORDS.has(w) && !wordAt(e)) out.push({ kind: "num", value: NUMBER_WORDS.get(w), word: true, range: false, start: i, end: e });
      i = e;
      continue;
    }
    i += 1;
  }
  return out;
}

function cpBefore(s, i) {
  if (i <= 0) return -1;
  const lo = s.charCodeAt(i - 1);
  if (lo >= 0xdc00 && lo <= 0xdfff && i >= 2) {
    const hi = s.charCodeAt(i - 2);
    if (hi >= 0xd800 && hi <= 0xdbff) return s.codePointAt(i - 2);
  }
  return lo;
}

// --- Values -------------------------------------------------------------------

const moneyEq = (v, p) => Math.abs(v - p) <= Math.max(0.5, 0.005 * Math.abs(p));
const pctEq = (v, p) => Math.abs(v - p) <= 0.05;
const curMatches = (exprCur, want) => typeof exprCur === "string" && exprCur.split("|").includes(want);

// A sheet base line: "base_usd: 50600000", "base_usd: 50_600_000", "base_usd: 5.06e7", up to "#".
export function baseLineValue(C) {
  if (typeof C !== "string") return null;
  const t = C.trimStart().toLowerCase();
  if (!t.startsWith("base_usd:")) return null;
  let rest = t.slice("base_usd:".length);
  const hash = rest.indexOf("#");
  if (hash >= 0) rest = rest.slice(0, hash);
  rest = rest.trim();
  if (!rest || rest.length > MAX_DIGIT_RUN) return null;
  const digits = (x) => x.length > 0 && [...x].every((c) => c >= "0" && c <= "9");
  if (digits(rest)) return Number(rest);
  for (const sep of ["_", ","]) {
    if (!rest.includes(sep)) continue;
    const g = rest.split(sep);
    if (digits(g[0]) && g[0].length <= 3 && g.slice(1).every((x) => x.length === 3 && digits(x))) return Number(g.join(""));
  }
  const e = rest.indexOf("e");
  if (e > 0) {
    const mant = rest.slice(0, e), exp = rest.slice(e + 1);
    const dot = mant.indexOf(".");
    const mantOk = dot < 0 ? digits(mant) : dot === mant.lastIndexOf(".") && digits(mant.slice(0, dot)) && digits(mant.slice(dot + 1));
    if (mantOk && digits(exp) && exp.length <= 2) return Number(`${mant}e${exp}`);
  }
  return null;
}

// A date fact's value: { y, m?, d? } or null.
export function parseDateValue(v) {
  if (typeof v !== "string") return null;
  const parts = v.split("-");
  if (parts.length < 1 || parts.length > 3) return null;
  const lens = [4, 2, 2];
  for (let k = 0; k < parts.length; k++) {
    if (parts[k].length !== lens[k] || ![...parts[k]].every((c) => c >= "0" && c <= "9")) return null;
  }
  const y = Number(parts[0]);
  const m = parts.length > 1 ? Number(parts[1]) : undefined;
  const d = parts.length > 2 ? Number(parts[2]) : undefined;
  if (m !== undefined && (m < 1 || m > 12)) return null;
  if (d !== undefined && !validDay(y, m, d)) return null;
  return { y, m, d };
}

// How a date expression e stands against a value { y, m?, d? }: ok | partial | mismatch.
function dateAgainst(v, e) {
  const one = (m, d) => {
    let missing = false;
    if (e.y === undefined) missing = true; else if (e.y !== v.y) return "mismatch";
    if (v.m !== undefined) { if (m === undefined) missing = true; else if (m !== v.m) return "mismatch"; }
    if (v.d !== undefined) { if (d === undefined) missing = true; else if (d !== v.d && e.d2 !== v.d) return "mismatch"; }
    return missing ? "partial" : "ok";
  };
  const r = one(e.m, e.d);
  if (!e.alt) return r;
  const r2 = one(e.alt.m, e.alt.d);
  return r === "mismatch" && r2 === "mismatch" ? "mismatch" : "partial";
}

const RANK = { ok: 3, partial_range: 2, partial: 1, mismatch: 0 };

// How a fact's value stands against its folded quote C:
// { result: "ok"|"partial_range"|"partial"|"mismatch", expr, base }.
export function valueCheck(fact, C, { foldedValue = null } = {}) {
  let best = { result: "mismatch", expr: null, base: false };
  const take = (result, expr, base = false) => { if (RANK[result] > RANK[best.result]) best = { result, expr, base }; };
  if (!fact || typeof C !== "string") return best;
  const V = fact.value;
  if (fact.kind === "party") {
    const fv = typeof foldedValue === "string" ? foldedValue : null;
    if (!fv) return best;
    for (let pos = C.indexOf(fv); pos !== -1; pos = C.indexOf(fv, pos + 1)) {
      const before = cpBefore(C, pos), after = pos + fv.length < C.length ? C.codePointAt(pos + fv.length) : -1;
      const w = (cp) => cp >= 0 && (letterCp(cp) || digitCp(cp));
      if ((w(fv.codePointAt(0)) && w(before)) || (w(cpBefore(fv, fv.length)) && w(after))) continue;
      take("ok", { start: pos, end: pos + fv.length });
      break;
    }
    return best;
  }
  if (fact.kind === "usd") {
    const b = baseLineValue(C);
    if (b !== null && Number.isFinite(V)) {
      take(moneyEq(V, b) ? "ok" : "mismatch", { start: 0, end: C.length }, true);
      return best;
    }
  }
  const exprs = textExpressions(C);
  if (fact.kind === "date") {
    const v = parseDateValue(V);
    if (!v) return best;
    for (const e of exprs) {
      if (e.kind === "date") {
        const r = dateAgainst(v, e);
        if (r !== "mismatch") take(r, e);
      } else if (e.kind === "num" && !e.range && !e.word && v.m === undefined && e.value === v.y) take("ok", e);
    }
    return best;
  }
  if (!Number.isFinite(V)) return best;
  for (const e of exprs) {
    if (fact.kind === "usd" || fact.kind === "money") {
      const want = fact.kind === "usd" ? "USD" : fact.cur;
      if (e.kind === "money") {
        const curOk = e.marked ? curMatches(e.cur, want) : null;
        if (curOk === false) continue;
        if (e.range) { if (moneyEq(V, e.lo) || moneyEq(V, e.hi)) take("partial_range", e); }
        else if (moneyEq(V, e.value)) take(curOk ? "ok" : "partial", e);
      } else if (e.kind === "num") {
        if (e.range ? moneyEq(V, e.lo) || moneyEq(V, e.hi) : moneyEq(V, e.value)) take(e.range ? "partial_range" : "partial", e);
      }
    } else if (fact.kind === "pct" && e.kind === "pct") {
      if (e.range) { if (pctEq(V, e.lo) || pctEq(V, e.hi)) take("partial_range", e); }
      else if (pctEq(V, e.value)) take("ok", e);
    } else if (fact.kind === "count" && (e.kind === "num" || (e.kind === "money" && !e.marked))) {
      const eq = (p) => (e.scaled ? Math.abs(V - p) <= 0.005 * Math.abs(p) : V === p);
      if (e.range) { if (eq(e.lo) || eq(e.hi)) take("partial_range", e); }
      else if (eq(e.value)) take("ok", e);
    }
  }
  return best;
}

// True when the quote holds fewer than two words of three or more letters
// outside the expression its value came from (currency, scale, percent and
// number words do not count).
export function isBare(C, expr) {
  if (typeof C !== "string") return true;
  const a = expr ? expr.start : 0, b = expr ? expr.end : 0;
  let count = 0;
  for (let i = 0; i < C.length;) {
    const cp = C.codePointAt(i);
    if (!letterCp(cp)) { i += cp > 0xffff ? 2 : 1; continue; }
    let j = i, len = 0;
    while (j < C.length && letterCp(C.codePointAt(j))) { j += C.codePointAt(j) > 0xffff ? 2 : 1; len++; }
    const inside = i < b && j > a;
    if (!inside && len >= 3 && !NOT_WORDS.has(C.slice(i, j).toLowerCase())) count++;
    if (count >= 2) return false;
    i = j;
  }
  return true;
}

// True when the quote holds a currency mark (a "base_usd:" line counts as one).
export function quoteMarked(quote) {
  if (typeof quote !== "string") return false;
  if (baseLineValue(quote) !== null) return true;
  return textExpressions(quote).some((e) => e.kind === "money" && e.marked);
}

// --- Figures in a grade --------------------------------------------------------

function cleanText(t) {
  const flat = [...String(t)].map((c) => (/[\p{Cc}\p{Cf}\p{Z}]/u.test(c) ? " " : c === "|" ? "¦" : c)).join("");
  return [...flat].slice(0, FIGURE_TEXT_MAX).join("");
}

// The figures in a grade's why, headline, note_hook and magnitude fields:
// { figures: [{ kind: "money"|"pct"|"date", ..., field, text }], over }.
// Money needs a currency mark or a scale word; dates need a day or a year;
// counts, years alone, quarters, form names and Item numbers are not figures.
export function gradeFigures(grade) {
  const figures = [];
  const keys = new Set();
  let over = 0;
  const add = (f) => {
    const cls = f.field.startsWith("magnitude") ? "mag" : "text";
    const key = [cls, f.kind, f.cur ?? "", f.value ?? "", f.lo ?? "", f.hi ?? "", f.y ?? "", f.m ?? "", f.d ?? "", f.d2 ?? ""].join("|");
    if (keys.has(key)) return;
    keys.add(key);
    if (figures.length >= FIGURES_MAX) { over++; return; }
    figures.push(f);
  };
  if (!grade || typeof grade !== "object") return { figures, over };
  for (const field of ["why", "headline", "note_hook"]) {
    const s = grade[field];
    if (typeof s !== "string" || !s) continue;
    for (const e of textExpressions(s)) {
      const text = cleanText(s.slice(e.start, e.end));
      if (e.kind === "money" && (e.marked || e.scaled)) {
        add({ kind: "money", cur: e.marked ? e.cur : null, marked: e.marked, value: e.value, lo: e.lo, hi: e.hi, range: e.range, field, text });
      } else if (e.kind === "pct") {
        add({ kind: "pct", value: e.value, lo: e.lo, hi: e.hi, range: e.range, field, text });
      } else if (e.kind === "date") {
        add({ kind: "date", y: e.y, m: e.m, d: e.d, d2: e.d2, alt: e.alt, field, text });
      }
    }
  }
  // The magnitude fields are read the way the server stores them (a numeric
  // string counts as its number; empty or not finite as none).
  const magnitude = (v) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
  const mu = magnitude(grade.magnitude_usd);
  if (mu !== null) {
    add({ kind: "money", cur: "USD", marked: true, value: mu, range: false, field: "magnitude_usd", text: "magnitude_usd" });
  }
  const mp = magnitude(grade.magnitude_pct_of_base ?? grade.magnitude_pct);
  if (mp !== null) {
    add({ kind: "pct", value: mp, range: false, field: "magnitude_pct", text: "magnitude_pct" });
  }
  return { figures, over };
}

// True when the expression e of a Worker text holds the figure's value (the
// auto check): same tolerance as the cover rule.
export function figureFound(figure, e) {
  if (!figure || !e) return false;
  if (figure.kind === "money" && e.kind === "money") {
    if (figure.marked && e.marked && figure.cur && e.cur && !figure.cur.split("|").some((c) => curMatches(e.cur, c))) return false;
    const vals = e.range ? [e.lo, e.hi] : [e.value];
    return figureValues(figure).some((f) => vals.some((v) => moneyCover(f, v)));
  }
  if (figure.kind === "pct" && e.kind === "pct") {
    const vals = e.range ? [e.lo, e.hi] : [e.value];
    return figureValues(figure).some((f) => vals.some((v) => Math.abs(f - v) <= 0.15));
  }
  if (figure.kind === "date" && e.kind === "date") {
    return (figure.y === undefined || figure.y === e.y) && figure.m === e.m
      && (figure.d === undefined || figure.d === e.d || figure.d === e.d2 || (figure.d2 !== undefined && figure.d2 === e.d));
  }
  return false;
}

const figureValues = (f) => (f.range ? [f.lo, f.hi] : [f.value]);
const moneyCover = (F, V) => (F === 0 ? V === 0 : Math.abs(F - V) <= 0.02 * Math.abs(F));

// --- Verdicts -----------------------------------------------------------------

const FIGURE_KINDS = new Set(["usd", "money", "pct", "count", "date"]);
const NUMERIC_KINDS = new Set(["usd", "money", "pct", "count"]);
const OK_INPUT = new Set(["verified", "derived", "computed_text", "verified_base", "verified_unseen"]);

// The result kind a calc may give from its inputs, or null (derived_unverified).
// { kind, cur, money_muldiv }.
function calcResult(op, inputs) {
  const kinds = inputs.map((f) => f.kind);
  const sameKind = kinds.every((k) => k === kinds[0]);
  const sameCur = inputs.every((f) => (f.kind === "money" ? f.cur === inputs[0].cur : true));
  if (op === "sum" || op === "diff") {
    return sameKind && sameCur ? [{ kind: kinds[0], cur: inputs[0].cur }] : [];
  }
  if (op === "mul") {
    const scalars = inputs.filter((f) => f.kind === "count" || f.kind === "pct");
    if (scalars.length !== 1) return [];
    const other = inputs.find((f) => f.kind !== "count" && f.kind !== "pct");
    return [{ kind: other.kind, cur: other.cur, money_muldiv: true }];
  }
  if (op === "ratio_pct") return sameKind && sameCur ? [{ kind: "pct" }] : [];
  if (op === "ratio") return sameKind && sameCur ? [{ kind: "count" }] : [];
  if (op === "div") {
    if (sameKind && sameCur) return [{ kind: "count" }];
    if ((kinds[0] === "usd" || kinds[0] === "money") && kinds[1] === "count") {
      return [{ kind: kinds[0], cur: inputs[0].cur, money_muldiv: true }];
    }
    return [];
  }
  return [];
}

function calcValue(op, inputs) {
  const v = inputs.map((f) => f.value);
  switch (op) {
    case "sum": return v.reduce((a, b) => a + b, 0);
    case "diff": return v[0] - v[1];
    case "ratio": case "div": return v[1] === 0 ? NaN : v[0] / v[1];
    case "ratio_pct": return v[1] === 0 ? NaN : (100 * v[0]) / v[1];
    case "mul": return inputs.reduce((a, f) => a * (f.kind === "pct" ? f.value / 100 : f.value), 1);
    default: return NaN;
  }
}

const CALC_ARITY = { sum: [2, 4], diff: [2, 2], div: [2, 2], ratio: [2, 2], ratio_pct: [2, 2], mul: [2, 2] };

// One verdict per fact: { verdict, trust, kind, text_index, seen, seg, start, end,
// text_sha, marked, money_muldiv, rests_on_unseen }. texts are in trust order;
// findQuote and foldText come from quote-match.js. Never throws: an error gives
// "error" for the facts not yet judged, never "verified".
export function judgeFacts(facts, { texts = [], findQuote, foldText, noText = false } = {}) {
  const list = Array.isArray(facts) ? facts : [];
  const out = list.map(() => ({ verdict: "error" }));
  try {
    const all = Array.isArray(texts) ? texts : [];
    const own = [], ownIdx = [], grader = [], graderIdx = [];
    all.forEach((t, k) => {
      if (t && t.trust === "grader") { grader.push(t); graderIdx.push(k); }
      else { own.push(t); ownIdx.push(k); }
    });
    const usedAsInput = new Set();
    list.forEach((f, k) => {
      if (f && f.src === "calc" && Array.isArray(f.from)) for (const x of f.from) if (Number.isInteger(x) && x < k) usedAsInput.add(x);
    });
    // Facts with a quote.
    list.forEach((f, k) => {
      if (!f || typeof f !== "object" || (!FIGURE_KINDS.has(f.kind) && f.kind !== "party")) { out[k] = { verdict: "bad_shape" }; return; }
      if (f.src === "calc") return;
      if (typeof f.quote !== "string") { out[k] = { verdict: "bad_shape" }; return; }
      const fq = foldText(f.quote);
      if (!fq) { out[k] = { verdict: "bad_shape" }; return; }
      const hit = findQuote(f.quote, own);
      if (!hit) {
        out[k] = { verdict: findQuote(f.quote, grader) ? "grader_only" : noText ? "no_text" : "not_found" };
        if (out[k].verdict === "grader_only") out[k].trust = "grader";
        return;
      }
      const index = ownIdx[hit.index];
      const t = all[index];
      const base = { trust: hit.trust, kind: t.kind ?? null, text_index: index, seen: hit.seen, seg: hit.seg, start: hit.start, end: hit.end, text_sha: hit.text_sha };
      const fv = f.kind === "party" && typeof f.value === "string" ? foldText(f.value)?.C ?? null : null;
      const vc = valueCheck(f, fq.C, { foldedValue: fv });
      const marked = NUMERIC_KINDS.has(f.kind) && (vc.base || textExpressions(fq.C).some((e) => e.kind === "money" && e.marked));
      let verdict;
      if (hit.trust === "rule") {
        verdict = vc.base && vc.result === "ok" && f.src === "sheet" && usedAsInput.has(k) ? "verified_base" : "rule_text";
      } else if (vc.result === "ok") {
        if (f.kind !== "party" && !vc.base && isBare(fq.C, vc.expr)) verdict = "bare";
        else if (hit.trust === "computed") verdict = "computed_text";
        else verdict = hit.seen ? "verified" : "verified_unseen";
      } else verdict = vc.result === "mismatch" ? "value_mismatch" : vc.result;
      out[k] = { verdict, ...base, marked };
    });
    // Computed facts, in order (inputs are earlier facts).
    list.forEach((f, k) => {
      if (!f || f.src !== "calc" || out[k].verdict === "bad_shape") return;
      const arity = CALC_ARITY[f.calc];
      const from = f.from;
      if (!arity || !Array.isArray(from) || from.length < arity[0] || from.length > arity[1]
        || !from.every((x) => Number.isInteger(x) && x >= 0 && x < k) || !NUMERIC_KINDS.has(f.kind) || !Number.isFinite(f.value)) {
        out[k] = { verdict: "bad_shape" };
        return;
      }
      const inputs = from.map((x) => list[x]);
      if (!inputs.every((x) => x && NUMERIC_KINDS.has(x.kind) && Number.isFinite(x.value))) { out[k] = { verdict: "bad_shape" }; return; }
      const marked = from.some((x) => out[x].marked);
      const rests_on_unseen = from.some((x) => out[x].verdict === "verified_unseen" || out[x].rests_on_unseen);
      if (!from.every((x) => OK_INPUT.has(out[x].verdict))) { out[k] = { verdict: "derived_unverified", marked, rests_on_unseen }; return; }
      const result = calcResult(f.calc, inputs).find((r) => r.kind === f.kind && (f.kind !== "money" || r.cur === f.cur));
      if (!result) { out[k] = { verdict: "derived_unverified", marked, rests_on_unseen }; return; }
      const x = calcValue(f.calc, inputs);
      if (!Number.isFinite(x)) { out[k] = { verdict: "derived_unverified", marked, rests_on_unseen }; return; }
      const ok = f.calc === "ratio_pct" ? Math.abs(f.value - x) <= 0.05 + 0.005 * Math.abs(x) : Math.abs(f.value - x) <= Math.max(0.5, 0.005 * Math.abs(x));
      out[k] = { verdict: ok ? "derived" : "value_mismatch", marked, rests_on_unseen, money_muldiv: Boolean(result.money_muldiv) };
    });
  } catch {
    // facts not yet judged keep "error"
  }
  return out;
}

// --- Cover --------------------------------------------------------------------

// Which fact covers each figure: { covered: [fact index or -1 per figure],
// uncovered: [figures] }. With verdicts, only facts whose verdict can cover
// count; without (the CLI's shape check), every well-formed fact counts by
// its stated value. A figure written with a currency mark needs a fact whose
// quote holds one; a money result of mul or div covers only magnitude_usd.
export function coverFigures(figures, facts, verdicts = null) {
  const figs = Array.isArray(figures) ? figures : [];
  const list = Array.isArray(facts) ? facts : [];
  const marked = list.map(() => false);
  const muldiv = list.map(() => false);
  const usable = list.map(() => false);
  list.forEach((f, k) => {
    if (!f || typeof f !== "object") return;
    if (verdicts) {
      const v = verdicts[k] || {};
      usable[k] = COVERING.includes(v.verdict);
      marked[k] = Boolean(v.marked);
      muldiv[k] = Boolean(v.money_muldiv);
      return;
    }
    const valueOk = f.kind === "date" ? parseDateValue(f.value) !== null : Number.isFinite(f.value);
    if (!valueOk || !FIGURE_KINDS.has(f.kind)) return;
    if (f.src === "calc") {
      const from = Array.isArray(f.from) ? f.from : [];
      if (!from.length || !from.every((x) => Number.isInteger(x) && x >= 0 && x < k)) return;
      marked[k] = from.some((x) => marked[x]);
      muldiv[k] = (f.calc === "mul" || f.calc === "div") && (f.kind === "usd" || f.kind === "money");
    } else marked[k] = quoteMarked(f.quote);
    usable[k] = true;
  });
  const covered = figs.map((fig) => {
    for (let k = 0; k < list.length; k++) {
      const f = list[k];
      if (!usable[k]) continue;
      if (fig.kind === "money") {
        if (f.kind !== "usd" && f.kind !== "money") continue;
        if (muldiv[k] && fig.field !== "magnitude_usd") continue;
        if (fig.marked) {
          if (!marked[k]) continue;
          const cur = f.kind === "usd" ? "USD" : f.cur;
          if (fig.cur && !fig.cur.split("|").includes(cur)) continue;
        }
        if (figureValues(fig).some((F) => moneyCover(F, f.value))) return k;
      } else if (fig.kind === "pct") {
        if (f.kind === "pct" && figureValues(fig).some((F) => Math.abs(F - f.value) <= 0.15)) return k;
      } else if (fig.kind === "date" && f.kind === "date") {
        const v = parseDateValue(f.value);
        if (!v) continue;
        const yOk = fig.y === undefined || fig.y === v.y;
        const mOk = fig.m === undefined || fig.m === v.m;
        const dOk = fig.d === undefined || fig.d === v.d || (fig.d2 !== undefined && fig.d2 === v.d);
        if (yOk && mOk && dOk) return k;
      }
    }
    return -1;
  });
  return { covered, uncovered: figs.filter((_, k) => covered[k] < 0) };
}
