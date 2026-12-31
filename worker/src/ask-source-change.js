// What an analyst changes about a source that a request found (POST /p/api/ask/change, ask-change.js DO): { request_id, do, place?, word? }.
// place: which of the request's sources, by its number, never by its key; with one source it may be left out.
//   undo              takes back what the request brought: its source, words, grade and rule. Cards already graded stay
//   narrow            only the ticked and typed words (word, a list). The one step that may narrow a source that was followed whole:
//                     every other holder that follows it without words gets the same ones, for as long as this request holds
//                     the source: Undo and Take everything take them back from it too (ask-apply.js takeGiven)
//   take_everything   without this request's words
//   stop_source, resume_source   for all of the analyst's requests; the requests keep their grades and rules. Nothing but resume_source
//                     starts it again. A request that follows nothing because its place is a stopped one has that button too: the
//                     next tick goes on with that place (ask-apply.js). The stop of its own source is lifted, and no other's
//   keep_source       the answer Keep to the question after 14 days (ask-follow.js)
//   keep_rule, rule_off   a suggested rule starts, or goes
// They work whatever ASK_EXTEND says, because a source that is on goes on under every value. One article has one search, so a request
// changes the source also when another request about the same article found it. Handlers as in ask-change.js: (ctx, r, body).
import { nowIso } from "./lib.js";
import { byId, original, parse, refuse, squash } from "./ask.js";
import { extendMode } from "./ask-mode.js";
import { gradeInForce, postsGo, ruleDirection, rulesEnd, rulesFollow, searchOf, unfile } from "./ask-article.js";
import { APPLY_SQL, callFeed, giveWords, notGiven, onHold, release, stopInFeed, stoppedByReader, takeGiven } from "./ask-apply.js";
import { takesWords } from "./ask-pick.js";
import { markLeftOut, requeueDue } from "./added-upkeep.js";
import { STOP_KEY, isBuildListed, loadAdded } from "./source-lists.js";
import { mutedSources, postSourcePrefs, prefLock } from "./tuning.js";
import { formOf } from "./terms.js";

const same = { changed: false }, done = { changed: true };
export const NARROW_MAX = 20, NARROW_CHARS = 60;
const LATER = () => refuse("that could not be done just now. Try again in a few minutes", 503);
const event = (ctx, id, name, detail) => ctx.env.DB.prepare("INSERT INTO ask_events (request_id, at, actor, event, detail_json) VALUES (?1, ?2, ?3, ?4, ?5)").bind(id, nowIso(ctx.now), ctx.actor, name, JSON.stringify(detail));
const articleOf = (r) => (r.item_id && r.pipeline ? { pipeline: r.pipeline, item_id: r.item_id } : null);
// The analyst has decided about the source: the question after 14 days is answered, and no session adds anything to it any more
// (ask-pick.js decided).
const answered = (ctx, id) => ctx.env.DB.prepare("UPDATE ask_extend SET done_json = json_set(COALESCE(done_json, '{}'), '$.answered', ?2) WHERE request_id = ?1").bind(id, nowIso(ctx.now));

// The source a step is about: { id: the request that holds it, n, key, listed }, or a refusal.
async function sourceOf(ctx, r, body) {
  const db = ctx.env.DB, a = articleOf(r), s = a && await searchOf(db, a);
  if (s?.state !== "live") return refuse("this request follows no source", 409);
  const picks = (parse((await db.prepare("SELECT answer_json FROM ask_extend WHERE request_id = ?1").bind(s.request_id).first())?.answer_json).picks ?? []).filter((p) => p.state === "live");
  const n = body.place === undefined || body.place === "" ? null : Number(body.place), pick = n === null ? (picks.length === 1 ? picks[0] : null) : picks.find((p) => p.n === n);
  if (!pick) return refuse("this request has no such source", 409);
  await loadAdded(ctx.env);
  return { id: s.request_id, n: pick.n, key: pick.key, listed: isBuildListed(pick.key) };
}

