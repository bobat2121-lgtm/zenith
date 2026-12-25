// Phase 4 recommendations: the owner's decisions (dark: RECS=on).
//   app, admin : POST /v1/recs/decide { id | ids, action, reason?, edge_kind?, entity_key?, note?, website? }
//   portal     : POST /p/api/recs/decide reaches recDecide through deps.recDecide (portal.js never
//                imports this file)
// Actions: approve, apply, snooze, reopen, set_website, and reject (only while the recommendation is
// open or snoozed). There is no undo: nothing here retires a registry row or takes a name out.
//   approve      open, snoozed or rejected -> approved. Writes additive registry rows only, through
//                registryEdit op "add" (origin approve:<u>:rec:<id>): the entity, its name and ids, an
//                alias or a new legal name beside the old one, the parent and the edge. ids (at most
//                20, "Approve selected") go to the registry in one op "add".
//   apply        an approved row with no registry rows yet (a Tuning-page approval mirrored here) gets
//                the same additive rows; it stays approved.
//   reject       open or snoozed -> rejected (reason required); anything else answers 409.
//   snooze       open -> snoozed for SNOOZE_DAYS; reopen: rejected or snoozed -> open.
//   set_website  the owner's https host for the feed probes (probe due now); the status is kept.
// A row whose subject is no live registry entry is approved without its link (and parent), which goes to applied.skipped; the
// registry would refuse the whole save for it. A Legistar agency keeps its link or is refused: without one nothing watches it.
// Edge kinds default to watch, relationship, customer, supplier, partner or program; rival is written
// only when the body's edge_kind says rival. Shared facts (entities, ids, parents) are written for
// universe u1 only; another universe writes its edge and gets the rest back in applied.proposed.
// The u1 expansion candidate a row mirrors follows only these cells: approve on a pending or rejected
// candidate approves it, reject on a pending candidate rejects it (wrong_entity as wrong_name). A
// candidate that is approved, known or compiled is never changed from here; a refusal never fails
// the recommendation decision (it is returned as candidate.skipped).
// Every recommendations statement binds universe_id from universeOf(who), never from the body.
// Imports ./lib.js, ./registry-admin.js, ./expansion-decide.js and ./rec-meta.js only.
import { json, nowIso, audit, universeOf, dedupeKey, candidateName } from "./lib.js";
import { registryEdit, liveEntityKeys, EDGE_KINDS, ID_KINDS } from "./registry-admin.js";
import { decideCandidate, REJECT_REASONS } from "./expansion-decide.js";
import { getMeta, recsOff, safeHttpsUrl } from "./rec-meta.js";

export { recsOn } from "./rec-meta.js";

export const REC_ACTIONS = Object.freeze(["approve", "apply", "reject", "snooze", "reopen", "set_website"]);
export const REC_REASONS = Object.freeze([...REJECT_REASONS, "wrong_entity"]);
// Edge kinds an approval may take by default (additive ones); rival only when the owner picks it.
export const DEFAULT_EDGE_KINDS = Object.freeze(["watch", "relationship", "customer", "supplier", "partner", "program"]);
export const SNOOZE_DAYS = 30;
export const IDS_MAX = 20;
export const NOTE_MAX = 500;
const DAY = 86_400_000;
const KEY_RE = /^[A-Za-z0-9_.-]{1,64}$/;
const ID_MAX = 2 ** 53 - 1;
// The recommendation statuses each action may start from, and where it leaves the row.
export const FROM = Object.freeze({ approve: ["open", "snoozed", "rejected"], apply: ["approved"], reject: ["open", "snoozed"], snooze: ["open"],
  reopen: ["rejected", "snoozed"], set_website: ["open", "snoozed", "rejected", "known", "approved"] });
const TO = { approve: "approved", apply: "approved", reject: "rejected", snooze: "snoozed", reopen: "open" };
// Rec action x candidate status -> candidate action (u1 mirrored rows only); every other cell is none.
export const CANDIDATE_CELLS = Object.freeze({ approve: { pending: "approve", rejected: "approve" }, reject: { pending: "reject" } });

