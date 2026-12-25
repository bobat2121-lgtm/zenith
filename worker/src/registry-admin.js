// Phase 4 registry: the writes (POST /v1/admin/registry, admin) and registryEdit, the one write
// path for every later part (origin admin for the admin route, approve:<u>:rec:<id> for
// approvals). Tables of migration 0026 only, plus meta (registry_version, registry_synced_at,
// registry_seed) and the audit row. Never a DELETE of a registry row: a sync retires seed rows
// (retired_at) and the edits write registry_overrides rows; only old snapshot versions are pruned.
//
// Ops:
//   sync     { bundle, dry_run?, force? }  load a loader bundle (scripts/registry-bundle.mjs): seed
//            rows upserted, seed rows of the bundle's scopes that it no longer holds retired. A seed
//            upsert never changes an admin or approve row; a sync never writes registry_overrides.
//   dry_run  { bundle }                    the sync's diff counts; 0 writes
//   add      { entities?, ids?, edges?, parents? }  new rows (origin admin); a key already live
//            with the same kind is kept and its new ids, edges and parents are added; a different
//            kind is 409; a row a sync or a retire removed is brought back
//   retire   { rows }                      the list form (rows as add's `applied`): a retired
//            override per row, nothing deleted
//   guard, text_safe { rows, value }       an id's guard or text_safe override
//   tag_probe { rows }                     the entity tags of up to 50 synthetic rows ({ pipeline,
//            source_key, title, url, ... }) or stored rows ({ pipeline, item_id }); writes nothing
//   retag    { from_id?, pipelines?, dry_run? }  queues a retag (meta entity_tag_retag) that the
//            entity tags cron stage works ENTITY_TAG_BATCH rows a table a tick (tagger.js); this call
//            deletes and writes no tag. dry_run: the tags the first rows would gain and lose; no write
// The universe of every opinion row is the caller's (universeOf(who)); a body cannot choose another.
import { json, nowIso, audit, universeOf, candidateName, CONTROL_RE } from "./lib.js";
import { normalizeName, normalizeRegisterName, idNorm, wordCount, phraseOf, SCOPE_OF, NAME_KINDS, STOPWORDS } from "./entity-names.js";
import { loadRelations } from "./relations.js";
import { loadRegistry } from "./registry.js";
import { auxRoute } from "./aux-route.js";
import { probeTags, probeRow, retagDryRun, tagBatch, SQL as TAG_SQL, META_KEYS } from "./tagger.js";

// Open vocabularies (no CHECK in 0026): validated here; later parts extend the lists in code.
export const ENTITY_KINDS = Object.freeze(["company", "program", "agency", "media", "feed"]);
export const ENTITY_STATUSES = Object.freeze(["public", "private", "subsidiary", "public-pending", "program", "register_only", "media", "unknown"]);
export const MEMBER_ROLES = Object.freeze(["covered", "aux", "key_account"]);
export const EDGE_KINDS = Object.freeze(["rival", "peer", "customer", "supplier", "program", "partner", "channel_partner", "relationship",
  "index_event", "watch", "media"]);
export const ID_KINDS = Object.freeze(["ticker", "cik", "uei", "usdot", "usdot_name", "tax_id", "legistar_client", "lda_id", "register_id",
  "legal_name", "display_name", "alias", "term", "register_name", "negative_alias", "trap_note"]);
export const OVERRIDE_FIELDS = Object.freeze(["same_as", "parent_key", "retired", "text_safe", "guard"]);
export const OPS = Object.freeze(["sync", "add", "retire", "guard", "text_safe", "dry_run", "tag_probe", "retag"]);
// Edge kinds the news-monitor copy carries as routing data (kinds only, each with its universe).
export const AFFECT_KINDS = Object.freeze(["watch", "customer", "program", "channel_partner", "partner", "rival", "peer", "supplier"]);

export const BUNDLE_MAX_BYTES = 2_000_000;
export const CHUNK_ROWS = 500;
export const PART_MAX_BYTES = 450_000;
export const SNAPSHOT_KEEP = 5;
const KEY_RE = /^[A-Za-z0-9_.-]{1,64}$/;
const TICKER_RE = /^[A-Z][A-Z0-9.]{0,9}$/;
const UNIVERSE_RE = /^u[0-9]{1,6}$/;
const SCOPE_RE = /^seed:(shared|u[0-9]{1,6})$/;
const SEED_ORIGIN_RE = /^seed:(shared|u[0-9]{1,6}):[a-z0-9_.-]{1,40}$/;
const APPROVE_RE = /^approve:u[0-9]{1,6}:rec:[0-9]{1,12}$/;
const REGISTER_RE = /^[a-z][a-z0-9_]{1,30}$/;
const DIRECTIONS = ["-", "+", "±"];
const SEP = "\u001f";

// --- Canonical JSON and hashes ---------------------------------------------------------------------
export function canon(v) {
  if (Array.isArray(v)) return `[${v.map(canon).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(",")}}`;
  return JSON.stringify(v ?? null);
}
export async function sha256hex(s) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
// The bundle version: "reg-" + 12 hex over the canonical JSON of everything but the version.
export async function bundleVersion(bundle) {
  const { format, seed, entities, members, ids, edges } = bundle || {};
  return "reg-" + (await sha256hex(canon({ format, seed, entities, members, ids, edges }))).slice(0, 12);
}

// --- Row keys -------------------------------------------------------------------------------------------
export const pkOf = {
  entities: (r) => r.key,
  universe_entities: (r) => [r.universe_id, r.entity_key, r.role].join(SEP),
  entity_ids: (r) => [r.kind, r.scope, r.norm, r.entity_key, r.lens].join(SEP),
  entity_edges: (r) => [r.universe_id, r.from_key, r.kind, r.to_key].join(SEP),
};
// The registry_overrides target_key of a row (0026's text forms).
const idTarget = (r) => [r.kind, r.scope, r.norm, r.entity_key, r.lens].join("|");
const edgeTarget = (r) => [r.universe_id, r.from_key, r.kind, r.to_key].join("|");
const qj = (q) => canon(q && typeof q === "object" && !Array.isArray(q) ? q : {});
const ej = (e) => canon(Array.isArray(e) ? e : []);
const isSeed = (origin) => String(origin ?? "").startsWith("seed:");
const originClass = (origin) => (isSeed(origin) ? "seed" : String(origin ?? "").startsWith("approve:") ? "approve" : "admin");

