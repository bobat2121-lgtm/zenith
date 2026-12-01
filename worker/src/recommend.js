// Phase 4 recommendations: the cron stage "recommend" and GET /v1/recs (dark: RECS=on).
//   app, admin : GET /v1/recs?status=open|approved|rejected|snoozed|known|history&kind=&limit=30
//   cron       : recommendTick(env, { now }) -> { ran: false } (off, no table, nothing done) | { ran: true, ... }
// Zenith notices by itself, with no model call, when the coverage universe grows or changes, and puts
// a recommendation in front of the owner: who the entity is, its ids, how it relates to a covered
// name, the evidence and any free feed found. Recommendations only ADD rows for the owner to decide;
// strength orders the panel and never hides a row, and nothing here feeds a view, rank, gate or grade.
//
// What a tick does (RECS exactly "on"; anything else: 0 D1 calls):
//   every tick   three reads (the stage's meta keys, the expansion queue's signature, the due probes);
//                detection when a sighting or a decision happened since the last pass
//                (rec_touched_at, the signature) or at minute 0-4 of the hour; then up to PROBE_ROWS
//                due probes (rec-probes.js, at most 12 s).
//   detection    the mirror of expansion_candidates (each new evidence key a trigger, each newer
//                candidate decision applied; same universe only); hourly also owner raises on aux
//                items whose named entity is unknown (raise_examples, owner_grade), missed 8-Ks of the
//                recall check queued for the SEC reader (recall_missed), filer renames (the SEC items
//                cursor and the seed's former names), register nominations (news-monitor item_matches,
//                SELECT only) and the snooze wake-up; once a UTC day the TxDMV operators, repeated
//                rivals in media, recurring civic places and the count-only signals (rec_signals:<u>);
//                once a UTC week the recall check's worst miss class (recall_miss, kind source_class).
// Writes: recommendations, and meta (the stage's keys and the rec_sec_seed queue) only. It never
// writes items, aux_items, grades, aux_grades, feedback, aux_feedback, raise_examples,
// expansion_candidates, sec_subsidiaries or news-monitor-db, and never sends anything.
// Every recommendations statement binds universe_id from universeOf (never a body or a query).
// Imports ./lib.js, ./rec-meta.js, ./registry.js, ./expansion-decide.js, ./covered.json and the two
// other recommendation modules (rec-probes.js, rec-sec-seed.js); never expansion.js, ingest.js,
// sec-parties.js, tuning.js, budget.js, delivery.js or discord.js.
import COVERED from "./covered.json";
import { json, nowIso, universeOf, candidateName, dedupeKey, LEGAL_SUFFIXES } from "./lib.js";
import { getMeta, setMeta, recsOn, recsOff } from "./rec-meta.js";
import { loadRegistry } from "./registry.js";
import { parse, isMissingTable } from "./expansion-decide.js";
import { runProbes, probeApplies, PROBE_ROWS, PROBE_BUDGET_MS } from "./rec-probes.js";
import { squashFiler, secSourcesOf, REC_SEED_META, REC_RENAMES_META, REC_FILER_META, REC_TOUCHED_META, SEED_QUEUE_MAX } from "./rec-sec-seed.js";

export const REC_MS = 8_000;            // detection's cooperative deadline
export const REC_OUTER_MS = 25_000;     // the outer bound (detection plus probes)
export const SCAN_LIMIT = 200;          // rows a cursor reads a pass
export const MIRROR_LIMIT = 2000;
export const EVIDENCE_KEEP = 8;
export const TRIGGERS_KEEP = 20;
export const SNOOZE_DAYS = 30;
const DAY = 86_400_000;
export const KINDS = ["entity", "edge", "ids", "alias", "legistar", "source_class"];
export const STATUSES = ["open", "approved", "rejected", "snoozed", "known"];
// Trigger weights; record triggers come from a primary record and alone may reopen a reject or lift
// strength above 79.
export const TRIGGERS = Object.freeze({
  sec_201: { weight: 90, record: true }, rename: { weight: 85, record: true }, ex21_new: { weight: 80, record: true },
  sec_2_1_signed: { weight: 75, record: true }, sec_101: { weight: 70, record: true }, register_nominee: { weight: 65, record: true },
  sec_ex10_periodic: { weight: 45, record: true }, grader_acquired: { weight: 75, record: false }, owner_grade: { weight: 70, record: false },
  grader_counterparty: { weight: 60, record: false }, aux_entity: { weight: 55, record: false }, repeated_rival: { weight: 50, record: false },
  wide_net_place: { weight: 45, record: false }, recall_miss: { weight: 30, record: false },
});
// The count-only signals (the panel header): written by the daily pass for its universe, read by
// GET /v1/recs; they never become a recommendation.
export const SIGNALS_DAYS = 30;
export const signalsKey = (u) => `rec_signals:${u}`;
// Default edge kinds (all additive; rival is written only when the owner picks it).
const EDGE_OF = { acquired: "watch", subsidiary: "watch", acquirer: "relationship", customer: "customer", supplier: "supplier", partner: "partner",
  award: "program", repeated: "relationship", register: "watch", related: "relationship", rival: "relationship" };
export const META = Object.freeze({ touched: REC_TOUCHED_META, mirrorAt: "rec_mirror_at", mirrorSig: "rec_mirror_sig", owner: "rec_cursor_owner",
  items: "rec_cursor_items", daily: "rec_daily_at", hourly: "rec_hourly_at", weekly: "rec_weekly_at" });
// Nomination reader keys (news-monitor item_matches, basis 'nominate') and the registers whose labels
// are organisations by construction; any other label needs a legal-suffix or organisation word.
export const NOMINATION_KEYS = Object.freeze(["govinfo_committee_reports", "fmcsa_inspections", "fmcsa_census"]);
export const ORG_REGISTERS = Object.freeze(["txdmv_av_authorizations", "fmcsa_census", "govinfo_committee_reports"]);
const ORG_WORDS = ["company", "corporation", "group", "holdings", "systems", "technologies", "technology", "logistics", "transport", "transportation",
  "trucking", "freight", "services", "industries", "partners", "association", "authority", "agency", "department", "university", "foundation",
  "institute", "laboratories", "labs", "robotics", "aerospace", "motors", "airlines", "aviation", "energy", "solutions", "enterprises"];
const PLACEHOLDERS = new Set(["industry media", "unknown", "various", "other company", "other"].map(dedupeKey));
const EXCHANGE_RE = /\((?:NASDAQ|Nasdaq|NYSE|NYSE American|NYSE Arca|OTCQB|OTCQX|OTC|TSX|TSXV|TSX-V|ASX|Cboe|LSE|AMEX)\s*:\s*[A-Z][A-Z.]{0,6}\)/;
const TITLE_RE = /^(.+): (\S+)(?: \[Items? ([^\]]*)\])? filed (\d{4}-\d{2}-\d{2})$/;
const FOLDER_RE = /^https:\/\/www\.sec\.gov\/Archives\/edgar\/data\/(\d+)\/(\d{18})\//;
const PERIODIC = new Set(["10-Q", "10-K", "10-K/A"]);
const EIGHT_K = new Set(["8-K", "8-K/A"]);

