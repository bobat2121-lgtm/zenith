// Takes one misfiled item out of every private copy that got it, such as an e-mail that a rule of zenith-mail filed under the
// wrong company. Put the rule or the source right first, or the next item goes wrong too.
//   node scripts/copy/take-back.mjs --folder=<dir> --pool-id=<n> | --url=<address> [--apply]
//       Without --apply it reads the live databases, says which copies hold the item, on which list and whether it was graded, and
//       prints the commands that would take it out. --apply runs them. Then run it once more without: it has to say "gone".
// --folder: the folder of any copy, or zenith-ops beside them. One item a run, and never anything of the main Zenith.
//
// In the pool the row stays, with a date before everything: a deleted row would be collected again under a new number, and one
// that old is handed to no copy (feed/src/pull.js). A copy never deletes an item or a grade either. There it becomes a skipped
// row, as every row that a copy leaves out, with the reason taken_back and that same date: the pages, the digest and the grader's
// queue pass over skipped rows, the search and the list of left-out items read a time that it is not in, and the few places that
// do neither pass over the reason (worker/src/lib.js notTakenBack). With it go its labels, its alerts that wait, its lines in the
// stored morning briefs, a results event that was made from it alone, and its mention as the proof of a company that Zenith has no source for
// (the company goes too while nobody has decided on it and no other item names it). A copy of the same story that stood behind it comes
// back to the queue at once.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Stop, copiesUnder, d1, dbNames, parseArgs, readDeploys, requireSealed, runScript, tagStart, topOf, wranglerFor } from "./common.mjs";
import { POOL_DB } from "./pool.mjs";

const BEFORE = "0001-01-01", GONE = "taken_back";
const LISTS = [{ name: "Coverage", pipeline: "coverage", items: "items", grades: "grades", labels: "feedback", ticker: "f.ticker", cursor: "nm_cursor" },
  { name: "Auxiliary", pipeline: "aux", items: "aux_items", grades: "aux_grades", labels: "aux_feedback", ticker: "NULL", cursor: "aux_nm_cursor" }];
const quoted = (v) => `'${String(v).replaceAll("'", "''")}'`;
const line = (s) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, 200);

// The results events that this item is part of; alone: no other item is.
const eventsOf = (l, id, alone) => `SELECT m.event_id FROM earnings_event_items m WHERE m.pipeline = '${l.pipeline}' AND m.item_id = ${id} AND ${alone ? "NOT " : ""}EXISTS (
  SELECT 1 FROM earnings_event_items o WHERE o.event_id = m.event_id AND NOT (o.pipeline = m.pipeline AND o.item_id = m.item_id))`;
const ROWS = (mirrorId) => LISTS.map((l) => `SELECT '${l.pipeline}' AS pipeline, i.id, i.url, i.state, i.skip_reason, (SELECT COUNT(*) FROM ${l.grades} g WHERE g.item_id = i.id) AS grades,
  (SELECT COUNT(*) FROM ask_requests r WHERE r.pipeline = '${l.pipeline}' AND r.item_id = i.id AND r.cancelled_at IS NULL) AS asked, (SELECT COUNT(*) FROM (${eventsOf(l, "i.id", false)})) AS shared
  FROM ${l.items} i WHERE i.nm_rowid = ${mirrorId}`).join(" UNION ALL ");
// Where a stored brief names it, as paths in its JSON.
const BRIEFS = (r) => `SELECT b.day, b.kind, p.path FROM brief_days b, json_tree(b.contents) p WHERE b.contents IS NOT NULL AND p.key = 'url' AND p.atom = ${quoted(r.url)} AND json_extract(b.contents, p.path || '.item_id') = ${r.id}`;

