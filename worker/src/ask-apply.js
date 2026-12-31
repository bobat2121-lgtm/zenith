// What becomes of a pick (ask-pick.js): the tick asks the feed for the place, writes the source down and switches it on. ASK_EXTEND on
// only: off or soon, pickTick returns at once with no statement. A source that is on already goes on under every value
// (source-lists.js), and so do its words, its lines on the page and its buttons.
//
// One place, in this order, each step safe to do again, so a tick that ends half-way is gone over by the next one:
//   1. a place without dates is read once more; one whose addresses change on every read is not taken;
//   2. FEED.propose, paused, under the place's own number (request * 100 + n): the feed answers with the source's key;
//   3. added_sources (paused), source_holders and ask_words, or for a source the copy's own list has: request 0 as its holder,
//      with the words it was followed with, before this request's;
//   4. FEED.change resume. Only then is the source live, and the page says so ten minutes after the search began, always.
// The state of the request is compared at each write: one that was cancelled or undone meanwhile gets nothing, and what it had is
// released again.
//
// "wait" from the feed: the same number again after a minute, then every ten minutes for an hour, then hourly; after six hours of it the
// next place. A place the feed refuses, or one the analyst has muted: the next place at once. Six hours after the search began, a request
// that no session has answered gets the code's own pick. Words only add: a source leaves nothing out while one of its holders has none.
// Two places that lead to one source are one: the second adds its words (state same).
//
// The analyst's own taps come first (ask-source-change.js). What a session adds to a source the code had started, and a place that would
// stand in for a silent source, are given up once the analyst has decided about that source (givenUp). Asked before the feed is, and
// again just before the switch.
//
// A source that the analyst stopped (Stop following, or a mute) never starts again by itself: not for a request sent before the stop, not
// for one sent after it, not in place of a silent source and not as a second place. The stop holds for its whole website: no other place
// there is taken either, unless its own source, or another one on the website, is still followed (ask-website.js). The pick fails as
// muted: `key` is the place's own source, and `of` the stopped one, the same where that is stopped itself. Only a tap starts it
// (ask-source-change.js followStopped): the page of a request that follows nothing offers one. The stop is
// written down under STOP_KEY (source-lists.js), because added_sources says stopped also of a source that nobody holds any more, or that the feed gave up.
//
// answer_json: { id, at, by: "grader" | "zenith", auto?, asked?, reason, about: [names], nothing?, seen?,
//   picks: [{ n, words, state: "todo" | "live" | "same" | "failed" | "replaced", key, name, host, at, first?, tries?, next?, look?, read?, busy?, more?, added?, instead?, of?, again? }] }
// done_json: { links?, nothing_at?, offered?, answered?, given?: { key: [requests] }, silent?: { n, at, state: "looking" | "testing" | "found" | "none", why? } }
//   given: the holders that had no words and got this request's by Narrow. They lose them again with this request's hold (release).
import { nowIso } from "./lib.js";
import { copyId } from "./copy-guard.js";
import { extendMode, askOn, countsFrom } from "./ask-mode.js";
import { underLease } from "./minute-tick.js";
import { askRewind } from "./feed-pull.js";
import { getMeta } from "./ingest.js";
import { HOLD_KEY, markLeftOut, requeueDue } from "./added-upkeep.js";
import { mutedSources } from "./tuning.js";
import { STOP_KEY, isBuildListed, loadAdded } from "./source-lists.js";
import { stoppedOnWebsite } from "./ask-website.js";
import { BUSY_A_DAY, NUMBERS_MAX, WEEK_MS, countWords, findStep, readAgain, titleWords } from "./ask-find.js";
import { articleFor } from "./ask-extend.js";
import { decided, stopped, takesWords, tooWide } from "./ask-pick.js";
import { finishedAlerts } from "./ask-done.js";
import { parse } from "./ask.js";

export const PICK_TICK_LEASE = "tick_lease:ask_pick";
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
export const OWN_PICK_MS = 6 * HOUR;   // nobody has answered for this long: the code picks
export const SAY_AFTER_MS = 10 * MIN;
export const SILENT_MS = 3 * DAY;      // no good read for this long: another place is looked for
export const FEED_MS = 50_000;         // the feed itself gives its pool 45 seconds
const PER_TICK = 5, OWN_WORDS_MAX = 4;
const ADAPTERS = ["rss", "wp_json", "html", "edgar"], LANES = ["aux_public", "aux_fast", "program"];
const rowsOf = (r) => r?.results || [];
const list = (json) => { try { const l = JSON.parse(json ?? "null"); return Array.isArray(l) ? l : []; } catch { return []; } };
const todo = (p) => p.state === "todo";
const live = (p) => p.state === "live";
const eventStmt = (db, id, at, name, detail) => db.prepare("INSERT INTO ask_events (request_id, at, actor, event, detail_json) VALUES (?1, ?2, 'zenith', ?3, ?4)").bind(id, at, name, JSON.stringify(detail));
// Whether request ?1 still wants what is being done for it.
const WANTED = "EXISTS (SELECT 1 FROM ask_extend x JOIN ask_requests r ON r.id = x.request_id WHERE x.request_id = ?1 AND x.state IN ('applying','live') AND r.cancelled_at IS NULL)";

