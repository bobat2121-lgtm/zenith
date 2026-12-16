// Bundles rubric/core.md and rubric/companies/<TICKER>.md into the Worker so
// the grader routine can fetch them over the API (GET /v1/rubric[/TICKER]).
// The rubric version is a content hash, so every grade records exactly which
// rubric text produced it. The files are read and hashed by
// scripts/rubric-hash.mjs, which grader/zenith.mjs also uses (replay-claim),
// so the build and the routine's checkout compute one version.
//
// The auxiliary-names rubric (GET /v1/rubric/aux) is bundled as AUX_RUBRIC
// with its own hash, AUX_RUBRIC_VERSION; it is not part of RUBRIC_VERSION, so
// editing it never changes the coverage rubric's version. Without the file
// both are null and the route answers 503.
//
// Phase 2, golden-set replay: INDUSTRY is the live sheets' front-matter
// industry_links per ticker ({T: {id: {core}}}; {} while no sheet declares
// one). A candidate rubric is an overlay in rubric/candidate/ (core.md,
// companies/<T>.md, and BASE.json, written only by --rebase-candidate). With
// an overlay the build adds CANDIDATE_VERSION, CANDIDATE_FLOORS,
// CANDIDATE_INDUSTRY and CANDIDATE_SCOPE (the candidate text itself is not
// bundled: the routine builds it from its checkout); without one they are
// null and every live export is unchanged.
//   --root=<dir>          build from <dir>/rubric into <dir>/worker/src (tests)
//   --strict              exit 1 on any problem below
//   --strict-sheets       for a copy built from rubric-template/: --strict, plus the strict sheet
//                         layout (scripts/sheet-layout.mjs), every rubric file present and no other, both band
//                         tables and the floor table readable, and every covered ticker servable.
//                         Writes no rubric and exits 1 on any problem. Needs --root=<dir>, never a git checkout
//   --empty               a bundle with no rubric: both versions "none", every other export empty. Reads
//                         no file. The Worker then refuses to grade (worker/src/rubric-ready.js). Needs
//                         --root=<dir>, never a git checkout
// A misspelt flag stops the build: any unknown one with --root, and without it one that starts like a flag above.
//   --rebase-candidate    re-apply each overlay sheet's industry_links block
//                         onto the current live sheet and rewrite BASE.json
//                         (--declare=T[,U]=body|front_matter declares an
//                         overlay sheet change outside industry_links;
//                         --core-reapplied: the overlay core.md was redone by
//                         hand on the current live core.md)
//   --promote-candidate   copy the overlay over the live files, delete
//                         rubric/candidate/, rebuild; exit 1 unless the new
//                         RUBRIC_VERSION equals the old CANDIDATE_VERSION
import { readFileSync, existsSync, writeFileSync, statSync, mkdirSync, rmSync, readdirSync, realpathSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkOwnerMarks, ownerSectionsEqual } from "./owner-marks.mjs";
import { industryOf } from "../worker/src/industry-links.js";
import { loadRubric, readOverlay, versionOf, frontMatter, frontMatterSpan, sheetTerms, sheetTicker, sha256, CANDIDATE_DIR } from "./rubric-hash.mjs";
import { checkSheet } from "./sheet-layout.mjs";
import { TICKER_RE } from "../worker/src/ticker.js";
import { parseFloors } from "../worker/src/floors.js";

const argv = process.argv.slice(2);
const rootArg = argv.find((a) => a.startsWith("--root="));
const FLAGS = new Set(["--strict", "--strict-sheets", "--empty", "--rebase-candidate", "--promote-candidate", "--core-reapplied"]);
for (const a of argv) {
  if (FLAGS.has(a) || /^--(root|declare)=/.test(a)) continue;
  // A misspelt --strict-sheets would build unchecked, and "--root <dir>" would build this checkout.
  if (rootArg || /^--(strict|empty|root)/.test(a)) fail(`unknown argument ${a} (flags: ${[...FLAGS].join(", ")}, --root=<dir>, --declare=<T>=<kind>)`);
}
const root = rootArg ? resolve(rootArg.slice(7)) : join(dirname(fileURLToPath(import.meta.url)), "..");
const strictSheets = argv.includes("--strict-sheets");
const strict = argv.includes("--strict") || strictSheets;
const rubricDir = join(root, "rubric");
const candidateDir = join(rubricDir, CANDIDATE_DIR);
const basePath = join(candidateDir, "BASE.json");
const lf = (s) => String(s ?? "").replace(/\r\n/g, "\n");
const DECLARED = ["body", "front_matter"];

