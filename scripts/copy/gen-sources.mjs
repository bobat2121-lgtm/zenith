// One list of sources in, everything a private copy of Zenith needs out. The list is the copy folder's sources.json:
// { "rows": [{ name, entity, ticker, list, status, lane, adapter, endpoint, config, affects, role, terms, insider_buys,
// transcript_listing, headline_only, closed_site }] }.
// insider_buys (0 or 1, may be left out: 0) is for a covered company's SEC row: 1 keeps its insiders' open-market
// purchases, which the pool drops otherwise. resolve-names.mjs sets it.
// transcript_listing ("<exchange>/<TICKER>", such as tsx/TST, may be left out) is for a public company whose home listing is
// abroad: its calls' transcripts are found there. One row of the company is enough; earnings-watch.mjs reads it.
// headline_only (true, or left out) is for a source whose website allows its headlines and not the pages they link to: the copy
// never opens those pages for this source's items, on any host (worker/src/no-open.js). The list page or feed itself is still read. never_open in
// copy.json closes a host for every source. Not for an SEC row.
// closed_site (a host, may be left out) is a website that this row needs closed: the build stops unless never_open has it.
//   buildSources  ->  the rows for the source pool, the copy's subscriptions, the six catalog files its Worker
//                     imports, what it never opens, and the rivals map. Company, status, role and covered names come straight from each
//                     row and never from words in a key, and a row that cannot be used stops the build: no row is
//                     ever dropped in silence.
// adapter json is an official list in JSON, sitemap a website's own site map: reader-settings.mjs has their config.
// adapter mail is an e-mail list that zenith-mail files in the pool under this row's key (README, "E-mail lists"). endpoint is the
// list's own page and only names it: nobody reads it, so the row is a subscription and in the catalog, and never a row of the pool, which
// would read that page. Such a list is there for a website no program may read, so headline_only has to stand on it, or closed_site.
// mail-lists.mjs prints the row of a company's list.
// Run alone it writes the copy's out/pool-rows.json and out/subscriptions.json, and prints counts only:
//   node scripts/copy/gen-sources.mjs --copy=<id> --folder=<dir> --start=<ISO time>
// --start is the moment of onboarding. Each new source starts 14 days before it; a source already in
// out/subscriptions.json keeps its own dates, so adding one never moves the others'.
// build.mjs calls the same function for the catalog, and refuses to build when out/pool-rows.json differs from what
// the list gives now.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildMediaAccounts, buildPlaces, isRecordSource, ROLES } from "../sync-covered.mjs";
import { headlineOnly, hostClosed } from "../../worker/src/no-open.js";
import { hostOf } from "../../worker/src/domain.js";
import { ownChannels } from "./release-sites.mjs";
import { settingsProblem } from "./reader-settings.mjs";
import { sourceKey, canonicalConfig, canonicalEndpoint } from "./source-key.mjs";
import { LANES, isLane } from "./lanes.mjs";
import { openCopy, parseArgs, runScript, Stop, jsonText } from "./common.mjs";

export const LISTS = ["covered", "aux", "program"];
export const STATUSES = ["public", "private", "program", "media"];
export const ADAPTERS = ["edgar", "rss", "wp_json", "html", "json", "sitemap", "mail"];
const FIELDS = ["name", "entity", "ticker", "list", "status", "lane", "adapter", "endpoint", "config", "affects", "role", "terms", "insider_buys", "transcript_listing", "headline_only", "closed_site"];
const ENTITY = /^[a-z][a-z0-9_]{1,63}$/;
const TICKER = /^[A-Z0-9][A-Z0-9.]{0,9}$/;
export const HOST = /^(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]+$/;
const LISTING = /^[a-z]{2,8}\/[A-Z0-9][A-Z0-9.-]{0,11}$/;
export const HISTORY_DAYS = 14;

const isText = (v) => typeof v === "string" && v.trim() !== "";
const isMap = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const byKey = (o) => Object.fromEntries(Object.keys(o).sort().map((k) => [k, o[k]]));