const clip = (v, n) => (v == null ? null : String(v).replace(/\s+/g, " ").trim().slice(0, n) || null);
export function hostOf(url) {
  try { return new URL(String(url)).hostname.toLowerCase().replace(/^www\./, ""); } catch { return null; }
}
const daysAgo = (now, n) => nowIso(now - n * DAY);

// --- Strength --------------------------------------------------------------------------------------------
// raw = top weight + 5 per further distinct trigger + 3 per further host (at most 5), capped at 100 with a
// record trigger and 79 without; aged down 1 a day every 2 days since the newest evidence, floor 30.
export function strengthOf(triggers, hosts, newestAt, now) {
  if (!triggers.length) return 0;
  const top = Math.max(...triggers.map((t) => t.weight));
  const distinct = new Set(triggers.map((t) => t.trigger)).size;
  let raw = top + 5 * (distinct - 1) + 3 * Math.min(5, Math.max(0, hosts.length - 1));
  raw = Math.min(raw, triggers.some((t) => t.record) ? 100 : 79);
  const age = newestAt && Number.isFinite(Date.parse(newestAt)) ? Math.max(0, Math.floor((now - Date.parse(newestAt)) / DAY)) : 0;
  return Math.max(0, Math.min(100, Math.max(Math.min(raw, 30), raw - Math.floor(age / 2))));
}

// --- Classification of an expansion evidence entry -------------------------------------------------------------
// ev: { kind, item_id?, accession?, url, title, at, origin, party?, relation?, src?, form?, items?, seed?, site? }
export function classify(ev, cand) {
  const rel = ev.relation ?? cand?.relation ?? null;
  if (ev.origin === "sec_filing") {
    const t = TITLE_RE.exec(String(ev.title ?? "").trim());
    const form = String(ev.form ?? t?.[2] ?? "").toUpperCase();
    const items = Array.isArray(ev.items) ? ev.items : t?.[3] ? t[3].split(",").map((s) => s.trim()) : [];
    switch (ev.src) {
      case "item_201": return "sec_201";
      case "item_101": return "sec_101";
      case "ex21": return "ex21_new";
      case "ex2_1": return items.includes("2.01") ? "sec_201" : EIGHT_K.has(form) ? "sec_2_1_signed" : "sec_ex10_periodic";
      case "ex10": return EIGHT_K.has(form) ? "sec_101" : "sec_ex10_periodic";
      default: break;
    }
    if (EIGHT_K.has(form)) {
      if (rel === "acquired") return items.includes("2.01") ? "sec_201" : "sec_2_1_signed";
      return "sec_101";
    }
    if (PERIODIC.has(form) && rel === "subsidiary") return "ex21_new";
    return "sec_ex10_periodic";
  }
  if (ev.origin === "grader_relation") return ["acquired", "acquirer", "subsidiary"].includes(rel) ? "grader_acquired" : "grader_counterparty";
  if (ev.origin === "aux_entity") return "aux_entity";
  return null;
}
// The weakest trigger consistent with a candidate's origins (an evidence entry no longer kept).
export function weakestOf(origins) {
  const by = { sec_filing: "sec_ex10_periodic", grader_relation: "grader_counterparty", aux_entity: "aux_entity" };
  const ts = (origins || []).map((o) => by[o]).filter(Boolean);
  return ts.length ? ts.sort((a, b) => TRIGGERS[a].weight - TRIGGERS[b].weight)[0] : null;
}
const evKey = (ev) => (ev.kind === "sec" ? `sec:${ev.accession}` : `${ev.kind}:${ev.item_id}`);

// --- Hits ------------------------------------------------------------------------------------------------------
// A hit: { u, trigger, name, subject, ref, at, url?, title?, host?, seed?, ids?, relation?, kind?, target?,
//   extra?: proposal fields, candidate?, known? }. prepareHit resolves it against the universe's registry.
function edgeKindFor(hit) {
  if (hit.edgeKind) return hit.edgeKind;
  if (hit.trigger === "repeated_rival") return EDGE_OF.repeated;
  if (hit.trigger === "register_nominee") return EDGE_OF[hit.relation] || EDGE_OF.register;
  return EDGE_OF[hit.relation] || EDGE_OF.related;
}

export function prepareHit(hit, reg, counts) {
  const def = TRIGGERS[hit.trigger];
  if (!def) return null;
  const name = candidateName(hit.name);
  if (!name) { counts.bad_names++; return null; }
  const subject = clip(hit.subject, 80) || "";
  const proposal = { ...(hit.extra || {}) };
  let kind = hit.kind || "entity";
  let target = hit.target || dedupeKey(name);
  if (!target) { counts.bad_names++; return null; }
  let known = Boolean(hit.known);
  if (!hit.kind) {
    proposal.entity = { name };
    if (reg) {
      const notEntity = [...new Set(reg.trapsOf(name).filter((t) => !(t.class === "collision" && t.also_entity)).map((t) => t.near))].sort();
      if (notEntity.length) proposal.not_entity = notEntity;
      let resolved = null;
      for (const id of hit.ids || []) {
        const k = reg.resolveId(id.kind, id.value);
        if (k && !notEntity.includes(k)) { resolved = k; break; }
      }
      let ambiguous = null;
      if (!resolved) {
        const r = reg.resolveName(name);
        if (r?.key && !notEntity.includes(r.key)) resolved = r.key;
        else if (r?.ambiguous) ambiguous = r.candidates.filter((k) => !notEntity.includes(k));
      }
      if (resolved) {
        if (subject && resolved === subject) { counts.self_drops++; return null; }
        const hasEdge = subject ? reg.edges(subject).some((e) => e.to_key === resolved) : false;
        proposal.entity = { name, entity_key: resolved };
        if (!hasEdge) { kind = "edge"; known = false; } else if ((hit.ids || []).length) { kind = "ids"; known = false; } else { kind = "edge"; known = true; }
      } else if (ambiguous?.length) {
        kind = "edge";
        proposal.ambiguous = ambiguous;
        known = false;
      }
    }
    proposal.edge = { kind: edgeKindFor(hit), direction: "from_subject" };
    if (subject && ["acquired", "subsidiary"].includes(hit.relation)) proposal.parent = subject;
  }
  if ((hit.ids || []).length) proposal.ids = hit.ids;
  if (hit.title && EXCHANGE_RE.test(String(hit.title))) proposal.sec_eligible = true;
  const host = hit.host ?? (hit.url ? hostOf(hit.url) : null);
  const evidence = { ref: hit.ref, kind: hit.evKind || hit.ref.split(":")[0], ...(hit.item_id ? { item_id: hit.item_id } : {}),
    ...(hit.accession ? { accession: hit.accession } : {}), ...(hit.record_id ? { record: hit.record_id } : {}),
    url: hit.url ? String(hit.url).slice(0, 500) : null, host: host || null, title: clip(hit.title, 300), at: clip(hit.at, 40), trigger: hit.trigger,
    ...(hit.site ? { site: hit.site } : {}) };
  return { u: hit.u, kind, target, subject, name, known, proposal, record: def.record,
    trigger: { trigger: hit.trigger, weight: def.weight, record: def.record, at: clip(hit.at, 40), ref: hit.ref },
    evidence, ref: hit.ref, host: def.record ? null : host, seed: Boolean(hit.seed), candidate: hit.candidate || null };
}

