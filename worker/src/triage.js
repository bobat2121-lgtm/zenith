// Triage: a deterministic, report-only score (0-100) for every skipped row of both pipelines, kept in
// skip_triage with the hit codes that made it, so Left out can rank skipped rows by how likely they are to
// matter (left-out-rank.js). The score admits nothing: no row changes state, nothing reaches the grader.
//   score : triageScore(row, pipeline): fixed weights (TRIAGE_WEIGHTS) over structures the repo already
//           holds (text-class.js, the rubric build's MATCH terms and accounts, covered.json, the SEC form
//           names, the investor-day, money and percent patterns, the rubric's floor ids). No term list here.
//   stages: triageTick(env, { now }), from intake-stages.js near the end of the cron tick:
//           the hourly pass (minutes 25-29) scores the skipped rows after a per-pipeline mark (meta
//           triage_hw:<pipeline>), 200 a pipeline; the daily sweep (00:40-00:44 UTC) scores skipped rows
//           with no score of the current version (a row skipped after the pass went by, or a new version).
//   admin : triageBackfill(env, body) for POST /v1/admin/ledger {action: "triage_backfill"} (ledger-admin.js).
//   tile  : triageCheck(c), run by ledger-checks.js: skipped rows over 2 hours old without a current score.
// Every write is an upsert that rescores only when the version differs, so a rerun writes 0. Each
// statement's bound JSON is at most 60,000 bytes. The stages never log; a failure warns once, never throws.
// Switch (Worker secret): TRIAGE=off (trimmed, any case): no pass and no sweep; the ranked route still reads
// what exists; unset or any other value is on.
import COVERED from "./covered.json";
import { MATCH, CORE } from "./rubric.generated.js";
import { nowIso, phraseRegex, parseFloors, SEC_FORM_RE, INVESTOR_DAY_RE, LATE_WINDOW_DAYS, RECORD_LOOKBACK_DAYS } from "./lib.js";
import { MONEY_RE, PCT_RE, isDocumentTitle } from "./excerpt.js";
import { textClass } from "./text-class.js";
import { isOwnLane } from "./ingest.js";
import { universeFor } from "./ledger.js";

export const triageOn = (env) => String(env?.TRIAGE ?? "").trim().toLowerCase() !== "off";

// The weights, one frozen table (a test pins it).
export const TRIAGE_WEIGHTS = Object.freeze({
  class: Object.freeze({ record: 30, issuer: 25, wire: 20, press: 5 }),
  own: 15, subj: 5, name: 20, acct: 10, tag: 10, form: 10, iday: 10, money: 10, pct: 5, floor: 10, doc: 5, fresh: 10, old: -10,
});
export const TRIAGE_TEXT_CHARS = 2_500; // stored text read for money and percent
export const TRIAGE_PAGE = 200; // rows a pipeline per hourly pass
export const TRIAGE_BACKFILL_MAX = 500; // rows per backfill or sweep page
export const TRIAGE_SWEEP_PAGES = 4; // pages per pipeline per daily sweep
export const TRIAGE_HITS_MAX = 400; // bytes of hit-code JSON a row keeps
export const TRIAGE_JSON_MAX = 60_000; // bytes of bound JSON per statement
export const TRIAGE_WAIT_MS = 2 * 3_600_000; // the tile counts skipped rows older than this
export const PIPELINES = Object.freeze(["coverage", "aux"]);
const FLOOR_WORD_MIN = 6;
const DAY_MS = 86_400_000;
const ERROR_MAX = 200;
const has = (o, k) => Object.prototype.hasOwnProperty.call(o || {}, k);
const bytes = (s) => new TextEncoder().encode(s).length;

// --- The catalog: built once per isolate from the bundled files; tests pass their own ----------------
// FNV-1a (32-bit) over the UTF-8 bytes, as 8 hex digits.
export function fnv1a(s) {
  let h = 0x811c9dc5;
  for (const b of new TextEncoder().encode(String(s))) { h ^= b; h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, "0");
}

