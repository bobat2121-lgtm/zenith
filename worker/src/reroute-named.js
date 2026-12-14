// ROUTE_NAMED: moving existing Coverage rows to Auxiliary (POST /v1/admin/requeue {mode: "reroute_named"}).
// A counterparty row on Coverage that names no affected covered company is parked as a not_named stub, its aux
// row is created or revived as a coverage subject with the stub's text, and its Coverage grade is carried
// (append-only aux_grades, flag carried:<grade id>), so the card shows on Auxiliary at once with the same score.
// The aux row stays pending: the aux grader regrades it once to name the parent, and the server keeps the
// carried score when the regrade is lower (auxiliary.js submitAuxGrades, floor:carried). The owner's latest
// label is carried once, pointing at the carried grade.
//   body: item_ids?: [coverage item ids] (ids mode: always moved, named_via 'owner:moved', never promoted back),
//         since?: ISO date (window mode: graded counterparty rows first seen since then; exempt or named rows are
//         reported and left), sources?: [keys or "prefix*"] (filtered in the select, before the limit),
//         limit: 1-200 (default 50), cursor?: the previous answer's next_cursor (window mode: rows older than the
//         last row that call read), dry_run: default true (false needs ROUTE_NAMED=on, else 409).
// Rows run newest first; one batch per call; next_cursor is set when the select filled the limit (more rows may be
// waiting): pass it back to page through the window, since rows left as named or exempt stay where they are; one
// audit row (action requeue, mode reroute_named) with ids and counts, never titles. A row claimed with a live lease, a row whose aux copy is muted or a bad URL (it would be
// on neither tab), and a row with no auxiliary route are left on Coverage and reported.
import COVERED from "./covered.json";
import { json, nowIso, audit, routeNamedOn } from "./lib.js";
import { auxRoute } from "./aux-route.js";
import { storyKeys } from "./story.js";
import { nameExempt, storedOwner } from "./ingest.js";
import { namedTickers, nameText } from "./own-names.js";
import { loadRelations } from "./relations.js";
import { andLive, labelRemoveOn } from "./label-live.js"; // LABEL_REMOVE: the label carried is the label in force

const COUNTERPARTY = COVERED.counterparty || {};
export const REROUTE_DEFAULT_LIMIT = 50;
export const REROUTE_MAX_LIMIT = 200;
const KEY_RE = /^[A-Za-z0-9_.:-]{1,120}\*?$/;
const DAY_RE = /^\d{4}-\d{2}-\d{2}(T[\d:.]+Z)?$/;
const CURSOR_RE = /^(\d{4}-\d{2}-\d{2}[0-9T:.Z+-]{0,24})\|(\d{1,15})$/;

export const REROUTE_SELECT_SQL = `SELECT i.id, i.nm_rowid, i.source_key, i.ticker, i.role, i.affects, i.title, i.url, i.excerpt, i.excerpt_fallback, i.state,
       i.skip_reason, i.named, i.named_via, i.claimed_until, i.nm_first_seen, g.id AS grade_id, g.score, g.band,
       (SELECT a.id || ':' || a.state || ':' || COALESCE(a.skip_reason, '') FROM aux_items a WHERE a.nm_rowid = i.nm_rowid) AS aux,
       (SELECT COUNT(*) FROM feedback f WHERE f.item_id = i.id) AS labels
  FROM items i LEFT JOIN grades g ON g.id = i.grade_id
 WHERE i.role IS NOT NULL AND (i.named_via IS NULL OR i.named_via = 'owner:moved')
   AND (i.id IN (SELECT value FROM json_each(?1))
        OR (?2 IS NOT NULL AND i.nm_first_seen >= ?2 AND i.state = 'graded'
            AND (?5 IS NULL OR i.nm_first_seen < ?5 OR (i.nm_first_seen = ?5 AND i.id < ?6))))
   AND (?4 IS NULL OR EXISTS (SELECT 1 FROM json_each(?4) s WHERE CASE WHEN substr(s.value, -1) = '*'
          THEN substr(i.source_key, 1, length(s.value) - 1) = substr(s.value, 1, length(s.value) - 1) ELSE i.source_key = s.value END))
 ORDER BY i.nm_first_seen DESC, i.id DESC LIMIT ?3`;

