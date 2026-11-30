// Raise-first tuning (grade ledger, lane C): a raise moves its own card. The owner's
// High, Medium or Too low on a card puts that card in For You and in portal Today's
// shown set. Medium and Too low rank it at the digest line (70) or its own score,
// whichever is higher; High ranks as before (lib.js ownerRank, 90). The grader's score
// and band stay on the card: nothing stored changes, nothing is lowered or hidden.
// Constants and pure helpers only; this module has no import.
//   feeds : index.js feed(), auxiliary.js auxFeed() (raiseRank in the SQL, raiseMark per row)
//   portal: portal-raise.js (Today's raised statement and the regrouping)
// Kill switch: RAISE_OWN_CARD=off (secret); per request: tuning=off on either feed.

// The rank a raise label gives its card: lib.js PICK_SCORE for High, the digest
// line (lib.js BANDS, score-bands.js NECESSARY_LINE) for Medium and Too low.
export const RAISE_RANK = Object.freeze({ high: 90, medium: 70, too_low: 70 });
export const RAISE_LABELS = Object.freeze(["high", "medium", "too_low"]);

// Kill switch, the STORY_DEDUP pattern (story.js): only "off" turns it off.
export const raiseOn = (env) => String(env?.RAISE_OWN_CARD ?? "").trim().toLowerCase() !== "off";

// Wraps lib.js ownerRank's result. score: the For You score SQL; label: the latest-label SQL;
// ownerScore: optional SQL of an owner 1-100 grade (a later phase passes it; unused today).
// With it, a card carrying an owner grade is placed by that grade, not by this rule.
export function raiseRank(owner, score, label, ownerScore = null) {
  const line = RAISE_RANK.medium;
  const raised = `(${label} IN ('medium','too_low')${ownerScore ? ` AND ${ownerScore} IS NULL` : ""})`;
  return { ...owner, raised, score: `(CASE WHEN ${raised} THEN MAX(COALESCE(${score}, ${line}), ${line}) ELSE ${owner.score} END)` };
}

const rankOf = (label) => (typeof label === "string" && Object.hasOwn(RAISE_RANK, label) ? RAISE_RANK[label] : null);

// Row marks. fy = the For You score (grader score minus the demote points).
// raised: the card's latest label ranks it above its For You score.
// raised_in: in For You only because of that raise (under the floor, and the rank passes it).
export function raiseMark(row, { forYou, floor, demotePoints, tuned }) {
  const rank = tuned ? rankOf(row.label) : null;
  const fy = row.score == null ? null : row.score - (row.demoted ? demotePoints : 0);
  const raised = rank != null && (fy == null || fy < rank) ? 1 : 0;
  const inOnly = raised && forYou && floor != null && (fy == null || fy < floor) && (rank === 90 || rank >= floor) ? 1 : 0;
  return { raised, raised_in: inOnly };
}

// The section a raised card sits in on Today: Leads for High, Digest for Medium and
// Too low (a Lead stays a Lead); any other label leaves the grader's band.
export function placedBand(band, label) {
  const rank = rankOf(label);
  if (rank === RAISE_RANK.high) return "lead";
  if (rank === RAISE_RANK.medium && band !== "lead") return "digest";
  return band;
}

// One console.warn per tag per isolate when a tuned statement fell back to today's
// text. Never console.error (the cron tests compare its labels).
const warned = new Set();
export function raiseWarnOnce(tag, e) {
  if (warned.has(tag)) return;
  warned.add(tag);
  console.warn(`raise: ${tag} fell back`, String(e?.message || e).slice(0, 200));
}
