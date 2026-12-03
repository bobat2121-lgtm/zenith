#!/usr/bin/env node
// Fills Zenith from a card export of the shared company catalogue (format "ont-cards/1"). Host only: it
// never runs in the Worker. The export is private, so it must live outside every git repo.
//
//   node scripts/cards-sync.mjs <export.json> --check
//       Checks the file against the format, offline. Prints counts. No token, no network.
//   node scripts/cards-sync.mjs <export.json>
//       DRY RUN (the default). Reads the earnings-watch rows (GET /v1/admin/earnings?view=watch) and
//       entity_map (one SELECT through wrangler, remote). Prints how many rows would change, and checks
//       that source keys and aliases would go back untouched. Writes nothing.
//   node scripts/cards-sync.mjs <export.json> --apply [--undo-dir <dir>] [--prune] [--max-rows <n>]
//       Reads the watch rows again, then writes an undo file (default: the export's folder; never inside a
//       git repo), then the watch rows through watch_upsert (each whole row as read, with only cik and
//       ir_hosts changed; a row someone changed since the first read is left alone), then the entity_map
//       rows (wrangler, remote). Then reads both again and checks them. Refused above --max-rows entity_map
//       rows (default 2,000): a real export holds a few hundred keys.
//   node scripts/cards-sync.mjs --revert <undo file> [--apply]
//       Puts back what that run changed, where nothing has changed it since. A dry run unless --apply.
//
// Options: --api <base> (else ZENITH_API; https, or http to this machine only), --secrets <file> (default:
// .secrets.local.json at the top of this repo; ADMIN_TOKEN is read from it and never printed), --verbose
// (also names the keys of rows left alone, and each row's new hosts), --prune (also removes entity_map rows
// this script wrote that the export no longer lists: a rebuild from the export; a revert puts them back).
//
// Rules: an export of another format version or another app is refused. A watch row is touched only when
// exactly one company in the export holds its key (pipeline and subject) open today (a stint that starts
// later does not count), its ticker (when it has one) is one of that company's tickers today, and
// entity_map does not tie that key to another company. A card's null SEC number never blanks Zenith's; a
// different one is left alone for the owner. Hosts: Zenith's own first, then the card's new ones that
// Zenith's host rules accept and no other company uses (the same host, a parent or a subdomain: Zenith
// treats every subdomain of a listed host as the company's own), at most 8. entity_map gains new stints and
// closes stints the card closed, also an older row of that company for the key; a stored key, id or start
// day is never rewritten.
import { readFileSync, writeFileSync, existsSync, realpathSync, mkdirSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { hookJsonImports } from "./json-import-hook.mjs";

hookJsonImports();
const { validateWatchRow, MAX_UPSERT_ROWS, MAX_IR_HOSTS } = await import("../worker/src/earnings-admin.js");
const { irHostValid } = await import("../worker/src/earnings-net.js");

export const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const FORMAT = "ont-cards/1";
export const APP = "zenith";
export const UNDO_FORMAT = "zenith-cards-undo/1";
const UNIVERSE = "u1";
const ID_RE = /^ent_[0-9a-hjkmnp-tv-z]{16}$/;
const KEY_RE = /^[A-Za-z0-9._-]{1,64}$/; // Zenith's key space: the shape entity_map accepts (migration 0048)
const DATE_RE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;
const TIME_RE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$/;
const SHA_RE = /^[0-9a-f]{64}$/;
const HOST_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
const ORIGIN_RE = /^cards:([0-9]{4}-[0-9]{2}-[0-9]{2}):[0-9a-f]{12}$/;
// Rows per INSERT. Each statement goes to wrangler as one command-line argument, and on Windows npx runs
// wrangler through cmd.exe, whose whole command line stops at 8,191 characters ("The command line is too
// long", seen with 50 rows). 20 rows of the longest key are about 4,300 characters; MAX_SQL is the guard.
const MAP_CHUNK = 20;
const REMOVE_CHUNK = 15;
export const MAX_SQL = 6000;
// --apply refuses more entity_map row changes than this unless --max-rows says more. A real Zenith export
// holds a few hundred keys; far more means something went wrong upstream, and on the free plan every app's
// database stops for the day past 100,000 row writes.
export const MAX_MAP_ROWS = 2000;

export const USAGE = `Usage:
  node scripts/cards-sync.mjs <export.json> --check
  node scripts/cards-sync.mjs <export.json> [--apply] [--undo-dir <dir>] [--prune] [--max-rows <n>]
  node scripts/cards-sync.mjs --revert <undo file> [--apply]
Options: --api <base>, --secrets <file>, --verbose`;

// --- Small helpers ---------------------------------------------------------------------------------
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const realDay = (s) => typeof s === "string" && DATE_RE.test(s) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
const chars = (s) => [...s].length;
const sameList = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => x === b[i]);
const nowIso = (ms = Date.now()) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");

