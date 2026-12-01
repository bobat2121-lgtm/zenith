#!/usr/bin/env node
// The phase 4 wrong-entity sample of the entity tags (item_entities): prints the read-only SQL that
// pulls the population, and draws the seeded sample from a pulled file. The pulled file and the
// sample hold titles and tags of live rows: they are private, so --in is read from and --out is
// written to outside this repo only, and nothing here is pasted into the repo.
//
//   node scripts/entity-sample.mjs --print-sql [--days 30] [--universe u1] [--now <ISO time>]
//     prints the population SELECTs (coverage and aux subject and mention tags of the window with
//     their rows) and the negative alias and trap note list; every one read-only, with a LIMIT
//   node scripts/entity-sample.mjs --in <pulled file> --out <dir outside the repo> [--seed <n>] [--date YYYY-MM-DD]
//     draws strata S2-S5 (S1, the planted traps, goes through the admin tag_probe op instead) and
//     writes entity-sample-<date>.json under --out: the seed, the units, and per entity its 20 most
//     frequent matched phrases. Prints counts only.
//
// The pulled file: { coverage, aux, traps }, each the rows of its statement (an array of rows, or
// wrangler's --json output for it). Units are (row, entity) tags with role subject or mention; a row
// is drawn once, its first stratum wins.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, resolve, relative, isAbsolute, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { normalizeName, phraseOf } from "../worker/src/entity-names.js";

const HERE = dirname(fileURLToPath(import.meta.url));
export const QUOTA = Object.freeze({ total: 80, S2: 15, S3: 10, S5: 30, S4min: 25, perMethod: 3 });
export const S4_METHODS = Object.freeze(["source", "own_lane", "grade", "cik"]);
const UNIVERSE_RE = /^u[0-9]{1,6}$/;

// The population SELECTs (no bind: wrangler's --command takes literal SQL; the values are checked).
export function sampleSql({ days = 30, universe = "u1", now = Date.now() } = {}) {
  if (!Number.isInteger(days) || days < 1 || days > 90) throw new Error("days must be 1-90");
  if (!UNIVERSE_RE.test(universe)) throw new Error("bad universe");
  const since = new Date(now - days * 86_400_000).toISOString();
  return {
    coverage: `SELECT ie.pipeline, ie.item_id, ie.entity_key, ie.role, ie.method, ie.matched, i.source_key, i.title, i.url, i.nm_first_seen,
  substr(i.excerpt, 1, 600) AS excerpt, NULL AS grader_entity
FROM item_entities ie JOIN items i ON i.id = ie.item_id
WHERE ie.pipeline = 'coverage' AND ie.role IN ('subject','mention') AND i.nm_first_seen >= '${since}' AND i.universe_id = '${universe}' LIMIT 6000`,
    aux: `SELECT ie.pipeline, ie.item_id, ie.entity_key, ie.role, ie.method, ie.matched, i.source_key, i.title, i.url, i.nm_first_seen,
  substr(i.excerpt, 1, 600) AS excerpt, g.entity AS grader_entity
FROM item_entities ie JOIN aux_items i ON i.id = ie.item_id LEFT JOIN aux_grades g ON g.id = i.grade_id
WHERE ie.pipeline = 'aux' AND ie.role IN ('subject','mention') AND i.nm_first_seen >= '${since}' AND i.universe_id = '${universe}' LIMIT 6000`,
    traps: `SELECT kind, scope, entity_key, value FROM entity_ids WHERE kind IN ('negative_alias','trap_note') AND retired_at IS NULL LIMIT 2000`,
  };
}

// A seeded generator (mulberry32) and a seeded shuffle.
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const shuffle = (list, rand) => {
  const out = [...list];
  for (let k = out.length - 1; k > 0; k--) { const j = Math.floor(rand() * (k + 1)); [out[k], out[j]] = [out[j], out[k]]; }
  return out;
};
const rowsOf = (v) => (Array.isArray(v) && v.length && Array.isArray(v[0]?.results) ? v.flatMap((x) => x.results) : Array.isArray(v) ? v : []);
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const rowKey = (u) => `${u.pipeline}|${u.item_id}`;

