// What became of the analyst's grade and reasons on one request, for the Learned line of the Add news page. Read from what is
// stored and never from what is meant to happen: learnedOf gives one code, and portal-ask.js has the words for each.
//   none       no grade and no reason was given          reasons    reasons without a grade: an example
//   later      ASK_EXAMPLES is off: saved, not used yet  off        OWNER_GRADES is off: not used, and not tried again
//   newer      a newer request about this article has the grade that counts (by: its id)
//   wait       Zenith has not graded the article yet     no_score   there is no Zenith grade to compare with
//   old        the article was over three weeks old when Zenith first saw it
//   headline   the grader read its headline only
//   filing     to be filed by the next tick              card       changed or removed on the article's card since
//   used       filed, and the label route lists it       range      filed, and the route does not list it: the two agree
//   over       filed more than 30 days ago, so the route lists it no more
// copy: the grade counts on the earlier article this one is a copy of. trial: the grade-number trial (OWNER_NUMBER alternate) is
// running, and this grade is filed when it is over. near: the grader sees the number itself, so to agree is to be close.
import { DIRECTION_POINTS } from "./lib.js";
import { LEGACY_RANGE } from "./tune-math.js";
import { ownerNumberMode } from "./owner-number.js";
import { ownerGradesOn } from "./owner-grades.js";
import { andLive, inForceIds, labelRemoveOn } from "./label-live.js";
import { examplesOn } from "./ask-mode.js";

const DAY = 86_400_000;
export const OLD_DAYS = 21, USED_DAYS = 30;

// How far a label is from Zenith's grade now, as the grader's printout of a label route counts it: 0 is no lesson. numbers: this
// read carries the analyst's number (owner-number.js arm "number"), and a number is a lesson from 10 points on. Else the label's range.
export function lessonGap(l, numbers) {
  if (l.current_score == null) return 0;
  const now = Number(l.current_score), shown = l.graded_score;
  if (numbers && l.owner_score != null) return Math.abs(l.owner_score - now) >= DIRECTION_POINTS ? l.owner_score - now : 0;
  const range = LEGACY_RANGE[l.label] ?? (shown == null ? null : l.label === "too_high" ? [0, shown - 1] : l.label === "too_low" ? [shown + 1, 100] : null);
  return !range ? 0 : now < range[0] ? range[0] - now : now > range[1] ? range[1] - now : 0;
}
// Whether a label route lists this label as a lesson. With the number trial on (alternate) either way will do: they take turns by
// the hour.
export const isListed = (l, mode) => (mode === "on" || mode === "alternate" ? lessonGap(l, true) !== 0 : false) || (mode !== "on" && lessonGap(l, false) !== 0);

// Why a grade on this article (a row of ask.js, the original of a copy) is not filed: no_score, old or headline keep it as an
// example, wait means that Zenith's grade is not in yet. null: it is filed.
export function keptAs(on) {
  if (on.state === "pending" || on.state === "claimed") return "wait";
  if (on.state !== "graded" || on.score == null) return "no_score";
  if (Date.parse(on.nm_first_seen) - Date.parse(on.published) > OLD_DAYS * DAY) return "old";
  return on.body ? null : "headline";
}

// Whether the article's card holds a grade or a label that is newer than the grade of a request. The newest one counts, so that
// grade is not filed over it. Rows that a request filed are not the card's own. pairs: [{ id, on }], a request and the article its
// grade counts on. The ids of the requests whose grade was overtaken, a Set, in one read.
const cardSql = (p, live) => `SELECT r.id FROM json_each(?1) j JOIN ask_requests r ON r.id = json_extract(j.value, '$[0]') WHERE EXISTS (SELECT 1 FROM ${p === "coverage" ? "feedback" : "aux_feedback"} f
     WHERE f.item_id = json_extract(j.value, '$[1]')${p === "coverage" ? " AND f.ticker = (SELECT COALESCE(g.ticker, i.ticker) FROM items i LEFT JOIN grades g ON g.id = i.grade_id WHERE i.id = f.item_id)" : ""}${andLive(live, "f", p)}
       AND f.created_at > MAX(r.created_at, COALESCE((SELECT MAX(e.at) FROM ask_events e WHERE e.request_id = r.id AND e.event = 'edited' AND json_extract(e.detail_json, '$.grade') = 1), ''))
       AND NOT EXISTS (SELECT 1 FROM ask_requests o WHERE o.pipeline = '${p}' AND o.label_id = f.id))`;
