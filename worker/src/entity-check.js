// --- Entity check: is the graded company named in the Worker's own text? -------
// A record only: the verdict is stored and counted, never acted on.
//
// namesFor(T) reads the public bundle (covered names, match terms, and the
// sheet's front-matter aliases, traps and match_traps) into:
//   strong    covered names, plain aliases, the cashtag "$T", "<EXCHANGE>: T",
//             and match terms of two or more words or holding a digit or an
//             inner capital (a one-word term keeps its case)
//   guarded   aliases with a context guard, and any name equal to a trap term
//   products  single-word match terms (matched case-sensitively)
//   traps     trap terms ("|" and " / " separate alternatives)
// Terms under 3 characters are dropped. Terms are literals searched with
// indexOf on folded text (quote-match.js), word-bounded; no pattern is ever
// built from sheet text.
//
// entityCheck() searches the Worker texts only (trust "worker"). Trap hits
// come first and a name inside a trap hit is ignored. A name found only in a
// stored document (not the title, an excerpt or a served window) is
// named_doc_only. Verdicts: named, named_doc_only, guarded, product_only,
// trap_only, absent, off_entity, no_text, error; aux: named, named_doc_only,
// routed_only, absent, off_entity, no_text, error.
import { COVERED_NAMES, MATCH, COMPANIES } from "./rubric.generated.js";
import { frontMatter } from "./calendar.js";
import { dedupeKey } from "./lib.js";
import { foldText, isLetter, isDigit } from "./quote-match.js";

export const TERM_MIN = 3;
export const EXCHANGES = Object.freeze(["NASDAQ", "NYSE", "NYSE American", "OTCQB", "OTCQX", "TSX", "TSXV", "ASX", "Cboe"]);
export const ENTITY_VERDICTS = Object.freeze(["named", "named_doc_only", "guarded", "product_only", "trap_only", "absent",
  "off_entity", "no_text", "error", "routed_only"]);
const OFF_REASONS = new Set(["off_entity", "out_of_scope"]);
const SHOWN_KINDS = new Set(["title", "excerpt", "excerpt_now", "window"]);
const GUARD_KEYS = ["requires_context", "require_any", "guard", "needs"];
const HITS_MAX = 200;

// --- Front matter lists ---------------------------------------------------------

// A YAML flow value at s[i]: a quoted string, [list], {map} or a plain scalar
// (which keeps commas inside parentheses). Returns { value, next }.
function flowValue(s, i, stop) {
  while (i < s.length && s[i] === " ") i++;
  const c = s[i];
  if (c === '"' || c === "'") {
    let j = i + 1, out = "";
    while (j < s.length && s[j] !== c) {
      if (c === '"' && s[j] === "\\" && j + 1 < s.length) { out += s[j + 1]; j += 2; continue; }
      out += s[j++];
    }
    return { value: out, next: j + 1 };
  }
  if (c === "[") {
    const list = [];
    let j = i + 1;
    while (j < s.length) {
      while (j < s.length && (s[j] === " " || s[j] === ",")) j++;
      if (s[j] === "]" || j >= s.length) return { value: list, next: j + 1 };
      const r = flowValue(s, j, ",]");
      list.push(r.value);
      j = r.next;
    }
    return { value: list, next: j };
  }
  if (c === "{") {
    const map = [];
    let j = i + 1;
    while (j < s.length) {
      while (j < s.length && (s[j] === " " || s[j] === ",")) j++;
      if (s[j] === "}" || j >= s.length) return { value: { $map: map }, next: j + 1 };
      const k = flowValue(s, j, ":,}");
      j = k.next;
      while (j < s.length && s[j] === " ") j++;
      let v = null;
      if (s[j] === ":") { const r = flowValue(s, j + 1, ",}"); v = r.value; j = r.next; }
      map.push([String(k.value).trim(), v]);
    }
    return { value: { $map: map }, next: j };
  }
  let j = i, depth = 0, out = "";
  while (j < s.length) {
    const ch = s[j];
    if (ch === "(") depth++;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    else if (depth === 0 && stop.includes(ch)) break;
    out += ch;
    j++;
  }
  return { value: out.trim(), next: j };
}

const asObject = (v) => (v && Array.isArray(v.$map) ? Object.fromEntries(v.$map) : null);

// The entries of one top-level front-matter key: strings and objects, plus,
// for a flow map ({term: condition}), its keys as guarded entries.
export function frontList(fm, key) {
  const lines = String(fm ?? "").split(/\r?\n/);
  const at = lines.findIndex((l) => l.startsWith(`${key}:`));
  if (at < 0) return [];
  const rest = lines[at].slice(key.length + 1).trim();
  if (rest.startsWith("[")) return flowValue(rest, 0, "").value.filter((x) => typeof x === "string");
  if (rest.startsWith("{")) {
    const m = asObject(flowValue(rest, 0, "").value) || {};
    return Object.keys(m).map((term) => ({ term, guard: String(m[term] ?? "") }));
  }
  const out = [];
  for (let i = at + 1; i < lines.length; i++) {
    const l = lines[i];
    if (!l.trim() || l.trim().startsWith("#")) continue;
    if (!/^\s/.test(l)) break;
    const t = l.trim();
    if (!t.startsWith("- ")) continue;
    const body = t.slice(2).trim();
    if (body.startsWith("{")) { const o = asObject(flowValue(body, 0, "").value); if (o) out.push(o); }
    else { const v = flowValue(body, 0, "#").value; if (typeof v === "string" && v) out.push(v); }
  }
  return out;
}