// --- Merging a prepared hit into its row -------------------------------------------------------------------------
const NEVER_REOPEN = new Set(["wrong_entity", "wrong_name"]);
const ROW_JSON = ["triggers", "proposal", "evidence", "seen", "hosts", "decisions", "applied"];
export function rowOf(r) {
  const out = { ...r };
  for (const k of ROW_JSON) out[k] = r[k] == null ? (k === "applied" ? null : k === "proposal" ? {} : []) : parse(r[k], k === "proposal" ? {} : k === "applied" ? null : []);
  return out;
}
const snapshot = (row) => JSON.stringify(Object.fromEntries(Object.entries(row).filter(([k]) => !["last_seen_at", "_new", "_n", "_fresh"].includes(k))));
const lastOf = (list, f) => { for (let i = list.length - 1; i >= 0; i--) if (f(list[i])) return list[i]; return null; };

function newRow(p, now) {
  return { _new: true, universe_id: p.u, kind: p.kind, target_key: p.target, subject: p.subject, name: p.name, top_trigger: p.trigger.trigger,
    triggers: [], strength: 0, proposal: {}, evidence: [], seen: [], hosts: [], candidate_id: null, candidate_status: null, candidate_decided_at: null,
    status: p.known ? "known" : "open", snooze_until: null, decisions: [], applied: null, history: p.seed ? 1 : 0, probe_state: "none",
    probe_next_at: null, created_at: now, last_seen_at: now };
}
function mergeProposal(row, p) {
  const prop = row.proposal;
  const q = p.proposal;
  if (q.entity && (!prop.entity || q.entity.entity_key)) prop.entity = q.entity;
  if (q.not_entity) prop.not_entity = [...new Set([...(prop.not_entity || []), ...q.not_entity])].sort();
  if (q.ambiguous) prop.ambiguous = q.ambiguous;
  else if (prop.ambiguous && q.entity?.entity_key) delete prop.ambiguous;
  if (q.ids) {
    const have = new Set((prop.ids || []).map((i) => `${i.kind}|${i.value}`));
    prop.ids = [...(prop.ids || []), ...q.ids.filter((i) => !have.has(`${i.kind}|${i.value}`))];
  }
  if (q.edge && !prop.edge) prop.edge = q.edge;
  if (q.parent && !prop.parent) prop.parent = q.parent;
  if (q.slugs && !prop.slugs) prop.slugs = q.slugs;
  if (q.sec_eligible) prop.sec_eligible = true;
  for (const k of ["renamed_to", "watch_from", "rival_hint", "class"]) if (q[k] !== undefined && prop[k] === undefined) prop[k] = q[k];
  if (!prop.feeds) prop.feeds = [];
}

// Applies one prepared hit. counts: reopened, mirror_conflicts.
export function mergeHit(row, p, now, counts) {
  const seenBefore = row.seen.includes(p.ref);
  if (!seenBefore) { row.seen.push(p.ref); row._fresh = true; }
  row.evidence = [p.evidence, ...row.evidence.filter((e) => e.ref !== p.ref)]
    .sort((a, b) => String(b.at ?? "").localeCompare(String(a.at ?? ""))).slice(0, EVIDENCE_KEEP);
  if (!row.triggers.some((t) => t.trigger === p.trigger.trigger && t.ref === p.ref)) {
    row.triggers = [...row.triggers, p.trigger].sort((a, b) => b.weight - a.weight || String(b.at ?? "").localeCompare(String(a.at ?? ""))).slice(0, TRIGGERS_KEEP);
  }
  if (p.host && !row.hosts.includes(p.host)) row.hosts.push(p.host);
  if (!p.seed && row.history) row.history = 0;
  if (!row._new && p.kind !== row.kind && row.status !== "approved") {
    row.decisions.push({ at: now, by: "system", action: "kind", from_kind: row.kind, to_kind: p.kind });
    row.kind = p.kind;
  }
  mergeProposal(row, p);
  // R5: a reject never cuts necessary output. A record trigger with a new evidence key, or 3 new
  // distinct hosts since the decision, reopens it; wrong_entity and wrong_name never reopen.
  if (row.status === "rejected") {
    const rej = lastOf(row.decisions, (d) => d.action === "reject");
    if (rej && !NEVER_REOPEN.has(rej.reason)) {
      const base = Number.isInteger(rej.hosts_n) ? rej.hosts_n : row.hosts.length - row.evidence.filter((e) => e.host && e.at && rej.at && e.at > rej.at && !TRIGGERS[e.trigger]?.record).length;
      const why = p.record && !seenBefore ? "record" : row.hosts.length - base >= 3 ? "hosts" : null;
      if (why) {
        row.status = "open";
        row.decisions.push({ at: now, by: "system", action: "reopen", why, ref: p.ref });
        counts.reopened++;
      }
    }
  }
}

// A candidate's newest decision, applied to its mirrored recommendation (same universe only).
export function applyCandidate(row, cand, now, counts) {
  if (cand.universe_id !== row.universe_id) return;
  row.candidate_id = cand.id;
  row.candidate_status = cand.status;
  const decisions = parse(cand.decisions, []);
  const last = Array.isArray(decisions) && decisions.length ? decisions[decisions.length - 1] : null;
  if (!last?.at || (row.candidate_decided_at && last.at <= row.candidate_decided_at)) return;
  row.candidate_decided_at = last.at;
  const own = lastOf(row.decisions, (d) => d.by !== "mirror" && d.by !== "system");
  if (own && own.at > last.at) { counts.mirror_conflicts++; return; }
  const mark = (status, extra = {}) => {
    row.decisions.push({ at: now, by: "mirror", action: last.action, reason: last.reason ?? null, note: null, candidate: cand.id, ...extra });
    row.status = status;
  };
  if (last.action === "approve" && ["open", "snoozed", "known"].includes(row.status)) mark("approved");
  else if (last.action === "compiled" && row.status !== "approved") mark("approved", { note: "compiled" });
  else if (last.action === "reject" && ["open", "snoozed"].includes(row.status)) mark("rejected", { hosts_n: row.hosts.length });
  else if (last.action === "reopen" && row.status === "known") mark("open");
}

// --- Writing ---------------------------------------------------------------------------------------------------
const COLS = ["universe_id", "kind", "target_key", "subject", "name", "top_trigger", "triggers", "strength", "proposal", "evidence", "seen", "hosts",
  "candidate_id", "candidate_status", "candidate_decided_at", "status", "snooze_until", "decisions", "applied", "history", "probe_state", "probe_next_at",
  "created_at", "last_seen_at"];