// The register sources (aux-sources.json register or group_routed): their tags join S2.
function registerKeys(aux) {
  return new Set(Object.entries(aux?.sources || {}).filter(([, s]) => s?.register === true || s?.group_routed === true).map(([k]) => k));
}

// draw(pulled, { seed, aux }) -> { seed, counts, units, top_matched }
export function draw(pulled, { seed = 1, aux = null } = {}) {
  const rand = rng(seed);
  const units = [...rowsOf(pulled.coverage), ...rowsOf(pulled.aux)].filter((u) => u.role === "subject" || u.role === "mention");
  const traps = rowsOf(pulled.traps);
  const trapPhrases = [...new Set(traps.flatMap((t) => String(t.value ?? "").split("|")).map(phraseOf).filter((p) => p.length >= 3))];
  const trapRe = trapPhrases.length ? new RegExp(`(?<![\\p{L}\\p{N}])(?:${trapPhrases.map(escapeRe).join("|")})(?![\\p{L}\\p{N}])`, "iu") : null;
  const trapEntities = new Set(traps.filter((t) => t.kind === "negative_alias").map((t) => t.entity_key));
  const registers = registerKeys(aux);
  const subjectsOf = new Map();
  for (const u of units) if (u.role === "subject") subjectsOf.set(rowKey(u), (subjectsOf.get(rowKey(u)) || 0) + 1);
  const used = new Set();
  const take = (pool, n, stratum) => {
    const out = [];
    for (const u of shuffle(pool, rand)) {
      if (out.length >= n) break;
      if (used.has(rowKey(u))) continue;
      used.add(rowKey(u));
      out.push({ stratum, ...u });
    }
    return out;
  };
  const S2 = take(units.filter((u) => (trapRe && trapRe.test(String(u.title ?? ""))) || registers.has(u.source_key)
    || (trapEntities.has(u.entity_key) && (u.method === "name" || u.method === "register_name"))), QUOTA.S2, "S2");
  const disagrees = (u) => {
    if (u.pipeline !== "aux" || !u.grader_entity) return false;
    const g = normalizeName(u.grader_entity);
    const m = String(u.matched ?? "").replace(/^[a-z_]+:/, "").toLowerCase();
    return g && !g.includes(m) && !m.includes(g) && !g.replace(/ /g, "").includes(String(u.entity_key).toLowerCase());
  };
  const S3 = take(units.filter((u) => disagrees(u) || (subjectsOf.get(rowKey(u)) || 0) >= 2), QUOTA.S3, "S3");
  const S5 = take(units.filter((u) => u.method === "name" || u.method === "register_name"), QUOTA.S5, "S5");
  // S4: the rest, at least 3 of each listed method when present, then proportional to method share.
  const restN = Math.max(QUOTA.S4min, QUOTA.total - S2.length - S3.length - S5.length);
  const S4 = [];
  for (const m of S4_METHODS) S4.push(...take(units.filter((u) => u.method === m), QUOTA.perMethod, "S4"));
  const byMethod = new Map();
  for (const u of units) if (!used.has(rowKey(u))) byMethod.set(u.method, [...(byMethod.get(u.method) || []), u]);
  const left = [...byMethod.values()].reduce((k, l) => k + l.length, 0);
  for (const [, pool] of [...byMethod].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (S4.length >= restN) break;
    S4.push(...take(pool, Math.min(restN - S4.length, Math.max(1, Math.round((restN * pool.length) / Math.max(1, left)))), "S4"));
  }
  const top = {};
  const counts = new Map();
  for (const u of units) if (u.matched) { const k = `${u.entity_key}\u001f${u.matched}`; counts.set(k, (counts.get(k) || 0) + 1); }
  for (const [k, n] of counts) { const [e, m] = k.split("\u001f"); (top[e] ??= []).push([m, n]); }
  for (const e of Object.keys(top)) top[e] = top[e].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, 20);
  const all = [...S2, ...S3, ...S5, ...S4];
  return { seed, population: units.length, counts: { S2: S2.length, S3: S3.length, S4: S4.length, S5: S5.length, total: all.length }, units: all, top_matched: top };
}

