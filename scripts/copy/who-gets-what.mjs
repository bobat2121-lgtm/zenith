// Which analyst gets the news of which company: every source that the live feed hands to a private copy, by company and copy, and
// apart from them the sources that can name any company. It only reads, so it has no --apply.
//   node scripts/copy/who-gets-what.mjs --folder=<dir> [--out=<file>]
// --folder: the folder of any copy, or zenith-ops beside them. --out: a file outside every repo, instead of the screen, because the
// answer holds the analysts' lists.
//
// What a source is stands in the copies' sources.json; one that a request found stands in the pool and in the copy that asked. Two
// copies have the same company when it has the same ticker, entity or source with them. A company that several copies get starts with
// "both": that is meant to be so when each has it in its sources.json or its analyst asked for it. What has neither starts with "LOOK".
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { hostOf } from "../../worker/src/domain.js";
import { FEED_DB } from "../feed/deploy.mjs";
import { Stop, copiesUnder, d1, dbNames, gitTreeOf, parseArgs, runScript, topOf, wranglerFor } from "./common.mjs";
import { POOL_DB } from "./pool.mjs";
import { sourceKey } from "./source-key.mjs";

const HOW = { edgar: "SEC filings", mail: "e-mail", sitemap: "site map", html: "web page", rss: "feed", wp_json: "feed", json: "list" };
const LIST = { covered: "covered", aux: "auxiliary", program: "programs" };
const place = (r) => (r.adapter === "edgar" ? HOW.edgar : `${HOW[r.adapter] ?? r.adapter} ${hostOf(r.endpoint)}`);
// Trade press, a wire's topic feed, a program, and a page that is read for some words only: nobody's own source.
const ofAnyone = (s) => ["media", "program"].includes(s.row.status) || s.row.list === "program" || s.row.lane === "program" || s.words;
const groupBy = (list, of) => [...Map.groupBy(list, of).values()];

// subs: the feed's rows { copy_id, source_key, origin, status, words }. lists: { copy: the rows of its sources.json }. added: the
// sources that requests found, as such rows with their key. -> lines
export function report(subs, lists, added = []) {
  const own = new Map(Object.entries(lists).map(([copy, rows]) => [copy, new Map(rows.map((r) => [sourceKey(r), r]))]));
  const any = new Map([...added.map((r) => [r.key, r]), ...[...own.values()].flatMap((m) => [...m])]);
  const all = subs.map((s) => {
    const mine = own.get(s.copy_id)?.get(s.source_key);
    return { ...s, words: Boolean(s.words), row: mine ?? any.get(s.source_key), meant: Boolean(mine) || s.origin === "ask" };
  });
  const look = (some) => (some.every((s) => s.meant) ? "" : "LOOK  ");
  const note = (s) => [s.words && "only what has its words", s.status === "paused" && "paused", s.origin === "ask" && "asked for", !s.meant && "not on its list"].filter(Boolean).map((t) => ` (${t})`).join("");

  // A page that one copy reads for some words and another as the company's own is the company's.
  const known = groupBy(all.filter((s) => s.row), (s) => s.source_key), open = known.filter((some) => some.every(ofAnyone)), one = known.filter((some) => !open.includes(some)).flat();
  const up = new Map(), top = (n) => { while (up.has(n)) n = up.get(n); return n; };
  for (const { source_key: key, row } of one) for (const n of [`entity ${row.entity}`, row.ticker && `ticker ${row.ticker}`].filter(Boolean)) {
    const [a, b] = [top(key), top(n)];
    if (a !== b) up.set(b, a);
  }
  const companies = groupBy(one, (s) => top(s.source_key)).map((some) => {
    const ticker = some.find((s) => s.row.ticker)?.row.ticker, copies = groupBy(some, (s) => s.copy_id);
    return { name: `${some[0].row.name}${ticker ? ` (${ticker})` : ""}`, copies, mark: look(some) || (copies.length > 1 ? "both  " : "") };
  }).sort((a, b) => a.name.localeCompare(b.name, "en"));

  const lines = [`companies: ${companies.length}, with more than one copy: ${companies.filter((c) => c.copies.length > 1).length}`];
  for (const c of companies) {
    lines.push("", `${c.mark}${c.name}`);
    for (const some of c.copies) {
      const on = [...new Set(some.map((s) => LIST[own.get(s.copy_id)?.get(s.source_key)?.list]).filter(Boolean))].join(" and ");
      lines.push(`  ${some[0].copy_id}${on && `, ${on}`}: ${[...new Set(some.map((s) => `${place(s.row)}${note(s)}`))].sort().join(", ")}`);
    }
  }
  lines.push("", `sources that can name any company: ${open.length}`,
    ...open.map((some) => `  ${look(some)}${some[0].row.name}, ${place(some[0].row)}: ${some.map((s) => `${s.copy_id}${note(s)}`).join(", ")}`).sort());
  const unknown = all.filter((s) => !s.row);
  if (unknown.length) lines.push("", `LOOK  on no list and not in the pool: ${unknown.length}`, ...unknown.map((s) => `  ${s.copy_id}: ${s.source_key}${note(s)}`));
  return lines;
}

export async function main(argv, io) {
  const args = parseArgs(argv, { values: ["out"] }), out = args.out === undefined ? null : resolve(args.out);
  if (!args.folder || args.copy) throw new Stop("--folder=<dir> is required, and no --copy: every copy is read");
  if (out && !existsSync(dirname(out))) throw new Stop("--out is in a folder that is not there");
  if (out && gitTreeOf(dirname(out))) throw new Stop("--out is inside a git work tree: the analysts' lists stay outside every repo");
  const copies = copiesUnder(topOf(args.folder)).filter((c) => c.deployed);
  if (!copies.length) throw new Stop("no copy was deployed yet");
  const read = (c, db, sql, o) => d1(wranglerFor(c, { ...io, apply: true }, { noBuild: true }), db, sql, o);
  const lists = Object.fromEntries(copies.map((c) => {
    try { return [c.copy, JSON.parse(readFileSync(join(c.folder, "sources.json"), "utf8")).rows]; } catch { throw new Stop(`${c.copy}: sources.json cannot be read`); }
  }));
  const subs = read(copies[0], FEED_DB, "SELECT copy_id, source_key, origin, status, terms_json IS NOT NULL AS words FROM subscriptions WHERE status <> 'removed' ORDER BY copy_id, source_key");
  const listed = new Set(Object.values(lists).flat().map(sourceKey)), added = [];
  if (subs.some((s) => !listed.has(s.source_key))) {
    // The pool does not say that a source is trade press; the copy that asked for it does.
    const status = new Map(copies.flatMap((c) => {
      const rows = read(c, dbNames(c.copy).core, "SELECT source_key, status_label FROM added_sources", { mayFail: true });
      if (rows.failed && !rows.noTable) throw new Stop(`${c.copy}: its added sources cannot be read`);
      return rows.failed ? [] : rows.map((r) => [r.source_key, r.status_label]);
    }));
    added.push(...read(copies[0], POOL_DB, "SELECT key, adapter, endpoint, name, entity, ticker, lane FROM pool_sources").map((r) => ({ ...r, status: status.get(r.key) })));
  }
  const lines = report(subs, lists, added);
  if (out) writeFileSync(out, `${lines.join("\n")}\n`);
  for (const l of out ? [`written: ${lines.length} lines`] : lines) io.log(l);
  return 0;
}

await runScript(import.meta.url, main);