// 1. park the coverage row (grades, labels and #T grades stay; lib.js movedOffSql takes it out of Coverage reads).
export const PARK_SQL = `UPDATE items SET state = 'skipped', skip_reason = 'not_named', claim_id = NULL, claimed_until = NULL, admit = NULL,
       named = COALESCE(named, ''), named_via = CASE WHEN ?3 THEN 'owner:moved' ELSE named_via END
 WHERE id = ?1 AND role IS NOT NULL AND (named_via IS NULL OR named_via = 'owner:moved')
   AND NOT (state = 'claimed' AND claimed_until > ?2)`;
// 2. create or revive the aux row (coverage_subject, the parked row's text).
export const AUX_ROW_SQL = `INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, published, category, nm_first_seen,
       ingested_at, state, skip_reason, excerpt, excerpt_status, coverage_subject, affects, story_key, url_key)
SELECT c.nm_rowid, c.source_key, ?2, ?3, ?4, c.url, c.title, c.published, c.category, c.nm_first_seen,
       ?5, 'pending', NULL, COALESCE(c.excerpt, c.excerpt_fallback), c.excerpt_status, 1, ?6, ?7, ?8
  FROM items c WHERE c.id = ?1 AND c.state = 'skipped' AND c.skip_reason = 'not_named'
ON CONFLICT (nm_rowid) DO UPDATE SET state = 'pending', skip_reason = NULL, claim_id = NULL, claimed_until = NULL,
       attempts = 0, admit = NULL, released_at = NULL, coverage_subject = 1, affects = excluded.affects,
       excerpt = COALESCE(aux_items.excerpt, excluded.excerpt),
       excerpt_status = CASE WHEN aux_items.excerpt IS NULL THEN excluded.excerpt_status ELSE aux_items.excerpt_status END
 WHERE aux_items.state = 'skipped' AND COALESCE(aux_items.skip_reason, '') NOT IN ('muted_source', 'bad_url')`;
// 2b. carry the Coverage grade (append-only aux_grades), so the card shows at once with the same score.
export const CARRY_SQL = `INSERT INTO aux_grades (item_id, run_id, entity, covered_ticker, score, band, event_type, why, reads_through, flags,
       confidence, read_source, dup_of, rubric_version, model, graded_at)
SELECT a.id, 'reroute:' || ?2, a.entity_name, NULL, g.score, g.band, g.event_type, g.why, ?3,
       json_insert(COALESCE(g.flags, '[]'), '$[#]', 'carried:' || g.id), g.confidence, g.read_source, NULL,
       g.rubric_version, g.model, ?4
  FROM items c JOIN grades g ON g.id = c.grade_id JOIN aux_items a ON a.nm_rowid = c.nm_rowid
 WHERE c.id = ?1 AND c.skip_reason = 'not_named' AND g.score IS NOT NULL AND g.band != 'duplicate'
   AND a.grade_id IS NULL AND a.state = 'pending'
ON CONFLICT (item_id, run_id) DO NOTHING`;
export const CARRY_POINT_SQL = `UPDATE aux_items SET grade_id = (SELECT x.id FROM aux_grades x WHERE x.item_id = aux_items.id AND x.run_id = 'reroute:' || ?2)
 WHERE nm_rowid = (SELECT nm_rowid FROM items WHERE id = ?1) AND grade_id IS NULL
   AND EXISTS (SELECT 1 FROM aux_grades x WHERE x.item_id = aux_items.id AND x.run_id = 'reroute:' || ?2)`;