export const APPLY_SQL = Object.freeze({
  open: `SELECT x.request_id, x.state, x.answer_json, x.done_json, x.lease_until, x.next_at, x.made_at, r.created_at, r.pipeline, r.item_id, r.url, r.title, r.why, r.grade_why
     FROM ask_extend x JOIN ask_requests r ON r.id = x.request_id
    WHERE r.cancelled_at IS NULL AND r.read_state = 'ok' AND ((x.state IN ('applying','live') AND x.next_at <= ?1) OR (x.made_at <= ?2 AND (x.state = 'ready' OR (x.state = 'leased' AND x.lease_until <= ?1))))
    ORDER BY COALESCE(x.next_at, x.made_at), x.request_id LIMIT ${PER_TICK}`,
  own: `UPDATE ask_extend SET state = ?3, answer_json = ?4, next_at = ?5, lease_run = NULL, lease_until = NULL, tries = 0, say_after = COALESCE(?7, say_after),
    done_json = CASE WHEN ?3 = 'nothing' THEN json_set(COALESCE(done_json, '{}'), '$.nothing_at', ?7) ELSE done_json END WHERE request_id = ?1 AND state = ?2 AND lease_until IS ?6`,
  save: "UPDATE ask_extend SET state = ?4, answer_json = ?5, next_at = ?6, say_after = COALESCE(?7, say_after), done_json = COALESCE(json_patch(COALESCE(done_json, '{}'), ?8), done_json) WHERE request_id = ?1 AND state = ?2 AND answer_json = ?3", // ?8: what changes in it
  places: "SELECT n, source_json, result, posts_a_day, title_only, has_article, words_json, headlines_json FROM ask_tested WHERE request_id = ?1 ORDER BY n",
  // A source the copy did not have, or one it had stopped. One that is live stays as it is.
  source: `INSERT INTO added_sources (source_key, name, host, adapter, lane, about_json, entity, status_label, official, title_only, posts_a_day, state, tested_request, tested_n, added_at)
    SELECT ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, 'paused', ?1, ?13, ?14 WHERE ${WANTED}
    ON CONFLICT (source_key) DO UPDATE SET state = 'paused', stopped_at = NULL, first_n = NULL, tested_request = excluded.tested_request, tested_n = excluded.tested_n, title_only = excluded.title_only,
      posts_a_day = excluded.posts_a_day, about_json = excluded.about_json WHERE added_sources.state = 'stopped' AND NOT EXISTS (SELECT 1 FROM meta m WHERE m.key = '${STOP_KEY}' || added_sources.source_key)`,
  byReader: `SELECT s.source_key FROM added_sources s JOIN meta m ON m.key = '${STOP_KEY}' || s.source_key WHERE s.source_key IN (SELECT value FROM json_each(?1)) AND s.state = 'stopped'`,
  holder: `INSERT INTO source_holders (source_key, request_id) SELECT ?2, ?1 WHERE ${WANTED} ON CONFLICT (source_key, request_id) DO UPDATE SET released_at = NULL`,
  wordsOff: "UPDATE ask_words SET removed_at = ?3 WHERE source_key = ?2 AND request_id = ?1 AND removed_at IS NULL",
  words: `INSERT INTO ask_words (source_key, word, request_id) SELECT ?2, w.value, ?1 FROM json_each(?3) w WHERE ${WANTED} ON CONFLICT (source_key, word, request_id) DO UPDATE SET removed_at = NULL`,
  // The same for what a session adds: not once the analyst has decided.
  more: `INSERT INTO ask_words (source_key, word, request_id) SELECT ?2, w.value, ?1 FROM json_each(?3) w WHERE EXISTS (SELECT 1 FROM ask_extend y WHERE y.request_id = ?1 AND y.state = 'live' AND NOT ${decided("y")})
    ON CONFLICT (source_key, word, request_id) DO UPDATE SET removed_at = NULL`,
  decided: `SELECT 1 AS x FROM ask_extend x WHERE x.request_id = ?1 AND ${decided("x")}`,
  stopped: `SELECT COUNT(*) AS n FROM json_each(?1) k WHERE ${stopped("k.value")}`,
  zero: "INSERT INTO source_holders (source_key, request_id) VALUES (?1, 0) ON CONFLICT (source_key, request_id) DO NOTHING",
  zeroWords: "INSERT INTO ask_words (source_key, word, request_id) SELECT ?1, w.value, 0 FROM json_each(?2) w WHERE true ON CONFLICT (source_key, word, request_id) DO NOTHING",
  on: "UPDATE added_sources SET state = 'live', live_at = ?2, stopped_at = NULL WHERE source_key = ?1 AND state = 'paused' AND EXISTS (SELECT 1 FROM source_holders h WHERE h.source_key = ?1 AND h.released_at IS NULL)",
  // Holders whose request is over: its search was ended, stopped by a low grade, or started again for another article.
  over: `SELECT DISTINCT h.request_id FROM source_holders h JOIN ask_extend x ON x.request_id = h.request_id JOIN ask_requests r ON r.id = h.request_id
    WHERE h.released_at IS NULL AND (x.state NOT IN ('applying','live') OR r.cancelled_at IS NOT NULL) LIMIT 20`,
  ownWord: "SELECT 1 AS x FROM ask_words WHERE source_key = ?1 AND request_id = ?2 AND removed_at IS NULL LIMIT 1",
  held: "SELECT DISTINCT source_key FROM source_holders WHERE request_id = ?1",
  // What only served the choice goes once a request's source is on; the chosen place keeps its addresses for the source's first day, and
  // a place without dates keeps them for the read before it is switched on, should it be picked later (ask-find.js readAgain).
  postsGo: "UPDATE ask_tested SET items_json = NULL WHERE request_id = ?1 AND items_json IS NOT NULL",
  addressesGo: "UPDATE ask_tested SET addresses_json = NULL WHERE request_id = ?1 AND addresses_json IS NOT NULL AND NOT (result = 'ok' AND posts_a_day IS NULL) AND n NOT IN (SELECT value FROM json_each(?2))",
});