const value = (row, k) => (ROW_JSON.includes(k) ? (row[k] == null ? null : JSON.stringify(row[k])) : row[k] ?? null);
export const SQL = {
  meta: `SELECT key, value FROM meta WHERE key IN (${[...Object.values(META), REC_RENAMES_META].map((k) => `'${k}'`).join(", ")})`,
  signature: "SELECT MAX(last_seen_at) AS seen, COUNT(*) AS n, TOTAL(json_array_length(decisions)) AS d FROM expansion_candidates",
  ready: "SELECT 1 FROM recommendations WHERE universe_id = ?1 LIMIT 1",
  rows: "SELECT * FROM recommendations WHERE universe_id = ?1 AND target_key IN (SELECT value FROM json_each(?2))",
  insert: `INSERT INTO recommendations (${COLS.join(", ")}) VALUES (${COLS.map((_, k) => `?${k + 1}`).join(", ")})
  ON CONFLICT (universe_id, target_key, subject) DO NOTHING`,
  // Guarded: a decision made between the read and this write (its decisions grew) wins; the hit is
  // seen again on a later pass.
  update: `UPDATE recommendations SET kind = ?3, name = ?4, top_trigger = ?5, triggers = ?6, strength = ?7, proposal = ?8, evidence = ?9, seen = ?10,
  hosts = ?11, candidate_id = ?12, candidate_status = ?13, candidate_decided_at = ?14, status = ?15, decisions = ?16, history = ?17, probe_state = ?18,
  probe_next_at = ?19, last_seen_at = ?20 WHERE id = ?1 AND universe_id = ?2 AND json_array_length(decisions) = ?21`,
  mirror: `SELECT id, universe_id, status, origins, relation, subject, tickers, seen, evidence, known, decisions, last_seen_at, name, dedupe_key
  FROM expansion_candidates LIMIT ${MIRROR_LIMIT}`,
  owner: `SELECT id, universe_id, item_id, subject, subject_name, source_key, title, labelled_at FROM raise_examples
  WHERE id > ?1 AND pipeline = 'aux' AND label IN ('high','medium','too_low') ORDER BY id LIMIT ${SCAN_LIMIT}`,
  recall: `SELECT accession, cik, ticker, form, filed FROM recall_filings
WHERE universe_id = ?1 AND status IN ('missed','collected_only') AND form IN ('8-K','8-K/A')
  AND accession NOT IN (SELECT accession FROM sec_seed_done)
ORDER BY filed DESC, accession LIMIT 50`,
  itemsMax: "SELECT MAX(id) AS id FROM items",
  items: `SELECT id, source_key, ticker, url, title, nm_first_seen FROM items WHERE id > ?1 ORDER BY id LIMIT ${SCAN_LIMIT}`,
  nominations: "SELECT record_id, ticker, label, reason FROM item_matches WHERE source_key = ? AND record_id >= 'nominate:' AND record_id < 'nominate;' AND basis = 'nominate' LIMIT 500",
  txdmv: "SELECT DISTINCT subject FROM series_points WHERE series = 'txdmv_av_vehicles' AND period >= ?1 LIMIT 500",
  txdmvTickers: "SELECT DISTINCT ticker FROM series_points WHERE series = 'txdmv_av_vehicles' AND ticker IS NOT NULL LIMIT 20",
  rivals: `SELECT i.id, i.url, i.title, i.nm_first_seen, g.universe_id, g.entity, g.score, g.reads_through FROM aux_items i JOIN aux_grades g ON g.id = i.grade_id
  WHERE i.nm_first_seen >= ?1 AND i.status = 'media' LIMIT 3000`,
  places: "SELECT id, ticker, url, title, nm_first_seen FROM items WHERE nm_first_seen >= ?1 ORDER BY nm_first_seen DESC LIMIT 5000",
  clients: "SELECT key FROM source_state WHERE key >= 'legistar_' AND key < 'legistar~' LIMIT 200",
  fanout: "SELECT value FROM register_state WHERE source_key = 'legistar_fanout' AND subject = '_' AND field = 'state' LIMIT 1",
  snooze: `UPDATE recommendations SET status = 'open', decisions = json_insert(decisions, '$[#]', json(?3))
  WHERE universe_id = ?1 AND status = 'snoozed' AND snooze_until <= ?2`,
  // +universe_id: still bound, but kept off the index choice so the partial rec_probe index serves the
  // due rows (rec_open would walk every row of the universe and sort).
  due: `SELECT id, universe_id, kind, target_key, name, subject, proposal, evidence, probe_next_at FROM recommendations
  WHERE probe_state = 'todo' AND probe_next_at <= ?2 AND +universe_id = ?1 ORDER BY probe_next_at LIMIT ${PROBE_ROWS}`,
  probed: "UPDATE recommendations SET probe_state = ?3, probe_next_at = ?4, proposal = ?5 WHERE id = ?1 AND universe_id = ?2",
  // Appends entries to the rec_sec_seed queue as stored when the statement runs (a seed run may have
  // rewritten it since this tick read it): stored entries first, then the new ones whose accession is
  // not there yet, at most SEED_QUEUE_MAX. A stored value that is not a JSON array is replaced.
  queueAppend: `INSERT INTO meta (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = (
    SELECT json_group_array(json(v)) FROM (
      SELECT v FROM (
        SELECT o.value AS v, 0 AS g, o.key AS k FROM json_each(CASE WHEN json_valid(meta.value) AND json_type(meta.value) = 'array' THEN meta.value ELSE '[]' END) o
         WHERE o.type = 'object'
        UNION ALL
        SELECT n.value, 1, n.key FROM json_each(?2) n
         WHERE NOT EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(meta.value) AND json_type(meta.value) = 'array' THEN meta.value ELSE '[]' END) o
                            WHERE json_extract(o.value, '$.accession') IS json_extract(n.value, '$.accession')))
      ORDER BY g, k LIMIT ${SEED_QUEUE_MAX}))`,
  // Clears the seed's renames only when they are still the list this tick read.
  renamesDone: "DELETE FROM meta WHERE key = ?1 AND value = ?2",
  // The recall check's worst miss class (counts only; weekly).
  recallMiss: `SELECT kind, COUNT(*) AS n FROM recall_events WHERE universe_id = ?1 AND status = 'missed'
  GROUP BY kind ORDER BY n DESC, kind LIMIT 1`,
  // Count-only signals of one universe's grades since ?2: acquisition grades whose item no grader
  // relation entry names (no 'coverage:<item>' sighting key in that universe's candidates), and
  // product or deployment grades of 60 or more. Items, not grades, are counted. +item_id keeps the
  // item index off the plan, so the graded_at index bounds the read to the window.
  signals: `SELECT
  (SELECT COUNT(*) FROM (SELECT DISTINCT +g.item_id FROM grades g WHERE g.universe_id = ?1 AND g.graded_at >= ?2 AND g.event_type = 'acquisition'
     AND ('coverage:' || g.item_id) NOT IN (SELECT s.value FROM expansion_candidates c, json_each(c.seen) s WHERE c.universe_id = ?1))) AS acquisition_no_relation,
  (SELECT COUNT(*) FROM (SELECT DISTINCT +g.item_id FROM grades g WHERE g.universe_id = ?1 AND g.graded_at >= ?2 AND g.event_type IN ('product','deployment')
     AND g.score >= 60)) AS product_60`,
};

async function readRows(db, u, targets) {
  const out = new Map();
  const list = [...targets];
  for (let i = 0; i < list.length; i += 200) {
    const res = (await db.prepare(SQL.rows).bind(u, JSON.stringify(list.slice(i, i + 200))).all())?.results || [];
    for (const r of res) out.set(`${r.target_key}|${r.subject}`, { ...rowOf(r), _n: parse(r.decisions, []).length });
  }
  return out;
}

