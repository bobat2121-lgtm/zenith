#!/usr/bin/env node
// The phase 4 registry loader's builder: reads the public rubric and catalog files of this repo and
// the private register tables of a news-monitor checkout, and writes one bundle that
// POST /v1/admin/registry loads (worker/src/registry-admin.js). The bundle is private: --out and
// --token-file must be outside this repo, and nothing it prints is pasted into the repo.
//
//   node scripts/registry-bundle.mjs --nm <news-monitor tree> --out <path outside the repo>
//     [--universe u1] [--root <public tree, default this repo>] [--corpus <titles file>]
//     [--post <base url> --token-file <file outside the repo> (--dry-run | --apply)]
//
// Refuses (exit 2, before reading anything else) when --out or --token-file is inside this repo,
// when the --nm tree has uncommitted changes, when a hand-written register trap is missing from
// the generated trap list, or when any name normalizes to a person-name hash. --post sends a dry
// run first and prints its diff counts; --apply then sends the sync of the same version. The
// token is never printed.
import { readFileSync, existsSync, readdirSync, writeFileSync, mkdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { join, resolve, relative, isAbsolute, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { frontMatter, sheetTerms } from "./rubric-hash.mjs";
import { relationsVersion } from "./build-relations.mjs";
import { hookJsonImports } from "./json-import-hook.mjs";
import { normalizeName, normalizeRegisterName, idNorm, wordCount, phraseOf, titleClass, phraseRegex, SCOPE_OF } from "../worker/src/entity-names.js";

// Worker modules that import a catalog JSON file load under plain Node through the hook.
hookJsonImports();
const { frontList } = await import("../worker/src/entity-check.js");
const { bundleVersion, canon, validateBundle, EDGE_KINDS, ID_KINDS } = await import("../worker/src/registry-admin.js");

const HERE = dirname(fileURLToPath(import.meta.url));
// A copy of entity-check.js's module-private guard keys (test/registry-bundle.test.js keeps them equal).
export const GUARD_KEYS = ["requires_context", "require_any", "guard", "needs"];
// Entities that are a watch list, not a party (besides "<x>_rel" partner-mention searches and the
// Federal Register feeds). Register catalogs that arrive later are picked up by key at the next sync.
export const FEED_ENTITIES = ["fpds", "wargov_contracts", "safetyact_awards", "legistar_fanout", "txdmv_av", "cadmv_av", "fmcsa", "oira", "govinfo_crpt", "lda", "ftc_hsr",
  "fpds_civil_drones", "ted_eu_awards", "flightbrief_contracts"]; // contract awards kept by their words, any seller (Dec 2026)
// Entities whose name holds a feed word but that are parties (none today).
export const NOT_FEED = [];
export const FEED_WORDS = /partner mentions|federal register|contracts|awards|records|review|reports|authorizations/i;
export const REGISTER_FIELDS = new Set(["name", "ticker", "affects", "ids_by_kind"]);
const DIRECTIONS = ["-", "+", "±"];
const EXCHANGE_RE = /(?:^|\(|\s)(?:ex-)?(?:NYSE(?: American)?|NASDAQ|Nasdaq|OTCQB|OTCQX|TSXV?|ASX|Cboe|LSE|HKEX|TSE)\s*:\s*([A-Z][A-Z0-9.]{0,9})\b/;
const BARE_TICKER_RE = /\(([A-Z]{2,6})\)\s*$/;

export class Refusal extends Error {}
const sha = (s) => createHash("sha256").update(s).digest("hex");
const lf = (s) => String(s ?? "").replace(/\r\n?/g, "\n");
const slug = (name) => normalizeName(name).replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 60);
const unquote = (x) => String(x).trim().replace(/\s+#.*$/, "").replace(/^["']|["']$/g, "").trim();

// --- Inputs -----------------------------------------------------------------------------------------
export function readPublic(root) {
  const read = (...p) => readFileSync(join(root, ...p), "utf8");
  const dir = join(root, "rubric", "companies");
  const companies = {};
  for (const f of readdirSync(dir).filter((f) => /^[A-Z]+\.md$/.test(f)).sort()) companies[f.slice(0, -3)] = read("rubric", "companies", f);
  const texts = {
    "rubric/peers.json": read("rubric", "peers.json"), "rubric/key-accounts.json": read("rubric", "key-accounts.json"),
    "registry/rivals.json": read("registry", "rivals.json"), "worker/src/covered.json": read("worker", "src", "covered.json"),
    "worker/src/aux-sources.json": read("worker", "src", "aux-sources.json"),
  };
  for (const [t, md] of Object.entries(companies)) texts[`rubric/companies/${t}.md`] = md;
  return {
    companies, texts,
    peers: JSON.parse(texts["rubric/peers.json"]), keyAccounts: JSON.parse(texts["rubric/key-accounts.json"]),
    rivals: JSON.parse(texts["registry/rivals.json"]), covered: JSON.parse(texts["worker/src/covered.json"]),
    aux: JSON.parse(texts["worker/src/aux-sources.json"]),
  };
}

const NM_FILES = ["src/register-ids.js", "src/register-traps.generated.js", "src/gov-channel-sources.js", "src/register-sources.js",
  "src/legistar-clients.js", "src/register-ids-extra.js"];
const NM_REQUIRED = new Set(["src/register-ids.js", "src/register-traps.generated.js"]);
export async function readNm(nm) {
  const out = { files: [], texts: {} };
  const mods = {};
  for (const f of NM_FILES) {
    const p = join(nm, f);
    if (!existsSync(p)) {
      if (NM_REQUIRED.has(f)) throw new Refusal(`news-monitor tree has no ${f}`);
      continue;
    }
    out.files.push(f);
    out.texts[f] = lf(readFileSync(p, "utf8"));
    mods[f] = await import(pathToFileURL(resolve(p)).href);
  }
  const ids = mods["src/register-ids.js"], extra = mods["src/register-ids-extra.js"] || {};
  out.REGISTER_ENTITIES = { ...(ids.REGISTER_ENTITIES || {}) };
  for (const [k, v] of Object.entries(extra.REGISTER_IDS_EXTRA || {})) {
    const base = out.REGISTER_ENTITIES[k] || {};
    out.REGISTER_ENTITIES[k] = { ...base, ...v, ids_by_kind: { ...(base.ids_by_kind || {}), ...(v.ids_by_kind || {}) } };
  }
  out.REGISTERS = [...new Set([...(ids.REGISTERS || []), ...(extra.REGISTERS || [])])];
  out.EXTRA_TRAPS = ids.EXTRA_TRAPS || [];
  out.PERSON_NAME_HASHES = ids.PERSON_NAME_HASHES || [];
  out.REGISTER_TRAPS = mods["src/register-traps.generated.js"].REGISTER_TRAPS || [];
  out.GOV_CHANNEL_SOURCES = mods["src/gov-channel-sources.js"]?.GOV_CHANNEL_SOURCES || [];
  out.FMCSA_WATCH = mods["src/register-sources.js"]?.FMCSA_WATCH || {};
  out.TXDMV_RIVALS = mods["src/register-sources.js"]?.TXDMV_RIVALS || [];
  out.LEGISTAR_CLIENTS = mods["src/legistar-clients.js"]?.LEGISTAR_CLIENTS || [];
  return out;
}

// --- Sheet front matter ----------------------------------------------------------------------------------
export function sheetFacts(md) {
  const fm = frontMatter(md) || "";
  const line = (k) => { const m = new RegExp(`^${k}:[ \\t]*(.+)$`, "m").exec(fm); return m ? m[1] : null; };
  const name = line("name") ? unquote(line("name")) : null;
  let cik = null;
  const c = line("cik");
  if (c && /^\D*(\d{1,10})\D*$/.test(unquote(c))) cik = unquote(c).replace(/\D/g, "");
  for (const k of ["filer", "filer_type"]) {
    if (cik) break;
    const m = /\bCIK\s*(\d{4,10})\b/.exec(line(k) || "");
    if (m) cik = m[1];
  }
  return { fm, name, cik: cik ? cik.padStart(10, "0") : null, terms: sheetTerms(md) };
}
const termOf = (e) => (typeof e === "string" ? e : e && typeof e.term === "string" ? e.term : null);
const splitAlts = (t) => String(t).split("|").flatMap((p) => p.split(" / ")).map(phraseOf).filter(Boolean);
// Phrases a sheet guards: aliases with a context guard, a rule or a case flag; aliases_need_context;
// the terms of match_traps and traps (split on | and " / ").
export function guardPhrases(fm) {
  const out = new Set();
  for (const a of frontList(fm, "aliases")) {
    if (a && typeof a === "object" && typeof a.term === "string"
      && ([...GUARD_KEYS, "rule"].some((k) => a[k] != null && a[k] !== "") || a.case != null || a.case_sensitive != null)) for (const p of splitAlts(a.term)) out.add(normalizeName(p));
  }
  for (const k of ["aliases_need_context", "match_traps", "traps"]) for (const e of frontList(fm, k)) { const t = termOf(e); if (t) for (const p of splitAlts(t)) out.add(normalizeName(p)); }
  out.delete("");
  return out;
}

// Phase 5 (wide net): the entity keys of tag_affects sources (a covered.json counterparty entry or an
// aux-sources.json entry with tag_affects: true), keyed on the flag. pub: readPublic().
export function tagFeedEntities(pub) {
  const aux = pub?.aux?.sources || {}, cps = pub?.covered?.counterparty || {};
  const out = new Set();
  for (const [key, cp] of Object.entries(cps)) if (cp?.tag_affects === true) out.add(aux[key]?.entity ?? key);
  for (const s of Object.values(aux)) if (s?.tag_affects === true && s.entity) out.add(s.entity);
  return out;
}

// --- The builder ---------------------------------------------------------------------------------------------
// pub: readPublic(); nm: readNm(). -> { bundle, report }.
export async function buildBundle({ pub, nm, universe = "u1", nmHead = null }) {
  if (!/^u[0-9]{1,6}$/.test(universe)) throw new Refusal("--universe must be u<n>");
  const U = universe;
  const tickers = pub.covered.tickers || [];
  const covered = new Set(tickers);
  const entities = new Map(), members = new Map(), ids = new Map(), edges = new Map();
  const report = { merges: [], traps: { negative: 0, notes: 0, excluded: [] }, guards: {}, warnings: [], text_safe: [] };
  const warn = (w) => report.warnings.push(w);
  const usedTickers = new Map();
  const addEntity = (key, f) => {
    if (entities.has(key)) return entities.get(key);
    let ticker = f.ticker ?? null;
    if (ticker && usedTickers.has(ticker)) { warn(`ticker of ${key} already on ${usedTickers.get(ticker)}; left out`); ticker = null; }
    if (ticker) usedTickers.set(ticker, key);
    const e = { key, kind: f.kind, name: f.name, status: f.status, ticker, parent_key: null, same_as: null, origin: f.origin };
    entities.set(key, e);
    return e;
  };
  const addMember = (key, role, input) => members.set(`${U}|${key}|${role}`, { universe_id: U, entity_key: key, role, origin: `seed:${U}:${input}` });
  const addId = (kind, value, key, { scope = SCOPE_OF[kind], lens = "shared", qualifier = {}, input }) => {
    const v = String(value ?? "").trim();
    const norm = idNorm(kind, v);
    if (!v || !norm || !entities.has(key)) return null;
    const pk = [kind, scope, norm, key, lens].join("|");
    const cur = ids.get(pk);
    if (cur) {
      if (cur.value !== v) cur.qualifier.spellings = [...new Set([...(cur.qualifier.spellings || [cur.value]), v])].sort();
      for (const [k, x] of Object.entries(qualifier)) if (cur.qualifier[k] == null) cur.qualifier[k] = x;
      return cur;
    }
    const row = { kind, scope, norm, entity_key: key, lens, value: v, qualifier: { ...qualifier }, origin: `seed:${lens === "shared" ? "shared" : U}:${input}` };
    ids.set(pk, row);
    return row;
  };
  const addEdge = (from, kind, to, { direction = null, evidence = [], input }) => {
    if (from === to) return;
    if (!entities.has(from) || !entities.has(to)) { warn(`edge ${from} ${kind} ${to}: an end is not an entity`); return; }
    const k = EDGE_KINDS.includes(kind) ? kind : "relationship";
    const pk = `${U}|${from}|${k}|${to}`;
    const cur = edges.get(pk);
    if (cur) { cur.evidence.push(...evidence); return; }
    edges.set(pk, { universe_id: U, from_key: from, kind: k, to_key: to, direction, evidence: [...evidence], origin: `seed:${U}:${input}` });
  };
  const tickerOf = (name) => (EXCHANGE_RE.exec(name)?.[1] ?? BARE_TICKER_RE.exec(name)?.[1] ?? null);
  const auxSources = pub.aux.sources || {};
  // Phase 5 (wide net): the entities of tag_affects sources (keyed on the catalog flag, never on a key
  // name) are feeds: a drain of third-party articles about many companies, not a party. Rule 9 gives them
  // no counterparty edges.
  const tagFeeds = tagFeedEntities(pub);
  const kindOf = (key, name, status) => {
    if (FEED_ENTITIES.includes(key) || tagFeeds.has(key) || (/_rel$/.test(key) && /partner mentions\s*$/i.test(name)) || /^federal register$/i.test(String(name).trim())) return "feed";
    if (/^legistar_/.test(key)) return "agency";
    if (status === "program") return "program";
    if (key.startsWith("media_")) return "media";
    return "company";
  };

  // Rule 1: covered entities.
  const sheets = {};
  for (const t of tickers) {
    const md = pub.companies[t];
    const facts = md ? sheetFacts(md) : { fm: "", name: null, cik: null, terms: [] };
    sheets[t] = facts;
    addEntity(t, { kind: "company", name: facts.name || facts.terms[0] || t, status: "public", ticker: t, origin: "seed:shared:sheets" });
    addMember(t, "covered", "sheets");
    addId("ticker", t, t, { input: "sheets" });
    if (facts.name) addId("legal_name", facts.name, t, { qualifier: { from: "sheet" }, input: "sheets" });
    else if (facts.terms[0]) addId("display_name", facts.terms[0], t, { qualifier: { from: "terms" }, input: "sheets" });
    if (facts.cik) addId("cik", facts.cik, t, { input: "sheets" });
    for (const term of facts.terms) addId("term", term, t, { lens: U, input: "sheets" });
    for (const a of frontList(facts.fm, "aliases")) {
      const term = termOf(a);
      if (term) addId("alias", phraseOf(term), t, { lens: U, input: "sheets" });
    }
    for (const n of pub.keyAccounts.company_names?.[t] || []) addId("alias", n, t, { lens: U, qualifier: { from: "company_names" }, input: "key-accounts" });
  }
  // Rule 2: guards on the sheet's own term and alias rows.
  for (const t of tickers) {
    const g = guardPhrases(sheets[t].fm);
    let n = 0;
    for (const r of ids.values()) if (r.entity_key === t && (r.kind === "term" || r.kind === "alias") && g.has(normalizeName(r.value))) { r.qualifier.guard = true; n++; }
    report.guards[t] = n;
  }

  // Rule 5: peers, aux entities and register groups.
  const peerKeys = new Set();
  for (const p of Array.isArray(pub.peers) ? pub.peers : []) {
    if (typeof p?.key !== "string" || !p.key || peerKeys.has(p.key)) continue;
    peerKeys.add(p.key);
    const name = typeof p.name === "string" && p.name.trim() ? p.name.trim() : p.key;
    const kind = kindOf(p.key, name, p.status);
    addEntity(p.key, { kind, name, status: ["public", "private", "subsidiary", "public-pending", "program"].includes(p.status) ? p.status : "unknown",
      ticker: kind === "feed" ? null : tickerOf(name), origin: "seed:shared:peers" });
    addMember(p.key, "aux", "peers");
    if (kind === "company" || kind === "program") addId("display_name", phraseOf(name), p.key, { qualifier: { from: "peers" }, input: "peers" });
  }
  const byEntity = new Map();
  for (const key of Object.keys(auxSources).sort()) {
    const e = auxSources[key];
    if (!byEntity.has(e.entity) || key === e.entity) byEntity.set(e.entity, key);
  }
  for (const [ent, key] of [...byEntity].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const s = auxSources[key];
    const name = String(s.name || ent).trim();
    const kind = kindOf(ent, name, s.status);
    if (!entities.has(ent)) {
      addEntity(ent, { kind, name, status: ["public", "private", "program"].includes(s.status) ? s.status : "unknown",
        ticker: kind === "company" || kind === "program" ? tickerOf(name) : null, origin: "seed:shared:aux" });
      if (kind === "company" || kind === "program") addId("display_name", phraseOf(name), ent, { qualifier: { from: "aux" }, input: "aux" });
    }
    addMember(ent, "aux", "aux");
  }
  for (const [g, def] of Object.entries(pub.aux.register_groups || {}).sort(([a], [b]) => (a < b ? -1 : 1))) {
    addEntity(g, { kind: "program", name: String(def.name || g), status: "program", ticker: null, origin: "seed:shared:aux" });
    addMember(g, "aux", "aux");
    for (const t of def.affects || []) if (covered.has(t)) addEdge(t, "program", g, { evidence: [{ basis: "aux-sources.json register_groups" }], input: "aux" });
  }

  // Rule 10 (entities first): register entities, so key accounts can merge into them.
  const REG = nm.REGISTER_ENTITIES || {};
  for (const key of Object.keys(REG).sort()) {
    const r = REG[key];
    if (!entities.has(key)) addEntity(key, { kind: "company", name: String(r.name || key), status: "register_only", ticker: null, origin: "seed:shared:register-ids" });
  }

  // Rule 7 (a, b) on static keys: a key equal to another entity's ticker in lower case, or equal
  // to another key once underscores are removed.
  const byTickerLower = new Map([...entities.values()].filter((e) => e.ticker).map((e) => [e.ticker.toLowerCase(), e.key]));
  const byFlat = new Map();
  for (const k of [...entities.keys()].sort()) if (!k.includes("_")) byFlat.set(k, k);
  for (const e of entities.values()) {
    if (covered.has(e.key)) continue;
    const a = byTickerLower.get(e.key);
    const b = e.key.includes("_") ? byFlat.get(e.key.replace(/_/g, "")) : null;
    const target = a && a !== e.key ? a : b && b !== e.key ? b : null;
    if (target) { e.same_as = target; report.merges.push({ rule: a && a !== e.key ? "a" : "b", from: e.key, into: target }); }
  }

  // Rules 7 (c, d, e) and 8: key accounts.
  const coveredNames = new Map();
  for (const r of ids.values()) {
    if (!covered.has(r.entity_key)) continue;
    if (r.kind === "legal_name" || (r.kind === "display_name" && r.qualifier.from === "terms") || (r.kind === "alias" && r.qualifier.from === "company_names")) {
      const n = normalizeName(r.value);
      if (n && !coveredNames.has(n)) coveredNames.set(n, r.entity_key);
    }
  }
  const wholeNames = new Map(); // normalized whole name of a peer, aux or register entity -> key
  const entTickers = new Map();
  for (const e of [...entities.values()].sort((a, b) => (a.key < b.key ? -1 : 1))) {
    if (covered.has(e.key) || e.kind === "feed") continue;
    const n = normalizeName(phraseOf(e.name));
    if (n && !wholeNames.has(n)) wholeNames.set(n, e.key);
    if (e.ticker) entTickers.set(e.ticker, e.key);
  }
  const accounts = [];
  for (const t of tickers) for (const a of Array.isArray(pub.keyAccounts[t]) ? pub.keyAccounts[t] : []) {
    if (typeof a?.name !== "string" || !a.name.trim()) continue;
    accounts.push({ t, a, name: phraseOf(a.name), terms: (a.terms || []).filter((x) => typeof x === "string" && x.trim()) });
  }
  const targetOf = new Map();
  for (const acc of accounts) {
    const forms = [acc.name, ...acc.terms].map(normalizeName).filter(Boolean);
    const c = forms.map((f) => coveredNames.get(f)).find(Boolean);
    if (c) { targetOf.set(acc, c); report.merges.push({ rule: "c", from: acc.a.name, into: c }); continue; }
    const tk = tickerOf(acc.a.name);
    const e = forms.map((f) => wholeNames.get(f)).find(Boolean) ?? (tk ? entTickers.get(tk) : undefined);
    if (e) { targetOf.set(acc, e); report.merges.push({ rule: "e", from: acc.a.name, into: e }); }
  }
  // (d): unmerged accounts of different tickers sharing a multi-word term are one entity.
  const free = accounts.filter((acc) => !targetOf.has(acc));
  const parent = new Map(free.map((x) => [x, x]));
  const find = (x) => { while (parent.get(x) !== x) x = parent.get(x); return x; };
  const byTerm = new Map();
  for (const acc of free) for (const term of acc.terms) {
    const n = normalizeName(term);
    if (!n.includes(" ")) continue;
    const other = byTerm.get(n);
    if (other && other.t !== acc.t) parent.set(find(acc), find(other));
    else if (!other) byTerm.set(n, acc);
  }
  const groupKey = new Map();
  for (const acc of free) {
    const root = find(acc);
    if (!groupKey.has(root)) {
      let key = `ka_${slug(root.name) || "account"}`;
      for (let i = 2; entities.has(key) && entities.get(key).origin !== "seed:shared:key-accounts"; i++) key = `ka_${slug(root.name)}_${i}`;
      groupKey.set(root, key);
      addEntity(key, { kind: root.a.kind === "program" ? "program" : "company", name: root.name, status: root.a.kind === "program" ? "program" : "unknown", ticker: null, origin: "seed:shared:key-accounts" });
      addId("display_name", root.name, key, { qualifier: { from: "key_accounts" }, input: "key-accounts" });
    }
    const key = groupKey.get(root);
    if (root !== acc) report.merges.push({ rule: "d", from: acc.a.name, into: key });
    targetOf.set(acc, key);
  }
  for (const acc of accounts) {
    const key = targetOf.get(acc);
    addMember(key, "key_account", "key-accounts");
    for (const term of acc.terms) addId("term", term, key, { lens: U, qualifier: { from: "key_accounts" }, input: "key-accounts" });
    addEdge(acc.t, EDGE_KINDS.includes(acc.a.kind) ? acc.a.kind : "customer", key,
      { evidence: [{ basis: "rubric/key-accounts.json", name: acc.a.name, kind: typeof acc.a.kind === "string" ? acc.a.kind : null }], input: "key-accounts" });
  }

  // Rule 9: edges. Peers read through covered tickers, rivals, covered.json counterparty roles.
  for (const p of Array.isArray(pub.peers) ? pub.peers : []) {
    if (!entities.has(p?.key)) continue;
    const seen = new Set();
    for (const r of Array.isArray(p.reads_through) ? p.reads_through : []) {
      const direction = typeof r?.direction === "string" ? r.direction.trim().replace(/−/g, "-") : r?.direction;
      if (!covered.has(r?.ticker) || !DIRECTIONS.includes(direction) || seen.has(r.ticker)) continue;
      seen.add(r.ticker);
      const ev = { basis: "rubric/peers.json" };
      if (typeof r.why === "string" && r.why.trim()) ev.why = r.why.trim();
      addEdge(r.ticker, "peer", p.key, { direction, evidence: [ev], input: "peers" });
    }
  }
  for (const [t, list] of Object.entries(pub.rivals || {})) {
    if (!covered.has(t) || !Array.isArray(list)) continue;
    for (const r of list) {
      const key = typeof r === "string" ? r : r?.key;
      if (typeof key !== "string" || !key) continue;
      // A rivals key is a peers key or an aux source key (whose entity may have another key).
      const ent = entities.has(key) ? key : auxSources[key]?.entity ?? key;
      addEdge(t, "rival", ent, { evidence: [{ basis: typeof r?.basis === "string" ? r.basis : "registry/rivals.json", key }], input: "rivals" });
    }
  }
  for (const key of Object.keys(pub.covered.counterparty || {}).sort()) {
    const cp = pub.covered.counterparty[key];
    if (cp?.tag_affects === true) continue;                          // a wide-net drain: a feed, no edges (tagFeedEntities)
    const ent = auxSources[key]?.entity ?? key;
    for (const t of cp?.affects || []) if (covered.has(t)) addEdge(t, cp.role, ent, { evidence: [{ basis: `covered.json:${key}` }], input: "covered" });
  }

  // Rule 10: register names, ids and the watch edges; FPDS UEIs; Legistar clients; FMCSA and TxDMV watch sets.
  for (const key of Object.keys(REG).sort()) {
    const r = REG[key];
    for (const [block, v] of Object.entries(r)) {
      if (REGISTER_FIELDS.has(block) || !v || typeof v !== "object" || Array.isArray(v)) continue;
      if (!/^[a-z][a-z0-9_]{1,30}$/.test(block)) continue;
      for (const n of Array.isArray(v.names) ? v.names : []) {
        const nm0 = typeof n === "string" ? { name: n } : n;
        if (typeof nm0?.name !== "string") continue;
        const q = {};
        for (const f of ["state", "min_effective"]) if (nm0[f] != null) q[f] = nm0[f];
        addId("register_name", nm0.name, key, { scope: block, qualifier: q, input: "register-ids" });
      }
      for (const id of Array.isArray(v.ids) ? v.ids : []) addId(block === "lda" ? "lda_id" : "register_id", String(id), key, { scope: block, input: "register-ids" });
    }
    for (const [kind, vals] of Object.entries(r.ids_by_kind || {})) {
      if (!Object.hasOwn(SCOPE_OF, kind) || !ID_KINDS.includes(kind)) { warn(`ids_by_kind ${kind} of ${key}: not an id kind`); continue; }
      for (const v of Array.isArray(vals) ? vals : [vals]) addId(kind, String(v), key, { input: "register-ids" });
    }
    for (const t of r.affects || []) if (covered.has(t)) addEdge(t, "watch", key, { evidence: [{ basis: "register-ids.js" }], input: "register" });
  }
  for (const s of nm.GOV_CHANNEL_SOURCES || []) {
    const ueis = s?.config?.ueis;
    if (!Array.isArray(ueis)) continue;
    const key = entities.has(s.config.ticker) ? s.config.ticker : auxSources[s.key]?.entity;
    if (!key || !entities.has(key)) { warn(`FPDS source ${s.key}: no entity`); continue; }
    for (const u of ueis) addId("uei", u, key, { qualifier: { source_key: s.key }, input: "gov-channel" });
  }
  for (const c of nm.LEGISTAR_CLIENTS || []) {
    const client = String(c?.client ?? "");
    if (!/^[a-z0-9_-]{2,60}$/i.test(client)) continue;
    const key = entities.has(`legistar_${client}`) ? `legistar_${client}` : entities.has("legistar_fanout") ? "legistar_fanout" : null;
    if (key) addId("legistar_client", client, key, { input: "legistar" });
  }
  for (const [t, w] of Object.entries(nm.FMCSA_WATCH || {})) {
    if (!covered.has(t)) continue;
    const ev = [{ basis: "register-sources.js FMCSA_WATCH" }];
    for (const k of w.own || []) if (k !== t && entities.has(k)) addEdge(t, "watch", k, { evidence: ev, input: "register" });
    for (const k of w.accounts || []) if (entities.has(k)) { addEdge(t, "customer", k, { evidence: ev, input: "register" }); addEdge(t, "watch", k, { evidence: ev, input: "register" }); }
    for (const k of w.rivals || []) if (entities.has(k)) { addEdge(t, "rival", k, { evidence: ev, input: "register" }); addEdge(t, "watch", k, { evidence: ev, input: "register" }); }
  }
  const txAffects = [...new Set(Object.values(auxSources).filter((s) => s.entity === "txdmv_av").flatMap((s) => s.affects || []))].filter((t) => covered.has(t));
  for (const k of nm.TXDMV_RIVALS || []) {
    if (!entities.has(k)) continue;
    const ev = [{ basis: "register-sources.js TXDMV_RIVALS" }];
    for (const t of txAffects) { addEdge(t, "rival", k, { evidence: ev, input: "register" }); addEdge(t, "watch", k, { evidence: ev, input: "register" }); }
  }

  // Rule 4: register traps (the generated list already holds the hand-written ones).
  const trapFulls = new Set((nm.REGISTER_TRAPS || []).map((t) => normalizeRegisterName(t.full).full));
  for (const x of nm.EXTRA_TRAPS || []) if (!trapFulls.has(normalizeRegisterName(x.name).full)) throw new Refusal("a hand-written register trap is missing from the generated trap list");
  for (const t of nm.REGISTER_TRAPS || []) {
    if (!entities.has(t.near)) { warn(`register trap near ${t.near}: not an entity`); continue; }
    const scope = t.register === "any" ? "any" : String(t.register);
    const q = { class: t.class || "off_entity", spellings: Array.isArray(t.spellings) ? t.spellings : [], ids: Array.isArray(t.ids) ? t.ids : [], search: t.search ?? null };
    if (t.also_entity) q.also_entity = t.also_entity;
    addId("negative_alias", (t.spellings && t.spellings[0]) || t.full, t.near, { scope, qualifier: q, input: "register-traps" });
  }

  // Rule 3: sheet traps under the strict rule.
  const multiNames = [];
  for (const e of entities.values()) { const n = normalizeName(phraseOf(e.name)); if (n.includes(" ")) multiNames.push([e.key, n]); }
  for (const r of ids.values()) if (["legal_name", "display_name"].includes(r.kind)) { const n = normalizeName(r.value); if (n.includes(" ")) multiNames.push([r.entity_key, n]); }
  const nameOwners = new Map();
  for (const r of ids.values()) if (["legal_name", "display_name", "alias", "term", "register_name"].includes(r.kind)) {
    const n = normalizeName(r.value);
    if (n && !nameOwners.has(n)) nameOwners.set(n, new Set());
    if (n) nameOwners.get(n).add(r.entity_key);
  }
  for (const e of entities.values()) { const n = normalizeName(phraseOf(e.name)); if (n) { if (!nameOwners.has(n)) nameOwners.set(n, new Set()); nameOwners.get(n).add(e.key); } }
  const tickerRes = tickers.map((t) => new RegExp(`(?<![A-Za-z0-9])${t.replace(/\./g, "\\.")}(?![A-Za-z0-9])`));
  for (const t of tickers) {
    const fm = sheets[t].fm;
    const own = new Set();
    for (const r of ids.values()) {
      if (r.entity_key !== t || r.qualifier.guard) continue;
      if (["legal_name", "display_name", "alias", "term", "ticker"].includes(r.kind)) own.add(normalizeName(r.value));
    }
    const nearOf = (term) => {
      const n = normalizeName(term);
      if (!n || own.has(n)) return t;
      const owners = [...(nameOwners.get(n) || [])].filter((k) => k !== t).sort();
      return owners[0] ?? t;
    };
    const note = (text, near) => { addId("trap_note", text, t, { scope: "title", lens: U, qualifier: near && near !== t ? { near } : {}, input: "sheets" }); report.traps.notes++; };
    for (const key of ["traps", "match_traps"]) {
      for (const e of frontList(fm, key)) {
        if (typeof e === "string") { note(phraseOf(e)); continue; }
        if (!e || typeof e !== "object") continue;
        const term = typeof e.term === "string" ? e.term : null;
        const ruled = e.rule != null || e.requires != null || e.guard != null;
        const cands = [];
        if (Array.isArray(e.reject)) cands.push(...e.reject.filter((x) => typeof x === "string"));
        if (term && (e.verdict === "off_entity" || e.owner != null || e.ticker != null)) cands.push(term);
        if (!cands.length) { if (term) note(phraseOf(term)); continue; }
        const near = term ? nearOf(term) : t;
        for (const cand of cands) {
          const raw = String(cand);
          if (ruled) { note(phraseOf(raw), near); continue; }
          const heldTicker = tickerRes.some((re) => re.test(raw));
          for (const part of phraseOf(raw).split(" / ").map((x) => x.trim()).filter(Boolean)) {
            const d = normalizeName(part);
            const other = multiNames.find(([k, n]) => k !== near && k !== t && ` ${d} `.includes(` ${n} `));
            const why = wordCount(part) < 2 ? "one word" : !/^[\p{Lu}\p{N}]/u.test(part) ? "lower case" : /[|,;:]/.test(part) ? "punctuation"
              : heldTicker ? "covered ticker" : other ? "names another entity" : null;
            if (why) { note(part, near); report.traps.excluded.push({ sheet: t, why }); continue; }
            addId("negative_alias", part, near, { scope: "title", lens: U, qualifier: { class: "off_entity" }, input: "sheets" });
            report.traps.negative++;
          }
        }
      }
    }
  }

  // Rule 12: one-token names the context rule withholds (a report; text_safe needs an admin op).
  const trapNorms = new Set([...ids.values()].filter((r) => r.kind === "negative_alias" || r.kind === "trap_note").map((r) => normalizeName(r.value)));
  for (const r of ids.values()) {
    if (titleClass(r) !== "context" || [...phraseOf(r.value)].length < 5 || trapNorms.has(normalizeName(r.value))) continue;
    if (!report.text_safe.some((c) => c.entity === r.entity_key && c.value === r.value)) report.text_safe.push({ entity: r.entity_key, value: r.value });
  }

  const sortBy = (f) => (a, b) => (f(a) < f(b) ? -1 : f(a) > f(b) ? 1 : 0);
  const pk = (...xs) => xs.join("\u001f");
  const nmTexts = Object.fromEntries((nm.files || []).sort().map((f) => [f, nm.texts[f]]));
  const pubTexts = Object.fromEntries(Object.keys(pub.texts).sort().map((f) => [f, lf(pub.texts[f])]));
  const seed = {
    public_sha: sha(canon(pubTexts)), nm_sha: sha(canon(nmTexts)), nm_head: nmHead, nm_inputs: Object.keys(nmTexts),
    relations_version: relationsVersion({ peersText: pub.texts["rubric/peers.json"], keyAccountsText: pub.texts["rubric/key-accounts.json"],
      rivalsText: pub.texts["registry/rivals.json"], tickers }),
    scopes: ["seed:shared", `seed:${U}`], person_hashes: [...(nm.PERSON_NAME_HASHES || [])],
  };
  const bundle = {
    format: 2, seed,
    entities: [...entities.values()].sort(sortBy((e) => e.key)),
    members: [...members.values()].sort(sortBy((m) => pk(m.universe_id, m.entity_key, m.role))),
    ids: [...ids.values()].map((r) => ({ ...r, qualifier: r.qualifier })).sort(sortBy((r) => pk(r.kind, r.scope, r.norm, r.entity_key, r.lens))),
    edges: [...edges.values()].sort(sortBy((e) => pk(e.universe_id, e.from_key, e.kind, e.to_key))),
  };
  bundle.version = await bundleVersion(bundle);
  const names = [...bundle.entities.map((e) => e.name), ...bundle.ids.filter((r) => ["legal_name", "display_name", "alias", "term", "register_name", "negative_alias", "trap_note", "usdot_name"].includes(r.kind)).map((r) => r.value)];
  const hashes = new Set(seed.person_hashes);
  for (const n of names) {
    const { full, parts } = normalizeRegisterName(n);
    if ([full, ...parts].some((p) => p && hashes.has(sha(p)))) throw new Refusal("a name matches a person-name hash");
  }
  const v = await validateBundle(bundle);
  if (!v.ok) throw new Refusal(`the bundle does not validate: ${v.problems.slice(0, 5).join("; ")}`);
  return { bundle, report };
}

// Counts per table and kind (D4).
export function countsOf(bundle) {
  const tally = (rows, f) => { const o = {}; for (const r of rows) o[f(r)] = (o[f(r)] || 0) + 1; return o; };
  return {
    entities: tally(bundle.entities, (e) => e.kind), universe_entities: tally(bundle.members, (m) => m.role),
    entity_ids: tally(bundle.ids, (r) => `${r.kind}/${r.scope}/${r.lens}`), entity_edges: tally(bundle.edges, (e) => e.kind),
  };
}

// Would-be hits of each text_safe candidate on a titles file (one title a line).
export function corpusHits(candidates, titles) {
  return candidates.map((c) => { const re = phraseRegex([phraseOf(c.value)]); return { ...c, hits: re ? titles.filter((t) => re.test(t)).length : 0 }; });
}

// --- CLI ------------------------------------------------------------------------------------------------------
function parseArgs(argv) {
  const o = { universe: "u1" };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i], next = () => argv[++i];
    if (a === "--nm") o.nm = next(); else if (a === "--out") o.out = next(); else if (a === "--universe") o.universe = next();
    else if (a === "--root") o.root = next(); else if (a === "--corpus") o.corpus = next(); else if (a === "--post") o.post = next();
    else if (a === "--token-file") o.tokenFile = next(); else if (a === "--dry-run") o.dryRun = true; else if (a === "--apply") o.apply = true;
    else return { error: `unknown argument ${a}` };
  }
  return o;
}
const inside = (top, p) => {
  const norm = (x) => (process.platform === "win32" ? resolve(x).toLowerCase() : resolve(x));
  const rel = relative(norm(top), norm(p));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
};

// main(argv, io) -> exit code. io (tests): { exec, readFileSync, existsSync, readdirSync, writeFileSync, mkdirSync, fetch, log, err }.
export async function main(argv, io = {}) {
  const log = io.log || ((s) => console.log(s)), err = io.err || ((s) => console.error(s));
  const exec = io.exec || ((cmd, args, opts) => execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], ...opts }));
  const o = parseArgs(argv);
  if (o.error) { err(o.error); return 2; }
  if (!o.nm || !o.out) { err("usage: registry-bundle.mjs --nm <news-monitor tree> --out <path outside the repo> [--post <base> --token-file <file> --dry-run|--apply]"); return 2; }
  if (o.post && !o.tokenFile) { err("--post needs --token-file"); return 2; }
  if (o.post && !o.dryRun && !o.apply) { err("--post needs --dry-run or --apply"); return 2; }
  let top;
  try { top = exec("git", ["rev-parse", "--show-toplevel"], { cwd: HERE }).trim(); } catch { err("cannot find this repo's top level"); return 2; }
  if (inside(top, o.out)) { err("--out must be outside the repo (the bundle is private)"); return 2; }
  if (o.tokenFile && inside(top, o.tokenFile)) { err("--token-file must be outside the repo"); return 2; }
  let status, head;
  try { status = exec("git", ["-C", o.nm, "status", "--porcelain"]); head = exec("git", ["-C", o.nm, "rev-parse", "HEAD"]).trim(); } catch { err("--nm is not a git checkout"); return 2; }
  if (status.trim()) { err("--nm has uncommitted changes"); return 2; }
  const fs = { readFileSync: io.readFileSync || readFileSync, writeFileSync: io.writeFileSync || writeFileSync, mkdirSync: io.mkdirSync || mkdirSync };
  let built;
  try {
    built = await buildBundle({ pub: readPublic(o.root || top), nm: await readNm(o.nm), universe: o.universe, nmHead: head });
  } catch (e) {
    if (e instanceof Refusal) { err(`refused: ${e.message}`); return 2; }
    throw e;
  }
  const { bundle, report } = built;
  const file = o.out.endsWith(".json") ? o.out : join(o.out, `${bundle.version}.json`);
  fs.mkdirSync(dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(bundle));
  log(`bundle ${bundle.version} written (${JSON.stringify(bundle).length} bytes)`);
  log(`counts ${JSON.stringify(countsOf(bundle))}`);
  for (const m of report.merges) log(`merge (${m.rule}) ${m.from} -> ${m.into}`);
  log(`traps: ${report.traps.negative} negative aliases, ${report.traps.notes} notes; excluded ${JSON.stringify(report.traps.excluded)}`);
  log(`guards ${JSON.stringify(report.guards)}`);
  let cands = report.text_safe;
  if (o.corpus) cands = corpusHits(cands, lf(fs.readFileSync(o.corpus, "utf8")).split("\n").filter(Boolean));
  for (const c of cands) log(`text_safe candidate ${c.entity} ${c.value}${c.hits != null ? ` ${c.hits}` : ""}`);
  for (const w of report.warnings) log(`warning ${w}`);
  if (!o.post) return 0;
  const token = fs.readFileSync(o.tokenFile, "utf8").trim();
  const doFetch = io.fetch || fetch;
  const call = async (body) => {
    const r = await doFetch(`${o.post.replace(/\/+$/, "")}/v1/admin/registry`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) });
    let j = null;
    try { j = await r.json(); } catch { j = null; }
    return { status: r.status, body: j };
  };
  const dry = await call({ op: "dry_run", bundle });
  const pick = (b) => ({ status: dry.status, would_insert: b?.would_insert, would_update: b?.would_update, would_retire: b?.would_retire, parity: b?.parity, error: b?.error, problems: b?.problems });
  log(`dry run ${JSON.stringify(pick(dry.body))}`);
  if (dry.status !== 200 || dry.body?.bundle_version !== bundle.version) return 1;
  if (!o.apply) return 0;
  const applied = await call({ op: "sync", bundle });
  log(`sync ${applied.status} ${JSON.stringify({ version: applied.body?.version, wrote: applied.body?.wrote, error: applied.body?.error })}`);
  return applied.status === 200 ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