// --- The feed ---------------------------------------------------------------------------------------------------------------
// One call's answer, or null: no answer, no feed, or a feed that takes other copies only.
export async function callFeed(env, name, args, ms = FEED_MS) {
  let timer;
  try {
    const late = new Promise((resolve) => { timer = setTimeout(() => resolve(null), ms); });
    const a = await Promise.race([env.FEED[name]({ token: env.FEED_TOKEN, ...args }), late]);
    return typeof a?.result === "string" ? a : null;
  } catch { return null; } finally { clearTimeout(timer); }
}

// --- Words that Narrow gave to others -------------------------------------------------------------------------------------------
const givenAt = (key) => `$.given."${key}"`;
const GIVEN = "SELECT k.key AS source_key, h.value AS request_id FROM ask_extend x, json_each(x.done_json, '$.given') k, json_each(k.value) h WHERE x.request_id = ?1 AND k.key IN (SELECT value FROM json_each(?2))";
// Request id takes them back: they go, what they had left out is looked at again, and nothing is written down as given any more.
export const takeGiven = (db, id, at, keys) => [
  markLeftOut(db, GIVEN, [id, keys]),
  db.prepare(`UPDATE ask_words SET removed_at = ?3 WHERE removed_at IS NULL AND (source_key, request_id) IN (${GIVEN})`).bind(id, keys, at),
  ...JSON.parse(keys).map((key) => db.prepare("UPDATE ask_extend SET done_json = json_remove(done_json, ?2) WHERE request_id = ?1 AND done_json IS NOT NULL").bind(id, givenAt(key))),
];
// Written down: these holders have request id's words. After takeGiven in the same batch.
export const giveWords = (db, id, key, holders) => (!holders.length ? [] : [db.prepare("UPDATE ask_extend SET done_json = json_set(json_set(COALESCE(done_json, '{}'), '$.given', json(COALESCE(json_extract(done_json, '$.given'), '{}'))), ?2, json(?3)) WHERE request_id = ?1").bind(id, givenAt(key), JSON.stringify(holders))]);
// Holder id has words of its own from now on, or none: nobody else's step takes them.
export const notGiven = (db, id, key) => db.prepare(`UPDATE ask_extend SET done_json = json_set(done_json, ?2, json((SELECT json_group_array(h.value) FROM json_each(ask_extend.done_json, ?2) h WHERE h.value != ?1)))
  WHERE EXISTS (SELECT 1 FROM json_each(ask_extend.done_json, ?2) h WHERE h.value = ?1)`).bind(id, givenAt(key));

// --- Letting go ---------------------------------------------------------------------------------------------------------------
// The statements that take back what a request holds, for the batch of the step that ends it: its words, the same words where its Narrow
// had given them to a holder without any (what they left out comes back then), its hold, and every source that nobody else holds. One of
// the copy's own list stays: no request ever ends that. only: one source of the request.
export async function release(env, requestId, at, only = null) {
  const db = env.DB, held = only ? [only] : rowsOf(await db.prepare(APPLY_SQL.held).bind(requestId).all()).map((r) => r.source_key), keys = JSON.stringify(held);
  const mine = JSON.stringify(held.filter((k) => !isBuildListed(k)));
  return { keys: held, stmts: !held.length ? [] : [
    db.prepare("UPDATE source_holders SET released_at = ?2 WHERE request_id = ?1 AND released_at IS NULL AND source_key IN (SELECT value FROM json_each(?3))").bind(requestId, at, keys),
    db.prepare("UPDATE ask_words SET removed_at = ?2 WHERE request_id = ?1 AND removed_at IS NULL AND source_key IN (SELECT value FROM json_each(?3))").bind(requestId, at, keys),
    ...takeGiven(db, requestId, at, keys),
    ...held.map((key) => notGiven(db, requestId, key)),
    db.prepare(`UPDATE added_sources SET state = 'stopped', stopped_at = ?1 WHERE state != 'stopped' AND source_key IN (SELECT value FROM json_each(?2))
      AND NOT EXISTS (SELECT 1 FROM source_holders h WHERE h.source_key = added_sources.source_key AND h.released_at IS NULL)`).bind(at, mine),
  ] };
}
// After that batch: the feed stops what was stopped here. A call that is lost is made up for by added-upkeep.js compareWithFeed.
export async function stopInFeed(env, keys) {
  for (const { source_key } of keys.length ? rowsOf(await env.DB.prepare("SELECT source_key FROM added_sources WHERE state = 'stopped' AND source_key IN (SELECT value FROM json_each(?1))").bind(JSON.stringify(keys)).all()) : []) {
    if (!isBuildListed(source_key)) await callFeed(env, "change", { source_key, do: "remove" }, 10_000);
  }
}
async function releaseOver(env, now) {
  for (const { request_id: id } of rowsOf(await env.DB.prepare(APPLY_SQL.over).all())) {
    const { keys, stmts } = await release(env, id, nowIso(now));
    if (stmts.length) await env.DB.batch(stmts);
    await stopInFeed(env, keys);
  }
}

