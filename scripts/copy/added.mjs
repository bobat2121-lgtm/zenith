// The sources a running copy added by itself (worker/src/source-lists.js), as the scripts for the way back, a restore
// and a publish deal with them. A version without that file does not know them: Coverage passes their articles for
// good, and Auxiliary files them under a made-up name. So before such a version runs they are paused in the feed, where
// a paused source keeps its place, and the two positions it began at are kept in deploys.jsonl, also when none was on:
// one can be switched on until the copy has read that it must wait. The next version that knows them gets the numbers
// and goes through the rows above them once more (worker/src/ingest.js, auxiliary.js). A paused source is started again
// by the copy itself (worker/src/added-upkeep.js). Exports only.
import { execFileSync } from "node:child_process";
import { REPO, Stop, d1, dbNames } from "./common.mjs";

const FEED_DB = "zenith-feed-db"; // as in feed/wrangler.toml
const FILE = "worker/src/source-lists.js";
export const PASSED_TRIES = 40;
const PASSED_WAIT_MS = 15_000; // ten minutes in all
const HOLD_MS = 30 * 60_000; // meanwhile the copy does not start them again (added-upkeep.js HOLD_KEY)
const KEY = /^[a-z0-9_]{1,80}$/;
const listed = (keys) => keys.map((k) => { if (!KEY.test(k)) throw new Stop("an added source has a key that cannot be used"); return `'${k}'`; }).join(", ");

// Whether a commit's version knows added sources. A commit this clone does not hold: no, the careful answer.
export function knowsAdded(commit, repo = REPO) {
  try { execFileSync("git", ["-C", repo, "cat-file", "-e", `${commit}:${FILE}`], { stdio: "ignore" }); return true; } catch { return false; }
}

// The rows of added_sources, [] while a copy has no such table, null without apply. Throws when they cannot be read.
export function addedSources(wrangler, copy) {
  const rows = d1(wrangler, dbNames(copy).core, "SELECT source_key, host, state FROM added_sources ORDER BY source_key", { mayFail: true });
  if (rows?.failed) { if (rows.noTable) return []; throw new Stop("added_sources cannot be read"); }
  return rows;
}

const HOLD_SQL = () => `INSERT INTO meta (key, value) VALUES ('added_hold_until', '${new Date(Date.now() + HOLD_MS).toISOString()}') ON CONFLICT(key) DO UPDATE SET value = excluded.value`;
const pauseSql = (copy, keys) => `UPDATE subscriptions SET status = 'paused' WHERE copy_id = '${copy}' AND source_key IN (${listed(keys)}) AND status IN ('trial', 'active')`;

// --- The way back ---------------------------------------------------------------------------------------------------
const cursorsOf = (wrangler, copy) => {
  const rows = d1(wrangler, dbNames(copy).core, "SELECT key, value FROM meta WHERE key IN ('nm_cursor', 'aux_nm_cursor')");
  const of = (key) => { const v = Number(rows.find((r) => r.key === key)?.value ?? NaN); return Number.isSafeInteger(v) ? v : null; };
  return { coverage: of("nm_cursor"), aux: of("aux_nm_cursor") };
};

