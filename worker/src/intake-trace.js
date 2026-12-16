// Intake trace: counts the news-monitor rows that neither pipeline stores, per first-seen day (UTC),
// source and reason, in intake_unrouted, so the daily `intake` tile can show that every row collected
// on a day is stored (on Coverage or Auxiliary) or counted here.
//   ingest: ingest.js notes each window's rows that neither pipeline stores in one in-memory tally
//           (noteUnrouted: pure, no D1) and, after its window loop, makes one write for the whole run
//           (traceUnrouted) under an 8-second timer, also when a later window throws (the windows already
//           committed are counted; the error then propagates unchanged). The cursors are written before it;
//           a failed or slow write warns once and never stops ingest or throws.
//   tile  : intakeCheck(c), run by ledger-checks.js for one UTC day. Counts only.
// Coverage stores a row whose source is covered or a counterparty and whose route has a ticker
// (ingest.js routeRow); Auxiliary stores one auxRoute names that Coverage does not own (auxiliary.js
// scanAux). Any other row is counted under one reason (these words live only in this table):
//   ops_source    a probe_ or site_ key, or edgar_latest
//   excluded      a key in aux-sources.json exclude
//   covered_copy  a managed_ or ia_ copy of a covered source
//   same_url      Coverage already holds that source's URL under an earlier row, and Auxiliary does not store it
//   no_route      anything else
// The table keeps counts, rowid bounds and the first 50 news-monitor rowids of each (day, source,
// reason), never row text. A window replayed after a cursor reset adds nothing: the upsert takes only
// rows after the last counted one, and a row Coverage already stores is never a same_url fold.
// Switch (Worker secret): INTAKE_TRACE=off (trimmed, any case) sends no statement naming intake_unrouted
// and the tile warns not_recording; unset or any other value is on.
import AUX from "./aux-sources.json";
import COVERED from "./covered.json";
import { nowIso } from "./lib.js";

export const traceOn = (env) => String(env?.INTAKE_TRACE ?? "").trim().toLowerCase() !== "off";

export const TRACE_TIMEOUT_MS = 8_000;
export const TRACE_IDS_MAX = 50;
const JSON_MAX = 60_000; // bytes of bound JSON in one statement
const ERROR_MAX = 200;
const DAY_MS = 86_400_000;
const has = (o, k) => Object.prototype.hasOwnProperty.call(o || {}, k);
const bytes = (s) => new TextEncoder().encode(s).length;

// Why no pipeline stores a row of this source (the row is neither Coverage's nor Auxiliary's).
export function unroutedReason(sourceKey, { exclude = AUX.exclude, coveredSources = COVERED.sources } = {}) {
  const key = String(sourceKey ?? "").trim();
  if (/^(probe|site)_/.test(key) || key === "edgar_latest") return "ops_source";
  if (has(exclude, key)) return "excluded";
  let m = /^managed_(.+)$/.exec(key);
  if (m) {
    const rest = m[1];
    const x = rest.length > 5 && rest.endsWith("_news") ? rest.slice(0, -5) : rest;
    if ([x, x.replace(/-/g, "_"), rest, rest.replace(/-/g, "_")].some((c) => has(coveredSources, c))) return "covered_copy";
  }
  m = /^ia_(.+)$/.exec(key);
  if (m && has(coveredSources, m[1])) return "covered_copy";
  return "no_route";
}

// --- Warnings: once per stage and database binding --------------------------------------------------
const warned = new WeakMap();
const shared = {};
function warnOnce(holder, stage, e) {
  try {
    const key = holder && typeof holder === "object" ? holder : shared;
    if (!warned.has(key)) warned.set(key, new Set());
    const seen = warned.get(key);
    if (seen.has(stage)) return;
    seen.add(stage);
    console.warn(`intake trace: ${stage} unavailable`, String(e?.message ?? e).slice(0, ERROR_MAX));
  } catch { /* never throws */ }
}

// --- The tally (pure) ----------------------------------------------------------------------------------
// One per ingest run. env: the Worker env (its DB binding keys the warn-once).
export const newTally = (env) => ({ entries: new Map(), folded: [], holder: env?.DB ?? null });

const dayOf = (firstSeen) => { const d = String(firstSeen ?? "").slice(0, 10); return /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : "0000-00-00"; };
const sourceOf = (key) => String(key ?? "").slice(0, 120) || "-";

