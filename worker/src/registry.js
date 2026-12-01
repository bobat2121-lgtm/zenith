// Phase 4 registry: the reader (migration 0026). Read-only: nothing here writes a row.
// Imports only ./lib.js and ./entity-names.js (no fetch, no news-monitor-db).
//
//   bindRegistry(env)            the isolate's last DB, for a later caller with no env. No I/O,
//                                never throws. Called first in zenith-core's request and cron handlers.
//   loadRegistry(env, opts)      the registry of one universe, or null (fail-open). At most one
//                                meta read a minute per DB and universe; a new version reads that
//                                version's shared parts and that universe's edges part only.
//   resolveName, resolveId, trapsOf, resolveRegisterName: lookups over a loaded registry.
//   registryRoute, entityRoute, registryCopyRoute: GET /v1/registry, /v1/entity, /v1/registry/copy.
//
// Registry data feeds no view, gate, rank or grader payload in phase 4 (the routes return it as
// data; nothing reads it to place a card).
import { json, universeOf } from "./lib.js";
import { normalizeName, normalizeRegisterName, idNorm, SCOPE_OF, NAME_KINDS } from "./entity-names.js";

// --- Binding and loading -------------------------------------------------------------------------
let boundDb = null;
export function bindRegistry(env) {
  try { const db = env?.DB; if (db && typeof db === "object") boundDb = db; } catch { /* never throws */ }
}

const UNIVERSE_RE = /^u[0-9]{1,6}$/;
const cache = new WeakMap(); // DB object -> Map(universe -> { checkedAt, version, reg })
let warned = false;
function warnOnce(name) {
  if (warned) return;
  warned = true;
  console.warn("registry unavailable", name);
}

export const SQL = {
  version: "SELECT value FROM meta WHERE key = 'registry_version'",
  parts: "SELECT part, body FROM registry_snapshots WHERE version = ?1 AND (part LIKE 'shared#%' OR part = ?2)",
  copy: "SELECT body FROM registry_snapshots WHERE version = ?1 AND part = 'copy'",
  route: `SELECT key, value FROM meta WHERE key IN ('entity_tag_cov', 'entity_tag_aux', 'entity_tag_grade', 'entity_tag_grade_cov',
    'entity_tag_retag', 'registry_synced_at')`,
  maxIds: "SELECT (SELECT MAX(id) FROM items) AS cov, (SELECT MAX(id) FROM aux_items) AS aux",
  firstCov: "SELECT MIN(id) AS id FROM items INDEXED BY idx_items_seen WHERE nm_first_seen >= ?1",
  firstAux: "SELECT MIN(id) AS id FROM aux_items INDEXED BY aux_items_seen WHERE nm_first_seen >= ?1",
  tags: `SELECT item_id, role, method, matched FROM item_entities
    WHERE entity_key = ?1 AND role = ?2 AND item_id >= ?3 AND +pipeline = ?4 ORDER BY item_id DESC LIMIT 200`,
  rowsCov: `SELECT i.id AS item_id, i.title, i.url, i.nm_first_seen AS first_seen, g.score, g.band FROM items i
    LEFT JOIN grades g ON g.id = i.grade_id AND g.universe_id = ?2
    WHERE i.id IN (SELECT value FROM json_each(?1)) AND i.universe_id = ?2 AND i.nm_first_seen >= ?3`,
  rowsAux: `SELECT i.id AS item_id, i.title, i.url, i.nm_first_seen AS first_seen, g.score, g.band FROM aux_items i
    LEFT JOIN aux_grades g ON g.id = i.grade_id AND g.universe_id = ?2
    WHERE i.id IN (SELECT value FROM json_each(?1)) AND i.universe_id = ?2 AND i.nm_first_seen >= ?3`,
};

// The DB of a call: env.DB when it is an object; a null or undefined env falls back to the bound DB.
function dbOf(env) {
  if (env == null) return boundDb;
  const db = env.DB;
  return db && typeof db === "object" ? db : null;
}

export async function loadRegistry(env, { universe = universeOf({ actor: "cron" }), maxAgeMs = 60_000 } = {}) {
  let db;
  try { db = dbOf(env); } catch { return null; }
  if (!db || typeof universe !== "string" || !UNIVERSE_RE.test(universe)) return null;
  let byUniverse = cache.get(db);
  if (!byUniverse) cache.set(db, (byUniverse = new Map()));
  const entry = byUniverse.get(universe);
  const now = Date.now();
  if (entry && now - entry.checkedAt < maxAgeMs) return entry.reg;
  try {
    const version = (await db.prepare(SQL.version).first())?.value ?? null;
    if (!version) {
      byUniverse.set(universe, { checkedAt: now, version: null, reg: null });
      warnOnce("no version");
      return null;
    }
    if (entry && entry.version === version && entry.reg) {
      entry.checkedAt = now;
      return entry.reg;
    }
    const { results = [] } = await db.prepare(SQL.parts).bind(version, `edges:${universe}`).all();
    const reg = buildRegistry(version, universe, results);
    byUniverse.set(universe, { checkedAt: now, version, reg });
    return reg;
  } catch (e) {
    byUniverse.set(universe, { checkedAt: now, version: null, reg: null });
    warnOnce(e?.name || "Error");
    return null;
  }
}

