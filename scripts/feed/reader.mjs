// The copies' reading of the call transcripts' website, by hand. The feed has no address, so this goes to zenith-feed-db
// through Wrangler. The main Zenith's own reading is never touched here.
//   node scripts/feed/reader.mjs status                      what the desk holds; runs without --apply
//   node scripts/feed/reader.mjs pause [--apply]             stops the copies' reading: no request, robots.txt and pasted
//                                                            links included. They still get the pages the feed holds
//   node scripts/feed/reader.mjs resume [--apply]            lets them read. It is stopped from the start; refused while a
//                                                            made-up page is left
//   node scripts/feed/reader.mjs page --put <folder> [--apply]   stores a made-up list and call page of one company, for the
//                                                            test copies a00 and a99 only
//   node scripts/feed/reader.mjs page --clear [--apply]      removes every made-up page
// Without --apply it prints the command and changes nothing.
//
// The folder of a made-up page: page.json { "source": "stockanalysis:tst", "path": "1-tst-q3-2026" }, where path is the last
// part of the call page's address; list.html, in which the site's reader finds that call; call.html, a full transcript.
// Both go through the reader's own parsers, and one that they cannot read stops the script.
//
// A pause or a block ends by itself or with host_resume in the main Zenith, not here.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { REPO, Stop, jsonOf, runScript, unknownArgument } from "../copy/common.mjs";
import { FEED_DB, wranglerOf } from "./deploy.mjs";
import { readPage } from "../../feed/src/transcripts.js";
import { indexUrl, slugOf } from "../../worker/src/transcript-pages.js";

const STATEMENT_MAX = 90_000; // bytes; D1 takes 100,000
const HOUR = 3_600_000;
const NO_TEST_PAGE = "NOT EXISTS (SELECT 1 FROM transcript_pages WHERE test = 1)";
export const SQL = {
  desk: "SELECT * FROM desk WHERE id = 1",
  requests: "SELECT kind, at, ended_at FROM desk_requests ORDER BY at",
  pages: "SELECT kind, test, COUNT(*) AS n, MAX(read_at) AS last FROM transcript_pages GROUP BY kind, test ORDER BY test, kind",
  pause: "UPDATE desk SET stopped = 1 WHERE id = 1",
  // In one statement: a page that is stored meanwhile keeps the reading stopped.
  resume: `UPDATE desk SET stopped = 0 WHERE id = 1 AND ${NO_TEST_PAGE}`,
  clear: "DELETE FROM transcript_pages WHERE test = 1",
  after: "SELECT stopped, (SELECT COUNT(*) FROM transcript_pages WHERE test = 1) AS test_pages FROM desk WHERE id = 1",
};
const q = (v) => (v == null ? "NULL" : typeof v === "number" ? String(v) : `'${String(v).replace(/'/g, "''")}'`);

// The rows of the first statement, or null without apply.
function sql(wrangler, text) {
  const r = wrangler(["d1", "execute", FEED_DB, "--remote", "--yes", "--json", "--command", text], { mayFail: true });
  if (r === null) return null;
  if (r.status !== 0) {
    if (/no such table/i.test(`${r.stdout}${r.stderr}`)) throw new Stop("the feed's database has no desk yet: deploy the feed first (scripts/feed/deploy.mjs)");
    throw new Stop("the feed's database did not answer; read the status before running this again");
  }
  const a = jsonOf(r);
  return (Array.isArray(a) ? a[0] : a)?.results ?? [];
}

// The two rows of a made-up page, as the reader itself would have stored them.
export function madeUpPage(folder, now) {
  const read = (name) => { try { return readFileSync(join(folder, name), "utf8"); } catch { throw new Stop(`${name} is missing in the folder of --put`); } };
  let page;
  try { page = JSON.parse(read("page.json")); } catch (e) { throw e instanceof Stop ? e : new Stop("page.json is not valid JSON"); }
  const slug = slugOf(page?.source);
  if (!slug) throw new Stop('page.json: source must be such as "stockanalysis:tst"');
  if (!/^\d{1,9}-[a-z0-9-]{1,80}$/.test(page.path ?? "")) throw new Stop('page.json: path must be such as "1-tst-q3-2026"');
  const listUrl = indexUrl(slug), callUrl = `${listUrl}${page.path}/`;
  const list = readPage("list", slug, read("list.html")), entry = JSON.parse(list[1]).find((e) => e.url === callUrl);
  if (!entry) throw new Stop("list.html names no call at the path of page.json");
  const call = readPage("call", slug, read("call.html"));
  if (call[0] !== "ok") throw new Stop("call.html holds no full transcript that the reader can read");
  if (call[3] !== entry.label || call[4] !== entry.date) throw new Stop("call.html and list.html give the call another name or date");
  const at = new Date(now).toISOString();
  return [["list", listUrl, list], ["call", callUrl, call]].map(([kind, url, cols]) => {
    const values = [url, 1, kind, at, at, cols[0], url, ...cols.slice(1)].map(q).join(", ");
    return "INSERT INTO transcript_pages (url, test, kind, read_at, good_at, status, final_url, calls_json, title, h1, call_date, body, full_chars, truncated)\n"
      + `VALUES (${values})\nON CONFLICT (url, test) DO UPDATE SET `
      + "read_at = excluded.read_at, good_at = excluded.good_at, status = excluded.status, final_url = excluded.final_url, calls_json = excluded.calls_json, title = excluded.title, h1 = excluded.h1, "
      + "call_date = excluded.call_date, body = excluded.body, full_chars = excluded.full_chars, truncated = excluded.truncated;\n";
  }).map((s) => { if (Buffer.byteLength(s) > STATEMENT_MAX) throw new Stop("the made-up page is too long for one statement: shorten it"); return s; });
}

