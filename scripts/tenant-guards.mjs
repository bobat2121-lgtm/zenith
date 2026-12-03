// Guard rails for serving more than one analyst later: stops two kinds of Worker code from growing.
// `npm test` runs it before the unit tests, so it runs before every deploy.
//  1. covered.json imports. A worker/src module that imports covered.json (statically, by re-export,
//     or with import() or require()) is fixed to one coverage list when the Worker is built. Only the
//     files listed under covered_imports may do it.
//  2. Reads of the shared news database (the NEWS binding, news-monitor-db). It holds the sources of
//     every name collected, and no read is filtered to one analyst's own sources yet. Per file, one
//     count must equal the allow-list's entry: uses, every time the name news or NEWS (any case, as a
//     whole word) appears in code. So env.NEWS, { NEWS: db }, env["NEWS"], c.news.prepare, and a
//     variable news handed to a helper (newsRows(news, ...), all(news, ...)) each count once. A file
//     not listed that has a use, or a count that rises or falls, fails. A new use is added to the list
//     on purpose, in a change a reviewer sees; a removed one is struck from it. The name also counts
//     where it is not the binding (an object key news: "News"); such a site is listed like any other.
//  3. 'u1' literals (the universe id every row carries today) are counted, never failed: a map of where
//     the universe is still fixed in code. --map lists them as file:line.
// Comments never count. For 1 and 3 strings count; for 2 they do not (messages and SQL say "news"),
// except a whole string "NEWS". Files named *.generated.js are not scanned: their scripts write them
// from rubric and registry data, whose prose must never fail a deploy, and none of them imports
// covered.json or names the binding. Not seen: a value under another name.
// A helper's own db.prepare on a parameter named db is not counted, nor are later reads of an alias
// (const nm = env.NEWS; nm.prepare); only the places that hand over or take the binding by the name
// news or NEWS are, so a new call that hands it to a helper still fails.
// The allow-list (scripts/tenant-guards.allow.json) is hand-kept and records the sites of 2026-12-03.
// Usage: node scripts/tenant-guards.mjs [--map] [--root=<dir>] [--allow=<file>]
//   --root   the Worker source folder (default worker/src)
//   --allow  the allow-list (default scripts/tenant-guards.allow.json)
//   --map    also list every 'u1' literal as file:line
import { readFileSync, readdirSync, realpathSync } from "node:fs";
import { join, dirname, resolve, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const IDENT = /[A-Za-z0-9_$]/;
const REGEX_AFTER = new Set([..."(,=:[!&|?{};+-*%<>~^"]);
const REGEX_WORDS = new Set(["return", "typeof", "case", "do", "else", "in", "of", "void", "yield", "await", "instanceof", "new", "delete", "throw"]);

// The source with every comment blanked (line breaks kept, so line numbers hold). Strings, template
// literals (with their ${ } code) and regular expression literals are kept as written.
export const stripComments = (src) => strip(src, false);

// The code alone: comments, strings, template text and regular expression literals all blanked (the
// ${ } code inside a template is kept). One string is kept: a whole string that is exactly NEWS, the
// binding's name (env["NEWS"]). Line breaks are kept.
export const stripLiterals = (src) => strip(src, true);

function strip(src, literals) {
  const s = String(src);
  const n = s.length;
  const depth = [0]; // open braces per code level; each ${ } inside a template literal is a level
  let out = "", i = 0, inTemplate = false, last = "", word = "", gap = false;
  const blank = (a, b) => s.slice(a, b).replace(/[^\n]/g, " ");
  const text = (a, b) => (literals ? blank(a, b) : s.slice(a, b));
  const operand = () => { last = "a"; word = ""; gap = false; };
  while (i < n) {
    const c = s[i];
    if (inTemplate) {
      if (c === "\\") { out += text(i, i + 2); i += 2; continue; }
      if (c === "`") { out += c; i++; inTemplate = false; operand(); continue; }
      if (c === "$" && s[i + 1] === "{") { out += "${"; i += 2; inTemplate = false; depth.push(0); last = "{"; word = ""; continue; }
      out += text(i, i + 1); i++;
      continue;
    }
    const d = s[i + 1];
    if (c === "/" && d === "/") { let j = s.indexOf("\n", i); if (j < 0) j = n; out += blank(i, j); i = j; continue; }
    if (c === "/" && d === "*") { let j = s.indexOf("*/", i + 2); j = j < 0 ? n : j + 2; out += blank(i, j); i = j; continue; }
    if (c === "'" || c === '"') {
      let j = i + 1;
      while (j < n && s[j] !== c && s[j] !== "\n") j += s[j] === "\\" ? 2 : 1;
      j = Math.min(j + 1, n);
      out += s.slice(i, j) === `${c}NEWS${c}` ? s.slice(i, j) : text(i, j); i = j; operand();
      continue;
    }
    if (c === "`" && literals && s.startsWith("NEWS`", i + 1)) { out += "`NEWS`"; i += 6; operand(); continue; }
    if (c === "`") { out += c; i++; inTemplate = true; continue; }
    if (c === "/" && (last === "" || REGEX_AFTER.has(last) || REGEX_WORDS.has(word))) {
      let j = i + 1, cls = false;
      while (j < n && s[j] !== "\n" && (cls || s[j] !== "/")) {
        if (s[j] === "\\") j++;
        else if (s[j] === "[") cls = true;
        else if (s[j] === "]") cls = false;
        j++;
      }
      if (s[j] === "/") {
        j++;
        while (j < n && IDENT.test(s[j])) j++;
        out += text(i, j); i = j; operand();
        continue;
      }
      // No closing slash on this line: a division after all.
    }
    if (c === "{") depth[depth.length - 1]++;
    else if (c === "}") {
      if (depth.length > 1 && depth[depth.length - 1] === 0) { depth.pop(); out += c; i++; inTemplate = true; continue; }
      depth[depth.length - 1]--;
    }
    out += c; i++;
    if (IDENT.test(c)) { word = IDENT.test(last) && !gap ? word + c : c; last = c; gap = false; }
    else if (/\s/.test(c)) gap = true;
    else { last = c; word = ""; gap = false; }
  }
  return out;
}

const IMPORT_RE = /\b(?:import|export)\s*(?:[\w$*{}\s,]*?\bfrom\s*)?["'`]([^"'`\n]+)["'`]|\b(?:import|require)\s*\(\s*["'`]([^"'`\n]+)["'`]/g;
const COVERED_SPEC = /(?:^|\/)covered\.json$/;
// The name news in any case, as a whole word, run on stripLiterals' output: env.NEWS, { NEWS: db },
// a variable news handed to a helper, c.news, and the kept string "NEWS" all count.
const NEWS_NAME = /(?<![\w$])news(?![\w$])/gi;
const U1 = /(["'`])u1\1/g;

// One module's counts: { covered, uses, u1: [line, ...] }.
export function scanSource(src) {
  const code = stripComments(src);
  const covered = [...code.matchAll(IMPORT_RE)].filter((m) => COVERED_SPEC.test(m[1] ?? m[2])).length;
  const lineOf = (at) => code.slice(0, at).split("\n").length;
  return {
    covered,
    uses: [...stripLiterals(src).matchAll(NEWS_NAME)].length,
    u1: [...code.matchAll(U1)].map((m) => lineOf(m.index)),
  };
}

// { "<path under root, / separated>": scanSource(...) } for every .js, .mjs and .cjs file under root,
// except generated ones (*.generated.js).
export function scanTree(root) {
  const out = {};
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const p = join(dir, e.name);
      if (e.isDirectory()) { if (e.name !== "node_modules") walk(p); }
      else if (/\.[cm]?js$/.test(e.name) && !/\.generated\.[cm]?js$/.test(e.name)) out[relative(root, p).split(sep).join("/")] = scanSource(readFileSync(p, "utf8"));
    }
  };
  walk(root);
  return out;
}

// The problems (strings) of a scanned tree against the allow-list; [] when it passes.
export function checkTree(files, allow) {
  const problems = [];
  const listed = new Set(allow.covered_imports);
  for (const [f, r] of Object.entries(files)) {
    if (r.covered && !listed.has(f)) {
      problems.push(`${f}: a new import of covered.json. It fixes this module to one coverage list; take the list from a module that already imports it, or add "${f}" to covered_imports on purpose.`);
    }
  }
  for (const f of listed) {
    if (!files[f]?.covered) problems.push(`${f}: listed under covered_imports but imports no covered.json; strike it from the list.`);
  }
  const news = allow.news_binding;
  for (const [f, r] of Object.entries(files)) {
    const want = news[f]?.uses ?? 0;
    const got = `{ "uses": ${r.uses} }`;
    if (r.uses > want) {
      problems.push(want
        ? `${f}: more uses of the name news or NEWS than recorded (${r.uses}, allowed ${want}). A new read of the shared news database, or the binding handed to a helper, is not filtered to one analyst's sources; raise the entry only on purpose.`
        : `${f}: a new use of the shared news database (the name news or NEWS ${r.uses} times). No read is filtered to one analyst's sources yet; add "${f}": ${got} to news_binding only on purpose.`);
    } else if (r.uses < want) {
      problems.push(`${f}: fewer uses of the name news or NEWS than recorded; ${r.uses ? `set its news_binding entry to ${got}` : "strike it from news_binding"}.`);
    }
  }
  for (const f of Object.keys(news)) if (!files[f]) problems.push(`${f}: listed under news_binding but not found; strike it from the list.`);
  return problems;
}

function readAllow(file) {
  const a = JSON.parse(readFileSync(file, "utf8"));
  const counts = (v) => v && Number.isInteger(v.uses) && v.uses > 0;
  if (!Array.isArray(a?.covered_imports) || !a.covered_imports.every((f) => typeof f === "string")) throw new Error("covered_imports must be a list of file names");
  if (!a.news_binding || typeof a.news_binding !== "object" || !Object.values(a.news_binding).every(counts)) {
    throw new Error("news_binding must map file names to { uses } counts above 0");
  }
  return a;
}

export function main(argv = []) {
  const repo = join(dirname(fileURLToPath(import.meta.url)), "..");
  const opt = (k) => argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3);
  const root = resolve(opt("root") ?? join(repo, "worker", "src"));
  const allowFile = resolve(opt("allow") ?? join(repo, "scripts", "tenant-guards.allow.json"));
  let allow, files;
  try {
    allow = readAllow(allowFile);
    files = scanTree(root);
  } catch (e) {
    console.error(`tenant guards: cannot run: ${e.message}`);
    return 2;
  }
  const problems = checkTree(files, allow);
  const u1 = Object.entries(files).filter(([, r]) => r.u1.length);
  const total = u1.reduce((n, [, r]) => n + r.u1.length, 0);
  if (argv.includes("--map")) for (const [f, r] of u1) console.log(`u1 ${f}:${r.u1.join(",")}`);
  const count = (k) => Object.values(files).filter((r) => r[k]).length;
  const summary = `covered.json imports in ${count("covered")} files, the name news or NEWS in ${count("uses")} files, 'u1' literals ${total} in ${u1.length} files (--map lists them)`;
  if (problems.length) {
    for (const p of problems) console.error(`tenant guards: ${p}`);
    console.error(`tenant guards: FAILED (${problems.length}). ${summary}. Allow-list: ${relative(process.cwd(), allowFile) || allowFile}`);
    return 1;
  }
  console.log(`tenant guards: ok. ${summary}`);
  return 0;
}

// Run as a command, also when started through a junction or symlink (import.meta.url is the real path).
const real = (p) => { try { return realpathSync(p); } catch { return resolve(p); } };
if (process.argv[1] && real(process.argv[1]) === real(fileURLToPath(import.meta.url))) process.exitCode = main(process.argv.slice(2));