export async function overtaken(db, pairs, live) {
  const of = ["coverage", "aux"].map((p) => [p, pairs.filter((x) => x.on.pipeline === p).map((x) => [x.id, x.on.item_id])]).filter(([, list]) => list.length);
  return new Set(of.length ? (await db.batch(of.map(([p, list]) => db.prepare(cardSql(p, live)).bind(JSON.stringify(list))))).flatMap((r) => r.results || []).map((r) => r.id) : []);
}
export const cardSince = async (db, on, id, live) => (await overtaken(db, [{ id, on }], live)).has(id);

const LABEL_SQL = {
  coverage: (live) => `SELECT f.label, f.owner_score, f.created_at, f.item_id, g.score AS graded_score, f.id IN (${inForceIds(live, "coverage")}) AS live,
      cg.score AS current_score FROM feedback f JOIN items i ON i.id = f.item_id LEFT JOIN grades g ON g.id = f.grade_id
      LEFT JOIN grades cg ON cg.id = CASE WHEN f.ticker IS NULL OR f.ticker = i.ticker THEN i.grade_id ELSE (SELECT MAX(x.id) FROM grades x WHERE x.item_id = i.id AND x.ticker = f.ticker) END
     WHERE f.id = ?1`,
  aux: (live) => `SELECT f.label, f.owner_score, f.created_at, f.item_id, g.score AS graded_score, f.id IN (${inForceIds(live, "aux")}) AS live,
      cg.score AS current_score FROM aux_feedback f JOIN aux_items i ON i.id = f.item_id LEFT JOIN aux_grades g ON g.id = f.grade_id
      LEFT JOIN aux_grades cg ON cg.id = i.grade_id WHERE f.id = ?1`,
};

// Whose grade counts on an article: the newest request that is not cancelled and has one. about: newest first.
export const speaker = (about) => about.find((x) => !x.cancelled_at && x.want_score != null) ?? null;

// r: the request. on: the article its grade counts on (a row of ask.js; the first one, when r's is a copy), or null while the
// article is in neither list. about: every request about it, the newest first (ask.js requestsAbout).
// { code, score?, copy?, by?, trial?, near? }.
export async function learnedOf(env, r, on, now, about) {
  const db = env.DB, mine = r.want_score ?? null, copy = Boolean(on) && on.item_id !== r.item_id;
  if (mine === null && !r.why && !r.grade_why) return { code: "none" };
  const mode = ownerNumberMode(env);
  // Only a grade that will be filed is used once the trial is over.
  if (!examplesOn(env)) return { code: "later", trial: mode === "alternate" && mine !== null && (!on || [null, "wait"].includes(keptAs(on))) };
  if (mine === null) return { code: "reasons" };
  if (!ownerGradesOn(env)) return { code: "off" };
  if (!on) return { code: "wait" };
  const last = speaker(about);
  if (last && last.id > r.id) return { code: "newer", by: last.id };
  if (r.label_id) {
    const l = await db.prepare(LABEL_SQL[r.pipeline](labelRemoveOn(env))).bind(r.label_id).first();
    if (l) {
      const at = { score: l.current_score, copy: l.item_id !== r.item_id };
      if (!l.live) return { code: "card", ...at };
      if (now - Date.parse(l.created_at) > USED_DAYS * DAY) return { code: "over", ...at };
      return { code: l.current_score == null ? "no_score" : isListed(l, mode) ? "used" : "range", ...at, near: mode === "on" };
    }
  }
  if (on.band === "covered" && r.state === "queued") return { code: "wait" }; // on its way to that company's page, and graded there
  const kept = keptAs(on);
  if (kept) return { code: kept };
  if (!r.filed_at && await cardSince(db, on, r.id, labelRemoveOn(env))) return { code: "card", score: on.score, copy };
  return { code: "filing", score: on.score, copy };
}
