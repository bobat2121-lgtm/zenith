// What several requests about one article share (tables ask_requests, ask_extend and kept_rules, migration 0062):
//   the grade     the newest request that is not cancelled and has one speaks for the article
//   the search    one open ask_extend row an article, whichever request made it
//   the rules     a suggested rule follows the two grades: a draft that no longer fits is withdrawn, a rule that is on and
//                 now points the other way is switched off
//   the filed grade  only the label row a request filed itself (label_id) is ever taken back
// An article is { pipeline, item_id }. Statements only: every caller puts them in the batch of the step they belong to.
import { nowIso } from "./lib.js";
import { extendMode } from "./ask-mode.js";

export const NOISE_BELOW = 40; // an analyst's grade under this says "noise": no search until they ask for one
const GAP = 10; // the two grades agree when they are closer than this
const OPEN = "('finding','ready','leased','applying','live','waiting','low')";
const about = (p, i) => `(SELECT o.id FROM ask_requests o WHERE o.pipeline = ${p} AND o.item_id = ${i})`;

// Which way a rule about this article points: raise, lower, or null when the grades agree or one is missing.
export function ruleDirection(mine, zeniths) {
  if (mine == null || zeniths == null) return null;
  const gap = Number(mine) - Number(zeniths);
  return gap >= GAP ? "raise" : gap <= -GAP ? "lower" : null;
}

// The analyst's grade in force on an article, or null. change { id, want_score }: as it will be once that request says so.
export async function gradeInForce(db, a, change = null) {
  const list = (await db.prepare("SELECT id, want_score FROM ask_requests WHERE pipeline = ?1 AND item_id = ?2 AND cancelled_at IS NULL").bind(a.pipeline, a.item_id).all()).results || [];
  if (change) list.push(...(list.some((r) => r.id === change.id) ? [] : [{ id: change.id, want_score: null }]));
  return list.map((r) => (r.id === change?.id ? { ...r, want_score: change.want_score } : r)).filter((r) => r.want_score != null).sort((x, y) => y.id - x.id)[0]?.want_score ?? null;
}
// What follows when request id gives the article another grade (null: none any more). zeniths: Zenith's own grade.
export async function gradeChanges(db, a, id, wantScore, zeniths, at, actor) {
  const was = await gradeInForce(db, a), is = await gradeInForce(db, a, { id, want_score: wantScore });
  return [...searchFollows(db, a, was, is, at), ...rulesFollow(db, a, is, zeniths, at, actor)];
}

// --- The search -------------------------------------------------------------------------------------
export const isNoise = (g) => g != null && g < NOISE_BELOW;
// The grade changed from was to is: crossing 40 stops a search that is not live, or starts it again. No grade counts as 40 or more.
export function searchFollows(db, a, was, is, at) {
  if (isNoise(was) === isNoise(is)) return [];
  return [isNoise(is)
    ? db.prepare(`UPDATE ask_extend SET state = 'low', lease_run = NULL, lease_until = NULL, next_at = NULL
        WHERE request_id IN ${about("?1", "?2")} AND state IN ('finding','ready','leased','applying','waiting','nothing')`).bind(a.pipeline, a.item_id)
    : db.prepare(`UPDATE ask_extend SET state = 'finding', made_at = ?3, tries = 0, next_at = NULL, say_after = NULL, answer_json = NULL
        WHERE request_id IN ${about("?1", "?2")} AND state = 'low'`).bind(a.pipeline, a.item_id, at)];
}
// The article's search ends (cancel): closed, and no other request about the article starts it again by itself. One that is live
// already brings news, and ends only by its own undo.
export const searchEnds = (db, a) => [
  db.prepare(`UPDATE ask_extend SET state = 'undone', lease_run = NULL, lease_until = NULL, next_at = NULL WHERE request_id IN ${about("?1", "?2")} AND state NOT IN ('live','undone')`)
    .bind(a.pipeline, a.item_id),
  db.prepare("UPDATE ask_requests SET keep_finding = 0 WHERE pipeline = ?1 AND item_id = ?2 AND keep_finding = 1").bind(a.pipeline, a.item_id),
];
// After searchEnds, on the cancel of request id: the posts that its places gave go, and those of every other closed search about the
// article. ask_tested (migration 0063) is named only with ASK_EXTEND on. A read that ends later stores none (ask-find.js TESTED_SQL.good).
export const postsGo = (env, id, a) => (extendMode(env) !== "on" ? [] : [
  env.DB.prepare(`UPDATE ask_tested SET items_json = NULL WHERE items_json IS NOT NULL
      AND (request_id = ?1 OR request_id IN (SELECT request_id FROM ask_extend WHERE state = 'undone' AND request_id IN ${about("?2", "?3")}))`).bind(id, a?.pipeline ?? null, a?.item_id ?? null),
]);
export const searchOf = (db, a) => db.prepare(`SELECT x.request_id, x.state, x.made_at, r.created_at FROM ask_extend x JOIN ask_requests r ON r.id = x.request_id
    WHERE r.pipeline = ?1 AND r.item_id = ?2 ORDER BY x.state IN ${OPEN} DESC, x.request_id DESC LIMIT 1`).bind(a.pipeline, a.item_id).first();