const zenithsGrade = async (db, a) => { const row = await byId(db, a.pipeline, a.item_id); return row ? (await original(db, row)).score ?? null : null; };
// What the page says of the sources that go on after an undo: {} when none does. by: the copy's own list, or another request.
async function staying(db, id, keys) {
  const stay = [];
  for (const key of keys) {
    if (isBuildListed(key)) { if (!(await mutedSources(db)).has(key)) stay.push("list"); }
    else if (await db.prepare("SELECT 1 AS x FROM source_holders h JOIN added_sources s ON s.source_key = h.source_key WHERE h.source_key = ?1 AND h.request_id != ?2 AND h.released_at IS NULL AND s.state = 'live'").bind(key, id).first()) stay.push("request");
  }
  return stay.length ? { stays: stay.length === keys.length ? "all" : "some", by: stay.includes("request") ? "request" : "list" } : {};
}

async function undo(ctx, r) {
  const { env } = ctx, db = env.DB, at = nowIso(ctx.now), a = articleOf(r);
  if (r.cancelled_at) return same;
  const s = a && await searchOf(db, a);
  if (s?.state !== "live") return refuse("this request brings no stories yet, so it can be cancelled", 409);
  await loadAdded(env);
  const { keys, stmts } = await release(env, s.request_id, at), stay = await staying(db, s.request_id, keys);
  const mine = await gradeInForce(db, a, { id: r.id, want_score: null });
  await db.batch([
    db.prepare("UPDATE ask_requests SET cancelled_at = ?2, updated_at = ?2 WHERE id = ?1 AND cancelled_at IS NULL").bind(r.id, at),
    db.prepare("UPDATE ask_extend SET state = 'undone', lease_run = NULL, lease_until = NULL, next_at = NULL WHERE request_id = ?1").bind(s.request_id),
    db.prepare("UPDATE ask_requests SET keep_finding = 0 WHERE pipeline = ?1 AND item_id = ?2 AND keep_finding = 1").bind(a.pipeline, a.item_id),
    // The rule may be another request's: the one whose search it was, or an earlier one about this article, whose grade counts again now.
    ...unfile(db, [r.id], at), ...[...new Set([r.id, s.request_id])].flatMap((id) => rulesEnd(db, id, at, ctx.actor)), ...rulesFollow(db, a, mine, await zenithsGrade(db, a), at, ctx.actor), ...stmts,
    event(ctx, r.id, "undone", stay),
  ]);
  // It is undone whatever the feed says: a call that is lost is made up for by the tick (added-upkeep.js).
  for (const key of keys) await requeueDue(env, { now: ctx.now, key });
  try {
    await stopInFeed(env, keys);
    for (const stmt of postsGo(env, r.id, a)) await stmt.run();
  } catch (e) { console.error("ask: a step after an undo failed", e?.name || "Error"); }
  return done;
}

const liveWords = async (db, id, key) => ((await db.prepare("SELECT word FROM ask_words WHERE source_key = ?1 AND request_id = ?2 AND removed_at IS NULL").bind(key, id).all()).results || []).map((w) => w.word);
// The others that follow the source and have no word.
const WHOLE = `SELECT h.request_id FROM source_holders h WHERE h.source_key = ?1 AND h.request_id != ?2 AND h.released_at IS NULL
   AND NOT EXISTS (SELECT 1 FROM ask_words w WHERE w.source_key = h.source_key AND w.request_id = h.request_id AND w.removed_at IS NULL)`;

// The holders that have this request's words from its Narrow, and hold the source still.
const GIVEN_TO = `SELECT g.value AS request_id FROM ask_extend x, json_each(x.done_json, '$.given."' || ?2 || '"') g JOIN source_holders h ON h.source_key = ?2 AND h.request_id = g.value AND h.released_at IS NULL WHERE x.request_id = ?1`;
// What is there was chosen again. Nothing changes, but it is the analyst's own choice from now on.
async function keptAsIs(ctx, id) {
  await ctx.env.DB.prepare("UPDATE ask_extend SET done_json = json_set(COALESCE(done_json, '{}'), '$.answered', ?2) WHERE request_id = ?1 AND json_extract(done_json, '$.answered') IS NULL").bind(id, nowIso(ctx.now)).run();
  return same;
}