export const SQL = {
  // +universe_id keeps the planner on the primary key (1 row per id), not a range over the universe.
  rows: "SELECT * FROM recommendations WHERE +universe_id = ?1 AND id IN (SELECT value FROM json_each(?2))",
  decide: (from) => `UPDATE recommendations SET status = ?, decisions = json_insert(decisions, '$[#]', json(?)), applied = COALESCE(?, applied), snooze_until = ? WHERE id = ? AND universe_id = ? AND status IN (${from.map((s) => `'${s}'`).join(", ")})`,
  website: `UPDATE recommendations SET proposal = ?1, probe_state = 'todo', probe_next_at = ?2, decisions = json_insert(decisions, '$[#]', json(?3))
  WHERE id = ?4 AND universe_id = ?5 AND json_array_length(decisions) = ?6`,
  legistar: `SELECT id, url, detail FROM feed_probes WHERE target_key = ?1 AND kind = 'legistar_client' AND status = 'ok' AND origin = 'auto'
  ORDER BY id LIMIT 3`,
  candidate: "SELECT id, status FROM expansion_candidates WHERE id = ?1",
};
// The guarded update of an action; apply also needs the row still unapplied, so a second apply of the
// same row changes nothing (409) and the first one's applied record is kept.
export const decideSql = (action) => SQL.decide(FROM[action]) + (action === "apply" ? " AND applied IS NULL" : "");

const parse = (text, fallback) => { try { const v = JSON.parse(text); return v ?? fallback; } catch { return fallback; } };
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const posInt = (v) => Number.isInteger(v) && v >= 1 && v <= ID_MAX;
const bad = (error) => json({ error }, 400);
const isMissingTable = (e) => /no such table/i.test(String(e?.message || e));
// An entity key for a new company from its name: the dedupe key, letters and digits joined by _.
export const entityKeyOf = (name) => dedupeKey(name).replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 60);
const words = (v) => String(v ?? "").trim().split(/\s+/).filter(Boolean).length;

// The owner's website: https, a host only (no path, query, fragment, port or credentials), not an IP
// literal, localhost or workers.dev. -> "https://<host>/" or null
export function websiteOf(raw) {
  if (typeof raw !== "string" || raw.length > 300) return null;
  const u = safeHttpsUrl(raw.trim());
  if (!u || (u.pathname !== "/" && u.pathname !== "") || u.search || u.hash) return null;
  return `https://${u.hostname}/`;
}

// Body checks, before any query. -> { ok: true, ids, action, ... } | { ok: false, res }
export function validate(body) {
  if (!isObj(body)) return { ok: false, res: bad("body must be a JSON object") };
  const action = body.action;
  if (!REC_ACTIONS.includes(action)) return { ok: false, res: bad(`action must be one of ${REC_ACTIONS.join(", ")}`) };
  let ids;
  if (body.ids !== undefined) {
    if (action !== "approve") return { ok: false, res: bad("ids applies to approve only") };
    if (body.id !== undefined) return { ok: false, res: bad("give id or ids, not both") };
    if (!Array.isArray(body.ids) || !body.ids.length || body.ids.length > IDS_MAX || !body.ids.every(posInt)) {
      return { ok: false, res: bad(`ids must be a list of 1-${IDS_MAX} recommendation ids`) };
    }
    ids = [...new Set(body.ids)];
  } else {
    if (!posInt(body.id)) return { ok: false, res: bad("id must be a positive integer") };
    ids = [body.id];
  }
  let reason = null;
  if (action === "reject") {
    if (!REC_REASONS.includes(body.reason)) return { ok: false, res: bad(`reason must be one of ${REC_REASONS.join(", ")}`) };
    reason = body.reason;
  } else if (body.reason != null) return { ok: false, res: bad("reason applies to reject only") };
  let edgeKind = null;
  if (body.edge_kind != null) {
    if (action !== "approve" && action !== "apply") return { ok: false, res: bad("edge_kind applies to approve and apply only") };
    if (!EDGE_KINDS.includes(body.edge_kind)) return { ok: false, res: bad(`edge_kind must be one of ${EDGE_KINDS.join(", ")}`) };
    edgeKind = body.edge_kind;
  }
  let entityKey = null;
  if (body.entity_key != null) {
    if ((action !== "approve" && action !== "apply") || ids.length > 1) return { ok: false, res: bad("entity_key applies to one approve or apply") };
    if (typeof body.entity_key !== "string" || !KEY_RE.test(body.entity_key)) return { ok: false, res: bad("entity_key must be an entity key") };
    entityKey = body.entity_key;
  }
  let note = null;
  if (body.note != null) {
    if (typeof body.note !== "string") return { ok: false, res: bad("note must be text") };
    note = body.note.replace(/\s+/g, " ").trim().slice(0, NOTE_MAX) || null;
  }
  let website = null;
  if (action === "set_website") {
    website = websiteOf(body.website);
    if (!website) return { ok: false, res: bad("website must be https://<host>/ with no path, port or IP address") };
  } else if (body.website != null) return { ok: false, res: bad("website applies to set_website only") };
  return { ok: true, ids, action, reason, edgeKind, entityKey, note, website };
}