// --- Choosing without Claude --------------------------------------------------------------------------------------------------
const wordsOfRow = (row) => list(row.words_json).filter((w) => typeof w?.word === "string");
// The next place in the finder's order: first one the sent article stands on, then one with a post its words catch, or one that is
// followed whole. null: none that has news like the article.
export function chooseNext(rows, taken = []) {
  const left = rows.filter((r) => r.result === "ok" && !taken.includes(r.n));
  return left.find((r) => r.has_article) ?? left.find((r) => !takesWords(JSON.parse(r.source_json)) || wordsOfRow(r).some((w) => w.posts > 0)) ?? null;
}
// The words a place is followed with, or null for all of it. asked: Claude's, checked. A place that gives headlines only is taken
// whole unless it is busy, because a word deep in a text would be missed there.
export function wordsNow(row, asked, { busy = false, title = "", text = "" } = {}) {
  const place = JSON.parse(row.source_json), a_day = busy || Number(row.posts_a_day) > BUSY_A_DAY;
  if (!takesWords(place)) return null;
  if (asked?.length) return asked;
  if (row.title_only && !a_day) return null;
  const heads = list(row.headlines_json), counted = wordsOfRow(row), half = Math.max(1, heads.length / 2);
  if (counted.length) {
    const some = counted.filter((w) => w.posts > 0 && w.posts <= half), none = counted.filter((w) => w.posts === 0);
    const best = [...some, ...(some.length < 2 ? none : [])].slice(0, OWN_WORDS_MAX);
    return (best.length ? best : counted.slice(-1)).map((w) => w.word);
  }
  if (!a_day) return null;
  const best = countWords(titleWords(title, text).slice(0, 20), heads.map((h) => ({ title: h.title, text: "" }))).slice(0, OWN_WORDS_MAX).map((w) => w.word);
  return best.length ? best : null;
}

// --- One place ------------------------------------------------------------------------------------------------------------------
const waitMs = (tries) => (tries < 1 ? MIN : tries < 7 ? 10 * MIN : HOUR);
// The feed has not said yet. firm: it answered "wait", so the six hours run. A feed that cannot be reached is not the place's fault: the
// six hours begin again after it.
function later(p, firm, now) {
  if (firm) p.first ??= nowIso(now); else delete p.first;
  if (firm && now - Date.parse(p.first) >= OWN_PICK_MS) return failed(p, "wait");
  p.next = nowIso(now + waitMs(p.tries ?? 0));
  p.tries = (p.tries ?? 0) + 1;
  p.why = "wait";
}
const failed = (p, why) => { p.state = "failed"; p.why = String(why).slice(0, 40); delete p.next; delete p.look; delete p.again; };
// While the copy goes back to an older version nothing is switched on (scripts/copy/added.mjs).
export const onHold = async (env, now) => Boolean(copyId(env)) && await getMeta(env.DB, HOLD_KEY) > nowIso(now);
// Whether the analyst has stopped a source and not started it again. loadAdded first. One of the copy's own list is stopped by its mute alone.
export const stoppedByReader = async (db, key) => (await stoppedOf(db, [key])).has(key);
// Of these sources, a Set of those.
export async function stoppedOf(db, keys) {
  const muted = await mutedSources(db), added = keys.filter((k) => !muted.has(k) && !isBuildListed(k));
  const off = added.length ? (await db.prepare(APPLY_SQL.byReader).bind(JSON.stringify(added)).all()).results || [] : [];
  return new Set([...keys.filter((k) => muted.has(k)), ...off.map((r) => r.source_key)]);
}
// The places of this request that led to a source, for stoppedOnWebsite: they may not be stored yet.
const ledTo = (picks, rows) => picks.filter((p) => p.key).map((p) => { const row = rows.find((r) => r.n === p.n); return { key: p.key, endpoint: row ? JSON.parse(row.source_json).source.endpoint : null }; });
// The feed gives up what it was asked for in vain, unless the source is the list's or goes on for a request.
async function giveBack(env, key) {
  if (isBuildListed(key) || await env.DB.prepare("SELECT 1 AS x FROM source_holders h LEFT JOIN added_sources s ON s.source_key = h.source_key WHERE h.source_key = ?1 AND h.released_at IS NULL AND COALESCE(s.state, '') != 'stopped'").bind(key).first()) return;
  await callFeed(env, "change", { source_key: key, do: "remove" }, 10_000);
}
// Whether the analyst has decided meanwhile, so that this pick is not wanted any more.
async function givenUp(db, x, p) {
  if (p.added && await db.prepare(APPLY_SQL.decided).bind(x.request_id).first()) return true;
  const on = x.plan.picks.filter((o) => live(o) && (!p.instead || o.n === p.instead));
  if (!on.length) return Boolean(p.instead);
  return Number((await db.prepare(APPLY_SQL.stopped).bind(JSON.stringify(on.map((o) => o.key))).first()).n) === on.length;
}