function count(tally, row, reason) {
  const id = Number(row.nm_rowid);
  if (!Number.isSafeInteger(id)) return;
  const day = dayOf(row.first_seen), source = sourceOf(row.source_key);
  const key = JSON.stringify([day, source, reason]);
  let e = tally.entries.get(key);
  if (!e) tally.entries.set(key, (e = { day, source, reason, n: 0, first: id, last: id, ids: [] }));
  e.n += 1;
  if (id < e.first) e.first = id;
  if (id > e.last) e.last = id;
  if (e.ids.length < TRACE_IDS_MAX && !e.ids.includes(id)) e.ids.push(id);
}

// After one window's batch: scanned, every news-monitor row of the window (before any source filter);
// inserts, [nm_rowid, statement index] of each Coverage INSERT in the batch; results, the batch's results;
// auxStores(row), whether the auxiliary ingest stores the row. A Coverage INSERT that changed nothing is a
// fold onto a stored row (checked against items before the write: a replayed row is not one).
export function noteUnrouted(tally, scanned, { inserts = [], results = [], auxStores = () => false } = {}) {
  if (!tally) return;
  try {
    const coverage = new Map(inserts.map(([id, j]) => [id, Number(results[j]?.meta?.changes) > 0]));
    for (const r of scanned || []) {
      if (coverage.get(r.nm_rowid) === true) continue;
      if (auxStores(r)) continue;
      if (coverage.has(r.nm_rowid)) tally.folded.push(r);
      else count(tally, r, unroutedReason(r.source_key));
    }
  } catch (e) {
    warnOnce(tally.holder, "tally", e);
  }
}

// Splits a list so each part's JSON is at most JSON_MAX bytes.
function jsonParts(list) {
  const parts = [];
  let part = [], size = 2;
  for (const x of list) {
    const n = bytes(JSON.stringify(x)) + 1;
    if (part.length && size + n > JSON_MAX) { parts.push(part); part = []; size = 2; }
    part.push(x);
    size += n;
  }
  if (part.length) parts.push(part);
  return parts;
}

export const TRACE_SQL = {
  stored: "SELECT nm_rowid FROM items WHERE nm_rowid IN (SELECT value FROM json_each(?1))",
  upsert: `INSERT INTO intake_unrouted (day, source_key, reason, n, first_rowid, last_rowid, nm_rowids, updated_at)
SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]'), json_extract(value, '$[3]'),
       json_extract(value, '$[4]'), json_extract(value, '$[5]'), json_extract(value, '$[6]'), ?2
  FROM json_each(?1) WHERE true
ON CONFLICT (day, source_key, reason) DO UPDATE SET n = n + excluded.n, last_rowid = excluded.last_rowid,
  nm_rowids = CASE WHEN json_array_length(intake_unrouted.nm_rowids) >= ${TRACE_IDS_MAX} THEN intake_unrouted.nm_rowids
    ELSE (SELECT json_group_array(v) FROM (SELECT value AS v FROM json_each(intake_unrouted.nm_rowids)
          UNION SELECT value FROM json_each(excluded.nm_rowids) ORDER BY 1 LIMIT ${TRACE_IDS_MAX})) END,
  updated_at = excluded.updated_at
WHERE excluded.first_rowid > intake_unrouted.last_rowid`,
  since: "INSERT OR IGNORE INTO meta (key, value) VALUES ('intake_trace_since', ?1)",
};

async function writeTrace(db, tally, now) {
  // Folds: a row Coverage already stores (a replayed window) is not one.
  if (tally.folded.length) {
    const stored = new Set();
    for (const part of jsonParts(tally.folded.map((r) => Number(r.nm_rowid)))) {
      for (const x of (await db.prepare(TRACE_SQL.stored).bind(JSON.stringify(part)).all()).results || []) stored.add(Number(x.nm_rowid));
    }
    for (const r of tally.folded) if (!stored.has(Number(r.nm_rowid))) count(tally, r, "same_url");
    tally.folded = [];
  }
  const rows = [...tally.entries.values()].sort((a, b) => a.first - b.first)
    .map((e) => [e.day, e.source, e.reason, e.n, e.first, e.last, [...e.ids].sort((a, b) => a - b)]);
  if (!rows.length) return 0;
  const stmts = jsonParts(rows).map((part) => db.prepare(TRACE_SQL.upsert).bind(JSON.stringify(part), now));
  stmts.push(db.prepare(TRACE_SQL.since).bind(now));
  await db.batch(stmts);
  return rows.reduce((k, r) => k + r[3], 0);
}