// Before a version that does not know them runs. -> { coverage, aux }, the positions for deploys.jsonl, or null: a dry run, or
// they cannot be read. First of all the copy is told to switch nothing on, and only then is it looked what is on. A source that
// is being switched on at that moment is paused as well. It never stops the way back: what fails is said, and the numbers make
// up for it.
const ON_MS = 60_000; // a switch that was under way when the hold was written has ended (ask-apply.js FEED_MS)
export async function pauseAdded(wrangler, copy, io) {
  let live, coming = [];
  try {
    if (addedSources(wrangler, copy) === null) { io.log("  (with an older version: the copy's added sources are paused in the feed first, for at most ten minutes, and its two positions are kept)"); return null; }
  } catch { /* said below */ }
  try { d1(wrangler, dbNames(copy).core, HOLD_SQL()); } catch { io.log("note: the copy could not be told to switch nothing on meanwhile"); }
  try {
    const rows = addedSources(wrangler, copy).filter((r) => r.state !== "stopped");
    live = rows.map((r) => r.source_key);
    coming = rows.filter((r) => r.state !== "live");
  } catch { io.log("note: the added sources cannot be read, so none is paused"); live = null; }
  if (live?.length) {
    try {
      const news = dbNames(copy).mirror, answered = () => d1(wrangler, news, "SELECT (SELECT value FROM mirror_meta WHERE key = 'feed_last_ok_at') AS at, (SELECT COALESCE(MAX(id), 0) FROM items) AS top")[0];
      const before = answered().at;
      d1(wrangler, FEED_DB, pauseSql(copy, live));
      io.log(`${live.length} added sources paused in the feed`);
      let passed = false;
      for (let i = 0; i < PASSED_TRIES && !passed; i++) {
        await io.sleep(PASSED_WAIT_MS);
        const now = answered(), at = cursorsOf(wrangler, copy);
        passed = now.at !== before && at.coverage >= now.top && at.aux >= now.top && (!coming.length || (i + 1) * PASSED_WAIT_MS >= ON_MS);
      }
      if (coming.length) d1(wrangler, FEED_DB, pauseSql(copy, live));
      io.log(passed ? "both ingests have taken in what was there" : "note: the ingests did not get through what is there in ten minutes: going back anyway");
    } catch (e) { io.log(`note: the added sources could not be paused: going back anyway (${e instanceof Stop ? e.message : e?.name || "Error"})`); }
  }
  try {
    const left = cursorsOf(wrangler, copy);
    if (left.coverage === null || left.aux === null) throw new Stop("no position");
    io.log(`the older version starts at ${left.coverage} and ${left.aux}: the way forward takes the added sources' articles from there once more`);
    return left;
  } catch { io.log("note: the two positions cannot be read. After the way forward, look for articles of the added sources by hand"); return null; }
}

// --- The way forward ------------------------------------------------------------------------------------------------
// The lowest positions of the ways back since a version that knows added sources last ran, or null.
export function leftIn(deploys, knows) {
  let left = null;
  for (const line of deploys.toReversed()) {
    if (line.left) left = { coverage: Math.min(line.left.coverage, left?.coverage ?? Infinity), aux: Math.min(line.left.aux, left?.aux ?? Infinity) };
    else if (line.commit && knows(line.commit)) break;
  }
  return left;
}
// Before a version that knows them runs again. Nothing to write: no command.
export function writeLeft(wrangler, copy, left, log) {
  if (!left) return;
  d1(wrangler, dbNames(copy).core, `INSERT INTO meta (key, value) VALUES ('added_left_nm', '${left.coverage}'), ('added_left_aux_nm', '${left.aux}')
    ON CONFLICT(key) DO UPDATE SET value = CAST(MIN(CAST(meta.value AS INTEGER), CAST(excluded.value AS INTEGER)) AS TEXT)`);
  d1(wrangler, dbNames(copy).core, "DELETE FROM meta WHERE key = 'added_hold_until'");
  log(`the added sources' articles from ${left.coverage} and ${left.aux} on are gone through once more`);
}

// --- A restore ------------------------------------------------------------------------------------------------------
// After an older pair is back and before news runs again: what the copy asked for since is paused, because it does not
// know it any more, and its next request gets a number the feed has not answered yet (a request's places are numbered
// from request * 100 on).
export function settleRestored(wrangler, copy, log) {
  const core = dbNames(copy).core;
  const asked = d1(wrangler, FEED_DB, `SELECT source_key FROM subscriptions WHERE copy_id = '${copy}' AND origin = 'ask' AND status IN ('trial', 'active') ORDER BY source_key`);
  const top = d1(wrangler, FEED_DB, `SELECT COALESCE(MAX(request_id), 0) AS n FROM proposals WHERE copy_id = '${copy}'`);
  const known = addedSources(wrangler, copy);
  if (asked === null || known === null || top === null) { log("  (sources the copy asked for since the pair was saved are paused in the feed)"); return []; }
  const has = new Set(known.map((r) => r.source_key)), strange = asked.map((r) => r.source_key).filter((k) => !has.has(k));
  if (strange.length) {
    d1(wrangler, FEED_DB, pauseSql(copy, strange));
    log(`${strange.length} sources were added after this pair was saved. They are paused in the feed; add them again from the pair that was saved first: ${strange.join(", ")}`);
  }
  const last = Math.floor(Number(top[0]?.n ?? 0) / 100);
  if (last > 0) {
    d1(wrangler, core, `UPDATE sqlite_sequence SET seq = MAX(seq, ${last}) WHERE name = 'ask_requests'`);
    d1(wrangler, core, `INSERT INTO sqlite_sequence (name, seq) SELECT 'ask_requests', ${last} WHERE NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = 'ask_requests')`);
  }
  return strange;
}