// --- Names --------------------------------------------------------------------

// "exact" (case kept), "lower" (the lower-case form, exactly) or "fold".
function caseMode(entry) {
  const c = String(entry?.case ?? "").toLowerCase();
  if (c === "sensitive" || c === "exact" || entry?.case_sensitive === true || entry?.case_sensitive === "true") return "exact";
  if (c === "lower" || c === "lowercase") return "lower";
  return "fold";
}

const termKey = (t) => foldText(t)?.C ?? "";

function hasInnerCapital(t) {
  let i = 0;
  for (const ch of t) { if (i > 0 && /\p{Lu}/u.test(ch)) return true; i++; }
  return false;
}

const memo = new Map();

// The names of a ticker: { strong, guarded, products, traps }, each [{ term, mode }].
export function namesFor(ticker, { sheets = COMPANIES, covered = COVERED_NAMES, match = MATCH } = {}) {
  const bundled = sheets === COMPANIES && covered === COVERED_NAMES && match === MATCH;
  if (bundled && memo.has(ticker)) return memo.get(ticker);
  const fm = frontMatter(sheets?.[ticker] ?? "");
  const strong = [], guarded = [], products = [], traps = [];
  const push = (list, term, mode) => {
    const t = String(term ?? "").trim();
    if ([...t].length < TERM_MIN) return;
    list.push({ term: t, mode });
  };
  for (const n of covered?.[ticker] || []) push(strong, n, "fold");
  for (const a of frontList(fm, "aliases")) {
    if (typeof a === "string") push(strong, a, "fold");
    else if (a && typeof a.term === "string") {
      const guardedAlias = GUARD_KEYS.some((k) => a[k] != null && a[k] !== "");
      push(guardedAlias ? guarded : strong, a.term, caseMode(a));
    }
  }
  push(strong, `$${ticker}`, "exact");
  for (const ex of EXCHANGES) {
    const forms = new Set([ex, ex.toUpperCase(), ex[0] + ex.slice(1).toLowerCase()]);
    for (const f of forms) push(strong, `${f}: ${ticker}`, "exact");
  }
  for (const t of match?.[ticker]?.terms || []) {
    const s = String(t ?? "").trim();
    if (/\s/.test(s)) push(strong, s, "fold");
    else if (/\p{Nd}/u.test(s) || hasInnerCapital(s)) push(strong, s, "exact");
    else push(products, s, "exact");
  }
  for (const key of ["traps", "match_traps"]) {
    for (const e of frontList(fm, key)) {
      const term = typeof e === "string" ? e : e && typeof e.term === "string" ? e.term : null;
      if (!term) continue;
      const mode = typeof e === "string" ? "fold" : caseMode(e);
      for (const part of term.split("|")) for (const alt of part.split(" / ")) push(traps, alt, mode);
    }
  }
  // A name equal (folded) to a trap term is only guarded.
  const trapKeys = new Set(traps.map((t) => termKey(t.term)));
  const keep = [];
  for (const n of strong) (trapKeys.has(termKey(n.term)) ? guarded : keep).push(n);
  const prods = [];
  for (const n of products) (trapKeys.has(termKey(n.term)) ? guarded : prods).push(n);
  const dedupe = (list) => {
    const seen = new Set();
    return list.filter((n) => { const k = `${n.mode}|${n.mode === "fold" ? termKey(n.term) : n.term}`; if (seen.has(k)) return false; seen.add(k); return true; });
  };
  const out = { strong: dedupe(keep), guarded: dedupe(guarded), products: dedupe(prods), traps: dedupe(traps) };
  if (bundled) memo.set(ticker, out);
  return out;
}

// --- Search -------------------------------------------------------------------

// A text folded both ways, kept for the call: { lower, exact } (each a foldText result).
function foldsOf(cache, t) {
  let f = cache.get(t);
  if (!f) {
    f = { lower: foldText(t.body), exact: foldText(t.body, { lower: false }) };
    cache.set(t, f);
  }
  return f;
}

// Raw spans [start, end) where the term occurs word-bounded in the text.
function spansOf(folds, term, mode) {
  const ft = foldText(mode === "lower" ? term.toLowerCase() : term, { lower: mode === "fold" });
  const hay = mode === "fold" ? folds.lower : folds.exact;
  if (!ft || !hay || !ft.C) return [];
  const needle = ft.C, C = hay.C;
  const word = (cp) => isLetter(cp) || isDigit(cp);
  const firstWord = word(needle.codePointAt(0));
  const lastWord = word(cpBefore(needle, needle.length));
  const out = [];
  for (let pos = C.indexOf(needle); pos !== -1 && out.length < HITS_MAX; pos = C.indexOf(needle, pos + 1)) {
    const end = pos + needle.length;
    const before = cpBefore(C, pos);
    const after = end < C.length ? C.codePointAt(end) : -1;
    if (firstWord && word(before)) continue;
    if (lastWord && word(after)) continue;
    out.push([hay.map[pos], hay.ends[end - 1]]);
  }
  return out;
}

