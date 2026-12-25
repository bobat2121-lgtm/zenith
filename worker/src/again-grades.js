// The second grading without past grades (PAST_GRADES, past-grades.js). A story that landed at 40 to 59 with the analyst's past
// grades in play is graded once more by a later run, at its very start, before that run has read any of them. The higher score wins.
//   POST /v1/again/claim   {run_id, model, rubric_version, aux_rubric_version}: at most AGAIN_ROWS grades under a lease of their
//                          own. Each story comes as in a claim, with the grades wanted ("12", "12#TST"), and never with its first
//                          score or reason, a past grade, an earlier grade, or why it is here.
//   POST /v1/again/grades  {claim_id, run_id, ..., grades}: the checks, floors and caps of a normal submit, without the lock.
// The story itself never waits: its state, lease and attempts stay as they are, and it is shown at its first score meanwhile.
//   second not higher  only the again_grades row is filled in; the newest grade is the one that is shown, so none is written
//   second higher      in one batch, and only while the card still shows the first grade: a new grade under this run (Coverage:
//                      one for every ticker the card shows, each at its higher score, a copy flagged copied_from:<id>, because a
//                      grade for another ticker is shown only from the primary's own run) and the pointer
//   the card was graded again meanwhile   state superseded, nothing applied
//   the last check raised the card meanwhile (act-raise.js)   the row then stands for the raised grade, and only a higher score than
//                      that one is applied
//   the card was skipped, or its company dropped, meanwhile   nothing applied, and the row is due again: the card may come back at
//                      its first score (a regrade out of tries, a company taken back), and is then graded again
// A row that is never finished stays due and is offered to every later run, those tried least first. Both routes work with the
// switch off too, and answer that nothing is due on a database without the table.
import { nowIso, parseItemRef, LEASE_MINUTES } from "./lib.js";
import { RUBRIC_VERSION, AUX_RUBRIC_VERSION } from "./rubric.generated.js";
import { coverageCurrentSql } from "./grade-current.js";
import { AUX_GRADE_COLS, auxGradeValues } from "./auxiliary.js";
import { readySql } from "./past-grades.js";

export const AGAIN_ROWS = 5;
const RAW_MAX = 8_000;
const noTable = (e) => /no such table/i.test(String(e?.message ?? ""));
const all = async (db, sql, ...a) => (await db.prepare(sql).bind(...a).all()).results || [];
const refuse = (error, status = 409) => ({ status, body: { error } });

// Whether the first score of an again_grades row (alias a), or its copy under a later run, is still its card's newest: also on a card
// that is skipped or whose company is dropped, because it may come back.
const standsSql = (a) => `CASE ${a}.pipeline
    WHEN 'aux' THEN EXISTS (SELECT 1 FROM aux_items i WHERE i.id = ${a}.item_id AND i.grade_id = ${a}.stands_grade_id)
    ELSE EXISTS (SELECT 1 FROM items i JOIN grades g ON g.item_id = i.id AND g.id = ${a}.stands_grade_id
                  WHERE i.id = ${a}.item_id AND ${coverageCurrentSql("g", "i")}) END`;
