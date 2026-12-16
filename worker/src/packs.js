// Sealed rubric copies ("packs"; evaluation redesign step 2, migrations 0054 and 0055). A test grades a
// stored copy of its rubric version, not the deployed bundle, so a rubric deploy no longer aborts it.
//   store : ensureBundlePack(env) stores the deployed bundle's copy: its texts go to ledger_texts and
//           rule_manifests through the ledger (ensureManifest), the Worker reads them back, hashes them
//           (crypto.subtle, rubric-text.js) and writes one rubric_packs row only when the hash is the
//           bundle's RUBRIC_VERSION. Called when a test is armed and by the replay claim; memoised.
//           POST /v1/admin/packs {version, core, sheets, peers, match, label?, dry_run?} stores a
//           branch copy the same way (the parts as scripts/rubric-pack.mjs prints them); the Worker
//           refuses a copy whose parts do not hash to its version. {store: "bundle"} stores the bundle.
//   read  : loadPack(db, version) reads a copy back and re-checks every part's SHA-256, the version
//           hash, and the floors and industry_links against the parts; anything else is "tampered".
//           GET /v1/replay/pack?version=<v> (grader, admin) serves a verified copy for the CLI, which
//           checks it again before grading; GET /v1/admin/packs lists the stored copies.
// Every table here is append-only (0054, 0055). The switch REPLAY_PACKS (Worker secret): on unless
// "off"; off = today's behaviour (no copy is stored or read, a rubric deploy aborts an armed test).
// The coverage rubric only: the auxiliary rubric has its own version and no test.
import { RUBRIC_VERSION } from "./rubric.generated.js";
import { ensureManifest, ruleManifest, universeFor, sha256Hex } from "./ledger.js";
import { json, nowIso, chunk, parseFloors, audit } from "./lib.js";
import { versionOfParts, sortedSheets } from "./rubric-text.js";
import { industryOf } from "./industry-links.js";
import { TICKER_RE } from "./ticker.js"; // a sheet scope is "sheet:<T>", as the build names its sheets

// The four triggers that keep a stored copy sealed (0054 rule_manifests, 0055 rubric_packs).
export const PACK_SEAL_TRIGGERS = ["rule_manifests_no_update", "rule_manifests_no_delete", "rubric_packs_no_update", "rubric_packs_no_delete"];
const VERSION_RE = /^r-[0-9a-f]{12}$/;
const MAX_CORE = 400_000;
const MAX_SHEET = 300_000;
const MAX_PEERS = 600_000;
const MAX_MATCH = 600_000;
const MAX_SHEETS = 200;
const COVERAGE_SCOPE = (s) => s === "core" || s === "peers" || s === "match" || (s.startsWith("sheet:") && TICKER_RE.test(s.slice(6)));

export function packsOn(env) { return String(env?.REPLAY_PACKS ?? "").trim().toLowerCase() !== "off"; }

const warned = new Set();
function warnOnce(stage, e) {
  try {
    if (warned.has(stage)) return;
    warned.add(stage);
    console.warn(`packs: ${stage} unavailable`, String(e?.message ?? e).slice(0, 200));
  } catch { /* never throws */ }
}
const missingTable = (e) => /no such table/i.test(String(e?.message || e));

// Verified copies, per database (an isolate serves one; tests make many) and version. A copy is
// sealed, so a verified one stays verified; a missing or failed one is read again next time.
const memo = new WeakMap();
const memoFor = (db) => { let m = memo.get(db); if (!m) { m = new Map(); memo.set(db, m); } return m; };

// The parts of one copy as the hash takes them, from rule_manifests rows with their bodies.
function partsOf(rows) {
  const out = { core: "", companies: {}, peers: "", matchText: "" };
  const sheets = {};
  for (const r of rows) {
    if (r.scope === "core") out.core = r.body;
    else if (r.scope === "peers") out.peers = r.body;
    else if (r.scope === "match") out.matchText = r.body;
    else sheets[r.scope.slice(6)] = r.body;
  }
  out.companies = Object.fromEntries(sortedSheets(sheets));
  return out;
}

// What the Worker checks on a copy's parts: the version hash, and the floors and industry_links the
// test validates with, computed from the parts as the build computes them.
async function derive(parts) {
  return { version: await versionOfParts(parts), floors: parseFloors(parts.core), industry: industryOf(parts.companies) };
}

