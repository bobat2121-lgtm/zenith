// What the two label routes add for the grader from the Add news tab (switch ASK_EXAMPLES on, not file, ask-mode.js; it needs ASK on):
//   examples  the sent articles of the last 30 days, the 20 newest of the route's own list, also where the two grades agree:
//             { item_id, title, source_key, range | owner_score, current_score, current_band, why, grade_why }. range is the one of
//             the analyst's grade; a read whose lessons show the number (owner-number.js arm "number") shows it here too. Never a
//             text. One article stands once, under its original, with its newest grade.
//   rules     the lasting rules the analyst kept and has not switched off: { id, text }. The same on both routes.
//   lessons   always beside them, so that the line below which a lesson may not push (reach) is printed with them.
// Left out: an article that has no grade yet, or waits for a new one (Zenith's grade stays independent); a cancelled request; an
// article this answer already prints as a lesson, whose note holds the reasons; a grade that the article's own card has overtaken
// (its first reason stays). With a switch off nothing is read, and with nothing to show the answer is the plain one, byte for byte.
// Which run read which rules is one row in rule_reads.
import { nowIso } from "./lib.js";
import { sha256Hex } from "./ledger.js";
import { labelFor } from "./score-bands.js";
import { LEGACY_RANGE } from "./tune-math.js";
import { FOR_YOU_LINE } from "./owner-number.js";
import { inForceIds, labelRemoveOn } from "./label-live.js";
import { ownerGradesOn } from "./owner-grades.js";
import { askOn, examplesOn } from "./ask-mode.js";
import { lessonGap, overtaken, USED_DAYS } from "./ask-learned.js";
import { originals, placeKey, rowsAt, squash } from "./ask.js";

export const EXAMPLES_MAX = 20;
export const LESSONS_PRINTED = 40; // grader/zenith.mjs prints this many lessons of an answer, the widest gap first

// The articles the grader's printout lists as lessons: item ids. rows: a label route's rows, the newest first.
export const printedLessons = (rows, numbers) => rows.map((l) => [Math.abs(lessonGap(l, numbers)), l.item_id]).filter(([gap]) => gap > 0)
  .sort((a, b) => b[0] - a[0]).slice(0, LESSONS_PRINTED).map(([, id]) => id);

const SENT_SQL = `SELECT r.id, r.item_id, r.want_score, r.why, r.grade_why, r.label_id FROM ask_requests r
   WHERE r.pipeline = ?1 AND r.item_id IS NOT NULL AND r.cancelled_at IS NULL AND r.created_at >= ?2 AND COALESCE(r.read_state, 'ok') = 'ok'
     AND (r.want_score IS NOT NULL OR r.why IS NOT NULL OR r.grade_why IS NOT NULL) ORDER BY r.id DESC`;

async function examplesOf(env, pipeline, { numbers, printed, now }) {
  const db = env.DB, live = labelRemoveOn(env), graded = ownerGradesOn(env), shown = new Set(printed);
  const sent = (await db.prepare(SENT_SQL).bind(pipeline, nowIso(now - USED_DAYS * 86_400_000)).all()).results || [];
  if (!sent.length) return [];
  const waits = (x) => !x || x.state === "pending" || x.state === "claimed";
  const rows = [...(await rowsAt(db, sent.map((r) => ({ pipeline, item_id: r.item_id })))).values()].filter((x) => !waits(x)), firsts = await originals(db, rows);
  const first = new Map(rows.map((x, i) => [placeKey(x), firsts[i]]));
  const articles = new Map(); // item id of the original: { on, r }, the newest request first
  for (const r of sent) {
    const on = first.get(placeKey({ pipeline, item_id: r.item_id }));
    if (waits(on) || shown.has(on.item_id)) continue;
    const had = articles.get(on.item_id);
    if (!had || (had.r.want_score == null && r.want_score != null)) articles.set(on.item_id, { on, r });
  }
  const filed = [...articles.values()].map((x) => x.r.label_id).filter((id) => id != null);
  const counts = new Set(filed.length ? ((await db.prepare(`SELECT value AS id FROM json_each(?1) WHERE value IN (${inForceIds(live, pipeline)})`).bind(JSON.stringify(filed)).all()).results || []).map((x) => x.id) : []);
  const passed = await overtaken(db, [...articles.values()].filter((x) => x.r.want_score != null && x.r.label_id == null).map((x) => ({ id: x.r.id, on: x.on })), live);
  const out = [];
  for (const { on, r } of articles.values()) {
    if (out.length >= EXAMPLES_MAX) break;
    if (r.want_score != null && !graded) continue; // the page says "Not used yet"
    const mine = r.want_score != null && (r.label_id != null ? counts.has(r.label_id) : !passed.has(r.id));
    const why = squash(r.why) || null, gradeWhy = (r.want_score == null || mine) && squash(r.grade_why) || null;
    if (!mine && !why && !gradeWhy) continue;
    out.push({ item_id: on.item_id, title: on.title, source_key: on.source_key, ...(mine ? (numbers ? { owner_score: r.want_score } : { range: LEGACY_RANGE[labelFor(r.want_score)].join("-") }) : {}),
      current_score: on.score ?? null, current_band: on.band ?? null, why, grade_why: gradeWhy });
  }
  return out;
}

let warned = false;
// body: a label route's answer. arm: owner-number.js lessonArm. rows: the rows the grader makes lessons of. runId and who: whose read
// it is. The answer to send: body itself when there is nothing to add. Never throws.
export async function withExamples(env, pipeline, body, { arm = null, rows = [], runId = null, who = null, now = Date.now() } = {}) {
  if (!askOn(env) || !examplesOn(env)) return body;
  try {
    const numbers = arm?.arm === "number";
    const examples = await examplesOf(env, pipeline, { numbers, printed: printedLessons(rows, numbers), now });
    const rules = ((await env.DB.prepare("SELECT id, text FROM kept_rules WHERE state = 'on' ORDER BY id").all()).results || []).map((k) => ({ id: k.id, text: k.text }));
    if (!examples.length && !rules.length) return body;
    if (rules.length && runId && who?.actor === "grader") await readBy(env.DB, String(runId).slice(0, 80), rules, now);
    return { ...body, lessons: body.lessons ?? { arm: "range", reach: FOR_YOU_LINE }, ...(examples.length ? { examples } : {}), ...(rules.length ? { rules } : {}) };
  } catch (e) {
    if (!warned) { warned = true; console.warn("ask: examples unavailable", e?.name || "Error"); }
    return body;
  }
}

// The run's rules, as it read them last: both routes are read by one run.
async function readBy(db, runId, rules, now) {
  try {
    await db.prepare("INSERT INTO rule_reads (run_id, rules_sha, at) VALUES (?1, ?2, ?3) ON CONFLICT (run_id) DO UPDATE SET rules_sha = excluded.rules_sha, at = excluded.at")
      .bind(runId, await sha256Hex(JSON.stringify(rules)), nowIso(now)).run();
  } catch (e) { console.warn("ask: a read of the rules was not recorded", e?.name || "Error"); }
}