// covered: covered.json; match: the rubric build's MATCH; core: core.md (its floor table); ownLane(key):
// a covered company's own source. version: "t1-" + FNV-1a of the sorted floor words, so a rubric change
// to the floor ids re-versions every score (the sweep and the backfill rescore rows of another version).
export function triageCatalog({ covered = COVERED, match = MATCH, core = CORE, ownLane } = {}) {
  const tickers = Object.keys(match || {});
  const terms = tickers.flatMap((t) => match[t]?.terms || []);
  const accounts = [...tickers.flatMap((t) => match[t]?.accounts || []), ...Object.values(covered?.media_accounts || {}).flat()];
  const floorWords = [...new Set(Object.keys(parseFloors(core)).flatMap((id) => id.split("_")).filter((w) => w.length >= FLOOR_WORD_MIN))].sort();
  return Object.freeze({
    covered, tickers: new Set(covered?.tickers || []), name: phraseRegex(terms), acct: phraseRegex(accounts), floor: phraseRegex(floorWords), floorWords,
    ownLane: typeof ownLane === "function" ? ownLane : (key) => has(covered?.sources, key), version: `t1-${fnv1a(floorWords.join("\n"))}`,
  });
}
let DEFAULT = null;
export const defaultCatalog = () => (DEFAULT ??= triageCatalog({ ownLane: isOwnLane }));
export const triageVersion = (cat = defaultCatalog()) => cat.version;

// --- The score ------------------------------------------------------------------------------------------
// A leading "[T]" or "[T/U]" tag of the title (news-monitor's matcher prefix).
const LEAD_GROUP = /^\s*\[([^\]]{1,40})\]/;
const tagged = (title, tickers) => {
  const m = LEAD_GROUP.exec(title);
  return Boolean(m) && m[1].split("/").some((t) => tickers.has(t.trim().toUpperCase()));
};
// A title token, or two adjacent tokens ("Form 4", "SC 13D"), that is an SEC form name. Only enclosing
// brackets and a trailing ":", "," or ";" are dropped ("(8-K)" and "8-K:" read 8-K); "$25", "25%", "25."
// and "'25" keep their marks, so a marked money, percent or year figure never reads as a form name.
const EDGE = /^[([]+|[)\]:,;]+$/g;
const secForm = (title) => {
  const tokens = title.split(/\s+/).map((t) => t.replace(EDGE, "")).filter(Boolean);
  return tokens.some((t, k) => SEC_FORM_RE.test(t) || (k + 1 < tokens.length && SEC_FORM_RE.test(`${t} ${tokens[k + 1]}`)));
};
const ageDays = (published, firstSeen) => {
  const pub = Date.parse(published ?? ""), seen = Date.parse(firstSeen ?? "");
  return Number.isFinite(pub) && Number.isFinite(seen) ? (seen - pub) / DAY_MS : null;
};

// row: an items or aux_items row ({ source_key, url, title, published, nm_first_seen, text?, coverage_subject? }).
// Returns { score (0-100), class, hits } with the hit codes in the weight table's order.
export function triageScore(row, pipeline, cat = defaultCatalog()) {
  const W = TRIAGE_WEIGHTS;
  const hits = [];
  let score = 0;
  const hit = (code, points) => { hits.push(code); score += points; };
  const cls = textClass(row, { covered: cat.covered });
  hit(`c:${cls}`, has(W.class, cls) ? W.class[cls] : W.class.press);
  if (pipeline === "coverage" && cat.ownLane(String(row?.source_key ?? ""))) hit("own", W.own);
  if (pipeline === "aux" && Number(row?.coverage_subject) === 1) hit("subj", W.subj);
  const title = String(row?.title ?? "");
  if (cat.name?.test(title)) hit("name", W.name);
  if (cat.acct?.test(title)) hit("acct", W.acct);
  if (tagged(title, cat.tickers)) hit("tag", W.tag);
  if (secForm(title)) hit("form", W.form);
  if (INVESTOR_DAY_RE.test(title)) hit("iday", W.iday);
  const text = `${title}\n${String(row?.text ?? "").slice(0, TRIAGE_TEXT_CHARS)}`;
  if (MONEY_RE.test(text)) hit("money", W.money);
  if (PCT_RE.test(text)) hit("pct", W.pct);
  if (cat.floor?.test(title)) hit("floor", W.floor);
  if (isDocumentTitle(title)) hit("doc", W.doc);
  const age = ageDays(row?.published, row?.nm_first_seen);
  if (age != null && age <= LATE_WINDOW_DAYS) hit("fresh", W.fresh);
  else if (age != null && age > RECORD_LOOKBACK_DAYS) hit("old", W.old);
  while (hits.length && bytes(JSON.stringify(hits)) > TRIAGE_HITS_MAX) hits.pop();
  return { score: Math.max(0, Math.min(100, score)), class: cls, hits };
}