// One stored copy, read back and verified: { ok: true, version, source, label, core, companies, peers,
// matchText, floors, industry, parts: [{scope, sha, chars, body}] }, { ok: false, version, reason }, or
// null when no copy of `version` is stored (or before 0055).
export async function loadPack(db, version, universe = universeFor()) {
  if (!VERSION_RE.test(String(version || ""))) return null;
  const m = memoFor(db);
  if (m.has(`${universe}|${version}`)) return m.get(`${universe}|${version}`);
  let pack;
  try {
    pack = await db.prepare("SELECT * FROM rubric_packs WHERE universe_id = ?1 AND version = ?2").bind(universe, version).first();
  } catch (e) {
    if (missingTable(e)) return null;
    throw e;
  }
  if (!pack) return null;
  const bad = (reason) => ({ ok: false, version, reason });
  const rows = ((await db.prepare("SELECT scope, sha, chars FROM rule_manifests WHERE universe_id = ?1 AND version = ?2 ORDER BY scope")
    .bind(universe, version).all()).results || []).filter((r) => COVERAGE_SCOPE(r.scope));
  if (rows.length !== Number(pack.parts)) return bad(`part count ${rows.length} is not the pack's ${pack.parts}`);
  const bodies = new Map();
  for (const c of chunk([...new Set(rows.map((r) => r.sha))], 90)) {
    for (const t of (await db.prepare(`SELECT sha, body FROM ledger_texts WHERE sha IN (${c.map(() => "?").join(", ")})`).bind(...c).all()).results || []) {
      bodies.set(t.sha, t.body);
    }
  }
  const parts = [];
  for (const r of rows) {
    const body = bodies.get(r.sha);
    if (typeof body !== "string") return bad(`no text for ${r.scope}`);
    if ((await sha256Hex(body)) !== r.sha || body.length !== Number(r.chars)) return bad(`${r.scope} does not match its hash`);
    parts.push({ scope: r.scope, sha: r.sha, chars: body.length, body });
  }
  const p = partsOf(parts);
  const d = await derive(p);
  if (d.version !== version) return bad(`the parts hash to ${d.version}`);
  if (JSON.stringify(d.floors) !== pack.floors_json) return bad("floors differ from the parts");
  if (JSON.stringify(d.industry.map) !== pack.industry_json) return bad("industry_links differ from the parts");
  const out = { ok: true, version, source: pack.source, label: pack.label ?? null, first_at: pack.first_at, ...p, floors: d.floors, industry: d.industry.map, parts };
  m.set(`${universe}|${version}`, out);
  return out;
}

// loadPack that never throws: null on any error (the caller keeps today's behaviour).
export async function loadPackSafe(db, version, universe) {
  try { return await loadPack(db, version, universe); } catch (e) { warnOnce("read", e); return null; }
}

// Stores texts and manifest rows of one copy (insert-only; a repeat is a no-op).
async function storeParts(db, universe, version, scopes, at) {
  const known = new Set();
  for (const c of chunk([...new Set(scopes.map((s) => s.sha))], 90)) {
    for (const r of (await db.prepare(`SELECT sha FROM ledger_texts WHERE sha IN (${c.map(() => "?").join(", ")})`).bind(...c).all()).results || []) known.add(r.sha);
  }
  const missing = scopes.filter((s, i) => !known.has(s.sha) && scopes.findIndex((x) => x.sha === s.sha) === i);
  for (const c of chunk(missing, 4)) {
    await db.batch(c.map((s) => db.prepare("INSERT INTO ledger_texts (sha, kind, chars, body, first_at) VALUES (?1, 'rule', ?2, ?3, ?4) ON CONFLICT (sha) DO NOTHING")
      .bind(s.sha, s.body.length, s.body, at)));
  }
  for (const c of chunk(scopes, 40)) {
    await db.batch(c.map((s) => db.prepare("INSERT INTO rule_manifests (universe_id, version, scope, sha, chars, first_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6) ON CONFLICT DO NOTHING")
      .bind(universe, version, s.scope, s.sha, s.body.length, at)));
  }
}

