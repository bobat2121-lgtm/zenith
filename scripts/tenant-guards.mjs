// Guard rails for serving more than one analyst later: stops two kinds of Worker code from growing.
// `npm test` runs it before the unit tests, so it runs before every deploy.
//  1. covered.json imports. A worker/src module that imports covered.json (statically, by re-export,
//     or with import() or require()) is fixed to one coverage list when the Worker is built. Only the
//     files listed under covered_imports may do it.
//  2. Reads of the shared news database (the NEWS binding, news-monitor-db). It holds the sources of
//     every name collected, and no read is filtered to one analyst's own sources yet. Per file, two
//     counts must equal the allow-list's entry: refs (the binding taken from an object: env.NEWS,
//     env?.NEWS, env["NEWS"], or NEWS destructured) and reads (.prepare, .batch, .exec, .dump or
//     .withSession on the binding or on a value named news). A file not listed that has either, or a
//     count that rises or falls, fails. A new read is added to the list on purpose, in a change a
//     reviewer sees; a removed one is struck from it.
//  3. 'u1' literals (the universe id every row carries today) are counted, never failed: a map of where
//     the universe is still fixed in code. --map lists them as file:line.
// Comments never count; strings do. Not seen: a read through a helper's parameter with another name
// (db.prepare in a function handed the binding); its caller is counted where it takes the binding.
// The allow-list (scripts/tenant-guards.allow.json) is hand-kept and records the sites of 2026-12-03.
// Usage: node scripts/tenant-guards.mjs [--map] [--root=<dir>] [--allow=<file>]
//   --root   the Worker source folder (default worker/src)
//   --allow  the allow-list (default scripts/tenant-guards.allow.json)
//   --map    also list every 'u1' literal as file:line
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname, resolve, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const IDENT = /[A-Za-z0-9_$]/;
const REGEX_AFTER = new Set([..."(,=:[!&|?{};+-*%<>~^"]);
const REGEX_WORDS = new Set(["return", "typeof", "case", "do", "else", "in", "of", "void", "yield", "await", "instanceof", "new", "delete", "throw"]);

// The source with every comment blanked (line breaks kept, so line numbers hold). Strings, template
// literals (with their ${ } code) and regular expression literals are kept as written.
export function stripComments(src) {
  const s = String(src);
  const n = s.length;
  const depth = [0]; // open braces per code level; each ${ } inside a template literal is a level
  let out = "", i = 0, inTemplate = false, last = "", word = "", gap = false;
  const blank = (a, b) => s.slice(a, b).replace(/[^\n]/g, " ");
  const operand = () => { last = "a"; word = ""; gap = false; };
  while (i < n) {
    const c = s[i];
    if (inTemplate) {
      if (c === "\\") { out += s.slice(i, i + 2); i += 2; continue; }
      if (c === "`") { out += c; i++; inTemplate = false; operand(); continue; }
      if (c === "$" && s[i + 1] === "{") { out += "${"; i += 2; inTemplate = false; depth.push(0); last = "{"; word = ""; continue; }
      out += c; i++;
      continue;
    }
    const d = s[i + 1];
    if (c === "/" && d === "/") { let j = s.indexOf("\n", i); if (j < 0) j = n; out += blank(i, j); i = j; continue; }
    if (c === "/" && d === "*") { let j = s.indexOf("*/", i + 2); j = j < 0 ? n : j + 2; out += blank(i, j); i = j; continue; }
    if (c === "'" || c === '"') {
      let j = i + 1;
      while (j < n && s[j] !== c && s[j] !== "\n") j += s[j] === "\\" ? 2 : 1;
      j = Math.min(j + 1, n);
      out += s.slice(i, j); i = j; operand();
      continue;
    }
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
        out += s.slice(i, j); i = j; operand();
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
const NEWS_REF = /(?:\?\.|\.)\s*NEWS\b|\[\s*(["'`])NEWS\1\s*\]|\{[^{}]*(?<![\w$.'"`])NEWS\s*(?=[,}:=])[^{}]*\}\s*(?:=(?!=)|\))/g;
const NEWS_READ = /\bnews\s*(?:\?\.|\.)\s*(?:prepare|batch|exec|dump|withSession)\s*\(/gi;
const U1 = /(["'`])u1\1/g;

// One module's counts: { covered, refs, reads, u1: [line, ...] }.
export function scanSource(src) {
  const code = stripComments(src);
  const covered = [...code.matchAll(IMPORT_RE)].filter((m) => COVERED_SPEC.test(m[1] ?? m[2])).length;
  const lineOf = (at) => code.slice(0, at).split("\n").length;
  return {
    covered,
    refs: [...code.matchAll(NEWS_REF)].length,
    reads: [...code.matchAll(NEWS_READ)].length,
    u1: [...code.matchAll(U1)].map((m) => lineOf(m.index)),
  };
}

// { "<path under root, / separated>": scanSource(...) } for every .js, .mjs and .cjs file under root.
export function scanTree(root) {
  const out = {};
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const p = join(dir, e.name);
      if (e.isDirectory()) { if (e.name !== "node_modules") walk(p); }
      else if (/\.[cm]?js$/.test(e.name)) out[relative(root, p).split(sep).join("/")] = scanSource(readFileSync(p, "utf8"));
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
    const want = news[f];
    const got = `{ "refs": ${r.refs}, "reads": ${r.reads} }`;
    if (!want) {
      if (r.refs || r.reads) problems.push(`${f}: a new read of the shared news database (NEWS binding ${got}). No read is filtered to one analyst's sources yet; add "${f}": ${got} to news_binding only on purpose.`);
    } else if (r.refs > want.refs || r.reads > want.reads) {
      problems.push(`${f}: more NEWS binding use than recorded (${got}, allowed refs ${want.refs}, reads ${want.reads}). A new read is not filtered to one analyst's sources; raise the entry only on purpose.`);
    } else if (r.refs !== want.refs || r.reads !== want.reads) {
      problems.push(`${f}: less NEWS binding use than recorded; set its news_binding entry to ${got}${r.refs || r.reads ? "" : " or strike it"}.`);
    }
  }
  for (const f of Object.keys(news)) if (!files[f]) problems.push(`${f}: listed under news_binding but not found; strike it from the list.`);
  return problems;
}

function readAllow(file) {
  const a = JSON.parse(readFileSync(file, "utf8"));
  const counts = (v) => v && Number.isInteger(v.refs) && Number.isInteger(v.reads) && v.refs >= 0 && v.reads >= 0;
  if (!Array.isArray(a?.covered_imports) || !a.covered_imports.every((f) => typeof f === "string")) throw new Error("covered_imports must be a list of file names");
  if (!a.news_binding || typeof a.news_binding !== "object" || !Object.values(a.news_binding).every(counts)) {
    throw new Error("news_binding must map file names to { refs, reads } counts");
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
  const summary = `covered.json imports in ${count("covered")} files, NEWS binding in ${Object.values(files).filter((r) => r.refs || r.reads).length} files, 'u1' literals ${total} in ${u1.length} files (--map lists them)`;
  if (problems.length) {
    for (const p of problems) console.error(`tenant guards: ${p}`);
    console.error(`tenant guards: FAILED (${problems.length}). ${summary}. Allow-list: ${relative(process.cwd(), allowFile) || allowFile}`);
    return 1;
  }
  console.log(`tenant guards: ok. ${summary}`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
