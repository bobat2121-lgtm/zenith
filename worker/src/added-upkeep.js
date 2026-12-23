// What the ticks of a private copy do for the sources it added by itself (source-lists.js), whatever any switch says.
// On the main Zenith nothing here runs: no statement. A step that fails is logged by its name and tried again on the next
// tick; none of them throws.
//
//   compareWithFeed   the full tick. The copy's own state and the feed's can part, after a restore, a rollback or a call
//                     that got lost. Live here and paused there: started again. Live here and gone there, in an answer that
//                     was asked for after it went live: marked stopped, so no page says it is still read. Stopped here and
//                     still delivered there: removed there. Not while rollback.mjs has paused them for an older version
//                     (meta HOLD_KEY, a time that passes by itself).
//   undatedBack       every tick. The intake parks five or more undated rows of one poll, because it cannot tell an archive
//                     from news. For an added source something more is known, so for a day some of them go back in the queue:
//                       first poll    an address that was not on the page when the request was sent (ask_tested) is news;
//                       later polls   a new headline is news, unless the poll holds more of them than the first poll held
//                                     addresses: that is an archive or a rebuilt site.
//                     The intake itself does not change.
//   requeueDue        every tick. After a change of a source's words: its left-out rows that pass now go back in the queue, of the last
//                     WORDS_BACK_DAYS days. The change writes a mark in its own batch (markLeftOut), and the mark goes only when all
//                     rows were gone through, so a read that fails, or a request that is cut off, loses none. A source that the
//                     analyst stopped or muted brings nothing back: its mark waits until it is followed again.
import { nowIso, chunk } from "./lib.js";
import { copyId } from "./copy-guard.js";
import { getMeta, newsRowsByIds } from "./ingest.js";
import { mutedSources } from "./tuning.js";
import { OWN_WORDS, leftByWords } from "./auxiliary.js";
import { canonUrl, shortAddress, storyKeys } from "./story.js";
import { isBuildListed, loadAdded } from "./source-lists.js";
import { formOf } from "./terms.js";

const DAY = 86_400_000;
export const FEED_CALL_MS = 10_000;
export const CHANGES_PER_TICK = 10;
export const HOLD_KEY = "added_hold_until";
export const WORDS_BACK_DAYS = 21;
const rowsOf = (r) => r?.results || [];
const listOf = (json) => { try { const l = JSON.parse(json ?? "null"); return Array.isArray(l) ? l : null; } catch { return null; } };

async function step(name, env, fn) {
  if (!copyId(env)) return null;
  try {
    const out = await fn();
    if (out && Object.values(out).some(Boolean)) console.log(name, JSON.stringify(out));
    return out;
  } catch (e) {
    console.error(`${name} failed`, e?.name || "Error");
    return null;
  }
}

// --- With the feed ----------------------------------------------------------------------------------------------------
// The feed's answer to one change, or null when it did not come or decided nothing.
async function askFeed(env, source_key, what) {
  let timer;
  try {
    const late = new Promise((resolve) => { timer = setTimeout(() => resolve(null), FEED_CALL_MS); });
    const a = await Promise.race([env.FEED.change({ token: env.FEED_TOKEN, source_key, do: what }), late]);
    return a?.result === "changed" || a?.result === "refused" ? a.result : null;
  } catch { return null; } finally { clearTimeout(timer); }
}

export const compareWithFeed = (env, { now = Date.now() } = {}) => step("added sources", env, async () => {
  const own = rowsOf(await env.DB.prepare("SELECT source_key, state, live_at FROM added_sources WHERE state IN ('live', 'stopped')").all());
  if (!own.length) return null;
  if (await getMeta(env.DB, HOLD_KEY) > nowIso(now)) return null;
  await loadAdded(env);
  const [there, kept] = await env.NEWS.batch([env.NEWS.prepare("SELECT source_key, status FROM mirror_sources"),
    env.NEWS.prepare("SELECT key, value FROM mirror_meta WHERE key IN ('feed_last_ok_at', 'feed_hold_since')")]);
  const status = new Map(rowsOf(there).map((r) => [r.source_key, r.status])), meta = new Map(rowsOf(kept).map((r) => [r.key, r.value]));
  if (meta.has("feed_hold_since")) return null; // the mirror is as old as the hold
  const answered = Date.parse(meta.get("feed_last_ok_at") ?? "");
  const out = { resumed: 0, stopped: 0, removed: 0 };
  let calls = 0;
  for (const s of own) {
    const at = status.get(s.source_key) ?? "removed";
    if (s.state === "live" && at === "removed") {
      if (!(answered > Date.parse(s.live_at ?? "") + FEED_CALL_MS)) continue;
      const r = await env.DB.prepare("UPDATE added_sources SET state = 'stopped', stopped_at = ?2 WHERE source_key = ?1 AND state = 'live' AND live_at IS ?3")
        .bind(s.source_key, nowIso(now), s.live_at).run();
      out.stopped += r.meta?.changes || 0;
      continue;
    }
    // A source of the build's own list is the list's: the feed keeps it, and one that was stopped here is muted here.
    const what = s.state === "live" && at === "paused" ? "resume" : s.state === "stopped" && at !== "removed" && !isBuildListed(s.source_key) ? "remove" : null;
    if (!what) continue;
    if (++calls > CHANGES_PER_TICK) break;
    const answer = await askFeed(env, s.source_key, what);
    if (!answer) break; // the feed cannot be reached, or asks to wait
    if (answer === "changed") out[what === "resume" ? "resumed" : "removed"]++;
  }
  return out;
});