// --- A publish ------------------------------------------------------------------------------------------------------
// A list that now holds a source the copy had added switches it on in the feed. Two steps, both around that:
//   muteListed  before  a source that was stopped here is muted, so it stays silent until it is followed again;
//   liveListed  after   a covered company's own source is live here too. Never before: a tick in between would find it live
//                       here and gone there, and mark it stopped again. And the list itself follows each of them from now on
//                       (source_holders, request 0), with the list's own words if it has any: without that the words of the
//                       request that had found it would go on leaving articles out. Those come back (added-upkeep.js
//                       requeueDue).
export function muteListed(wrangler, copy, { covered, all }, log, now = Date.now()) {
  const rows = addedSources(wrangler, copy) ?? [], own = rows.filter((r) => covered.has(r.source_key) && r.state === "stopped");
  // A covered company's own page is never muted (worker/src/tuning.js prefLock), so putting it on the list is what starts it: said, not silent.
  if (own.length) log(`note: ${own.length} of the covered companies' own pages had been stopped or undone by their reader. They are on the list now, so they are followed again`);
  const quiet = rows.filter((r) => all.has(r.source_key) && !covered.has(r.source_key) && r.state === "stopped").map((r) => r.source_key);
  if (quiet.length) {
    d1(wrangler, dbNames(copy).core, `INSERT INTO source_prefs (source_key, action, note, updated_at) SELECT source_key, 'mute', NULL, '${new Date(now).toISOString()}' FROM added_sources WHERE source_key IN (${listed(quiet)})
      ON CONFLICT(source_key) DO UPDATE SET action = excluded.action, updated_at = excluded.updated_at`);
    log(`${quiet.length} sources on the list were stopped by their reader: they are muted in the copy`);
  }
}
// terms: { key: [words] } of the list's rows that have words.
const text = (v) => `'${String(v).replace(/'/g, "''")}'`;
export function liveListed(wrangler, copy, { covered, all, terms = {} }, now = Date.now()) {
  const rows = addedSources(wrangler, copy) ?? [], core = dbNames(copy).core, at = new Date(now).toISOString();
  const own = rows.filter((r) => covered.has(r.source_key) && r.state !== "live").map((r) => r.source_key);
  if (own.length) d1(wrangler, core, `UPDATE added_sources SET state = 'live', live_at = '${at}', stopped_at = NULL WHERE source_key IN (${listed(own)})`);
  const taken = rows.filter((r) => all.has(r.source_key)).map((r) => r.source_key);
  if (!taken.length) return;
  const held = new Set(d1(wrangler, core, `SELECT source_key FROM source_holders WHERE request_id = 0 AND released_at IS NULL AND source_key IN (${listed(taken)})`).map((r) => r.source_key));
  const next = taken.filter((k) => !held.has(k)), words = next.flatMap((k) => (terms[k] ?? []).map((w) => w.trim()).filter(Boolean).map((w) => `(${text(k)}, ${text(w)}, 0)`));
  if (!next.length) return;
  // The words come first: a tick in between then leaves out no more than before.
  if (words.length) d1(wrangler, core, `INSERT INTO ask_words (source_key, word, request_id) VALUES ${words.join(", ")} ON CONFLICT (source_key, word, request_id) DO UPDATE SET removed_at = NULL`);
  d1(wrangler, core, `INSERT INTO source_holders (source_key, request_id) VALUES ${next.map((k) => `(${text(k)}, 0)`).join(", ")} ON CONFLICT (source_key, request_id) DO UPDATE SET released_at = NULL`);
  d1(wrangler, core, `INSERT INTO meta (key, value) VALUES ${next.map((k) => `(${text(`requeue_due:${k}`)}, ${text(at)})`).join(", ")} ON CONFLICT(key) DO UPDATE SET value = excluded.value`);
}