// ?1 now.
const FREE = (a) => `(${a}.state = 'due' OR (${a}.state = 'claimed' AND ${a}.again_until < ?1))`;
export const againSql = (tickers) => Object.freeze({
  read: "SELECT 1 AS x FROM past_grade_serves WHERE run_id = ?1 AND shown > 0 LIMIT 1",
  drop: `UPDATE again_grades SET state = 'superseded', done_at = ?1 WHERE state IN ('due','claimed') AND ${FREE("again_grades")} AND NOT ${standsSql("again_grades")}`,
  // ?2 the run. A card that cannot be graded now is left alone (readySql); so is one this run graded itself.
  pick: `SELECT a.id, a.pipeline, a.item_id FROM again_grades a
 WHERE a.state IN ('due','claimed') AND ${FREE("a")} AND a.first_run_id IS NOT ?2
   AND ${readySql(tickers, "a")}
   AND CASE a.pipeline WHEN 'aux' THEN (SELECT g.run_id FROM aux_grades g WHERE g.id = a.stands_grade_id) ELSE (SELECT g.run_id FROM grades g WHERE g.id = a.stands_grade_id) END IS NOT ?2
 ORDER BY COALESCE(a.tries, 0), a.id LIMIT ${AGAIN_ROWS * 4}`,
  lease: `UPDATE again_grades SET state = 'claimed', again_claim_id = ?2, again_run_id = ?3, again_until = ?4, tries = COALESCE(tries, 0) + 1
 WHERE id IN (SELECT value FROM json_each(?5)) AND ${FREE("again_grades")}`,
  mine: `SELECT a.*, CASE a.pipeline WHEN 'aux' THEN (SELECT g.score FROM aux_grades g WHERE g.id = a.stands_grade_id) ELSE (SELECT g.score FROM grades g WHERE g.id = a.stands_grade_id) END AS stands_score
  FROM again_grades a WHERE a.again_claim_id = ?1 ORDER BY a.id`,
  waiting: `SELECT COUNT(*) AS n FROM again_grades a WHERE a.state = 'due' AND ${readySql(tickers, "a")}`,
  // What a card shows now, one row a ticker. ?1 item ids.
  shown: `SELECT g.*, i.grade_id AS pointer, i.ticker AS own, i.source_key, i.affects, (SELECT MAX(x.id) FROM grades x WHERE x.item_id = i.id) AS newest
  FROM items i JOIN grades g ON g.item_id = i.id WHERE i.id IN (SELECT value FROM json_each(?1)) AND i.state <> 'skipped' AND ${coverageCurrentSql("g", "i")} ORDER BY g.id`,
  first: `UPDATE again_grades SET state = CASE WHEN ${standsSql("again_grades")} THEN 'done' ELSE 'superseded' END, winner = 'first', second_sent = ?2, second_score = ?3,
  second_json = ?4, second_model = ?5, second_version = ?6, done_at = ?7 WHERE id = ?1 AND state = 'claimed'`,
});
// The row of a second grade that was higher, after its grade was inserted. ?8 the new grade's run (Coverage: and ?9 its ticker).
// Not inserted although the first score is still the newest (the card is skipped, or its company dropped): due again.
const SECOND = (newId) => `UPDATE again_grades SET state = CASE WHEN ${newId} IS NOT NULL THEN 'done' WHEN ${standsSql("again_grades")} THEN 'due' ELSE 'superseded' END, winner = CASE WHEN ${newId} IS NULL THEN 'first' ELSE 'second' END,
  second_sent = ?2, second_score = ?3, second_json = ?4, second_model = ?5, second_version = ?6, done_at = ?7, second_grade_id = ${newId} WHERE id = ?1 AND state = 'claimed'`;
const NEW_COVERAGE = "(SELECT n.id FROM grades n WHERE n.item_id = again_grades.item_id AND n.ticker = ?9 AND n.run_id = ?8)";
const NEW_AUX = "(SELECT n.id FROM aux_grades n WHERE n.item_id = again_grades.item_id AND n.run_id = ?8)";

