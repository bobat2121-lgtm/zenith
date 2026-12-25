// Files the analyst's grade on a sent article as one ordinary correction, the way a grade given on its card is stored (switch
// ASK_EXAMPLES on or file, ask-mode.js; it needs ASK and OWNER_GRADES on). A stage of every tick, after the ingests and the settling:
//   which   the newest request about an article that has a grade, once Zenith has graded that article. Of a copy of an earlier
//           article it is the earlier one, because the label routes leave a correction on a copy out for good. A grade on an
//           article that is old, or was read by its headline only, or that Zenith has no grade for, stays an example
//           (ask-learned.js keptAs), and so does one that the article's own card has overtaken (cardSince).
//   how     filed_at first, then the label, then label_id. A tick that ended in between leaves filed_at alone: five minutes later
//           the label is looked for before anything is filed again. A request that was changed or cancelled in between has no
//           filed_at any more, so the label it just got is taken back.
//   once    the label an earlier request about the article filed is taken back.
// What became of a grade is read by ask-learned.js; what the grader is shown is ask-examples.js.
import { nowIso } from "./lib.js";
import { labelRemoveOn } from "./label-live.js";
import { ownerGradesOn } from "./owner-grades.js";
import { underLease } from "./minute-tick.js";
import { askOn, filesOn } from "./ask-mode.js";
import { unfile } from "./ask-article.js";
import { cardSince, keptAs, overtaken, speaker } from "./ask-learned.js";
import { originals, placeKey, requestsAbout, requestsOn, rowsAt, squash } from "./ask.js";

export const FILE_LEASE = "tick_lease:ask_file";
const AGAIN_MS = 5 * 60_000, PER_TICK = 20;
const WHO = Object.freeze({ actor: "zenith", via: "ask", request_id: null });
const LABELS = Object.freeze({ coverage: "feedback", aux: "aux_feedback" });

// Both reasons as the correction's note, never the number. A label's note holds 1,000 characters, two reasons of 480 at most.
export const noteOf = (r) => [["Why", r.why], ["Grade", r.grade_why]].filter(([, v]) => squash(v)).map(([k, v]) => `${k}: ${squash(v)}`).join(" ") || null;

// The requests with a grade that is not filed, and their articles. Many stay here for good, as examples or because a newer grade
// counts: they are sorted out in the same few reads however many there are, and only what is to be filed goes on.
const DUE_SQL = `SELECT r.id, r.pipeline, r.item_id, r.filed_at FROM ask_requests r INDEXED BY ask_requests_unfiled
   WHERE r.want_score IS NOT NULL AND r.label_id IS NULL AND r.cancelled_at IS NULL AND r.item_id IS NOT NULL AND r.pipeline IN ('coverage', 'aux')
     AND r.state IN ('done','answered','stuck') AND COALESCE(r.read_state, 'ok') = 'ok' AND (r.filed_at IS NULL OR r.filed_at <= ?1)
     AND NOT EXISTS (SELECT 1 FROM ask_requests n WHERE n.pipeline = r.pipeline AND n.item_id = r.item_id AND n.id > r.id AND n.want_score IS NOT NULL AND n.cancelled_at IS NULL)
   ORDER BY r.id`;
async function due(env, now) {
  const db = env.DB;
  const list = (await db.prepare(DUE_SQL).bind(nowIso(now - AGAIN_MS)).all()).results || [];
  if (!list.length) return [];
  const rows = await rowsAt(db, list), here = list.filter((r) => rows.has(placeKey(r))), firsts = await originals(db, here.map((r) => rows.get(placeKey(r))));
  const open = here.map((r, i) => ({ id: r.id, r, on: firsts[i] })).filter((x) => keptAs(x.on) === null);
  if (!open.length) return [];
  // One that was begun is looked at in fileOne: the label that is newer may be its own.
  const passed = await overtaken(db, open.filter((x) => !x.r.filed_at), labelRemoveOn(env)), about = await requestsOn(db, open.map((x) => x.on));
  return open.filter((x) => !passed.has(x.id) && speaker(about.get(placeKey(x.on)))?.id === x.id);
}