// --- SQL ------------------------------------------------------------------------------------------------
// The columns a score reads (aux_items has no ticker), each prefixed with a (an alias and a dot, or "").
const COLS = {
  coverage: (a) => `${a}id, ${a}source_key, ${a}ticker, ${a}url, ${a}title, ${a}published, ${a}nm_first_seen, ${a}skip_reason,
       substr(${a}excerpt, 1, ${TRIAGE_TEXT_CHARS}) AS text`,
  aux: (a) => `${a}id, ${a}source_key, ${a}entity_key, ${a}entity_name, ${a}coverage_subject, ${a}url, ${a}title, ${a}published, ${a}nm_first_seen,
       ${a}skip_reason, substr(${a}excerpt, 1, ${TRIAGE_TEXT_CHARS}) AS text`,
};
const TABLE = { coverage: "items", aux: "aux_items" };
export const TRIAGE_SQL = {
  // The hourly page: the + keeps the plan on the primary key (rowid > ?).
  page: Object.fromEntries(PIPELINES.map((p) => [p, `SELECT ${COLS[p]("")} FROM ${TABLE[p]} WHERE id > ?1 AND +state = 'skipped' ORDER BY id LIMIT ${TRIAGE_PAGE}`])),
  max: Object.fromEntries(PIPELINES.map((p) => [p, `SELECT COALESCE(MAX(id), 0) AS m FROM ${TABLE[p]}`])),
  // The sweep and the backfill: skipped rows with no score of this version. ?1 after, ?2 universe, ?3 pipeline, ?4 version, ?5 limit.
  unscored: Object.fromEntries(PIPELINES.map((p) => [p, `SELECT ${COLS[p]("i.")} FROM ${TABLE[p]} i WHERE i.id > ?1 AND i.state = 'skipped'
   AND NOT EXISTS (SELECT 1 FROM skip_triage t WHERE t.universe_id = ?2 AND t.pipeline = ?3 AND t.item_id = i.id AND t.version = ?4)
 ORDER BY i.id LIMIT ?5`])),
  // ?1 universe, ?2 pipeline, ?3 version, ?4 scored_at, ?5 the page's JSON.
  upsert: `INSERT INTO skip_triage (universe_id, pipeline, item_id, score, class, hits, skip_reason, version, scored_at)
SELECT ?1, ?2, json_extract(value, '$.id'), json_extract(value, '$.score'), json_extract(value, '$.class'), json_extract(value, '$.hits'),
       json_extract(value, '$.reason'), ?3, ?4
  FROM json_each(?5) WHERE true
ON CONFLICT (universe_id, pipeline, item_id) DO UPDATE SET score = excluded.score, class = excluded.class, hits = excluded.hits,
  skip_reason = excluded.skip_reason, version = excluded.version, scored_at = excluded.scored_at
WHERE skip_triage.version != excluded.version`,
  metaGet: "SELECT value FROM meta WHERE key = ?1",
  metaSet: "INSERT INTO meta (key, value) VALUES (?1, ?2) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
  // The tile, per pipeline. ?1 universe, ?2 pipeline, ?3 version, ?4 now minus 2 hours.
  tile: Object.fromEntries(PIPELINES.map((p) => [p, `SELECT COUNT(*) AS skipped, TOTAL(s.item_id IS NOT NULL) AS scored,
       TOTAL(s.item_id IS NULL AND i.ingested_at < ?4) AS waiting, TOTAL(s.score < 20) AS b0_19, TOTAL(s.score >= 20 AND s.score < 40) AS b20_39,
       TOTAL(s.score >= 40 AND s.score < 60) AS b40_59, TOTAL(s.score >= 60) AS b60_100
  FROM ${TABLE[p]} i LEFT JOIN skip_triage s ON s.universe_id = ?1 AND s.pipeline = ?2 AND s.item_id = i.id AND s.version = ?3
 WHERE i.state = 'skipped'`])),
};
export const markKey = (pipeline) => `triage_hw:${pipeline}`;