// Takes one pick as far as it goes now. p is changed in place. -> statements for the batch that saves it.
async function applyPick(env, x, p, rows, article, now) {
  const db = env.DB, id = x.request_id, at = nowIso(now), row = rows.find((r) => r.n === p.n);
  if (!row || row.result !== "ok" || p.n > NUMBERS_MAX) return failed(p, "not_read"), [];
  const place = JSON.parse(row.source_json), { source } = place;
  if (!ADAPTERS.includes(source.adapter) || !LANES.includes(source.lane)) return failed(p, "unsupported"), [];
  if (await givenUp(db, x, p)) return failed(p, "stopped"), [];
  Object.assign(p, { name: source.name, host: place.host ?? null });
  await loadAdded(env);
  if (row.posts_a_day === null && !p.read) {
    const again = await readAgain(env, id, p.n, { now, look: p.look ?? null });
    if (again.look) p.look = again.look;
    if (again.wait) return later(p, again.wait === "wait", now), [];
    if (!again.ok) return failed(p, again.reason), [];
    Object.assign(p, { read: 1, busy: again.busy ? 1 : 0 });
  }
  const said = await callFeed(env, "propose", { request_id: id * 100 + p.n, source, paused: true, start_at: countsFrom(x) });
  if (said?.result === "refused") return failed(p, said.reason ?? "refused"), [];
  if (said?.result !== "available" || typeof said.source_key !== "string") return later(p, said?.result === "wait", now), [];
  const key = said.source_key;

  const twin = x.plan.picks.find((o) => o !== p && o.key === key && (live(o) || todo(o)));
  // The place's own source first, then its website: that one is not asked about for a place the analyst has just started by a tap, or a
  // source of this request already. The feed may have the source again by now, from the proposal or a switch that was under way.
  const isStopped = async () => {
    const of = await stoppedByReader(db, key) ? key : p.again || twin ? null : await stoppedOnWebsite(env, source.endpoint, { id, key, picks: ledTo(x.plan.picks, rows) });
    if (!of) return false;
    await giveBack(env, key);
    failed(p, "muted");
    return Boolean(Object.assign(p, { key, of }));
  };
  if (await isStopped()) return [];
  const words = p.whole ? null : wordsNow(row, p.busy && p.words && !p.instead && tooWide(row, p.words) ? null : p.words, { busy: Boolean(p.busy), title: article.title, text: article.text });
  if (twin) {
    if (p.instead) return failed(p, "same"), []; // no other way in
    if (todo(twin)) return Object.assign(p, { next: twin.next ?? nowIso(now + MIN) }), []; // first come, first on
    return sameSource(env, x, p, key, words, now);
  }
  const listed = isBuildListed(key);
  const had = listed || Boolean(await db.prepare("SELECT 1 AS x FROM added_sources WHERE source_key = ?1").bind(key).first());
  if (listed && !await db.prepare("SELECT 1 AS x FROM source_holders WHERE source_key = ?1 AND request_id = 0").bind(key).first()) {
    // The copy followed it before: what it was followed for stays, as request 0's. The feed answers with the old words also when it
    // is asked again, so nothing is lost between its answer and this batch.
    const whole = await callFeed(env, "change", { source_key: key, do: "take_everything" });
    if (whole?.result === "refused") return failed(p, whole.reason ?? "refused"), [];
    if (whole?.result !== "changed") return later(p, whole?.result === "wait", now), [];
    const old = whole.before?.words ?? [];
    await db.batch([db.prepare(APPLY_SQL.zero).bind(key), ...(old.length ? [db.prepare(APPLY_SQL.zeroWords).bind(key, JSON.stringify(old)), askRewind(db, key)] : [])]);
  }
  const wrote = await db.batch([
    db.prepare(APPLY_SQL.holder).bind(id, key),
    db.prepare(APPLY_SQL.wordsOff).bind(id, key, at),
    ...(words ? [db.prepare(APPLY_SQL.words).bind(id, key, JSON.stringify(words))] : []),
    ...(listed ? [] : [db.prepare(APPLY_SQL.source).bind(id, key, source.name, place.host ?? null, source.adapter, source.lane, JSON.stringify(x.plan.about ?? []), source.entity, place.status_label, Number(place.official) === 1 ? 1 : 0,
      row.title_only ? 1 : 0, p.busy ? BUSY_A_DAY + 1 : row.posts_a_day, p.n, at)]),
    ...(had ? [markLeftOut(db, "SELECT ?1 AS source_key", [key])] : []), // what the other holders' words left out and these catch comes back
  ]);
  if (!wrote[0].meta.changes) { // ended meanwhile: the feed has it paused, and gives it up again unless someone else holds it
    await giveBack(env, key);
    return failed(p, "ended"), [];
  }
  p.key = key;
  if (await givenUp(db, x, p)) return failed(p, "stopped"), [];
  if (await isStopped()) return [];
  if (await onHold(env, now)) return later(p, false, now), [];
  const go = await callFeed(env, "change", { source_key: key, do: "resume" });
  if (go?.result === "refused") return failed(p, go.reason ?? "refused"), [];
  if (go?.result !== "changed") return later(p, go?.result === "wait", now), [];
  await db.prepare(APPLY_SQL.on).bind(key, at).run();
  if (await isStopped()) return []; // while the feed was asked
  Object.assign(p, { state: "live", at });
  for (const k of ["next", "why", "first", "tries", "words", "whole", "busy", "read", "look", "added", "again"]) delete p[k];
  const out = [eventStmt(db, id, at, "source_on", { n: p.n, ...(x.plan.auto ? { auto: true } : {}) }), ...(words ? [eventStmt(db, id, at, "words_on", { n: p.n, words: words.length })] : [])];
  // It stands in for one that stopped answering, and has its words: that one goes.
  const old = p.instead ? x.plan.picks.find((o) => o.n === p.instead && live(o)) : null;
  if (old && old.key !== key) {
    const { keys, stmts } = await release(env, id, at, old.key);
    await db.batch(stmts);
    await stopInFeed(env, keys);
    old.state = "replaced";
  }
  if (had) await requeueDue(env, { now, key });
  return out;
}

