// Phase 4 entity tags: the cron stage "entity tags" (dark: ENTITY_TAGS=on) and the tag rules.
// Derived data only: it writes item_entities rows and five meta cursor keys, nothing else. It never
// changes an item, a grade, a label or anything the grader or a view reads; registry and tag data
// feed no view, gate, rank or claim in phase 4.
//
//   entityTagTick(env, { now })  one bounded, fail-open pass: new coverage and aux rows past their
//                                cursors, the grades past theirs, then a queued retag. Off (0 D1
//                                calls) unless ENTITY_TAGS is exactly "on". About 5 s at most of
//                                wall time between D1 calls (in a Worker the clock moves only
//                                across I/O); its CPU is bounded by ENTITY_TAG_BATCH rows a pass.
//   tagRow(row, pipeline, reg)   the non-grade tags of one stored (or probe) row
//   gradeTags(...)               the grade tags of an item's current grades (rule 9)
//   probeTags, retagDryRun       the admin route's tag_probe and retag dry run (no write)
//
// Roles: subject (about it), mention (names it), publisher (its own channel, not about it), watch
// (collected or routed for it). One tag per item and entity, the strongest role. Source facts come
// from the bundled catalogs and the routing ingest stored on the row (items.ticker, role, affects;
// aux_items.entity_key, affects), never from a second routing.
import { nowIso } from "./lib.js";
import { loadRegistry } from "./registry.js";
import { normalizeName, normalizeRegisterName, idNorm, phraseOf, wordCount, titleClass, phraseRegex, NAME_KINDS } from "./entity-names.js";
import { groupAffects, isRegisterSource, isFpdsSource } from "./records.js";
import { coverageCurrentSql, auxCurrentSql } from "./grade-current.js";
import COVERED from "./covered.json";
import AUX from "./aux-sources.json";

export const TAGGER_VERSION = "t1";
export const ENTITY_TAG_MS = 5_000; // the stage's own deadline
export const TAG_BATCH_DEFAULT = 200;
export const TAG_BATCH_MAX = 500;
const TITLE_MAX = 1_000;
const Q13_CHUNK = 500;
const CATALOG = { covered: COVERED, aux: AUX };

export const META_KEYS = Object.freeze({ cov: "entity_tag_cov", aux: "entity_tag_aux", grade: "entity_tag_grade", grade_cov: "entity_tag_grade_cov",
  retag: "entity_tag_retag" });

// --- Statements ---------------------------------------------------------------------------------------
const RANK_SQL = (r) => `CASE ${r} WHEN 'subject' THEN 4 WHEN 'mention' THEN 3 WHEN 'publisher' THEN 2 ELSE 1 END`;
export const SQL = {
  meta: `SELECT key, value FROM meta WHERE key IN ('entity_tag_cov','entity_tag_aux','entity_tag_grade','entity_tag_grade_cov','entity_tag_retag')`,
  q5: "SELECT id, source_key, ticker, role, affects, title, url, universe_id FROM items WHERE id > ? ORDER BY id LIMIT ?",
  q5b: "SELECT id, source_key, entity_key, coverage_subject, affects, title, url, universe_id FROM aux_items WHERE id > ? ORDER BY id LIMIT ?",
  q5r: "SELECT id, source_key, ticker, role, affects, title, url, universe_id FROM items WHERE id >= ?1 AND id <= ?2 ORDER BY id LIMIT ?3",
  q5br: "SELECT id, source_key, entity_key, coverage_subject, affects, title, url, universe_id FROM aux_items WHERE id >= ?1 AND id <= ?2 ORDER BY id LIMIT ?3",
  q6: "SELECT g.id, g.item_id, g.entity, g.covered_ticker, g.band, (a.grade_id = g.id) AS current FROM aux_grades g JOIN aux_items a ON a.id = g.item_id WHERE g.id > ? ORDER BY g.id LIMIT ?",
  q6c: "SELECT g.id, g.item_id FROM grades g WHERE g.id > ? ORDER BY g.id LIMIT ?",
  q6cc: `SELECT g.id, g.item_id, g.ticker, g.band FROM grades g JOIN items i ON i.id = g.item_id WHERE g.item_id IN (SELECT value FROM json_each(?1)) AND ${coverageCurrentSql("g", "i")}`,
  q6ac: `SELECT g.id, g.item_id, g.entity, g.covered_ticker, g.band FROM aux_grades g JOIN aux_items a ON a.id = g.item_id WHERE g.item_id IN (SELECT value FROM json_each(?1)) AND ${auxCurrentSql("g", "a")}`,
  q6t: "SELECT pipeline, item_id, entity_key, role, method FROM item_entities WHERE pipeline = ?1 AND method <> 'grade' AND item_id IN (SELECT value FROM json_each(?2))",
  // A grade tag never takes over a non-grade row; non-grade evidence always takes over a grade row.
  q13: `INSERT INTO item_entities (pipeline, item_id, entity_key, role, method, matched, tagger, tagged_at)
SELECT json_extract(j.value,'$.p'), json_extract(j.value,'$.i'), json_extract(j.value,'$.e'), json_extract(j.value,'$.r'),
       json_extract(j.value,'$.m'), json_extract(j.value,'$.x'), ?2, ?3
FROM json_each(?1) j WHERE true
ON CONFLICT (pipeline, item_id, entity_key) DO UPDATE
SET role = excluded.role, method = excluded.method, matched = excluded.matched, tagger = excluded.tagger, tagged_at = excluded.tagged_at
WHERE CASE
  WHEN excluded.method = 'grade' THEN item_entities.method = 'grade'
       AND (${RANK_SQL("excluded.role")})
        >= (${RANK_SQL("item_entities.role")})
  ELSE item_entities.method = 'grade'
       OR (${RANK_SQL("excluded.role")})
        >= (${RANK_SQL("item_entities.role")})
END`,
  q13r: "DELETE FROM item_entities WHERE pipeline = ? AND item_id BETWEEN ? AND ? AND method <> 'grade'",
  gradeClear: "DELETE FROM item_entities WHERE pipeline = ?1 AND method = 'grade' AND item_id IN (SELECT value FROM json_each(?2))",
  metaPut: "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  // The retag queue's upsert, only over the value the tick read: a retag the admin op queues
  // during the tick is never overwritten by the tick's older copy.
  retagPut: "INSERT INTO meta (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value WHERE meta.value = ?3",
  maxIds: "SELECT (SELECT MAX(id) FROM items) AS coverage, (SELECT MAX(id) FROM aux_items) AS aux",
};

