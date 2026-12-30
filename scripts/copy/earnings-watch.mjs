// The companies whose results a copy writes cards about, made from the analyst's folder and put into the running copy.
//   node scripts/copy/earnings-watch.mjs --copy=<id> --folder=<dir> [--only=<ticker>] [--apply]
// Coverage is every covered company, named as its sheet names it. Auxiliary is every other public company of sources.json,
// once, and never one that is covered. Each row holds the ticker, the SEC number, the company's source keys, its short
// names (company_names in rubric/key-accounts.json), the websites its own releases come from (its release pages and its own
// newsroom, whichever covered lane reads them; never a release site, release-sites.mjs, and never one that is not opened), and where its calls'
// transcripts are:
//   transcript_listing in sources.json    its home listing abroad
//   a US exchange in names.json           its ticker
//   OTC or no exchange there, or no US ticker    nothing: its cards come from the releases alone. Each such name is printed,
//                                         until its home listing is found on its own investor page, confirmed by a person
//                                         and written into sources.json
// "transcripts": "none" in copy.json gives no company one.
// Without --apply it prints the list and sends nothing. With it: the address must answer as this copy's Worker before the
// admin token is sent; companies that left the lists are switched off (their cards stay), the rest is written over what is
// there and switched on, and the last seven days are read again. EARNINGS may still be off.
//   --only   every other company is left switched off, for a first look at one. Run it again without --only for all of them;
//            a publish does that only when it changes something.
// add-analyst.mjs (--from=earnings) runs it first; while EARNINGS is on, publish.mjs after each publish that changes something, and
// restore.mjs at its end.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Stop, openCopy, parseArgs, runScript, workerName } from "./common.mjs";
import { buildSources, keyAccountsOf } from "./gen-sources.mjs";
import { sourceKey } from "./source-key.mjs";
import { isOwnAddress } from "./smoke.mjs";
import { MAX_IR_HOSTS, MAX_UPSERT_ROWS, RESCAN_MAX_HOURS, sheetIdentity } from "../../worker/src/earnings-admin.js";
import { irHostValid } from "../../worker/src/earnings-net.js";
import { regDomain } from "../../worker/src/domain.js";
import { headlineOnly, hostClosed } from "../../worker/src/no-open.js";

const TIMEOUT_MS = 30_000;
const PIPELINES = ["coverage", "aux"];

const cikOf = (v) => (/^\d{1,10}$/.test(String(v ?? "")) ? String(v).padStart(10, "0") : null);
const hostOf = (r) => { try { return new URL(r.endpoint).hostname.toLowerCase().replace(/^www\./, ""); } catch { return null; } };

// The websites a company's own releases come from: the whole domain, as the main Zenith has it, or the one host when
// another company of the list has a page on the same domain. None that is shared, or that is a wire's or a news site's. On a
// website of many companies the channel is one host already, or a path, which no host can stand for.
function hostsOf(own, rows, channels, noOpen) {
  const others = rows.filter((r) => r.entity !== own[0]?.entity), out = new Set();
  const free = (h) => irHostValid(h, { tenants: true }) && !hostClosed(h, noOpen) && !others.some((r) => { const o = hostOf(r); return o && (o === h || o.endsWith(`.${h}`)); });
  for (const r of own) {
    const at = channels[sourceKey(r)];
    if (!at || at.includes("/") || headlineOnly({ source_key: sourceKey(r), url: r.endpoint }, noOpen)) continue;
    const h = [at, regDomain(at) === at ? hostOf(r) : null].find((x) => x && free(x));
    if (h) out.add(h);
  }
  return [...out].sort().slice(0, MAX_IR_HOSTS);
}