// --- Statements --------------------------------------------------------------------------------------------
const J = (f) => `json_extract(j.value,'$.${f}')`;
export const SQL = {
  upsert: {
    entities: `INSERT INTO entities (key, kind, name, status, ticker, parent_key, same_as, origin, retired_at, created_at, updated_at)
SELECT ${J("key")}, ${J("kind")}, ${J("name")},
       ${J("status")}, ${J("ticker")}, ${J("parent_key")},
       ${J("same_as")}, ${J("origin")}, NULL, ?2, ?2
FROM json_each(?1) j WHERE true
ON CONFLICT (key) DO UPDATE SET kind = excluded.kind, name = excluded.name, status = excluded.status,
  ticker = excluded.ticker, parent_key = excluded.parent_key, same_as = excluded.same_as,
  origin = excluded.origin, retired_at = NULL, updated_at = excluded.updated_at
WHERE entities.origin LIKE 'seed:%'
  AND (entities.kind IS NOT excluded.kind OR entities.name IS NOT excluded.name OR entities.status IS NOT excluded.status
       OR entities.ticker IS NOT excluded.ticker OR entities.parent_key IS NOT excluded.parent_key
       OR entities.same_as IS NOT excluded.same_as OR entities.retired_at IS NOT NULL)`,
    universe_entities: `INSERT INTO universe_entities (universe_id, entity_key, role, origin, retired_at, created_at, updated_at)
SELECT ${J("universe_id")}, ${J("entity_key")}, ${J("role")}, ${J("origin")}, NULL, ?2, ?2
FROM json_each(?1) j WHERE true
ON CONFLICT (universe_id, entity_key, role) DO UPDATE SET origin = excluded.origin, retired_at = NULL, updated_at = excluded.updated_at
WHERE universe_entities.origin LIKE 'seed:%' AND universe_entities.retired_at IS NOT NULL`,
    entity_ids: `INSERT INTO entity_ids (kind, scope, norm, entity_key, lens, value, qualifier_json, origin, retired_at, created_at, updated_at)
SELECT ${J("kind")}, ${J("scope")}, ${J("norm")}, ${J("entity_key")}, ${J("lens")},
       ${J("value")}, ${J("qualifier_json")}, ${J("origin")}, NULL, ?2, ?2
FROM json_each(?1) j WHERE true
ON CONFLICT (kind, scope, norm, entity_key, lens) DO UPDATE SET value = excluded.value, qualifier_json = excluded.qualifier_json,
  origin = excluded.origin, retired_at = NULL, updated_at = excluded.updated_at
WHERE entity_ids.origin LIKE 'seed:%'
  AND (entity_ids.value IS NOT excluded.value OR entity_ids.qualifier_json IS NOT excluded.qualifier_json OR entity_ids.retired_at IS NOT NULL)`,
    entity_edges: `INSERT INTO entity_edges (universe_id, from_key, kind, to_key, direction, evidence_json, origin, retired_at, created_at, updated_at)
SELECT ${J("universe_id")}, ${J("from_key")}, ${J("kind")}, ${J("to_key")},
       ${J("direction")}, ${J("evidence_json")}, ${J("origin")}, NULL, ?2, ?2
FROM json_each(?1) j WHERE true
ON CONFLICT (universe_id, from_key, kind, to_key) DO UPDATE SET direction = excluded.direction, evidence_json = excluded.evidence_json,
  origin = excluded.origin, retired_at = NULL, updated_at = excluded.updated_at
WHERE entity_edges.origin LIKE 'seed:%'
  AND (entity_edges.direction IS NOT excluded.direction OR entity_edges.evidence_json IS NOT excluded.evidence_json OR entity_edges.retired_at IS NOT NULL)`,
  },
  // Seed rows of the synced scopes (?2: the 'seed:<scope>:' prefixes) that the bundle no longer
  // holds (?3: the bundle's keys in the table's text form) are retired, never deleted.
  retire: {
    entities: `UPDATE entities SET retired_at = ?1, updated_at = ?1
WHERE retired_at IS NULL AND origin LIKE 'seed:%'
  AND EXISTS (SELECT 1 FROM json_each(?2) p WHERE substr(entities.origin, 1, length(p.value)) = p.value)
  AND key NOT IN (SELECT value FROM json_each(?3))`,
    universe_entities: `UPDATE universe_entities SET retired_at = ?1, updated_at = ?1
WHERE retired_at IS NULL AND origin LIKE 'seed:%'
  AND EXISTS (SELECT 1 FROM json_each(?2) p WHERE substr(universe_entities.origin, 1, length(p.value)) = p.value)
  AND (universe_id || char(31) || entity_key || char(31) || role) NOT IN (SELECT value FROM json_each(?3))`,
    entity_ids: `UPDATE entity_ids SET retired_at = ?1, updated_at = ?1
WHERE retired_at IS NULL AND origin LIKE 'seed:%'
  AND EXISTS (SELECT 1 FROM json_each(?2) p WHERE substr(entity_ids.origin, 1, length(p.value)) = p.value)
  AND (kind || char(31) || scope || char(31) || norm || char(31) || entity_key || char(31) || lens) NOT IN (SELECT value FROM json_each(?3))`,
    entity_edges: `UPDATE entity_edges SET retired_at = ?1, updated_at = ?1
WHERE retired_at IS NULL AND origin LIKE 'seed:%'
  AND EXISTS (SELECT 1 FROM json_each(?2) p WHERE substr(entity_edges.origin, 1, length(p.value)) = p.value)
  AND (universe_id || char(31) || from_key || char(31) || kind || char(31) || to_key) NOT IN (SELECT value FROM json_each(?3))`,
  },
  read: {
    entities: "SELECT key, kind, name, status, ticker, parent_key, same_as, origin, retired_at FROM entities",
    universe_entities: "SELECT universe_id, entity_key, role, origin, retired_at FROM universe_entities",
    entity_ids: "SELECT kind, scope, norm, entity_key, lens, value, qualifier_json, origin, retired_at FROM entity_ids",
    entity_edges: "SELECT universe_id, from_key, kind, to_key, direction, evidence_json, origin, retired_at FROM entity_edges",
    overrides: "SELECT target_kind, target_key, field, value, universe_id, origin FROM registry_overrides WHERE retired_at IS NULL",
  },
  runtimeKeys: "SELECT entity_key, MAX(entity_name) AS name, MAX(status) AS status FROM aux_items GROUP BY entity_key LIMIT 2000",
  meta: "SELECT key, value FROM meta WHERE key IN ('registry_version', 'registry_seed')",
  snapshot: "INSERT INTO registry_snapshots (version, part, body, sha256, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (version, part) DO NOTHING",
  prune: `DELETE FROM registry_snapshots WHERE version NOT IN (SELECT version FROM registry_snapshots GROUP BY version ORDER BY MAX(created_at) DESC LIMIT ${SNAPSHOT_KEEP})`,
  metaPut: "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  // add: a new row is inserted; a row a sync retired is brought back as the add's row (its origin
  // becomes admin or approve, so no later sync retires it); a live row is left as it is.
  addEntities: `INSERT INTO entities (key, kind, name, status, ticker, parent_key, same_as, origin, retired_at, created_at, updated_at)
SELECT ${J("key")}, ${J("kind")}, ${J("name")}, ${J("status")}, ${J("ticker")}, NULL, NULL, ?2, NULL, ?3, ?3
FROM json_each(?1) j WHERE true
ON CONFLICT (key) DO UPDATE SET name = excluded.name, status = excluded.status, ticker = excluded.ticker,
  parent_key = NULL, same_as = NULL, origin = excluded.origin, retired_at = NULL, updated_at = excluded.updated_at
WHERE entities.retired_at IS NOT NULL AND entities.kind = excluded.kind`,
  addIds: `INSERT INTO entity_ids (kind, scope, norm, entity_key, lens, value, qualifier_json, origin, retired_at, created_at, updated_at)
SELECT ${J("kind")}, ${J("scope")}, ${J("norm")}, ${J("entity_key")}, ${J("lens")}, ${J("value")}, ${J("qualifier_json")}, ?2, NULL, ?3, ?3
FROM json_each(?1) j WHERE true
ON CONFLICT (kind, scope, norm, entity_key, lens) DO UPDATE SET value = excluded.value, qualifier_json = excluded.qualifier_json,
  origin = excluded.origin, retired_at = NULL, updated_at = excluded.updated_at
WHERE entity_ids.retired_at IS NOT NULL`,
  addEdges: `INSERT INTO entity_edges (universe_id, from_key, kind, to_key, direction, evidence_json, origin, retired_at, created_at, updated_at)
SELECT ${J("universe_id")}, ${J("from_key")}, ${J("kind")}, ${J("to_key")}, ${J("direction")}, ${J("evidence_json")}, ?2, NULL, ?3, ?3
FROM json_each(?1) j WHERE true
ON CONFLICT (universe_id, from_key, kind, to_key) DO UPDATE SET direction = excluded.direction, evidence_json = excluded.evidence_json,
  origin = excluded.origin, retired_at = NULL, updated_at = excluded.updated_at
WHERE entity_edges.retired_at IS NOT NULL`,
  override: `INSERT INTO registry_overrides (target_kind, target_key, field, value, universe_id, origin, at, retired_at)
SELECT ${J("target_kind")}, ${J("target_key")}, ${J("field")}, ${J("value")}, ${J("universe_id")}, ?2, ?3, NULL
FROM json_each(?1) j WHERE true
ON CONFLICT (target_kind, target_key, field) DO UPDATE SET value = excluded.value, universe_id = excluded.universe_id,
  origin = excluded.origin, at = excluded.at, retired_at = NULL`,
  liveEntities: "SELECT key, kind, retired_at FROM entities WHERE key IN (SELECT value FROM json_each(?1))",
  idsByNorm: "SELECT kind, scope, norm, entity_key, lens, retired_at FROM entity_ids WHERE norm IN (SELECT value FROM json_each(?1))",
  edgesFrom: "SELECT from_key, kind, to_key, retired_at FROM entity_edges WHERE universe_id = ?1 AND from_key IN (SELECT value FROM json_each(?2))",
  retiredOverrides: "SELECT target_kind, target_key, value FROM registry_overrides WHERE field = 'retired' AND retired_at IS NULL",
};
const TABLES = ["entities", "universe_entities", "entity_ids", "entity_edges"];