// --- Rows that go back in the queue -------------------------------------------------------------------------------------
const TABLES = { coverage: "items", aux: "aux_items" };
// row: { id, source_key, url, title, published, ticker or entity_key }. was: its skip reason, so a row that has moved since
// stays as it is. released: a row the intake would park again when more of its poll comes in.
async function requeue(db, kind, row, was, { released = null } = {}) {
  const keys = await storyKeys(row, kind);
  const r = await db.prepare(`UPDATE ${TABLES[kind]} SET state = 'pending', skip_reason = NULL, attempts = 0, claim_id = NULL, claimed_until = NULL,
      released_at = COALESCE(?4, released_at), story_key = ?3${kind === "aux" ? ", url_key = ?5" : ""} WHERE id = ?1 AND state = 'skipped' AND skip_reason = ?2`)
    .bind(row.id, was, keys.story_key, released, ...(kind === "aux" ? [keys.url_key] : [])).run();
  return r.meta?.changes || 0;
}
const COLS = { coverage: "id, nm_rowid, source_key, url, title, published, nm_first_seen, ticker", aux: "id, nm_rowid, source_key, url, title, published, nm_first_seen, entity_key" };

// After a change of a source's words (written already): its left-out rows that pass now. -> how many went back. A source that nobody
// follows any more brings nothing back.
export async function requeueWords(env, sourceKey, { now = Date.now() } = {}) {
  if (!copyId(env) || !await env.DB.prepare("SELECT 1 AS x FROM source_holders WHERE source_key = ?1 AND released_at IS NULL LIMIT 1").bind(sourceKey).first()) return 0;
  await loadAdded(env);
  const left = rowsOf(await env.DB.prepare(`SELECT ${COLS.aux} FROM aux_items WHERE source_key = ?1 AND state = 'skipped' AND skip_reason = '${OWN_WORDS}' AND nm_first_seen >= ?2 ORDER BY id`)
    .bind(sourceKey, nowIso(now - WORDS_BACK_DAYS * DAY)).all());
  let n = 0;
  for (const part of chunk(left, 80)) {
    const text = new Map((await newsRowsByIds(env.NEWS, part.map((r) => r.nm_rowid))).map((r) => [r.nm_rowid, r.body]));
    for (const row of part) if (!leftByWords({ ...row, body: text.get(row.nm_rowid) })) n += await requeue(env.DB, "aux", row, OWN_WORDS);
  }
  return n;
}

const DUE = "requeue_due:"; // and the source's key
const HELD_OFF = "SELECT s.source_key FROM added_sources s WHERE s.state = 'stopped' AND EXISTS (SELECT 1 FROM source_holders h WHERE h.source_key = s.source_key AND h.released_at IS NULL)";
// The mark, for the batch that changes the words. select: a statement that gives source_key, with its binds.
export const markLeftOut = (db, select, binds) => db.prepare(`INSERT INTO meta (key, value) SELECT DISTINCT '${DUE}' || c.source_key, ?${binds.length + 1} FROM (${select}) c WHERE true ON CONFLICT(key) DO UPDATE SET value = excluded.value`).bind(...binds, crypto.randomUUID());
// key: that source only, right after its change. A mark that was written again meanwhile stays.
export const requeueDue = (env, { now = Date.now(), key = null } = {}) => step("left-out rows", env, async () => {
  const due = rowsOf(await env.DB.prepare(`SELECT key, value FROM meta WHERE key >= '${DUE}' AND key < 'requeue_due;' AND (?1 IS NULL OR key = '${DUE}' || ?1) ORDER BY key`).bind(key).all());
  const out = { back: 0 };
  if (!due.length) return out;
  await loadAdded(env);
  const muted = await mutedSources(env.DB), off = new Set(rowsOf(await env.DB.prepare(HELD_OFF).all()).map((r) => r.source_key));
  const quiet = (k) => muted.has(k) || (off.has(k) && !isBuildListed(k));
  for (const m of due.filter((d) => !quiet(d.key.slice(DUE.length))).slice(0, 20)) {
    out.back += await requeueWords(env, m.key.slice(DUE.length), { now });
    await env.DB.prepare("DELETE FROM meta WHERE key = ?1 AND value = ?2").bind(m.key, m.value).run();
  }
  return out;
});