// deps: { feedback(body, who), auxFeedback(body, who), now? }, the two label routes' own handlers. { filed } or null (a switch is
// off: no statement). With nothing to file it is one read of a short index. Never throws.
export async function fileGrades(env, deps) {
  if (!askOn(env) || !filesOn(env) || !ownerGradesOn(env)) return null;
  const now = typeof deps.now === "function" ? deps.now() : Date.now(), out = { filed: 0 };
  try {
    const list = (await due(env, now)).slice(0, PER_TICK);
    if (!list.length) return out;
    return await underLease(env.DB, FILE_LEASE, async () => {
      for (const x of list) {
        try { if (await fileOne(env, deps, x, now)) out.filed++; } catch (e) { console.error("ask: a grade was not filed", e?.name || "Error"); }
      }
      return out;
    }, { now });
  } catch (e) {
    console.error("ask: filing failed", e?.name || "Error");
    return null;
  }
}

async function fileOne(env, deps, { r, on }, now) {
  const db = env.DB, at = nowIso(now), table = LABELS[on.pipeline], about = await requestsAbout(db, on);
  if (speaker(about)?.id !== r.id) return false;
  const claim = db.prepare(`UPDATE ask_requests SET filed_at = ?2 WHERE id = ?1 AND filed_at IS ?3 AND label_id IS NULL AND cancelled_at IS NULL AND want_score IS NOT NULL
      RETURNING want_score, why, grade_why`);
  // The label of a try that ended half-way.
  let label = r.filed_at ? (await db.prepare(`SELECT f.id FROM ${table} f JOIN ask_requests r ON r.id = ?1 WHERE f.item_id = ?2 AND f.created_at >= r.filed_at AND f.owner_score = r.want_score AND f.note IS ?3
      AND NOT EXISTS (SELECT 1 FROM ask_requests o WHERE o.pipeline = r.pipeline AND o.label_id = f.id)
      AND NOT EXISTS (SELECT 1 FROM label_removals x WHERE x.pipeline = r.pipeline AND x.feedback_id = f.id) ORDER BY f.id DESC LIMIT 1`)
    .bind(r.id, on.item_id, noteOf(await db.prepare("SELECT why, grade_why FROM ask_requests WHERE id = ?1").bind(r.id).first())).first())?.id ?? null : null;
  if (label === null && await cardSince(db, on, r.id, labelRemoveOn(env))) {
    if (r.filed_at) await db.prepare("UPDATE ask_requests SET filed_at = NULL WHERE id = ?1 AND filed_at = ?2 AND label_id IS NULL").bind(r.id, r.filed_at).run(); // begun, and nothing came of it
    return false;
  }
  const mine = (await claim.bind(r.id, at, r.filed_at).all()).results?.[0];
  if (!mine) return false;
  if (label === null) {
    const res = await (on.pipeline === "aux" ? deps.auxFeedback : deps.feedback)({ item_id: on.item_id, owner_score: mine.want_score, note: noteOf(mine) }, WHO);
    if (!res.ok) throw new Error(`label route ${res.status}`);
    label = (await res.json()).feedback_id;
  }
  const [stored] = await db.batch([
    db.prepare("UPDATE ask_requests SET label_id = ?2, updated_at = ?3 WHERE id = ?1 AND filed_at = ?3 AND label_id IS NULL AND cancelled_at IS NULL").bind(r.id, label, at),
    db.prepare(`INSERT INTO ask_events (request_id, at, actor, event, detail_json) SELECT id, ?3, 'zenith', 'filed', ?4 FROM ask_requests WHERE id = ?1 AND label_id = ?2`)
      .bind(r.id, label, at, JSON.stringify({ pipeline: on.pipeline, item_id: on.item_id, label_id: label })),
  ]);
  if (!stored.meta.changes) {
    await db.prepare(`INSERT INTO label_removals (pipeline, feedback_id, item_id, ticker, label, universe_id, removed_at)
      SELECT ?1, f.id, f.item_id, ${on.pipeline === "aux" ? "NULL" : "f.ticker"}, f.label, f.universe_id, ?3 FROM ${table} f WHERE f.id = ?2 ON CONFLICT (pipeline, feedback_id) DO NOTHING`).bind(on.pipeline, label, at).run();
    return false;
  }
  const before = about.filter((x) => x.id !== r.id && x.label_id != null).map((x) => x.id);
  if (before.length) await db.batch(unfile(db, before, at));
  return true;
}