// --- industry_links helpers -----------------------------------------------------
// The industry_links block of a sheet's front matter as character offsets in
// the LF-normalized sheet: the key line and its indented list, without
// trailing blank lines. null when the sheet has none.
function industryRange(md) {
  const text = lf(md);
  const span = frontMatterSpan(text);
  if (!span) return null;
  const lines = text.slice(span.start, span.end).split("\n");
  const starts = [];
  let off = span.start;
  for (const l of lines) { starts.push(off); off += l.length + 1; }
  const at = lines.findIndex((l) => l.startsWith("industry_links:"));
  if (at < 0) return null;
  let last = at;
  for (let i = at + 1; i < lines.length; i++) {
    if (/^\S/.test(lines[i])) break;
    if (lines[i].trim()) last = i;
  }
  return { start: starts[at], end: starts[last] + lines[last].length, fmEnd: span.end };
}
const industryBlock = (md) => { const r = industryRange(md); return r ? lf(md).slice(r.start, r.end) : ""; };
// The sheet without its industry_links block (LF).
function stripIndustry(md) {
  const text = lf(md);
  const r = industryRange(text);
  if (!r) return text;
  return r.end < r.fmEnd ? text.slice(0, r.start) + text.slice(r.end + 1) : text.slice(0, r.start - 1) + text.slice(r.end);
}
// The sheet with `block` as its industry_links block, at the end of its front matter.
function withIndustry(md, block) {
  const text = stripIndustry(md);
  if (!block) return text;
  const span = frontMatterSpan(text);
  return text.slice(0, span.end) + "\n" + block + text.slice(span.end);
}
// INDUSTRY for a set of sheets: industryOf (worker/src/industry-links.js), shared with the Worker.

// --- BASE.json ---------------------------------------------------------------------
// The sha256 (LF-normalized) of every live input to the hash.
function liveShas(live) {
  const out = { "core.md": sha256(live.core), "peers.md": sha256(live.peers), "key-accounts.json": sha256(live.keyAccountsText) };
  for (const [t, md] of Object.entries(live.companies)) out[`companies/${t}.md`] = sha256(md);
  return out;
}
function readBase() {
  if (!existsSync(basePath)) return null;
  try { return JSON.parse(readFileSync(basePath, "utf8")); } catch { return { invalid: true }; }
}
function writeBase(live, declared) {
  const body = {
    note: "Generated by scripts/build-rubric.mjs --rebase-candidate; never edit by hand. live: sha256 of every live rubric input when the overlay was cut.",
    live: liveShas(live),
    declared: Object.fromEntries(Object.entries(declared).sort()),
  };
  writeFileSync(basePath, JSON.stringify(body, null, 2) + "\n");
}

// How an overlay sheet differs from its live sheet: none | industry | front_matter | body.
function sheetChange(liveMd, candMd) {
  const a = stripIndustry(liveMd), b = stripIndustry(candMd);
  if (a === b) return industryBlock(liveMd) === industryBlock(candMd) ? "none" : "industry";
  const sa = frontMatterSpan(a), sb = frontMatterSpan(b);
  if (sa && sb && a.slice(0, sa.start) === b.slice(0, sb.start) && a.slice(sa.end) === b.slice(sb.end)) return "front_matter";
  return "body";
}