// One row's own problems.
function rowProblems(row) {
  if (!isMap(row)) return ["is not an object"];
  const out = [];
  for (const f of Object.keys(row)) if (!FIELDS.includes(f)) out.push(`has a field nobody reads: ${f}`);
  if (!isText(row.name)) out.push("has no name");
  if (!ENTITY.test(row.entity ?? "")) out.push("entity must be a key of lower-case letters, digits and _");
  if (!LISTS.includes(row.list)) out.push(`list must be one of ${LISTS.join(", ")}`);
  if (!STATUSES.includes(row.status)) out.push(`status must be one of ${STATUSES.join(", ")}`);
  if (!isLane(row.lane)) out.push(`lane must be one of ${Object.keys(LANES).join(", ")}`);
  if (!ADAPTERS.includes(row.adapter)) out.push(`adapter must be one of ${ADAPTERS.join(", ")}`);
  if (!isMap(row.config)) out.push("config must be an object");
  if (row.ticker != null && !TICKER.test(row.ticker)) out.push("ticker must be upper-case letters, digits and dots");
  if (!Array.isArray(row.affects) || !row.affects.every(isText)) out.push("affects must be a list of tickers");
  else if (new Set(row.affects).size !== row.affects.length) out.push("affects names a ticker twice");
  if (row.role != null && !ROLES.includes(row.role)) out.push(`role must be one of ${ROLES.join(", ")}, or null`);
  if (row.terms != null && !(Array.isArray(row.terms) && row.terms.length && row.terms.every(isText))) out.push("terms must be a list of words, or null");
  if (row.insider_buys !== undefined && ![0, 1].includes(row.insider_buys)) out.push("insider_buys must be 0 or 1");
  if (row.transcript_listing != null && !LISTING.test(row.transcript_listing)) out.push("transcript_listing must be <exchange>/<TICKER>, such as tsx/TST");
  if (row.headline_only !== undefined && row.headline_only !== true) out.push("headline_only must be true, or left out");
  if (row.closed_site !== undefined && !HOST.test(row.closed_site)) out.push("closed_site must be a plain host such as example.com");
  if (out.length) return out;

  const settings = settingsProblem(row);
  if (settings) out.push(settings);
  if (row.headline_only && row.adapter === "edgar") out.push("headline_only is not for an SEC row: its filings are always read");
  if (row.adapter === "mail" && !row.headline_only && !row.closed_site) out.push("comes by e-mail, so it needs headline_only: true or closed_site: the pages of its website are not to be opened");
  if (row.adapter === "mail" && Object.keys(row.config).length) out.push("comes by e-mail, so its config must be empty");
  if (row.insider_buys !== undefined && !(row.list === "covered" && row.adapter === "edgar")) out.push("insider_buys is for a covered company's SEC row only");
  if (row.transcript_listing != null && (row.status !== "public" || row.list === "program")) out.push("transcript_listing is for a public company only");
  if (row.lane === "covered_sec" && row.adapter !== "edgar") out.push("lane covered_sec is for SEC rows only");
  if (row.list === "covered") {
    if (!row.ticker) out.push("is on the covered list with no ticker");
    else if (!/^[A-Z]/.test(row.ticker)) out.push(`covered ticker ${row.ticker} starts with a digit: Zenith's views leave such a company out, so it cannot be covered yet`);
    if (row.affects.length || row.role) out.push("is a covered company's own source, so affects and role must be empty");
  } else {
    if (row.lane.startsWith("covered_")) out.push(`lane ${row.lane} is for the covered list only`);
    if (row.list === "program" && row.role && row.role !== "program") out.push(`is on the program list, so its role is program, not ${row.role}`);
    if (row.affects.length && !row.role && row.list !== "program") out.push("has affects but no role");
    if (row.role && !row.affects.length) out.push("has a role but affects no one");
  }
  return out;
}