// Canonical JSON: object keys sorted, no spaces, arrays in order.
export function canonical(v) {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (isObj(v)) return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(",")}}`;
  return JSON.stringify(v);
}
export const exportHash = (doc) => createHash("sha256")
  .update(canonical({ format: doc.format, app: doc.app, as_of: doc.as_of, entities: doc.entities, redirects: doc.redirects })).digest("hex");

// The folder above `p` that holds a .git entry (a repo or a worktree), or null. Follows links.
export function gitRootOf(p) {
  let cur = resolve(p);
  while (!existsSync(cur)) { const up = dirname(cur); if (up === cur) break; cur = up; }
  try { cur = realpathSync(cur); } catch { /* keep the resolved path */ }
  try { if (!statSync(cur).isDirectory()) cur = dirname(cur); } catch { /* not there */ }
  for (;;) {
    if (existsSync(join(cur, ".git"))) return cur;
    const up = dirname(cur);
    if (up === cur) return null;
    cur = up;
  }
}

// --- The format ------------------------------------------------------------------------------------
// -> string[] (empty when the file is a good export for Zenith). Paths and rules only, never values.
export function checkExport(doc) {
  const errs = [];
  const bad = (path, why) => { if (errs.length < 40) errs.push(`${path}: ${why}`); };
  if (!isObj(doc)) return ["the file is not a JSON object"];
  if (doc.format !== FORMAT) return [typeof doc.format === "string" ? `unknown export version (format is not ${FORMAT})` : "format: missing"];
  const fields = (v, path, keys) => {
    if (!isObj(v)) { bad(path, "must be an object"); return false; }
    for (const k of keys) if (!(k in v)) bad(path, `missing ${k}`);
    for (const k of Object.keys(v)) if (!keys.includes(k)) bad(path, `unknown field ${k}`);
    return true;
  };
  const str = (v, path, re, max = Infinity, min = 1) => {
    if (typeof v !== "string" || chars(v) < min || chars(v) > max || (re && !re.test(v))) bad(path, "bad text");
  };
  const day = (v, path, nullable = true) => { if (!(nullable && v === null) && !realDay(v)) bad(path, "must be a real YYYY-MM-DD day or null"); };
  const int = (v, path, lo, hi) => { if (v !== null && !(Number.isInteger(v) && v >= lo && v <= hi)) bad(path, `must be a whole number ${lo}-${hi} or null`); };
  const exchange = (v, path) => { if (v !== null && !(typeof v === "string" && /^[A-Z0-9_]{2,16}$/.test(v))) bad(path, "bad exchange"); };
  if (!fields(doc, "export", ["format", "app", "as_of", "exported_at", "catalog_hash", "export_hash", "counts", "entities", "redirects"])) return errs;
  if (doc.app !== APP) bad("app", `must be ${APP}`);
  day(doc.as_of, "as_of", false);
  str(doc.exported_at, "exported_at", TIME_RE);
  str(doc.catalog_hash, "catalog_hash", SHA_RE);
  str(doc.export_hash, "export_hash", SHA_RE);
  if (fields(doc.counts, "counts", ["entities", "redirects"])) {
    for (const k of ["entities", "redirects"]) if (!(Number.isInteger(doc.counts[k]) && doc.counts[k] >= 0)) bad(`counts.${k}`, "must be a whole number");
  }
  if (!Array.isArray(doc.entities)) bad("entities", "must be a list");
  if (!Array.isArray(doc.redirects)) bad("redirects", "must be a list");
  if (errs.length) return errs;
  doc.entities.forEach((e, i) => {
    const p = `entities[${i}]`;
    if (!fields(e, p, ["id", "kind", "name", "status", "active", "app_keys", "primary_ticker", "tickers", "cik", "card"])) return;
    str(e.id, `${p}.id`, ID_RE);
    str(e.kind, `${p}.kind`, /^[a-z_]{2,32}$/);
    str(e.name, `${p}.name`, null, 200);
    str(e.status, `${p}.status`, /^[a-z_]{2,32}$/);
    if (typeof e.active !== "boolean") bad(`${p}.active`, "must be true or false");
    if (!Array.isArray(e.app_keys) || e.app_keys.length < 1) bad(`${p}.app_keys`, "must be a list of at least one");
    else e.app_keys.forEach((k, j) => {
      if (!fields(k, `${p}.app_keys[${j}]`, ["key", "valid_from", "valid_to"])) return;
      str(k.key, `${p}.app_keys[${j}].key`, null, 300);
      day(k.valid_from, `${p}.app_keys[${j}].valid_from`);
      day(k.valid_to, `${p}.app_keys[${j}].valid_to`);
    });
    if (e.primary_ticker !== null && fields(e.primary_ticker, `${p}.primary_ticker`, ["symbol", "exchange"])) {
      if (typeof e.primary_ticker.symbol !== "string") bad(`${p}.primary_ticker.symbol`, "must be text");
      exchange(e.primary_ticker.exchange, `${p}.primary_ticker.exchange`);
    }
    if (!Array.isArray(e.tickers)) bad(`${p}.tickers`, "must be a list");
    else e.tickers.forEach((t, j) => {
      const q = `${p}.tickers[${j}]`;
      if (!fields(t, q, ["symbol", "exchange", "is_primary", "valid_from", "valid_to"])) return;
      str(t.symbol, `${q}.symbol`, /^[A-Z0-9]+(\.[A-Z0-9]+)*$/, 12);
      exchange(t.exchange, `${q}.exchange`);
      if (typeof t.is_primary !== "boolean") bad(`${q}.is_primary`, "must be true or false");
      day(t.valid_from, `${q}.valid_from`);
      day(t.valid_to, `${q}.valid_to`);
    });
    if (e.cik !== null && !(typeof e.cik === "string" && /^[0-9]{10}$/.test(e.cik))) bad(`${p}.cik`, "must be 10 digits or null");
    const c = e.card;
    if (!fields(c, `${p}.card`, ["fye_month", "fye_day", "fye_rule", "filer_form", "filer_status", "ir_hosts", "updated_at"])) return;
    int(c.fye_month, `${p}.card.fye_month`, 1, 12);
    int(c.fye_day, `${p}.card.fye_day`, 1, 31);
    if (c.fye_rule !== null) str(c.fye_rule, `${p}.card.fye_rule`, /^[a-z0-9_]{2,40}$/);
    if (!["8-K", "6-K", "none", null].includes(c.filer_form)) bad(`${p}.card.filer_form`, "must be 8-K, 6-K, none or null");
    if (c.filer_status !== null) str(c.filer_status, `${p}.card.filer_status`, /^[a-z_]{2,40}$/);
    if (!Array.isArray(c.ir_hosts) || c.ir_hosts.length > 8) bad(`${p}.card.ir_hosts`, "must be a list of at most 8");
    else {
      c.ir_hosts.forEach((h, j) => str(h, `${p}.card.ir_hosts[${j}]`, HOST_RE, 253));
      if (new Set(c.ir_hosts).size !== c.ir_hosts.length) bad(`${p}.card.ir_hosts`, "a host is listed twice");
    }
    if (c.updated_at !== null && typeof c.updated_at !== "string") bad(`${p}.card.updated_at`, "must be text or null");
  });
  doc.redirects.forEach((r, i) => {
    if (!fields(r, `redirects[${i}]`, ["from", "to"])) return;
    str(r.from, `redirects[${i}].from`, ID_RE);
    str(r.to, `redirects[${i}].to`, ID_RE);
  });
  if (errs.length) return errs;

  // Rules beyond the shape: what the catalogue itself guarantees. A file that breaks one is not trusted.
  if (doc.counts.entities !== doc.entities.length) bad("counts.entities", "does not match the list");
  if (doc.counts.redirects !== doc.redirects.length) bad("counts.redirects", "does not match the list");
  const ids = doc.entities.map((e) => e.id);
  for (let i = 1; i < ids.length; i++) if (!(ids[i - 1] < ids[i])) { bad(`entities[${i}].id`, "entities must be sorted by id, each once"); break; }
  const idSet = new Set(ids), from = new Set();
  doc.redirects.forEach((r, i) => {
    if (from.has(r.from)) bad(`redirects[${i}].from`, "listed twice");
    from.add(r.from);
    if (idSet.has(r.from)) bad(`redirects[${i}].from`, "is also a company in the list");
    if (!idSet.has(r.to)) bad(`redirects[${i}].to`, "is not a company in the list");
  });
  doc.redirects.forEach((r, i) => { if (from.has(r.to)) bad(`redirects[${i}].to`, "redirects again (a chain)"); });
  const openBy = new Map();
  doc.entities.forEach((e, i) => {
    const seen = new Set(), openHere = new Set();
    e.app_keys.forEach((k, j) => {
      const q = `entities[${i}].app_keys[${j}]`;
      if (k.valid_from !== null && k.valid_to !== null && !(k.valid_from < k.valid_to)) bad(q, "the end must be after the start");
      const stint = `${k.key}|${k.valid_from ?? ""}`;
      if (seen.has(stint)) bad(q, "the same key and start twice");
      seen.add(stint);
      if (k.valid_to !== null) return;
      if (!e.active) bad(q, "an inactive company holds a key open");
      // The catalogue never holds one label open twice on one company (its "no open twin" rule).
      if (openHere.has(k.key)) bad(q, "a key is held open twice by one company");
      openHere.add(k.key);
      if (openBy.has(k.key) && openBy.get(k.key) !== e.id) bad(q, "a key is held open by two companies");
      openBy.set(k.key, e.id);
    });
  });
  if (!errs.length && exportHash(doc) !== doc.export_hash) bad("export_hash", "does not match the content (the file was changed after export)");
  return errs;
}

// --- Rows ------------------------------------------------------------------------------------------
// The fields watch_upsert takes, as read. Sending all of them keeps every field but cik and ir_hosts.
export function wholeRow(w) {
  return { pipeline: w.pipeline, subject: w.subject, display_name: w.display_name, ticker: w.ticker ?? null, cik: w.cik ?? null,
    source_keys: [...(w.source_keys || [])], aliases: [...(w.aliases || [])], ir_hosts: [...(w.ir_hosts || [])],
    transcript_source: w.transcript_source ?? null, enabled: Number(w.enabled) === 1 };
}
const KEEP = ["pipeline", "subject", "display_name", "ticker", "source_keys", "aliases", "transcript_source", "enabled"];
// True when every field but cik and ir_hosts is the same.
export const untouched = (a, b) => KEEP.every((f) => (Array.isArray(a[f]) ? sameList(a[f], b[f]) : a[f] === b[f]));
const sameWatch = (a, b) => untouched(a, b) && a.cik === b.cik && sameList(a.ir_hosts, b.ir_hosts);
const watchLabel = (w) => `${w.pipeline}:${w.subject}`;
const watchKey = (w) => `${w.pipeline}|${w.subject}`;
const sameStint = (a, b) => a.local_key === b.local_key && a.ont_id === b.ont_id && (a.valid_from ?? null) === (b.valid_from ?? null);
const mapLabel = (r) => `${r.local_key} ${r.ont_id} from ${r.valid_from ?? "the start"}`;

function checkWatchRows(rows) {
  if (!Array.isArray(rows)) return "the watch list is not a list";
  for (const w of rows) {
    if (!isObj(w) || typeof w.pipeline !== "string" || typeof w.subject !== "string" || typeof w.universe_id !== "string"
      || !Array.isArray(w.source_keys) || !Array.isArray(w.aliases) || !Array.isArray(w.ir_hosts)) return "a watch row has an unexpected shape";
  }
  return null;
}

// --- Hosts other companies use ---------------------------------------------------------------------
// Zenith's ownHost counts every subdomain of a listed host as the company's own (worker/src/earnings-net.js:38-41),
// so a host is shared when another company lists the same host, a host under it, or a host it lies under.
// The parent domains of a host that still have two labels or more ("a.b.example" -> ["b.example"]).
const parentsOf = (h) => {
  const out = [];
  for (let i = h.indexOf("."); i !== -1; i = h.indexOf(".", i + 1)) { const p = h.slice(i + 1); if (p.includes(".")) out.push(p); }
  return out;
};
function hostIndex() {
  const exact = new Map(), under = new Map();
  const put = (m, k, id) => { let s = m.get(k); if (!s) m.set(k, (s = new Set())); s.add(id); };
  const other = (s, id) => Boolean(s) && (s.size > 1 || !s.has(id));
  return {
    add(host, id) {
      const h = String(host).toLowerCase();
      put(exact, h, id);
      put(under, h, id);
      for (const p of parentsOf(h)) put(under, p, id);
    },
    // True when a company other than `id` lists h, a host under h, or a host h lies under.
    shared: (h, id) => other(under.get(h), id) || parentsOf(h).some((p) => other(exact.get(p), id)),
  };
}

// --- The plan (pure) -------------------------------------------------------------------------------
// doc: a checked export. mapRows: entity_map rows, or null while the table is missing. watchRows: the admin
// watch view. today: YYYY-MM-DD (a stint counts as held today only from its start day, on or before both
// today and the export's as_of). prune: also remove rows this script wrote that the export no longer lists.
// -> { origin, older, map: {...}, watch: {...} }
export function planSync(doc, { mapRows, watchRows, today = nowIso().slice(0, 10), prune = false }) {
  const origin = `cards:${doc.as_of}:${doc.export_hash.slice(0, 12)}`;
  const day = today < doc.as_of ? today : doc.as_of;
  const redirectTo = new Map(doc.redirects.map((r) => [r.from, r.to]));
  const byKey = new Map(), badKeys = new Set(), openHolder = new Map(), notYet = new Set();
  for (const e of doc.entities) {
    for (const k of e.app_keys) {
      if (!KEY_RE.test(k.key)) { badKeys.add(k.key); continue; }
      if (!byKey.has(k.key)) byKey.set(k.key, []);
      byKey.get(k.key).push({ local_key: k.key, ont_id: e.id, valid_from: k.valid_from, valid_to: k.valid_to });
      if (k.valid_to !== null) continue;
      if (k.valid_from === null || k.valid_from <= day) openHolder.set(k.key, e);
      else notYet.add(k.key); // held from a later day: not this company's yet
    }
  }
  const stored = new Map();
  for (const r of mapRows || []) {
    if (!stored.has(r.local_key)) stored.set(r.local_key, []);
    stored.get(r.local_key).push(r);
  }
  let newest = null;
  for (const r of mapRows || []) { const m = ORIGIN_RE.exec(r.origin || ""); if (m && (!newest || m[1] > newest)) newest = m[1]; }
  const ours = (r) => ORIGIN_RE.test(r.origin || ""); // a row this script wrote
  const rowOf = (r) => ({ local_key: r.local_key, ont_id: r.ont_id, valid_from: r.valid_from ?? null, valid_to: r.valid_to ?? null, origin: r.origin });

  // notListed: stored rows the export does not list, left alone. prunable: those this script wrote (--prune removes them).
  const map = { insert: [], close: [], remove: [], unchanged: 0, redirected: 0, stale: 0, leftoverClosed: 0, notListed: 0, prunable: 0,
    datesDiffer: [], conflictKeys: [], badKeys: [...badKeys].sort() };
  for (const [key, keyRows] of stored) {
    if (byKey.has(key)) continue;
    for (const r of keyRows) {
      if (prune && ours(r)) { map.remove.push(rowOf(r)); continue; }
      map.notListed++;
      if (ours(r)) map.prunable++;
    }
  }
  for (const [key, stints] of byKey) {
    const have = stored.get(key) || [];
    const close = [], remove = [];
    let conflict = false, redirected = 0, stale = 0, prunable = 0;
    for (const r of have) {
      if (stints.some((s) => sameStint(s, r))) continue;
      // A stored row the export does not list (an older start day, or an old id that now redirects).
      if (ours(r)) {
        if (prune) { remove.push(rowOf(r)); continue; }
        prunable++;
      }
      const id = redirectTo.get(r.ont_id) ?? r.ont_id;
      const mine = stints.filter((s) => s.ont_id === id);
      if ((r.valid_to ?? null) === null && !mine.some((s) => s.valid_to === null)) {
        // Open in Zenith, but its company holds the key in the export only on closed stints, or not at all.
        // Closed stints: close this row on the last end day too, so it never outlives its company's stint.
        const end = mine.reduce((m, s) => (m === null || s.valid_to > m ? s.valid_to : m), null);
        if (end !== null && (r.valid_from == null || r.valid_from < end)) close.push({ local_key: key, ont_id: r.ont_id, valid_from: r.valid_from ?? null, valid_to: end });
        else conflict = true; // Zenith ties this key to a company the export does not give it to
      } else if (redirectTo.has(r.ont_id)) redirected++; // kept: the old id still resolves to the survivor
      else stale++;
    }
    if (conflict) { map.conflictKeys.push(key); map.prunable += prunable; continue; }
    map.redirected += redirected;
    map.stale += stale;
    map.prunable += prunable;
    map.leftoverClosed += close.length;
    map.close.push(...close);
    map.remove.push(...remove);
    for (const s of stints) {
      const r = have.find((x) => sameStint(s, x));
      if (!r) map.insert.push({ ...s, origin });
      else if ((r.valid_to ?? null) === s.valid_to) map.unchanged++;
      else if ((r.valid_to ?? null) === null) map.close.push({ local_key: s.local_key, ont_id: s.ont_id, valid_from: s.valid_from, valid_to: s.valid_to });
      else map.datesDiffer.push(mapLabel(s)); // Zenith shows it closed, or closed on another day: left alone
    }
  }
  map.conflictKeys.sort();

  // Watch rows: the company each row belongs to, matched exactly, or why not.
  const conflictKeys = new Set(map.conflictKeys);
  const tickersToday = (e) => {
    const s = new Set();
    if (e.primary_ticker && typeof e.primary_ticker.symbol === "string") s.add(e.primary_ticker.symbol);
    for (const t of e.tickers) if ((t.valid_from === null || t.valid_from <= day) && (t.valid_to === null || t.valid_to > day)) s.add(t.symbol);
    return s;
  };
  const matchRow = (w) => {
    if (conflictKeys.has(w.subject)) return { why: "conflict" };
    const e = openHolder.get(w.subject);
    if (!e) return { why: notYet.has(w.subject) ? "notYet" : "unmatched" };
    if (w.ticker != null && !tickersToday(e).has(String(w.ticker).toUpperCase())) return { why: "tickerDiffers" };
    return { e };
  };
  const rows = watchRows.map((w) => ({ w, m: matchRow(w) }));
  // Every host a company already uses: on watch rows (a row with no exact match counts as its own company) and on cards.
  const hostIdx = hostIndex();
  rows.forEach(({ w, m }, i) => { for (const h of w.ir_hosts || []) hostIdx.add(h, m.e ? m.e.id : `row:${i}`); });
  for (const e of doc.entities) for (const h of e.card.ir_hosts) hostIdx.add(h, e.id);

  const watch = { read: 0, otherUniverse: 0, changes: [], unchanged: 0, unmatched: [], notYet: [], tickerDiffers: [], conflict: [], cikDiffers: [],
    refused: [], hostsRefused: 0, hostsShared: 0, hostsOver: 0 };
  for (const { w, m } of rows) {
    if (w.universe_id !== UNIVERSE) { watch.otherUniverse++; continue; }
    watch.read++;
    const label = watchLabel(w);
    if (!m.e) { watch[m.why].push(label); continue; }
    const e = m.e;
    const before = wholeRow(w);
    // Hosts, counted on every matched row (also one left alone below): Zenith's first, then the card's new ones.
    const hosts = [...before.ir_hosts], added = [];
    for (const h of e.card.ir_hosts) {
      if (hosts.includes(h)) continue;
      if (!irHostValid(h)) watch.hostsRefused++;
      else if (hostIdx.shared(h, e.id)) watch.hostsShared++;
      else if (hosts.length >= MAX_IR_HOSTS) watch.hostsOver++;
      else { hosts.push(h); added.push(h); }
    }
    let cik = before.cik;
    if (e.cik !== null && before.cik === null) cik = e.cik;
    else if (e.cik !== null && before.cik !== e.cik) { watch.cikDiffers.push(label); continue; }
    const after = { ...before, cik, ir_hosts: hosts };
    const setsCik = cik !== before.cik, addsHosts = added.length > 0;
    if (!setsCik && !addsHosts) { watch.unchanged++; continue; }
    if (validateWatchRow(after).error || !untouched(before, after)) { watch.refused.push(label); continue; }
    watch.changes.push({ label, before, after, setsCik, addsHosts, added });
  }
  for (const k of ["unmatched", "notYet", "tickerDiffers", "conflict", "cikDiffers", "refused"]) watch[k].sort();
  return { origin, older: Boolean(newest && newest > doc.as_of), newest, map, watch };
}

// Statements and D1 row writes of a plan's entity_map part (an estimate: a new or removed row also writes its two
// index entries; a close changes no indexed column). -> { rows, statements, rowWrites }
export function mapCost(map) {
  const rows = map.insert.length + map.close.length + map.remove.length;
  const statements = Math.ceil(map.insert.length / MAP_CHUNK) + map.close.length + Math.ceil(map.remove.length / REMOVE_CHUNK);
  return { rows, statements, rowWrites: 3 * (map.insert.length + map.remove.length) + map.close.length };
}

// Undo: what to put back, where nothing has changed it since. -> { map: {...}, watch: {...} }
export function planRevert(undo, { mapRows, watchRows }) {
  const rows = mapRows || [];
  const map = { remove: [], reopen: [], reinsert: [], already: 0, changed: [] };
  for (const ins of undo.entity_map.inserted) {
    const r = rows.find((x) => sameStint(ins, x));
    if (!r) map.already++;
    else if ((r.valid_to ?? null) === ins.valid_to && r.origin === ins.origin) map.remove.push(ins);
    else map.changed.push(mapLabel(ins));
  }
  for (const cl of undo.entity_map.closed) {
    const r = rows.find((x) => sameStint(cl, x));
    if (r && r.valid_to === cl.valid_to) map.reopen.push(cl);
    else if (r && r.valid_to === null) map.already++;
    else map.changed.push(mapLabel(cl));
  }
  // Rows --prune removed: put back unless a row of that stint is there again.
  for (const rm of undo.entity_map.removed || []) {
    const r = rows.find((x) => sameStint(rm, x));
    if (!r) map.reinsert.push(rm);
    else if ((r.valid_to ?? null) === rm.valid_to && r.origin === rm.origin) map.already++;
    else map.changed.push(mapLabel(rm));
  }
  const cur = new Map(watchRows.filter((w) => w.universe_id === UNIVERSE).map((w) => [watchKey(w), wholeRow(w)]));
  const watch = { restore: [], already: 0, changed: [], missing: [] };
  for (const { before, after } of undo.watch) {
    const now = cur.get(watchKey(before));
    if (!now) watch.missing.push(watchLabel(before));
    else if (sameWatch(now, after)) watch.restore.push({ label: watchLabel(before), before, after });
    else if (sameWatch(now, before)) watch.already++;
    else watch.changed.push(watchLabel(before));
  }
  return { map, watch };
}

export function checkUndo(u) {
  const ok = isObj(u) && u.format === UNDO_FORMAT && isObj(u.entity_map) && Array.isArray(u.entity_map.inserted)
    && Array.isArray(u.entity_map.closed) && (u.entity_map.removed === undefined || Array.isArray(u.entity_map.removed)) && Array.isArray(u.watch);
  if (!ok) return [`not an undo file of this script (format ${UNDO_FORMAT})`];
  const errs = [];
  const stint = (r) => isObj(r) && KEY_RE.test(r.local_key) && ID_RE.test(r.ont_id) && (r.valid_from === null || realDay(r.valid_from));
  const whole = (r) => stint(r) && (r.valid_to === null || realDay(r.valid_to)) && ORIGIN_RE.test(r.origin)
    && !(r.valid_from !== null && r.valid_to !== null && !(r.valid_from < r.valid_to));
  u.entity_map.inserted.forEach((r, i) => { if (!whole(r)) errs.push(`entity_map.inserted[${i}]: bad row`); });
  (u.entity_map.removed || []).forEach((r, i) => { if (!whole(r)) errs.push(`entity_map.removed[${i}]: bad row`); });
  u.entity_map.closed.forEach((r, i) => { if (!stint(r) || !realDay(r.valid_to)) errs.push(`entity_map.closed[${i}]: bad row`); });
  u.watch.forEach((x, i) => {
    if (!isObj(x) || validateWatchRow(x.before).error || validateWatchRow(x.after).error || !untouched(x.before, x.after)) errs.push(`watch[${i}]: bad row`);
  });
  return errs.slice(0, 40);
}

// --- SQL for entity_map (literal values; every value is checked against its shape first) ----------
const lit = (v) => (v === null ? "NULL" : `'${String(v).replace(/'/g, "''")}'`);
const stintWhere = (r) => `local_key = ${lit(r.local_key)} AND ont_id = ${lit(r.ont_id)} AND ifnull(valid_from, '') = ${lit(r.valid_from ?? "")}`;
function assertStint(r) {
  if (!KEY_RE.test(r.local_key) || !ID_RE.test(r.ont_id) || !(r.valid_from === null || realDay(r.valid_from))
    || !(r.valid_to === null || realDay(r.valid_to)) || (r.origin !== undefined && !ORIGIN_RE.test(r.origin))) throw new Error("internal: a row failed its shape check");
}
export function insertSql(rows, at) {
  const out = [];
  for (let i = 0; i < rows.length; i += MAP_CHUNK) {
    const part = rows.slice(i, i + MAP_CHUNK);
    part.forEach(assertStint);
    out.push(`INSERT INTO entity_map (local_key, ont_id, valid_from, valid_to, origin, created_at, updated_at) VALUES ${part
      .map((r) => `(${[r.local_key, r.ont_id, r.valid_from, r.valid_to, r.origin, at, at].map(lit).join(", ")})`).join(", ")} ON CONFLICT DO NOTHING`);
  }
  if (out.some((s) => s.length > MAX_SQL)) throw new Error("internal: an entity_map statement is too long for one command line");
  return out;
}
export const closeSql = (r, at) => { assertStint(r); return `UPDATE entity_map SET valid_to = ${lit(r.valid_to)}, updated_at = ${lit(at)} WHERE ${stintWhere(r)} AND valid_to IS NULL`; };
export const reopenSql = (r, at) => { assertStint(r); return `UPDATE entity_map SET valid_to = NULL, updated_at = ${lit(at)} WHERE ${stintWhere(r)} AND valid_to = ${lit(r.valid_to)}`; };
// Removes rows this script wrote (same stint, end day and origin), 15 to a statement.
export function removeSql(rows) {
  const out = [];
  for (let i = 0; i < rows.length; i += REMOVE_CHUNK) {
    const part = rows.slice(i, i + REMOVE_CHUNK);
    part.forEach(assertStint);
    out.push(`DELETE FROM entity_map WHERE ${part.map((r) => `(${stintWhere(r)} AND valid_to IS ${lit(r.valid_to)} AND origin = ${lit(r.origin)})`).join(" OR ")}`);
  }
  if (out.some((s) => s.length > MAX_SQL)) throw new Error("internal: an entity_map statement is too long for one command line");
  return out;
}
export const MAP_READ_SQL = "SELECT local_key, ont_id, valid_from, valid_to, origin FROM entity_map ORDER BY id";