// Applies hits (and mirrored candidates) to one universe's rows and writes what changed.
// -> number of rows written
async function applyHits(env, ctx, hits) {
  const db = env.DB;
  const byU = new Map();
  for (const h of hits) { if (!byU.has(h.u)) byU.set(h.u, []); byU.get(h.u).push(h); }
  let written = 0;
  for (const [u, list] of byU) {
    const reg = await ctx.regOf(u);
    const preps = list.map((h) => prepareHit(h, reg, ctx.counts)).filter(Boolean);
    if (!preps.length) continue;
    const rows = await readRows(db, u, new Set(preps.map((p) => p.target)));
    const before = new Map([...rows].map(([k, r]) => [k, snapshot(r)]));
    for (const p of preps) {
      const key = `${p.target}|${p.subject}`;
      let row = rows.get(key);
      if (!row) { row = newRow(p, ctx.at); rows.set(key, row); }
      mergeHit(row, p, ctx.at, ctx.counts);
      if (p.candidate) applyCandidate(row, p.candidate, ctx.at, ctx.counts);
    }
    const stmts = [];
    for (const [key, row] of rows) {
      row.top_trigger = row.triggers[0]?.trigger ?? row.top_trigger;
      row.strength = strengthOf(row.triggers, row.hosts, row.evidence[0]?.at ?? null, ctx.now);
      if (row._new) {
        if (probeApplies(row)) { row.probe_state = "todo"; row.probe_next_at = row.created_at; }
        stmts.push(db.prepare(SQL.insert).bind(...COLS.map((k) => value(row, k))));
        continue;
      }
      if (row.probe_state === "none" && probeApplies(row)) { row.probe_state = "todo"; row.probe_next_at = ctx.at; }
      if (snapshot(row) === before.get(key)) continue;
      if (row._fresh) row.last_seen_at = ctx.at;
      stmts.push(db.prepare(SQL.update).bind(row.id, u, row.kind, row.name, row.top_trigger, value(row, "triggers"), row.strength, value(row, "proposal"),
        value(row, "evidence"), value(row, "seen"), value(row, "hosts"), row.candidate_id, row.candidate_status, row.candidate_decided_at, row.status,
        value(row, "decisions"), row.history, row.probe_state, row.probe_next_at, row.last_seen_at, row._n));
    }
    for (let i = 0; i < stmts.length; i += 50) {
      const res = await db.batch(stmts.slice(i, i + 50));
      written += res.reduce((n, r) => n + (Number(r?.meta?.changes) || 0), 0);
    }
  }
  return written;
}

// --- Detection parts -----------------------------------------------------------------------------------------
// The mirror: every candidate's evidence keys as hits of its own universe, with its newest decision.
function mirrorHits(cands, counts) {
  const hits = [];
  for (const c of cands) {
    const seen = parse(c.seen, []);
    const evidence = parse(c.evidence, []).filter((e) => e && typeof e === "object");
    const origins = parse(c.origins, []);
    const tickers = parse(c.tickers, []);
    const subject = c.subject || (Array.isArray(tickers) && tickers[0]) || "";
    const candidate = { id: c.id, universe_id: c.universe_id, status: c.status, decisions: c.decisions };
    const base = { u: c.universe_id, name: c.name, subject, relation: c.relation, candidate, known: c.status === "known", target: c.dedupe_key };
    for (const key of Array.isArray(seen) ? seen : []) {
      const evs = evidence.filter((e) => evKey(e) === key);
      let trig = null, ev = null;
      for (const e of evs) {
        const t = classify(e, c);
        if (t && (!trig || TRIGGERS[t].weight > TRIGGERS[trig].weight)) { trig = t; ev = e; }
      }
      if (!trig) {
        trig = weakestOf(origins);
        if (!trig) continue;
        counts.evidence_evicted++;
      }
      const [kind, id] = String(key).split(":");
      hits.push({ ...base, trigger: trig, ref: key, evKind: kind, ...(kind === "sec" ? { accession: id } : { item_id: Number(id) }),
        url: ev?.url ?? null, title: ev?.title ?? null, at: ev?.at ?? c.last_seen_at, seed: Boolean(ev?.seed), site: ev?.site ?? null });
    }
  }
  return hits;
}

// Owner raises on aux items whose named entity (the grade's entity) the registry does not know and
// whose routed entity is not that same entity (an item of its own channel: "synthco_own" for "Synthco Own").
function ownerHits(rows, regs) {
  const out = [];
  for (const r of rows) {
    const reg = regs.get(r.universe_id);
    const name = candidateName(r.subject_name);
    if (!name || PLACEHOLDERS.has(dedupeKey(name))) continue;
    const s = String(r.subject ?? "");
    const compact = (x) => dedupeKey(x).replace(/\s+/g, "");
    if (compact(s.replace(/[_-]+/g, " ")) === compact(name)) continue;
    if (reg && (reg.entity(s) || reg.resolveName(name)?.key)) continue;
    out.push({ u: r.universe_id, trigger: "owner_grade", name, subject: "", ref: `aux:${r.item_id}`, item_id: r.item_id, title: r.title, at: r.labelled_at });
  }
  return out;
}

// The SEC items cursor: a covered SEC source's filer name against the last one seen for its CIK.
export function renameHits(items, filers, sources, counts, universe, reg = null) {
  const out = [];
  for (const it of items) {
    const ticker = sources.get(it.source_key);
    if (!ticker) continue;
    const f = FOLDER_RE.exec(String(it.url ?? ""));
    const t = TITLE_RE.exec(String(it.title ?? "").trim());
    if (!f || !t) continue;
    const cik = String(Number(f[1]));
    const sq = squashFiler(t[1]);
    const prev = filers[cik];
    filers[cik] = sq;
    if (!prev || prev === sq) continue;
    out.push(...renameHit({ cik, ticker, old: prev, new: t[1], to: t[4], ref: `coverage:${it.id}`, at: it.nm_first_seen, url: it.url, title: it.title }, counts, universe, reg));
  }
  return out;
}
function renameHit(r, counts, universe, reg = null) {
  if (dedupeKey(r.old) === dedupeKey(r.new)) { counts.rename_same_key++; return []; }
  const oldKey = dedupeKey(r.old);
  if (!oldKey) return [];
  const ids = [{ kind: "alias", value: r.old, qualifier: { from: "former_name", to: r.to } }];
  const legal = reg?.entity(r.ticker)?.name;
  if (!legal || dedupeKey(legal) !== dedupeKey(r.new)) ids.push({ kind: "legal_name", value: r.new });
  return [{ u: universe, trigger: "rename", kind: "alias", target: `alias:${oldKey}`, name: r.old, subject: r.ticker, ref: r.ref, ids,
    extra: { renamed_to: r.new }, at: r.at, url: r.url ?? null, title: r.title ?? null, evKind: r.ref.split(":")[0] }];
}