// What the claim route answers: { status?, body, claims: [[pipeline, { claim_id, run_id, rubric_version, items }]] }.
export async function againClaim(env, body, deps) {
  const db = env.DB, sql = againSql(deps.tickers), ms = Date.now(), now = nowIso(ms);
  const runId = String(body?.run_id ?? "").trim().slice(0, 80);
  if (!runId) return refuse("run_id is required", 400);
  const none = { body: { coverage: [], aux: [], reason: "none due" } };
  let picked;
  try {
    if (await db.prepare(sql.read).bind(runId).first()) return refuse("this run has read past grades");
    await db.prepare(sql.drop).bind(now).run();
    picked = await all(db, sql.pick, now, runId);
  } catch (e) { if (noTable(e)) return none; throw e; }
  // A grade is named by its item id alone, so two pages never give the same id in one claim.
  const page = new Map(), ids = [];
  for (const r of picked) {
    if (ids.length >= AGAIN_ROWS || (page.get(r.item_id) ?? r.pipeline) !== r.pipeline) continue;
    page.set(r.item_id, r.pipeline);
    ids.push(r.id);
  }
  if (!ids.length) return none;
  const claimId = `again-${crypto.randomUUID()}`; // the prefix keeps these claims out of the daily count of claims with past grades
  await db.prepare(sql.lease).bind(now, claimId, runId, nowIso(ms + LEASE_MINUTES * 60_000), JSON.stringify(ids)).run();
  const rows = await all(db, sql.mine, claimId);
  if (!rows.length) return none;
  const of = (p) => rows.filter((r) => r.pipeline === p), idsOf = (list) => [...new Set(list.map((r) => r.item_id))];
  const cov = of("coverage").length ? await deps.coverageItems(env, idsOf(of("coverage")), now) : [];
  const aux = of("aux").length ? await deps.auxItems(env, idsOf(of("aux")), now) : [];
  for (const it of cov) {
    Object.assign(it, { state: "claimed", grades: of("coverage").filter((r) => r.item_id === it.item_id).map((r) => (r.ticker === it.ticker ? `${it.item_id}` : `${it.item_id}#${r.ticker}`)) });
  }
  for (const it of aux) it.grades = [`${it.item_id}`];
  // The run did live work: the early start and the test pass read it from here, as after a normal claim.
  await db.prepare(deps.runClaimSql).bind(runId, now, now, rows.length, String(body?.rubric_version || ""), String(body?.model || "")).run();
  const head = { claim_id: claimId, run_id: runId };
  const claims = [["coverage", { ...head, rubric_version: RUBRIC_VERSION, items: cov }], ["aux", { ...head, rubric_version: AUX_RUBRIC_VERSION, items: aux }]].filter(([, c]) => c.items.length);
  return { claims, body: { ...head, lease_minutes: LEASE_MINUTES, rubric_version: RUBRIC_VERSION, aux_rubric_version: AUX_RUBRIC_VERSION, coverage: cov, aux,
    remaining: Number((await db.prepare(sql.waiting).first())?.n) || 0 } };
}

const NUMBER = "this step needs a score: a duplicate or covered_name grade is not taken here";
const copyFlag = (flags, id) => { let f; try { f = JSON.parse(flags || "[]"); } catch { f = []; } return JSON.stringify([...new Set([...(Array.isArray(f) ? f : []), `copied_from:${id}`])]); };