// --- Validation ------------------------------------------------------------------------------------------
const isObj = (v) => v && typeof v === "object" && !Array.isArray(v);
const str = (v, max = 200) => typeof v === "string" && v.trim() !== "" && v.length <= max && !CONTROL_RE.test(v);
const universesOf = (scopes) => scopes.map((s) => s.slice(5)).filter((u) => UNIVERSE_RE.test(u));
function scopeForKind(kind, scope) {
  if (Object.hasOwn(SCOPE_OF, kind)) return scope === SCOPE_OF[kind] ? scope : null;
  if (kind === "register_name" || kind === "register_id") return REGISTER_RE.test(String(scope)) ? scope : null;
  if (kind === "negative_alias") return scope === "title" || scope === "any" || REGISTER_RE.test(String(scope)) ? scope : null;
  if (kind === "trap_note") return scope === "title" ? scope : null;
  return null;
}
// Every name an entity or a name-kind id carries, for the person-name check.
const NAMEISH = new Set([...NAME_KINDS, "negative_alias", "trap_note", "usdot_name"]);
async function personHits(values, hashes) {
  if (!hashes?.length) return [];
  const set = new Set(hashes);
  const out = [];
  for (const v of values) {
    const { full, parts } = normalizeRegisterName(v);
    for (const p of [full, ...parts]) if (p && set.has(await sha256hex(p))) { out.push(v); break; }
  }
  return out;
}

// bundle -> { ok, problems }. live: { entities: Map } of the current table (edge ends and same_as
// may name a live entity outside the bundle's scopes).
export async function validateBundle(bundle, live = { entities: new Map() }) {
  const problems = [];
  const bad = (p) => { if (problems.length < 50) problems.push(p); };
  if (!isObj(bundle)) return { ok: false, problems: ["bundle must be an object"] };
  if (bundle.format !== 2) bad("format must be 2");
  for (const t of ["entities", "members", "ids", "edges"]) if (!Array.isArray(bundle[t])) bad(`${t} must be an array`);
  if (!isObj(bundle.seed) || !Array.isArray(bundle.seed.scopes) || !bundle.seed.scopes.length) bad("seed.scopes must be a non-empty array");
  if (problems.length) return { ok: false, problems };
  if (JSON.stringify(bundle).length > BUNDLE_MAX_BYTES) bad(`bundle over ${BUNDLE_MAX_BYTES} bytes`);
  if (bundle.version !== (await bundleVersion(bundle))) bad("version does not match the bundle's content");
  const scopes = bundle.seed.scopes;
  for (const s of scopes) if (!SCOPE_RE.test(String(s))) bad(`scope ${JSON.stringify(s)} is not seed:shared or seed:u<n>`);
  const universes = new Set(universesOf(scopes));
  const inScope = (origin) => SEED_ORIGIN_RE.test(String(origin)) && scopes.some((s) => String(origin).startsWith(`${s}:`));
  const keys = new Set();
  const tickers = new Map();
  for (const e of bundle.entities) {
    if (!isObj(e) || !KEY_RE.test(String(e.key))) { bad(`entity key ${JSON.stringify(e?.key)}`); continue; }
    if (keys.has(e.key)) bad(`entity ${e.key} twice`);
    keys.add(e.key);
    if (!ENTITY_KINDS.includes(e.kind)) bad(`entity ${e.key}: kind ${e.kind}`);
    if (!ENTITY_STATUSES.includes(e.status)) bad(`entity ${e.key}: status ${e.status}`);
    if (!str(e.name)) bad(`entity ${e.key}: name`);
    if (e.ticker != null && !TICKER_RE.test(String(e.ticker))) bad(`entity ${e.key}: ticker`);
    if (e.ticker != null) { if (tickers.has(e.ticker)) bad(`ticker ${e.ticker} on two entities`); tickers.set(e.ticker, e.key); }
    if (!inScope(e.origin)) bad(`entity ${e.key}: origin outside the bundle's scopes`);
  }
  const known = (k) => keys.has(k) || live.entities.has(k);
  for (const e of bundle.entities) {
    for (const f of ["same_as", "parent_key"]) if (e?.[f] != null && !known(e[f])) bad(`entity ${e.key}: ${f} ${e[f]} is not an entity`);
  }
  const memberKeys = new Set();
  for (const m of bundle.members) {
    if (!isObj(m) || !universes.has(m.universe_id)) { bad(`member ${m?.entity_key}: universe ${m?.universe_id} not in the scopes`); continue; }
    if (!MEMBER_ROLES.includes(m.role)) bad(`member ${m.entity_key}: role ${m.role}`);
    if (!known(m.entity_key)) bad(`member ${m.entity_key} is not an entity`);
    if (!String(m.origin).startsWith(`seed:${m.universe_id}:`) || !inScope(m.origin)) bad(`member ${m.entity_key}: origin`);
    const pk = pkOf.universe_entities(m);
    if (memberKeys.has(pk)) bad(`member ${m.entity_key} ${m.role} twice`);
    memberKeys.add(pk);
  }
  const idKeys = new Set();
  const byKindNorm = new Map();
  const positives = new Map(); // entity -> Set(scope|full)
  for (const r of bundle.ids) {
    if (!isObj(r) || !ID_KINDS.includes(r.kind)) { bad(`id kind ${r?.kind}`); continue; }
    if (scopeForKind(r.kind, r.scope) == null) bad(`id ${r.kind}: scope ${r.scope}`);
    if (!known(r.entity_key)) bad(`id ${r.kind}: entity ${r.entity_key} is not an entity`);
    if (!str(r.value, 300)) bad(`id ${r.kind} of ${r.entity_key}: value`);
    if (r.norm !== idNorm(r.kind, r.value) || !r.norm) bad(`id ${r.kind} of ${r.entity_key}: norm does not match its value`);
    if (r.lens !== "shared" && !universes.has(r.lens)) bad(`id ${r.kind} of ${r.entity_key}: lens ${r.lens}`);
    if (!inScope(r.origin) || (r.lens !== "shared" && !String(r.origin).startsWith(`seed:${r.lens}:`))) bad(`id ${r.kind} of ${r.entity_key}: origin`);
    if (r.qualifier != null && !isObj(r.qualifier)) bad(`id ${r.kind} of ${r.entity_key}: qualifier`);
    const pk = pkOf.entity_ids(r);
    if (idKeys.has(pk)) bad(`id ${r.kind} ${r.norm} of ${r.entity_key} twice`);
    idKeys.add(pk);
    if (r.kind === "lda_id" || r.kind === "uei" || r.kind === "ticker") {
      const k = `${r.kind}|${r.scope}|${r.norm}`;
      if (byKindNorm.has(k) && byKindNorm.get(k) !== r.entity_key) bad(`${r.kind} ${r.norm} on two entities`);
      byKindNorm.set(k, r.entity_key);
    }
    if (NAME_KINDS.includes(r.kind)) {
      if (!positives.has(r.entity_key)) positives.set(r.entity_key, new Set());
      positives.get(r.entity_key).add(`${r.kind === "register_name" ? r.scope : "any"}|${normalizeRegisterName(r.value).full}`);
    }
  }
  for (const r of bundle.ids) {
    if (r?.kind !== "negative_alias") continue;
    const own = positives.get(r.entity_key) || new Set();
    const scope = r.scope === "title" ? "any" : r.scope;
    if (own.has(`${scope}|${r.norm}`) || (r.scope === "title" && own.has(`any|${r.norm}`))) bad(`negative alias of ${r.entity_key} equals one of its own names`);
  }
  const edgeKeys = new Set();
  for (const e of bundle.edges) {
    if (!isObj(e) || !universes.has(e.universe_id)) { bad(`edge ${e?.from_key}->${e?.to_key}: universe ${e?.universe_id} not in the scopes`); continue; }
    if (!EDGE_KINDS.includes(e.kind)) bad(`edge ${e.from_key}->${e.to_key}: kind ${e.kind}`);
    if (!known(e.from_key) || !known(e.to_key)) bad(`edge ${e.from_key}->${e.to_key}: an end is not an entity`);
    if (e.direction != null && !DIRECTIONS.includes(e.direction)) bad(`edge ${e.from_key}->${e.to_key}: direction`);
    if (e.evidence != null && !Array.isArray(e.evidence)) bad(`edge ${e.from_key}->${e.to_key}: evidence`);
    if (!String(e.origin).startsWith(`seed:${e.universe_id}:`) || !inScope(e.origin)) bad(`edge ${e.from_key}->${e.to_key}: origin`);
    const pk = pkOf.entity_edges(e);
    if (edgeKeys.has(pk)) bad(`edge ${e.from_key} ${e.kind} ${e.to_key} twice`);
    edgeKeys.add(pk);
  }
  const names = [...bundle.entities.map((e) => e?.name), ...bundle.ids.filter((r) => NAMEISH.has(r?.kind)).map((r) => r.value)].filter((v) => typeof v === "string");
  if ((await personHits(names, bundle.seed.person_hashes)).length) bad("a name matches a person-name hash");
  return { ok: problems.length === 0, problems };
}