// --- The in-memory registry of one universe --------------------------------------------------------
const partNo = (p) => Number(String(p).slice(7)) || 0;

// Snapshot rows -> the registry object. Parts: shared#<n> { seed?, parity?, built_at?, entities,
// ids } and edges:<universe> { members, edges }. Ids of another universe's lens are dropped.
export function buildRegistry(version, universe, partRows) {
  const shared = partRows.filter((r) => String(r.part).startsWith("shared#")).sort((a, b) => partNo(a.part) - partNo(b.part)).map((r) => JSON.parse(r.body));
  if (!shared.length) throw new Error("registry: no shared part");
  const edgesRow = partRows.find((r) => r.part === `edges:${universe}`);
  const edgePart = edgesRow ? JSON.parse(edgesRow.body) : { members: [], edges: [] };
  const head = shared[0];
  const entities = new Map();
  const ids = [];
  for (const p of shared) {
    for (const e of p.entities || []) entities.set(e.key, e);
    for (const r of p.ids || []) if (r.lens === "shared" || r.lens === universe) ids.push(r);
  }
  const members = edgePart.members || [];
  const edges = edgePart.edges || [];
  const byName = new Map(); // normalizeName(value) -> [id rows of name kinds]
  const byRegisterName = new Map(); // `${scope}|${full}` -> [register_name rows]
  const byId = new Map(); // `${kind}|${scope}|${norm}` -> [entity keys]
  const negatives = [];
  const push = (m, k, v) => { if (!m.has(k)) m.set(k, []); m.get(k).push(v); };
  for (const r of ids) {
    if (r.kind === "negative_alias") { negatives.push(r); continue; }
    if (r.kind === "trap_note") continue;
    if (NAME_KINDS.includes(r.kind)) {
      const n = normalizeName(r.value);
      if (n) push(byName, n, r);
      if (r.kind === "register_name") push(byRegisterName, `${r.scope}|${r.norm}`, r);
      continue;
    }
    push(byId, `${r.kind}|${r.scope}|${r.norm}`, r.entity_key);
  }
  const reg = {
    version, universe, seed: head.seed || null, parity: head.parity || null, built_at: head.built_at || null,
    entities, ids, members: (role) => members.filter((m) => role == null || m.role === role), memberRows: members, edgeRows: edges,
    byName, byRegisterName, byId, negatives,
  };
  reg.entity = (key) => entityOf(reg, key);
  reg.edges = (from) => edges.filter((e) => e.from_key === from);
  reg.edgesTo = (to) => edges.filter((e) => e.to_key === to);
  reg.resolveName = (name, opts) => resolveName(reg, name, opts);
  reg.resolveId = (kind, value) => resolveId(reg, kind, value);
  reg.trapsOf = (name) => trapsOf(reg, name);
  reg.resolveRegisterName = (register, name) => resolveRegisterName(reg, register, name);
  reg.coveredTicker = (name) => coveredTicker(reg, name);
  reg.counts = () => countsOf(reg);
  return reg;
}

// The entity, following same_as (seed values with the overrides applied) to the end.
function entityOf(reg, key) {
  let e = reg.entities.get(key);
  for (let hops = 0; e && e.same_as && hops < 10; hops++) {
    const next = reg.entities.get(e.same_as);
    if (!next) break;
    e = next;
  }
  return e || null;
}
const finalKey = (reg, key) => entityOf(reg, key)?.key ?? null;

// Negative aliases whose name equals this one (title, any or register scope), as
// [{ scope, near, class, also_entity }].
export function trapsOf(reg, name) {
  if (!reg) return [];
  const full = normalizeRegisterName(name).full;
  const n = normalizeName(name);
  return reg.negatives.filter((r) => r.norm === full || (n && normalizeName(r.value) === n))
    .map((r) => ({ scope: r.scope, near: r.entity_key, class: r.qualifier?.class ?? "off_entity", also_entity: r.qualifier?.also_entity ?? null }));
}

// The kind a resolved name reports, strongest first.
const KIND_RANK = ["legal_name", "register_name", "display_name", "alias", "term"];