// Reads the stored parts back, verifies them, and writes the pack row. Returns loadPack's answer.
async function sealPack(db, universe, version, source, label, at) {
  const rows = ((await db.prepare("SELECT scope, sha, chars FROM rule_manifests WHERE universe_id = ?1 AND version = ?2").bind(universe, version).all()).results || [])
    .filter((r) => COVERAGE_SCOPE(r.scope));
  const bodies = new Map();
  for (const c of chunk([...new Set(rows.map((r) => r.sha))], 90)) {
    for (const t of (await db.prepare(`SELECT sha, body FROM ledger_texts WHERE sha IN (${c.map(() => "?").join(", ")})`).bind(...c).all()).results || []) bodies.set(t.sha, t.body);
  }
  const parts = [];
  for (const r of rows) {
    const body = bodies.get(r.sha);
    if (typeof body !== "string" || (await sha256Hex(body)) !== r.sha) return { ok: false, version, reason: `stored ${r.scope} does not match its hash` };
    parts.push({ scope: r.scope, body });
  }
  const p = partsOf(parts);
  const d = await derive(p);
  if (d.version !== version) return { ok: false, version, reason: `the stored parts hash to ${d.version}` };
  const chars = parts.reduce((n, x) => n + x.body.length, 0);
  await db.prepare(`INSERT INTO rubric_packs (universe_id, version, source, label, parts, chars, floors_json, industry_json, first_at)
    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9) ON CONFLICT DO NOTHING`)
    .bind(universe, version, source, label, parts.length, chars, JSON.stringify(d.floors), JSON.stringify(d.industry.map), at).run();
  return loadPack(db, version, universe);
}

// The deployed bundle's copy: stored once per database and version. Fail-open: null when packs are
// off, before 0055, or on any error; never throws.
const bundleDone = new WeakMap();
export async function ensureBundlePack(env, { universe = universeFor(), version = RUBRIC_VERSION } = {}) {
  try {
    if (!packsOn(env) || !env?.DB) return null;
    const db = env.DB;
    if (bundleDone.get(db) === `${universe}|${version}`) return loadPack(db, version, universe);
    if (bundleDone.get(db) === "unmigrated") return null; // before 0055: not tried again in this isolate
    const have = await loadPack(db, version, universe);
    if (have) { if (have.ok) bundleDone.set(db, `${universe}|${version}`); return have; }
    await db.prepare("SELECT 1 FROM rubric_packs LIMIT 1").first(); // throws before 0055 (loadPack answers null then)
    // Only the bundle's own version can be stored from the bundle.
    const m = await ruleManifest();
    if (m.coverage.version !== version) return null;
    await ensureManifest(env, universe);
    const out = await sealPack(db, universe, version, "bundle", null, nowIso());
    if (out?.ok) bundleDone.set(db, `${universe}|${version}`);
    else if (out) warnOnce("seal", new Error(out.reason));
    return out;
  } catch (e) {
    if (missingTable(e) && env?.DB) bundleDone.set(env.DB, "unmigrated");
    warnOnce("bundle", e);
    return null;
  }
}

// --- Routes ---------------------------------------------------------------------------------------
// GET /v1/replay/pack?version=<v>: one verified copy (grader, admin). 404 when none is stored (or packs
// are off): the CLI then builds the rubric from its checkout, as before step 2.
export async function packRoute(env, url) {
  const version = String(url.searchParams.get("version") || "");
  if (!VERSION_RE.test(version)) return json({ error: "version must be r- and 12 hex" }, 400);
  if (!packsOn(env)) return json({ error: "sealed copies are off (REPLAY_PACKS=off)" }, 404);
  const p = await loadPack(env.DB, version);
  if (!p) return json({ error: `no sealed copy of ${version}` }, 404);
  if (!p.ok) return json({ error: `the sealed copy of ${version} failed its check: ${p.reason}` }, 409);
  return json({ version: p.version, source: p.source, label: p.label, parts: p.parts, floors: p.floors, industry: p.industry });
}

// GET /v1/admin/packs: the stored copies, newest first, and whether the seal triggers exist.
export async function packsList(env) {
  const db = env.DB;
  let rows = [];
  try {
    rows = (await db.prepare("SELECT version, source, label, parts, chars, first_at FROM rubric_packs WHERE universe_id = ? ORDER BY first_at DESC, version LIMIT 50")
      .bind(universeFor()).all()).results || [];
  } catch (e) {
    if (!missingTable(e)) throw e;
    return json({ packs: [], sealed: false, migrated: false, on: packsOn(env), bundle_version: RUBRIC_VERSION });
  }
  const n = (await db.prepare(`SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'trigger' AND name IN (${PACK_SEAL_TRIGGERS.map(() => "?").join(", ")})`)
    .bind(...PACK_SEAL_TRIGGERS).first())?.n || 0;
  return json({ packs: rows, sealed: n === PACK_SEAL_TRIGGERS.length, migrated: true, on: packsOn(env), bundle_version: RUBRIC_VERSION });
}