// --- Parity with the files-backed relations (seed rows, before overrides) ------------------------------------
// Phase 3's Relations (relations.js loadRelations, the files basis) against the same answers built
// from the bundle's seed edges, for every covered ticker: competitorsOf (entity, via, direction)
// and keyAccountsOf (name, kind), and the relations version the bundle was built from.
// -> { status: "ok" | "fail" | "skipped" (the bundle holds no rows of this universe), diffs }.
export function relationsParity(bundle, { relations = null, universe = "u1" } = {}) {
  const diffs = [];
  const diff = (d) => { if (diffs.length < 20) diffs.push(d); };
  // Only a bundle that carries this universe's opinion rows is compared (the files are its relations).
  if (!(bundle?.seed?.scopes || []).includes(`seed:${universe}`)) return { status: "skipped", diffs };
  const rel = relations ?? loadRelations();
  if (bundle?.seed?.relations_version !== rel.version) diff("relations_version");
  const edges = (bundle?.edges || []).filter((e) => e.universe_id === universe);
  const ev = (e) => (Array.isArray(e.evidence) ? e.evidence : []);
  for (const t of rel.tickers) {
    const from = edges.filter((e) => e.from_key === t);
    const sign = new Map(from.filter((e) => e.kind === "peer").map((e) => [e.to_key, e.direction]));
    const got = new Map();
    const add = (entity, via) => { if (!got.has(entity)) got.set(entity, new Set()); got.get(entity).add(via); };
    for (const e of from) {
      if (e.kind === "peer" && ev(e).some((x) => x?.basis === "rubric/peers.json")) add(e.to_key, "peers");
      if (e.kind === "rival" && ev(e).some((x) => typeof x?.key === "string")) add(e.to_key, "rivals");
      if (e.kind === "rival" && ev(e).some((x) => String(x?.basis ?? "").startsWith("covered.json:"))) add(e.to_key, "counterparty");
    }
    const mine = [...got].map(([k, via]) => `${k}|${[...via].sort().join(",")}|${sign.get(k) || "-"}`).sort();
    const theirs = [...rel.competitorsOf(t)].map(([k, e]) => `${k}|${[...e.via].sort().join(",")}|${e.direction}`).sort();
    if (mine.length !== theirs.length || mine.some((x, i) => x !== theirs[i])) diff(`competitorsOf ${t}`);
    const accounts = from.flatMap((e) => ev(e).filter((x) => x?.basis === "rubric/key-accounts.json" && x.name).map((x) => `${x.name}|${x.kind ?? null}`)).sort();
    const want = rel.keyAccountsOf(t).map((a) => `${a.name}|${a.kind ?? null}`).sort();
    if (accounts.length !== want.length || accounts.some((x, i) => x !== want[i])) diff(`keyAccountsOf ${t}`);
  }
  return { status: diffs.length ? "fail" : "ok", diffs };
}

// --- Reading the tables ---------------------------------------------------------------------------------------
async function readAll(db) {
  const out = {};
  for (const t of TABLES) out[t] = (await db.prepare(SQL.read[t]).all()).results || [];
  out.overrides = (await db.prepare(SQL.read.overrides).all()).results || [];
  return out;
}
async function readMeta(db) {
  const { results = [] } = await db.prepare(SQL.meta).all();
  const m = Object.fromEntries(results.map((r) => [r.key, r.value]));
  let seedMeta = null;
  try { seedMeta = m.registry_seed ? JSON.parse(m.registry_seed) : null; } catch { seedMeta = null; }
  return { version: m.registry_version ?? null, seedMeta };
}
const parseJson = (s, dflt) => { try { const v = JSON.parse(s); return v ?? dflt; } catch { return dflt; } };

// --- The snapshot ---------------------------------------------------------------------------------------------
// Tables plus overrides -> the model the parts and the copy are built from: live rows only, with
// same_as, parent_key, guard and text_safe overrides applied and retired overrides removed.
// An override is in force when its value is set and not "0", "false" or "" (a cancelled retire is "0").
const truthy = (o) => o != null && o.value != null && o.value !== "0" && o.value !== "false" && o.value !== "";
export function snapshotModel(rows) {
  const ov = new Map();
  for (const o of rows.overrides || []) ov.set(`${o.target_kind}|${o.target_key}|${o.field}`, o);
  const get = (kind, key, field) => ov.get(`${kind}|${key}|${field}`);
  const entities = [];
  for (const e of rows.entities || []) {
    if (e.retired_at || truthy(get("entity", e.key, "retired"))) continue;
    const sameAs = get("entity", e.key, "same_as"), parent = get("entity", e.key, "parent_key");
    entities.push({ key: e.key, kind: e.kind, name: e.name, status: e.status, ticker: e.ticker ?? null,
      parent_key: parent ? parent.value : e.parent_key ?? null, same_as: sameAs ? sameAs.value : e.same_as ?? null, origin: e.origin });
  }
  entities.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const live = new Set(entities.map((e) => e.key));
  const ids = [];
  for (const r of rows.entity_ids || []) {
    if (r.retired_at || !live.has(r.entity_key)) continue;
    const t = idTarget(r);
    if (truthy(get("id", t, "retired"))) continue;
    const qualifier = parseJson(r.qualifier_json, {});
    for (const f of ["guard", "text_safe"]) { const o = get("id", t, f); if (o) qualifier[f] = truthy(o); }
    ids.push({ kind: r.kind, scope: r.scope, norm: r.norm, entity_key: r.entity_key, lens: r.lens, value: r.value, qualifier, origin: r.origin });
  }
  ids.sort((a, b) => (pkOf.entity_ids(a) < pkOf.entity_ids(b) ? -1 : 1));
  const members = (rows.universe_entities || []).filter((m) => !m.retired_at && live.has(m.entity_key))
    .map((m) => ({ universe_id: m.universe_id, entity_key: m.entity_key, role: m.role, origin: m.origin }))
    .sort((a, b) => (pkOf.universe_entities(a) < pkOf.universe_entities(b) ? -1 : 1));
  const edges = (rows.entity_edges || []).filter((e) => !e.retired_at && live.has(e.from_key) && live.has(e.to_key) && !truthy(get("edge", edgeTarget(e), "retired")))
    .map((e) => ({ universe_id: e.universe_id, from_key: e.from_key, kind: e.kind, to_key: e.to_key, direction: e.direction ?? null,
      basis: [...new Set(parseJson(e.evidence_json, []).map((x) => x?.basis).filter((b) => typeof b === "string"))], origin: e.origin }))
    .sort((a, b) => (pkOf.entity_edges(a) < pkOf.entity_edges(b) ? -1 : 1));
  return { entities, ids, members, edges };
}