// The same for any number of articles in one read: Map of "pipeline:item_id" to the search.
export async function searchesOf(db, articles) {
  const out = new Map();
  if (!articles.length) return out;
  for (const { pipeline, item_id, ...s } of (await db.prepare(`SELECT r.pipeline, r.item_id, x.request_id, x.state, x.made_at, r.created_at FROM json_each(?1) j
      CROSS JOIN ask_requests r ON r.pipeline = json_extract(j.value, '$[0]') AND r.item_id = json_extract(j.value, '$[1]') JOIN ask_extend x ON x.request_id = r.id
    ORDER BY x.state IN ${OPEN} DESC, x.request_id DESC`).bind(JSON.stringify(articles.map((a) => [a.pipeline, a.item_id]))).all()).results || []) {
    if (!out.has(`${pipeline}:${item_id}`)) out.set(`${pipeline}:${item_id}`, s);
  }
  return out;
}

// Makes the search row of every request that wants one and whose article is in a list. One guarded insert each, so two
// requests about one article make one row. Returns how many were made.
const WANTS = "r.keep_finding = 1 AND r.cancelled_at IS NULL AND r.read_state = 'ok' AND r.item_id IS NOT NULL";
const NONE_OPEN = `NOT EXISTS (SELECT 1 FROM ask_extend x JOIN ask_requests o ON o.id = x.request_id WHERE x.request_id = r.id OR (o.pipeline = r.pipeline AND o.item_id = r.item_id AND x.state IN ${OPEN}))`;
export async function openSearches(env, now, limit = 50) {
  const db = env.DB;
  const due = (await db.prepare(`SELECT r.id, r.pipeline, r.item_id FROM ask_requests r WHERE ${WANTS} AND ${NONE_OPEN} ORDER BY r.id DESC LIMIT ?1`).bind(limit).all()).results || [];
  let made = 0;
  for (const r of due) {
    const state = isNoise(await gradeInForce(db, r)) ? "low" : "finding";
    made += (await db.prepare(`INSERT INTO ask_extend (request_id, state, made_at) SELECT r.id, ?2, ?3 FROM ask_requests r WHERE r.id = ?1 AND ${WANTS} AND ${NONE_OPEN}`)
      .bind(r.id, state, nowIso(now)).run()).meta.changes;
  }
  return made;
}

// --- The rules --------------------------------------------------------------------------------------
const rulesSql = (which) => `${which} AND ((k.state = 'draft' AND k.direction IS NOT ?3) OR (k.state = 'on' AND ?3 IS NOT NULL AND k.direction != ?3))`;
// why: what the page says of it (portal-ask.js GONE). null: the two grades no longer differ that way.
const closeRules = (db, where, binds, at, actor, why = null) => [
  db.prepare(`INSERT INTO ask_events (request_id, at, actor, event, detail_json)
    SELECT k.request_id, ?4, ?5, CASE k.state WHEN 'draft' THEN 'rule_withdrawn' ELSE 'rule_off' END, CASE WHEN ?6 IS NULL THEN json_object('rule', k.id) ELSE json_object('rule', k.id, 'why', ?6) END FROM kept_rules k WHERE ${where}`).bind(...binds, at, actor, why),
  db.prepare(`UPDATE kept_rules AS k SET off_at = CASE k.state WHEN 'on' THEN ?4 ELSE k.off_at END, state = CASE k.state WHEN 'draft' THEN 'withdrawn' ELSE 'off' END WHERE ${where}`).bind(...binds, at),
];
// After either grade changed: what no longer fits is withdrawn or switched off.
export const rulesFollow = (db, a, mine, zeniths, at, actor) =>
  closeRules(db, rulesSql(`k.request_id IN ${about("?1", "?2")}`), [a.pipeline, a.item_id, ruleDirection(mine, zeniths)], at, actor, mine == null ? "no_grade" : null);