// opened: openCopy's answer. -> { rows, without: [{ name, why }], unsure: [name] }. rows: what watch_upsert takes.
// without: no transcript source. unsure: the ticker is taken as a US one, because names.json does not have the company.
export function watchList({ copy, folder, config, sources }) {
  const { catalog, tickers, noOpen } = buildSources({ copy, rows: sources, keyAccounts: keyAccountsOf(folder), neverOpen: config.never_open }), channels = catalog["covered.json"].channels;
  const file = join(folder, "names.json"), short = keyAccountsOf(folder).company_names ?? {};
  let known;
  try { known = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")).names ?? [] : []; } catch { throw new Stop("names.json is not valid JSON"); }
  const without = [], unsure = [];

  const make = (pipeline, subject, own, { sheet = {}, aliases = [], release }) => {
    const symbol = own.find((r) => r.ticker)?.ticker ?? null, number = sheet.cik ?? cikOf(own.find((r) => r.adapter === "edgar")?.config.cik);
    const name = known.find((n) => (number ? n.cik === number : symbol && [n.ticker, ...(n.tickers ?? [])].includes(symbol)));
    const ticker = symbol ?? name?.ticker ?? null, cik = number ?? name?.cik ?? null;
    const row = { pipeline, subject, display_name: (sheet.display_name ?? own[0].name).slice(0, 120), ticker, cik, source_keys: own.map(sourceKey).sort(), aliases,
      ir_hosts: hostsOf(own.filter(release), sources, channels, noOpen), transcript_source: null };
    const home = own.find((r) => r.transcript_listing)?.transcript_listing;
    const none = (why) => without.push({ name: `${row.display_name}${ticker ? ` (${ticker})` : ""}`, why });
    if (config.transcripts === "none") return row;
    if (home) row.transcript_source = `stockanalysis:${home}`;
    else if (!ticker) none("no ticker");
    else if (name && (!name.exchange || name.exchange === "OTC")) none(name.exchange ? "traded over the counter in the US" : "no US exchange");
    else if (!name && !/^[A-Z]{1,5}$/.test(ticker)) none("no US ticker");
    else { row.transcript_source = `stockanalysis:${ticker.toLowerCase()}`; if (!name) unsure.push(`${row.display_name} (${ticker})`); }
    return row;
  };
  // A company's own page: no SEC row, and no feed that is filtered by words.
  const page = (r) => r.adapter !== "edgar" && !r.terms;
  const rows = tickers.map((t) => {
    const sheet = join(folder, "rubric", "companies", `${t}.md`);
    return make("coverage", t, sources.filter((r) => r.list === "covered" && r.ticker === t),
      { sheet: existsSync(sheet) ? sheetIdentity(readFileSync(sheet, "utf8")) : {}, aliases: short[t] ?? [], release: (r) => ["covered_release", "covered_wire"].includes(r.lane) && page(r) });
  });
  const taken = new Set(rows.map((r) => r.cik).filter(Boolean)); // gen-sources.mjs has refused a covered entity or ticker here
  const other = Map.groupBy(sources.filter((r) => r.list === "aux" && r.status === "public"), (r) => r.entity);
  for (const [entity, own] of [...other].sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (own.some((r) => r.adapter === "edgar" && taken.has(cikOf(r.config.cik)))) continue;
    rows.push(make("aux", entity, own, { release: page }));
  }
  return { rows, without, unsure };
}

// The admin route of the running copy, once its address has answered as its Worker. -> (method, query, body) => the answer
async function adminOf({ copy, folder, config }, io) {
  const worker = workerName(config), origin = String(config.origin ?? "").replace(/\/+$/, "");
  if (!isOwnAddress(origin, worker)) throw new Stop(`copy.json's origin is not ${copy}'s address: it must be https://${worker}.<...>`);
  let token;
  try { token = JSON.parse(readFileSync(join(folder, "secrets.local.json"), "utf8")).ADMIN_TOKEN; } catch { /* said below */ }
  if (typeof token !== "string") throw new Stop("secrets.local.json does not hold the copy's tokens");
  const ask = (path, init = {}) => io.fetch(`${origin}${path}`, { redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS), ...init });
  const health = await ask("/health");
  await health.arrayBuffer();
  if (health.status !== 200 || health.headers.get("x-zenith-copy") !== worker) throw new Stop(`${copy}'s address does not answer as its Worker (${health.status}): no token was sent`);
  return async (method, query, body) => {
    const r = await ask(`/v1/admin/earnings${query}`, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const said = await r.json().catch(() => null);
    if (r.status === 200 && said) return said;
    const first = said?.errors?.[0], row = first && body?.rows?.[first.index];
    throw new Stop(`the watch list was not taken (${r.status}): ${row ? `${row.pipeline} ${row.subject}: ${first.error}` : said?.error ?? "no answer that can be read"}`);
  };
}

// The list, put into the running copy. Said as in the header. -> the rows
export async function putWatch(opened, io, { only = null } = {}) {
  const { copy, config } = opened, { rows, without, unsure } = watchList(opened);
  if (only && !rows.some((r) => r.pipeline === "coverage" && r.subject === only)) throw new Stop(`--only=${only} is no covered company of ${copy}`);
  const send = rows.map((r) => ({ ...r, enabled: !only || (r.pipeline === "coverage" && r.subject === only) }));
  const count = (p) => rows.filter((r) => r.pipeline === p).length;
  io.log(`${copy}: results are watched for ${count("coverage")} covered and ${count("aux")} other companies${only ? `, and only ${only} is switched on` : ""}`);
  if (!io.apply) for (const r of send) io.log(`  ${r.enabled ? "on " : "off"}  ${r.pipeline} ${r.subject}  ${r.display_name}  CIK ${r.cik ?? "none"}  ${r.transcript_source ?? "releases only"}  ${r.ir_hosts.join(", ") || "no website of its own"}`);
  if (config.transcripts === "none") io.log("no company gets call transcripts (transcripts in copy.json)");
  for (const w of without) io.log(`releases only: ${w.name}: ${w.why}, and no transcript_listing in sources.json`);
  if (unsure.length) io.log(`not in names.json, so taken as listed in the US: ${unsure.join(", ")}`);
  if (!io.apply) { io.log("nothing was sent (--apply)"); return rows; }

  const admin = await adminOf(opened, io);
  const keep = new Set(rows.map((r) => `${r.pipeline} ${r.subject}`));
  const gone = (await admin("GET", "?view=watch")).filter((w) => w.enabled && !keep.has(`${w.pipeline} ${w.subject}`));
  for (const { pipeline, subject } of gone) await admin("POST", "", { action: "watch_disable", pipeline, subject });
  let changed = 0;
  for (let i = 0; i < send.length; i += MAX_UPSERT_ROWS) changed += (await admin("POST", "", { action: "watch_upsert", rows: send.slice(i, i + MAX_UPSERT_ROWS) })).upserted;
  for (const pipeline of PIPELINES) await admin("POST", "", { action: "rescan", pipeline, hours: RESCAN_MAX_HOURS });
  io.log(`${copy}: ${changed} of them new or changed, ${gone.length} switched off${gone.length ? ` (${gone.map((w) => w.display_name).join(", ")})` : ""}. The last ${RESCAN_MAX_HOURS / 24} days are read again`);
  return rows;
}

export async function main(argv, io) {
  const args = parseArgs(argv, { values: ["only"], flags: ["apply"] });
  await putWatch(openCopy(args), { ...io, apply: io.apply ?? Boolean(args.apply) }, { only: args.only });
  return 0;
}

await runScript(import.meta.url, main);