// The news-monitor copy: register entities, register traps, machine-safe names of non-feed
// entities and the routing edges by universe. No status, membership, evidence, terms or notes.
const REGISTER_ID_KINDS = ["register_name", "lda_id", "register_id"];
const BY_KIND = ["uei", "usdot", "usdot_name", "tax_id", "cik", "legistar_client"];
export function buildCopy(model, { version, generatedAt, nmSha }) {
  const byEntity = new Map();
  for (const r of model.ids) { if (!byEntity.has(r.entity_key)) byEntity.set(r.entity_key, []); byEntity.get(r.entity_key).push(r); }
  const watchTo = new Map();
  for (const e of model.edges) if (e.kind === "watch" && e.universe_id === "u1") { if (!watchTo.has(e.to_key)) watchTo.set(e.to_key, []); watchTo.get(e.to_key).push(e.from_key); }
  const register_entities = {}, entities = {}, affects = {};
  for (const e of model.entities) {
    const rows = (byEntity.get(e.key) || []).filter((r) => r.lens === "shared");
    const reg = rows.filter((r) => REGISTER_ID_KINDS.includes(r.kind) || (BY_KIND.includes(r.kind) && r.kind !== "uei" && r.kind !== "cik"));
    if (reg.length || watchTo.has(e.key)) {
      const out = { name: e.name, ticker: e.ticker, affects: [...new Set(watchTo.get(e.key) || [])].sort() };
      for (const r of rows.filter((x) => x.kind === "register_name" || x.kind === "lda_id" || x.kind === "register_id")) {
        const register = r.kind === "lda_id" ? "lda" : r.scope;
        out[register] ??= { names: [], ids: [] };
        if (r.kind === "register_name") {
          const n = { name: r.value };
          for (const q of ["state", "min_effective"]) if (r.qualifier?.[q] != null) n[q] = r.qualifier[q];
          out[register].names.push(n);
        } else out[register].ids.push(/^\d+$/.test(r.norm) ? Number(r.norm) : r.norm);
      }
      const byKind = {};
      for (const r of rows.filter((x) => BY_KIND.includes(x.kind))) (byKind[r.kind] ??= []).push(r.value);
      out.ids_by_kind = byKind;
      const nonSeed = reg.find((r) => !isSeed(r.origin));
      out.origin = originClass(nonSeed ? nonSeed.origin : e.origin);
      register_entities[e.key] = out;
    }
    if (e.kind === "feed") continue;
    const names = rows.filter((r) => (r.kind === "register_name")
      || ((r.kind === "legal_name" || r.kind === "display_name" || r.kind === "alias") && !r.qualifier?.guard && (wordCount(phraseOf(r.value)) >= 2 || r.qualifier?.text_safe))
      || (r.qualifier?.text_safe && NAME_KINDS.includes(r.kind) && r.kind !== "term" && !r.qualifier?.guard))
      .map((r) => ({ kind: r.kind, value: r.value }));
    const hasId = rows.some((r) => ["ticker", "cik", "uei", "usdot", "tax_id", "lda_id", "register_id", "legistar_client"].includes(r.kind));
    if (names.length || hasId) entities[e.key] = { name: e.name, ticker: e.ticker, kind: e.kind, parent_key: e.parent_key, same_as: e.same_as, names };
  }
  const register_traps = model.ids.filter((r) => r.kind === "negative_alias" && r.scope !== "title" && r.lens === "shared").map((r) => {
    const t = { full: r.norm, spellings: Array.isArray(r.qualifier?.spellings) ? r.qualifier.spellings : [r.value], register: r.scope, near: r.entity_key,
      class: r.qualifier?.class ?? "off_entity", ids: Array.isArray(r.qualifier?.ids) ? r.qualifier.ids : [], search: r.qualifier?.search ?? null };
    if (r.qualifier?.also_entity) t.also_entity = r.qualifier.also_entity;
    t.origin = originClass(r.origin);
    return t;
  });
  for (const e of model.edges) if (AFFECT_KINDS.includes(e.kind)) (affects[e.to_key] ??= []).push({ ticker: e.from_key, kind: e.kind, u: e.universe_id });
  return { format: 2, version, generated_at: generatedAt, nm_sha: nmSha ?? null, register_entities, register_traps, entities, affects };
}

// The parts of one registry version: shared#<n> (entities and ids, each part under
// PART_MAX_BYTES), edges:<universe> (membership and edges, no evidence text). version = "reg-" +
// 12 hex over the parts, so an unchanged registry keeps its version.
export async function buildParts(model, { seed, parity }) {
  const shared = [];
  let cur = { entities: [], ids: [] }, size = 0;
  const flush = () => { shared.push(cur); cur = { entities: [], ids: [] }; size = 0; };
  for (const [list, rows] of [["entities", model.entities], ["ids", model.ids]]) {
    for (const r of rows) {
      const n = JSON.stringify(r).length + 1;
      if (size + n > PART_MAX_BYTES && (cur.entities.length || cur.ids.length)) flush();
      cur[list].push(r);
      size += n;
    }
  }
  flush();
  const parts = shared.map((p, i) => ({ part: `shared#${i}`, body: canon(i === 0 ? { format: 2, seed: seed ?? null, parity: parity ?? null, of: shared.length, ...p } : { format: 2, of: shared.length, ...p }) }));
  const universes = [...new Set([...model.members.map((m) => m.universe_id), ...model.edges.map((e) => e.universe_id)])].sort();
  for (const u of universes) {
    parts.push({ part: `edges:${u}`, body: canon({ format: 2, universe: u, members: model.members.filter((m) => m.universe_id === u),
      edges: model.edges.filter((e) => e.universe_id === u) }) });
  }
  const version = "reg-" + (await sha256hex(parts.map((p) => `${p.part}\n${p.body}`).join("\n"))).slice(0, 12);
  return { version, parts };
}

// Rebuilds the snapshot from the tables; writes the parts (and the copy) of a new version, prunes
// to SNAPSHOT_KEEP versions, then meta last. Returns { version, changed }.
async function writeSnapshot(db, { seedMeta, prior, synced }) {
  const rows = await readAll(db);
  const model = snapshotModel(rows);
  const { version, parts } = await buildParts(model, { seed: seedMeta?.seed ?? null, parity: seedMeta?.parity ?? null });
  const now = nowIso();
  if (version === prior && !synced) return { version, changed: false, model };
  if (version !== prior) {
    const copy = canon(buildCopy(model, { version, generatedAt: now, nmSha: seedMeta?.seed?.nm_sha ?? null }));
    const all = [...parts, { part: "copy", body: copy }];
    const stmts = [];
    for (const p of all) stmts.push(db.prepare(SQL.snapshot).bind(version, p.part, p.body, await sha256hex(p.body), now));
    stmts.push(db.prepare(SQL.prune));
    await db.batch(stmts);
  }
  const meta = [db.prepare(SQL.metaPut).bind("registry_version", version)];
  if (synced) {
    meta.push(db.prepare(SQL.metaPut).bind("registry_synced_at", now));
    meta.push(db.prepare(SQL.metaPut).bind("registry_seed", JSON.stringify(seedMeta)));
  }
  await db.batch(meta);
  return { version, changed: version !== prior, model };
}

// --- sync ------------------------------------------------------------------------------------------------------
const MANAGED_HEX = /^managed_[0-9a-f]{32}$/;
// Runtime aux keys (live aux_items.entity_key values outside the bundle): status unknown, kind
// media for media_*, else company; their humanized names never become ids. A key equal to a
// known ticker in lower case, or equal to a bundle key once underscores are removed, gets same_as.
export function runtimeRows(bundle, keys) {
  const scopes = bundle.seed.scopes;
  if (!scopes.includes("seed:shared")) return { entities: [], members: [] };
  const have = new Set(bundle.entities.map((e) => e.key));
  const byTicker = new Map(bundle.entities.filter((e) => e.ticker).map((e) => [e.ticker.toLowerCase(), e.key]));
  const byFlat = new Map(bundle.entities.map((e) => [e.key.replace(/_/g, ""), e.key]));
  const entities = [], members = [];
  for (const r of keys) {
    const key = String(r.entity_key ?? "");
    if (!KEY_RE.test(key) || have.has(key) || MANAGED_HEX.test(key)) continue;
    have.add(key);
    const target = byTicker.get(key) ?? (byFlat.get(key.replace(/_/g, "")) !== key ? byFlat.get(key.replace(/_/g, "")) : undefined) ?? null;
    const name = typeof r.name === "string" && r.name.trim() && !CONTROL_RE.test(r.name) ? r.name.trim().slice(0, 200) : key;
    entities.push({ key, kind: key.startsWith("media_") ? "media" : "company", name, status: "unknown", ticker: null, parent_key: null, same_as: target, origin: "seed:shared:runtime" });
    for (const u of universesOf(scopes)) members.push({ universe_id: u, entity_key: key, role: "aux", origin: `seed:${u}:runtime` });
  }
  return { entities, members };
}

const desiredRow = {
  entities: (e) => ({ key: e.key, kind: e.kind, name: e.name, status: e.status, ticker: e.ticker ?? null, parent_key: e.parent_key ?? null, same_as: e.same_as ?? null, origin: e.origin }),
  universe_entities: (m) => ({ universe_id: m.universe_id, entity_key: m.entity_key, role: m.role, origin: m.origin }),
  entity_ids: (r) => ({ kind: r.kind, scope: r.scope, norm: r.norm, entity_key: r.entity_key, lens: r.lens, value: r.value, qualifier_json: qj(r.qualifier), origin: r.origin }),
  entity_edges: (e) => ({ universe_id: e.universe_id, from_key: e.from_key, kind: e.kind, to_key: e.to_key, direction: e.direction ?? null, evidence_json: ej(e.evidence), origin: e.origin }),
};
// The columns whose difference makes the upsert write (its WHERE).
const COMPARED = {
  entities: ["kind", "name", "status", "ticker", "parent_key", "same_as"],
  universe_entities: [],
  entity_ids: ["value", "qualifier_json"],
  entity_edges: ["direction", "evidence_json"],
};

