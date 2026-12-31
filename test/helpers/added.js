// A running made-up copy (a00) for the tests of the sources a copy adds by itself: the Worker of a real build, the real
// schemas, and the real feed on a pool in memory. Exports only.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { builtCopy, copyDbs, loadBuilt, varsOf } from "./copies.js";
import { addRow, feedEnv, iso, seedAt, sha, subscribe } from "./feed.js";
import { freshWorker, runCopy, tokensOf } from "./isolation.js";
import { registry } from "../stubs/pool.js";
import { pull } from "../../feed/src/pull.js";
import { propose } from "../../feed/src/propose.js";
import { test as readOnce } from "../../feed/src/read-once.js";
import { change } from "../../feed/src/change.js";

export const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
export const ago = (ms) => iso(Date.now() - ms);
export const BUILD = () => builtCopy("a00");

// built: BUILD()'s answer. env: settings over the build's own. feed: another binding than the real feed's, of { pull, ... }.
export async function runningCopy(built, { env: over = {}, dbs = copyDbs("a00"), feed = feedEnv({ copies: [], registry: registry() }), binding = {}, loaded = null } = {}) {
  const tokens = tokensOf("a00");
  if (!feed.DB.rows("SELECT 1 FROM feed_copies").length) {
    feed.DB.db.prepare("INSERT INTO feed_copies VALUES ('a00', ?, 'active', '2026-01-01T00:00:00.000Z')").run(sha(tokens.FEED_TOKEN));
    for (const { source_key: key, lane, terms } of JSON.parse(readFileSync(join(built.folder, "out", "subscriptions.json"), "utf8"))) {
      subscribe(feed, "a00", key, { lane, terms });
      seedAt(feed, key, ago(60 * DAY));
    }
  }
  const through = (fn) => async (args) => structuredClone(await fn(feed, { copy: "a00" }, structuredClone(args)));
  const env = { ...varsOf(built.dir), ...tokens, ...dbs, FEED: { pull: through(pull), propose: through(propose), test: through(readOnce), change: through(change), ...binding }, CONTACT_EMAIL: "ops@example.com", ...over };
  loaded ??= await loadBuilt(built.dir);
  const c = await runCopy(built, env, { loaded, worker: await freshWorker(loaded.imp) });
  c.feed = feed;
  c.imp = loaded.imp;
  c.lists = await loaded.imp("source-lists.js");
  c.lists.forgetAdded(); // the loaded module is shared by every copy of one test file
  return c;
}

const insert = (db, table, row) => db.db.prepare(`INSERT INTO ${table} (${Object.keys(row).join(", ")}) VALUES (${Object.keys(row).map(() => "?").join(", ")})`).run(...Object.values(row));
export const PRESS = Object.freeze({ source_key: "src_synweekly", name: "Syn Defense Weekly", host: "weekly.example.net", adapter: "rss", lane: "aux_public", entity: "syn_defense_weekly", status_label: "media" });
export const AGENCY = Object.freeze({ source_key: "src_synagency", name: "Syn Transport Agency", host: "transport.example.gov", adapter: "html", lane: "program", entity: "syn_transport_agency", status_label: "program", official: 1 });
export const FILER = Object.freeze({ source_key: "edgar_9876", name: "Elsewhere Motors, Inc.", host: null, adapter: "edgar", lane: "aux_public", entity: "elsewhere_motors", status_label: "public" });

// Stores an added source, and unless follow is false the feed delivers it. holders: { request_id: [words] }; none given: one
// request that takes everything. firstPoll: when the source was first read.
export function addSource(c, row = PRESS, { state = "live", holders = { 7: [] }, follow = true, sub = {}, firstPoll = ago(30 * DAY), ...over } = {}) {
  insert(c.dbs.DB, "added_sources", { ...row, state, added_at: ago(DAY), live_at: state === "paused" ? null : ago(DAY), ...over });
  hold(c, row.source_key, holders);
  if (follow) { subscribe(c.feed, "a00", row.source_key, { lane: row.lane, origin: "ask", status: state === "paused" ? "paused" : "trial", ...sub }); seedAt(c.feed, row.source_key, firstPoll); }
}
export function hold(c, key, holders) {
  for (const [id, words] of Object.entries(holders)) {
    insert(c.dbs.DB, "source_holders", { source_key: key, request_id: Number(id) });
    for (const word of words) insert(c.dbs.DB, "ask_words", { source_key: key, word, request_id: Number(id) });
  }
}
export const post = (c, key, title, over = {}) => addRow(c.feed, key, { title, first_seen: ago(2 * MIN), ...over });

// An Auxiliary row waits a while for its page, and for the page of its Coverage copy: here every page has been tried.
export const pagesTried = (c) => c.dbs.DB.exec(`UPDATE items SET excerpt_status = 'http_404' WHERE state = 'skipped' AND excerpt_status IS NULL;
  UPDATE aux_items SET page_status = 'http_404' WHERE state = 'pending' AND excerpt_status IS NULL AND page_status IS NULL`);
const one = (rows) => (rows.length ? { ...rows[0] } : null);
// Where an article is, in both lists.
export const placeOf = (c, title) => ({
  coverage: one(c.dbs.DB.rows("SELECT ticker, role, state, skip_reason AS reason FROM items WHERE title = ?", title)),
  aux: one(c.dbs.DB.rows("SELECT entity_key AS entity, entity_name AS name, status, state, skip_reason AS reason FROM aux_items WHERE title = ?", title)),
});
export const metaOf = (c, key) => c.dbs.DB.rows("SELECT value FROM meta WHERE key = ?", key)[0]?.value ?? null;
export const unknownOf = (c) => c.dbs.NEWS.rows("SELECT value FROM mirror_meta WHERE key = 'sources_unknown'")[0]?.value ?? null;

const TABLES = ["added_sources", "source_holders", "ask_words"];

// Runs fn as a version without source-lists.js would: it cannot name the added sources.
export async function asOlderVersion(c, fn) {
  const kept = TABLES.map((t) => c.dbs.DB.rows(`SELECT * FROM ${t}`));
  for (const t of TABLES) c.dbs.DB.exec(`DELETE FROM ${t}`);
  await fn();
  TABLES.forEach((t, i) => { for (const r of kept[i]) c.dbs.DB.db.prepare(`INSERT INTO ${t} (${Object.keys(r).join(", ")}) VALUES (${Object.keys(r).map(() => "?").join(", ")})`).run(...Object.values(r)); });
}