// --- Switches ------------------------------------------------------------------------------------------
export function tagsOn(env) {
  try { return env?.ENTITY_TAGS === "on"; } catch { return false; }
}
// ENTITY_TAG_BATCH: an integer 1-500 as is, above 500 gives 500, anything else 200.
export function tagBatch(env) {
  let n = NaN;
  try { n = Number(env?.ENTITY_TAG_BATCH); } catch { n = NaN; }
  if (Number.isInteger(n) && n >= 1) return Math.min(n, TAG_BATCH_MAX);
  return TAG_BATCH_DEFAULT;
}

// --- The compiled title pass (one per loaded registry, so once per registry version) ----------------
const RANK = { subject: 4, mention: 3, publisher: 2, watch: 1 };
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// Every start position's longest phrase, overlapping matches included (a lookahead scan).
function scanner(phrases, exact) {
  const re = phraseRegex(phrases, { exact });
  return re ? new RegExp(`(?=(${re.source}))`, `${re.flags}g`) : null;
}
function* scan(re, text) {
  if (!re) return;
  re.lastIndex = 0;
  for (const m of text.matchAll(re)) yield { at: m.index, end: m.index + m[1].length, text: m[1] };
}
const push = (map, k, v) => { if (!map.has(k)) map.set(k, []); map.get(k).push(v); };

// The title-pass class of an id row: entity-names.js titleClass, except that a one-word display or
// legal name (a peer, aux or key-account name such as "Tstwing") is matched in source context
// only (rule 8 (c)) instead of never; it still never matches anywhere.
export function tagClass(row) {
  const cls = titleClass(row);
  if (cls || (row?.kind !== "display_name" && row?.kind !== "legal_name") || row?.qualifier?.guard) return cls;
  const phrase = phraseOf(row.value);
  return wordCount(phrase) === 1 && [...phrase].length >= 4 ? "context" : null;
}

const compiled = new WeakMap(); // loaded registry object -> matcher
export function matcherOf(reg) {
  let m = compiled.get(reg);
  if (!m || m.version !== reg.version) { m = compileMatcher(reg); compiled.set(reg, m); }
  return m;
}