// --- The outside world -----------------------------------------------------------------------------
const LOOPBACK = ["127.0.0.1", "localhost", "[::1]"];
// -> { base } | { error }: https, or plain http to this machine only (the token never crosses a network in clear).
export function apiBase(raw) {
  const base = String(raw ?? "").trim().replace(/\/+$/, "");
  if (!base) return { error: "set ZENITH_API or pass --api" };
  let u;
  try { u = new URL(base); } catch { return { error: "the API address is not a URL" }; }
  if (u.protocol === "https:" || (u.protocol === "http:" && LOOPBACK.includes(u.hostname.toLowerCase()))) return { base };
  return { error: "the API address must be https" };
}

// The D1 database name of the DB binding in worker/wrangler.toml.
function dbName(repo) {
  const toml = readFileSync(join(repo, "worker", "wrangler.toml"), "utf8");
  const m = /binding\s*=\s*"DB"[^[]*?database_name\s*=\s*"([^"]+)"/.exec(toml);
  if (!m) throw new Error("worker/wrangler.toml: the DB database name was not found");
  return m[1];
}
// One statement through wrangler, remote, JSON out, from worker/ (as scripts/lane-report.mjs does). -> rows
function wranglerRunner(repo) {
  return (sql) => {
    const args = ["wrangler", "d1", "execute", dbName(repo), "--remote", "--json", "--command", sql];
    const [cmd, pre] = process.platform === "win32"
      ? [process.execPath, [join(dirname(process.execPath), "node_modules", "npm", "bin", "npx-cli.js")]]
      : ["npx", []];
    const r = spawnSync(cmd, [...pre, ...args], { cwd: join(repo, "worker"), encoding: "utf8", maxBuffer: 256 * 1024 * 1024,
      env: { ...process.env, MSYS_NO_PATHCONV: "1" } });
    let parsed = null;
    try { parsed = JSON.parse(r.stdout); } catch { /* not JSON */ }
    if (r.status !== 0 || !Array.isArray(parsed)) {
      const text = parsed?.error?.text || parsed?.error?.message || r.stderr || r.stdout || `exit ${r.status}`;
      throw new Error(String(text).trim().slice(0, 500));
    }
    return parsed[0]?.results ?? [];
  };
}