// resolveName(reg, name, { scope, context }) -> { key, kind } | { ambiguous: true, candidates } | null.
// Legal, display, alias and register names by normalizeName. A name equal to a negative alias in
// the scope (title or any; or the register) resolves to nothing (a collision trap resolves to its
// other entity). One-token names resolve only with a register scope whose register name matches,
// or a context entity set holding exactly one candidate.
export function resolveName(reg, name, { scope = null, context = null } = {}) {
  if (!reg) return null;
  const n = normalizeName(name);
  if (!n) return null;
  const traps = trapsOf(reg, name).filter((t) => t.scope === "any" || t.scope === "title" || (scope && t.scope === scope));
  const collision = traps.find((t) => t.class === "collision" && t.also_entity);
  if (collision) return { key: finalKey(reg, collision.also_entity) ?? collision.also_entity, kind: "negative_alias" };
  if (traps.length) return null;
  let rows = (reg.byName.get(n) || []).filter((r) => r.kind !== "term" && !r.qualifier?.guard);
  if (scope) {
    const hits = reg.byRegisterName.get(`${scope}|${normalizeRegisterName(name).full}`) || [];
    if (hits.length) rows = hits;
  }
  rows = [...rows].sort((a, b) => KIND_RANK.indexOf(a.kind) - KIND_RANK.indexOf(b.kind));
  const keys = [...new Set(rows.map((r) => finalKey(reg, r.entity_key)).filter(Boolean))];
  if (!keys.length) return null;
  const oneToken = !n.includes(" ");
  const ctx = context ? new Set([...context].map((k) => finalKey(reg, k) ?? k)) : null;
  const inCtx = ctx ? keys.filter((k) => ctx.has(k)) : [];
  const registerHit = scope && rows.some((r) => r.kind === "register_name" && r.scope === scope);
  if (keys.length === 1 && (!oneToken || registerHit || inCtx.length === 1)) {
    return { key: keys[0], kind: rows.find((r) => finalKey(reg, r.entity_key) === keys[0]).kind };
  }
  if (inCtx.length === 1) return { key: inCtx[0], kind: rows.find((r) => finalKey(reg, r.entity_key) === inCtx[0]).kind };
  return { ambiguous: true, candidates: keys.slice(0, 20) };
}

export const resolveRegisterName = (reg, register, name) => resolveName(reg, name, { scope: register });

// resolveId(reg, kind, value) -> entity key or null. The scope is fixed by the kind.
export function resolveId(reg, kind, value) {
  if (!reg || !Object.hasOwn(SCOPE_OF, kind)) return null;
  const keys = reg.byId.get(`${kind}|${SCOPE_OF[kind]}|${idNorm(kind, value)}`) || [];
  return keys.length ? finalKey(reg, keys[0]) : null;
}

// The covered ticker whose ticker, legal name, terms-derived display name or company_names alias
// has the same normalized name (lib.js coveredTicker semantics, over the registry).
export function coveredTicker(reg, name) {
  if (!reg) return null;
  const n = normalizeName(name);
  if (!n) return null;
  const covered = reg.memberRows.filter((m) => m.role === "covered").map((m) => m.entity_key).sort();
  const coveredSet = new Set(covered);
  const hits = new Set();
  for (const r of reg.byName.get(n) || []) {
    if (!coveredSet.has(r.entity_key)) continue;
    if (r.kind === "legal_name" || (r.kind === "display_name" && r.qualifier?.from === "terms") || (r.kind === "alias" && r.qualifier?.from === "company_names")) hits.add(r.entity_key);
  }
  for (const t of covered) if (normalizeName(t) === n) hits.add(t);
  return covered.find((t) => hits.has(t)) ?? null;
}

// Counts by table and kind, the caller's universe for members and edges.
function countsOf(reg) {
  const tally = (rows, f) => {
    const out = {};
    for (const r of rows) out[f(r)] = (out[f(r)] || 0) + 1;
    return Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  };
  return {
    entities: tally([...reg.entities.values()], (e) => e.kind),
    entity_ids: tally(reg.ids, (r) => r.kind),
    universe_entities: tally(reg.memberRows, (m) => m.role),
    entity_edges: tally(reg.edgeRows, (e) => e.kind),
  };
}

// --- Routes ------------------------------------------------------------------------------------------
const TAG_KEYS = { cov: "entity_tag_cov", aux: "entity_tag_aux", grade: "entity_tag_grade", grade_cov: "entity_tag_grade_cov", retag: "entity_tag_retag" };
function cursorValue(v) {
  if (v == null) return null;
  const s = String(v);
  if (/^-?\d+$/.test(s)) return Number(s);
  try { return JSON.parse(s); } catch { return s; }
}