// rows: the list. keyAccounts: rubric/key-accounts.json. start: the moment of onboarding (ISO), needed only for
// subscriptions (null without it). before: subscriptions already made, whose dates are kept. neverOpen: copy.json's never_open.
// -> { poolRows, subscriptions, catalog: { file name: object }, noOpen: { hosts, sources }, rivals, tickers }
export function buildSources({ copy, rows, keyAccounts = {}, start = null, before = [], neverOpen = [] }) {
  if (!Array.isArray(rows)) throw new Stop('sources.json must be {"rows": [...]}');
  const problems = [];
  const say = (i, p) => problems.push(`row ${i + 1} (${isText(rows[i]?.name) ? rows[i].name : "no name"}) ${p}`);
  const tickers = [...new Set(rows.filter((r) => r?.list === "covered" && typeof r.ticker === "string").map((r) => r.ticker))].sort();

  // The companies of the covered list, by their key, for the rows beside them.
  const coveredEntities = new Set(rows.filter((r) => r?.list === "covered" && isText(r.entity)).map((r) => r.entity));
  const list = [];
  const keys = new Map(), names = new Map(), listings = new Map();
  rows.forEach((row, i) => {
    const own = rowProblems(row);
    own.forEach((p) => say(i, p));
    if (own.length) return;
    let key, endpoint, config;
    try { key = sourceKey(row); endpoint = canonicalEndpoint(row); config = canonicalConfig(row); }
    catch (e) { say(i, `cannot be fetched: ${e.message}`); return; }
    if (keys.has(key)) say(i, `is the same source as row ${keys.get(key) + 1}`); else keys.set(key, i);
    // A covered company's own source on another list would be graded on Auxiliary and never reach Coverage.
    if (row.list !== "covered") {
      const own = "a covered company's own source goes on the covered list, and anyone else's has its own entity and ticker";
      if (row.ticker && tickers.includes(row.ticker)) say(i, `is on the ${row.list} list with ticker ${row.ticker}, which is covered: ${own}`);
      else if (coveredEntities.has(row.entity)) say(i, `is on the ${row.list} list as ${row.entity}, which is a covered company: ${own}`);
    }
    if (row.closed_site && !hostClosed(row.closed_site, { hosts: neverOpen ?? [] })) say(i, `needs ${row.closed_site} closed: put it on never_open in copy.json`);
    for (const t of row.affects) if (!tickers.includes(t)) say(i, `affects ${t}, which is not covered`);
    // The name is what the copy's pages show for that company or program, so one entity has one name.
    const known = names.get(row.entity);
    if (known && known.name !== row.name) say(i, `calls ${row.entity} "${row.name}", and row ${known.i + 1} calls it "${known.name}"`);
    else if (!known) names.set(row.entity, { name: row.name, i });
    if (row.transcript_listing != null) {
      const first = listings.get(row.entity);
      if (first && first.at !== row.transcript_listing) say(i, `gives ${row.entity} the listing ${row.transcript_listing}, and row ${first.i + 1} gives ${first.at}`);
      else if (!first) listings.set(row.entity, { at: row.transcript_listing, i });
    }
    list.push({ ...row, key, endpoint, config, role: row.role ?? (row.list === "program" && row.affects.length ? "program" : null) });
  });
  if (problems.length) throw new Stop(`sources.json has ${problems.length} problem${problems.length === 1 ? "" : "s"}:\n  ${problems.join("\n  ")}`);
  list.sort((a, b) => (a.key < b.key ? -1 : 1));

  const covered = {}, counterparty = {}, aux = {}, rivals = {};
  for (const r of list) {
    if (r.list === "covered") { covered[r.key] = r.ticker; continue; }
    const program = r.list === "program" && r.affects.length > 0;
    if (r.affects.length) {
      counterparty[r.key] = { role: r.role, affects: [...r.affects], ...(program ? { coverage_program: true } : {}) };
      if (r.role === "rival") for (const t of r.affects) (rivals[t] ||= []).push(r.key);
    }
    // coverage_subject: a feed filtered for a covered name, or a program's, never a company's own feed.
    const subject = r.affects.length > 0 && (r.terms || r.list === "program");
    aux[r.key] = {
      entity: r.entity, name: r.name, status: r.status, lane: r.lane,
      ...(subject ? { coverage_subject: true, affects: [...r.affects] } : {}),
      ...(r.adapter === "edgar" ? { sec: true } : {}),
      // An SEC filing, or a program's page on a government host.
      ...(isRecordSource({ ...r, lane: r.list === "program" ? "strategic_noncompany" : null }) ? { record: true } : {}),
      ...(program ? { coverage_program: true } : {}),
    };
  }

  // Sources that come by e-mail: nobody polls them, so the Worker does not wait for a poll (source-health.js, ops-health.js).
  const mailed = list.filter((r) => r.adapter === "mail").map((r) => r.key);
  const from = "the copy's own list of sources (scripts/copy/gen-sources.mjs)";
  const catalog = {
    "covered.json": {
      generated_from: from, tickers, sources: covered, counterparty, records: [],
      // A company's own channel only: a feed filtered by words, or a program's, is someone else's page, and so is a website
      // that carries the releases of many (release-sites.mjs).
      channels: ownChannels(list, (r) => !r.terms && r.list !== "program"),
      media_accounts: buildMediaAccounts(keyAccounts, tickers),
      holdings: {},
    },
    "aux-sources.json": { generated_from: from, sources: aux, exclude: {} },
    "site-sources.json": { generated_from: from, sites: {}, probes: {} },
    "source-places.json": { generated_from: from, places: buildPlaces(list), ...(mailed.length ? { mailed } : {}) },
    "segments.json": { ai_apps: [] },
    "grader-priority.json": {
      about: "Source keys and entity keys outside coverage whose new rows start the grader early: the sources on the fast auxiliary lane.",
      sources: list.filter((r) => r.lane === "aux_fast").map((r) => r.key),
      entities: [],
    },
  };

  const noOpen = { hosts: [...(neverOpen ?? [])].sort(), sources: list.filter((r) => r.headline_only).map((r) => r.key) };
  requireClosed(list, noOpen);

  const poolRows = list.filter((r) => r.adapter !== "mail").map(({ key, adapter, endpoint, config, name, entity, ticker, lane, insider_buys }) =>
    ({ key, adapter, endpoint, config, name, entity, ticker: ticker ?? null, lane, origin: "onboarding", insider_buys: insider_buys ?? 0 }));
  let subscriptions = null;
  if (start !== null) {
    const at = Date.parse(start);
    if (!/^\d{4}-\d\d-\d\dT.*Z$/.test(start) || !Number.isFinite(at)) throw new Stop("--start must be an ISO time in UTC, such as 2026-01-31T12:00:00.000Z");
    const kept = new Map((before || []).filter((s) => s?.source_key).map((s) => [s.source_key, s]));
    subscriptions = list.map((r) => ({
      copy_id: copy, source_key: r.key, lane: r.lane,
      start_at: kept.get(r.key)?.start_at ?? new Date(at - HISTORY_DAYS * 86_400_000).toISOString(),
      subscribed_at: kept.get(r.key)?.subscribed_at ?? new Date(at).toISOString(),
      terms: r.terms ?? null, polls_per_hour: LANES[r.lane].charge, origin: "onboarding", status: "active",
    }));
  }
  return { poolRows, subscriptions, catalog, noOpen, rivals: byKey(rivals), tickers };
}