// --- Writes ---------------------------------------------------------------------------------------------
// Splits a list so each part's JSON is at most TRIAGE_JSON_MAX bytes.
export function jsonParts(list, max = TRIAGE_JSON_MAX) {
  const parts = [];
  let part = [], size = 2;
  for (const x of list) {
    const n = bytes(JSON.stringify(x)) + 1;
    if (part.length && size + n > max) { parts.push(part); part = []; size = 2; }
    part.push(x);
    size += n;
  }
  if (part.length) parts.push(part);
  return parts;
}
const changes = (r) => (Number.isFinite(r?.meta?.changes) ? r.meta.changes : 0);

// The page's rows as the upsert's JSON entries.
export const scoreRows = (rows, pipeline, cat) => rows.map((r) => {
  const s = triageScore(r, pipeline, cat);
  return { id: Number(r.id), score: s.score, class: s.class, hits: s.hits, reason: r.skip_reason == null ? null : String(r.skip_reason).slice(0, 40) };
});

// One db.batch of the page's statements; the rows written (a row already scored at this version is not).
async function writeScores(db, pipeline, entries, { universe, version, at }) {
  if (!entries.length) return 0;
  const stmts = jsonParts(entries).map((part) => db.prepare(TRIAGE_SQL.upsert).bind(universe, pipeline, version, at, JSON.stringify(part)));
  return (await db.batch(stmts)).reduce((k, r) => k + changes(r), 0);
}

// --- Warnings: once per stage and database binding ------------------------------------------------------
const warned = new WeakMap();
const shared = {};
export function triageWarnOnce(holder, stage, e) {
  try {
    const key = holder && typeof holder === "object" ? holder : shared;
    if (!warned.has(key)) warned.set(key, new Set());
    const seen = warned.get(key);
    if (seen.has(stage)) return;
    seen.add(stage);
    console.warn(`triage: ${stage} unavailable`, String(e?.message ?? e).slice(0, ERROR_MAX));
  } catch { /* never throws */ }
}

// --- The hourly pass ------------------------------------------------------------------------------------
// Minutes 25-29 of every hour (one five-minute tick).
export const isTriageTick = (t) => { const d = new Date(t); return Number.isFinite(d.getTime()) && d.getUTCMinutes() >= 25 && d.getUTCMinutes() < 30; };
// 00:40-00:44 UTC (one tick a day, before the daily checks at 00:50).
export const isTriageSweepTick = (t) => { const d = new Date(t); return Number.isFinite(d.getTime()) && d.getUTCHours() === 0 && d.getUTCMinutes() >= 40 && d.getUTCMinutes() < 45; };

// One pipeline: the skipped rows after the mark, up to TRIAGE_PAGE. The mark moves to the page's last id
// when the page is full, else to MAX(id) read at the start (a row still pending then is the sweep's).
export async function triagePass(db, pipeline, { cat = defaultCatalog(), at = nowIso(), universe = universeFor() } = {}) {
  const raw = (await db.prepare(TRIAGE_SQL.metaGet).bind(markKey(pipeline)).first())?.value;
  const mark = /^\d{1,15}$/.test(String(raw ?? "")) ? Number(raw) : 0;
  const max = Number((await db.prepare(TRIAGE_SQL.max[pipeline]).first())?.m) || 0;
  const rows = (await db.prepare(TRIAGE_SQL.page[pipeline]).bind(mark).all()).results || [];
  const written = await writeScores(db, pipeline, scoreRows(rows, pipeline, cat), { universe, version: cat.version, at });
  const next = rows.length === TRIAGE_PAGE ? Number(rows.at(-1).id) : Math.max(mark, max);
  if (next !== mark) await db.prepare(TRIAGE_SQL.metaSet).bind(markKey(pipeline), String(next)).run();
  return { scanned: rows.length, written, mark: next };
}

// --- The sweep and the backfill: skipped rows with no score of the current version -----------------------
// One page after `after`: { scanned, scored, written, next_after, done }. dry: score, write nothing.
export async function triageUnscoredPage(db, pipeline, { after = 0, limit = TRIAGE_BACKFILL_MAX, dry = false, cat = defaultCatalog(), at = nowIso(),
  universe = universeFor() } = {}) {
  const rows = (await db.prepare(TRIAGE_SQL.unscored[pipeline]).bind(after, universe, pipeline, cat.version, limit).all()).results || [];
  const entries = scoreRows(rows, pipeline, cat);
  const written = dry ? 0 : await writeScores(db, pipeline, entries, { universe, version: cat.version, at });
  return { scanned: rows.length, scored: entries.length, written, next_after: rows.length ? Number(rows.at(-1).id) : after, done: rows.length < limit };
}

