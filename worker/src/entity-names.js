// Phase 4 registry: name and id normalizers shared by the registry reader (registry.js), its
// admin writes (registry-admin.js) and the loader's builder (scripts/registry-bundle.mjs).
// Pure, no imports, so a script and the Worker compute the same norms.
//
//   normalizeName(raw)          lib.js dedupeKey semantics, for id and name LOOKUPS only; a
//                               title is never matched on a norm (the legal suffix is stripped)
//   normalizeRegisterName(raw)  { full, parts }: the register matcher's normalizer (no suffix
//                               stripping; "dba", "f/k/a" and "on behalf of" parts)
//   idNorm(kind, value)         the stored norm of one identifier of a kind
//   titleClass(row)             which title-pass class an id row compiles into, or null
//   phraseRegex(list, opts)     one word-bounded regex over literal phrases

// The legal suffixes stripped from the end of a name (the same list as lib.js LEGAL_SUFFIXES;
// test/registry-bundle.test.js keeps the two equal).
export const NAME_SUFFIXES = ["inc", "incorporated", "corp", "corporation", "co", "company", "ltd", "limited", "llc", "lp", "llp", "plc", "pbc",
  "ag", "as", "sa", "gmbh", "bv", "nv", "holdings"];
const SUFFIX_SET = new Set(NAME_SUFFIXES);

