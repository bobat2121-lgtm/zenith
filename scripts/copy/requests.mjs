// What waits on the Add news tab of every private copy, for the daily look, and two answers to it.
//   node scripts/copy/requests.mjs --folder=<dir> [--copy=<id>] [--apply]
//       Reads and prints, copy by copy: open requests with their age and state, requests for a company, a covered company's own
//       pages that a request found and the copy's list lacks, the sources that are on, and articles sent in the last seven
//       days. At the end the sites that could not be read, of all copies together and without who asked.
//   ... --copy=<id> --done=<request number> --answer=added|already|cannot [--apply]
//       Closes one request for a company. The analyst reads one of three fixed sentences (worker/src/portal-ask.js).
//   ... --try-again [--copy=<id>] [--apply]
//       After the collector has learned to read more sites: places that could not be read are tried by the next tick.
// --folder: the folder of any copy, or zenith-ops beside them. Without --apply the commands are printed and nothing runs. What it
// prints holds what analysts typed: it stays on this computer.
import { Stop, copiesUnder, d1, dbNames, parseArgs, requireSealed, runScript, topOf, wranglerFor } from "./common.mjs";

export const ANSWERS = Object.freeze(["added", "already", "cannot"]);
const DAY = 86_400_000;
const OPEN = "r.cancelled_at IS NULL AND r.kind != 'list'";
// One command a copy: each part is a list as JSON.
const REPORT = (week) => `SELECT
  (SELECT json_group_array(json_object('id', r.id, 'at', r.created_at, 'read', r.read_state, 'state', r.state, 'search', x.state)) FROM ask_requests r LEFT JOIN ask_extend x ON x.request_id = r.id
    WHERE ${OPEN} AND (r.read_state IN ('reading', 'needs_text') OR r.state IN ('queued', 'stuck') OR x.state IN ('finding', 'waiting', 'ready', 'leased', 'applying', 'nothing'))) AS open,
  (SELECT json_group_array(json_object('id', r.id, 'at', r.created_at, 'text', r.input)) FROM ask_requests r WHERE r.kind = 'list' AND r.state != 'done' AND r.cancelled_at IS NULL) AS companies,
  (SELECT json_group_array(json_object('key', s.source_key, 'name', s.name, 'host', s.host, 'adapter', s.adapter, 'lane', s.lane, 'state', s.state, 'address', json_extract(t.source_json, '$.source.endpoint')))
    FROM added_sources s LEFT JOIN ask_tested t ON t.request_id = s.tested_request AND t.n = s.tested_n) AS sources,
  (SELECT COUNT(*) FROM ask_requests r WHERE r.kind != 'list' AND r.created_at >= '${week}') AS week,
  (SELECT json_group_array(json_object('host', json_extract(t.source_json, '$.host'), 'why', t.reason)) FROM ask_tested t JOIN ask_requests r ON r.id = t.request_id WHERE t.result = 'failed') AS unread`;
const AGAIN = [
  "UPDATE ask_tested SET next_at = '{now}' WHERE result = 'failed'",
  "UPDATE ask_extend SET next_at = '{now}' WHERE state = 'nothing'",
];

const age = (iso, now) => { const h = Math.max(0, Math.round((now - Date.parse(iso)) / 3_600_000)); return h < 48 ? `${h} h` : `${Math.round(h / 24)} days`; };
const stateOf = (r) => (r.read === "needs_text" ? "waits for its text or headline" : r.read === "reading" ? "being read" : r.state === "stuck" ? "not graded" : r.state === "queued" ? "waits for its grade" : `search: ${r.search}`);
const line = (s) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, 200);

