// Grading has stopped, and grading is back: one phone message each, and one line at the top of every portal page while it
// lasts. Off unless GRADER_SILENT is on; off, no statement, no message and no changed byte.
//
// Why it exists: a start call that is answered 200 says only that a session was made. When the grader's Claude account is out
// of usage no run follows, so neither the start call nor the hourly schedule leaves a trace here.
//
// Stopped, looked at on every full tick, only while an item waits that a run could take now (ops-health.js gradingReads):
//   start  a start call (grader_fires, 'sent') that nothing followed for START_MIN: no run was seen and no grade came;
//   run    no run and no grade for RUN_MIN, or half an hour over the cadence where GRADER_EVERY_MIN sets a longer one.
// A Zenith that never had a run, a grade or an answered start call has no routine: nothing is said there.
// Back: a grade given after it was noticed, or a run since then with nothing left to grade. A grade that an admin call carried
// over (reroute-named.js) is none. Nobody knows when grading came back if no tick looked at the stop for over WATCH_MIN (the
// switch was off, or the cron stood still): such a stop is closed without a message. Its last look is detail.checked.
//
// One stop is one row of incidents (key grader_silent; its unique index allows one open row). The messages are push_alerts
// rows of the category grader_silent, for every device with any phone alert on, as ask_done is. item_id is the incident's
// number times 100, plus the try; plus BACK for the message that it is back. A stop is told once: it is tried again (after
// RETRY_MIN) only while no phone has taken it, and not within CALM_MIN of the last stop that was told, so a grader that comes
// and goes is no storm. The page says it at once in any case. Its end is told only if the stop was.
import { nowIso } from "./lib.js";
import { fmtAge, fmtEt } from "./et.js";
import { expectedEvery } from "./grader-health.js";
import { gradingOf, gradingReads } from "./ops-health.js";
import { copyId } from "./copy-guard.js";
import { CATEGORIES, GRADER_SILENT, PUSH_DEFAULTS, silentTopic } from "./push-routes.js";

const MIN = 60_000;
export const START_MIN = 20;
export const RUN_MIN = 90;
export const RETRY_MIN = 30;
export const CALM_MIN = 120;
export const WATCH_MIN = 120;
export const BACK = 99;
const PER_STOP = 100;

export const graderSilentOn = (env) => String(env?.GRADER_SILENT ?? "").trim().toLowerCase() === "on";

const REACHED = "EXISTS (SELECT 1 FROM push_alert_sends s WHERE s.alert_id = a.id AND s.status BETWEEN 200 AND 299)";
const MINE = `a.universe_id = 'u1' AND a.category = '${GRADER_SILENT}'`;
export const SILENT_SQL = Object.freeze({
  open: `SELECT id, opened_at, detail, alerted_at FROM incidents WHERE key = '${GRADER_SILENT}' AND resolved_at IS NULL`,
  begin: `INSERT OR IGNORE INTO incidents (key, opened_at, detail) VALUES ('${GRADER_SILENT}', ?1, ?2)`,
  end: "UPDATE incidents SET resolved_at = ?2, recovery_detail = ?3 WHERE id = ?1 AND resolved_at IS NULL",
  told: "UPDATE incidents SET alerted_at = ?2 WHERE id = ?1 AND alerted_at IS NULL",
  looked: "UPDATE incidents SET detail = ?2 WHERE id = ?1 AND resolved_at IS NULL",
  // The first answered start call after the last sign of the grader (?1).
  start: "SELECT MIN(at) AS t FROM grader_fires WHERE outcome = 'sent' AND at > ?1",
  // This stop's messages are the numbers ?1 to ?2.
  reached: `SELECT 1 AS n FROM push_alerts a WHERE ${MINE} AND a.item_id BETWEEN ?1 AND ?2 AND ${REACHED} LIMIT 1`,
  last: `SELECT a.item_id, a.status, a.created_at FROM push_alerts a WHERE ${MINE} AND a.item_id BETWEEN ?1 AND ?2 ORDER BY a.item_id DESC LIMIT 1`,
  // An earlier stop (a number below ?1) that was told after ?2.
  recent: `SELECT 1 AS n FROM push_alerts a WHERE ${MINE} AND a.item_id < ?1 AND a.item_id % ${PER_STOP} <> ${BACK} AND a.created_at > ?2 AND ${REACHED} LIMIT 1`,
  // A stop message still under way when grading is back is not sent any more.
  settle: `UPDATE push_alerts AS a SET status = CASE WHEN ${REACHED} THEN 'sent' ELSE 'stale' END, next_at = NULL
    WHERE ${MINE} AND a.item_id BETWEEN ?1 AND ?2 AND a.status IN ('pending','partial') AND a.lease IS NULL`,
  // A device without a row for a choice has its default (?1: the choices and their defaults).
  device: `SELECT 1 AS n FROM push_subs s JOIN json_each(?1) c LEFT JOIN push_prefs p ON p.sub_id = s.id AND p.category = json_extract(c.value, '$[0]')
     WHERE s.universe_id = 'u1' AND s.revoked_at IS NULL AND COALESCE(p.enabled, json_extract(c.value, '$[1]')) = 1 LIMIT 1`,
  add: `INSERT INTO push_alerts (universe_id, category, item_id, status, story_ids, payload, attempts, next_at, created_at)
    VALUES ('u1', '${GRADER_SILENT}', ?1, 'pending', '[]', ?2, 0, ?3, ?3) ON CONFLICT (universe_id, category, item_id) DO NOTHING`,
});
const DEFAULTS = JSON.stringify(CATEGORIES.map((c) => [c.key, PUSH_DEFAULTS[c.key]]));