const hasOrgWord = (label) => {
  const words = String(label ?? "").toLowerCase().replace(/[^\p{L}\p{N} ]+/gu, " ").split(/\s+/).filter(Boolean);
  return words.some((w) => LEGAL_SUFFIXES.includes(w) || ORG_WORDS.includes(w));
};
export function nominationHits(key, rows, counts, universe) {
  const out = [];
  for (const r of rows) {
    const parts = String(r.record_id).split(":");
    if (parts[0] !== "nominate" || parts.length < 4) continue;
    const relation = String(r.reason || parts[1] || "").toLowerCase();
    if (!ORG_REGISTERS.includes(key) && !hasOrgWord(r.label)) { counts.person_like_drops++; continue; }
    const entity = parts[2] && parts[2] !== "-" ? parts[2] : null;
    const rest = parts.slice(3).join(":");
    const ids = key === "fmcsa_census" && /^\d{1,10}$/.test(rest) ? [{ kind: "usdot", value: rest }] : [];
    out.push({ u: universe, trigger: "register_nominee", name: r.label, subject: r.ticker ? String(r.ticker).toUpperCase() : entity || "", relation, ids,
      ref: `nm:${key}:${r.record_id}`, evKind: "nm", record_id: r.record_id, at: null });
  }
  return out;
}

// Media aux items in 14 days naming an entity no registry knows, from 2+ distinct hosts, a grade 50+,
// reads_through a covered ticker. Each universe from its grades only.
export function rivalHits(rows, regs, covered, now) {
  const groups = new Map();
  for (const r of rows) {
    const name = candidateName(r.entity);
    const key = name ? dedupeKey(name) : "";
    if (!key || PLACEHOLDERS.has(key)) continue;
    const rt = parse(r.reads_through, []);
    const named = (Array.isArray(rt) ? rt : []).filter((x) => covered.tickers.includes(String(x?.ticker ?? "").toUpperCase()));
    if (!named.length) continue;
    const g = `${r.universe_id}|${key}`;
    if (!groups.has(g)) groups.set(g, { u: r.universe_id, name, rows: [] });
    groups.get(g).rows.push({ ...r, named });
  }
  const out = [];
  for (const g of groups.values()) {
    if (covered.tickers.includes(g.name.toUpperCase())) continue;
    const reg = regs.get(g.u);
    if (reg && (reg.resolveName(g.name)?.key || reg.coveredTicker?.(g.name))) continue;
    const hosts = new Set(g.rows.map((r) => hostOf(r.url)).filter(Boolean));
    if (hosts.size < 2 || !g.rows.some((r) => Number(r.score) >= 50)) continue;
    const ticker = String(g.rows[0].named[0].ticker).toUpperCase();
    const rival = g.rows.some((r) => r.named.some((x) => x.direction === "-"));
    for (const r of g.rows) {
      out.push({ u: g.u, trigger: "repeated_rival", name: g.name, subject: ticker, ref: `aux:${r.id}`, item_id: r.id, url: r.url, title: r.title,
        at: r.nm_first_seen, extra: rival ? { rival_hint: true } : {} });
    }
  }
  return out;
}

const PLACE_RES = [
  /\bCity of ([A-Z][a-z]+(?: [A-Z][a-z]+){0,2})\b/g,
  /\b([A-Z][a-z]+(?: [A-Z][a-z]+){0,2}) City Council\b/g,
  /\b([A-Z][a-z]+(?: [A-Z][a-z]+){0,2}) County\b/g,
  /\b([A-Z][a-z]+(?: [A-Z][a-z]+){0,2}) Police Department\b/g,
];
export const placeSlugs = (place) => {
  const x = String(place).toLowerCase().replace(/[^a-z]/g, "");
  return x ? [x, `cityof${x}`, `${x}county`] : [];
};
export function placeHits(items, clients, covered, universe) {
  const groups = new Map();
  for (const it of items) {
    if (!covered.tickers.includes(String(it.ticker ?? "").toUpperCase())) continue;
    const places = new Set();
    for (const re of PLACE_RES) for (const m of String(it.title ?? "").matchAll(re)) places.add(m[1]);
    for (const p of places) {
      const g = `${p}|${it.ticker}`;
      if (!groups.has(g)) groups.set(g, { place: p, ticker: String(it.ticker).toUpperCase(), items: [] });
      groups.get(g).items.push(it);
    }
  }
  const out = [];
  for (const g of groups.values()) {
    const hosts = new Set(g.items.map((i) => hostOf(i.url)).filter(Boolean));
    if (hosts.size < 2) continue;
    const slugs = placeSlugs(g.place).filter((s) => !clients.has(s)).slice(0, 3);
    if (!slugs.length || clients.has(placeSlugs(g.place)[0])) continue;
    for (const it of g.items) {
      out.push({ u: universe, trigger: "wide_net_place", kind: "legistar", target: `legistar:${placeSlugs(g.place)[0]}`, name: g.place, subject: g.ticker,
        ref: `coverage:${it.id}`, item_id: it.id, url: it.url, title: it.title, at: it.nm_first_seen, extra: { slugs } });
    }
  }
  return out;
}

// The recall check's worst miss class -> one source_class hit a week (no registry write).
export function recallMissHits(rows, universe, week, at) {
  const out = [];
  for (const r of rows) {
    const cls = String(r.kind ?? "");
    const n = Number(r.n) || 0;
    if (!/^[a-z_]{1,40}$/.test(cls) || n < 1) continue;
    const label = cls.replace(/_/g, " ");
    out.push({ u: universe, trigger: "recall_miss", kind: "source_class", target: `source_class:${cls}`, name: `Missed ${label} sources`, subject: "",
      ref: `recall_miss:${week}`, evKind: "recall_miss", title: `${n} missed ${label} events in the recall check`, at, extra: { class: cls } });
  }
  return out;
}
// The Monday (UTC) of now's week, as YYYY-MM-DD.
export function weekOf(now) {
  const d = new Date(now);
  return nowIso(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - ((d.getUTCDay() + 6) % 7))).slice(0, 10);
}

// --- The stage ------------------------------------------------------------------------------------------------
const counters =() => ({ bad_names: 0, person_like_drops: 0, rename_same_key: 0, evidence_evicted: 0, mirror_conflicts: 0, reopened: 0, self_drops: 0 });

// deps (tests): reg (an object or (universe) => registry), covered ({ tickers, sources }), fetchImpl,
// universesOf(tickers) -> [universe ids] (fact triggers; one universe until phase 7).
export async function recommendTick(env, { now = Date.now(), deps = {} } = {}) {
  if (!recsOn(env)) return { ran: false };
  const t0 = Date.now();
  let timer;
  const late = new Promise((resolve) => { timer = setTimeout(() => { console.warn("recommend: outer bound reached"); resolve({ ran: false, reason: "timeout" }); }, REC_OUTER_MS); });
  try {
    return await Promise.race([tick(env, Number(now) || Date.now(), deps, t0), late]);
  } finally { clearTimeout(timer); }
}