async function narrow(ctx, r, body) {
  const db = ctx.env.DB, at = nowIso(ctx.now), s = await sourceOf(ctx, r, body);
  if (s.error) return s;
  const row = await db.prepare("SELECT source_json FROM ask_tested WHERE request_id = ?1 AND n = ?2").bind(s.id, s.n).first();
  if (row && !takesWords(JSON.parse(row.source_json))) return refuse("this page is followed whole", 409);
  const words = [...new Map([body.word ?? []].flat().map((w) => squash(w)).filter((w) => formOf(w).trim()).map((w) => [formOf(w), w])).values()];
  if (!words.length) return refuse("tick at least one word, or take everything from this site");
  if (words.length > NARROW_MAX) return refuse(`at most ${NARROW_MAX} words`);
  if (words.some((w) => w.length > NARROW_CHARS)) return refuse(`a word can have at most ${NARROW_CHARS} characters`);
  const had = await liveWords(db, s.id, s.key), whole = ((await db.prepare(WHOLE).bind(s.key, s.id).all()).results || []).map((h) => h.request_id);
  if (!whole.length && had.length === words.length && words.every((w) => had.includes(w))) return keptAsIs(ctx, s.id);
  // The ones that had this request's words from an earlier Narrow get the new ones.
  const others = [...new Set([...whole, ...((await db.prepare(GIVEN_TO).bind(s.id, s.key).all()).results || []).map((h) => h.request_id)])];
  await db.batch([
    ...takeGiven(db, s.id, at, JSON.stringify([s.key])), db.prepare(APPLY_SQL.wordsOff).bind(s.id, s.key, at), notGiven(db, s.id, s.key),
    ...[s.id, ...others].map((id) => db.prepare("INSERT INTO ask_words (source_key, word, request_id) SELECT ?1, w.value, ?2 FROM json_each(?3) w WHERE true ON CONFLICT (source_key, word, request_id) DO UPDATE SET removed_at = NULL").bind(s.key, id, JSON.stringify(words))),
    ...giveWords(db, s.id, s.key, others), markLeftOut(db, "SELECT ?1 AS source_key", [s.key]),
    answered(ctx, s.id), event(ctx, r.id, "words_on", { n: s.n, words: words.length }),
  ]);
  await requeueDue(ctx.env, { now: ctx.now, key: s.key });
  return done;
}

async function takeEverything(ctx, r, body) {
  const db = ctx.env.DB, s = await sourceOf(ctx, r, body);
  if (s.error) return s;
  if (!(await liveWords(db, s.id, s.key)).length) return keptAsIs(ctx, s.id);
  await db.batch([...takeGiven(db, s.id, nowIso(ctx.now), JSON.stringify([s.key])), db.prepare(APPLY_SQL.wordsOff).bind(s.id, s.key, nowIso(ctx.now)), notGiven(db, s.id, s.key), markLeftOut(db, "SELECT ?1 AS source_key", [s.key]),
    answered(ctx, s.id), event(ctx, r.id, "words_off", { n: s.n })]);
  await requeueDue(ctx.env, { now: ctx.now, key: s.key });
  return done;
}

async function stopSource(ctx, r, body) {
  const db = ctx.env.DB, at = nowIso(ctx.now), s = await sourceOf(ctx, r, body);
  if (s.error) return s;
  if (s.listed) {
    if (prefLock(s.key)) return refuse("this source is always followed", 409);
    if ((await mutedSources(db)).has(s.key)) return same;
    if ((await postSourcePrefs(ctx.env, { source_key: s.key, action: "mute" }, ctx.who)).status !== 200) return LATER();
  } else {
    // The mark also when it had stopped by itself: from now on it is the analyst's.
    const off = await db.batch([db.prepare("UPDATE added_sources SET state = 'stopped', stopped_at = ?2 WHERE source_key = ?1 AND state != 'stopped'").bind(s.key, at),
      db.prepare("INSERT INTO meta (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO NOTHING").bind(`${STOP_KEY}${s.key}`, at)]);
    if (!off.some((o) => o.meta.changes)) return same;
    try { await stopInFeed(ctx.env, [s.key]); } catch (e) { console.error("ask: a source is stopped here first", e?.name || "Error"); }
  }
  // Another way in is not looked for any more.
  await db.batch([answered(ctx, s.id), db.prepare("UPDATE ask_extend SET done_json = json_remove(done_json, '$.silent') WHERE request_id = ?1 AND json_extract(done_json, '$.silent.n') = ?2").bind(s.id, s.n), event(ctx, r.id, "source_off", { n: s.n })]);
  return done;
}

