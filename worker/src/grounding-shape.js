// --- Grade grounding fields: the one shape check --------------------------------
// Pure; imports only grade-figures.js, so the grader CLI can load it. The
// server's checker and the CLI use this file alone to decide what a malformed
// grade is.
//
// A grade may carry three optional keys (contract v1):
//   facts   0-8 entries { kind, value, quote, src[, cur][, calc, from] }
//   rules   0-6 rule ids matching RULE_ID_RE
//   sources 0-1 entry { url, text } (the passage the grader read; never verifies itself)
// readBanner(b) accepts exactly the claim's grounding banner { v: 1, parts[, check] }
// and returns a clean copy, else null (the CLI then prints today's claim).
// checkGrade(raw, banner) returns { errors, notes, figures, uncovered }:
//   errors: malformed shapes only (the CLI may hold such a grade); at most 3
//           messages, each at most 200 characters, never quoting source text;
//   notes:  information only (a figure with no fact, a quote not shown, a
//           missing rules list); never a reason to hold.
// Every message starts with its code. A grader figure is echoed only after
// " :: ", cleaned and at most 20 characters.
import { gradeFigures, coverFigures, parseDateValue } from "./grade-figures.js";

export const FACTS_MAX = 8;
export const QUOTE_MIN = 2;
export const QUOTE_MAX = 200;
export const RULES_MAX = 6;
export const RULE_MAX_CHARS = 60;
export const SOURCES_MAX = 1;
export const SOURCE_TEXT_MIN = 20;
export const SOURCE_TEXT_MAX = 1500;
export const SOURCE_URL_MAX = 300;
export const PARTY_MAX = 80;
export const ERRORS_MAX = 3;
export const MESSAGE_MAX = 200;
export const FACT_KINDS = Object.freeze(["usd", "money", "pct", "count", "date", "party"]);
export const FACT_SRCS = Object.freeze(["title", "excerpt", "more", "autonomy", "sheet", "page", "calc"]);
export const CALC_OPS = Object.freeze(["ratio_pct", "ratio", "sum", "diff", "div", "mul"]);
export const BANNER_PARTS = Object.freeze(["cut", "more", "raises", "facts", "rules"]);
export const BANNER_CHECKS = Object.freeze(["hold", "note"]);
export const RULE_ID_RE = /^(?:core|aux):\d{1,2}(?:\.\d{1,2}){0,3}[A-Z]?$|^(?:floor|rung|reason):[a-z0-9_]{1,40}$|^sheet:[A-Z][A-Z.]{0,9}(?::[a-z0-9-]{1,40})?$|^peers$/;
// Codes that are notes only: never held, never malformed.
export const NOTE_ONLY = Object.freeze(["figure_unquoted", "quote_not_shown", "more_not_in_banner", "rules_missing"]);

// A line break as the CLI prints it (one printed line ends there).
const LINE_BREAKS = new Set([0x0a, 0x0b, 0x0c, 0x0d, 0x85, 0x2028, 0x2029]);
const BIDI = new Set([0x061c, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069]);
const GAP = " … ";

const isPlainObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v)
  && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);

// The banner, checked: exactly { v: 1, parts: [ordered, unique, known][, check] }.
export function readBanner(b) {
  try {
    if (!isPlainObject(b)) return null;
    const keys = Object.keys(b);
    if (!keys.every((k) => k === "v" || k === "parts" || k === "check")) return null;
    if (!keys.includes("v") || !keys.includes("parts")) return null;
    if (b.v !== 1) return null;
    if (!Array.isArray(b.parts) || b.parts.length > BANNER_PARTS.length) return null;
    let last = -1;
    for (const p of b.parts) {
      const at = typeof p === "string" ? BANNER_PARTS.indexOf(p) : -1;
      if (at <= last) return null; // unknown, repeated or out of order
      last = at;
    }
    if (keys.includes("check") && !BANNER_CHECKS.includes(b.check)) return null;
    const out = { v: 1, parts: [...b.parts] };
    if (keys.includes("check")) out.check = b.check;
    return out;
  } catch {
    return null;
  }
}

// True when a grade is asked for facts: an integer score, not a duplicate, and
// a figure in why, headline, note_hook or a magnitude field.
export function asksFacts(raw, figures = null) {
  if (!isPlainObject(raw) || !Number.isInteger(raw.score)) return false;
  if (String(raw.band ?? "").toLowerCase() === "duplicate") return false;
  const figs = figures ?? gradeFigures(raw).figures;
  return figs.length > 0;
}

function clip(msg) {
  return msg.length > MESSAGE_MAX ? `${msg.slice(0, MESSAGE_MAX - 1)}…` : msg;
}