const rowOf = (r) => ({ ...r, proposal: parse(r.proposal, {}) || {}, decisions: parse(r.decisions, []) || [], applied: r.applied == null ? null : parse(r.applied, null),
  hosts: parse(r.hosts, []) || [] });

// The default edge kind of a proposal: its own when additive, else relationship; never rival.
export const defaultEdgeKind = (proposal) => (DEFAULT_EDGE_KINDS.includes(proposal?.edge?.kind) ? proposal.edge.kind : "relationship");

// One recommendation's registry ops for an approval (pure). legistar: { slug } of an ok probe.
// -> { ok: true, target, ops: { entities, ids, edges, parents }, proposed, skipped, feeds } | { ok: false, code, error }
export function buildOps(row, { edgeKind = null, entityKey = null, legistar = null, universe = "u1" } = {}) {
  const p = row.proposal || {};
  const notEntity = Array.isArray(p.not_entity) ? p.not_entity : [];
  const subject = typeof row.subject === "string" && KEY_RE.test(row.subject) ? row.subject : null;
  const ops = { entities: [], ids: [], edges: [], parents: [] };
  const skipped = [];
  const feeds = Array.isArray(p.feeds) ? p.feeds.filter((x) => Number.isInteger(x)) : [];
  let target = null;
  if (row.kind === "source_class") return { ok: true, target: null, ops, proposed: null, skipped, feeds };
  if (row.kind === "legistar") {
    if (!legistar?.slug) return { ok: false, code: 409, error: `recommendation ${row.id}: no ok Legistar probe yet` };
    if (!subject) return { ok: false, code: 409, error: `recommendation ${row.id}: no covered name to watch from` };
    target = `legistar_${legistar.slug}`;
    if (!KEY_RE.test(target)) return { ok: false, code: 409, error: `recommendation ${row.id}: the probed client is not a valid key` };
    ops.entities.push({ key: target, kind: "agency", name: `${row.name} (Legistar)` });
    ops.ids.push({ entity_key: target, kind: "legistar_client", scope: "any", value: legistar.slug });
    ops.edges.push({ from_key: subject, kind: "watch", to_key: target });
  } else if (row.kind === "alias") {
    // A rename: the old name as an alias, the new legal name beside the old one, both on the subject.
    if (!subject) return { ok: false, code: 409, error: `recommendation ${row.id}: no entity to add the names to` };
    target = subject;
  } else {
    const ambiguous = Array.isArray(p.ambiguous) ? p.ambiguous : null;
    if (ambiguous?.length) {
      if (!entityKey || !ambiguous.includes(entityKey)) return { ok: false, code: 400, error: `recommendation ${row.id}: entity_key must be one of ${ambiguous.join(", ")}` };
      target = entityKey;
    } else if (p.entity?.entity_key) {
      if (entityKey && entityKey !== p.entity.entity_key) return { ok: false, code: 400, error: `recommendation ${row.id}: entity_key must be ${p.entity.entity_key}` };
      target = p.entity.entity_key;
    } else {
      if (entityKey) return { ok: false, code: 400, error: `recommendation ${row.id}: entity_key applies to an ambiguous name only` };
      const name = candidateName(p.entity?.name ?? row.name);
      target = name ? entityKeyOf(name) : "";
      if (!name || !target || !KEY_RE.test(target)) return { ok: false, code: 409, error: `recommendation ${row.id}: no usable entity name` };
      ops.entities.push({ key: target, kind: "company", name });
      if (words(name) >= 2) ops.ids.push({ entity_key: target, kind: "display_name", value: name });
      else skipped.push({ kind: "display_name", value: name, why: "one word" });
    }
    if (notEntity.includes(target)) return { ok: false, code: 409, error: `recommendation ${row.id}: ${target} is a known trap for this name` };
    if (subject && subject !== target) {
      ops.edges.push({ from_key: subject, kind: edgeKind ?? defaultEdgeKind(p), to_key: target });
      if (p.parent === subject) ops.parents.push({ key: target, parent_key: subject });
    }
  }
  if (row.kind !== "legistar") {
    for (const id of Array.isArray(p.ids) ? p.ids : []) {
      if (!isObj(id) || !ID_KINDS.includes(id.kind) || typeof id.value !== "string" || !id.value.trim()) continue;
      if (id.match && id.match !== "exact") { skipped.push({ kind: id.kind, value: id.value, why: id.match }); continue; }
      if (["alias", "legal_name", "display_name", "register_name"].includes(id.kind) && words(id.value) < 2) {
        skipped.push({ kind: id.kind, value: id.value, why: "one word" });
        continue;
      }
      const out = { entity_key: target, kind: id.kind, value: id.value.trim() };
      if (typeof id.scope === "string") out.scope = id.scope;
      if (isObj(id.qualifier)) out.qualifier = id.qualifier;
      ops.ids.push(out);
    }
  }
  // Shared facts are the owner universe's (u1) until phase 7; another universe writes its edge only.
  let proposed = null;
  if (universe !== "u1") {
    proposed = { entities: ops.entities, ids: ops.ids, parents: ops.parents };
    const edges = ops.entities.length ? [] : ops.edges;
    return { ok: true, target, ops: { entities: [], ids: [], edges, parents: [] }, proposed, skipped, feeds };
  }
  return { ok: true, target, ops, proposed, skipped, feeds };
}