// The sync's plan: per table, the rows to write and the counts.
function planSync(desired, current, prefixes) {
  const plan = {};
  for (const t of TABLES) {
    const cur = new Map((current[t] || []).map((r) => [pkOf[t](r), r]));
    const want = new Map(desired[t].map((r) => [pkOf[t](r), r]));
    const write = [];
    let insert = 0, update = 0, kept = 0, retire = 0;
    for (const [pk, r] of want) {
      const c = cur.get(pk);
      if (!c) { insert++; write.push(r); continue; }
      if (!isSeed(c.origin)) { kept++; continue; }
      if (c.retired_at != null || COMPARED[t].some((f) => (c[f] ?? null) !== (r[f] ?? null))) { update++; write.push(r); }
    }
    for (const [pk, c] of cur) {
      if (c.retired_at == null && isSeed(c.origin) && prefixes.some((p) => String(c.origin).startsWith(p)) && !want.has(pk)) retire++;
    }
    plan[t] = { write, insert, update, kept, retire, keep: [...want.keys()] };
  }
  return plan;
}
const countsBy = (rows, f) => { const o = {}; for (const r of rows) o[f(r)] = (o[f(r)] || 0) + 1; return o; };

async function sync(env, body, who, deps) {
  const db = env.DB;
  const bundle = body?.bundle;
  const dryRun = body?.op === "dry_run" || body?.dry_run === true;
  const force = body?.force === true;
  const current = await readAll(db);
  const liveEntities = new Map(current.entities.filter((e) => !e.retired_at).map((e) => [e.key, e]));
  const v = await validateBundle(bundle, { entities: liveEntities });
  if (!v.ok) return json({ error: "bundle refused", problems: v.problems }, 400);
  const scopes = bundle.seed.scopes;
  if (scopes.includes("seed:shared") && !force) {
    const liveShared = current.entities.filter((e) => !e.retired_at && String(e.origin).startsWith("seed:shared:") && e.origin !== "seed:shared:runtime").length;
    if (liveShared > 0 && bundle.entities.filter((e) => String(e.origin).startsWith("seed:shared:")).length < 0.95 * liveShared) {
      return json({ error: "a seed:shared bundle must carry at least 95% of the live shared entities (force to override)" }, 400);
    }
  }
  const { results: runtime = [] } = await db.prepare(SQL.runtimeKeys).all();
  const extra = runtimeRows(bundle, runtime);
  const desired = {
    entities: [...bundle.entities, ...extra.entities].map(desiredRow.entities),
    universe_entities: [...bundle.members, ...extra.members].map(desiredRow.universe_entities),
    entity_ids: bundle.ids.map(desiredRow.entity_ids),
    entity_edges: bundle.edges.map(desiredRow.entity_edges),
  };
  const prefixes = scopes.map((s) => `${s}:`);
  const plan = planSync(desired, current, prefixes);
  const parity = relationsParity(bundle, deps);
  const meta = await readMeta(db);
  const tableCounts = Object.fromEntries(TABLES.map((t) => [t, countsBy(desired[t], (r) => (t === "universe_entities" ? r.role : r.kind))]));
  const summary = {
    bundle_version: bundle.version, prior_version: meta.version, scopes, counts: tableCounts,
    would_insert: Object.fromEntries(TABLES.map((t) => [t, plan[t].insert])),
    would_update: Object.fromEntries(TABLES.map((t) => [t, plan[t].update])),
    would_retire: Object.fromEntries(TABLES.map((t) => [t, plan[t].retire])),
    kept_non_seed: Object.fromEntries(TABLES.map((t) => [t, plan[t].kept])),
    runtime_keys: extra.entities.length, merges: [...bundle.entities, ...extra.entities].filter((e) => e.same_as).length,
    parity: parity.status, parity_diffs: parity.diffs,
  };
  if (dryRun) return json({ ok: true, dry_run: true, ...summary });
  if (parity.status === "fail" && !force) return json({ error: "parity fail: the bundle's relations differ from the deployed files (force to override)", ...summary }, 409);
  const now = nowIso();
  for (const t of TABLES) {
    const stmts = [];
    for (let i = 0; i < plan[t].write.length; i += CHUNK_ROWS) stmts.push(db.prepare(SQL.upsert[t]).bind(JSON.stringify(plan[t].write.slice(i, i + CHUNK_ROWS)), now));
    if (plan[t].retire) stmts.push(db.prepare(SQL.retire[t]).bind(now, JSON.stringify(prefixes), JSON.stringify(plan[t].keep)));
    if (stmts.length) await db.batch(stmts);
  }
  const wrote = TABLES.some((t) => plan[t].write.length || plan[t].retire);
  const seedMeta = { seed: bundle.seed, parity: { status: parity.status, diffs: parity.diffs }, bundle_version: bundle.version };
  const seedChanged = canon(seedMeta) !== canon(meta.seedMeta);
  let version = meta.version;
  if (wrote || seedChanged || !meta.version) ({ version } = await writeSnapshot(db, { seedMeta, prior: meta.version, synced: true }));
  const counts = { prior_version: meta.version, tables: tableCounts, would_retire: summary.would_retire, parity: parity.status, scopes, wrote };
  await audit(env.DB, who, { action: "registry_sync", target_kind: "registry", target_id: version, after: counts });
  return json({ ok: true, dry_run: false, version, wrote, ...summary });
}

// --- Edits (registryEdit) ------------------------------------------------------------------------------------
const fail = (status, error) => ({ ok: false, status, error });

async function personHashes(db) {
  const { seedMeta } = await readMeta(db);
  return Array.isArray(seedMeta?.seed?.person_hashes) ? seedMeta.seed.person_hashes : [];
}

// registryEdit(env, { op, entities, ids, edges, parents, rows, value }, who, { origin })
//   -> { ok, version, applied } | { ok: false, status, error }.
export async function registryEdit(env, { op, entities = [], ids = [], edges = [], parents = [], rows = [], value } = {}, who, { origin } = {}) {
  const db = env.DB;
  if (!(origin === "admin" || APPROVE_RE.test(String(origin)))) return fail(400, "origin must be admin or approve:<u>:rec:<id>");
  let universe;
  try { universe = universeOf(who); } catch { return fail(400, "no universe for the caller"); }
  if (!["add", "retire", "guard", "text_safe"].includes(op)) return fail(400, `op must be one of ${OPS.join(", ")}`);
  for (const [name, list] of [["entities", entities], ["ids", ids], ["edges", edges], ["parents", parents], ["rows", rows]]) {
    if (!Array.isArray(list) || list.length > 500) return fail(400, `${name} must be an array of at most 500`);
  }
  const at = nowIso();
  const applied = [];
  if (op === "add") {
    const r = await planAdd(db, { entities, ids, edges, parents, universe });
    if (!r.ok) return r;
    const stmts = [];
    if (r.entities.length) stmts.push(db.prepare(SQL.addEntities).bind(JSON.stringify(r.entities), origin, at));
    if (r.ids.length) stmts.push(db.prepare(SQL.addIds).bind(JSON.stringify(r.ids), origin, at));
    if (r.edges.length) stmts.push(db.prepare(SQL.addEdges).bind(JSON.stringify(r.edges), origin, at));
    if (r.parents.length || r.restores.length) stmts.push(db.prepare(SQL.override).bind(JSON.stringify([...r.parents, ...r.restores]), origin, at));
    if (stmts.length) await db.batch(stmts);
    applied.push(...r.entities.map((e) => ({ target_kind: "entity", key: e.key })),
      ...r.ids.map((x) => ({ target_kind: "id", kind: x.kind, scope: x.scope, norm: x.norm, entity_key: x.entity_key, lens: x.lens })),
      ...r.edges.map((x) => ({ target_kind: "edge", universe_id: x.universe_id, from_key: x.from_key, kind: x.kind, to_key: x.to_key })),
      ...r.parents.map((x) => ({ target_kind: "parent", key: x.target_key, parent_key: x.value })));
  } else {
    const r = planOverrides(op, rows, value, universe);
    if (!r.ok) return r;
    if (r.overrides.length) await db.batch([db.prepare(SQL.override).bind(JSON.stringify(r.overrides), origin, at)]);
    applied.push(...r.applied);
  }
  const { version: prior, seedMeta } = await readMeta(db);
  const { version } = await writeSnapshot(db, { seedMeta, prior, synced: false });
  await audit(env.DB, who, { action: "registry_edit", target_kind: "registry", target_id: version, after: { op, origin, n: applied.length } });
  return { ok: true, version, applied };
}