// Asks the Worker's own rule, with the lists that go into the build, whether an item of each marked source stays closed,
// whatever address it has. build.mjs asks again with the file it wrote.
export function requireClosed(list, noOpen) {
  const open = list.filter((r) => r.headline_only && !headlineOnly({ source_key: r.key ?? sourceKey(r), url: "https://example.com/" }, noOpen));
  if (open.length) throw new Stop(`${open.length} source${open.length === 1 ? " is" : "s are"} marked headline_only, and the copy would open the pages all the same, first ${open[0].name}`);
}
// Rows on the website of a marked one that are not marked and whose host is not on never_open: [text]. Said, never decided here.
export function looseBeside(rows, noOpen) {
  const on = (r) => hostOf(r.endpoint), marked = new Map(rows.filter((r) => r.headline_only).map((r) => [on(r), r]));
  return rows.flatMap((r, i) => (r.adapter !== "edgar" && !r.headline_only && marked.has(on(r)) && !headlineOnly({ url: r.endpoint }, noOpen)
    ? [`row ${i + 1} (${r.name}) reads ${on(r)}, where another row is headline_only, and its own pages are opened`] : []));
}

const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));
export const keyAccountsOf = (folder) => {
  const file = join(folder, "rubric", "key-accounts.json");
  return existsSync(file) ? readJson(file) : {};
};

// Writes the two files. fresh: every source starts at `start`, whatever dates the files hold (a copy that never had news).
export function writeSources({ copy, folder, config, sources }, io, { start, fresh = false }) {
  const out = join(folder, "out");
  const subsFile = join(out, "subscriptions.json");
  const before = existsSync(subsFile) ? readJson(subsFile) : [];
  if (before.some((s) => s?.copy_id !== copy)) throw new Stop("out/subscriptions.json belongs to another copy");
  const built = buildSources({ copy, rows: sources, keyAccounts: keyAccountsOf(folder), start, before: fresh ? [] : before, neverOpen: config?.never_open });
  mkdirSync(out, { recursive: true });
  writeFileSync(subsFile, jsonText(built.subscriptions));
  writeFileSync(join(out, "pool-rows.json"), jsonText(built.poolRows));
  const all = built.subscriptions, kept = before.filter((s) => all.some((r) => r.source_key === s.source_key)).length;
  io.log(`${copy}: ${all.length} sources for ${built.tickers.length} covered names (${all.length - kept} new, ${before.length - kept} no longer listed)`);
  const sec = built.poolRows.filter((r) => r.adapter === "edgar" && r.lane.startsWith("covered_"));
  io.log(`${copy}: insider purchases are kept for ${sec.filter((r) => r.insider_buys).length} of ${sec.length} covered companies with SEC filings`);
  const mailed = all.length - built.poolRows.length;
  if (mailed) io.log(`${copy}: ${mailed} of them ${mailed === 1 ? "comes" : "come"} by e-mail: mail-lists.mjs says whether zenith-mail has ${mailed === 1 ? "its rule" : "their rules"}`);
  const { hosts, sources: closed } = built.noOpen;
  if (hosts.length + closed.length) io.log(`${copy}: the pages of ${closed.length} source${closed.length === 1 ? "" : "s"} and of ${hosts.length} host${hosts.length === 1 ? "" : "s"} are never opened`);
  for (const l of looseBeside(sources, built.noOpen)) io.log(`note: ${l}`);
  return built;
}

export function main(argv, io) {
  const args = parseArgs(argv, { values: ["start"] });
  const opened = openCopy(args);
  if (!args.start) throw new Stop("--start=<ISO time> is required: the moment of onboarding");
  writeSources(opened, io, { start: args.start });
  return 0;
}

await runScript(import.meta.url, main);