// The undated rows of a source that the intake parked since a time.
async function parkedRows(db, sourceKey, reason, since) {
  const out = [];
  for (const kind of ["coverage", "aux"]) {
    const rows = rowsOf(await db.prepare(`SELECT ${COLS[kind]} FROM ${TABLES[kind]} WHERE source_key = ?1 AND state = 'skipped' AND skip_reason = ?2 AND published IS NULL AND nm_first_seen >= ?3 ORDER BY id`)
      .bind(sourceKey, reason, since).all());
    out.push(...rows.map((row) => ({ kind, row })));
  }
  return out;
}
// An Auxiliary row without the words asked for is left out by them from now on, so it is counted there.
async function release(env, { kind, row }, was, text, now) {
  if (kind === "aux" && leftByWords({ ...row, body: text.get(row.nm_rowid) })) {
    await env.DB.prepare("UPDATE aux_items SET skip_reason = ?2 WHERE id = ?1 AND state = 'skipped' AND skip_reason = ?3").bind(row.id, OWN_WORDS, was).run();
    return 0;
  }
  return requeue(env.DB, kind, row, was, { released: nowIso(now) });
}
const textsOf = async (env, rows) => new Map((await newsRowsByIds(env.NEWS, rows.map((x) => x.row.nm_rowid))).map((r) => [r.nm_rowid, r.body]));
// An address, of a row or of the stored list, in the one form both are compared in.
const placeKey = async (url) => canonUrl(await shortAddress(url));

// Polls already looked at and left parked, with how many rows they held: more rows of the same poll are looked at again.
const looked = new Map();

// The one call of every tick for the rows that go back in the queue (index.js), each step by itself.
export async function undatedBack(env, options = {}) {
  await requeueDue(env, { now: options.now });
  return parkedBack(env, options);
}
const parkedBack = (env, { now = Date.now() } = {}) => step("undated rows", env, async () => {
  const live = rowsOf(await env.DB.prepare("SELECT source_key, first_n, tested_request, tested_n FROM added_sources WHERE state = 'live'").all());
  if (!live.length) return null;
  await loadAdded(env);
  const muted = await mutedSources(env.DB);
  const polls = new Map(rowsOf(await env.NEWS.prepare("SELECT source_key, first_poll_at FROM mirror_sources WHERE first_poll_at IS NOT NULL").all()).map((r) => [r.source_key, r.first_poll_at]));
  const out = { first_poll: 0, later: 0 };
  for (const s of live) {
    const first = polls.get(s.source_key);
    if (!first || muted.has(s.source_key)) continue;
    const dayAgo = nowIso(now - DAY), isNew = Date.parse(first) > now - DAY;
    let list; // the addresses of the test-read; read at most once
    const addresses = async () => (list === undefined ? (list = listOf((await env.DB.prepare("SELECT addresses_json FROM ask_tested WHERE request_id = ?1 AND n = ?2")
      .bind(s.tested_request, s.tested_n).first())?.addresses_json)) : list);
    if (s.first_n === null) {
      const rows = Number((await env.NEWS.prepare("SELECT COUNT(*) AS n FROM items WHERE source_key = ?1 AND first_seen = ?2").bind(s.source_key, first).first())?.n) || 0;
      // The feed leaves out what is dated before the request, so the test-read can hold more of the page than the copy does.
      s.first_n = Math.max(rows, (await addresses())?.length ?? 0) || null;
      if (s.first_n !== null) await env.DB.prepare("UPDATE added_sources SET first_n = ?2 WHERE source_key = ?1 AND first_n IS NULL").bind(s.source_key, s.first_n).run();
    }
    if (isNew) {
      const parked = await parkedRows(env.DB, s.source_key, "archive_seed", first), known = parked.length ? await addresses() : null;
      if (known) {
        const stood = new Set(await Promise.all(known.map(placeKey))), keys = await Promise.all(parked.map((x) => placeKey(x.row.url))), fresh = parked.filter((_, i) => !stood.has(keys[i]));
        const text = fresh.length ? await textsOf(env, fresh) : null;
        for (const x of fresh) out.first_poll += await release(env, x, "archive_seed", text, now);
      }
    }
    const byPoll = Map.groupBy(await parkedRows(env.DB, s.source_key, "undated_burst", dayAgo), (x) => x.row.nm_first_seen);
    for (const [at, rows] of byPoll) {
      const key = `${s.source_key} ${at}`;
      if (looked.get(key) === rows.length) continue;
      const had = new Set(rowsOf(await env.NEWS.prepare("SELECT title FROM items WHERE source_key = ?1 AND first_seen < ?2").bind(s.source_key, at).all()).map((r) => formOf(r.title ?? "")));
      const fresh = rows.filter((x) => { const h = formOf(x.row.title ?? ""); return !had.has(h) && had.add(h); });
      if (fresh.length <= (s.first_n ?? 0)) {
        const text = fresh.length ? await textsOf(env, fresh) : null;
        for (const x of fresh) out.later += await release(env, x, "undated_burst", text, now);
        looked.set(key, rows.length - fresh.length);
      } else looked.set(key, rows.length);
      if (looked.size > 1000) looked.delete(looked.keys().next().value);
    }
  }
  return out;
});