// A second place that leads to a source this request follows already: its words come beside the first one's, or all of it.
async function sameSource(env, x, p, key, words, now) {
  const db = env.DB, id = x.request_id, whole = !await db.prepare(APPLY_SQL.ownWord).bind(key, id).first();
  Object.assign(p, { key, state: "same" });
  for (const k of ["next", "why", "first", "tries", "words", "busy", "read", "look", "added", "again"]) delete p[k];
  if (whole || await db.prepare(APPLY_SQL.decided).bind(id).first()) return []; // or the analyst has chosen its words meanwhile
  await db.batch([words ? db.prepare(APPLY_SQL.words).bind(id, key, JSON.stringify(words)) : db.prepare(APPLY_SQL.wordsOff).bind(id, key, nowIso(now)), markLeftOut(db, "SELECT ?1 AS source_key", [key])]);
  await requeueDue(env, { now, key });
  return [eventStmt(db, id, nowIso(now), words ? "words_on" : "words_off", { n: p.n, ...(words ? { words: words.length, more: true } : {}) })];
}

// More words for a source that the code had started with its own. One that is taken whole stays whole.
async function addWords(env, x, p, now) {
  const words = p.more, db = env.DB;
  delete p.more;
  if (!await db.prepare(APPLY_SQL.ownWord).bind(p.key, x.request_id).first()) return [];
  const [put] = await db.batch([db.prepare(APPLY_SQL.more).bind(x.request_id, p.key, JSON.stringify(words)), markLeftOut(db, "SELECT ?1 AS source_key", [p.key])]);
  await requeueDue(env, { now, key: p.key });
  return !put.meta.changes ? [] : [eventStmt(db, x.request_id, nowIso(now), "words_on", { n: p.n, words: words.length, more: true })];
}

// --- One request ------------------------------------------------------------------------------------------------------------------
async function applyOne(env, x, now) {
  const db = env.DB, at = nowIso(now), id = x.request_id, rows = rowsOf(await db.prepare(APPLY_SQL.places).bind(id).all());
  if (x.state === "ready" || x.state === "leased") {
    // Nobody has answered for six hours.
    const row = chooseNext(rows), plan = { id: crypto.randomUUID(), at, by: "zenith", auto: 1, picks: row ? [{ n: row.n, words: null, state: "todo" }] : [], ...(row ? {} : { nothing: "nothing_similar", seen: rows.filter((r) => r.result === "ok").map((r) => r.n) }) };
    const own = await db.prepare(APPLY_SQL.own).bind(id, x.state, row ? "applying" : "nothing", JSON.stringify(plan), row ? at : nowIso(now + WEEK_MS), x.lease_until, row ? null : at).run();
    if (!own.meta.changes) return;
    await eventStmt(db, id, at, "picked", row ? { places: [row.n], auto: true } : { nothing: "nothing_similar", auto: true }).run();
    if (!row) return;
    Object.assign(x, { state: "applying", answer_json: JSON.stringify(plan) });
  }
  x.plan = parse(x.answer_json);
  const picks = Array.isArray(x.plan.picks) ? x.plan.picks : (x.plan.picks = []), article = await articleFor(env, x), stmts = [];
  for (const p of picks) {
    if (live(p) && p.more) stmts.push(...await addWords(env, x, p, now));
    if (!todo(p) || (p.next && p.next > at)) continue;
    stmts.push(...await applyPick(env, x, p, rows, article, now));
    if (p.state !== "failed") continue;
    stmts.push(eventStmt(db, id, at, "refused", { n: p.n, reason: p.why }));
    // It was written down and never switched on.
    if (p.key && !picks.some((o) => o !== p && o.key === p.key && (live(o) || todo(o)))) {
      const { keys, stmts: gone } = await release(env, id, at, p.key);
      await db.batch(gone);
      await stopInFeed(env, keys);
    }
  }
  // Given up for now, not for good: the weekly look may take them again (ask-extend.js isNew).
  const mayAnswer = new Set(picks.filter((p) => p.state === "failed" && ["wait", "changes"].includes(p.why)).map((p) => p.n));
  let state = picks.some(live) ? "live" : "applying", next = picks.filter(todo).map((p) => p.next ?? at).sort()[0] ?? null, done = null;
  if (!next) {
    // A place that stood in for a silent one and failed: the next of them. Else, with nothing on, the next place by itself.
    // One the analyst has stopped meanwhile is not looked for any more.
    const last = picks.at(-1), row = !picks.some(live) || (last?.state === "failed" && last.instead && last.why !== "stopped") ? chooseNext(rows, picks.map((p) => p.n)) : null;
    if (row) { picks.push({ n: row.n, words: last?.instead ? last.words : null, state: "todo", ...(last?.instead ? { instead: last.instead, ...(last.whole ? { whole: 1 } : {}) } : {}) }); next = at; }
    else if (last?.state === "failed" && last.instead) done = JSON.stringify({ silent: last.why === "stopped" ? null : { n: last.instead, at, state: "none", ...(picks.some((p) => p.instead === last.instead && p.why === "muted") ? { why: "muted" } : {}) } });
    if (!row && state === "applying") { state = "nothing"; next = nowIso(now + WEEK_MS); Object.assign(x.plan, { nothing: picks.some((p) => p.why === "muted") ? "muted" : "cannot_follow", seen: rows.filter((r) => r.result === "ok" && !mayAnswer.has(r.n)).map((r) => r.n) }); done = JSON.stringify({ nothing_at: at }); }
  }
  const on = state === "live" ? nowIso(Math.max(Date.parse(x.made_at) + SAY_AFTER_MS, now)) : state === "nothing" ? at : null;
  const saved = await db.batch([
    db.prepare(APPLY_SQL.save).bind(id, x.state, x.answer_json, state, JSON.stringify(x.plan), next, x.state === state ? null : on, done),
    ...stmts,
    ...(state === "live" && !next ? [db.prepare(APPLY_SQL.postsGo).bind(id), db.prepare(APPLY_SQL.addressesGo).bind(id, JSON.stringify(picks.filter(live).map((p) => p.n)))] : []),
  ]);
  if (saved[0].meta.changes) return;
  // Cancelled or undone meanwhile: nothing of it stays. An answer that came meanwhile is applied by the next tick.
  await releaseOver(env, now);
  await stopInFeed(env, picks.map((p) => p.key).filter(Boolean));
}