// --- main ------------------------------------------------------------------------------------------
function parseArgs(argv) {
  const o = { apply: false, check: false, verbose: false, prune: false, maxRows: MAX_MAP_ROWS };
  const take = (i, name) => { if (i + 1 >= argv.length || argv[i + 1].startsWith("--")) throw new Error(`${name} needs a value`); return argv[i + 1]; };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--apply") o.apply = true;
    else if (a === "--check") o.check = true;
    else if (a === "--verbose") o.verbose = true;
    else if (a === "--prune") o.prune = true;
    else if (a === "--max-rows") {
      const v = take(i++, a);
      if (!/^[1-9][0-9]{0,6}$/.test(v)) throw new Error("--max-rows needs a whole number from 1");
      o.maxRows = Number(v);
    }
    else if (a === "--revert") o.revert = take(i++, a);
    else if (a === "--undo-dir") o.undoDir = take(i++, a);
    else if (a === "--api") o.api = take(i++, a);
    else if (a === "--secrets") o.secrets = take(i++, a);
    else if (a.startsWith("--")) throw new Error(`unknown option ${a}`);
    else if (o.file) throw new Error("give one export file");
    else o.file = a;
  }
  if (Boolean(o.file) === Boolean(o.revert)) throw new Error("give an export file, or --revert <undo file>");
  if (o.check && (o.apply || o.revert)) throw new Error("--check runs alone");
  if (o.revert && (o.prune || argv.includes("--max-rows"))) throw new Error("--prune and --max-rows go with an export file, not --revert");
  return o;
}

