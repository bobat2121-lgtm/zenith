// The coverage rubric's version hash and front-matter reader, in one pure module (evaluation
// redesign step 2). No imports and no Node globals: the Worker (packs.js) hashes a stored rubric
// copy with crypto.subtle, and scripts/rubric-hash.mjs (the build, the grader CLI, the tests)
// hashes the same text with node:crypto, so both compute one RUBRIC_VERSION from one input string.
//
//   versionText({ core, companies, peers, matchText }) the exact string the version hashes:
//       LF core, then "\n#<T>\n" + LF sheet for each sheet in the order given (sorted by ticker),
//       then "\n#PEERS\n" + LF peers, then "\n#MATCH\n" + matchText (JSON.stringify(MATCH))
//   versionOfText(text) / versionOfParts(parts)       "r-" + 12 hex of its SHA-256 (async)
//   sortedSheets(companies)                           the sheets in hash order
// Text is read with "\r\n" normalized to "\n" (core, sheets and peers; the MATCH JSON never holds one).

export const lf = (s) => String(s ?? "").replace(/\r\n/g, "\n");

// Where the front-matter text sits in the LF-normalized sheet: { start, end }. A leading ---
// block (optionally inside a ```yaml fence) or a ```yaml fence near the top (core.md section 12).
export function frontMatterSpan(md) {
  const text = lf(md);
  const dashed = /^(?:```ya?ml\n)?---\n([\s\S]*?)\n---/.exec(text);
  const m = dashed || /```ya?ml\n([\s\S]*?)\n```/.exec(text.slice(0, 20000));
  if (!m) return null;
  const start = m.index + m[0].length - 4 - m[1].length;
  return { start, end: start + m[1].length };
}

// The sheet's front-matter text, or null.
export function frontMatter(md) {
  const span = frontMatterSpan(md);
  return span ? lf(md).slice(span.start, span.end) : null;
}

// The sheets in the order the version hashes them: by ticker, as the build reads rubric/companies/.
export function sortedSheets(companies) {
  return Object.keys(companies || {}).sort().map((t) => [t, companies[t]]);
}

// The string the version hashes. `companies` is iterated in its own key order (loadRubric and
// packs.js both build it sorted); `matchText` is JSON.stringify(MATCH).
export function versionText({ core, companies, peers, matchText }) {
  let s = lf(core);
  for (const [t, md] of Object.entries(companies || {})) s += `\n#${t}\n${lf(md)}`;
  return `${s}\n#PEERS\n${lf(peers)}\n#MATCH\n${String(matchText ?? "")}`;
}

// "r-" + 12 hex of the SHA-256 of `text` (UTF-8), through crypto.subtle; "r-none" without a core.
export async function versionOfText(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(text)));
  return "r-" + [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 12);
}
export async function versionOfParts(parts) {
  if (!parts?.core) return "r-none";
  return versionOfText(versionText(parts));
}
