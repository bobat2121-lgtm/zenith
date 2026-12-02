// Raise-first tuning (grade ledger, lane C): a raise moves its own card. The owner's
// High, Medium or Too low on a card puts that card in For You and in portal Today's
// shown set. Medium and Too low rank it at the digest line (70) or its own score,
// whichever is higher; High ranks as before (lib.js ownerRank, 90). The grader's score
// and band stay on the card: nothing stored changes, nothing is lowered or hidden.
// Constants and pure helpers only; this module has no import.
//   feeds : index.js feed(), auxiliary.js auxFeed() (raiseRank in the SQL, raiseMark per row)
//   portal: portal-raise.js (Today's raised statement and the regrouping)
// Owner grades (OWNER_GRADES=on): the callers pass the owner's 1-100 grade, and it places its card
// at the larger of it and the card's own placement, never lower. A Too high / Too low stored with an owner grade
// (grading direction, 2026-12-02) ranks as the label it replaced (labelRank; High's privileges via lib.js ownerRank).
// Kill switch: RAISE_OWN_CARD=off (secret); per request: tuning=off on either feed.

// The rank a raise label gives its card: lib.js PICK_SCORE for High, the digest
// line (lib.js BANDS, score-bands.js NECESSARY_LINE) for Medium and Too low.
export const RAISE_RANK = Object.freeze({ high: 90, medium: 70, too_low: 70 });
export const RAISE_LABELS = Object.freeze(["high", "medium", "too_low"]);

// Kill switch, the STORY_DEDUP pattern (story.js): only "off" turns it off.
export const raiseOn = (env) => String(env?.RAISE_OWN_CARD ?? "").trim().toLowerCase() !== "off";

// An owner 1-100 grade at or above this places its card (OWNER_GRADES=on): the low edge of the
// Low label (score-bands.js OWNER_LABEL_MAP). Below it the grade is a Noise label, today's hide.
export const OWNER_PLACE_MIN = 30;

// Wraps lib.js ownerRank's result. score: the For You score SQL; label: the latest-label SQL;
// ownerScore: optional SQL of the latest label's owner 1-100 grade (OWNER_GRADES=on only).
// keep: optional SQL of the card's lifted Claude score as if unlabelled (lift.js liftSql with
// label NULL), else score. With ownerScore, a card graded 30+ ranks at the largest of the raise
// rule, keep and the owner's grade, so an owner grade only ever adds.
// Grading direction (owner, 2026-12-02; owner-grades.js directionLabel): a Too low stored with an owner grade says only
// "Claude's score was too low"; the grade itself places the card (30+ as above). So on the owner arm a Too low row that
// carries an owner grade gets no rank of its own: it is never raised to 70 past the owner's number (a 45 over Claude's
// 33, a 20 over Claude's 5), and never lowered either (its placement is its own score, lift and grade, as a Low's is).
// One graded 70-89 places at least at its grade, so at the Medium it replaced; one graded 90+ is a High through
// owner.score (lib.js ownerRank with ownerScore: pin, For You override, rank 90). A Too low with no owner grade (the
// app, /m, /v1 label-only) keeps the raise rule. A Too high never lowers its card, and it is not Noise, so it never
// hides one.
export function raiseRank(owner, score, label, ownerScore = null, keep = null) {
  const line = RAISE_RANK.medium;
  const raised = `(${label} IN ('medium','too_low'))`;
  const rule = `(CASE WHEN ${raised} THEN MAX(COALESCE(${score}, ${line}), ${line}) ELSE ${owner.score} END)`;
  if (!ownerScore) return { ...owner, raised, score: rule };
  const ruleOwned = `(CASE WHEN (${label} = 'medium' OR (${label} = 'too_low' AND ${ownerScore} IS NULL)) THEN MAX(COALESCE(${score}, ${line}), ${line}) ELSE ${owner.score} END)`;
  return { ...owner, raised, score: `(CASE WHEN ${ownerScore} >= ${OWNER_PLACE_MIN} THEN MAX(COALESCE(${ruleOwned}, ${ownerScore}), COALESCE(${keep || score}, ${ownerScore}), ${ownerScore}) ELSE ${ruleOwned} END)` };
}

const rankOf = (label) => (typeof label === "string" && Object.hasOwn(RAISE_RANK, label) ? RAISE_RANK[label] : null);
// An owner 1-100 grade on a row (any integer 1-100; null, undefined, "" and anything else are none).
const ownerGradeOf = (v) => (v === null || v === undefined || v === "" ? null : Number.isInteger(Number(v)) && Number(v) >= 1 && Number(v) <= 100 ? Number(v) : null);
// The rank a row's label gives its card: RAISE_RANK, except a Too high / Too low carrying an owner grade (grading
// direction), which ranks as the label it replaced, labelFor(grade) (score-bands.js; the rule only tells a direction
// inside one label): High (90+) 90, Medium (70-89) 70, Low and Noise none, so a 45 over Claude's 33 is never raised to
// 70 and a 90 under Claude's 100 keeps High's Leads place. The bounds are RAISE_RANK's, which are those labels' lower
// edges (90 = lib.js PICK_SCORE, 70 = the Digest line). ownerScore: the row's owner grade, or null / undefined when the
// reader has none (then a Too low ranks 70 and a Too high has no rank, as before).
export function labelRank(label, ownerScore = null) {
  const o = label === "too_low" || label === "too_high" ? ownerGradeOf(ownerScore) : null;
  if (o !== null) return o >= RAISE_RANK.high ? RAISE_RANK.high : o >= RAISE_RANK.medium ? RAISE_RANK.medium : null;
  return rankOf(label);
}
// A Too high / Too low row carrying an owner grade (a grading-direction row).
export const isDirectionRow = (label, ownerScore) => (label === "too_low" || label === "too_high") && ownerGradeOf(ownerScore) !== null;

// Row marks. fy = the For You score (grader score minus the demote points).
// raised: the card's latest label ranks it above its For You score, or (ownerScores, OWNER_GRADES=on)
// its owner grade, 30 or more, is above it.
// raised_in: in For You only because of that raise (under the floor, and the rank or grade passes it).
export function raiseMark(row, { forYou, floor, demotePoints, tuned, ownerScores = false }) {
  const rank = tuned ? labelRank(row.label, ownerScores ? row.owner_score : null) : null;
  const fy = row.score == null ? null : row.score - (row.demoted ? demotePoints : 0);
  const o = tuned && ownerScores && Number.isFinite(row.owner_score) && row.owner_score >= OWNER_PLACE_MIN ? row.owner_score : null;
  const byRank = rank != null && (fy == null || fy < rank);
  const byOwner = o != null && (fy == null || o > fy);
  const raised = byRank || byOwner ? 1 : 0;
  const passes = (byRank && (rank === 90 || rank >= floor)) || (byOwner && o >= floor);
  const inOnly = raised && forYou && floor != null && (fy == null || fy < floor) && passes ? 1 : 0;
  return { raised, raised_in: inOnly };
}

// The section a raised card sits in on Today: Leads for High, Digest for Medium and
// Too low (a Lead stays a Lead); any other label leaves the grader's band. ownerScore: the row's owner grade
// (OWNER_GRADES=on readers); a Too low carrying one has no rank (labelRank), so it leaves the band too.
export function placedBand(band, label, ownerScore = null) {
  const rank = labelRank(label, ownerScore);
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
