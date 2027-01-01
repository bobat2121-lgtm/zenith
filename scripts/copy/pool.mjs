// The source pool, from a copy's side: its rows go in through the pool's own checks, which live in news-monitor
// (scripts/pool-admit.mjs) and are run from a checkout of it. publish.mjs and add-analyst.mjs use this.
//
// A source the pool refuses stops everything before a build, and is named with its reason. One on a website that is
// closed to the pool can never be read there, so its row also moves from sources.json to the folder's cannot-read.md.
// A site map gets in another way: the pool reads it once before it adds it, which only its live registry can do, so the
// loading script takes none. One that the pool has as the list asks is fine here; any other stops with the reason.
// So with a website that the pool's operator holds: a source that the pool has as the list asks stays as it is, unread until
// the hold ends, and a new or changed one is refused.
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
  const admission = await load("src", "pool", "admission.js");
  return { planRows: (await load("scripts", "pool-admit.mjs")).planRows, stateSql: admission.ADMISSION_STATE_SQL, admission };
}

// The refused rows, with the pool's own checks asked again about each site map, which its loading script does not take, and about
// each row on a held website, which it refuses before it looks whether the row is there. -> { left, held }: those that stay
// refused, and those that are there on a held website.
const NO_SCRIPT = "the loading script takes no site map, because the pool reads one once before it adds it: its live registry has to";
async function askAgain(refused, state, { checkRow, admit, parseAdmissionState }) {
  const left = [], held = [];
  for (const r of refused) {
    if (r.reason !== "held" && (r.row.adapter !== "sitemap" || r.reason !== "unsupported")) { left.push(r); continue; }
    const checked = await checkRow(r.row, { origin: "onboarding", adapters: [r.row.adapter] });
    if (checked.refused) { left.push({ row: r.row, ...checked.refused }); continue; }
    const at = parseAdmissionState(state), { action, reason, detail } = admit(checked.row, at);
    // "move": there as well, on a part of the pool that is off.
    if (reason === "held" && ["none", "move"].includes(admit(checked.row, { ...at, holds: [] }).action)) held.push(r.row);
    else if (action === "refuse") left.push({ row: r.row, reason, detail });
    else if (action === "insert") left.push({ row: r.row, reason: "unsupported", detail: `${NO_SCRIPT} add it first` });
    else if (action !== "none") left.push({ row: r.row, reason: "unsupported", detail: `${NO_SCRIPT} start it again: it is stopped, on a slower lane, or on a part of the pool that is off` });
  }
  return { left, held };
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
  const { planRows, stateSql, admission } = await poolCode(newsMonitor);
  mkdirSync(join(folder, "out"), { recursive: true });
  const wrangler = wranglerFor(opened, io, { noBuild: true });
  const state = d1(wrangler, POOL_DB, stateSql), { sql, refused: notTaken, counts, crowded } = await planRows(rows, state);
  const { left: refused, held } = await askAgain(notTaken, state, admission), unchanged = counts.unchanged + notTaken.length - refused.length;
  for (const { row, reason, detail } of refused) io.log(`refused  ${row.name}, ${row.endpoint || "SEC filings"}: ${reason} (${detail})`);
  for (const row of held) io.log(`held     ${row.name}, ${row.endpoint || "SEC filings"}: in the pool already, and not read while it is held`);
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
  io.log(`${copy}: ${rows.length} sources in the pool (${counts.added} new, ${counts.restarted} started again, ${counts.raised} read more often, ${unchanged} as they were)`);
}