// 3. carry the owner's latest label, pointing at the carried grade, once. live (LABEL_REMOVE on): a removed label is
// skipped, so the label carried is the one in force (none when every label was removed).
const labelSql = (live) => `INSERT INTO aux_feedback (item_id, grade_id, label, note, reason, created_at, owner_score, universe_id)
SELECT a.id, a.grade_id, f.label, f.note, f.reason, f.created_at, f.owner_score, f.universe_id
  FROM feedback f JOIN items c ON c.id = f.item_id JOIN aux_items a ON a.nm_rowid = c.nm_rowid
 WHERE f.item_id = ?1 AND f.id = (SELECT MAX(x.id) FROM feedback x WHERE x.item_id = ?1 AND (x.ticker IS NULL OR x.ticker = c.ticker)${andLive(live, "x", "coverage")})
   AND NOT EXISTS (SELECT 1 FROM aux_feedback y WHERE y.item_id = a.id)`;
export const LABEL_SQL = labelSql(true);
export const LABEL_SQL_OFF = labelSql(false);
export const BACKLOG_SQL = "SELECT COUNT(*) AS n, MIN(nm_first_seen) AS oldest FROM aux_items WHERE state IN ('pending','claimed')";

function params(body) {
  const b = body && typeof body === "object" ? body : {};
  const ids = b.item_ids == null ? [] : b.item_ids;
  if (!Array.isArray(ids) || ids.some((x) => !Number.isInteger(x) || x <= 0) || ids.length > REROUTE_MAX_LIMIT) {
    return { error: `item_ids must be a list of at most ${REROUTE_MAX_LIMIT} coverage item ids` };
  }
  if (b.since != null && (typeof b.since !== "string" || !DAY_RE.test(b.since) || !Number.isFinite(Date.parse(b.since)))) return { error: "since must be an ISO date (YYYY-MM-DD)" };
  if (!ids.length && b.since == null) return { error: "give item_ids or since" };
  if (b.sources != null && (!Array.isArray(b.sources) || b.sources.some((s) => typeof s !== "string" || !KEY_RE.test(s)))) {
    return { error: 'sources must be a list of source keys or "prefix*" patterns' };
  }
  const n = Math.trunc(Number(b.limit));
  const limit = b.limit == null || !Number.isFinite(n) ? REROUTE_DEFAULT_LIMIT : Math.max(1, Math.min(REROUTE_MAX_LIMIT, n));
  const since = b.since == null ? null : new Date(Date.parse(b.since)).toISOString();
  let cursor = null;
  if (b.cursor != null) {
    const m = typeof b.cursor === "string" ? CURSOR_RE.exec(b.cursor) : null;
    if (!m || b.since == null) return { error: "cursor must be a next_cursor from an earlier window-mode answer (with since)" };
    cursor = { at: m[1], id: Number(m[2]) };
  }
  return { ids: [...new Set(ids)], since, sources: b.sources || null, limit, cursor, dryRun: b.dry_run !== false };
}
const auxOf = (v) => {
  if (v == null) return null;
  const [id, state, reason] = String(v).split(":");
  return { id: Number(id), state, reason: reason || null };
};