// --- What is so now -------------------------------------------------------------------------------------------------
// { coverage, aux, n: items waiting, graded, seen, first }, times in ms or null: the last grade of either list, the last sign
// of the grader (a run or a grade), and since when the first item waits. An item sent back for a new grade is older than its
// wait, so its wait counts from the last grade at the earliest.
const max = (...ms) => { const known = ms.filter(Number.isFinite); return known.length ? Math.max(...known) : null; };
async function factsNow(env, now) {
  const g = gradingOf(await env.DB.batch(gradingReads(env, now, { carried: false })));
  const at = (v) => Date.parse(v ?? "");
  const graded = max(at(g.coverage.graded_at), at(g.aux.graded_at));
  const waits = [g.coverage, g.aux].filter((l) => l.waiting).map((l) => at(l.oldest_at)).filter(Number.isFinite);
  return { coverage: g.coverage.waiting, aux: g.aux.waiting, n: g.coverage.waiting + g.aux.waiting, graded, seen: max(at(g.run_at), graded),
    first: waits.length ? max(Math.min(...waits), graded) : null };
}

// "start" | "run" | null. startAt: the first answered start call since the last sign of the grader, in ms or NaN.
export function silentWhy({ n, seen }, startAt, now, every) {
  if (!n) return null;
  if (now - startAt >= START_MIN * MIN) return "start";
  return seen !== null && now - seen >= Math.max(RUN_MIN, every + 30) * MIN ? "run" : null;
}

// --- Words ----------------------------------------------------------------------------------------------------------
const items = (n) => (n === 1 ? "1 item waits" : `${n} items wait`);
const since = (f) => (f.graded === null ? "Nothing has been graded yet." : `Nothing graded since ${fmtEt(f.graded)}.`);
const waiting = (f) => (f.n ? `${items(f.n)}${f.first === null ? "" : `${f.n === 1 ? "" : ", the oldest"} since ${fmtEt(f.first)}`}.` : "Nothing waits right now.");
// own: an analyst's copy, whose reader has no hand in the grader's account.
export function stoppedPayload(id, f, { own = false } = {}) {
  return { v: 2, title: "Grading has stopped", tag: silentTopic(id), renotify: true, url: `/p/${f.coverage || !f.aux ? "coverage" : "aux"}?mode=latest`,
    body: `${since(f)} ${waiting(f)} You can read them in Latest.${own ? "" : " The usual cause: the grader's Claude account is out of usage."}` };
}
export function backPayload(id, f, from, now) {
  return { v: 2, title: "Grading is back", tag: silentTopic(id), renotify: true, url: "/p/coverage",
    body: `Nothing was graded for ${fmtAge(now - from)}, since ${fmtEt(from)}. ${f.n ? `${f.n === 1 ? "1 item still waits and is" : `${f.n} items still wait and are`} graded next.` : "Nothing waits any more."}` };
}

// --- The tick -------------------------------------------------------------------------------------------------------
const detailOf = (inc) => { try { return JSON.parse(inc.detail) ?? {}; } catch { return {}; } };

async function tell(env, inc, f, now, push) {
  const db = env.DB, low = inc.id * PER_STOP, high = low + BACK - 1;
  const reached = async () => Boolean(await db.prepare(SILENT_SQL.reached).bind(low, high).first());
  const done = async () => { await db.prepare(SILENT_SQL.told).bind(inc.id, nowIso(now)).run(); return "told"; };
  if (inc.alerted_at) return "told";
  if (await reached()) return done();
  const last = await db.prepare(SILENT_SQL.last).bind(low, high).first();
  if (last && (last.status === "pending" || last.status === "partial" || now - Date.parse(last.created_at) < RETRY_MIN * MIN)) return "sending";
  const id = last ? last.item_id + 1 : low;
  if (id > high) return "gave_up";
  if (!(await push.ready(env))) return "push_off";
  if (!(await db.prepare(SILENT_SQL.device).bind(DEFAULTS).first())) return "no_device";
  if (await db.prepare(SILENT_SQL.recent).bind(low, nowIso(now - CALM_MIN * MIN)).first()) return "calm";
  await db.prepare(SILENT_SQL.add).bind(id, JSON.stringify(stoppedPayload(id, f, { own: Boolean(copyId(env)) })), nowIso(now)).run();
  await sendNow(env, now, push);
  return (await reached()) ? done() : "sending";
}