function compileMatcher(reg) {
  const fin = (k) => (k == null ? null : reg.entity(k)?.key ?? k);
  const classes = { anywhere: new Map(), exact: new Map(), context: new Map() };
  const negBase = new Map(), negByScope = new Map(); // lower-case phrase -> [near entity]
  const ueiBySource = new Map(); // FPDS source key -> [{ e, x }]
  const registerScopes = new Set();
  const namesOf = new Map(); // entity -> [{ phrase, kind }] of every name kind, guarded included
  for (const r of reg.ids) {
    const e = fin(r.entity_key);
    if (r.kind === "negative_alias") {
      const phrase = phraseOf(r.value);
      if (!phrase) continue;
      const target = r.scope === "title" || r.scope === "any" ? negBase : (negByScope.get(r.scope) ?? negByScope.set(r.scope, new Map()).get(r.scope));
      push(target, phrase.toLowerCase(), e);
      continue;
    }
    if (r.kind === "register_name") registerScopes.add(r.scope);
    if (r.kind === "uei" && typeof r.qualifier?.source_key === "string") push(ueiBySource, r.qualifier.source_key, { e, x: `uei:${r.norm}` });
    if (NAME_KINDS.includes(r.kind) || r.kind === "ticker") push(namesOf, e, { phrase: phraseOf(r.value), kind: r.kind });
    const cls = tagClass(r);
    if (!cls) continue;
    const phrase = phraseOf(r.value);
    const key = cls === "exact" ? phrase : phrase.toLowerCase();
    const list = classes[cls].get(key) ?? [];
    if (!list.some((x) => x.e === e)) list.push({ e, x: `${r.kind}:${r.norm}` });
    classes[cls].set(key, list);
  }
  const negRe = (map) => ({ map, re: scanner([...map.keys()], false) });
  const keyAccounts = new Set(reg.memberRows.filter((x) => x.role === "key_account").map((x) => fin(x.entity_key)));
  const m = {
    version: reg.version, fin, registerScopes, ueiBySource,
    anywhere: { map: classes.anywhere, re: scanner([...classes.anywhere.keys()], false) },
    exact: { map: classes.exact, re: scanner([...classes.exact.keys()], true) },
    context: { map: classes.context, re: scanner([...classes.context.keys()], false) },
    neg: negRe(negBase), negScope: new Map([...negByScope].map(([s, map]) => [s, negRe(map)])),
    ownNames: new Map(), accountsOf: new Map(),
  };
  // A covered ticker's key accounts (its edges to key-account members), for the context rule.
  m.keyAccountsOf = (t) => {
    if (!m.accountsOf.has(t)) m.accountsOf.set(t, reg.edges(t).map((x) => fin(x.to_key)).filter((k) => keyAccounts.has(k)));
    return m.accountsOf.get(t);
  };
  // Rule 1: the own channel's names (guarded ones too: the channel satisfies the guard).
  // Multi-word names case-insensitive; one token and the ticker as written.
  m.ownRe = (e) => {
    if (!m.ownNames.has(e)) {
      const names = namesOf.get(e) || [];
      const multi = names.filter((n) => n.kind !== "ticker" && wordCount(n.phrase) >= 2).map((n) => n.phrase);
      const one = names.filter((n) => n.kind !== "ticker" && wordCount(n.phrase) === 1).map((n) => n.phrase);
      const tickers = [...new Set(names.filter((n) => n.kind === "ticker").map((n) => n.phrase).filter(Boolean))];
      m.ownNames.set(e, {
        multi: phraseRegex(multi), one: phraseRegex(one, { exact: true }),
        ticker: tickers.length ? new RegExp(`(?<![\\p{L}\\p{N}])(?:${tickers.map(escapeRe).join("|")})(?![\\p{L}\\p{N}])`, "u") : null,
      });
    }
    return m.ownNames.get(e);
  };
  return m;
}

// --- Tag sets -------------------------------------------------------------------------------------------
class TagSet {
  constructor() { this.byEntity = new Map(); }
  add(e, r, m, x) {
    if (!e) return;
    const cur = this.byEntity.get(e);
    if (!cur || RANK[r] > RANK[cur.r]) this.byEntity.set(e, { e, r, m, x: x ?? null });
  }
  get(e) { return this.byEntity.get(e) || null; }
  list() { return [...this.byEntity.values()]; }
}

