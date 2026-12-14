// The owner's "Remove label" (LABEL_REMOVE, on unless "off"; label-live.js). A removal is one row in label_removals
// (migration 0053) naming the label row it removes; no label row is written, updated or deleted. Every reader of the
// label in force then skips the removed row (label-live.js), so the card falls back to its newest earlier live label,
// or to none. Only the label in force can be removed; removing again walks one more step back.
// Routes: POST /v1/feedback/remove (coverage) and POST /v1/aux/feedback/remove (aux), app and admin; the portal's
// POST /p/api/label-remove calls removeLabel with the portal sign-in.
// Body: exactly one of { feedback_id } (a label row of this route's table) or { item_id, ticker? } (coverage) /
// { item_id } (aux): the label in force on that card. Optional: label (the label the caller believes is in force; a
// guard against a stale page), shown_at (the ISO time the page showing the card was drawn: refused when a label on
// this card was removed at or after it, so a second tap of the same control, or a page older than a removal, never
// removes one more label) and pipeline (must name this route's).
// Audit: one "label_remove" row of counts plus the removal id; never a label code, a note, a reason or a title.
// Imports lib.js and label-live.js only.
import { json, nowIso, audit, universeOf, LABELS } from "./lib.js";
import { liveSql, inForceIdSql, labelRemoveOn } from "./label-live.js";

export { labelRemoveOn };

// The repo's ticker rule (portal-html.js, near-miss.js, company.js TICKER_RE), written here to keep the imports.
const TICKER_RE = /^[A-Z][A-Z0-9.]{0,9}$/;
const ownerOn = (env) => env?.OWNER_GRADES === "on"; // owner-grades.js ownerGradesOn, inline for the imports
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k) && o[k] !== null && o[k] !== undefined && o[k] !== "";
const int = (v) => {
  const n = typeof v === "string" && /^[0-9]+$/.test(v.trim()) ? Number(v.trim()) : v;
  return Number.isSafeInteger(n) && n > 0 ? n : null;
};

const T = Object.freeze({
  coverage: { table: "feedback", cols: "f.id, f.item_id, f.ticker, f.label, f.universe_id" },
  aux: { table: "aux_feedback", cols: "f.id, f.item_id, NULL AS ticker, f.label, f.universe_id" },
});

// The guarded insert: the target row of the caller's universe, and only while it is the label in force on its card.
export const REMOVE_SQL = Object.freeze({
  coverage: `INSERT INTO label_removals (pipeline, feedback_id, item_id, ticker, label, universe_id, removed_at)
SELECT 'coverage', f.id, f.item_id, f.ticker, f.label, f.universe_id, ?2 FROM feedback f
 WHERE f.id = ?1 AND f.universe_id = ?3
   AND f.id = ${inForceIdSql("coverage", { item: "f.item_id", ticker: "f.ticker" })}
ON CONFLICT (pipeline, feedback_id) DO NOTHING`,
  aux: `INSERT INTO label_removals (pipeline, feedback_id, item_id, ticker, label, universe_id, removed_at)
SELECT 'aux', f.id, f.item_id, NULL, f.label, f.universe_id, ?2 FROM aux_feedback f
 WHERE f.id = ?1 AND f.universe_id = ?3
   AND f.id = ${inForceIdSql("aux", { item: "f.item_id" })}
ON CONFLICT (pipeline, feedback_id) DO NOTHING`,
});

