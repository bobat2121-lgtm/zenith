// What became of the analyst's grade and reasons on one request, for the Learned line of the Add news page. Read from what is
// stored and never from what is meant to happen: learnedOf gives one code, and portal-ask.js has the words for each.
//   none       no grade and no reason was given          reasons    reasons without a grade: an example
//   later      ASK_EXAMPLES is off: saved, not used yet  off        OWNER_GRADES is off: not used, and not tried again
//   newer      a newer request about this article has the grade that counts (by: its id)
//   wait       Zenith has not graded the article yet     no_score   there is no Zenith grade to compare with
//   old        the article was over three weeks old when Zenith first saw it
//   headline   the grader read its headline only
//   filing     to be filed by the next tick              card       filed, and changed or removed on the card since
//   used       filed, and the label route lists it       range      filed, and the route does not list it: the two agree
//   over       filed more than 30 days ago, so the route lists it no more
// copy: the grade counts on the earlier article this one is a copy of. trial: the grade-number trial (OWNER_NUMBER alternate) is
// running. near: the grader sees the number itself, so to agree is to be close.
import { DIRECTION_POINTS } from "./lib.js";
import { LEGACY_RANGE } from "./tune-math.js";
import { ownerNumberMode } from "./owner-number.js";
import { ownerGradesOn } from "./owner-grades.js";
import { inForceIds, labelRemoveOn } from "./label-live.js";
import { examplesOn } from "./ask-mode.js";

const DAY = 86_400_000;
export const OLD_DAYS = 21, USED_DAYS = 30;

// Whether a label route's answer has this label as a lesson: by the analyst's number where the grader sees it, else by the
// label's range. With the number trial on (alternate) either will do: the two take turns by the hour.
export function isListed(l, mode) {
  if (l.current_score == null) return false;
  const now = Number(l.current_score), byNumber = l.owner_score != null && Math.abs(l.owner_score - now) >= DIRECTION_POINTS;
  const shown = l.graded_score, range = LEGACY_RANGE[l.label] ?? (shown == null ? null : l.label === "too_high" ? [0, shown - 1] : l.label === "too_low" ? [shown + 1, 100] : null);
  const byRange = Boolean(range) && (now < range[0] || now > range[1]);
  return mode === "on" && l.owner_score != null ? byNumber : mode === "alternate" ? byNumber || byRange : byRange;
}

const LABEL_SQL = {
  coverage: (live) => `SELECT f.label, f.owner_score, f.created_at, f.item_id, g.score AS graded_score, f.id IN (${inForceIds(live, "coverage")}) AS live,
      cg.score AS current_score FROM feedback f JOIN items i ON i.id = f.item_id LEFT JOIN grades g ON g.id = f.grade_id
      LEFT JOIN grades cg ON cg.id = CASE WHEN f.ticker IS NULL OR f.ticker = i.ticker THEN i.grade_id ELSE (SELECT MAX(x.id) FROM grades x WHERE x.item_id = i.id AND x.ticker = f.ticker) END
     WHERE f.id = ?1`,
  aux: (live) => `SELECT f.label, f.owner_score, f.created_at, f.item_id, g.score AS graded_score, f.id IN (${inForceIds(live, "aux")}) AS live,
      cg.score AS current_score FROM aux_feedback f JOIN aux_items i ON i.id = f.item_id LEFT JOIN aux_grades g ON g.id = f.grade_id
      LEFT JOIN aux_grades cg ON cg.id = i.grade_id WHERE f.id = ?1`,
};

// r: the request. on: the article its grade counts on ({ pipeline, item_id, score }; the first one, when r's is a copy), or null
// while the article is in neither list. { code, score?, copy?, by?, trial?, near? }.
export async function learnedOf(env, r, on, now) {
  const db = env.DB, mine = r.want_score ?? null, copy = Boolean(on) && on.item_id !== r.item_id;
  if (mine === null && !r.why && !r.grade_why) return { code: "none" };
  const mode = ownerNumberMode(env);
  if (!examplesOn(env)) return { code: "later", trial: mode === "alternate" };
  if (mine === null) return { code: "reasons" };
  if (!ownerGradesOn(env)) return { code: "off" };
  if (!on) return { code: "wait" };
  const last = await db.prepare("SELECT id FROM ask_requests WHERE pipeline = ?1 AND item_id = ?2 AND cancelled_at IS NULL AND want_score IS NOT NULL ORDER BY id DESC LIMIT 1").bind(r.pipeline, r.item_id).first();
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
  if (r.item_state !== "graded") return { code: "wait" };
  if (on.score == null) return { code: "no_score" };
  const a = await db.prepare(`SELECT published, nm_first_seen, excerpt IS NOT NULL AS body FROM ${on.pipeline === "aux" ? "aux_items" : "items"} WHERE id = ?1`).bind(on.item_id).first();
  if (Date.parse(a?.nm_first_seen) - Date.parse(a?.published) > OLD_DAYS * DAY) return { code: "old" };
  if (!a?.body) return { code: "headline" };
  return { code: "filing", score: on.score, copy };
}