// NFKD, combining marks stripped, lower case, parentheticals dropped, . and ' removed, every
// other character that is not a letter, digit or space made a space, trailing legal suffixes
// stripped while more than one word is left, spaces collapsed. "" when nothing is left.
export function normalizeName(raw) {
  let s = String(raw ?? "").normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
  for (let prev = null; prev !== s;) { prev = s; s = s.replace(/\([^()]*\)/g, " "); }
  s = s.replace(/[().'’]/g, "").replace(/[^\p{L}\p{N} ]+/gu, " ").replace(/\s+/g, " ").trim();
  const words = s ? s.split(" ") : [];
  while (words.length > 1 && SUFFIX_SET.has(words[words.length - 1])) words.pop();
  return words.join(" ");
}

// The register matcher's normalizer. Register names are far shorter than the cap.
const MAX_NAME_LENGTH = 500;
const fold = (text) => text.replace(/[.,;:"()/-]/g, " ").replace(/\s+/g, " ").trim();

// normalizeRegisterName(raw) -> { full, parts }. NFKD with diacritics removed, upper case,
// & -> AND, apostrophes removed; parts from the raw upper-cased text before punctuation is
// folded (the two sides of a "doing business as", the outside and inside of a "formerly known
// as" parenthetical, the client side of an "on behalf of"); then . , ; : " ( ) / - become
// spaces and whitespace collapses. Input is cut to 500 characters after whitespace is
// collapsed. No legal-suffix stripping.
export function normalizeRegisterName(raw) {
  const text = String(raw ?? "")
    .normalize("NFKD").replace(/[̀-ͯ]/g, "")
    .toUpperCase().replace(/&/g, " AND ").replace(/['’]/g, "")
    // Collapse and cap before the part patterns: a long run of spaces made the anchored
    // patterns backtrack quadratically.
    .replace(/\s+/g, " ").trim().slice(0, MAX_NAME_LENGTH);
  const parts = [];
  let m;
  if ((m = text.match(/^(.*?)\s+(?:D\/B\/A|DBA)\s+(.*)$/))) parts.push(m[1], m[2]);
  if ((m = text.match(/^(.*?)\s*\((?:F\/K\/A|FKA|FORMERLY(?: KNOWN AS)?)\s+(.*?)\)\s*$/))) parts.push(m[1], m[2]);
  if ((m = text.match(/\s(?:ON BEHALF OF|O\/B\/O|OBO)\s+(.*)$/))) parts.push(m[1]);
  return { full: fold(text), parts: [...new Set(parts.map(fold).filter(Boolean))] };
}

// Words of a value after its parentheticals are stripped.
export function wordCount(value) {
  let s = String(value ?? "");
  for (let prev = null; prev !== s;) { prev = s; s = s.replace(/\([^()]*\)/g, " "); }
  const t = s.replace(/\s+/g, " ").trim();
  return t ? t.split(" ").length : 0;
}

// A single token with an inner capital and a lower-case letter ("TstScope"), matched as written.
export const isCamel = (token) => /^[A-Za-z][a-z]*[A-Z]/.test(String(token ?? "")) && /[a-z]/.test(String(token ?? ""));

// The value with its parentheticals stripped and its whitespace squashed: the spelling a phrase
// compiles from.
export function phraseOf(value) {
  let s = String(value ?? "");
  for (let prev = null; prev !== s;) { prev = s; s = s.replace(/\([^()]*\)/g, " "); }
  return s.replace(/\s+/g, " ").trim();
}

// --- Identifier kinds ----------------------------------------------------------------------
// The scope of every kind is fixed (used by every lookup). Register names, register ids and
// negative aliases carry their register (or "any" / "title") as scope.
export const SCOPE_OF = Object.freeze({
  ticker: "any", cik: "any", uei: "any", usdot: "any", usdot_name: "any", tax_id: "any", legistar_client: "any",
  legal_name: "any", display_name: "any", alias: "any", term: "any", lda_id: "lda",
});
// Name kinds: looked up by normalizeName (register names by normalizeRegisterName).
export const NAME_KINDS = Object.freeze(["legal_name", "display_name", "alias", "term", "register_name"]);
// The kinds the title pass compiles. usdot_name is a stored identity check of a USDOT number and
// never compiles; nor do ids, negative aliases (they veto) or trap notes (grader text).
export const TITLE_KINDS = Object.freeze(["legal_name", "display_name", "alias", "term", "register_name"]);

// The stored norm of one identifier.
export function idNorm(kind, value) {
  const v = String(value ?? "").trim();
  switch (kind) {
    case "cik": { const d = v.replace(/\D/g, ""); return d ? d.padStart(10, "0").slice(-10) : ""; }
    case "ticker": case "uei": return v.toUpperCase().replace(/\s+/g, "");
    case "usdot": case "lda_id": case "register_id": case "tax_id": return v.replace(/\s+/g, "");
    case "legistar_client": return v.toLowerCase();
    case "register_name": case "negative_alias": case "usdot_name": return normalizeRegisterName(v).full;
    default: return normalizeName(v);
  }
}

// A generic English list: a name that is one of these words never becomes a matcher.
export const STOPWORDS = Object.freeze(["the", "and", "for", "with", "from", "into", "over", "under", "about", "after", "before", "news",
  "group", "company", "companies", "systems", "solutions", "services", "technologies", "technology", "holdings", "international",
  "global", "national", "american", "united", "general", "industries", "partners", "capital", "energy", "health", "labs", "robotics",
  "defense", "security", "logistics", "aviation", "aerospace", "network", "networks", "data", "digital", "power", "motors", "auto",
  "city", "county", "state", "federal", "department", "office", "program", "project", "contract", "award", "report", "review"]);

// Which title-pass class an id row would compile into: "anywhere" (two or more words,
// case-insensitive), "exact" (one camel token or a text_safe token, as written), "context" (any
// other one token of 4+ characters: only next to its own source), or null (never compiled:
// not a title kind, guarded, under 3 characters, or a one-word display or legal name).
export function titleClass(row) {
  if (!row || !TITLE_KINDS.includes(row.kind)) return null;
  const q = row.qualifier || {};
  if (q.guard) return null;
  const phrase = phraseOf(row.value);
  if ([...phrase].length < 3) return null;
  if (wordCount(phrase) >= 2) return "anywhere";
  if (q.text_safe || isCamel(phrase)) return "exact";
  if (row.kind === "display_name" || row.kind === "legal_name") return null;
  return [...phrase].length >= 4 ? "context" : null;
}

// Regex-escaped literal (the same rule as lib.js's private escapeRe).
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// One regex per phrase list, bounded so a phrase never sits inside a longer word. Phrases
// under 3 characters are dropped. exact: matched as written (flag u only), else iu.
export function phraseRegex(phrases, { exact = false } = {}) {
  const list = [...new Set((phrases || []).filter((p) => typeof p === "string" && p.trim().length >= 3).map((p) => p.trim()))];
  if (!list.length) return null;
  list.sort((a, b) => b.length - a.length);
  return new RegExp(`(?<![\\p{L}\\p{N}])(?:${list.map(escapeRe).join("|")})(?![\\p{L}\\p{N}])`, exact ? "u" : "iu");
}