// The overlay's checks, version and scope. Returns null without an overlay.
function candidate(live) {
  const o = readOverlay(root);
  if (!o) return null;
  const problems = [];
  for (const p of o.other) problems.push(`rubric/${CANDIDATE_DIR}/${p} is not core.md or companies/<TICKER>.md`);
  const base = readBase();
  if (!base) problems.push(`rubric/${CANDIDATE_DIR}/BASE.json is missing: run node scripts/build-rubric.mjs --rebase-candidate`);
  else if (base.invalid || !base.live) problems.push(`rubric/${CANDIDATE_DIR}/BASE.json is not valid: run --rebase-candidate`);
  else {
    const now = liveShas(live);
    for (const k of [...new Set([...Object.keys(base.live), ...Object.keys(now)])].sort()) {
      if (base.live[k] !== now[k]) problems.push(`live rubric/${k} changed after the overlay was cut (BASE.json): run --rebase-candidate in this PR`);
    }
  }
  const declared = base?.declared || {};
  for (const [t, v] of Object.entries(declared)) if (!DECLARED.includes(v)) problems.push(`BASE.json declared ${t}: "${v}" must be ${DECLARED.join(" or ")}`);
  const changed = { sheets: [], front: [] };
  for (const [t, md] of Object.entries(o.companies)) {
    const liveMd = live.companies[t];
    if (liveMd == null) { problems.push(`rubric/${CANDIDATE_DIR}/companies/${t}.md has no live sheet`); continue; }
    const kind = sheetChange(liveMd, md);
    if (kind === "body" && declared[t] !== "body") problems.push(`${t}: the overlay sheet differs from the live sheet outside industry_links; declare it with --rebase-candidate --declare=${t}=body`);
    if (kind === "front_matter" && !declared[t]) problems.push(`${t}: the overlay sheet's front matter differs outside industry_links; declare it with --rebase-candidate --declare=${t}=front_matter`);
    for (const p of ownerSectionsEqual(liveMd, md, frontMatter)) problems.push(`${t}: ${p}`);
    if (kind === "body" || kind === "industry" || declared[t] === "body") changed.sheets.push(t);
    else if (kind === "front_matter") changed.front.push(t);
  }
  const set = loadRubric(root, { overlay: true });
  const industry = industryOf(set.companies);
  problems.push(...industry.problems.map((p) => `candidate ${p}`));
  const coreChanged = o.core != null && lf(o.core) !== lf(live.core);
  const scope = coreChanged ? { scope: "full", tickers: [] }
    : changed.sheets.length ? { scope: "sheets", tickers: changed.sheets.sort() }
    : { scope: "guards", tickers: changed.front.sort() };
  return { version: versionOf(set), floors: parseFloors(set.core), industry: industry.map, scope, problems };
}

// --- the own-name list (ROUTE_NAMED) -------------------------------------------------
// rubric/own-names.json, bundled as OWN_NAMES (its "_about" and "never" notes
// stay out of the bundle). Checks (warnings; --strict fails on any): every
// covered ticker has a names entry; a phrase is at least 3 characters; no
// phrase equals (case-insensitively) a never.programs entry or a key account of
// its own ticker; a never.generic word appears only with case "exact" plus a
// context or not_after; a context names a context_sets key.
function checkOwnNames(list, tickers, match) {
  const problems = [];
  const lower = (s) => String(s).toLowerCase();
  const names = list?.names && typeof list.names === "object" ? list.names : {};
  const sets = list?.context_sets && typeof list.context_sets === "object" ? list.context_sets : {};
  const programs = new Set((list?.never?.programs || []).map(lower));
  const generic = new Set((list?.never?.generic || []).map(lower));
  for (const t of tickers) if (!Array.isArray(names[t]) || !names[t].length) problems.push(`${t}: no names entry`);
  for (const [t, entries] of Object.entries(names)) {
    const accounts = new Set((match?.[t]?.accounts || []).map(lower));
    for (const n of Array.isArray(entries) ? entries : []) {
      const p = typeof n?.phrase === "string" ? n.phrase.trim() : "";
      if (p.length < 3) { problems.push(`${t}: phrase "${p}" is shorter than 3 characters`); continue; }
      if (n.case !== "i" && n.case !== "exact") problems.push(`${t}: "${p}" case must be "i" or "exact"`);
      if (programs.has(lower(p))) problems.push(`${t}: "${p}" is a program name (never.programs)`);
      if (accounts.has(lower(p))) problems.push(`${t}: "${p}" is a key account of ${t}`);
      if (generic.has(lower(p)) && !(n.case === "exact" && (n.context || (Array.isArray(n.not_after) && n.not_after.length)))) {
        problems.push(`${t}: "${p}" is a generic word: only with case "exact" plus context or not_after`);
      }
      if (n.context != null && !Array.isArray(sets[n.context])) problems.push(`${t}: "${p}" context ${n.context} is not a context_sets key`);
    }
  }
  return problems;
}
function readOwnNames(tickers, match) {
  const path = join(rubricDir, "own-names.json");
  if (!existsSync(path)) return { value: null, problems: [] };
  let list;
  try { list = JSON.parse(readFileSync(path, "utf8")); } catch (e) { return { value: null, problems: [`rubric/own-names.json is not valid JSON (${e.message})`] }; }
  const value = { near_default: Number(list.near_default) || 60, context_sets: list.context_sets || {}, names: list.names || {}, traps: list.traps || {} };
  return { value, problems: checkOwnNames(list, tickers, match) };
}

