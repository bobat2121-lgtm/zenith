// The coverage rubric's inputs and its content hash, in one place (phase 2,
// golden-set replay). scripts/build-rubric.mjs, grader/zenith.mjs (replay-claim)
// and the tests all import it, so the Worker bundle, the build and the
// routine's checkout compute one RUBRIC_VERSION. Node, plus the pure worker/src/rubric-text.js
// and worker/src/ticker.js.
//
//   loadRubric(root)                    the live files under <root>/rubric
//   loadRubric(root, { overlay: true }) the live files with each file found in
//                                       <root>/rubric/candidate/ (core.md,
//                                       companies/<T>.md) put in their place,
//                                       and MATCH rebuilt from the merged sheets
//   versionOf(set)                      "r-" + 12 hex of the hash
//   versionOfParts(parts)               the same hash of a stored copy's parts
//                                       ({ core, companies, peers, matchText }),
//                                       as the grader CLI verifies a sealed copy
//
// The hash reads text with "\r\n" normalized to "\n", which is byte-identical
// for the LF files in the repo and gives a Windows checkout the same version.
// The hashed string and the front-matter reader live in worker/src/rubric-text.js
// (no imports), so the Worker hashes a stored copy the same way (packs.js).
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { lf, frontMatter, frontMatterSpan, versionText } from "../worker/src/rubric-text.js";
import { TICKER_RE } from "../worker/src/ticker.js";

export { frontMatter, frontMatterSpan };
export const CANDIDATE_DIR = "candidate";
// The ticker of a sheet's file name ("TS.B.md" -> "TS.B"), or null when it is not a sheet's name.
export const sheetTicker = (file) => (file.endsWith(".md") && TICKER_RE.test(file.slice(0, -3)) ? file.slice(0, -3) : null);
const read = (p) => (existsSync(p) ? readFileSync(p, "utf8") : "");

// Title-match lists for counterparty ingest: each sheet's unconditional,
// case-insensitive `terms` (entries marked case: sensitive or carrying a
// requires rule are left out).
export function sheetTerms(md) {
  const fm = frontMatter(md) || "";
  const m = /^terms:[ \t]*(.*)$/m.exec(fm);
  if (!m) return [];
  const unq = (x) => x.trim().replace(/^["']|["']$/g, "").trim();
  if (m[1].trim().startsWith("[")) {
    const body = m[1].trim().replace(/^\[|\]$/g, "");
    return (body.match(/\s*(?:"[^"]*"|'[^']*'|[^,]+)/g) || []).map(unq).filter(Boolean);
  }
  const out = [];
  for (const line of fm.slice(m.index + m[0].length).split("\n").slice(1)) {
    if (!/^\s+-\s/.test(line)) break;
    const item = line.replace(/^\s+-\s+/, "");
    if (item.startsWith("{")) {
      if (/case:\s*sensitive|requires/.test(item)) continue;
      const t = /term:\s*("[^"]*"|'[^']*'|[^,}]+)/.exec(item);
      if (t) out.push(unq(t[1]));
    } else out.push(unq(item));
  }
  return out;
}

// MATCH: per covered ticker with a sheet, its terms plus its key-account
// company_names, and its key-account terms.
export function buildMatch(companies, keyAccounts, tickers) {
  const MATCH = {};
  for (const t of tickers || []) {
    if (!companies[t]) continue;
    MATCH[t] = {
      terms: [...new Set([...sheetTerms(companies[t]), ...(keyAccounts.company_names?.[t] || [])].filter((x) => x.length >= 3))],
      accounts: [...new Set((keyAccounts[t] || []).flatMap((a) => a.terms).filter((x) => x.length >= 3))],
    };
  }
  return MATCH;
}

// The live rubric files under <root>/rubric, as build-rubric.mjs reads them.
function readLive(root) {
  const rubricDir = join(root, "rubric");
  const companiesDir = join(rubricDir, "companies");
  const companies = {};
  if (existsSync(companiesDir)) {
    // Sorted by ticker, as the Worker sorts a stored copy, never by file name: "TS.B.md" sorts
    // before "TS.md", but the ticker "TS" before "TS.B", and the order is part of the hash.
    for (const t of readdirSync(companiesDir).map(sheetTicker).filter(Boolean).sort()) {
      companies[t] = readFileSync(join(companiesDir, `${t}.md`), "utf8");
    }
  }
  const keyAccountsText = read(join(rubricDir, "key-accounts.json"));
  return {
    core: read(join(rubricDir, "core.md")),
    companies,
    peers: read(join(rubricDir, "peers.md")),
    keyAccountsText,
    keyAccounts: keyAccountsText ? JSON.parse(keyAccountsText) : {},
  };
}

// The overlay files in <root>/rubric/candidate/: { core, companies, other }.
// `other` lists every file there that is not BASE.json, core.md or
// companies/<TICKER>.md (build-rubric.mjs --strict refuses them).
export function readOverlay(root) {
  const dir = join(root, "rubric", CANDIDATE_DIR);
  if (!existsSync(dir)) return null;
  const out = { core: null, companies: {}, other: [] };
  const walk = (rel) => {
    for (const e of readdirSync(join(dir, rel), { withFileTypes: true })) {
      const p = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(p);
      else if (p === "BASE.json") continue;
      else if (p === "core.md") out.core = readFileSync(join(dir, p), "utf8");
      else if (p.startsWith("companies/") && sheetTicker(p.slice(10))) out.companies[sheetTicker(p.slice(10))] = readFileSync(join(dir, p), "utf8");
      else out.other.push(p);
    }
  };
  walk("");
  return out;
}

// One rubric set: { core, companies, peers, keyAccounts, keyAccountsText, tickers, MATCH }.
export function loadRubric(root, { overlay = false } = {}) {
  const live = readLive(root);
  const coveredPath = join(root, "worker", "src", "covered.json");
  const tickers = existsSync(coveredPath) ? JSON.parse(readFileSync(coveredPath, "utf8")).tickers || [] : [];
  const set = { ...live, tickers };
  if (overlay) {
    const o = readOverlay(root);
    if (o) {
      if (o.core != null) set.core = o.core;
      const merged = { ...live.companies, ...o.companies };
      set.companies = Object.fromEntries(Object.keys(merged).sort().map((t) => [t, merged[t]]));
    }
  }
  set.MATCH = buildMatch(set.companies, set.keyAccounts, tickers);
  return set;
}

// The hash of build-rubric.mjs (core, then each sheet, then peers, then MATCH),
// on LF-normalized text.
export function versionOf({ core, companies, peers, MATCH }) {
  return versionOfParts({ core, companies, peers, matchText: JSON.stringify(MATCH) });
}
export function versionOfParts({ core, companies, peers, matchText }) {
  if (!core) return "r-none";
  return "r-" + createHash("sha256").update(versionText({ core, companies, peers, matchText })).digest("hex").slice(0, 12);
}

export const sha256 = (text) => createHash("sha256").update(lf(text)).digest("hex");