// The row is written: from here the alerts' own retries have it, so a failure is not lost.
async function sendNow(env, now, push) {
  try { await push.tick(env, {}, { now, scope: "ops" }); } catch (e) { console.warn("grader silent send failed", e?.name || "Error"); }
}

// The full tick's stage, after the start call's. push: { ready, tick }, push.js pushReady and pushTick, handed in by index.js,
// because no other module may import the sender. -> { state: "off" | "fine" | "silent" | "back", ... }. Never throws.
export async function graderSilentTick(env, { now = Date.now(), push } = {}) {
  if (!graderSilentOn(env)) return { state: "off" };
  try {
    const db = env.DB, f = await factsNow(env, now);
    let inc = await db.prepare(SILENT_SQL.open).first();
    if (!inc) {
      const start = await db.prepare(SILENT_SQL.start).bind(f.seen === null ? "" : nowIso(f.seen)).first();
      const why = silentWhy(f, Date.parse(start?.t ?? ""), now, expectedEvery([], env));
      if (!why) return { state: "fine" };
      await db.prepare(SILENT_SQL.begin).bind(nowIso(now), JSON.stringify({ why, since: f.graded === null ? null : nowIso(f.graded) })).run();
      inc = await db.prepare(SILENT_SQL.open).first();
      if (!inc) return { state: "fine" };
    }
    const opened = Date.parse(inc.opened_at), was = detailOf(inc);
    if (!(f.graded > opened || (f.n === 0 && f.seen > opened))) {
      await db.prepare(SILENT_SQL.looked).bind(inc.id, JSON.stringify({ ...was, checked: nowIso(now) })).run();
      const told = await tell(env, inc, f, now, push);
      console.log("grader silent", JSON.stringify({ why: was.why, waiting: f.n, told }));
      return { state: "silent", why: was.why, waiting: f.n, told };
    }
    const low = inc.id * PER_STOP, high = low + BACK - 1;
    const watched = now - Date.parse(was.checked ?? inc.opened_at) <= WATCH_MIN * MIN;
    const told = watched && Boolean(inc.alerted_at || await db.prepare(SILENT_SQL.reached).bind(low, high).first()) && await push.ready(env);
    const from = Date.parse(was.since ?? "");
    // One batch, so an end is never written down without its message.
    await db.batch([db.prepare(SILENT_SQL.end).bind(inc.id, nowIso(now), JSON.stringify({ waiting: f.n, ...(watched ? {} : { unwatched: true }) })), db.prepare(SILENT_SQL.settle).bind(low, high),
      ...(told ? [db.prepare(SILENT_SQL.add).bind(low + BACK, JSON.stringify(backPayload(low + BACK, f, Number.isFinite(from) ? from : opened, now)), nowIso(now))] : [])]);
    if (told) await sendNow(env, now, push);
    console.log("grader silent", JSON.stringify({ back: true, waiting: f.n, told }));
    return { state: "back", waiting: f.n, told };
  } catch (e) {
    console.warn("grader silent failed", e?.name || "Error");
    return { state: "failed" };
  }
}

// --- What the pages and /v1/ops say ----------------------------------------------------------------------------------
// While it lasts: { coverage, aux: items waiting, since, waiting: the two sentences }, else null. One statement on a fine day.
export async function silentNotice(env, now = Date.now()) {
  if (!graderSilentOn(env)) return null;
  try {
    if (!(await env.DB.prepare(SILENT_SQL.open).first())) return null;
    const f = await factsNow(env, now);
    return { coverage: f.coverage, aux: f.aux, since: since(f), waiting: waiting(f) };
  } catch (e) {
    console.warn("grader silent notice failed", e?.name || "Error");
    return null;
  }
}
// null while off, else { open: null | { since, why, told_at } }: times and a code only.
export async function graderSilentOps(env) {
  if (!graderSilentOn(env)) return null;
  try {
    const inc = await env.DB.prepare(SILENT_SQL.open).first();
    return { open: inc ? { since: inc.opened_at, why: detailOf(inc).why ?? null, told_at: inc.alerted_at ?? null } : null };
  } catch { return { error: "unavailable" }; }
}