// The upload body's parts, validated: { parts, error }.
function uploadParts(body) {
  const err = (e) => ({ error: e });
  const str = (v, max, name) => (typeof v === "string" && v.length <= max ? null : `${name} must be a string of at most ${max.toLocaleString("en-US")} characters`);
  const e1 = str(body.core, MAX_CORE, "core") || (!body.core ? "core must not be empty" : null);
  if (e1) return err(e1);
  const e2 = str(body.peers ?? "", MAX_PEERS, "peers") || str(body.match, MAX_MATCH, "match");
  if (e2) return err(e2);
  let match;
  try { match = JSON.parse(body.match); } catch { return err("match must be JSON (JSON.stringify(MATCH))"); }
  if (!match || typeof match !== "object" || Array.isArray(match)) return err("match must be a JSON object");
  const sheets = body.sheets;
  if (!sheets || typeof sheets !== "object" || Array.isArray(sheets)) return err("sheets must be an object keyed by ticker");
  const tickers = Object.keys(sheets);
  if (tickers.length > MAX_SHEETS) return err(`at most ${MAX_SHEETS} sheets`);
  for (const t of tickers) {
    if (!TICKER_RE.test(t)) return err(`sheet key ${t.slice(0, 20)} is not a ticker`);
    const e = str(sheets[t], MAX_SHEET, `sheet ${t}`) || (!sheets[t] ? `sheet ${t} must not be empty` : null);
    if (e) return err(e);
  }
  return { parts: { core: body.core, companies: Object.fromEntries(sortedSheets(sheets)), peers: body.peers ?? "", matchText: body.match } };
}

// POST /v1/admin/packs. {store: "bundle"} stores the deployed bundle; otherwise a branch copy.
export async function packsUpload(env, body, who) {
  const db = env.DB;
  if (!packsOn(env)) return json({ error: "sealed copies are off (REPLAY_PACKS=off)" }, 409);
  if (!body || typeof body !== "object") return json({ error: "body must be an object" }, 400);
  const universe = universeFor(who);
  if (body.store === "bundle") {
    const p = await ensureBundlePack(env, { universe });
    if (!p) return json({ error: "the bundle's copy could not be stored (see the Worker log; is the rubric_packs table there?)" }, 503);
    if (!p.ok) return json({ error: `the bundle's copy failed its check: ${p.reason}` }, 409);
    return json({ ok: true, version: p.version, source: p.source, parts: p.parts.length });
  }
  const claimed = String(body.version || "");
  if (!VERSION_RE.test(claimed)) return json({ error: "version must be r- and 12 hex (scripts/rubric-pack.mjs prints it)" }, 400);
  const label = body.label == null ? null : String(body.label).replace(/[^\w .:/#-]/g, "").slice(0, 80) || null;
  const { parts, error } = uploadParts(body);
  if (error) return json({ error }, 400);
  const d = await derive(parts);
  if (d.version !== claimed) return json({ error: `the parts hash to ${d.version}, not ${claimed}: nothing stored` }, 400);
  if (d.industry.problems.length) return json({ error: `industry_links problems: ${d.industry.problems.slice(0, 5).join("; ")}` }, 400);
  const counts = { version: claimed, sheets: Object.keys(parts.companies).length, chars: parts.core.length + parts.peers.length + parts.matchText.length
    + Object.values(parts.companies).reduce((n, s) => n + s.length, 0), floors: Object.keys(d.floors).length, industry_tickers: Object.keys(d.industry.map).length };
  if (body.dry_run) return json({ dry_run: true, ...counts });
  const have = await loadPack(db, claimed, universe);
  if (have?.ok) return json({ ok: true, existing: true, source: have.source, ...counts });
  if (have && !have.ok) return json({ error: `a copy of ${claimed} is stored and fails its check: ${have.reason}` }, 409);
  const scopes = [{ scope: "core", body: parts.core }];
  for (const [t, md] of Object.entries(parts.companies)) scopes.push({ scope: `sheet:${t}`, body: md });
  if (parts.peers) scopes.push({ scope: "peers", body: parts.peers });
  scopes.push({ scope: "match", body: parts.matchText });
  for (const s of scopes) s.sha = await sha256Hex(s.body);
  const at = nowIso();
  await storeParts(db, universe, claimed, scopes, at);
  const out = await sealPack(db, universe, claimed, "upload", label, at);
  if (!out?.ok) return json({ error: `the stored copy failed its check: ${out?.reason ?? "unknown"}` }, 409);
  await audit(db, who, { action: "admin_run", target_kind: "job", target_id: "pack_upload", after: { version: claimed, label, sheets: counts.sheets } });
  return json({ ok: true, existing: false, source: "upload", label, ...counts });
}