// --- A source that stopped answering ----------------------------------------------------------------------------------------------------
// The last good read of each source, as the copy's mirror has it; null while the mirror itself is old.
export async function lastReads(env, keys, now) {
  if (!keys.length || !env.NEWS) return new Map();
  const [reads, meta] = await env.NEWS.batch([env.NEWS.prepare("SELECT key, last_ok FROM source_state WHERE key IN (SELECT value FROM json_each(?1))").bind(JSON.stringify(keys)),
    env.NEWS.prepare("SELECT key, value FROM mirror_meta WHERE key IN ('feed_last_ok_at', 'feed_hold_since')")]);
  const m = new Map(rowsOf(meta).map((r) => [r.key, r.value]));
  if (m.has("feed_hold_since") || !(Date.parse(m.get("feed_last_ok_at") ?? "") > now - HOUR)) return null;
  return new Map(rowsOf(reads).map((r) => [r.key, r.last_ok]));
}
const SILENT_AT = "ask_silent_at";
// Once an hour: a source of a live request without a good read for three days has another place looked for. findSilent does the
// looking, because it reads pages.
async function noteSilent(env, now) {
  const db = env.DB;
  if (await getMeta(db, SILENT_AT) > nowIso(now - HOUR)) return;
  await db.prepare("INSERT INTO meta (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(SILENT_AT, nowIso(now)).run();
  const all = rowsOf(await db.prepare("SELECT x.request_id, x.answer_json, x.done_json FROM ask_extend x JOIN ask_requests r ON r.id = x.request_id WHERE x.state = 'live' AND x.next_at IS NULL AND r.cancelled_at IS NULL").all())
    .map((x) => ({ ...x, picks: (parse(x.answer_json).picks ?? []).filter(live) }));
  const state = new Map(rowsOf(await db.prepare("SELECT source_key, state, live_at FROM added_sources").all()).map((r) => [r.source_key, r]));
  const muted = await mutedSources(db), reads = await lastReads(env, [...new Set(all.flatMap((x) => x.picks.map((p) => p.key)))], now);
  if (!reads) return;
  for (const x of all) {
    const was = parse(x.done_json).silent ?? null;
    const silent = x.picks.find((p) => { const s = state.get(p.key); return s?.state === "live" && !isBuildListed(p.key) && !muted.has(p.key) && now - Math.max(Date.parse(reads.get(p.key) ?? 0) || 0, Date.parse(s.live_at ?? p.at) || 0) >= SILENT_MS; });
    if (!silent && !was) continue;
    if (silent && was && (was.state !== "none" || now - Date.parse(was.at) < WEEK_MS)) continue;
    await db.prepare("UPDATE ask_extend SET done_json = CASE WHEN ?2 IS NULL THEN json_remove(done_json, '$.silent') ELSE json_set(COALESCE(done_json, '{}'), '$.silent', json(?2)) END WHERE request_id = ?1 AND state = 'live'")
      .bind(x.request_id, silent ? JSON.stringify({ n: silent.n, at: nowIso(now), state: "looking" }) : null).run();
  }
}
// The search for another place, a step a tick (ask-extend.js findTick calls it, last of all). The new place takes over the words.
export async function findSilent(env, { now = Date.now(), ...options } = {}) {
  const db = env.DB;
  const x = await db.prepare(`SELECT x.request_id, x.state, x.answer_json, x.done_json, r.pipeline, r.item_id, r.url, r.title, r.why, r.grade_why FROM ask_extend x JOIN ask_requests r ON r.id = x.request_id
    WHERE x.state = 'live' AND x.next_at IS NULL AND r.cancelled_at IS NULL AND json_extract(x.done_json, '$.silent.state') IN ('looking','testing') ORDER BY json_extract(x.done_json, '$.silent.at') LIMIT 1`).first();
  if (!x) return false;
  const done = parse(x.done_json), plan = parse(x.answer_json), old = plan.picks.find((p) => p.n === done.silent.n && live(p)), at = nowIso(now);
  const s = old ? await findStep(env, x.request_id, await articleFor(env, x), { now, again: done.silent.state === "looking", ...options }) : { state: "nothing" };
  // The analyst may have stopped it, also while the places were read.
  if (old && Number((await db.prepare(APPLY_SQL.stopped).bind(JSON.stringify([old.key])).first()).n)) {
    await db.prepare("UPDATE ask_extend SET done_json = json_remove(done_json, '$.silent') WHERE request_id = ?1").bind(x.request_id).run();
    return true;
  }
  let next = null;
  done.silent.state = "testing";
  if (s.state !== "finding") {
    const rows = rowsOf(await db.prepare(APPLY_SQL.places).bind(x.request_id).all()), row = old ? chooseNext(rows, plan.picks.map((p) => p.n)) : null;
    if (row) {
      const words = rowsOf(await db.prepare("SELECT word FROM ask_words WHERE source_key = ?1 AND request_id = ?2 AND removed_at IS NULL ORDER BY rowid").bind(old.key, x.request_id).all()).map((w) => w.word);
      const from = rows.find((r) => r.n === old.n), whole = !words.length && from && !from.title_only && takesWords(JSON.parse(from.source_json));
      plan.picks.push({ n: row.n, words: words.length ? words : null, ...(whole ? { whole: 1 } : {}), state: "todo", instead: old.n });
      Object.assign(done.silent, { state: "found", at });
      next = at;
    } else if (s.state !== "waiting") Object.assign(done.silent, { state: "none", at });
  }
  await db.prepare(APPLY_SQL.save).bind(x.request_id, "live", x.answer_json, "live", JSON.stringify(plan), next, null, JSON.stringify({ silent: done.silent })).run();
  return true;
}

// --- The tick ---------------------------------------------------------------------------------------------------------------------------
// The addresses of a chosen place serve its first day only (added-upkeep.js undatedBack).
async function oldAddresses(env, now) {
  const db = env.DB, kept = rowsOf(await db.prepare(`SELECT t.request_id, t.n, s.source_key FROM ask_tested t JOIN added_sources s ON s.tested_request = t.request_id AND s.tested_n = t.n
    WHERE t.addresses_json IS NOT NULL AND s.first_n IS NOT NULL AND s.live_at <= ?1`).bind(nowIso(now - DAY)).all());
  if (!kept.length) return;
  const polls = new Map(rowsOf(await env.NEWS.prepare("SELECT source_key, first_poll_at FROM mirror_sources WHERE source_key IN (SELECT value FROM json_each(?1))").bind(JSON.stringify(kept.map((r) => r.source_key))).all()).map((r) => [r.source_key, r.first_poll_at]));
  for (const r of kept) if (Date.parse(polls.get(r.source_key) ?? "") <= now - DAY) await db.prepare("UPDATE ask_tested SET addresses_json = NULL WHERE request_id = ?1 AND n = ?2").bind(r.request_id, r.n).run();
}

// deps: { now(), pushReady() }. -> null while ASK or ASK_EXTEND is not on; { applied } or { skipped: "lease" }. Never throws.
export async function pickTick(env, { now: clock = Date.now, pushReady = null } = {}) {
  if (!askOn(env) || extendMode(env) !== "on") return null;
  const now = clock();
  try {
    return await underLease(env.DB, PICK_TICK_LEASE, async () => {
      const db = env.DB;
      let applied = 0;
      const due = await onHold(env, now) ? [] : rowsOf(await db.prepare(APPLY_SQL.open).bind(nowIso(now), nowIso(now - OWN_PICK_MS)).all());
      for (const x of due) {
        try { await applyOne(env, x, now); applied++; } catch (e) {
          console.error("ask: a pick was not applied", e?.name || "Error");
          await db.prepare("UPDATE ask_extend SET next_at = ?2 WHERE request_id = ?1 AND state IN ('applying','live')").bind(x.request_id, nowIso(now + 10 * MIN)).run();
        }
      }
      for (const step of [releaseOver, noteSilent, oldAddresses, (e, t) => finishedAlerts(e, t, pushReady)]) {
        try { await step(env, now); } catch (e) { console.error("ask: a step after the picks failed", e?.name || "Error"); }
      }
      return { applied };
    }, { now });
  } catch (e) {
    console.error("ask: the pick tick failed", e?.name || "Error");
    return null;
  }
}