// --- --strict-sheets and --empty (a copy built from rubric-template/) -------------------
// Names /v1/rubric/<T> serves as something else, or that the CLI saves beside core.md.
const RESERVED = { AUX: "/v1/rubric/aux is the auxiliary rubric", PEERS: "/v1/rubric/peers is the peer notes", CORE: "its saved sheet would overwrite core.md where file names ignore case" };
// Everything a copy's rubric/ folder may hold.
const COPY_FILES = ["core.md", "auxiliary.md", "peers.md", "peers.json", "key-accounts.json", "own-names.json", "companies"];
const tryJson = (file) => { try { return { value: JSON.parse(readFileSync(file, "utf8")) }; } catch (e) { return { error: e.message }; } };

// What --strict-sheets adds to --strict, as "<file>: <reason>" lines. Reads the files itself, before
// the build does, so a file the build would skip or crash on is named.
async function sheetProblems() {
  const out = [];
  // The build takes the first of several auxiliary names and reads an overlay in candidate/, so a
  // stray file could ship unchecked. Only the files checked below may be there.
  for (const f of existsSync(rubricDir) ? readdirSync(rubricDir).sort() : []) {
    if (!COPY_FILES.includes(f)) out.push(`rubric/${f}: not a file of a copy's rubric (${COPY_FILES.join(", ")}); take it out`);
  }
  const JSONS = { "peers.json": Array.isArray, "key-accounts.json": (v) => v && typeof v === "object" && !Array.isArray(v),
    "own-names.json": (v) => v && typeof v === "object" && !Array.isArray(v) };
  const text = {};
  for (const f of ["core.md", "auxiliary.md", "peers.md", ...Object.keys(JSONS)]) {
    const path = join(rubricDir, f);
    if (!existsSync(path)) { out.push(`rubric/${f}: missing`); continue; }
    text[f] = readFileSync(path, "utf8");
    if (JSONS[f]) {
      const { value, error } = tryJson(path);
      if (error) out.push(`rubric/${f}: not valid JSON (${error})`);
      else if (!JSONS[f](value)) out.push(`rubric/${f}: not the expected shape (${f === "peers.json" ? "a list" : "an object"})`);
    } else if (!text[f].trim()) out.push(`rubric/${f}: empty`);
    else if (text[f].includes("{{")) out.push(`rubric/${f}: a template place is left unfilled ({{)`);
  }

  // score-bands.js imports this script's own bundle. A copy built from a clean tree has none yet: start
  // it with the empty one, so a build that stops here leaves a Worker that refuses to grade. Never from
  // another tree: that would replace the root's own bundle and still leave this one missing.
  if (!existsSync(OWN_BUNDLE)) {
    const tree = join(dirname(fileURLToPath(import.meta.url)), "..");
    if (realpathSync.native(tree) !== realpathSync.native(root)) fail(`--strict-sheets needs a built rubric beside its own script: run node scripts/build-rubric.mjs in ${resolve(tree)} first, or run the script of the --root tree`);
    writeFileSync(BUNDLE, bundleText(EMPTY));
  }
  // The band tables: score-bands.js reads them fail-soft at run time, so a broken one shows here only.
  const { parseBands } = await import("../worker/src/score-bands.js");
  for (const f of ["core.md", "auxiliary.md"]) {
    if (text[f]) try { parseBands(text[f]); } catch (e) { out.push(`rubric/${f}: ${e.message}`); }
  }
  if (text["core.md"]) {
    const core = lf(text["core.md"]);
    const floors = parseFloors(core);
    const at = core.search(/^## 6\./m);
    const rows = at < 0 ? [] : core.slice(at + 1).split(/^## /m)[0].split("\n").map((l) => /^\|\s*`([^`]+)`\s*\|/.exec(l)?.[1]).filter(Boolean);
    if (!Object.keys(floors).length) out.push("rubric/core.md: no floor table in section 6");
    for (const id of rows) if (!Object.hasOwn(floors, id)) out.push(`rubric/core.md: floor row "${id}" in section 6 does not parse`);
  }

  const coveredPath = join(root, "worker", "src", "covered.json");
  const tickers = existsSync(coveredPath) ? tryJson(coveredPath).value?.tickers || [] : [];
  if (!tickers.length) out.push("worker/src/covered.json: no covered tickers");
  for (const t of tickers) {
    if (!TICKER_RE.test(t)) out.push(`worker/src/covered.json: ${t} is not a ticker (capital letters, digits and dots, at most 10)`);
    else if (/^[0-9]/.test(t)) out.push(`worker/src/covered.json: ${t} starts with a digit, and the feed and the pages drop such a ticker without an error, so its news would never show`);
    if (RESERVED[t]) out.push(`worker/src/covered.json: ${t} cannot be a covered ticker: ${RESERVED[t]}`);
  }
  const list = /The covered universe \(core\.md section 1\): (.*)$/m.exec(lf(text["auxiliary.md"] ?? ""));
  const listed = list ? list[1].split(" · ").map((p) => p.trim().split(" ")[0]) : [];
  for (const t of tickers) if (text["auxiliary.md"] && !listed.includes(t)) out.push(`rubric/auxiliary.md: ${t} is not in the covered list`);

  const dir = join(rubricDir, "companies");
  const files = existsSync(dir) ? readdirSync(dir).sort() : [];
  for (const f of files) {
    const t = sheetTicker(f);
    if (!t) { out.push(`rubric/companies/${f}: the name is not <TICKER>.md (capital letters, digits and dots), so the sheet would be skipped`); continue; }
    if (!tickers.includes(t)) out.push(`rubric/companies/${f}: ${t} is not a covered ticker`);
    for (const p of checkSheet(readFileSync(join(dir, f), "utf8"), t)) out.push(`rubric/companies/${f}: ${p}`);
  }
  for (const t of tickers) if (!files.includes(`${t}.md`)) out.push(`rubric/companies/${t}.md: missing, and ${t} is covered`);
  return out;
}

// The generated module, one JSON value per export.
const bundleText = (b) => `// GENERATED by scripts/build-rubric.mjs — do not edit by hand.
${["RUBRIC_VERSION", "CORE", "COMPANIES", "PEERS", "MATCH", "COVERED_NAMES", "OWN_NAMES", "AUX_RUBRIC_VERSION", "AUX_RUBRIC", "INDUSTRY",
    "CANDIDATE_VERSION", "CANDIDATE_FLOORS", "CANDIDATE_INDUSTRY", "CANDIDATE_SCOPE"].map((k) => `export const ${k} = ${JSON.stringify(b[k])};\n`).join("")}`;
const BUNDLE = join(root, "worker", "src", "rubric.generated.js");
const OWN_BUNDLE = join(dirname(fileURLToPath(import.meta.url)), "..", "worker", "src", "rubric.generated.js");
// No rubric: what the build writes when every file is missing, with both versions "none".
const EMPTY = { RUBRIC_VERSION: "none", CORE: "", COMPANIES: {}, PEERS: "", MATCH: {}, COVERED_NAMES: {}, OWN_NAMES: null, AUX_RUBRIC_VERSION: "none",
  AUX_RUBRIC: null, INDUSTRY: {}, CANDIDATE_VERSION: null, CANDIDATE_FLOORS: null, CANDIDATE_INDUSTRY: null, CANDIDATE_SCOPE: null };

// --- the build ------------------------------------------------------------------------
function build() {
  const live = loadRubric(root);
  const { core, companies, peers, keyAccounts, tickers } = live;
  const missing = tickers.filter((t) => !companies[t]);
  // core.md section 12: required sheet front matter. Sheets put it in a leading
  // --- block or a ```yaml fence near the top; materiality may be a USD base
  // (operating names) or a holdings/NAV base (treasury and fund names).
  const REQUIRED = [
    ["base", /^(base_usd|base):/m],
    ["materiality lines", /^\s*(\w*tiny\w*|lines_usd):/m],   // e.g. tiny_usd, or unit-based lines (AUR trucks)
    ["thesis_drivers", /^thesis_drivers:/m],
    ["open_items", /^open_items:/m],
  ];
  const incomplete = [];
  for (const [t, md] of Object.entries(companies)) {
    const fm = frontMatter(md);
    const lacking = fm ? REQUIRED.filter(([, re]) => !re.test(fm)).map(([name]) => name) : ["front matter"];
    if (lacking.length) incomplete.push(`${t} (${lacking.join(", ")})`);
  }
  if (incomplete.length) console.log(`WARNING sheets missing front matter fields: ${incomplete.join("; ")}`);
  // owner_marks (core 12.1; scripts/owner-marks.mjs): every entry names a
  // "## <line> (owner:YYYY-MM-DD)" heading in its sheet, and every such heading
  // has an entry. A failure blocks --strict, like the checks above.
  const badMarks = [];
  for (const [t, md] of Object.entries(companies)) {
    for (const p of checkOwnerMarks(md, frontMatter(md) || "")) badMarks.push(`${t}: ${p}`);
  }
  for (const b of badMarks) console.log(`WARNING owner_marks ${b}`);
  const extra = Object.keys(companies).filter((t) => !tickers.includes(t));
  // industry_links (phase 2): malformed entries block --strict.
  const industry = industryOf(companies);
  for (const p of industry.problems) console.log(`WARNING industry_links ${p}`);

  // Title-match lists for counterparty ingest (rubric-hash.mjs buildMatch): each
  // sheet's unconditional, case-insensitive `terms` plus its key accounts from
  // rubric/key-accounts.json.
  const MATCH = live.MATCH;
  // The covered names (plans/round5-expansion-approve-queue.md, A2 and C3): per
  // ticker, the sheet's front-matter `name:` (or, on a sheet without one, its
  // first `terms` entry) plus its `company_names` in rubric/key-accounts.json.
  // Never the rest of MATCH.terms: product and unit names there (Carbyne,
  // Upgrade Energy) must stay expansion candidates. Not part of RUBRIC_VERSION:
  // it changes no grade.
  const unquote = (x) => x.trim().replace(/\s+#.*$/, "").replace(/^["']|["']$/g, "").trim();
  const COVERED_NAMES = {};
  for (const t of tickers) {
    if (!companies[t]) continue;
    const nameLine = /^name:[ \t]*(.+)$/m.exec(frontMatter(companies[t]) || "");
    const primary = nameLine ? unquote(nameLine[1]) : sheetTerms(companies[t])[0];
    COVERED_NAMES[t] = [...new Set([primary, ...(keyAccounts.company_names?.[t] || [])].filter((x) => typeof x === "string" && x.trim()))];
  }
  // ROUTE_NAMED: the own-name list (rubric/own-names.json), the names that mean
  // each covered company itself (worker/src/own-names.js). Not part of
  // RUBRIC_VERSION: it changes no grade. Without the file OWN_NAMES is null.
  const ownNames = readOwnNames(tickers, MATCH);
  for (const p of ownNames.problems) console.log(`WARNING own-names ${p}`);
  const noTerms = Object.entries(MATCH).filter(([, v]) => !v.terms.length).map(([t]) => t);
  if (noTerms.length) console.log(`WARNING sheets with no parseable terms: ${noTerms.join(", ")}`);

  const version = versionOf(live);

  // The auxiliary rubric: rubric/aux.md in the spec, but Git for Windows cannot
  // add a file named aux.<ext> (AUX is a reserved device name), so the first of
  // these names that is a regular file is used.
  const AUX_FILES = ["aux-rubric.md", "auxiliary.md", "aux.md"];
  const isFile = (p) => { try { return statSync(p).isFile(); } catch { return false; } };
  const auxFound = AUX_FILES.filter((f) => isFile(join(rubricDir, f)));
  const auxFile = auxFound[0] || null;
  const aux = auxFile ? readFileSync(join(rubricDir, auxFile), "utf8") : null;
  const auxVersion = aux ? "a-" + createHash("sha256").update(aux).digest("hex").slice(0, 12) : null;

  // The catalog sync (npm run sync:covered) lands before a rubric that names new
  // covered tickers: a sheet, a peers.json reads_through ticker or an auxiliary
  // covered-list ticker that covered.json lacks means the sync has not landed.
  // The Worker rejects an aux grade naming such a ticker (reads_through or
  // covered_ticker), and MATCH, RUBRIC_VERSION and the relations bundle change
  // once the tickers join, so --strict refuses the build; the plain build (npm
  // test) only warns.
  const uncovered = [];
  if (extra.length) uncovered.push(`sheets ${extra.join(", ")}`);
  const peersJson = join(rubricDir, "peers.json");
  if (isFile(peersJson)) {
    let peerList = null;
    try { peerList = JSON.parse(readFileSync(peersJson, "utf8")); } catch { uncovered.push("rubric/peers.json is not valid JSON"); }
    const reads = new Set();
    for (const p of Array.isArray(peerList) ? peerList : []) {
      for (const r of Array.isArray(p?.reads_through) ? p.reads_through : []) if (typeof r?.ticker === "string" && !tickers.includes(r.ticker)) reads.add(r.ticker);
    }
    if (reads.size) uncovered.push(`peers.json reads_through ${[...reads].sort().join(", ")}`);
  }
  const auxCovered = aux ? /The covered universe \(core\.md section 1\): (.*)$/m.exec(lf(aux)) : null;
  if (auxCovered) {
    const listed = auxCovered[1].split(" · ").map((part) => part.trim().split(" ")[0]).filter((t) => !tickers.includes(t));
    if (listed.length) uncovered.push(`rubric/${auxFile} covered list ${listed.join(", ")}`);
  }
  if (uncovered.length) console.log(`WARNING tickers covered.json lacks (run npm run sync:covered first; --strict fails): ${uncovered.join("; ")}`);

  const cand = candidate(live);
  for (const p of cand?.problems || []) console.log(`WARNING candidate ${p}`);

  const failed = !core || missing.length || incomplete.length || badMarks.length || industry.problems.length || uncovered.length || (cand?.problems.length || 0)
    || ownNames.problems.length;
  if (strictSheets && failed) console.log("ERROR no rubric written: see the WARNING lines");
  else writeFileSync(BUNDLE, bundleText({
    RUBRIC_VERSION: version, CORE: core, COMPANIES: companies, PEERS: peers, MATCH, COVERED_NAMES, OWN_NAMES: ownNames.value,
    AUX_RUBRIC_VERSION: auxVersion, AUX_RUBRIC: aux, INDUSTRY: industry.map,
    CANDIDATE_VERSION: cand ? cand.version : null, CANDIDATE_FLOORS: cand ? cand.floors : null,
    CANDIDATE_INDUSTRY: cand ? cand.industry : null, CANDIDATE_SCOPE: cand ? cand.scope : null,
  }));
  console.log(`rubric ${version}: core ${core.length} chars, ${Object.keys(companies).length} company sheets, peers ${peers.length} chars`);
  console.log(aux ? `aux rubric ${auxVersion}: rubric/${auxFile} ${aux.length} chars` : `aux rubric: none (no rubric/${AUX_FILES.join(" or rubric/")}); GET /v1/rubric/aux answers 503`);
  if (cand) console.log(`candidate ${cand.version}: scope ${cand.scope.scope}${cand.scope.tickers.length ? ` (${cand.scope.tickers.join(", ")})` : ""}`);
  if (auxFound.length > 1) console.log(`WARNING several auxiliary rubrics (${auxFound.join(", ")}); using rubric/${auxFile}`);
  if (missing.length) console.log(`WARNING missing sheets: ${missing.join(", ")}`);
  if (extra.length) console.log(`WARNING sheets for non-covered tickers: ${extra.join(", ")}`);
  console.log(ownNames.value ? `own names: ${Object.keys(ownNames.value.names || {}).length} tickers` : "own names: none (no rubric/own-names.json)");
  return { version, candidateVersion: cand?.version ?? null, failed: Boolean(failed), live };
}

function fail(msg) { console.log(`ERROR ${msg}`); process.exit(1); }

// --rebase-candidate: the overlay re-cut on the current live rubric.
function rebase() {
  if (!existsSync(candidateDir)) fail(`no rubric/${CANDIDATE_DIR}/ to rebase`);
  const live = loadRubric(root);
  const o = readOverlay(root);
  const base = readBase();
  const declared = { ...(base?.declared || {}) };
  for (const a of argv.filter((x) => x.startsWith("--declare="))) {
    const [tickersText, kind] = a.slice(10).split("=");
    if (!DECLARED.includes(kind)) fail(`--declare=${tickersText}=${kind}: the kind must be ${DECLARED.join(" or ")}`);
    for (const t of tickersText.split(",").filter(Boolean)) declared[t.toUpperCase()] = kind;
  }
  const was = base?.live || null;
  const now = liveShas(live);
  if (o.core != null && was && was["core.md"] !== now["core.md"] && !argv.includes("--core-reapplied")) {
    fail(`the live core.md changed after the overlay was cut, and an overlay core.md is never merged automatically: re-apply the candidate's core edits by hand onto the current rubric/core.md in rubric/${CANDIDATE_DIR}/core.md, then rerun with --rebase-candidate --core-reapplied`);
  }
  for (const [t, md] of Object.entries(o.companies)) {
    const liveMd = live.companies[t];
    if (liveMd == null) fail(`rubric/${CANDIDATE_DIR}/companies/${t}.md has no live sheet`);
    if (!was || was[`companies/${t}.md`] === now[`companies/${t}.md`]) continue;
    if (declared[t]) fail(`${t}: the live sheet changed and the overlay declares a ${declared[t]} change; re-apply it by hand on the current live sheet, then rerun`);
    writeFileSync(join(candidateDir, "companies", `${t}.md`), withIndustry(liveMd, industryBlock(md)));
  }
  writeBase(live, declared);
  console.log(`rebased rubric/${CANDIDATE_DIR}/ on the live rubric (BASE.json rewritten)`);
}

// --promote-candidate (PR-C5 only): the overlay becomes the live rubric.
function promote() {
  if (!existsSync(candidateDir)) fail(`no rubric/${CANDIDATE_DIR}/ to promote`);
  const live = loadRubric(root);
  const base = readBase();
  if (!base?.live) fail(`rubric/${CANDIDATE_DIR}/BASE.json is missing or invalid`);
  const now = liveShas(live);
  for (const k of [...new Set([...Object.keys(base.live), ...Object.keys(now)])]) {
    if (base.live[k] !== now[k]) fail(`live rubric/${k} changed after the overlay was cut: run --rebase-candidate first`);
  }
  const o = readOverlay(root);
  if (o.other.length) fail(`rubric/${CANDIDATE_DIR}/ holds files that cannot be promoted: ${o.other.join(", ")}`);
  const expected = versionOf(loadRubric(root, { overlay: true }));
  if (o.core != null) writeFileSync(join(rubricDir, "core.md"), o.core);
  mkdirSync(join(rubricDir, "companies"), { recursive: true });
  for (const [t, md] of Object.entries(o.companies)) writeFileSync(join(rubricDir, "companies", `${t}.md`), md);
  rmSync(candidateDir, { recursive: true, force: true });
  return expected;
}

// A copy's flags never touch the repo's own bundle: they need a --root, and not a git checkout.
if (strictSheets || argv.includes("--empty")) {
  const flag = argv.includes("--empty") ? "--empty" : "--strict-sheets";
  if (!rootArg) fail(`${flag} needs --root=<dir>: it builds a copy, never this checkout`);
  if (existsSync(join(root, ".git"))) fail(`${flag} refuses a --root that is a git checkout`);
  if (argv.some((a) => a.startsWith("--rebase-candidate") || a.startsWith("--promote-candidate"))) fail(`${flag} builds a copy; it takes no candidate flag`);
  if (strictSheets && argv.includes("--empty")) fail("--empty builds no rubric and --strict-sheets checks one: pass one of them");
}
if (argv.includes("--empty")) {
  writeFileSync(BUNDLE, bundleText(EMPTY));
  console.log("rubric none: an empty bundle; the Worker refuses to grade until a rubric is built");
  process.exit(0);
}
if (strictSheets) {
  const problems = await sheetProblems();
  for (const p of problems) console.log(`ERROR ${p}`);
  if (problems.length) fail(`${problems.length} problem(s); no rubric written`);
}

let expected = null;
if (argv.includes("--promote-candidate")) expected = promote();
else if (argv.includes("--rebase-candidate")) rebase();
const result = build();
if (expected != null && result.version !== expected) fail(`promoted RUBRIC_VERSION ${result.version} is not the candidate's ${expected}`);
if (expected != null) console.log(`promoted: RUBRIC_VERSION ${result.version} equals the old CANDIDATE_VERSION`);
if (strict && result.failed) process.exit(1);