export async function triageSweep(db, pipeline, opts = {}) {
  let after = 0, scanned = 0, written = 0, pages = 0, done = false;
  while (!done && pages < TRIAGE_SWEEP_PAGES) {
    const r = await triageUnscoredPage(db, pipeline, { ...opts, after });
    pages += 1; scanned += r.scanned; written += r.written; after = r.next_after; done = r.done;
  }
  return { scanned, written, pages, done };
}

// The cron stage (intake-stages.js). Returns { ran: false, skipped } or { ran: true, coverage, aux }; each
// pipeline in its own try/catch (a failure warns once). cat: tests only.
export async function triageTick(env, { now, cat } = {}) {
  if (!triageOn(env)) return { ran: false, skipped: "off" };
  const t = Number(now);
  const pass = isTriageTick(t), sweep = isTriageSweepTick(t);
  if (!pass && !sweep) return { ran: false, skipped: "time" };
  const opts = { cat: cat ?? defaultCatalog(), at: nowIso(t) };
  const out = { ran: true };
  for (const pipeline of PIPELINES) {
    try { out[pipeline] = pass ? await triagePass(env.DB, pipeline, opts) : await triageSweep(env.DB, pipeline, opts); }
    catch (e) { out[pipeline] = { error: 1 }; triageWarnOnce(env.DB, pass ? "pass" : "sweep", e); }
  }
  return out;
}

// POST /v1/admin/ledger {action: "triage_backfill", pipeline: "coverage" | "aux", after? (an item id, default 0),
// limit? (1-500, default 500), dry_run}: one page of skipped rows with no score of the current version, scored
// and (dry_run false) written. Answers { pipeline, version, scanned, scored, written, next_after, done, dry_run };
// pass next_after as after until done. A second run over the same rows writes 0.
export async function triageBackfill(env, body) {
  const pipeline = body?.pipeline;
  if (!PIPELINES.includes(pipeline)) return { error: "pipeline must be coverage or aux" };
  const after = body?.after == null ? 0 : Number(body.after);
  if (!Number.isSafeInteger(after) || after < 0) return { error: "after must be an item id (0 or more)" };
  const limit = body?.limit == null ? TRIAGE_BACKFILL_MAX : Number(body.limit);
  if (!Number.isInteger(limit) || limit < 1 || limit > TRIAGE_BACKFILL_MAX) return { error: `limit must be 1-${TRIAGE_BACKFILL_MAX}` };
  const dry = body?.dry_run !== false;
  const cat = defaultCatalog();
  const r = await triageUnscoredPage(env.DB, pipeline, { after, limit, dry, cat });
  return { pipeline, version: cat.version, ...r, dry_run: dry };
}

// --- The tile -------------------------------------------------------------------------------------------
// value: skipped rows ingested over 2 hours before the check with no score of the current version, both
// pipelines; expect 0; warn above. detail per pipeline: skipped, scored, waiting and the score bands of
// the scored rows. Counts and the version only. A read that throws: error (ledger-checks.js writes it).
export async function triageCheck(c) {
  const cat = defaultCatalog();
  const since = nowIso(Number(c.now) - TRIAGE_WAIT_MS);
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const detail = { version: cat.version };
  let value = 0;
  for (const pipeline of PIPELINES) {
    const r = await c.db.prepare(TRIAGE_SQL.tile[pipeline]).bind(c.universe ?? universeFor(), pipeline, cat.version, since).first();
    detail[pipeline] = { skipped: num(r?.skipped), scored: num(r?.scored), waiting: num(r?.waiting),
      bands: { b0_19: num(r?.b0_19), b20_39: num(r?.b20_39), b40_59: num(r?.b40_59), b60_100: num(r?.b60_100) } };
    value += detail[pipeline].waiting;
  }
  return { status: value > 0 ? "warn" : "ok", value, expect: 0, detail };
}