// --- CLI ------------------------------------------------------------------------------------------------------
function parseArgs(argv) {
  const o = { days: 30, universe: "u1" };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i], next = () => argv[++i];
    if (a === "--print-sql") o.printSql = true; else if (a === "--in") o.in = next(); else if (a === "--out") o.out = next();
    else if (a === "--seed") o.seed = Number(next()); else if (a === "--date") o.date = next(); else if (a === "--days") o.days = Number(next());
    else if (a === "--universe") o.universe = next(); else if (a === "--now") o.now = Date.parse(next());
    else return { error: `unknown argument ${a}` };
  }
  return o;
}
const inside = (top, p) => {
  const norm = (x) => (process.platform === "win32" ? resolve(x).toLowerCase() : resolve(x));
  const rel = relative(norm(top), norm(p));
  // A real parent step is a first segment of exactly "..": "..sample" is a folder inside the repo.
  return rel === "" || (rel.split(/[\\/]/)[0] !== ".." && !isAbsolute(rel));
};

// main(argv, io) -> exit code. io (tests): { exec, readFileSync, writeFileSync, mkdirSync, log, err }.
export async function main(argv, io = {}) {
  const log = io.log || ((s) => console.log(s)), err = io.err || ((s) => console.error(s));
  const exec = io.exec || ((cmd, args, opts) => execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], ...opts }));
  const o = parseArgs(argv);
  if (o.error) { err(o.error); return 2; }
  if (o.printSql) {
    let sql;
    try { sql = sampleSql({ days: o.days, universe: o.universe, now: Number.isFinite(o.now) ? o.now : Date.now() }); } catch (e) { err(e.message); return 2; }
    for (const [k, s] of Object.entries(sql)) log(`-- ${k}\n${s.replace(/\s*\n\s*/g, " ")};`);
    return 0;
  }
  if (!o.in || !o.out) { err("usage: entity-sample.mjs --print-sql [--days 30] | --in <pulled file> --out <dir outside the repo> [--seed <n>] [--date YYYY-MM-DD]"); return 2; }
  let top;
  try { top = exec("git", ["rev-parse", "--show-toplevel"], { cwd: HERE }).trim(); } catch { err("cannot find this repo's top level"); return 2; }
  if (inside(top, o.out)) { err("--out must be outside the repo (the sample is private)"); return 2; }
  if (inside(top, o.in)) { err("--in must be outside the repo (the pulled file is private)"); return 2; }
  const seed = Number.isInteger(o.seed) && o.seed > 0 ? o.seed : Math.floor(Math.random() * 2 ** 31) + 1;
  const date = /^\d{4}-\d{2}-\d{2}$/.test(o.date ?? "") ? o.date : new Date().toISOString().slice(0, 10);
  const fs = { readFileSync: io.readFileSync || readFileSync, writeFileSync: io.writeFileSync || writeFileSync, mkdirSync: io.mkdirSync || mkdirSync };
  let pulled, aux = null;
  try { pulled = JSON.parse(fs.readFileSync(o.in, "utf8")); } catch { err("--in is not a JSON file"); return 2; }
  try { aux = JSON.parse(fs.readFileSync(join(top, "worker", "src", "aux-sources.json"), "utf8")); } catch { aux = null; }
  const sample = draw(pulled, { seed, aux });
  const file = join(o.out, `entity-sample-${date}.json`);
  fs.mkdirSync(o.out, { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ date, ...sample }, null, 1));
  log(`sample written: seed ${seed}, population ${sample.population}, ${JSON.stringify(sample.counts)}`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
