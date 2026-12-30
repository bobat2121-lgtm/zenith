// The first part of the search for more news like a sent article, which needs no Claude: the tick finds the places it could be
// followed from and has each read (ask-find.js). ASK_EXTEND on only: off or soon, findTick returns at once, with no statement.
// It works on the ask_extend row that askTick opens for a request, by its state:
//   finding   not all places are read yet: looked at on every tick from next_at on (none: at once)
//   waiting   the feed cannot say yet: again at next_at
//   nothing   no place could be read, or none was chosen: again a week later, unless another request has the article's search by
//             then. It goes on only with a place that was not there to choose from before, or was given up for the time being
//             (ask-apply.js seen), and as if it had begun that day.
//   ready     at least one place was read: ask-pick.js and ask-apply.js go on from here
//
// One run at a time (FIND_LEASE). A run opens up to 30 pages and can take minutes, so the lease is renewed for as long as the run
// lasts, and it is the last thing a tick does: no ingest, grade or alert waits for it. A run that dies stops renewing, and within
// LEASE_MS (minute-tick.js) the next tick goes on with its request, where it stood.
//
// tries counts the runs that began on a request and did not end; a run that ends sets it back to 0. After RUNS of them in a row the
// request is not run into the same wall for ever: it goes on with the places that were read, or is looked at again in a week. What a
// run found counts only while lease_run is still its own: a request that was cancelled, or starts anew, meanwhile keeps that.
import { nowIso } from "./lib.js";
import { underLease } from "./minute-tick.js";
import { askOn, extendMode } from "./ask-mode.js";
import { httpsOf, parse } from "./ask.js";
import { articleUrl, textOf } from "./ask-send.js";
import { WEEK_MS, findStep, stateOf, TESTED_SQL } from "./ask-find.js";
import { findSilent } from "./ask-apply.js";
import { neverOpen, readAsSql } from "./no-open.js";
import { addressClosed } from "./closed-address.js";

export const FIND_LEASE = "tick_lease:ask_find";
export const RUNS = 2;                    // the first and one more
const PER_TICK = 5, NEXT_MS = 60_000;     // requests of one tick, and no other one begins later than this
const AFTER_ERROR_MS = 10 * 60_000;
const OPEN = "('finding','ready','leased','applying','live','waiting','low')";

export const EXTEND_SQL = Object.freeze({
  due: `SELECT x.request_id, x.state, x.tries, x.lease_run, x.answer_json, r.pipeline, r.item_id, r.url, r.title, r.why, r.grade_why FROM ask_extend x JOIN ask_requests r ON r.id = x.request_id
    WHERE x.state IN ('finding','waiting','nothing') AND (x.next_at <= ?1 OR (x.next_at IS NULL AND x.state = 'finding')) AND r.cancelled_at IS NULL AND r.read_state = 'ok' AND r.item_id IS NOT NULL
      AND (x.state != 'nothing' OR NOT EXISTS (SELECT 1 FROM ask_requests o JOIN ask_extend y ON y.request_id = o.id WHERE o.pipeline = r.pipeline AND o.item_id = r.item_id AND o.id != r.id AND y.state IN ${OPEN}))
    ORDER BY COALESCE(x.next_at, x.made_at), x.request_id LIMIT ${PER_TICK}`,
  begin: "UPDATE ask_extend SET tries = tries + 1, lease_run = ?5 WHERE request_id = ?1 AND state = ?2 AND tries = ?3 AND lease_run IS ?4",
  end: `UPDATE ask_extend SET state = ?3, next_at = ?4, tries = 0, lease_run = NULL, made_at = COALESCE(?5, made_at), answer_json = CASE ?3 WHEN 'ready' THEN NULL ELSE answer_json END,
      done_json = CASE WHEN ?3 = 'nothing' AND json_extract(done_json, '$.nothing_at') IS NULL THEN json_set(COALESCE(done_json, '{}'), '$.nothing_at', ?6) ELSE done_json END WHERE request_id = ?1 AND lease_run = ?2`,
  silent: "SELECT 1 AS x FROM ask_extend WHERE state = 'live' AND next_at IS NULL AND json_extract(done_json, '$.silent.state') IN ('looking','testing') LIMIT 1",
  failed: "UPDATE ask_extend SET next_at = ?3, lease_run = NULL WHERE request_id = ?1 AND lease_run = ?2",
});