// What takes one row out. Each may run again.
function statements(r, briefs, now) {
  const l = LISTS.find((x) => x.pipeline === r.pipeline), t = l.items, id = r.id;
  const first = `(SELECT MIN(c.id) FROM ${t} c WHERE c.story_of = ${id} AND c.state = 'skipped' AND c.skip_reason = 'story_dup' AND c.source_key NOT IN (SELECT source_key FROM source_prefs WHERE action = 'mute'))`;
  const byDay = new Map();
  for (const { day, kind, path } of briefs) {
    const at = /^.*\]/.exec(path)?.[0]; // the row of a list that it stands in
    if (at) byDay.set(`${day} ${kind}`, [...new Set([...(byDay.get(`${day} ${kind}`) ?? []), at])]);
  }
  const key = `'${l.pipeline}:${id}'`, sees = `EXISTS (SELECT 1 FROM json_each(seen) WHERE value = ${key})`;
  // The last of a list first, so that the others keep their places.
  const order = (a, b) => b.localeCompare(a, "en", { numeric: true });
  return [
    `UPDATE ${t} SET state = 'skipped', skip_reason = '${GONE}', grade_id = NULL, claim_id = NULL, claimed_until = NULL, headline_claim_id = NULL, headline_claimed_until = NULL, admit = NULL, released_at = NULL, story_of = NULL, nm_first_seen = '${BEFORE}' WHERE id = ${id}`,
    `UPDATE ${t} SET story_of = ${first} WHERE story_of = ${id} AND state = 'skipped' AND skip_reason = 'story_dup' AND id <> ${first}`,
    `UPDATE ${t} SET state = 'pending', skip_reason = NULL, story_of = NULL, admit = 'rescue', released_at = '${now}', attempts = 0, claim_id = NULL, claimed_until = NULL WHERE id = ${first}`,
    `INSERT INTO label_removals (pipeline, feedback_id, item_id, ticker, label, universe_id, removed_at) SELECT '${l.pipeline}', f.id, f.item_id, ${l.ticker}, f.label, f.universe_id, '${now}' FROM ${l.labels} f WHERE f.item_id = ${id} ON CONFLICT (pipeline, feedback_id) DO NOTHING`,
    `UPDATE push_alerts SET status = 'stale', next_at = NULL, lease = NULL WHERE item_id = ${id} AND category IN ('${l.pipeline}_foryou', '${l.pipeline}_latest') AND status IN ('pending', 'partial', 'folded')`,
    `UPDATE earnings_candidates SET status = 'not_results', title = '${GONE}', url = '', last_status = '${GONE}', updated_at = '${now}' WHERE pipeline = '${l.pipeline}' AND item_id = ${id}`,
    `DELETE FROM expansion_candidates WHERE status = 'pending' AND ${sees} AND json_array_length(seen) = 1`,
    // about can be this item's words, and the page then shows what the next one says.
    `UPDATE expansion_candidates SET about = NULL, seen = (SELECT json_group_array(value) FROM json_each(seen) WHERE value <> ${key}),
      evidence = (SELECT json_group_array(json(value)) FROM json_each(evidence) WHERE NOT (json_extract(value, '$.kind') IS '${l.pipeline}' AND json_extract(value, '$.item_id') IS ${id})) WHERE ${sees}`,
    // Another name for its period, so that the company's real results make an event of their own.
    `UPDATE earnings_events SET state = 'closed', close_reason = '${GONE}', period_key = 'out-' || id, release_at = NULL, call_at = NULL, expected_date = NULL, poll_next_at = NULL, updated_at = '${now}' WHERE id IN (${eventsOf(l, id, true)})`,
    ...[...byDay].map(([at, paths]) => `UPDATE brief_days SET contents = json_remove(contents, ${paths.sort(order).map(quoted).join(", ")}) WHERE day = '${at.split(" ")[0]}' AND kind = '${at.split(" ")[1]}'`),
  ];
}

// Whether the copy's running build is there to look at and knows the reason.
function knows({ folder }) {
  try {
    const manifest = JSON.parse(readFileSync(join(folder, "out", "manifest.json"), "utf8")), code = join(folder, "out", "build", "worker", "src", "lib.js");
    return readDeploys(folder).at(-1).tag.startsWith(tagStart(manifest)) && existsSync(code) && readFileSync(code, "utf8").includes("notTakenBack");
  } catch { return false; }
}

