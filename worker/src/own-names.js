// ROUTE_NAMED (owner rule: Coverage = news by or naming a covered company;
// related news goes to Auxiliary under its parent). The own-name matcher: which
// covered companies a text names by their own names (rubric/own-names.json,
// bundled as OWN_NAMES by scripts/build-rubric.mjs: legal and short names,
// former names, units, brands, distinctive products, exchange ticker forms;
// never key accounts, programs or generic words).
//
// Pure: no D1, no env beyond routeNamedOn. Imports rubric.generated.js, excerpt.js (htmlToText) and lib.js. Rules:
//   - nameText(r): the title with every leading "[...]" group removed (a
//     configured "[T]" tag never counts), a newline, then the feed lead (r.body,
//     as text when it holds markup), whitespace collapsed, cut to `lead`
//     characters (NAME_LEAD_CHARS by default; Infinity for the claim-time scan).
//   - A phrase hits on whole words: (?<![\p{L}\p{N}])phrase(?![\p{L}\p{N}]),
//     case-insensitive for case "i", as written for case "exact".
//   - context: the hit counts only when a word of that context set (a
//     case-insensitive substring, so "ukrain" finds "Ukrainian") is within
//     `near` characters before or after the hit (near_default when unset).
//   - not_after: the hit is vetoed when the word right before it is listed.
//   - traps: a trap phrase of the ticker (case-insensitive, whole words) whose
//     span overlaps the hit and is longer vetoes that hit; a shorter one does not.
//   - namedTickers(text, tickers): the tickers, in the given order, with a hit
//     that survives.
import { OWN_NAMES } from "./rubric.generated.js";
import { htmlToText } from "./excerpt.js";
import { routeNamedOn } from "./lib.js";

export const NOT_NAMED = "not_named";
export const NAME_LEAD_CHARS = 1000;
// The switch (lib.js): "on" (any case, trimmed) turns the name gate on; anything else is off.
export { routeNamedOn };

const escRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const boundary = (phrase, flags) => new RegExp(`(?<![\\p{L}\\p{N}])${escRe(phrase)}(?![\\p{L}\\p{N}])`, `g${flags}`);
const LEAD_GROUPS = /^(?:\s*\[[^\]]*\]\s*)+/;
const HAS_TAG = /<[a-z!/][^>]*>/i;

// The compiled list: { T: { names: [{ re, context: [words] | null, near, notAfter: Set | null }], traps: [RegExp] } }.
export function compileOwnNames(list) {
  const out = {};
  if (!list || typeof list !== "object") return out;
  const sets = list.context_sets || {};
  const nearDefault = Number(list.near_default) || 60;
  for (const [t, entries] of Object.entries(list.names || {})) {
    const names = [];
    for (const n of Array.isArray(entries) ? entries : []) {
      const phrase = typeof n?.phrase === "string" ? n.phrase.trim() : "";
      if (phrase.length < 3) continue;
      names.push({
        re: boundary(phrase, n.case === "exact" ? "u" : "iu"),
        context: n.context != null ? (sets[n.context] || []).map((w) => String(w).toLowerCase()) : null,
        near: Number(n.near) || nearDefault,
        notAfter: Array.isArray(n.not_after) && n.not_after.length ? new Set(n.not_after.map((w) => String(w).toLowerCase())) : null,
      });
    }
    const traps = (list.traps?.[t] || []).filter((p) => typeof p === "string" && p.trim().length >= 3).map((p) => boundary(p.trim(), "iu"));
    out[t] = { names, traps };
  }
  return out;
}

let compiled = compileOwnNames(OWN_NAMES);
// Tests only: swap the list (null restores the bundled one).
export function setOwnNamesForTest(list) {
  compiled = compileOwnNames(list === null ? OWN_NAMES : list);
}

// The text the gate reads for one row: { title, body }.
export function nameText(r, { lead = NAME_LEAD_CHARS } = {}) {
  const title = String(r?.title ?? "").replace(LEAD_GROUPS, "").trim();
  let body = typeof r?.body === "string" ? r.body : "";
  if (body && HAS_TAG.test(body)) body = htmlToText(body);
  body = body.replace(/\s+/g, " ").trim();
  if (Number.isFinite(lead)) body = body.slice(0, Math.max(0, lead));
  return body ? `${title}\n${body}` : title;
}

const spans = (re, text) => {
  const out = [];
  re.lastIndex = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    out.push([m.index, m.index + m[0].length]);
    if (m[0].length === 0) re.lastIndex++;
  }
  return out;
};
const wordBefore = (text, start) => {
  const m = /([\p{L}\p{N}'-]+)[^\p{L}\p{N}]*$/u.exec(text.slice(Math.max(0, start - 40), start));
  return m ? m[1].toLowerCase() : "";
};

// Where covered ticker t is named in text (its compiled entry): the start of each hit that counts.
function* hits(entry, text) {
  if (!entry) return;
  const lower = text.toLowerCase();
  let trapSpans = null;
  for (const n of entry.names) {
    for (const [s, e] of spans(n.re, text)) {
      if (n.context) {
        const around = lower.slice(Math.max(0, s - n.near), s) + "\u0000" + lower.slice(e, e + n.near);
        if (!n.context.some((w) => around.includes(w))) continue;
      }
      if (n.notAfter && n.notAfter.has(wordBefore(text, s))) continue;
      if (entry.traps.length) {
        trapSpans ??= entry.traps.flatMap((re) => spans(re, text));
        if (trapSpans.some(([ts, te]) => ts < e && te > s && te - ts > e - s)) continue;
      }
      yield s;
    }
  }
}

// The tickers (in the given order) the text names.
export function namedTickers(text, tickers) {
  const t = String(text ?? "");
  if (!t) return [];
  return [...new Set(tickers || [])].filter((x) => !hits(compiled[x], t).next().done);
}

// The ticker the text names first, or null.
export function firstNamed(text, tickers) {
  const t = String(text ?? "");
  let best = null, at = Infinity;
  for (const x of new Set(tickers || [])) {
    const s = Math.min(...hits(compiled[x], t));
    if (s < at) { best = x; at = s; }
  }
  return best;
}