export async function rerouteNamed(env, body, who) {
  const p = params(body);
  if (p.error) return json({ mode: "reroute_named", error: p.error }, 400);
  if (!p.dryRun && !routeNamedOn(env)) return json({ mode: "reroute_named", error: "ROUTE_NAMED is not on: only dry_run is allowed" }, 409);
  const db = env.DB;
  const now = nowIso();
  const rows = (await db.prepare(REROUTE_SELECT_SQL).bind(JSON.stringify(p.ids), p.since, p.limit, p.sources ? JSON.stringify(p.sources) : null,
    p.cursor?.at ?? null, p.cursor?.id ?? null).all()).results || [];
  // The select filled the limit: more rows may be waiting past the last one read.
  const last = rows[rows.length - 1];
  const nextCursor = p.since != null && rows.length >= p.limit && last ? `${last.nm_first_seen}|${last.id}` : null;
  const explicit = new Set(p.ids);
  const peers = (await loadRelations()).peerMap();
  const run = crypto.randomUUID().slice(0, 12);
  const out = [], stmts = [], moved = [];
  for (const r of rows) {
    const cp = COUNTERPARTY[r.source_key];
    const byId = explicit.has(r.id);
    const exempt = cp ? nameExempt(r, cp) : null;
    const affects = cp ? storedOwner(r, { state: "skipped", skip_reason: "not_named" }).affects : String(r.affects || "").split(",").filter(Boolean);
    const named = namedTickers(nameText({ title: r.title, body: r.excerpt }), affects);
    const verdict = exempt ? `exempt:${exempt}` : named.length ? `names:${named.join(",")}` : "not_named";
    const route = auxRoute(r.source_key);
    const aux = auxOf(r.aux);
    const auxAction = !aux ? "insert" : aux.state === "skipped" ? `revive:${aux.id}` : `live:${aux.id}`;
    const carried = r.score != null && r.band !== "duplicate" && (!aux || aux.state === "skipped" || aux.state === "pending") ? r.score : "none";
    let action = "move";
    if (!byId && (exempt || named.length)) action = `skip:${exempt ? "exempt" : "named"}`;
    else if (r.state === "skipped" && r.skip_reason === "not_named") action = "skip:parked";
    else if (r.state === "claimed" && r.claimed_until && r.claimed_until > now) action = "skip:claimed";
    else if (!route) action = "skip:no_aux_route";
    else if (aux && aux.state === "skipped" && ["muted_source", "bad_url"].includes(aux.reason)) action = `skip:aux_${aux.reason}`;
    out.push({ item_id: r.id, ticker: r.ticker, source_key: r.source_key, role: r.role, state: r.state, score: r.score ?? null, verdict, action,
      aux: auxAction, carried: action === "move" ? carried : "none", labels: Number(r.labels) > 0 ? 1 : 0 });
    if (action !== "move" || p.dryRun) continue;
    const keys = await storyKeys({ source_key: r.source_key, url: r.url, title: r.title, entity_key: route.entity_key }, "aux");
    const rt = JSON.stringify(affects.map((t) => ({ ticker: t, direction: peers[route.entity_key]?.[t] || "±" })));
    stmts.push(
      db.prepare(PARK_SQL).bind(r.id, now, byId ? 1 : 0),
      db.prepare(AUX_ROW_SQL).bind(r.id, route.entity_key, route.entity_name, route.status, now, affects.join(",") || null, keys.story_key, keys.url_key),
      db.prepare(CARRY_SQL).bind(r.id, run, rt, now),
      db.prepare(CARRY_POINT_SQL).bind(r.id, run),
      db.prepare(labelRemoveOn(env) ? LABEL_SQL : LABEL_SQL_OFF).bind(r.id),
    );
    moved.push(r.id);
  }
  const backlog = await db.prepare(BACKLOG_SQL).first();
  const totals = { considered: rows.length, move: out.filter((x) => x.action === "move").length, skipped: out.filter((x) => x.action !== "move").length };
  if (p.dryRun) return json({ mode: "reroute_named", dry_run: true, totals, next_cursor: nextCursor, aux_backlog: { pending: backlog?.n || 0, oldest_first_seen: backlog?.oldest ?? null }, items: out });
  const res = stmts.length ? await db.batch(stmts) : [];
  const ch = (k) => res.filter((_, j) => j % 5 === k).reduce((a, x) => a + (x.meta?.changes || 0), 0);
  const counts = { parked: ch(0), aux_rows: ch(1), carried: ch(2), labels: ch(4) };
  if (moved.length) {
    await audit(db, who, { action: "requeue", target_kind: "items", target_id: "reroute_named",
      after: { mode: "reroute_named", run: `reroute:${run}`, ids: moved, by_id: moved.filter((id) => explicit.has(id)), ...counts } });
  }
  return json({ mode: "reroute_named", dry_run: false, run: `reroute:${run}`, totals, next_cursor: nextCursor, ...counts,
    aux_backlog: { pending: backlog?.n || 0, oldest_first_seen: backlog?.oldest ?? null }, items: out });
}