// One request's own rules end (cancel, undo, or it was another article): a draft is withdrawn, one that is on is switched off.
export const rulesEnd = (db, id, at, actor) => closeRules(db, "k.request_id = ?1 AND k.state IN ('draft','on') AND ?2 IS NULL AND ?3 IS NULL", [id, null, null], at, actor, "ended");
// The analyst takes the grade of these requests back: their drafts are withdrawn, a rule that is on stays (it has its own button).
export const draftsEnd = (db, ids, at, actor) => closeRules(db, "k.request_id IN (SELECT value FROM json_each(?1)) AND k.state = 'draft' AND ?2 IS NULL AND ?3 IS NULL", [JSON.stringify(ids), null, null], at, actor, "no_grade");

// --- The filed grade --------------------------------------------------------------------------------
// Takes back the label rows these requests filed, also ones that are no longer in force, and lets their grades be filed again.
// A label_id is a row of its request's own list, so this comes before a step that moves the request to the other list. Filing that
// stopped before it stored the label_id left filed_at alone, and that label is taken back too (ask-file.js looks for it the same way).
const takeBack = (db, which, binds, at) => {
  const take = (p, table, ticker) => db.prepare(`INSERT INTO label_removals (pipeline, feedback_id, item_id, ticker, label, universe_id, removed_at)
    SELECT '${p}', f.id, f.item_id, ${ticker}, f.label, f.universe_id, ?${binds.length + 1} FROM ask_requests r JOIN ${table} f ON f.id = r.label_id
     WHERE ${which} AND r.pipeline = '${p}' ON CONFLICT (pipeline, feedback_id) DO NOTHING`).bind(...binds, at);
  // The label no request holds: this request's number and kind of note, stored since filed_at, on its article, or on the first one when it is a copy.
  const lost = (p, table, ticker, items, grades) => db.prepare(`INSERT INTO label_removals (pipeline, feedback_id, item_id, ticker, label, universe_id, removed_at)
    SELECT '${p}', f.id, f.item_id, ${ticker}, f.label, f.universe_id, ?${binds.length + 1} FROM ask_requests r CROSS JOIN ${table} f ON f.created_at >= r.filed_at AND f.owner_score = r.want_score
     WHERE ${which} AND r.pipeline = '${p}' AND r.label_id IS NULL AND r.filed_at IS NOT NULL
       AND CASE WHEN COALESCE(r.why, r.grade_why) IS NULL THEN f.note IS NULL ELSE f.note LIKE 'Why: %' OR f.note LIKE 'Grade: %' END
       AND (f.item_id = r.item_id OR EXISTS (SELECT 1 FROM ${items} i LEFT JOIN ${grades} g ON g.id = i.grade_id WHERE i.id = r.item_id AND (i.story_of IS NOT NULL OR g.band = 'duplicate')))
       AND NOT EXISTS (SELECT 1 FROM ask_requests o WHERE o.pipeline = '${p}' AND o.label_id = f.id) ON CONFLICT (pipeline, feedback_id) DO NOTHING`).bind(...binds, at);
  return [take("coverage", "feedback", "f.ticker"), take("aux", "aux_feedback", "NULL"),
    lost("coverage", "feedback", "f.ticker", "items", "grades"), lost("aux", "aux_feedback", "NULL", "aux_items", "aux_grades"),
    db.prepare(`UPDATE ask_requests AS r SET filed_at = NULL, label_id = NULL WHERE ${which} AND (r.filed_at IS NOT NULL OR r.label_id IS NOT NULL)`).bind(...binds)];
};
export const unfile = (db, ids, at) => takeBack(db, "r.id IN (SELECT value FROM json_each(?1))", [JSON.stringify(ids)], at);
// The same for every request on one article of a list.
export const unfileOn = (db, a, at) => takeBack(db, "r.pipeline = ?1 AND r.item_id = ?2", [a.pipeline, a.item_id], at);