// -> what is still to be done in this copy, as a sentence, or null
function fromCopy(c, poolId, { read, write, log, apply, now }) {
  const { core, mirror } = dbNames(c.copy);
  requireSealed(read, c.copy);
  const mirrorId = d1(read, mirror, `SELECT id FROM items WHERE pool_id = ${poolId}`)[0]?.id;
  if (mirrorId === undefined) { log(`${c.copy}: never got it`); return null; }
  const rows = d1(read, core, ROWS(mirrorId)), at = Object.fromEntries(d1(read, core, "SELECT key, value FROM meta WHERE key IN ('nm_cursor', 'aux_nm_cursor')").map((m) => [m.key, Number(m.value)]));
  for (const r of rows) {
    const gone = r.skip_reason === GONE, briefs = d1(read, core, BRIEFS(r));
    log(`${c.copy}: ${gone && !briefs.length ? "gone from" : "on"} ${LISTS.find((l) => l.pipeline === r.pipeline).name}, item ${r.id}, ${r.grades ? "graded" : "not graded"}${gone ? "" : `, ${r.state}${r.skip_reason ? ` (${r.skip_reason})` : ""}`}${briefs.length ? `, in the brief of ${[...new Set(briefs.map((b) => b.day))].join(", ")}` : ""}`);
    if (r.asked) log(`${c.copy}: the analyst sent this article in: that request stays on Add news`);
    if (r.shared) log(`${c.copy}: a results card was made from it and from other articles. It stays: open it on Earnings and mark it wrong if it is`);
    for (const sql of statements(r, briefs, now)) d1(write, core, sql);
    if (apply) log(`${c.copy}: taken out of ${LISTS.find((l) => l.pipeline === r.pipeline).name}`);
  }
  if (LISTS.some((l) => !(at[l.cursor] >= mirrorId))) return `${c.copy} has it and has not sorted it yet: run this again in five minutes`;
  if (!rows.length) log(`${c.copy}: got it and left it out itself`);
  else if (!knows(c)) return `${c.copy} runs a version that does not know a taken-back item, or its build is not in out/: until it gets the newest one (release-all.mjs), the item still has its own page and its line in the archive`;
  return null;
}

export async function main(argv, io) {
  const args = parseArgs(argv, { values: ["pool-id", "url"], flags: ["apply"] }), apply = io.apply ?? Boolean(args.apply), { log } = io;
  if (!args.folder) throw new Stop("--folder=<dir> is required");
  if ((args["pool-id"] === undefined) === (args.url === undefined)) throw new Stop("--pool-id=<n> or --url=<address> is required, one of the two");
  if (args["pool-id"] !== undefined && !/^[1-9]\d{0,14}$/.test(args["pool-id"])) throw new Stop("--pool-id must be a number");
  if (args.url !== undefined && !/^https?:\/\/\S+$/.test(args.url)) throw new Stop("--url must be the item's whole address");
  const all = copiesUnder(topOf(args.folder)).filter((c) => c.deployed);
  if (!all.length) throw new Stop("no copy was deployed yet");
  // Reads run without --apply too: they are what a dry run is for.
  const handles = (c) => ({ read: wranglerFor(c, { ...io, apply: true }, { noBuild: true }), write: wranglerFor(c, { ...io, apply }, { noBuild: true }) });
  const pool = handles(all[0]), found = d1(pool.read, POOL_DB, `SELECT id, source_key, title, published, first_seen, category FROM items WHERE ${args.url === undefined ? `id = ${args["pool-id"]}` : `url = ${quoted(args.url)}`} ORDER BY id`);
  if (!found.length) throw new Stop("the pool has no such item");
  for (const f of found) log(`pool item ${f.id}, source ${f.source_key}, ${f.category === GONE ? "taken back before" : `published ${f.published ?? "without a date"}, seen ${f.first_seen}`}: ${line(f.title)}`);
  if (found.length > 1) throw new Stop("this address is there under several sources: name the wrong one with --pool-id");
  // The pool first, so that no copy gets it after it was looked at.
  const [item] = found, left = [];
  if (item.category !== GONE) d1(pool.write, POOL_DB, `UPDATE items SET published = '${BEFORE}', first_seen = '${BEFORE}T00:00:00.000Z', category = '${GONE}' WHERE id = ${item.id}`);
  for (const c of all) {
    const more = fromCopy(c, item.id, { ...handles(c), log, apply, now: new Date(io.now?.() ?? Date.now()).toISOString() });
    if (more) left.push(more);
  }
  for (const l of left) log(l);
  if (!apply) log("nothing was changed (--apply)");
  return left.length ? 1 : 0;
}

await runScript(import.meta.url, main);