// Which of these keys are live entries (as planAdd sees them): an edge can start or end at no other. -> Set
export async function liveEntityKeys(db, keys) {
  const { results: rows = [] } = await db.prepare(SQL.liveEntities).bind(JSON.stringify([...new Set(keys)])).all();
  const { results: hidden = [] } = await db.prepare(SQL.retiredOverrides).all();
  const gone = new Set(hidden.filter(truthy).filter((o) => o.target_kind === "entity").map((o) => o.target_key));
  return new Set(rows.filter((e) => !e.retired_at && !gone.has(e.key)).map((e) => e.key));
}

// add: validation, then the rows that are new or retired. A row a sync retired is written again
// (addEntities/addIds/addEdges bring it back); a row an admin or approve retire hides gets a
// cancelling retired override (value "0"), so a removed name, edge or entity can be added back.
async function planAdd(db, { entities, ids, edges, parents, universe }) {
  const keys = [...new Set([...entities.map((e) => e?.key), ...ids.map((r) => r?.entity_key), ...edges.flatMap((e) => [e?.from_key, e?.to_key]),
    ...parents.flatMap((p) => [p?.key, p?.parent_key])].filter((k) => typeof k === "string"))];
  if (keys.some((k) => !KEY_RE.test(k))) return fail(400, "an entity key is not 1-64 characters of letters, digits, _ . -");
  const { results: liveRows = [] } = await db.prepare(SQL.liveEntities).bind(JSON.stringify(keys)).all();
  const { results: retiredOv = [] } = await db.prepare(SQL.retiredOverrides).all();
  const retiredBy = new Set(retiredOv.filter(truthy).map((o) => `${o.target_kind}|${o.target_key}`));
  const restores = [];
  const restore = (target_kind, target_key, universe_id) => {
    if (retiredBy.has(`${target_kind}|${target_key}`)) restores.push({ target_kind, target_key, field: "retired", value: "0", universe_id });
  };
  const live = new Map(liveRows.filter((e) => !e.retired_at && !retiredBy.has(`entity|${e.key}`)).map((e) => [e.key, e]));
  const hashes = await personHashes(db);
  const newEntities = [];
  const adding = new Set();
  for (const e of entities) {
    if (!isObj(e)) return fail(400, "each entity must be an object");
    if (!ENTITY_KINDS.includes(e.kind)) return fail(400, `entity ${e.key}: kind must be one of ${ENTITY_KINDS.join(", ")}`);
    const status = e.status ?? "unknown";
    if (!ENTITY_STATUSES.includes(status)) return fail(400, `entity ${e.key}: status`);
    if (e.ticker != null && !TICKER_RE.test(String(e.ticker))) return fail(400, `entity ${e.key}: ticker`);
    const name = candidateName(e.name);
    if (!name) return fail(400, `entity ${e.key}: name must be 2-80 characters of letters, digits, spaces and . & ' - ,`);
    const cur = live.get(e.key);
    if (cur) {
      if (cur.kind !== e.kind) return fail(409, `entity ${e.key} is live with kind ${cur.kind}`);
      continue; // same kind: kept; its new ids, edges and parents are added
    }
    const old = liveRows.find((x) => x.key === e.key);
    if (old && old.kind !== e.kind) return fail(409, `entity ${e.key} exists retired with kind ${old.kind}`);
    if ((await personHits([name], hashes)).length) return fail(400, `entity ${e.key}: name matches a person-name hash`);
    if (old) restore("entity", e.key, null);
    adding.add(e.key);
    newEntities.push({ key: e.key, kind: e.kind, name, status, ticker: e.ticker ?? null });
  }
  const isEntity = (k) => live.has(k) || adding.has(k);
  const newIds = [];
  const norms = new Set();
  for (const r of ids) {
    if (!isObj(r) || !ID_KINDS.includes(r.kind)) return fail(400, `id kind must be one of ${ID_KINDS.join(", ")}`);
    if (!isEntity(r.entity_key)) return fail(400, `id ${r.kind}: entity ${r.entity_key} is not a live entity`);
    const scope = scopeForKind(r.kind, r.scope ?? SCOPE_OF[r.kind]);
    if (scope == null) return fail(400, `id ${r.kind}: scope`);
    const lens = r.lens ?? "shared";
    if (lens !== "shared" && lens !== universe) return fail(400, `id ${r.kind}: lens must be shared or the caller's universe`);
    if (!str(r.value, 300)) return fail(400, `id ${r.kind}: value`);
    const q = r.qualifier ?? {};
    if (!isObj(q)) return fail(400, `id ${r.kind}: qualifier must be an object`);
    const norm = idNorm(r.kind, r.value);
    if (!norm) return fail(400, `id ${r.kind}: value has no letters or digits`);
    if (NAME_KINDS.includes(r.kind)) {
      const words = wordCount(phraseOf(r.value));
      const plain = normalizeName(r.value);
      if (STOPWORDS.includes(plain)) return fail(400, `id ${r.kind}: a stopword never becomes a name`);
      if (words < 2 && !q.guard && !(q.text_safe && [...phraseOf(r.value)].length >= 5)) {
        return fail(400, `id ${r.kind}: a one-word name needs a guard, or text_safe with 5 or more characters`);
      }
      norms.add(plain);
    }
    if (NAMEISH.has(r.kind) && (await personHits([r.value], hashes)).length) return fail(400, `id ${r.kind}: value matches a person-name hash`);
    norms.add(norm);
    newIds.push({ kind: r.kind, scope, norm, entity_key: r.entity_key, lens, value: r.value.trim(), qualifier_json: qj(q), plain: normalizeName(r.value), q });
  }
  const { results: existing = [] } = norms.size ? await db.prepare(SQL.idsByNorm).bind(JSON.stringify([...norms])).all() : { results: [] };
  const existingPk = new Map(existing.map((r) => [pkOf.entity_ids(r), r]));
  const liveNames = existing.filter((r) => !r.retired_at && NAME_KINDS.includes(r.kind));
  for (const r of newIds) {
    if (!NAME_KINDS.includes(r.kind) || r.q.same_as || r.q.also_entity) continue;
    const clash = liveNames.find((x) => x.entity_key !== r.entity_key && (x.norm === r.norm || x.norm === r.plain));
    if (clash) return fail(400, `id ${r.kind}: equals a live name of another entity (${clash.entity_key}); give same_as or also_entity`);
  }
  const idsOut = [];
  for (const { plain, q, ...x } of newIds) {
    const cur = existingPk.get(pkOf.entity_ids(x));
    const hidden = retiredBy.has(`id|${idTarget(x)}`);
    if (cur && !cur.retired_at && !hidden) continue; // live: nothing to add
    restore("id", idTarget(x), x.lens === "shared" ? null : universe);
    idsOut.push(x);
  }
  const newEdges = [];
  for (const e of edges) {
    if (!isObj(e)) return fail(400, "each edge must be an object");
    if (e.universe_id != null && e.universe_id !== universe) return fail(400, "an edge's universe is the caller's; a body cannot choose another");
    if (!EDGE_KINDS.includes(e.kind)) return fail(400, `edge kind must be one of ${EDGE_KINDS.join(", ")}`);
    if (!isEntity(e.from_key) || !isEntity(e.to_key)) return fail(400, `edge ${e.from_key}->${e.to_key}: an end is not a live entity`);
    if (e.direction != null && !DIRECTIONS.includes(e.direction)) return fail(400, "edge direction must be -, + or ±");
    const ev = Array.isArray(e.evidence) ? e.evidence.filter(isObj).slice(0, 5).map((x) => ({ basis: typeof x.basis === "string" ? x.basis.slice(0, 120) : "admin" })) : [{ basis: "admin" }];
    newEdges.push({ universe_id: universe, from_key: e.from_key, kind: e.kind, to_key: e.to_key, direction: e.direction ?? null, evidence_json: ej(ev) });
  }
  const froms = [...new Set(newEdges.map((e) => e.from_key))];
  const { results: haveEdges = [] } = froms.length ? await db.prepare(SQL.edgesFrom).bind(universe, JSON.stringify(froms)).all() : { results: [] };
  const haveEdge = new Map(haveEdges.map((e) => [[e.from_key, e.kind, e.to_key].join(SEP), e]));
  const edgesOut = [];
  for (const e of newEdges) {
    const cur = haveEdge.get([e.from_key, e.kind, e.to_key].join(SEP));
    const hidden = retiredBy.has(`edge|${edgeTarget(e)}`);
    if (cur && !cur.retired_at && !hidden) continue; // live: nothing to add
    restore("edge", edgeTarget(e), universe);
    edgesOut.push(e);
  }
  const parentRows = [];
  for (const p of parents) {
    if (!isObj(p) || !isEntity(p.key) || !isEntity(p.parent_key) || p.key === p.parent_key) return fail(400, "each parent must be { key, parent_key } of two live entities");
    parentRows.push({ target_kind: "entity", target_key: p.key, field: "parent_key", value: p.parent_key, universe_id: null });
  }
  return { ok: true, entities: newEntities, ids: idsOut, edges: edgesOut, parents: parentRows, restores };
}