const markGoes = (db, key) => db.prepare("DELETE FROM meta WHERE key = ?1").bind(`${STOP_KEY}${key}`);
const unmute = async (ctx, key) => !(await mutedSources(ctx.env.DB)).has(key) || (await postSourcePrefs(ctx.env, { source_key: key, action: "normal" }, ctx.who)).status === 200;

// The places the analyst had stopped, as the page names them: of several that read the same, the first. again: a tap has started it.
export const stoppedPlaces = (plan) => (plan.picks ?? []).filter((p) => p.why === "muted" || p.again).filter((p, i, all) => all.findIndex((o) => o.name === p.name && o.host === p.host) === i);
// The same button on a request that follows nothing because of them. Only the place's own source is started again (its pick's key): where
// another one on the website is the stopped one (of), that one stays stopped.
async function followStopped(ctx, r, body, id) {
  const db = ctx.env.DB, x = await db.prepare("SELECT state, answer_json FROM ask_extend WHERE request_id = ?1").bind(id).first(), plan = parse(x?.answer_json), n = Number(body.place);
  const its = stoppedPlaces(plan), p = body.place === undefined || body.place === "" ? (its.length === 1 ? its[0] : null) : its.find((o) => o.n === n);
  if (!p) return refuse("this request follows no source", 409);
  if (p.again) return same;
  if (x.state !== "nothing") return refuse("this request follows no source", 409);
  if (extendMode(ctx.env) !== "on") return refuse("Zenith does not look for more like it just now", 409);
  await loadAdded(ctx.env);
  if (await onHold(ctx.env, ctx.now) || !await unmute(ctx, p.key)) return LATER();
  const key = p.key;
  Object.assign(p, { state: "todo", again: 1 });
  for (const k of ["why", "of", "key", "first", "tries", "read", "busy"]) delete p[k];
  delete plan.nothing;
  delete plan.seen;
  const [put] = await db.batch([
    // A look for other places that is under way at this moment counts no more.
    db.prepare("UPDATE ask_extend SET state = 'applying', answer_json = ?3, next_at = ?4, tries = 0, lease_run = NULL, lease_until = NULL WHERE request_id = ?1 AND state = 'nothing' AND answer_json = ?2").bind(id, x.answer_json, JSON.stringify(plan), nowIso(ctx.now)),
    markGoes(db, key), event(ctx, r.id, "source_again", { n: p.n }),
  ]);
  return put.meta.changes ? done : LATER();
}

async function resumeSource(ctx, r, body) {
  const db = ctx.env.DB, a = articleOf(r), search = a && await searchOf(db, a);
  if (search?.state === "nothing" || search?.state === "applying") return followStopped(ctx, r, body, search.request_id);
  const s = await sourceOf(ctx, r, body);
  if (s.error) return s;
  const off = Boolean(await db.prepare("SELECT 1 AS x FROM added_sources WHERE source_key = ?1 AND state = 'stopped'").bind(s.key).first());
  if (s.listed ? !(await mutedSources(db)).has(s.key) : !off && !await stoppedByReader(db, s.key)) return same;
  if (s.listed) {
    if (!await unmute(ctx, s.key)) return LATER(); // also for the next publish (source-lists.js followedAgain)
  } else if (!off) {
    if (!await unmute(ctx, s.key)) return LATER();
  } else {
    if (await onHold(ctx.env, ctx.now)) return LATER(); // the copy is going back to an older version
    const go = await callFeed(ctx.env, "change", { source_key: s.key, do: "resume" }, 20_000);
    if (go?.result === "refused") return refuse("this site cannot be followed any more", 409);
    if (go?.result !== "changed" || !await unmute(ctx, s.key)) return LATER();
    await db.batch([db.prepare("UPDATE added_sources SET state = 'live', live_at = ?2, stopped_at = NULL WHERE source_key = ?1 AND state = 'stopped'").bind(s.key, nowIso(ctx.now)), markGoes(db, s.key)]);
  }
  await event(ctx, r.id, "source_on", { n: s.n, again: true }).run();
  await requeueDue(ctx.env, { now: ctx.now, key: s.key }); // what a change of words let in meanwhile
  return done;
}