export function statusLines(d, requests, pages, now) {
  const ago = (at) => (at ? `${at} (${Math.round((now - Date.parse(at)) / 60_000)} min ago)` : "never");
  const pause = (until, reason) => (until && Date.parse(until) > now ? `until ${until}${reason ? ` (${reason})` : ""}` : "none");
  const inHour = requests.filter((r) => Date.parse(r.ended_at ?? r.at) >= now - HOUR), n = (kind) => inHour.filter((r) => r.kind === kind).length;
  const test = pages.filter((p) => p.test === 1).reduce((sum, p) => sum + p.n, 0);
  return [
    `the copies' reading: ${d.stopped ? "stopped by hand (reader.mjs resume starts it)" : "on"}`,
    `requests in the last 60 minutes: ${inHour.length} (main Zenith ${n("owner")}, coverage ${n("coverage")}, auxiliary ${n("aux")}, pasted links ${n("paste")})`,
    `pause of the main Zenith: ${pause(d.owner_paused_until, d.owner_pause_reason)}`,
    `the desk's own pause: ${pause(d.own_paused_until, d.own_pause_reason)}`,
    `after the last block: ${d.level_at ? `${d.level} an hour, step ${d.step}, at ${d.level_at}, seen by ${d.level_by === "owner" ? "the main Zenith" : "the copies' reader"}` : "no block yet"}`,
    `last check-in of the main Zenith: ${ago(d.here_at)}`,
    ...(d.serve_from && Date.parse(d.serve_from) > now ? [`the copies are served again from ${d.serve_from}`] : []),
    ...(d.waiting_since ? [`the main Zenith has heard only "wait" since ${ago(d.waiting_since)}`] : []),
    ...(d.coverage_mark_at ? [`last coverage look without a slot: ${ago(d.coverage_mark_at)}`] : []),
    `pages: ${pages.filter((p) => p.test === 0).map((p) => `${p.n} ${p.kind}, last read ${p.last}`).join("; ") || "none"}`,
    `made-up pages: ${test || "none"}`,
  ];
}

const USAGE = "say one of: status, pause, resume, page --put <folder>, page --clear";
function argsOf(argv) {
  const [what, ...rest] = argv, out = { what };
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === "--apply") out.apply = true;
    else if (what === "page" && a === "--clear") out.clear = true;
    else if (what === "page" && a === "--put" && rest[i + 1] && !rest[i + 1].startsWith("--")) out.put = rest[++i];
    else if (what === "page" && a.startsWith("--put=") && a.length > 6) out.put = a.slice(6);
    else throw new Stop(`${unknownArgument(a)}; ${USAGE}`);
  }
  if (!["status", "pause", "resume", "page"].includes(what) || (what === "page" && Boolean(out.put) === Boolean(out.clear))) throw new Stop(USAGE);
  return out;
}

export function main(argv, io) {
  const args = argsOf(argv), now = io.now ?? Date.now(), cwd = join(REPO, "feed");
  const read = wranglerOf({ ...io, apply: true }, cwd), wrangler = wranglerOf({ ...io, apply: io.apply ?? Boolean(args.apply) }, cwd);
  if (args.what === "status") {
    const [d] = sql(read, SQL.desk);
    for (const line of statusLines(d, sql(read, SQL.requests), sql(read, SQL.pages), now)) io.log(line);
    return 0;
  }
  if (args.put) {
    const text = madeUpPage(resolve(args.put), now).join("\n");
    const dir = mkdtempSync(join(tmpdir(), "zenith-reader-")), file = join(dir, "page.sql");
    try {
      writeFileSync(file, text);
      wrangler(["d1", "execute", FEED_DB, "--remote", "--yes", "--file", file]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  } else sql(wrangler, args.clear ? SQL.clear : SQL[args.what]);
  const after = sql(wrangler, SQL.after);
  if (after === null) { io.log("nothing ran (--apply)"); return 0; }
  const { stopped, test_pages: left } = after[0];
  if (args.what === "resume" && stopped) throw new Stop(left ? `${left} made-up pages are left: remove them first (reader.mjs page --clear)` : "the reading did not start");
  if (args.what === "pause" && !stopped) throw new Stop("the reading did not stop");
  io.log(`the copies' reading is ${stopped ? "stopped" : "on"}; made-up pages: ${left || "none"}`);
  return 0;
}

await runScript(import.meta.url, main);