// The quote's character problem, if any: "quote_lines", "quote_gap", "quote_chars" or null.
function quoteChars(q) {
  if (q.trimStart().startsWith("| ") || q.includes(" | ")) return "quote_lines";
  for (let i = 0; i < q.length; i++) if (LINE_BREAKS.has(q.charCodeAt(i))) return "quote_lines";
  if (q.includes(GAP)) return "quote_gap";
  for (let i = 0; i < q.length; i++) {
    const c = q.charCodeAt(i);
    if (c < 0x20 || (c >= 0x7f && c <= 0x9f) || BIDI.has(c) || c === 0xfffd) return "quote_chars";
    if (c >= 0xd800 && c <= 0xdbff) {
      const lo = q.charCodeAt(i + 1);
      if (lo >= 0xdc00 && lo <= 0xdfff) { i++; continue; }
      return "quote_chars";
    }
    if (c >= 0xdc00 && c <= 0xdfff) return "quote_chars";
  }
  return null;
}

const QUOTE_HINT = {
  quote_lines: "has a line break, a bar or a printed line start: quote one line of the text",
  quote_gap: "crosses a gap marker: quote one side of the gap",
  quote_chars: "holds a control or invisible character: copy the visible text only",
};

function oneLineString(v, min, max) {
  if (typeof v !== "string") return false;
  const t = v.trim();
  if (t.length < min || t.length > max) return false;
  for (let i = 0; i < t.length; i++) {
    const c = t.charCodeAt(i);
    if (c < 0x20 || (c >= 0x7f && c <= 0x9f) || LINE_BREAKS.has(c) || BIDI.has(c)) return false;
  }
  return true;
}

// Shape errors of one grade: [{ code, msg }] in field order.
function shapeErrors(raw) {
  const errs = [];
  const err = (code, msg) => errs.push({ code, msg: `${code}: ${msg}` });
  if ("why" in raw && typeof raw.why !== "string") err("why_type", "why must be a string");
  const facts = raw.facts;
  if (facts != null) {
    if (!Array.isArray(facts)) err("facts_type", "facts must be a list");
    else {
      if (facts.length > FACTS_MAX) err("facts_count", `facts has ${facts.length} entries; at most ${FACTS_MAX}: keep the figures, quote the ${FACTS_MAX} most important`);
      facts.slice(0, FACTS_MAX).forEach((f, k) => {
        const at = `facts[${k}]`;
        if (!isPlainObject(f)) { err("fact_type", `${at} must be an object`); return; }
        if (!FACT_KINDS.includes(f.kind)) { err("fact_kind", `${at}.kind must be one of ${FACT_KINDS.join(", ")}`); return; }
        if (f.kind === "money") {
          if (typeof f.cur !== "string" || !/^[A-Z]{3}$/.test(f.cur) || f.cur === "USD") err("fact_cur", `${at}.cur must be three upper-case letters other than USD (use kind usd for US dollars)`);
        } else if (f.cur !== undefined) err("fact_cur", `${at}.cur is only for kind money`);
        const v = f.value;
        if (f.kind === "usd" || f.kind === "money" || f.kind === "count") {
          if (typeof v !== "number" || !Number.isFinite(v) || v < 0) err("fact_value", `${at}.value must be a number of at least 0`);
        } else if (f.kind === "pct") {
          if (typeof v !== "number" || !Number.isFinite(v) || v < -1000 || v > 100000) err("fact_value", `${at}.value must be a number from -1000 to 100000`);
        } else if (f.kind === "date") {
          if (parseDateValue(v) === null) err("fact_value", `${at}.value must be a valid date as YYYY, YYYY-MM or YYYY-MM-DD`);
        } else if (f.kind === "party") {
          if (!oneLineString(v, 2, PARTY_MAX)) err("fact_value", `${at}.value must be a name of 2-${PARTY_MAX} characters on one line`);
        }
        if (!FACT_SRCS.includes(f.src)) err("fact_src", `${at}.src must be one of ${FACT_SRCS.join(", ")}`);
        if (f.src === "calc") {
          if (!CALC_OPS.includes(f.calc)) err("fact_calc", `${at}.calc must be one of ${CALC_OPS.join(", ")}`);
          const from = f.from;
          const n = f.calc === "sum" ? [2, 4] : [2, 2];
          if (!Array.isArray(from) || from.length < n[0] || from.length > n[1] || !from.every((x) => Number.isInteger(x) && x >= 0 && x < k)) {
            err("fact_from", `${at}.from must list ${n[0] === n[1] ? n[0] : `${n[0]}-${n[1]}`} positions of earlier facts`);
          } else if (!from.every((x) => isPlainObject(facts[x]) && ["usd", "money", "count", "pct"].includes(facts[x].kind))) {
            err("fact_from", `${at}.from may name only usd, money, count or pct facts`);
          }
          if (f.kind === "date" || f.kind === "party") err("fact_calc", `${at}: a computed fact is usd, money, count or pct`);
        } else {
          if (f.calc !== undefined || f.from !== undefined) err("fact_calc", `${at}.calc and .from go only with src calc`);
          const q = f.quote;
          if (q === undefined || q === null) err("quote_missing", `${at}.quote is required unless src is calc`);
          else if (typeof q !== "string") err("quote_type", `${at}.quote must be a string`);
          else {
            const bad = quoteChars(q);
            const len = q.trim().length;
            if (bad) err(bad, `${at}.quote ${QUOTE_HINT[bad]}`);
            else if (len < QUOTE_MIN || len > QUOTE_MAX) err("quote_length", `${at}.quote must be ${QUOTE_MIN}-${QUOTE_MAX} characters`);
          }
        }
      });
    }
  }
  const rules = raw.rules;
  if (rules != null) {
    if (!Array.isArray(rules)) err("rules_type", "rules must be a list");
    else {
      if (rules.length > RULES_MAX) err("rules_count", `rules has ${rules.length} entries; at most ${RULES_MAX}`);
      rules.slice(0, RULES_MAX).forEach((r, k) => {
        if (typeof r !== "string" || r.length > RULE_MAX_CHARS || !RULE_ID_RE.test(r)) err("rule_id", `rules[${k}] is not a rule id such as core:4.2.1, floor:<id> or sheet:<TICKER>`);
      });
    }
  }
  const sources = raw.sources;
  if (sources != null) {
    if (!Array.isArray(sources)) err("sources_type", "sources must be a list");
    else {
      if (sources.length > SOURCES_MAX) err("sources_count", `sources has ${sources.length} entries; at most ${SOURCES_MAX}`);
      sources.slice(0, SOURCES_MAX).forEach((s, k) => {
        if (!isPlainObject(s)) { err("source_type", `sources[${k}] must be an object`); return; }
        if (typeof s.url !== "string" || s.url.length > SOURCE_URL_MAX || !/^https?:\/\/\S+$/i.test(s.url)) err("source_url", `sources[${k}].url must be an http(s) link of at most ${SOURCE_URL_MAX} characters`);
        if (typeof s.text !== "string" || s.text.length < SOURCE_TEXT_MIN || s.text.length > SOURCE_TEXT_MAX) err("source_text", `sources[${k}].text must be ${SOURCE_TEXT_MIN}-${SOURCE_TEXT_MAX} characters`);
      });
    }
  }
  return errs;
}