// The label in force on one card (with the owner grade only while OWNER_GRADES is on).
const inForceSql = (p, owner) => {
  const cols = `f.id, f.label, f.reason, f.note,${owner ? " f.owner_score," : ""} f.created_at`;
  return p === "aux"
    ? `SELECT ${cols} FROM aux_feedback f WHERE f.id = ${inForceIdSql("aux", { item: "?1" })}`
    : `SELECT ${cols} FROM feedback f WHERE f.id = ${inForceIdSql("coverage", { item: "?1", ticker: "?2" })}`;
};
// A removal on the card at or after shown_at (the last parameter). Through the card's label rows, so label_removals
// is probed on its unique index and never scanned (CROSS JOIN keeps the label rows outer).
export const REMOVED_SINCE_SQL = Object.freeze({
  coverage: `SELECT lr.id FROM feedback x_ CROSS JOIN label_removals lr ON lr.pipeline = 'coverage' AND lr.feedback_id = x_.id WHERE x_.item_id = ?1 AND x_.ticker = ?2 AND lr.removed_at >= ?3 LIMIT 1`,
  aux: `SELECT lr.id FROM aux_feedback x_ CROSS JOIN label_removals lr ON lr.pipeline = 'aux' AND lr.feedback_id = x_.id WHERE x_.item_id = ?1 AND lr.removed_at >= ?2 LIMIT 1`,
});
const ISO_RE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,3})?Z$/;
// Every label row of the card (the history count) and the removed ones.
const countsSql = (p) => p === "aux"
  ? `SELECT COUNT(*) AS labels, COALESCE(SUM(CASE WHEN ${liveSql("f", "aux")} THEN 0 ELSE 1 END), 0) AS removed FROM aux_feedback f WHERE f.item_id = ?1`
  : `SELECT COUNT(*) AS labels, COALESCE(SUM(CASE WHEN ${liveSql("f", "coverage")} THEN 0 ELSE 1 END), 0) AS removed FROM feedback f WHERE f.item_id = ?1 AND f.ticker = ?2`;

// Step 2: the body, before any statement. -> { ok, feedbackId?, itemId?, ticker?, label? } or { ok: false, error }.
export function parseRemoveBody(pipeline, body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false, error: "body must be a JSON object" };
  const byId = has(body, "feedback_id"), byCard = has(body, "item_id");
  if (byId === byCard) return { ok: false, error: "send exactly one of feedback_id or item_id" };
  if (has(body, "pipeline") && body.pipeline !== pipeline) {
    return { ok: false, error: `wrong pipeline: this route removes ${pipeline === "aux" ? "aux" : "coverage"} labels` };
  }
  const out = { ok: true };
  if (byId) {
    out.feedbackId = int(body.feedback_id);
    if (!out.feedbackId) return { ok: false, error: "feedback_id must be a positive integer" };
  } else {
    out.itemId = int(body.item_id);
    if (!out.itemId) return { ok: false, error: "item_id must be a positive integer" };
    if (pipeline === "coverage" && has(body, "ticker")) {
      out.ticker = String(body.ticker).toUpperCase();
      if (!TICKER_RE.test(out.ticker)) return { ok: false, error: "ticker must be a ticker (A-Z first, then A-Z, 0-9 or dots; 10 at most)" };
    }
  }
  if (has(body, "shown_at")) {
    const v = String(body.shown_at);
    const ms = ISO_RE.test(v) ? Date.parse(v) : NaN;
    if (!Number.isFinite(ms)) return { ok: false, error: "shown_at must be an ISO time (UTC, Z)" };
    out.shownAt = new Date(ms).toISOString(); // the removed_at form (nowIso), so the strings compare as times
  }
  if (has(body, "label")) {
    out.label = String(body.label).toLowerCase();
    if (!LABELS.includes(out.label)) return { ok: false, error: `label must be one of ${LABELS.join(", ")}` };
  }
  return out;
}