// What the finder gets of a request: the address that was sent, else the one its article was collected at. closed: its page is
// never opened (no-open.js), by the article's own mark or its address, so the finder looks at the website and not at the article. An
// address that cannot be looked up is not opened.
export async function articleFor(env, r) {
  const db = env.DB, row = await db.prepare(`SELECT url, title, excerpt, source_key, ${readAsSql(r.pipeline)} AS excerpt_status FROM ${r.pipeline === "aux" ? "aux_items" : "items"} WHERE id = ?1`).bind(r.item_id).first();
  const url = articleUrl(r) ?? (/^https?:/i.test(row?.url ?? "") ? row.url : r.url);
  const closed = neverOpen(row) || (url ? await addressClosed(env, url).catch(() => true) : false);
  return { url: url ? httpsOf(url) : null, title: row?.title ?? r.title ?? "", text: (await textOf(db, r.request_id))?.text || row?.excerpt || "", reasons: [r.why, r.grade_why].filter(Boolean).join("\n"), ...(closed ? { closed: true } : {}) };
}

// options: as ask-find.js findStep. -> null while ASK or ASK_EXTEND is not on, else { looked } or { skipped: "lease" }. Never throws.
export async function findTick(env, { now = Date.now, clock = Date.now, lease = {}, ...options } = {}) {
  if (!askOn(env) || extendMode(env) !== "on") return null;
  try {
    const db = env.DB, due = (await db.prepare(EXTEND_SQL.due).bind(nowIso(now())).all()).results || [];
    const silent = await db.prepare(EXTEND_SQL.silent).first(); // a source that stopped answering (ask-apply.js)
    if (!due.length && !silent) return { looked: 0 };
    return await underLease(db, FIND_LEASE, async () => {
      const started = clock();
      let looked = 0;
      for (const r of due) {
        if (looked && clock() - started > NEXT_MS) break;
        // Compared with what was read before the lease: a request another run took or ended meanwhile is left alone.
        const run = crypto.randomUUID();
        if (!(await db.prepare(EXTEND_SQL.begin).bind(r.request_id, r.state, r.tries, r.lease_run, run).run()).meta.changes) continue;
        looked++;
        try {
          const s = r.tries >= RUNS ? await giveUp(db, r, now()) : await findStep(env, r.request_id, await articleFor(env, r), { now: now(), clock, again: r.state === "nothing" && Boolean(parse(r.answer_json).nothing), ...options });
          if (s.state === "ready" && parse(r.answer_json).nothing && !await isNew(db, r)) Object.assign(s, { state: "nothing", next_at: nowIso(now() + WEEK_MS) });
          await db.prepare(EXTEND_SQL.end).bind(r.request_id, run, s.state, s.state === "ready" ? null : s.next_at, s.state !== "nothing" && r.state === "nothing" ? nowIso(now()) : null, nowIso(now())).run();
        } catch (e) {
          console.error("ask: a search stopped", e?.name || "Error");
          await db.prepare(EXTEND_SQL.failed).bind(r.request_id, run, nowIso(now() + AFTER_ERROR_MS)).run();
        }
      }
      if (silent && clock() - started <= NEXT_MS) await findSilent(env, { now: now(), clock, ...options });
      return { looked };
    }, { now: now(), ...lease });
  } catch (e) {
    console.error("ask: the search tick failed", e?.name || "Error");
    return null;
  }
}
// Whether a place can be read that was not there when the last answer was "nothing". answer_json: ask-apply.js.
async function isNew(db, r) {
  const seen = parse(r.answer_json).seen ?? [];
  return ((await db.prepare(TESTED_SQL.rows).bind(r.request_id).all()).results || []).some((p) => p.result === "ok" && !seen.includes(p.n));
}
async function giveUp(db, r, now) {
  const { ok } = stateOf((await db.prepare(TESTED_SQL.rows).bind(r.request_id).all()).results || []);
  return ok ? { state: "ready" } : { state: "nothing", next_at: nowIso(now + WEEK_MS) };
}