// One grade's check against the banner it was claimed under (null: shape only).
// shown(quote, src) may say whether a quote is in the text the claim printed
// (true / false / null when unknown); without it no quote_not_shown note is made.
export function checkGrade(raw, banner, { shown = null } = {}) {
  const result = { errors: [], notes: [], figures: [], uncovered: [] };
  try {
    if (!isPlainObject(raw)) {
      result.errors.push("grade_type: a grade must be an object");
      return result;
    }
    const b = banner ? readBanner(banner) : null;
    const errs = shapeErrors(raw);
    result.errors = errs.slice(0, ERRORS_MAX).map((e) => clip(e.msg));
    const { figures } = gradeFigures(raw);
    result.figures = figures;
    if (!b) return result;
    const facts = Array.isArray(raw.facts) ? raw.facts.slice(0, FACTS_MAX) : [];
    const scored = Number.isInteger(raw.score) && String(raw.band ?? "").toLowerCase() !== "duplicate";
    if (b.parts.includes("facts") && asksFacts(raw, figures)) {
      const { uncovered } = coverFigures(figures, facts);
      result.uncovered = uncovered;
      for (const f of uncovered) {
        const where = f.field.startsWith("magnitude") ? `${f.field} has no ${f.kind === "pct" ? "pct" : "money"} fact` : `a figure in ${f.field} has no fact`;
        result.notes.push(clip(`figure_unquoted: ${where} :: ${f.text}`));
      }
    }
    if (!b.parts.includes("more")) {
      facts.forEach((f, k) => { if (isPlainObject(f) && f.src === "more") result.notes.push(`more_not_in_banner: facts[${k}].src is more, which this claim did not offer`); });
    }
    if (b.parts.includes("rules") && scored && !(Array.isArray(raw.rules) && raw.rules.length)) {
      result.notes.push("rules_missing: add the ids of the rules applied to this grade");
    }
    if (typeof shown === "function") {
      facts.forEach((f, k) => {
        if (!isPlainObject(f) || typeof f.quote !== "string" || !["title", "excerpt", "autonomy", "more"].includes(f.src)) return;
        let s = null;
        try { s = shown(f.quote, f.src); } catch { s = null; }
        if (s === false) result.notes.push(`quote_not_shown: facts[${k}].quote is not in the ${f.src} text this claim printed`);
      });
    }
  } catch {
    // a failed check holds nothing
    result.errors = [];
  }
  return result;
}