// removeLabel(env, pipeline, body, who) -> Response. The checks run in the order the header lists.
export async function removeLabel(env, pipeline, body, who) {
  const p = pipeline === "aux" ? "aux" : "coverage";
  if (!labelRemoveOn(env)) return json({ error: "label removal is off" }, 409);
  const b = parseRemoveBody(p, body);
  if (!b.ok) return json({ error: b.error }, 400);
  const db = env.DB;
  const universe = universeOf(who);
  const { table, cols } = T[p];
  let target;
  if (b.feedbackId) {
    target = await db.prepare(`SELECT ${cols} FROM ${table} f WHERE f.id = ?1 AND f.universe_id = ?2`).bind(b.feedbackId, universe).first();
    if (!target) return json({ error: "unknown label" }, 404);
  } else {
    let ticker = null;
    if (p === "coverage") {
      // The card the label route writes when no ticker is sent: the primary grade's ticker, else the item's.
      const item = await db.prepare("SELECT id, ticker, grade_id FROM items WHERE id = ?").bind(b.itemId).first();
      if (!item) return json({ error: "unknown item" }, 404);
      ticker = b.ticker ?? null;
      if (!ticker) {
        const grade = item.grade_id != null ? await db.prepare("SELECT ticker FROM grades WHERE id = ?").bind(item.grade_id).first() : null;
        ticker = grade?.ticker ?? item.ticker;
      }
    } else {
      const item = await db.prepare("SELECT id FROM aux_items WHERE id = ?").bind(b.itemId).first();
      if (!item) return json({ error: "unknown item" }, 404);
    }
    const idSql = p === "aux" ? inForceIdSql("aux", { item: "?1" }) : inForceIdSql("coverage", { item: "?1", ticker: "?2" });
    const binds = p === "aux" ? [b.itemId] : [b.itemId, ticker];
    target = await db.prepare(`SELECT ${cols} FROM ${table} f WHERE f.id = ${idSql} AND f.universe_id = ?${binds.length + 1}`)
      .bind(...binds, universe).first();
    if (!target) return json({ error: "no label to remove on this card" }, 409);
  }
  const fid = Number(target.id);
  const gone = await db.prepare("SELECT id FROM label_removals WHERE pipeline = ?1 AND feedback_id = ?2").bind(p, fid).first();
  if (gone) return json({ error: "label already removed" }, 409);
  const idSql = p === "aux" ? inForceIdSql("aux", { item: "?1" }) : inForceIdSql("coverage", { item: "?1", ticker: "?2" });
  const card = p === "aux" ? [target.item_id] : [target.item_id, target.ticker];
  if (b.shownAt) {
    const since = await db.prepare(REMOVED_SINCE_SQL[p]).bind(...card, b.shownAt).first();
    if (since) return json({ error: "a label on this card was already removed after this page was drawn: reload" }, 409);
  }
  const live = target.ticker === null && p === "coverage" ? null : await db.prepare(`SELECT ${idSql} AS id`).bind(...card).first();
  if (live?.id == null || Number(live.id) !== fid) return json({ error: "not the label in force: a later label replaced it" }, 409);
  if (b.label && b.label !== target.label) return json({ error: `the label in force is ${target.label}, not ${b.label}: reload` }, 409);
  const before = await db.prepare(countsSql(p)).bind(...card).first();
  const at = nowIso(Date.now());
  const res = await db.prepare(REMOVE_SQL[p]).bind(fid, at, universe).run();
  if (!res?.meta?.changes) return json({ error: "label already removed or replaced: reload" }, 409);
  const removalId = res.meta.last_row_id;
  const owner = ownerOn(env);
  const now = await db.prepare(inForceSql(p, owner)).bind(...card).first();
  const labelsOnCard = Number(before?.labels) || 0;
  const removedBefore = Number(before?.removed) || 0;
  await audit(db, who, {
    action: "label_remove", target_kind: p === "aux" ? "aux_item" : "coverage_item",
    target_id: p === "aux" ? String(target.item_id) : `${target.item_id}:${target.ticker}`,
    before: { labels_on_card: labelsOnCard, removed_on_card: removedBefore },
    after: { removal_id: removalId, labels_on_card: labelsOnCard, removed_on_card: removedBefore + 1, label_in_force: Boolean(now) },
  });
  const inForce = now ? {
    feedback_id: now.id, label: now.label, reason: now.reason ?? null, note: now.note ?? null,
    ...(owner ? { owner_score: now.owner_score ?? null } : {}), created_at: now.created_at,
  } : null;
  return json({
    ok: true, pipeline: p, removal_id: removalId, ...(p === "coverage" ? { ticker: target.ticker } : {}),
    removed: { feedback_id: fid, label: target.label }, in_force: inForce,
  });
}