// The registry rows of one approval among a combined op "add" answer.
function appliedFor(applied, target) {
  return (applied || []).filter((a) => (a.target_kind === "entity" && a.key === target) || (a.target_kind === "id" && a.entity_key === target)
    || (a.target_kind === "edge" && a.to_key === target) || (a.target_kind === "parent" && a.key === target));
}

// One candidate cell (u1 mirrored rows only). It runs after the recommendation's update has committed,
// so an error here is returned as skipped and never fails the decision (its audit row still follows).
// -> null (no candidate) | { id, cell, ... }
async function candidateStep(db, row, action, reason, note, role) {
  try {
    return await candidateCell(db, row, action, reason, note, role);
  } catch {
    return { id: row.candidate_id, skipped: "candidate step failed" };
  }
}

async function candidateCell(db, row, action, reason, note, role) {
  if (row.universe_id !== "u1" || row.candidate_id == null) return null;
  let cur;
  try {
    cur = await db.prepare(SQL.candidate).bind(row.candidate_id).first();
  } catch (e) {
    if (isMissingTable(e)) return { id: row.candidate_id, skipped: "no candidate table" };
    throw e;
  }
  if (!cur) return { id: row.candidate_id, skipped: `unknown candidate ${row.candidate_id}` };
  const cell = CANDIDATE_CELLS[action]?.[cur.status] ?? null;
  if (!cell) return { id: cur.id, was: cur.status, action: "none" };
  // expect: the status read here, so a Tuning-page decision that lands in between is never overwritten
  // (decideCandidate then refuses as "changed meanwhile", returned as skipped).
  const r = await decideCandidate(db, { id: cur.id, action: cell, reason: cell === "reject" ? (reason === "wrong_entity" ? "wrong_name" : reason) : null, note,
    tickers: null, expect: cur.status }, role);
  if (r.missingTable) return { id: cur.id, skipped: "no candidate table" };
  if (!r.ok) return { id: cur.id, was: cur.status, skipped: r.error };
  return { id: cur.id, was: r.was, status: r.status, action: cell };
}

// The audit row's view of a candidate step: ids and statuses only (a refusal as skipped: true).
const auditCandidate = (c) => ({ id: c.id, was: c.was ?? null, status: c.status ?? null, action: c.action ?? null, ...(c.skipped ? { skipped: true } : {}) });