function print(copy, row, log, now) {
  const of = (k) => JSON.parse(row[k] ?? "[]"), sources = of("sources"), on = sources.filter((s) => s.state === "live");
  const number = (id) => `${copy}-R${id}`;
  log(`${copy}: ${row.week} articles sent in seven days, ${on.length} added sources on`);
  for (const r of of("open")) log(`  open ${number(r.id)}, ${age(r.at, now)}: ${stateOf(r)}`);
  for (const r of of("companies")) log(`  company ${number(r.id)}, ${age(r.at, now)}: ${line(r.text)}`);
  // Its own lane says that the page is a covered company's (ask-find.js): it belongs on the copy's list.
  for (const s of on.filter((x) => x.lane === "aux_fast")) log(`  a covered company's own page, not on the list yet: ${line(s.name)}, ${s.address ?? s.host ?? s.key}`);
  return of("unread");
}

export async function main(argv, io) {
  const args = parseArgs(argv, { values: ["done", "answer"], flags: ["apply", "try-again"] }), now = io.now?.() ?? Date.now();
  if (!args.folder) throw new Stop("--folder=<dir> is required");
  const closing = args.done !== undefined || args.answer !== undefined, x = { ...io, apply: io.apply ?? Boolean(args.apply) };
  if (closing && args["try-again"]) throw new Stop("one of the two at a time");
  if (closing) {
    if (!args.copy) throw new Stop("--copy=<id> is required with --done");
    if (!/^[1-9]\d{0,8}$/.test(args.done ?? "")) throw new Stop("--done=<request number> is required, such as --done=5");
    if (!ANSWERS.includes(args.answer)) throw new Stop(`--answer must be one of ${ANSWERS.join(", ")}`);
  }
  const all = copiesUnder(topOf(args.folder)).filter((c) => c.deployed && (!args.copy || c.copy === args.copy));
  if (!all.length) throw new Stop(args.copy ? `${args.copy} is not a copy that was deployed` : "no copy was deployed yet");
  const unread = new Map();
  let wrong = 0;
  for (const c of all) {
    const wrangler = wranglerFor(c, x, { noBuild: true }), db = dbNames(c.copy).core;
    if (closing) {
      requireSealed(wrangler, c.copy);
      const id = Number(args.done), at = new Date(now).toISOString();
      const rows = d1(wrangler, db, `SELECT kind, state FROM ask_requests WHERE id = ${id}`);
      if (rows && rows[0]?.kind !== "list") throw new Stop(`${c.copy}-R${id} is no request for a company`);
      if (rows && rows[0].state === "done") throw new Stop(`${c.copy}-R${id} is done already`);
      // The event first: a run that ends in between is done again and only adds a second one.
      d1(wrangler, db, `INSERT INTO ask_events (request_id, at, actor, event, detail_json) VALUES (${id}, '${at}', 'owner', 'answered', '{"answer":"${args.answer}"}')`);
      d1(wrangler, db, `UPDATE ask_requests SET state = 'done', updated_at = '${at}' WHERE id = ${id} AND kind = 'list'`);
      if (x.apply) io.log(`${c.copy}-R${id} is done: ${args.answer}`);
      continue;
    }
    if (args["try-again"]) {
      requireSealed(wrangler, c.copy);
      for (const sql of AGAIN) d1(wrangler, db, sql.replace("{now}", new Date(now).toISOString()));
      if (x.apply) io.log(`${c.copy}: the places that could not be read are due`);
      continue;
    }
    const rows = d1(wrangler, db, REPORT(new Date(now - 7 * DAY).toISOString()), { mayFail: true });
    if (rows === null) continue;
    if (rows.failed) { wrong += rows.noTable ? 0 : 1; io.log(`${c.copy}: ${rows.noTable ? "runs a version without the tables of the search" : "cannot be read"}`); continue; }
    for (const u of print(c.copy, rows[0], io.log, now)) {
      const site = `${u.host ?? "sec.gov"} (${u.why ?? "unreadable"})`;
      unread.set(site, (unread.get(site) ?? 0) + 1);
    }
  }
  if (unread.size) io.log(`sites that could not be read: ${[...unread.keys()].sort().join(", ")}`);
  return wrong ? 1 : 0;
}

await runScript(import.meta.url, main);
