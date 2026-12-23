// The source pool, from a copy's side: its rows go in through the pool's own checks, which live in news-monitor
// (scripts/pool-admit.mjs) and are run from a checkout of it. publish.mjs and add-analyst.mjs use this.
//
// A source the pool refuses stops everything before a build, and is named with its reason. One on a website that is
// closed to the pool can never be read there, so its row also moves from sources.json to the folder's cannot-read.md.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { REPO, Stop, d1, jsonText, wranglerFor } from "./common.mjs";
import { sourceKey } from "./source-key.mjs";

export const POOL_DB = "news-pool-db";
// Beside the zenith checkout, as for sync-covered.mjs; --news-monitor names another.
export const NEWS_MONITOR = join(REPO, "..", "news-monitor-repo");

async function poolCode(newsMonitor) {
  const load = (...path) => import(pathToFileURL(join(newsMonitor, ...path)).href);
  if (!existsSync(join(newsMonitor, "scripts", "pool-admit.mjs"))) throw new Stop(`no source pool in ${newsMonitor}: give a news-monitor checkout with --news-monitor=<dir>`);
  return { planRows: (await load("scripts", "pool-admit.mjs")).planRows, stateSql: (await load("src", "pool", "admission.js")).ADMISSION_STATE_SQL };
}

const every = (minutes) => (minutes < 120 ? `${minutes} minutes` : `${Math.round(minutes / 6) / 10} hours`);
// The crowded websites that this copy reads, one line each: how much less often its own sources there are read.
export function crowdedLines(crowded, keys) {
  const own = new Set(keys);
  return crowded.flatMap(({ website, slower }) => {
    const groups = new Map();
    for (const s of slower) if (own.has(s.key)) groups.set(`${s.from} ${s.to}`, { ...s, n: (groups.get(`${s.from} ${s.to}`)?.n ?? 0) + 1 });
    if (!groups.size) return [];
    return [`crowded  ${website}: ${[...groups.values()].sort((a, b) => a.from - b.from).map((g) => `${g.n} source${g.n === 1 ? "" : "s"} read every ${every(g.to)} instead of ${every(g.from)}`).join(", ")}`];
  });
}

// Refused rows on closed websites: out of sources.json, into cannot-read.md. -> how many.
function moveClosed(folder, refused) {
  const closed = new Map(refused.filter((r) => r.reason === "closed_site").map((r) => [r.row.key, r]));
  if (!closed.size) return 0;
  const file = join(folder, "sources.json"), list = JSON.parse(readFileSync(file, "utf8"));
  list.rows = list.rows.filter((row) => !closed.has(sourceKey(row)));
  const lines = [...closed.values()].map(({ row }) => `- ${row.name}${row.ticker ? ` (${row.ticker})` : ""}: ${row.endpoint}, a website the collector may not read`);
  appendFileSync(join(folder, "cannot-read.md"), `${existsSync(join(folder, "cannot-read.md")) ? "" : "# Sources that cannot be read\n\n"}${lines.join("\n")}\n`);
  writeFileSync(file, jsonText(list));
  return closed.size;
}

// Puts out/pool-rows.json's rows into the pool. checkOnly: the checks alone, and nothing is written there.
export async function admitToPool(opened, io, rows, { checkOnly = false, newsMonitor = NEWS_MONITOR } = {}) {
  const { copy, folder } = opened;
  const { planRows, stateSql } = await poolCode(newsMonitor);
  mkdirSync(join(folder, "out"), { recursive: true });
  const wrangler = wranglerFor(opened, io, { noBuild: true });
  const { sql, refused, counts, crowded } = await planRows(rows, d1(wrangler, POOL_DB, stateSql));
  for (const { row, reason, detail } of refused) io.log(`refused  ${row.name}, ${row.endpoint || "SEC filings"}: ${reason} (${detail})`);
  if (refused.length) {
    const moved = moveClosed(folder, refused), left = refused.length - moved;
    throw new Stop([`the pool refused ${refused.length} of ${rows.length} sources, so nothing was loaded or built`,
      moved ? `${moved} on closed websites moved from sources.json to cannot-read.md` : "", `${left ? `${moved ? "Put the others" : "Put them"} right in sources.json, then run` : "Run"} this again`].filter(Boolean).join(". "));
  }
  for (const l of crowdedLines(crowded, rows.map((r) => r.key))) io.log(l);
  if (checkOnly) { io.log(`${copy}: the pool would take all ${rows.length} sources. Nothing was written there`); return; }
  if (sql.length) {
    const file = join(folder, "out", "pool-admit.sql");
    writeFileSync(file, `${sql.join("\n")}\n`);
    wrangler(["d1", "execute", POOL_DB, "--remote", "--yes", "--file", file]);
  }
  io.log(`${copy}: ${rows.length} sources in the pool (${counts.added} new, ${counts.restarted} started again, ${counts.raised} read more often, ${counts.unchanged} as they were)`);
}
