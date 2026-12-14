// The label in force, with removals (migration 0053). A label row (feedback, aux_feedback) is live while no
// label_removals row names it; the label in force on a card (coverage: item and ticker; aux: item) is its newest
// live row, else the card has none. A removed row stays in its table and in the history.
// SQL fragments only: no import, no statement, no bind of its own. With label_removals empty every fragment is
// true for every row, so each statement that uses one answers exactly what it answered before.
// The switch: LABEL_REMOVE, on unless it says "off" (owner policy 12-14: a built improvement ships with its switch
// on). On: every reader adds the fragment (andLive, inForceIds) and the Remove label control is drawn. Off: every
// reader builds its earlier text, so its SQL and its answer are the same as without this module (removed labels
// count again until the switch is back on; nothing is deleted), and the routes refuse with 409.
// a: the label table's alias in the caller's statement (or its table name when it has none).
const pipeOf = (p) => (p === "aux" ? "aux" : "coverage");
const ALIAS_RE = /^[a-z][a-z0-9_]{0,15}$/;
const AT_RE = /^\?[0-9]{1,2}$/;
const alias = (a) => { if (!ALIAS_RE.test(a)) throw new Error("label-live: bad alias"); return a; };

// The row is live now.
export const liveSql = (a, p) =>
  `NOT EXISTS (SELECT 1 FROM label_removals lr_ WHERE lr_.pipeline = '${pipeOf(p)}' AND lr_.feedback_id = ${alias(a)}.id)`;

// The row was live at `at` (a bound parameter such as ?2): a removal made after it does not count.
export function liveAsOfSql(a, p, at) {
  if (!AT_RE.test(at)) throw new Error("label-live: bad time parameter");
  return `NOT EXISTS (SELECT 1 FROM label_removals lr_ WHERE lr_.pipeline = '${pipeOf(p)}' AND lr_.feedback_id = ${alias(a)}.id AND lr_.removed_at <= ${at})`;
}

// One id per card, for `f.id IN (...)` readers. Unaliased, so plans keep naming the label table.
export const IN_FORCE_IDS = Object.freeze({
  coverage: `SELECT MAX(id) FROM feedback WHERE ${liveSql("feedback", "coverage")} GROUP BY item_id, ticker`,
  aux: `SELECT MAX(id) FROM aux_feedback WHERE ${liveSql("aux_feedback", "aux")} GROUP BY item_id`,
});

// The id of the label in force on one card; item (and ticker, coverage) are SQL of the caller (columns or ?n).
export function inForceIdSql(p, { item, ticker = null }) {
  return pipeOf(p) === "aux"
    ? `(SELECT MAX(x_.id) FROM aux_feedback x_ WHERE x_.item_id = ${item} AND ${liveSql("x_", "aux")})`
    : `(SELECT MAX(x_.id) FROM feedback x_ WHERE x_.item_id = ${item} AND x_.ticker = ${ticker} AND ${liveSql("x_", "coverage")})`;
}

// The switch (see above). label-remove.js re-exports it.
export const labelRemoveOn = (env) => String(env?.LABEL_REMOVE ?? "").trim().toLowerCase() !== "off";
// A reader's addition: " AND <the live fragment>" while on, "" while off.
export const andLive = (on, a, p) => (on === true ? ` AND ${liveSql(a, p)}` : "");
// The as-of twin of andLive (record and replay readers).
export const andLiveAsOf = (on, a, p, at) => (on === true ? ` AND ${liveAsOfSql(a, p, at)}` : "");
// The ids of the labels in force: IN_FORCE_IDS while on; while off, the text every reader had before.
const ALL_IDS = Object.freeze({
  coverage: "SELECT MAX(id) FROM feedback GROUP BY item_id, ticker",
  aux: "SELECT MAX(id) FROM aux_feedback GROUP BY item_id",
});
export const inForceIds = (on, p) => (on === true ? IN_FORCE_IDS : ALL_IDS)[pipeOf(p)];