async function keepSource(ctx, r, body) {
  const db = ctx.env.DB, s = await sourceOf(ctx, r, body);
  if (s.error) return s;
  if (parse((await db.prepare("SELECT done_json FROM ask_extend WHERE request_id = ?1").bind(s.id).first())?.done_json).answered) return same;
  await db.batch([answered(ctx, s.id), event(ctx, r.id, "source_kept", { n: s.n })]);
  return done;
}

// --- The rule ---------------------------------------------------------------------------------------------------------------
// The newest rule about the article of a request, whichever request it came from. tap: the analyst ended it; why: what else did
// (ask-article.js closeRules).
export const ruleOf = async (db, r) => (await rulesOf(db, [r])).get(r.id) ?? null;
// The same for any number of requests in one read: Map of the request's id to the rule.
export async function rulesOf(db, requests) {
  const out = new Map();
  for (const { asked, ended, ...rule } of (await db.prepare(`SELECT json_extract(j.value, '$[0]') AS asked, k.id, k.request_id, k.direction, k.text, k.state,
     (SELECT e.detail_json FROM ask_events e WHERE e.request_id = k.request_id AND e.event IN ('rule_off','rule_withdrawn') AND json_extract(e.detail_json, '$.rule') = k.id ORDER BY e.id DESC LIMIT 1) AS ended
   FROM json_each(?1) j CROSS JOIN kept_rules k WHERE k.request_id = json_extract(j.value, '$[0]')
     OR k.request_id IN (SELECT o.id FROM ask_requests o WHERE o.pipeline = json_extract(j.value, '$[1]') AND o.item_id = json_extract(j.value, '$[2]') AND o.cancelled_at IS NULL)
   ORDER BY k.id DESC`).bind(JSON.stringify(requests.map((r) => [r.id, r.pipeline ?? null, r.item_id ?? null]))).all()).results || []) {
    const { tap = null, why = null } = parse(ended);
    if (!out.has(asked)) out.set(asked, { ...rule, tap, why });
  }
  return out;
}

async function keepRule(ctx, r) {
  const db = ctx.env.DB, at = nowIso(ctx.now), a = articleOf(r), k = a && await ruleOf(db, r);
  if (k?.state === "on") return same;
  if (k?.state !== "draft") return refuse("there is no suggested rule", 409);
  const mine = await gradeInForce(db, a), zeniths = await zenithsGrade(db, a);
  if (ruleDirection(mine, zeniths) !== k.direction) {
    await db.batch(rulesFollow(db, a, mine, zeniths, at, ctx.actor));
    return refuse("your grade and Zenith’s no longer differ that way, so this suggestion is withdrawn", 409);
  }
  const on = await db.batch([db.prepare("UPDATE kept_rules SET state = 'on', kept_at = ?2 WHERE id = ?1 AND state = 'draft'").bind(k.id, at), event(ctx, k.request_id, "rule_on", { rule: k.id })]);
  return on[0].meta.changes ? done : same;
}

async function ruleOff(ctx, r) {
  const db = ctx.env.DB, at = nowIso(ctx.now), k = await ruleOf(db, r);
  if (k?.state !== "on" && k?.state !== "draft") return same;
  await db.batch([
    db.prepare("UPDATE kept_rules SET off_at = CASE state WHEN 'on' THEN ?2 ELSE off_at END, state = CASE state WHEN 'on' THEN 'off' ELSE 'withdrawn' END WHERE id = ?1 AND state IN ('on','draft')").bind(k.id, at),
    event(ctx, k.request_id, k.state === "on" ? "rule_off" : "rule_withdrawn", { rule: k.id, tap: 1 }),
  ]);
  return done;
}

export const SOURCE_DO = { undo, narrow, take_everything: takeEverything, stop_source: stopSource, resume_source: resumeSource, keep_source: keepSource, keep_rule: keepRule, rule_off: ruleOff };