// The code point ending just before i, or -1.
function cpBefore(s, i) {
  if (i <= 0) return -1;
  const lo = s.charCodeAt(i - 1);
  if (lo >= 0xdc00 && lo <= 0xdfff && i >= 2) {
    const hi = s.charCodeAt(i - 2);
    if (hi >= 0xd800 && hi <= 0xdbff) return s.codePointAt(i - 2);
  }
  return lo;
}

const inside = (span, spans) => spans.some(([a, b]) => a <= span[0] && span[1] <= b);

// Where a list of names occurs, outside the trap spans: { shown, doc }.
function findNames(names, texts, cache, trapSpans) {
  const found = { shown: false, doc: false };
  texts.forEach((t, k) => {
    const folds = foldsOf(cache, t);
    for (const n of names) {
      const spans = spansOf(folds, n.term, n.mode).filter((s) => !inside(s, trapSpans[k]));
      if (!spans.length) continue;
      if (t.kind === "doc") found.doc = true; else found.shown = true;
    }
  });
  return found;
}

// The entity verdict of one grade: { verdict, where: "shown"|"doc"|null }.
// texts: the loader's texts (only trust "worker" with kind title, excerpt,
// excerpt_now, window or doc are searched). aux: { entity, entity_name,
// covered_ticker } for an aux grade.
export function entityCheck({ ticker = null, texts = [], reason = null, aux = null, names = null, sources = undefined } = {}) {
  try {
    const r = String(reason ?? "").replace(/^reason:/, "");
    if (OFF_REASONS.has(r)) return { verdict: "off_entity", where: null };
    const own = (Array.isArray(texts) ? texts : []).filter((t) => t && t.trust === "worker" && typeof t.body === "string"
      && (SHOWN_KINDS.has(t.kind) || t.kind === "doc"));
    if (!own.length) return { verdict: "no_text", where: null };
    const cache = new Map();
    if (aux) {
      const none = own.map(() => []);
      const ownNames = [];
      for (const v of [aux.entity, dedupeKey(aux.entity)]) if (typeof v === "string" && v) ownNames.push({ term: v, mode: "fold" });
      if (r === "covered_name" && aux.covered_ticker) ownNames.push(...namesFor(aux.covered_ticker, sources || {}).strong);
      const routed = [];
      for (const v of [aux.entity_name, dedupeKey(aux.entity_name)]) if (typeof v === "string" && v) routed.push({ term: v, mode: "fold" });
      const a = findNames(ownNames.filter((n) => [...n.term].length >= TERM_MIN), own, cache, none);
      if (a.shown) return { verdict: "named", where: "shown" };
      if (a.doc) return { verdict: "named_doc_only", where: "doc" };
      const b = findNames(routed.filter((n) => [...n.term].length >= TERM_MIN), own, cache, none);
      if (b.shown || b.doc) return { verdict: "routed_only", where: b.shown ? "shown" : "doc" };
      return { verdict: "absent", where: null };
    }
    const nm = names || namesFor(ticker, sources || {});
    const trapSpans = own.map((t) => {
      const folds = foldsOf(cache, t);
      return nm.traps.flatMap((tr) => spansOf(folds, tr.term, tr.mode));
    });
    const strong = findNames(nm.strong, own, cache, trapSpans);
    if (strong.shown) return { verdict: "named", where: "shown" };
    if (strong.doc) return { verdict: "named_doc_only", where: "doc" };
    const guarded = findNames(nm.guarded, own, cache, trapSpans);
    if (guarded.shown || guarded.doc) return { verdict: "guarded", where: guarded.shown ? "shown" : "doc" };
    const product = findNames(nm.products, own, cache, trapSpans);
    if (product.shown || product.doc) return { verdict: "product_only", where: product.shown ? "shown" : "doc" };
    if (trapSpans.some((s) => s.length)) return { verdict: "trap_only", where: null };
    return { verdict: "absent", where: null };
  } catch {
    return { verdict: "error", where: null };
  }
}

// Whether one name (a relation's counterparty) occurs in the Worker texts:
// { found: 0|1, where }.
export function findName(name, texts) {
  try {
    if (typeof name !== "string" || [...name.trim()].length < TERM_MIN) return { found: 0, where: null };
    const own = (Array.isArray(texts) ? texts : []).filter((t) => t && t.trust === "worker" && typeof t.body === "string");
    const f = findNames([{ term: name, mode: "fold" }], own, new Map(), own.map(() => []));
    return { found: f.shown || f.doc ? 1 : 0, where: f.shown ? "shown" : f.doc ? "doc" : null };
  } catch {
    return { found: 0, where: null };
  }
}