// main(argv, io) -> exit code (0 done, 1 a write or a check after it failed, 2 refused before any write).
// io (tests): { fetch, wrangler(sql) -> rows, env, log, err, now() -> ms, repo }.
export async function main(argv, io = {}) {
  const log = io.log || ((s) => console.log(s)), errOut = io.err || ((s) => console.error(s));
  const env = io.env || process.env;
  const repo = io.repo || REPO;
  const now = io.now || (() => Date.now());
  let token = "";
  const redact = (s) => (token.length >= 8 ? String(s).split(token).join("[redacted]") : String(s));
  const err = (s) => errOut(redact(s));
  let o;
  try { o = parseArgs(argv); } catch (e) { err(`${e.message}\n${USAGE}`); return 2; }

  // Private files: never inside a git repo.
  const target = o.revert || o.file;
  if (!existsSync(target)) { err(`${o.revert ? "undo file" : "export file"} not found`); return 2; }
  if (gitRootOf(target)) { err(`refused: the ${o.revert ? "undo file" : "export"} is inside a git repo. Keep it in the private folder outside every repo.`); return 2; }
  let doc;
  try { doc = JSON.parse(readFileSync(target, "utf8")); } catch { err("refused: the file is not JSON"); return 2; }

  let undo = null;
  if (o.revert) {
    const bad = checkUndo(doc);
    if (bad.length) { err(`refused: ${bad.join("; ")}`); return 2; }
    undo = doc;
  } else {
    const bad = checkExport(doc);
    if (bad.length) { err(`refused: the export does not match ${FORMAT}:\n  ${bad.join("\n  ")}`); return 2; }
    const keys = doc.entities.reduce((n, e) => n + e.app_keys.length, 0);
    const open = doc.entities.reduce((n, e) => n + e.app_keys.filter((k) => k.valid_to === null).length, 0);
    log(`Card export: ${FORMAT} for ${doc.app}, as of ${doc.as_of}: ${doc.entities.length} companies, ${doc.redirects.length} redirects, `
      + `${keys} key stints (${open} open), ${doc.entities.filter((e) => e.cik).length} with an SEC number, `
      + `${doc.entities.filter((e) => e.card.ir_hosts.length).length} with hosts. Format and hash: OK.`);
    if (o.check) { log("CHECK ONLY: nothing else was read, and nothing was written."); return 0; }
  }

  // The API and the token (the same file the other host scripts read; never printed).
  const api = apiBase(o.api ?? env.ZENITH_API);
  if (api.error) { err(api.error); return 2; }
  const secretsPath = o.secrets || join(repo, ".secrets.local.json");
  try { token = String(JSON.parse(readFileSync(secretsPath, "utf8")).ADMIN_TOKEN || ""); } catch { token = ""; }
  if (token.length < 8) { err("cannot read ADMIN_TOKEN from the secrets file (.secrets.local.json at the top of the main checkout, or --secrets)"); return 2; }
  const fetchImpl = io.fetch || globalThis.fetch;
  const wrangler = io.wrangler || wranglerRunner(repo);
  const call = async (method, path, body) => {
    const init = { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, signal: AbortSignal.timeout(60_000) };
    if (body !== undefined) init.body = JSON.stringify(body);
    let r, text;
    try { r = await fetchImpl(`${api.base}${path}`, init); text = await r.text(); } catch (e) { throw new Error(`${method} ${path}: unreachable (${redact(e?.message || e)})`); }
    let j = null;
    try { j = JSON.parse(text); } catch { /* not JSON */ }
    if (r.status !== 200) throw new Error(`${method} ${path}: HTTP ${r.status}${j?.error ? ` ${JSON.stringify(redact(j.error)).slice(0, 200)}` : ""}`);
    return j;
  };
  const readWatch = async () => {
    const rows = await call("GET", "/v1/admin/earnings?view=watch");
    const bad = checkWatchRows(rows);
    if (bad) throw new Error(bad);
    return rows;
  };
  const readMap = () => {
    try { return wrangler(MAP_READ_SQL); } catch (e) { if (/no such table/i.test(String(e?.message))) return null; throw e; }
  };
  const upsert = async (rows) => {
    let upserted = 0, unchanged = 0;
    for (let i = 0; i < rows.length; i += MAX_UPSERT_ROWS) {
      const j = await call("POST", "/v1/admin/earnings", { action: "watch_upsert", rows: rows.slice(i, i + MAX_UPSERT_ROWS) });
      upserted += Number(j?.upserted) || 0;
      unchanged += Number(j?.unchanged) || 0;
    }
    return { upserted, unchanged };
  };

  let watchRows, mapRows;
  try { watchRows = await readWatch(); mapRows = readMap(); } catch (e) { err(`could not read Zenith: ${e.message}`); return 2; }
  const at = nowIso(now());
  const list = (xs) => (o.verbose && xs.length ? ` [${xs.join(", ")}]` : "");

  if (undo) return revert(undo, { watchRows, mapRows });

  const plan = planSync(doc, { mapRows, watchRows, today: at.slice(0, 10), prune: o.prune });
  const { map, watch } = plan;
  if (mapRows === null) log("entity_map: the table is missing on this database. Apply migration 0048 first; every row below would be new.");
  if (plan.older) log(`This export (as of ${doc.as_of}) is older than one already applied (as of ${plan.newest}); --apply refuses it.`);
  log(`entity_map: ${map.insert.length} rows to add, ${map.close.length} to close (${map.leftoverClosed} of them an older row of a company whose stint the card closed), `
    + `${o.prune ? `${map.remove.length} to remove (--prune), ` : ""}${map.unchanged} unchanged.`);
  log(`  Left alone: ${map.conflictKeys.length} keys Zenith ties to another company today${list(map.conflictKeys)}, `
    + `${map.datesDiffer.length} rows whose end day differs${list(map.datesDiffer)}, ${map.stale + map.notListed} rows the export no longer lists, `
    + `${map.redirected} rows of an old id that now redirects (kept; the old id still resolves), `
    + `${map.badKeys.length} keys outside Zenith's key shape${list(map.badKeys)}.`);
  if (!o.prune && map.prunable) log(`  ${map.prunable} of the rows the export no longer lists were written by this script: --prune removes them (a revert puts them back).`);
  const cikN = watch.changes.filter((c) => c.setsCik).length, hostN = watch.changes.filter((c) => c.addsHosts).length;
  log(`Earnings-watch rows (${UNIVERSE}): ${watch.read} read; ${watch.changes.length} would change (${cikN} get an SEC number, ${hostN} get new hosts); ${watch.unchanged} unchanged.`
    + (watch.otherUniverse ? ` ${watch.otherUniverse} rows of other universes not read.` : ""));
  log(`  Left alone: ${watch.unmatched.length} with no exact company match${list(watch.unmatched)}, `
    + `${watch.notYet.length} whose key passes to a company only on a later day${list(watch.notYet)}, `
    + `${watch.tickerDiffers.length} whose ticker is not one of the company's tickers today${list(watch.tickerDiffers)}, `
    + `${watch.cikDiffers.length} whose SEC number differs from the card${list(watch.cikDiffers)}, `
    + `${watch.conflict.length} whose key Zenith ties to another company${list(watch.conflict)}, ${watch.refused.length} Zenith would refuse as they stand${list(watch.refused)}.`);
  log(`  Card hosts dropped (every matched row): ${watch.hostsRefused} that Zenith's host rules refuse, ${watch.hostsShared} that another company also uses `
    + `(the same host, a parent or a subdomain), ${watch.hostsOver} over the ${MAX_IR_HOSTS}-host limit.`);
  if (o.verbose) {
    for (const c of watch.changes) log(`  ${c.label}: ${c.setsCik ? "gets an SEC number" : "SEC number as it is"}; ${c.added.length ? `hosts to add: ${c.added.join(", ")}` : "no new hosts"}.`);
  } else if (hostN) log(`  New hosts widen what the earnings stage may fetch for those companies: run with --verbose to see each row's new hosts before --apply.`);
  const kept = watch.changes.filter((c) => untouched(c.before, c.after)).length;
  log(`Source keys and aliases: untouched on ${kept} of ${watch.changes.length} rows that would change (every field but cik and ir_hosts goes back as read).`);
  if (kept !== watch.changes.length) { err("refused: a row would change more than cik and ir_hosts"); return 2; }
  const cost = mapCost(map);
  const tooMany = cost.rows > o.maxRows;
  log(`Writes on --apply: ${cost.rows} entity_map rows in ${cost.statements} statements and ${watch.changes.length} watch rows; about ${cost.rowWrites + watch.changes.length} `
    + `database rows written (a new or removed entity_map row also writes its two index entries). Limit: ${o.maxRows} entity_map rows`
    + `${tooMany ? "; --apply refuses this run (far more than a real export; --max-rows raises the limit)" : ""}.`);

  if (!o.apply) { log("DRY RUN: nothing was written. To write, run the same command with --apply."); return 0; }
  if (mapRows === null) { err("refused: entity_map is missing. Apply migration 0048 first."); return 2; }
  if (plan.older) { err("refused: this export is older than one already applied."); return 2; }
  if (tooMany) { err(`refused: ${cost.rows} entity_map rows to write, more than the limit of ${o.maxRows}. Nothing was written.`); return 2; }
  if (!cost.rows && !watch.changes.length) { log("Nothing to change."); return 0; }

  let writes;
  try {
    writes = [...removeSql(map.remove), ...insertSql(map.insert, at), ...map.close.map((r) => closeSql(r, at))];
  } catch (e) { err(`refused: ${e.message}. Nothing was written.`); return 2; }
  const undoDir = resolve(o.undoDir || dirname(resolve(o.file)));
  if (gitRootOf(undoDir)) { err("refused: the undo folder is inside a git repo."); return 2; }
  // Read the watch rows again just before sending. watch_upsert replaces every field (worker/src/earnings-admin.js:88-94),
  // so a row someone changed since the first read (disabled, new aliases, ...) is left alone and kept out of the undo
  // file; only the one request in between remains open to a change.
  let send = watch.changes, moved = [];
  if (watch.changes.length) {
    let fresh;
    try { fresh = await readWatch(); } catch (e) { err(`could not read Zenith again: ${e.message}. Nothing was written.`); return 2; }
    const latest = new Map(fresh.filter((w) => w.universe_id === UNIVERSE).map((w) => [watchKey(w), wholeRow(w)]));
    send = watch.changes.filter((c) => { const n = latest.get(watchKey(c.before)); return Boolean(n) && sameWatch(n, c.before); });
    moved = watch.changes.filter((c) => !send.includes(c)).map((c) => c.label);
    if (moved.length) log(`Watch rows changed since the first read: ${moved.length}, left alone${list(moved)}.`);
  }
  if (!writes.length && !send.length) { log("Nothing left to change."); return 0; }
  // The undo file before any write, so every later step can be put back.
  const undoPath = join(undoDir, `cards-undo-${doc.as_of}-${doc.export_hash.slice(0, 12)}-${at.replace(/[-:]/g, "")}.json`);
  const undoDoc = { format: UNDO_FORMAT, written_at: at, export: { file: basename(o.file), as_of: doc.as_of, export_hash: doc.export_hash },
    entity_map: { inserted: map.insert, closed: map.close, removed: map.remove }, watch: send.map((c) => ({ before: c.before, after: c.after })) };
  try { mkdirSync(undoDir, { recursive: true }); writeFileSync(undoPath, `${JSON.stringify(undoDoc, null, 1)}\n`, { flag: "wx" }); } catch (e) {
    err(`refused: could not write the undo file (${e.code || e.message}). Nothing was written.`); return 2;
  }
  log(`Undo file: ${undoPath}`);
  // The watch rows first (right after the second read), then entity_map, which takes one wrangler run per statement.
  let res = { upserted: 0, unchanged: 0 };
  try { if (send.length) res = await upsert(send.map((c) => c.after)); } catch (e) { err(`watch rows: ${e.message}. Run again, or --revert the undo file.`); return 1; }
  try { for (const sql of writes) wrangler(sql); } catch (e) { err(`entity_map write failed: ${e.message}. Run again, or --revert the undo file.`); return 1; }

  // Read both again and check every change.
  let after, afterMap;
  try { after = await readWatch(); afterMap = readMap() || []; } catch (e) { err(`written, but the check could not read Zenith: ${e.message}`); return 1; }
  const cur = new Map(after.filter((w) => w.universe_id === UNIVERSE).map((w) => [watchKey(w), wholeRow(w)]));
  const watchOk = send.filter((c) => { const n = cur.get(watchKey(c.after)); return n && sameWatch(n, c.after); }).length;
  const keysOk = send.filter((c) => { const n = cur.get(watchKey(c.after)); return n && untouched(n, c.before); }).length;
  const mapOk = map.insert.filter((s) => afterMap.some((r) => sameStint(s, r) && (r.valid_to ?? null) === s.valid_to)).length
    + map.close.filter((s) => afterMap.some((r) => sameStint(s, r) && r.valid_to === s.valid_to)).length
    + map.remove.filter((s) => !afterMap.some((r) => sameStint(s, r))).length;
  log(`APPLIED: entity_map ${mapOk} of ${cost.rows} rows as planned; watch rows ${watchOk} of ${send.length} as planned `
    + `(${res.upserted} upserted, ${res.unchanged} unchanged)${moved.length ? `, ${moved.length} changed by someone else during the run and left alone` : ""}; `
    + `source keys and aliases untouched on ${keysOk} of ${send.length}.`);
  return watchOk === send.length && keysOk === send.length && mapOk === cost.rows ? 0 : 1;

  async function revert(u, state) {
    const p = planRevert(u, state);
    log(`Undo file of ${u.written_at}, export as of ${u.export?.as_of ?? "?"}.`);
    log(`entity_map: ${p.map.remove.length} rows to remove, ${p.map.reopen.length} to open again, ${p.map.reinsert.length} to put back (removed by --prune), `
      + `${p.map.already} already as before, ${p.map.changed.length} changed since (left alone)${list(p.map.changed)}.`);
    log(`Earnings-watch rows: ${p.watch.restore.length} to restore, ${p.watch.already} already as before, ${p.watch.changed.length} changed since (left alone)${list(p.watch.changed)}, `
      + `${p.watch.missing.length} missing${list(p.watch.missing)}.`);
    if (!o.apply) { log("DRY RUN: nothing was written. To put back, run the same command with --apply."); return 0; }
    const mapN = p.map.remove.length + p.map.reopen.length + p.map.reinsert.length;
    if (!mapN && !p.watch.restore.length) { log("Nothing to put back."); return 0; }
    // As in --apply: read the watch rows again just before sending, and put back only rows still as that run left them.
    let restore = p.watch.restore;
    if (restore.length) {
      let fresh;
      try { fresh = await readWatch(); } catch (e) { err(`could not read Zenith again: ${e.message}. Nothing was written.`); return 2; }
      const latest = new Map(fresh.filter((w) => w.universe_id === UNIVERSE).map((w) => [watchKey(w), wholeRow(w)]));
      restore = restore.filter((x) => { const n = latest.get(watchKey(x.before)); return Boolean(n) && sameWatch(n, x.after); });
      if (restore.length < p.watch.restore.length) log(`Watch rows changed since the first read: ${p.watch.restore.length - restore.length}, left alone.`);
    }
    try { if (restore.length) await upsert(restore.map((x) => x.before)); } catch (e) { err(`watch rows: ${e.message}. Run the revert again.`); return 1; }
    try {
      for (const sql of [...removeSql(p.map.remove), ...p.map.reopen.map((r) => reopenSql(r, at)), ...insertSql(p.map.reinsert, at)]) wrangler(sql);
    } catch (e) { err(`entity_map revert failed: ${e.message}. Run the revert again.`); return 1; }
    let again;
    try { again = planRevert(u, { watchRows: await readWatch(), mapRows: readMap() || [] }); } catch (e) { err(`put back, but the check could not read Zenith: ${e.message}`); return 1; }
    const left = again.map.remove.length + again.map.reopen.length + again.map.reinsert.length + again.watch.restore.length;
    log(`REVERTED: ${mapN} entity_map rows and ${restore.length} watch rows put back; ${left} still to put back.`);
    return left ? 1 : 0;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