const own = (o, k) => o != null && typeof o === "object" && Object.hasOwn(o, k);
const splitList = (v) => (Array.isArray(v) ? v : String(v ?? "").split(",")).map((t) => String(t).trim()).filter(Boolean);
const LEAD_GROUP = /^\s*\[([^\]]*)\]\s*/;
const MANAGED_HEX = /^managed_[0-9a-f]{32}$/;
const EDGAR = /\/Archives\/edgar\/data\/(\d{1,10})\//i;
const DOT = /[?&#]dot_number=(\d{1,12})(?!\d)/i;
const QUOTED = /["“”]([^"“”]{2,160})["“”]/g;
export const cleanTitle = (t) => String(t ?? "").slice(0, TITLE_MAX).replace(/\s+/g, " ").trim();

// Negative-alias spans of a title: [{ at, end, near: Set }] (title and any scope; on a register
// row, that register's too). A span vetoes only its near entity's overlapping matches.
function vetoSpans(m, text, registerScope) {
  const spans = [];
  for (const neg of [m.neg, registerScope ? m.negScope.get(registerScope) : null]) {
    if (!neg) continue;
    for (const hit of scan(neg.re, text)) spans.push({ at: hit.at, end: hit.end, near: new Set(neg.map.get(hit.text.toLowerCase()) || []) });
  }
  return spans;
}
const vetoed = (spans, e, at, end) => spans.some((s) => s.near.has(e) && at < s.end && s.at < end);

// Rule 8: the title pass. anywhere and exact classes for every row; the context class only for an
// entity related to the row's source. Returns [{ e, x }].
export function titleMentions(m, title, { context = new Set(), registerScope = null } = {}) {
  const text = cleanTitle(title);
  if (!text) return [];
  const spans = vetoSpans(m, text, registerScope);
  const out = [];
  for (const cls of ["anywhere", "exact", "context"]) {
    const { map, re } = m[cls];
    for (const hit of scan(re, text)) {
      for (const entry of map.get(cls === "exact" ? hit.text : hit.text.toLowerCase()) || []) {
        if (cls === "context" && !context.has(entry.e)) continue;
        if (vetoed(spans, entry.e, hit.at, hit.end)) continue;
        out.push(entry);
      }
    }
  }
  return out;
}

// Whether a title names entity e by one of its own names or its ticker (rule 1), outside its
// negative-alias spans.
function namesOwn(m, e, title, registerScope) {
  const text = cleanTitle(title);
  const { multi, one, ticker } = m.ownRe(e);
  const spans = vetoSpans(m, text, registerScope);
  for (const re of [multi, one, ticker]) {
    if (!re) continue;
    const g = new RegExp(re.source, `${re.flags}g`);
    for (const hit of text.matchAll(g)) if (!vetoed(spans, e, hit.index, hit.index + hit[0].length)) return true;
  }
  return false;
}

// The register scope of a register source: the register whose name prefixes its key
// ("<register>_..."), among the registers the registry holds names for.
function registerScopeOf(m, key) {
  for (const s of [...m.registerScopes].sort((a, b) => b.length - a.length)) if (key === s || key.startsWith(`${s}_`)) return s;
  return null;
}

// Rules 4 and 5 read the routing ingest stored (ingest.js routeFor: groupRoute, tagRoute,
// routeCp): a coverage row's routing subject is the ticker it was routed under; an own channel
// row's is its own ticker; a media row (role "media") has none.
const isMediaRow = (row, cp, auxEntry) => row?.role === "media" || cp?.role === "media" || auxEntry?.lane === "media";
export function routeSubject(row, { catalog = CATALOG } = {}) {
  const key = String(row?.source_key ?? "");
  if (own(catalog.covered?.sources, key)) return catalog.covered.sources[key];
  const cp = own(catalog.covered?.counterparty, key) ? catalog.covered.counterparty[key] : null;
  if (!cp) return null;
  const auxEntry = own(catalog.aux?.sources, key) ? catalog.aux.sources[key] : null;
  return isMediaRow(row, cp, auxEntry) ? null : row?.ticker ?? null;
}
// The title the title pass reads: on a tag_affects source the first leading [...] group is the
// routing tag, read and stripped as tagRoute does, so the tag never matches a name.
export function passTitle(row, { catalog = CATALOG } = {}) {
  const key = String(row?.source_key ?? "");
  const cp = own(catalog.covered?.counterparty, key) ? catalog.covered.counterparty[key] : null;
  const title = String(row?.title ?? "");
  return cp?.tag_affects ? title.replace(LEAD_GROUP, "") : title;
}

// tagRow(row, pipeline, reg, { catalog }) -> [{ e, r, m, x }] (non-grade tags). row: a Q5 row
// (coverage) or a Q5b row (aux). catalog: { covered, aux } (tests pass synthetic catalogs).
export function tagRow(row, pipeline, reg, { catalog = CATALOG } = {}) {
  const m = matcherOf(reg);
  const fin = m.fin;
  const tags = new TagSet();
  const key = String(row?.source_key ?? "");
  const auxEntry = own(catalog.aux?.sources, key) ? catalog.aux.sources[key] : null;
  const context = new Set();
  const addContext = (k) => { const e = fin(k); if (!e) return; context.add(e); for (const a of m.keyAccountsOf(e)) context.add(a); };
  let title = String(row?.title ?? "");
  let ownTicker = null, structuralSubject = true;
  const watchAll = (list, method) => { for (const t of list) tags.add(fin(t), "watch", method, `ticker:${t}`); };

  // Rule 7a first: a group-routed register's card is about its topic group; the source is a watch.
  const groupRouted = pipeline === "coverage" ? own(catalog.covered?.counterparty, key) && catalog.covered.counterparty[key]?.group_routed === true
    : auxEntry?.group_routed === true;
  const group = groupRouted ? groupAffects(row?.url, catalog.aux) : null;
  const groupEntity = group && reg.entity(group.entity) ? fin(group.entity) : null;
  if (groupEntity) {
    tags.add(groupEntity, "subject", "group", `group:${group.entity}`);
    if (auxEntry?.entity) tags.add(fin(auxEntry.entity), "watch", "group", `source:${key}`);
    structuralSubject = false;
  }

  if (pipeline === "coverage") {
    const cp = own(catalog.covered?.counterparty, key) ? catalog.covered.counterparty[key] : null;
    if (own(catalog.covered?.sources, key)) {
      ownTicker = fin(catalog.covered.sources[key]);
      addContext(ownTicker);
    } else if (cp) {
      // Rules 4 and 5, from the routing ingest stored (routeFor in ingest.js).
      title = passTitle(row, { catalog });
      const filter = auxEntry?.coverage_subject === true;
      if (auxEntry?.entity) addContext(auxEntry.entity);
      for (const t of cp.affects || []) addContext(t);
      if (filter) watchAll(splitList(auxEntry.affects), "filter");
      else if (!isMediaRow(row, cp, auxEntry) && structuralSubject && auxEntry?.entity && !MANAGED_HEX.test(auxEntry.entity)) {
        tags.add(fin(auxEntry.entity), "subject", "source", `source:${key}`);
      }
      const routed = routeSubject(row, { catalog });
      if (routed) tags.add(fin(routed), "watch", "route", `ticker:${idNorm("ticker", routed)}`);
    }
  } else {
    const ek = String(row?.entity_key ?? "");
    const filter = auxEntry?.coverage_subject === true;
    const managed = MANAGED_HEX.test(ek);
    const media = /^media_/.test(ek) || reg.entity(ek)?.kind === "media" || auxEntry?.lane === "media";
    const affects = splitList(row?.affects);
    if (ek && !managed) addContext(ek);
    for (const t of affects) addContext(t);
    if (filter) watchAll(affects.length ? affects : splitList(auxEntry.affects), "filter");
    else if (!media && !managed && ek && structuralSubject) {
      tags.add(fin(ek), "subject", "source", `source:${key}`);
      if (Number(row?.coverage_subject) === 1) watchAll(affects, "route"); // a dropped rival copy: collected for these
    }
  }

  // Rule 3: an FPDS source's vendor by its UEI; the FPDS feed entity is a watch.
  if (isFpdsSource(key, catalog.aux)) {
    for (const u of m.ueiBySource.get(key) || []) tags.add(u.e, "subject", "uei", u.x);
    if (auxEntry?.entity) tags.add(fin(auxEntry.entity), "watch", "source", `source:${key}`);
  }
  // Rule 6: an EDGAR URL names its filer by CIK (zero-padded to 10).
  const url = String(row?.url ?? "");
  const cik = EDGAR.exec(url)?.[1];
  const cikEntity = cik ? reg.resolveId("cik", cik) : null;
  if (cikEntity) tags.add(cikEntity, "subject", "cik", `cik:${idNorm("cik", cik)}`);
  // Rule 7b: an FMCSA URL names its carrier by USDOT number.
  const dot = DOT.exec(url)?.[1];
  const dotEntity = dot ? reg.resolveId("usdot", dot) : null;
  if (dotEntity) tags.add(dotEntity, "subject", "usdot", `usdot:${idNorm("usdot", dot)}`);
  // Rule 7: a register row's quoted names, through that register's traps and names.
  const registerScope = isRegisterSource(key, catalog.aux) ? registerScopeOf(m, key) : null;
  if (registerScope) {
    for (const q of cleanTitle(title).matchAll(QUOTED)) {
      const res = reg.resolveRegisterName(registerScope, q[1]);
      if (res?.key && (res.kind === "register_name" || res.kind === "negative_alias")) {
        tags.add(fin(res.key), "subject", "register_name", `${res.kind}:${normalizeRegisterName(q[1]).full}`);
      }
    }
  }
  // Rule 1: the own channel's row is about its company when the title names it (or its CIK
  // confirms it); else the company only published it.
  if (ownTicker) {
    const named = cikEntity === ownTicker || namesOwn(m, ownTicker, title, registerScope);
    tags.add(ownTicker, named ? "subject" : "publisher", "own_lane", `source:${key}`);
  }
  // Rule 8: names in the title.
  for (const hit of titleMentions(m, title, { context, registerScope })) tags.add(hit.e, "mention", "name", hit.x);
  return tags.list();
}

// Rule 9: the grade tags of one pipeline's current grades. nonGrade: Map(item_id -> [{ e }]) of
// the item's non-grade tags (the corroboration and the grader-name context). A grade tag is a
// subject only when a non-grade tag of the same entity corroborates it; else a mention.
// Returns Map(item_id -> [{ e, r, m, x }]).
export function gradeTags(pipeline, grades, nonGrade, reg) {
  const m = matcherOf(reg);
  const out = new Map();
  for (const g of grades) {
    const item = Number(g.item_id);
    const have = new Set((nonGrade.get(item) || []).map((t) => t.e));
    let e = null, x = null;
    if (pipeline === "coverage") {
      if (g.ticker) { e = m.fin(g.ticker); x = `ticker:${idNorm("ticker", g.ticker)}`; }
    } else if (g.band === "covered" && g.covered_ticker) {
      e = m.fin(g.covered_ticker); x = `ticker:${idNorm("ticker", g.covered_ticker)}`;
    } else if (g.entity) {
      const res = reg.resolveName(g.entity, { context: have });
      if (res?.key) { e = m.fin(res.key); x = `${res.kind}:${normalizeName(g.entity)}`; }
    }
    if (!e) continue;
    if (!out.has(item)) out.set(item, new TagSet());
    out.get(item).add(e, have.has(e) ? "subject" : "mention", "grade", x);
  }
  return new Map([...out].map(([k, s]) => [k, s.list()]));
}

// --- The cron stage ---------------------------------------------------------------------------------------
class Stop extends Error {}
const rowsOf = async (stmt) => (await stmt.all())?.results || [];
const groupByItem = (tags) => { const m = new Map(); for (const t of tags) push(m, Number(t.i), t); return m; };
function q13(db, tags, tagger, at) {
  const out = [];
  for (let k = 0; k < tags.length; k += Q13_CHUNK) {
    out.push(db.prepare(SQL.q13).bind(JSON.stringify(tags.slice(k, k + Q13_CHUNK).map((t) => ({ p: t.p, i: t.i, e: t.e, r: t.r, m: t.m, x: t.x }))), tagger, at));
  }
  return out;
}
const metaPut = (db, key, value) => db.prepare(SQL.metaPut).bind(key, String(value));
const intOr = (v, d) => (v != null && /^\d+$/.test(String(v)) ? Number(v) : d);
function parseRetag(v) {
  if (v == null) return null;
  try { const o = JSON.parse(v); return o && typeof o === "object" && !Array.isArray(o) ? o : null; } catch { return null; }
}

// entityTagTick(env, { now, deps }) -> { ran, ... }. deps (tests): { ms, clock, catalog }.
export async function entityTagTick(env, { now = Date.now(), deps = {} } = {}) {
  if (!tagsOn(env)) return { ran: false };
  const ms = Number.isFinite(deps.ms) ? deps.ms : ENTITY_TAG_MS;
  const state = { stopped: false };
  const work = runTick(env, { now, ms, state, clock: deps.clock || Date.now, catalog: deps.catalog || CATALOG });
  work.catch(() => {}); // a late failure after the outer bound is not an unhandled rejection
  let timer;
  // The outer bound (deadline + 1 s) is a safety net only: the cooperative deadline in runTick stops
  // the stage between rows and before each D1 call.
  const outer = new Promise((resolve) => { timer = setTimeout(() => resolve(null), ms + 1_000); });
  try {
    const r = await Promise.race([work, outer]);
    return r ?? { ran: true, stopped: "timeout" };
  } finally {
    clearTimeout(timer);
    state.stopped = true;
  }
}

async function runTick(env, { now, ms, state, clock, catalog }) {
  const db = env.DB;
  const t0 = clock();
  const deadline = t0 + ms;
  const guard = () => { if (state.stopped || clock() > deadline) throw new Stop(); };
  const at = nowIso(Number(now) || Date.now());
  const n = tagBatch(env);
  const out = { ran: true, cov: 0, aux: 0, grade: 0, grade_cov: 0, retag: null, tags: 0 };
  let read = 0;
  try {
    guard();
    const reg = await loadRegistry(env);
    if (!reg) return { ran: false, reason: "no registry" };
    const tagger = `${reg.version}/${TAGGER_VERSION}`;
    const regs = new Map([[reg.universe, reg]]);
    const regFor = async (u) => {
      const k = String(u ?? reg.universe);
      if (!regs.has(k)) { guard(); regs.set(k, await loadRegistry(env, { universe: k })); }
      return regs.get(k);
    };
    // Derives the non-grade tags of rows read in id order. A row whose universe has no registry,
    // or whose rules throw, gets no tag and the cursor still moves past it (a retag can fill it
    // in later). -> { tags, ids }
    const derive = async (rows, pipeline) => {
      const tags = [], ids = [];
      for (const row of rows) {
        guard();
        const r = await regFor(row.universe_id);
        let list = [];
        if (r) try { list = tagRow(row, pipeline, r, { catalog }); } catch { list = []; } // fail-open: a bad row gets no tag, never a stuck cursor
        for (const t of list) tags.push({ p: pipeline, i: row.id, ...t });
        ids.push(row.id);
      }
      return { tags, ids };
    };
    guard();
    const meta = Object.fromEntries((await rowsOf(db.prepare(SQL.meta))).map((x) => [x.key, x.value]));

    // New rows past each cursor: one batch of upserts plus the cursor.
    for (const [pipeline, sql, cursorKey, count] of [["coverage", SQL.q5, META_KEYS.cov, "cov"], ["aux", SQL.q5b, META_KEYS.aux, "aux"]]) {
      guard();
      const rows = await rowsOf(db.prepare(sql).bind(intOr(meta[cursorKey], 0), n));
      read += rows.length;
      if (!rows.length) continue;
      const { tags, ids } = await derive(rows, pipeline);
      if (!ids.length) continue;
      guard();
      await db.batch([...q13(db, tags, tagger, at), metaPut(db, cursorKey, ids[ids.length - 1])]);
      out[count] = ids.length;
      out.tags += tags.length;
    }

    // Grades past each cursor: every touched item's current grades are re-derived whole.
    for (const [pipeline, sql, cursorKey, count] of [["aux", SQL.q6, META_KEYS.grade, "grade"], ["coverage", SQL.q6c, META_KEYS.grade_cov, "grade_cov"]]) {
      guard();
      const grades = await rowsOf(db.prepare(sql).bind(intOr(meta[cursorKey], 0), n));
      read += grades.length;
      if (!grades.length) continue;
      const ids = [...new Set(grades.map((g) => Number(g.item_id)))];
      guard();
      const current = await rowsOf(db.prepare(pipeline === "coverage" ? SQL.q6cc : SQL.q6ac).bind(JSON.stringify(ids)));
      guard();
      const corroborating = (await rowsOf(db.prepare(SQL.q6t).bind(pipeline, JSON.stringify(ids)))).map((t) => ({ i: t.item_id, e: t.entity_key }));
      const tags = [];
      for (const [item, list] of gradeTags(pipeline, current, groupByItem(corroborating), reg)) for (const t of list) tags.push({ p: pipeline, i: item, ...t });
      guard();
      await db.batch([db.prepare(SQL.gradeClear).bind(pipeline, JSON.stringify(ids)), ...q13(db, tags, tagger, at),
        metaPut(db, cursorKey, grades[grades.length - 1].id)]);
      out[count] = grades.length;
      out.tags += tags.length;
    }

    // A queued retag (admin op retag): ENTITY_TAG_BATCH rows a table a tick, each range's derived
    // tags replaced in one batch; grade tags re-derived from the new tags held in memory.
    let retagText = meta[META_KEYS.retag];
    const retag = parseRetag(retagText);
    const retagPut = () => {
      const text = JSON.stringify(retag);
      const st = db.prepare(SQL.retagPut).bind(META_KEYS.retag, text, retagText);
      retagText = text;
      return st;
    };
    if (retag && (retag.coverage != null || retag.aux != null)) {
      out.retag = {};
      for (const pipeline of ["coverage", "aux"]) {
        if (retag[pipeline] == null) continue;
        const next = intOr(retag[pipeline], null), to = intOr(retag.to?.[pipeline], null);
        let rows = [];
        if (next != null && to != null) {
          guard();
          rows = await rowsOf(db.prepare(pipeline === "coverage" ? SQL.q5r : SQL.q5br).bind(next, to, n));
          read += rows.length;
        }
        const { tags, ids } = rows.length ? await derive(rows, pipeline) : { tags: [], ids: [] };
        if (!ids.length) {
          retag[pipeline] = null;
          guard();
          await db.batch([retagPut()]);
          out.retag[pipeline] = 0;
          continue;
        }
        const first = ids[0], last = ids[ids.length - 1];
        guard();
        const current = await rowsOf(db.prepare(pipeline === "coverage" ? SQL.q6cc : SQL.q6ac).bind(JSON.stringify(ids)));
        const gtags = [];
        for (const [item, list] of gradeTags(pipeline, current, groupByItem(tags), reg)) for (const t of list) gtags.push({ p: pipeline, i: item, ...t });
        retag[pipeline] = last >= to ? null : last + 1;
        guard();
        await db.batch([db.prepare(SQL.q13r).bind(pipeline, first, last), ...q13(db, tags, tagger, at),
          db.prepare(SQL.gradeClear).bind(pipeline, JSON.stringify(ids)), ...q13(db, gtags, tagger, at),
          retagPut()]);
        out.retag[pipeline] = ids.length;
        out.tags += tags.length + gtags.length;
      }
    }
  } catch (e) {
    if (!(e instanceof Stop)) throw e;
    out.stopped = "deadline";
  }
  if (!read && !out.retag && !out.stopped) return { ran: false, reason: "idle" };
  out.ms = Math.max(0, clock() - t0);
  return out;
}

// --- Admin route helpers (registry-admin.js: tag_probe, retag dry run). No write. -----------------------
// The tags of supplied (synthetic) or stored rows: [{ pipeline, item_id?, tags: [{ entity_key, role,
// method, matched }] }].
export function probeTags(rows, reg, { catalog = CATALOG } = {}) {
  return rows.map((row) => ({ pipeline: row.pipeline, ...(row.id != null ? { item_id: row.id } : {}),
    tags: tagRow(row, row.pipeline, reg, { catalog }).map((t) => ({ entity_key: t.e, role: t.r, method: t.m, matched: t.x })) }));
}

// The retag of the first n rows of each pipeline from fromId, as counts of non-grade tags that would be
// added and removed. Reads only (Q5/Q5b and Q6t).
export async function retagDryRun(env, reg, { fromId = 0, pipelines = ["coverage", "aux"], n = TAG_BATCH_DEFAULT, catalog = CATALOG } = {}) {
  const out = {};
  for (const pipeline of pipelines) {
    const rows = await rowsOf(env.DB.prepare(pipeline === "coverage" ? SQL.q5 : SQL.q5b).bind(Math.max(0, fromId - 1), n));
    const ids = rows.map((r) => r.id);
    const next = new Set();
    for (const row of rows) for (const t of tagRow(row, pipeline, reg, { catalog })) next.add(`${row.id}|${t.e}|${t.r}|${t.m}`);
    const have = new Set(ids.length ? (await rowsOf(env.DB.prepare(SQL.q6t).bind(pipeline, JSON.stringify(ids)))).map((t) => `${t.item_id}|${t.entity_key}|${t.role}|${t.method}`) : []);
    out[pipeline] = { rows: rows.length, would_add: [...next].filter((k) => !have.has(k)).length, would_remove: [...have].filter((k) => !next.has(k)).length };
  }
  return out;
}

// A probe row as a stored row: coverage rows take the catalog's own ticker or the counterparty's
// first affected ticker unless given; aux rows take entity_key from the caller.
export function probeRow(input, { catalog = CATALOG } = {}) {
  const key = String(input?.source_key ?? "");
  const pipeline = input?.pipeline === "aux" ? "aux" : "coverage";
  const base = { id: null, pipeline, source_key: key, title: String(input?.title ?? ""), url: String(input?.url ?? "") };
  if (pipeline === "aux") {
    const auxEntry = own(catalog.aux?.sources, key) ? catalog.aux.sources[key] : null;
    return { ...base, entity_key: input?.entity_key ?? auxEntry?.entity ?? null, coverage_subject: input?.coverage_subject ? 1 : 0,
      affects: input?.affects ?? (auxEntry?.coverage_subject ? splitList(auxEntry.affects).join(",") : null) };
  }
  const cp = own(catalog.covered?.counterparty, key) ? catalog.covered.counterparty[key] : null;
  const ownT = own(catalog.covered?.sources, key) ? catalog.covered.sources[key] : null;
  return { ...base, ticker: input?.ticker ?? ownT ?? cp?.affects?.[0] ?? null, role: input?.role ?? cp?.role ?? null,
    affects: input?.affects ?? (cp ? (cp.affects || []).join(",") : null) };
}