async function tick(env, now, deps, t0) {
  const db = env.DB;
  const u = universeOf({ actor: "cron" });
  try {
    await db.prepare(SQL.ready).bind(u).all();
  } catch (e) {
    if (isMissingTable(e)) return { ran: false, reason: "no table" };
    throw e;
  }
  const at = nowIso(now);
  const deadline = t0 + REC_MS;
  const counts = counters();
  const covered = deps.covered || COVERED;
  const universesOf = deps.universesOf || (() => [u]);
  const regCache = new Map();
  const regOf = async (x) => {
    if (!regCache.has(x)) regCache.set(x, typeof deps.reg === "function" ? deps.reg(x) : deps.reg !== undefined ? deps.reg : await loadRegistry(env, { universe: x }));
    return regCache.get(x);
  };
  const ctx = { at, now, counts, regOf };
  const meta = Object.fromEntries(((await db.prepare(SQL.meta).all())?.results || []).map((r) => [r.key, r.value]));
  const sigRow = await db.prepare(SQL.signature).first();
  const sig = JSON.stringify([sigRow?.seen ?? null, Number(sigRow?.n) || 0, Number(sigRow?.d) || 0]);
  const minute = new Date(now).getUTCMinutes();
  const hour = at.slice(0, 13);
  const hourly = minute < 5 && meta[META.hourly] !== hour;
  const daily = hourly && meta[META.daily] !== at.slice(0, 10);
  const week = weekOf(now);
  const weekly = daily && meta[META.weekly] !== week;
  const touched = (meta[META.touched] && meta[META.touched] > (meta[META.mirrorAt] || "")) || sig !== meta[META.mirrorSig];
  const out = { ran: false, at, hourly, daily, hits: 0, written: 0, queued: 0, parts: {}, errors: [] };
  // metaWrites: cursors, the filer names, the renames clear and the hourly/daily marks. They are
  // committed only when the hits they stand for were written (apply ran to the end, or there were no
  // hits), so a hit is never passed over. queueWrites (the recall queue) and baseWrites (the first
  // rename baseline and the count-only signals, which stand for no hit) stand alone.
  const metaWrites = [];
  const queueWrites = [];
  const baseWrites = [];
  const hits = [];
  const part = async (name, f) => {
    if (Date.now() > deadline) { out.parts[name] = "deadline"; return; }
    try { out.parts[name] = await f(); } catch (e) { out.errors.push(`${name}: ${String(e?.message || e).slice(0, 120)}`); }
  };
  if (touched || hourly) {
    await part("mirror", async () => {
      const cands = (await db.prepare(SQL.mirror).all())?.results || [];
      const h = mirrorHits(cands, counts);
      hits.push(...h);
      metaWrites.push(setMeta(db, META.mirrorAt, at), setMeta(db, META.mirrorSig, sig));
      return cands.length;
    });
  }
  if (hourly) {
    await part("owner_grade", async () => {
      const cur = Number(meta[META.owner]) || 0;
      const rows = (await db.prepare(SQL.owner).bind(cur).all())?.results || [];
      if (!rows.length) return 0;
      const regs = new Map();
      for (const x of new Set(rows.map((r) => r.universe_id))) regs.set(x, await regOf(x));
      hits.push(...ownerHits(rows, regs));
      metaWrites.push(setMeta(db, META.owner, String(rows[rows.length - 1].id)));
      return rows.length;
    });
    await part("recall_missed", async () => {
      const rows = (await db.prepare(SQL.recall).bind(u).all())?.results || [];
      if (!rows.length) return 0;
      const stored = parse(await getMeta(db, REC_SEED_META), []);
      const queue = Array.isArray(stored) ? stored : [];
      const have = new Set(queue.map((e) => e?.accession));
      const add = rows.filter((r) => !have.has(r.accession)).map((r) => ({ cik: String(r.cik), ticker: r.ticker, accession: r.accession, form: r.form,
        items: null, filed: r.filed, primary: null, from: "recall" }));
      if (add.length) {
        // Merged at write time (queueAppend), so a seed run's queue write in between is kept.
        queueWrites.push(db.prepare(SQL.queueAppend).bind(REC_SEED_META, JSON.stringify(add)));
        out.queued += add.length;
      }
      return add.length;
    });
    await part("rename", async () => {
      const sources = new Map(secSourcesOf(covered));
      let cur = meta[META.items];
      if (cur == null) {
        // First run: only items ingested from now on (the seed's submissions names are the baseline).
        cur = String((await db.prepare(SQL.itemsMax).first())?.id ?? 0);
        baseWrites.push(setMeta(db, META.items, cur));
      }
      const rows = (await db.prepare(SQL.items).bind(Number(cur) || 0).all())?.results || [];
      const filers = parse(await getMeta(db, REC_FILER_META), {}) || {};
      const before = JSON.stringify(filers);
      const reg = await regOf(u);
      const h = renameHits(rows, filers, sources, counts, u, reg);
      // The seed's former names (rec-sec-seed.js), then cleared.
      const queued = parse(meta[REC_RENAMES_META], []);
      for (const r of Array.isArray(queued) ? queued : []) {
        h.push(...renameHit({ cik: r.cik, ticker: r.ticker, old: r.old, new: r.new, to: r.to, ref: `rename:${r.cik}:${dedupeKey(r.old)}`, at: r.to ? `${r.to}T00:00:00.000Z` : at }, counts, u, reg)
          .map((x) => ({ ...x, seed: true })));
      }
      if (meta[REC_RENAMES_META] != null) metaWrites.push(db.prepare(SQL.renamesDone).bind(REC_RENAMES_META, meta[REC_RENAMES_META]));
      hits.push(...h);
      if (rows.length) metaWrites.push(setMeta(db, META.items, String(rows[rows.length - 1].id)));
      if (JSON.stringify(filers) !== before) metaWrites.push(setMeta(db, REC_FILER_META, JSON.stringify(filers)));
      return rows.length;
    });
    if (env.NEWS) {
      await part("nominations", async () => {
        let n = 0;
        for (const key of NOMINATION_KEYS) {
          const rows = (await env.NEWS.prepare(SQL.nominations).bind(key).all())?.results || [];
          n += rows.length;
          for (const x of universesOf([])) hits.push(...nominationHits(key, rows, counts, x));
        }
        return n;
      });
    }
  }
  if (daily) {
    if (env.NEWS) {
      await part("txdmv", async () => {
        const reg = await regOf(u);
        if (!reg) return "no registry";
        const subjects = (await env.NEWS.prepare(SQL.txdmv).bind(daysAgo(now, 400).slice(0, 10)).all())?.results || [];
        const tickers = ((await env.NEWS.prepare(SQL.txdmvTickers).all())?.results || []).map((r) => String(r.ticker).toUpperCase()).sort();
        let n = 0;
        for (const r of subjects) {
          const s = String(r.subject ?? "").replace(/\s+#\d+$/, "").trim();
          if (!s || s.startsWith("_") || /^UNNAMED\b/i.test(s)) continue;
          n++;
          const hit = reg.resolveRegisterName("txdmv", s);
          if (hit?.key || hit?.ambiguous) continue;
          for (const x of universesOf(tickers)) {
            hits.push({ u: x, trigger: "register_nominee", name: s, subject: "", relation: "register", ids: [{ kind: "register_name", value: s, scope: "txdmv" }],
              ref: `nm:txdmv_av_vehicles:${s}`, evKind: "nm", record_id: s, at: null, extra: { watch_from: tickers } });
          }
        }
        return n;
      });
    }
    await part("repeated_rival", async () => {
      const rows = (await db.prepare(SQL.rivals).bind(daysAgo(now, 14)).all())?.results || [];
      const regs = new Map();
      for (const x of new Set(rows.map((r) => r.universe_id))) regs.set(x, await regOf(x));
      hits.push(...rivalHits(rows, regs, covered, now));
      return rows.length;
    });
    await part("wide_net_place", async () => {
      const items = (await db.prepare(SQL.places).bind(daysAgo(now, 30)).all())?.results || [];
      const clients = new Set();
      if (env.NEWS) {
        for (const r of (await env.NEWS.prepare(SQL.clients).all())?.results || []) clients.add(String(r.key).slice("legistar_".length));
        try {
          const st = parse((await env.NEWS.prepare(SQL.fanout).first())?.value, {});
          for (const k of Object.keys(st?.clients || {})) clients.add(k);
        } catch (e) { if (!isMissingTable(e)) throw e; }
      }
      for (const x of universesOf([])) hits.push(...placeHits(items, clients, covered, x));
      return items.length;
    });
    await part("signals", async () => {
      const r = await db.prepare(SQL.signals).bind(u, daysAgo(now, SIGNALS_DAYS)).first();
      const s = { at, days: SIGNALS_DAYS, acquisition_no_relation: Number(r?.acquisition_no_relation) || 0, product_60: Number(r?.product_60) || 0 };
      baseWrites.push(setMeta(db, signalsKey(u), JSON.stringify(s)));
      return s.acquisition_no_relation + s.product_60;
    });
  }
  if (weekly) {
    await part("recall_miss", async () => {
      let rows;
      try {
        rows = (await db.prepare(SQL.recallMiss).bind(u).all())?.results || [];
      } catch (e) {
        if (isMissingTable(e)) return 0;
        throw e;
      }
      hits.push(...recallMissHits(rows, u, week, at));
      return rows.length;
    });
  }
  if (hits.length) {
    await part("apply", async () => {
      out.hits = hits.length;
      out.written = await applyHits(env, ctx, hits);
      return out.written;
    });
  }
  if (hourly) {
    await part("snooze", async () => {
      const r = await db.prepare(SQL.snooze).bind(u, at, JSON.stringify({ at, by: "system", action: "wake" })).run();
      out.written += Number(r?.meta?.changes) || 0;
      return Number(r?.meta?.changes) || 0;
    });
  }
  const applied = !hits.length || typeof out.parts.apply === "number";
  if (applied) {
    if (hourly) metaWrites.push(setMeta(db, META.hourly, hour));
    // A daily part cut by the deadline runs again next hour.
    const dailyParts = ["txdmv", "repeated_rival", "wide_net_place", "signals"];
    if (daily && !dailyParts.some((k) => out.parts[k] === "deadline")) metaWrites.push(setMeta(db, META.daily, at.slice(0, 10)));
    if (weekly && out.parts.recall_miss !== undefined && out.parts.recall_miss !== "deadline") metaWrites.push(setMeta(db, META.weekly, week));
  } else {
    metaWrites.length = 0;
    out.skipped = "apply did not finish: cursors and marks kept for the next pass";
  }
  if (metaWrites.length || queueWrites.length || baseWrites.length) await db.batch([...queueWrites, ...baseWrites, ...metaWrites]);
  // Probes: the due rows, at most PROBE_BUDGET_MS.
  try {
    const due = ((await db.prepare(SQL.due).bind(u, at).all())?.results || []).map(rowOf);
    if (due.length) {
      const res = await runProbes(env, due, { now, fetchImpl: deps.fetchImpl || fetch, budgetMs: PROBE_BUDGET_MS });
      const stmts = [];
      for (const r of res.results) {
        const row = due.find((d) => d.id === r.id);
        const prop = { ...row.proposal, feeds: r.feeds };
        if (r.ids.length) {
          const have = new Set((prop.ids || []).map((i) => `${i.kind}|${i.value}`));
          prop.ids = [...(prop.ids || []), ...r.ids.filter((i) => !have.has(`${i.kind}|${i.value}`))];
        }
        const state = r.done ? "done" : "todo";
        const next = r.done ? null : r.next_at || at;
        // A row still waiting on the same block, with nothing new, is not rewritten.
        if (state === "todo" && next === row.probe_next_at && JSON.stringify(prop) === JSON.stringify(row.proposal)) continue;
        stmts.push(db.prepare(SQL.probed).bind(r.id, u, state, next, JSON.stringify(prop)));
      }
      if (stmts.length) await db.batch(stmts);
      out.probes = { rows: due.length, fetches: res.fetches, capped: res.capped, late: res.late, done: res.results.filter((r) => r.done).length };
    }
  } catch (e) {
    out.errors.push(`probes: ${String(e?.message || e).slice(0, 120)}`);
  }
  Object.assign(out, counts);
  // Silent when it did nothing: no recommendation written, nothing queued, no probe fetch, no error.
  out.ran = out.written > 0 || out.queued > 0 || Boolean(out.probes?.fetches) || out.errors.length > 0
    || Object.values(out.parts).includes("deadline");
  if (!out.errors.length) delete out.errors;
  return out;
}

// --- GET /v1/recs ---------------------------------------------------------------------------------------------
const LIST_STATUSES = [...STATUSES, "history"];
export async function recsRoute(env, url, who) {
  const off = recsOff(env);
  if (off) return off;
  const q = url.searchParams;
  const status = (q.get("status") || "open").trim().toLowerCase();
  if (!LIST_STATUSES.includes(status)) return json({ error: `status must be one of ${LIST_STATUSES.join(", ")}` }, 400);
  const kind = q.get("kind") == null || q.get("kind") === "" ? null : q.get("kind").trim().toLowerCase();
  if (kind !== null && !KINDS.includes(kind)) return json({ error: `kind must be one of ${KINDS.join(", ")}` }, 400);
  const limitRaw = q.get("limit");
  const limit = limitRaw == null || limitRaw === "" ? 30 : Number(limitRaw);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) return json({ error: "limit must be a whole number 1-100" }, 400);
  const u = universeOf(who);
  const db = env.DB;
  let rows, counts, signals;
  try {
    // ?4: the kind, or NULL for every kind.
    const sql = status === "history"
      ? "SELECT * FROM recommendations WHERE universe_id = ?1 AND history = ?2 AND (?4 IS NULL OR kind = ?4) ORDER BY strength DESC, last_seen_at DESC, id DESC LIMIT ?3"
      : "SELECT * FROM recommendations WHERE universe_id = ?1 AND status = ?2 AND (?4 IS NULL OR kind = ?4) ORDER BY strength DESC, last_seen_at DESC, id DESC LIMIT ?3";
    rows = (await db.prepare(sql).bind(u, status === "history" ? 1 : status, limit, kind).all())?.results || [];
    counts = Object.fromEntries(STATUSES.map((s) => [s, 0]));
    for (const r of (await db.prepare("SELECT status, COUNT(*) AS n FROM recommendations WHERE universe_id = ?1 GROUP BY status").bind(u).all())?.results || []) counts[r.status] = r.n;
    // The count-only signals of the universe's last daily pass (null before one ran).
    const s = parse(await getMeta(db, signalsKey(u)), null);
    signals = s && typeof s === "object" && !Array.isArray(s) ? s : null;
  } catch (e) {
    if (isMissingTable(e)) return json({ error: "recommendations not available yet: migration 0028 is not applied" }, 404);
    throw e;
  }
  return json({ status, kind, limit, counts, signals, recommendations: rows.map((r) => {
    const x = rowOf(r);
    delete x.universe_id;
    return x;
  }) });
}