// GET /v1/registry: version, counts (the caller's universe), parity, seed hashes and the tagger's
// cursors and lag. Before the first sync: version null.
export async function registryRoute(env, url, who) {
  const universe = universeOf(who);
  const reg = await loadRegistry(env, { universe });
  const { results = [] } = await env.DB.prepare(SQL.route).all();
  const meta = Object.fromEntries(results.map((r) => [r.key, r.value]));
  const tag_cursors = Object.fromEntries(Object.entries(TAG_KEYS).map(([k, key]) => [k, cursorValue(meta[key])]));
  const tag_lag = { cov: null, aux: null };
  if (typeof tag_cursors.cov === "number" || typeof tag_cursors.aux === "number") {
    const max = await env.DB.prepare(SQL.maxIds).first();
    for (const k of ["cov", "aux"]) if (typeof tag_cursors[k] === "number") tag_lag[k] = Math.max(0, Number(max?.[k] ?? 0) - tag_cursors[k]);
  }
  const seed = reg?.seed ? { nm_sha: reg.seed.nm_sha ?? null, nm_head: reg.seed.nm_head ?? null, public_sha: reg.seed.public_sha ?? null,
    relations_version: reg.seed.relations_version ?? null, scopes: reg.seed.scopes ?? [] } : null;
  return json({
    version: reg?.version ?? null, synced_at: meta.registry_synced_at ?? null, built_at: reg?.built_at ?? null, universe,
    counts: reg ? reg.counts() : null, parity: reg?.parity ?? null, seed, tag_cursors, tag_lag,
  });
}

const KEY_RE = /^[A-Za-z0-9_.-]{1,64}$/;
const ROLES = ["subject", "mention"];
// GET /v1/entity?key=&days=: the caller's universe's items tagged subject or mention for one
// entity, newest first, at most 200 a pipeline and role. title is plain text for the consumer.
export async function entityRoute(env, url, who) {
  const key = url.searchParams.get("key") ?? "";
  if (!KEY_RE.test(key)) return json({ error: "key must be 1-64 characters of letters, digits, _ . -" }, 400);
  const daysRaw = url.searchParams.get("days");
  const days = daysRaw == null || daysRaw === "" ? 7 : Number(daysRaw);
  if (!Number.isInteger(days) || days < 1 || days > 30) return json({ error: "days must be an integer 1-30" }, 400);
  const universe = universeOf(who);
  const since = new Date(Date.now() - days * 86_400_000).toISOString();
  const reg = await loadRegistry(env, { universe });
  const e = reg ? reg.entity(key) : null;
  const items = [];
  for (const [pipeline, first, rowsSql] of [["coverage", SQL.firstCov, SQL.rowsCov], ["aux", SQL.firstAux, SQL.rowsAux]]) {
    const min = (await env.DB.prepare(first).bind(since).first())?.id;
    if (min == null) continue;
    const tags = [];
    for (const role of ROLES) {
      const { results = [] } = await env.DB.prepare(SQL.tags).bind(key, role, min, pipeline).all();
      tags.push(...results);
    }
    if (!tags.length) continue;
    const { results: rows = [] } = await env.DB.prepare(rowsSql).bind(JSON.stringify(tags.map((t) => t.item_id)), universe, since).all();
    const byId = new Map(rows.map((r) => [r.item_id, r]));
    for (const t of tags) {
      const r = byId.get(t.item_id);
      if (!r) continue;
      items.push({ pipeline, item_id: t.item_id, role: t.role, method: t.method, matched: t.matched, title: r.title, url: r.url,
        first_seen: r.first_seen, score: r.score ?? null, band: r.band ?? null });
    }
  }
  items.sort((a, b) => (a.first_seen < b.first_seen ? 1 : a.first_seen > b.first_seen ? -1 : b.item_id - a.item_id));
  return json({ key, universe, days, version: reg?.version ?? null, entity: e ? { key: e.key, kind: e.kind, name: e.name } : null, items });
}

// GET /v1/registry/copy (role registry, admin): the copy part of the current version. An
// If-None-Match equal to the version answers 304 after one statement.
export async function registryCopyRoute(env, url, request) {
  const version = (await env.DB.prepare(SQL.version).first())?.value ?? null;
  if (!version) return json({ error: "no registry version" }, 404);
  const etag = `"${version}"`;
  let inm = null;
  try { inm = request?.headers?.get?.("if-none-match") ?? null; } catch { inm = null; }
  if (inm === etag) return new Response(null, { status: 304, headers: { etag, "cache-control": "no-store" } });
  const row = await env.DB.prepare(SQL.copy).bind(version).first();
  if (!row?.body) return json({ error: "no copy for this version" }, 404);
  return new Response(row.body, { status: 200, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", etag } });
}