// The run's one write (after the window loop): the rows counted, or 0 when there was nothing to write, the
// write failed or the timer ran out first (a warning, once). Never throws.
export async function traceUnrouted(env, tally, now = nowIso(), { timeoutMs = TRACE_TIMEOUT_MS } = {}) {
  if (!tally || (!tally.entries.size && !tally.folded.length)) return 0;
  let timer;
  try {
    const work = Promise.resolve().then(() => writeTrace(env.DB, tally, now)).catch((e) => { warnOnce(tally.holder, "write", e); return 0; });
    const late = new Promise((resolve) => { timer = setTimeout(() => resolve(null), timeoutMs); });
    const n = await Promise.race([work, late]);
    if (n === null) { warnOnce(tally.holder, "write", new Error(`no answer in ${timeoutMs} ms`)); return 0; }
    return n;
  } catch (e) {
    warnOnce(tally.holder, "write", e);
    return 0;
  } finally {
    clearTimeout(timer);
  }
}

// --- The tile ------------------------------------------------------------------------------------------
// Day D (c.day), bound B: the lower of meta nm_cursor and aux_nm_cursor (0 when unset).
//   collected: news-monitor rows first seen on D (one covering scan; n_bound those up to B)
//   stored   : distinct news-monitor rows on items or aux_items first seen on D, up to B; an article added by hand (nm_rowid below 0) is not one
//   unrouted : this table's counts for D, by reason
// ok when collected (up to B) = stored + unrouted, or nothing was collected; warn lag when a row of D is
// past B, else red (unexplained) when more was collected, unless the trace began after D did (meta
// intake_trace_since): warn partial; warn over when fewer. INTAKE_TRACE=off: warn not_recording, no read.
// value: the rows of D past B (lag), else the difference; expect 0.
// No news-monitor binding, or a read that throws: error (ledger-checks.js writes it).
export const INTAKE_SQL = {
  meta: "SELECT key, value FROM meta WHERE key IN ('nm_cursor', 'aux_nm_cursor', 'intake_trace_since')",
  collected: "SELECT COUNT(*) AS n, MAX(rowid) AS hi, SUM(rowid <= ?3) AS n_bound FROM items WHERE first_seen >= ?1 AND first_seen < ?2",
  stored: `SELECT COUNT(*) AS n FROM (SELECT nm_rowid FROM items WHERE nm_first_seen >= ?1 AND nm_first_seen < ?2 AND nm_rowid <= ?3 AND +nm_rowid > 0
  UNION SELECT nm_rowid FROM aux_items WHERE nm_first_seen >= ?1 AND nm_first_seen < ?2 AND nm_rowid <= ?3 AND +nm_rowid > 0)`,
  unrouted: "SELECT reason, SUM(n) AS n FROM intake_unrouted WHERE day = ?1 GROUP BY reason",
};

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const dayStart = (day) => `${day}T00:00:00.000Z`;

// c: { db, news, day, trace } from ledger-checks.js runChecks (trace: traceOn(env)).
export async function intakeCheck(c) {
  if (c.trace === false) return { status: "warn", value: null, expect: 0, detail: { reason: "not_recording" } };
  if (!c.news || typeof c.news.prepare !== "function") throw new Error("no news-monitor binding");
  const from = dayStart(c.day), to = dayStart(new Date(Date.parse(from) + DAY_MS).toISOString().slice(0, 10));
  const meta = Object.fromEntries(((await c.db.prepare(INTAKE_SQL.meta).all()).results || []).map((r) => [r.key, r.value]));
  const cursor = (k) => (meta[k] != null && Number.isFinite(Number(meta[k])) ? Number(meta[k]) : 0);
  const bound = Math.min(cursor("nm_cursor"), cursor("aux_nm_cursor"));
  const col = await c.news.prepare(INTAKE_SQL.collected).bind(from, to, bound).first();
  const collected = num(col?.n);
  if (collected === 0) return { status: "ok", value: 0, expect: 0, detail: { collected: 0 } };
  const stored = num((await c.db.prepare(INTAKE_SQL.stored).bind(from, to, bound).first())?.n);
  const byReason = {};
  let unrouted = 0;
  for (const r of (await c.db.prepare(INTAKE_SQL.unrouted).bind(c.day).all()).results || []) {
    byReason[String(r.reason)] = num(r.n);
    unrouted += num(r.n);
  }
  const hi = num(col?.hi), inBound = num(col?.n_bound);
  const diff = inBound - stored - unrouted;
  const since = meta.intake_trace_since ?? null;
  const [status, reason] = hi > bound ? ["warn", "lag"]
    : diff === 0 ? ["ok", null]
      : diff < 0 ? ["warn", "over"]
        : since == null || from < String(since) ? ["warn", "partial"] : ["red", "unexplained"];
  const detail = { collected, collected_in_bound: inBound, stored, unrouted, by_reason: byReason, bound, hi, trace_since: since };
  if (reason) detail.reason = reason;
  return { status, value: reason === "lag" ? collected - inBound : Math.abs(diff), expect: 0, detail };
}