// What the submit route answers: { status?, body, parts: [[pipeline, the grades sent, a submit answer that lists every grade written]] }.
export async function againSubmit(env, body, deps) {
  if (!Array.isArray(body?.grades)) return refuse("body.grades must be an array", 400);
  if (body.grades.length > AGAIN_ROWS * 4) return refuse("too many grades in one request", 400);
  const claimId = String(body.claim_id ?? ""), runId = String(body.run_id ?? "").trim().slice(0, 80);
  if (!claimId || !runId) return refuse("claim_id and run_id are required", 400);
  const db = env.DB, sql = againSql(deps.tickers), now = nowIso();
  let rows;
  try {
    if (await db.prepare(sql.read).bind(runId).first()) return refuse("this run has read past grades");
    rows = await all(db, sql.mine, claimId);
  } catch (e) { if (noTable(e)) return refuse("not in a claim"); throw e; }
  if (!rows.length || rows.some((r) => r.again_run_id !== runId)) return refuse("not in a claim");
  const model = String(body.model || "").slice(0, 60) || null;
  const version = { coverage: String(body.rubric_version || RUBRIC_VERSION).slice(0, 40), aux: String(body.aux_rubric_version || AUX_RUBRIC_VERSION || "").slice(0, 40) || null };

  const covIds = JSON.stringify([...new Set(rows.filter((r) => r.pipeline === "coverage").map((r) => r.item_id))]);
  const shown = covIds === "[]" ? [] : await all(db, sql.shown, covIds);
  const ownOf = new Map(shown.map((g) => [g.item_id, g.own]));
  const rowOf = (ref) => rows.find((r) => r.item_id === ref?.id && (r.pipeline === "aux" ? !ref.alsoTicker : r.ticker === (ref.alsoTicker ?? ownOf.get(ref.id) ?? r.ticker)));
  const sent = body.grades.map((raw) => ({ raw, row: rowOf(parseItemRef(raw?.item_id)) }));
  const raws = (p) => sent.filter((x) => x.row?.pipeline === p).map((x) => x.raw);
  const check = { coverage: raws("coverage").length ? await deps.coverageCheck(env, raws("coverage")) : null, aux: raws("aux").length ? await deps.auxCheck(env, raws("aux")) : null };

  const taken = [], rejected = [], already = [], seen = new Set();
  for (const { raw, row } of sent) {
    const no = (error) => rejected.push({ item_id: raw?.item_id ?? null, error, pipeline: row?.pipeline ?? "coverage", raw });
    if (!row) { no("not in this claim: give the grades its GRADE lines name"); continue; }
    if (row.state !== "claimed" || seen.has(row.id)) { already.push(raw.item_id); continue; }
    if (raw.score === null || raw.score === undefined || raw.score === "") { no(NUMBER); continue; }
    const res = check[row.pipeline](raw);
    if (!res.ok || res.grade.score == null) { no(res.error ?? NUMBER); continue; }
    if (row.pipeline === "coverage" && shown.some((g) => g.item_id === row.item_id && g.run_id === runId)) { no("this run graded the card already; a later run takes it"); continue; }
    seen.add(row.id);
    taken.push({ raw, row, g: res.grade, wins: res.grade.score > Math.max(row.first_score, row.stands_score ?? 0) });
  }

  const stmts = [], inserts = [];
  const said = ({ raw, row, g }) => [row.id, Number(raw.score), g.score, JSON.stringify(raw).slice(0, RAW_MAX), model, version[row.pipeline], now];
  // First the ones that change nothing: whether their card still shows the first score is read before any pointer moves.
  for (const t of taken) if (!t.wins) stmts.push(db.prepare(sql.first).bind(...said(t)));
  for (const t of taken) {
    if (!t.wins || t.row.pipeline !== "aux") continue;
    const { row, g, raw } = t;
    inserts.push({ at: stmts.length, pipeline: "aux", raw, result: { item_id: raw.item_id, entity: g.entity, score: g.score, band: g.band } });
    stmts.push(db.prepare(`INSERT INTO aux_grades (${AUX_GRADE_COLS})
SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16
 WHERE EXISTS (SELECT 1 FROM aux_items i WHERE i.id = ?1 AND i.grade_id = ?17 AND i.state <> 'skipped') ON CONFLICT DO NOTHING`)
      .bind(...auxGradeValues(row.item_id, runId, g, version.aux, model, now), row.stands_grade_id));
    stmts.push(db.prepare(`UPDATE aux_items SET grade_id = (SELECT id FROM aux_grades WHERE item_id = ?1 AND run_id = ?2)
 WHERE id = ?1 AND grade_id = ?3 AND EXISTS (SELECT 1 FROM aux_grades WHERE item_id = ?1 AND run_id = ?2)`).bind(row.item_id, runId, row.stands_grade_id));
    stmts.push(db.prepare(SECOND(NEW_AUX)).bind(...said(t), runId));
  }
  const byItem = Map.groupBy(taken.filter((t) => t.wins && t.row.pipeline === "coverage"), (t) => t.row.item_id);
  const fullWhys = byItem.size ? await fullWhysOf(db, shown.filter((g) => byItem.has(g.item_id))) : new Map();
  for (const [id, wins] of byItem) {
    const cards = shown.filter((g) => g.item_id === id);
    const winners = new Map(wins.filter((t) => deps.tickers.includes(t.row.ticker) && cards.some((g) => g.id === t.row.stands_grade_id)).map((t) => [t.row.ticker, t]));
    if (winners.size) {
      const { pointer, own, newest } = cards[0];
      for (const c of cards) {
        const t = winners.get(c.ticker);
        const values = t ? [t.g.rung, t.g.event_type, t.g.status_label, t.g.magnitude_usd, t.g.magnitude_pct, t.g.thesis_drivers, t.g.why, t.g.note_hook, t.g.confidence, t.g.read_source, t.g.flags, t.g.dup_of]
          : [c.rung, c.event_type, c.status_label, c.magnitude_usd, c.magnitude_pct, c.thesis_drivers, c.why, c.note_hook, c.confidence, c.read_source, copyFlag(c.flags, c.id), c.dup_of];
        const score = t ? t.g.score : c.score, band = t ? t.g.band : c.band, ref = c.ticker === own ? `${id}` : `${id}#${c.ticker}`;
        inserts.push({ at: stmts.length, pipeline: "coverage", raw: t ? t.raw : { item_id: ref, score, band, why: fullWhys.get(c.id) ?? c.why },
          result: { item_id: t ? t.raw.item_id : ref, ticker: c.ticker, score, band } });
        // Only while the card is as it was read: the same primary, not skipped, and no newer grade from anyone else.
        stmts.push(db.prepare(`INSERT INTO grades (${deps.gradeCols})
SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20
 WHERE EXISTS (SELECT 1 FROM items i WHERE i.id = ?1 AND i.grade_id = ?21 AND i.state <> 'skipped')
   AND NOT EXISTS (SELECT 1 FROM grades x WHERE x.item_id = ?1 AND x.id > ?22 AND x.run_id IS NOT ?3) ON CONFLICT DO NOTHING`)
          .bind(id, c.ticker, runId, t ? version.coverage : c.rubric_version, t ? model : c.model, score, band, ...values, now, pointer, newest));
      }
      stmts.push(db.prepare(`UPDATE items SET grade_id = (SELECT MAX(id) FROM grades WHERE item_id = ?1 AND ticker = ?2)
 WHERE id = ?1 AND grade_id = ?3 AND EXISTS (SELECT 1 FROM grades WHERE item_id = ?1 AND ticker = ?2 AND run_id = ?4)`).bind(id, own, pointer, runId));
      if (deps.isProgram(cards[0])) stmts.push(deps.repoint(db, id));
      // A copied grade that waits for a second grading of its own is shown by its copy from now on.
      for (const c of cards) {
        if (winners.has(c.ticker)) continue;
        stmts.push(db.prepare(`UPDATE again_grades SET stands_grade_id = (SELECT id FROM grades WHERE item_id = ?1 AND ticker = ?2 AND run_id = ?3)
 WHERE pipeline = 'coverage' AND item_id = ?1 AND stands_grade_id = ?4 AND state IN ('due','claimed') AND EXISTS (SELECT 1 FROM grades WHERE item_id = ?1 AND ticker = ?2 AND run_id = ?3)`)
          .bind(id, c.ticker, runId, c.id));
      }
    }
    for (const t of wins) stmts.push(db.prepare(SECOND(NEW_COVERAGE)).bind(...said(t), winners.has(t.row.ticker) ? runId : null, t.row.ticker));
  }
  stmts.push(db.prepare("UPDATE runs SET last_seen_at=?, graded=graded+?, rejected=rejected+? WHERE id=?").bind(now, taken.length, rejected.length, runId));
  const done = await db.batch(stmts);

  const written = inserts.filter((x) => (done[x.at]?.meta?.changes || 0) > 0);
  const parts = [];
  for (const p of ["coverage", "aux"]) {
    const mine = written.filter((x) => x.pipeline === p), bad = rejected.filter((x) => x.pipeline === p);
    if (!mine.length && !bad.length) continue;
    parts.push([p, { claim_id: claimId, run_id: runId, model, rubric_version: p === "aux" ? body.aux_rubric_version : body.rubric_version, grades: [...mine, ...bad].map((x) => x.raw) },
      { accepted: mine.length, already_accepted: 0, already: [], rejected: bad.map(({ item_id, error }) => ({ item_id, error })), results: mine.map((x) => x.result), warnings: [] }]);
  }
  return { parts, body: { accepted: taken.length, higher: taken.filter((t) => t.wins).length, already, rejected: rejected.map(({ item_id, error }) => ({ item_id, error })),
    results: written.map((x) => ({ ...x.result, pipeline: x.pipeline })) } };
}

// The whole notes of the grades that are copied (FULL_WHY), so a copy keeps its note in full too.
async function fullWhysOf(db, grades) {
  const ids = grades.filter((g) => String(g.why ?? "").length >= 400).map((g) => g.id);
  if (!ids.length) return new Map();
  try {
    return new Map((await all(db, "SELECT grade_id, body FROM grade_full_whys WHERE pipeline = 'coverage' AND grade_id IN (SELECT value FROM json_each(?1))", JSON.stringify(ids))).map((r) => [r.grade_id, r.body]));
  } catch { return new Map(); }
}