// deps (tests): { registryEdit, now }
export async function recDecide(env, body, who, deps = {}) {
  const off = recsOff(env);
  if (off) return off;
  const v = validate(body);
  if (!v.ok) return v.res;
  const db = env.DB;
  const u = universeOf(who);
  const now = Number(deps.now) || Date.now();
  const at = nowIso(now);
  const role = typeof who?.actor === "string" && who.actor ? who.actor : "app";
  let rows;
  try {
    rows = ((await db.prepare(SQL.rows).bind(u, JSON.stringify(v.ids)).all())?.results || []).map(rowOf);
  } catch (e) {
    if (isMissingTable(e)) return json({ error: "recommendations not available yet: migration 0028 is not applied" }, 404);
    throw e;
  }
  const byId = new Map(rows.map((r) => [r.id, r]));
  const missing = v.ids.find((id) => !byId.has(id));
  if (missing != null) return json({ error: `unknown recommendation ${missing}` }, 404);
  const list = v.ids.map((id) => byId.get(id));
  for (const r of list) {
    if (!FROM[v.action].includes(r.status)) return json({ error: `recommendation ${r.id} is ${r.status}: ${v.action} applies to ${FROM[v.action].join(" or ")} only` }, 409);
    if (v.action === "apply" && r.applied != null) return json({ error: `recommendation ${r.id} is already applied` }, 409);
  }
  if (v.action === "set_website") return setWebsite(env, list[0], v, who, u, at, now);
  if (v.action === "approve" || v.action === "apply") return approve(env, list, v, who, u, at, role, deps);
  // reject, snooze, reopen: the row only (and the candidate cell).
  const r = list[0];
  const decision = { at, by: role, action: v.action, reason: v.reason, note: v.note, ...(v.action === "reject" ? { hosts_n: r.hosts.length } : {}) };
  const until = v.action === "snooze" ? nowIso(now + SNOOZE_DAYS * DAY) : null;
  const res = await db.prepare(decideSql(v.action)).bind(TO[v.action], JSON.stringify(decision), null, until, r.id, u).run();
  if (!res.meta?.changes) return json({ error: `recommendation ${r.id} changed while deciding: reload` }, 409);
  const candidate = await candidateStep(db, r, v.action, v.reason, v.note, role);
  const after = { status: TO[v.action], ...(candidate ? { candidate: auditCandidate(candidate) } : {}) };
  if (v.action === "reject") await audit(env.DB, who, { action: "rec_reject", target_kind: "recommendation", target_id: r.id, before: { status: r.status }, after });
  else if (v.action === "snooze") await audit(env.DB, who, { action: "rec_snooze", target_kind: "recommendation", target_id: r.id, before: { status: r.status }, after });
  else await audit(env.DB, who, { action: "rec_reopen", target_kind: "recommendation", target_id: r.id, before: { status: r.status }, after });
  return json({ ok: true, id: r.id, status: TO[v.action], was: r.status, ...(until ? { snooze_until: until } : {}), ...(candidate ? { candidate } : {}) });
}

async function setWebsite(env, r, v, who, u, at, now) {
  const db = env.DB;
  const proposal = { ...r.proposal, website: v.website, website_by: "owner" };
  const decision = { at, by: typeof who?.actor === "string" ? who.actor : "app", action: "set_website", reason: null, note: v.note, website: v.website };
  const res = await db.prepare(SQL.website).bind(JSON.stringify(proposal), nowIso(now), JSON.stringify(decision), r.id, u, r.decisions.length).run();
  if (!res.meta?.changes) return json({ error: `recommendation ${r.id} changed while deciding: reload` }, 409);
  await audit(env.DB, who, { action: "rec_website", target_kind: "recommendation", target_id: r.id, before: { status: r.status }, after: { status: r.status, probe_state: "todo" } });
  return json({ ok: true, id: r.id, status: r.status, website: v.website, probe_state: "todo" });
}