// retire, guard and text_safe: override rows (the list form; nothing is deleted).
function planOverrides(op, rows, value, universe) {
  const overrides = [], applied = [];
  if (op !== "retire" && typeof value !== "boolean") return fail(400, `${op} needs value true or false`);
  for (const r of rows) {
    if (!isObj(r)) return fail(400, "each row must be an object");
    const kind = r.target_kind ?? "id";
    if (op !== "retire" && kind !== "id") return fail(400, `${op} applies to id rows only`);
    if (kind === "entity" || kind === "parent") {
      if (!KEY_RE.test(String(r.key))) return fail(400, "row key");
      overrides.push({ target_kind: "entity", target_key: r.key, field: kind === "parent" ? "parent_key" : "retired",
        value: kind === "parent" ? null : "1", universe_id: null });
    } else if (kind === "id") {
      if (!ID_KINDS.includes(r.kind) || scopeForKind(r.kind, r.scope) == null || !KEY_RE.test(String(r.entity_key)) || typeof r.norm !== "string" || !r.norm) return fail(400, "id row: kind, scope, norm, entity_key, lens");
      if (r.lens !== "shared" && r.lens !== universe) return fail(400, "id row: lens must be shared or the caller's universe");
      overrides.push({ target_kind: "id", target_key: idTarget(r), field: op === "retire" ? "retired" : op, value: op === "retire" || value ? "1" : "0", universe_id: r.lens === "shared" ? null : universe });
    } else if (kind === "edge") {
      if (r.universe_id !== universe) return fail(400, "edge row: the caller's universe only");
      if (!EDGE_KINDS.includes(r.kind) || !KEY_RE.test(String(r.from_key)) || !KEY_RE.test(String(r.to_key))) return fail(400, "edge row: kind, from_key, to_key");
      overrides.push({ target_kind: "edge", target_key: edgeTarget(r), field: "retired", value: "1", universe_id: universe });
    } else return fail(400, "target_kind must be entity, id, edge or parent");
    applied.push({ ...r, target_kind: kind });
  }
  return { ok: true, overrides, applied };
}

// --- Entity tags (tagger.js): tag_probe and retag ------------------------------------------------------------
const PIPELINES = ["coverage", "aux"];
const PROBE_MAX = 50;
const ID_MAX = 2 ** 53 - 1;

// tag_probe: the live tagger on supplied or stored rows. Reads only; 0 writes.
async function tagProbe(env, body, who) {
  const rows = body.rows;
  if (!Array.isArray(rows) || !rows.length || rows.length > PROBE_MAX) return json({ error: `rows must be an array of 1-${PROBE_MAX}` }, 400);
  const reg = await loadRegistry(env, { universe: universeOf(who), maxAgeMs: 0 }); // the newest version: an edit just made applies
  if (!reg) return json({ error: "no registry loaded" }, 409);
  const input = [];
  for (const r of rows) {
    if (!isObj(r) || !PIPELINES.includes(r.pipeline)) return json({ error: "each row needs pipeline coverage or aux" }, 400);
    if (r.item_id != null) {
      if (!Number.isInteger(r.item_id) || r.item_id < 1 || r.item_id > ID_MAX) return json({ error: "item_id must be a positive integer" }, 400);
      const sql = r.pipeline === "coverage" ? TAG_SQL.q5r : TAG_SQL.q5br;
      const row = (await env.DB.prepare(sql).bind(r.item_id, r.item_id, 1).all())?.results?.[0];
      if (!row) return json({ error: `no ${r.pipeline} item ${r.item_id}` }, 404);
      input.push({ ...row, pipeline: r.pipeline });
      continue;
    }
    for (const f of ["source_key", "title"]) if (!str(r[f], f === "title" ? 1000 : 120)) return json({ error: `each synthetic row needs ${f}` }, 400);
    if (r.url != null && typeof r.url !== "string") return json({ error: "url must be text" }, 400);
    const route = r.pipeline === "aux" ? auxRoute(r.source_key) : null;
    input.push(probeRow({ ...r, entity_key: r.entity_key ?? route?.entity_key ?? null,
      coverage_subject: r.coverage_subject ?? route?.coverage_subject === true, affects: r.affects ?? (route?.affects ? route.affects.join(",") : undefined) }));
  }
  return json({ ok: true, version: reg.version, rows: probeTags(input, reg) });
}

// retag: queues the replace-style retag for the cron stage (meta entity_tag_retag), or with dry_run
// answers the counts the first ENTITY_TAG_BATCH rows of each pipeline would add and remove.
async function retagOp(env, body, who) {
  const fromId = body.from_id ?? 0;
  if (!Number.isInteger(fromId) || fromId < 0 || fromId > ID_MAX) return json({ error: "from_id must be an integer 0 or more" }, 400);
  const pipelines = body.pipelines ?? PIPELINES;
  if (!Array.isArray(pipelines) || !pipelines.length || pipelines.some((p) => !PIPELINES.includes(p))) return json({ error: "pipelines must be a list of coverage, aux" }, 400);
  if (body.dry_run != null && typeof body.dry_run !== "boolean") return json({ error: "dry_run must be true or false" }, 400);
  const reg = await loadRegistry(env, { universe: universeOf(who), maxAgeMs: 0 }); // the newest version: an edit just made applies
  if (!reg) return json({ error: "no registry loaded" }, 409);
  if (body.dry_run === true) {
    return json({ ok: true, dry_run: true, version: reg.version, from_id: fromId, ...(await retagDryRun(env, reg, { fromId, pipelines: [...new Set(pipelines)], n: tagBatch(env) })) });
  }
  const max = await env.DB.prepare(TAG_SQL.maxIds).first();
  const to = { coverage: max?.coverage ?? null, aux: max?.aux ?? null };
  const queue = { version: reg.version, coverage: null, aux: null, to };
  for (const p of PIPELINES) if (pipelines.includes(p) && to[p] != null && fromId <= to[p]) queue[p] = fromId;
  await env.DB.batch([env.DB.prepare(TAG_SQL.metaPut).bind(META_KEYS.retag, JSON.stringify(queue))]);
  const n = PIPELINES.filter((p) => queue[p] != null).length;
  const origin = "admin";
  await audit(env.DB, who, { action: "registry_edit", target_kind: "registry", target_id: reg.version, after: { op: "retag", origin, n } });
  return json({ ok: true, queued: true, to });
}

// --- The route ------------------------------------------------------------------------------------------------
// POST /v1/admin/registry (admin). deps (tests): { relations } (a loadRelations object) for the parity.
export async function registryAdmin(env, body, who, deps = {}) {
  if (!isObj(body)) return json({ error: "body must be a JSON object" }, 400);
  const op = body.op;
  if (!OPS.includes(op)) return json({ error: `op must be one of ${OPS.join(", ")}` }, 400);
  if (op === "sync" || op === "dry_run") {
    if (!isObj(body.bundle)) return json({ error: "bundle must be an object" }, 400);
    return sync(env, body, who, deps);
  }
  if (op === "tag_probe") return tagProbe(env, body, who);
  if (op === "retag") return retagOp(env, body, who);
  if (body.dry_run === true) return json({ error: "dry_run applies to sync and retag only" }, 400);
  const r = await registryEdit(env, { op, entities: body.entities ?? [], ids: body.ids ?? [], edges: body.edges ?? [], parents: body.parents ?? [],
    rows: body.rows ?? [], value: body.value }, who, { origin: "admin" });
  return r.ok ? json(r) : json({ error: r.error }, r.status);
}