async function approve(env, list, v, who, u, at, role, deps) {
  const db = env.DB;
  const edit = typeof deps.registryEdit === "function" ? deps.registryEdit : registryEdit;
  const needsRegistry = list.some((r) => r.kind !== "source_class");
  if (needsRegistry && !(await getMeta(db, "registry_version"))) return json({ error: "registry not ready" }, 409);
  const plans = [];
  for (const r of list) {
    let legistar = null;
    if (r.kind === "legistar") {
      const probes = (await db.prepare(SQL.legistar).bind(r.target_key).all())?.results || [];
      const hit = probes.map((x) => ({ slug: parse(x.detail, {})?.slug ?? String(x.url).split("/")[4] ?? null })).find((x) => typeof x.slug === "string" && /^[a-z0-9]{1,40}$/.test(x.slug));
      legistar = hit || null;
    }
    const plan = buildOps(r, { edgeKind: v.edgeKind, entityKey: v.entityKey, legistar, universe: u });
    if (!plan.ok) return json({ error: plan.error }, plan.code);
    plans.push({ r, plan });
  }
  const linked = plans.filter(({ r, plan }) => r.kind !== "legistar" && plan.ops.edges.length);
  if (linked.length) {
    const live = await liveEntityKeys(db, linked.flatMap(({ plan }) => plan.ops.edges.map((e) => e.from_key)));
    for (const { plan } of plans) for (const e of plan.ops.entities) live.add(e.key); // written by this same call
    for (const { plan } of linked) {
      const gone = plan.ops.edges.filter((e) => !live.has(e.from_key));
      if (!gone.length) continue;
      plan.ops.edges = plan.ops.edges.filter((e) => live.has(e.from_key));
      plan.ops.parents = plan.ops.parents.filter((p) => live.has(p.parent_key));
      plan.skipped.push(...gone.map((e) => ({ kind: "edge", value: `${e.from_key} ${e.kind}`, why: "no registry entry" })));
    }
  }
  const ops = { entities: [], ids: [], edges: [], parents: [] };
  for (const { plan } of plans) for (const k of Object.keys(ops)) ops[k].push(...plan.ops[k]);
  // One op "add" for the whole call ("Approve selected"); its origin names the lowest id.
  const origin = `approve:${u}:rec:${Math.min(...list.map((r) => r.id))}`;
  let version = null, applied = [];
  if (Object.values(ops).some((x) => x.length)) {
    const res = await edit(env, { op: "add", ...ops }, who, { origin });
    if (!res?.ok) return json({ error: `registry: ${res?.error ?? "not written"}` }, Number(res?.status) || 500);
    version = res.version ?? null;
    applied = Array.isArray(res.applied) ? res.applied : [];
  }
  const stmts = [];
  const out = [];
  for (const { r, plan } of plans) {
    const mine = {
      version, origin: version ? origin : null, rows: plan.target ? appliedFor(applied, plan.target) : [],
      ...(plan.proposed ? { proposed: plan.proposed } : {}), ...(plan.skipped.length ? { skipped: plan.skipped } : {}), feeds: plan.feeds,
      ...(list.length > 1 ? { with: list.map((x) => x.id) } : {}),
    };
    const decision = { at, by: role, action: v.action, reason: null, note: v.note, edge_kind: plan.ops.edges[0]?.kind ?? null, ...(v.entityKey ? { entity_key: v.entityKey } : {}) };
    stmts.push(db.prepare(decideSql(v.action)).bind("approved", JSON.stringify(decision), JSON.stringify(mine), null, r.id, u));
    out.push({ r, mine });
  }
  const results = await db.batch(stmts);
  const changed = [];
  const lost = [];
  results.forEach((x, i) => (Number(x?.meta?.changes) ? changed : lost).push(out[i]));
  const done = [];
  for (const { r, mine } of changed) {
    const candidate = v.action === "approve" ? await candidateStep(db, r, "approve", null, v.note, role) : null;
    const after = { status: "approved", rows: mine.rows.length, ...(candidate ? { candidate: auditCandidate(candidate) } : {}) };
    if (v.action === "approve") await audit(env.DB, who, { action: "rec_approve", target_kind: "recommendation", target_id: r.id, before: { status: r.status }, after });
    else await audit(env.DB, who, { action: "rec_apply", target_kind: "recommendation", target_id: r.id, before: { status: r.status }, after });
    done.push({ id: r.id, status: "approved", was: r.status, applied: mine, ...(candidate ? { candidate } : {}) });
  }
  if (lost.length) {
    return json({ error: `recommendation ${lost.map((x) => x.r.id).join(", ")} changed while deciding: reload`, done }, 409);
  }
  return json(list.length === 1 ? { ok: true, ...done[0] } : { ok: true, decided: done });
}
