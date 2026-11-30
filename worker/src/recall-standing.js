// Standing recall: a weekly check that the pipeline collects what it should, in two parts.
//   edgar : the EDGAR daily index (master.<YYYYMMDD>.idx) of each weekday of the checked week, read for the
//           covered companies' CIKs (each covered edgar_ source's most common CIK among its newest stored
//           URLs). Each filing of those CIKs is matched by accession: stored (a zenith item holds it; with
//           the lag from the filing date), collected_only (only news-monitor's row of a covered edgar_ source
//           holds it: an intake loss) or missed, in recall_filings. The 4 weeks before are re-checked from
//           the table, without a fetch (a status only ever rises: missed, collected_only, stored).
//   sample: up to 5 skipped rows per source class (text-class.js) per pipeline, first seen in the checked
//           week, picked by FNV-1a of week + id (deterministic), with the row's triage score when it has
//           one, in recall_samples; each run updates what became of the last 8 weeks' samples (still
//           skipped, waiting, or graded with the current grade's score).
// Each part writes one ledger_checks row dated by the Monday of the checked week (the weekly tiles
// recall_edgar and recall_sample; ledger-checks.js WEEKLY shows them).
//   stage : recallTick(env, { now }), from intake-stages.js: Mondays 03:10-03:14, 04:10-04:14 and
//           05:10-05:14 UTC; the checked week is the one before. The first window whose week has no
//           finished recall_edgar row runs (a row that skipped the fetch, or an error, is not finished);
//           a later window reads that one primary-key row.
//   admin : recallCheck(env, body) for POST /v1/admin/ledger {action: "recall_check", week?, dry_run}
//           (ledger-admin.js); a dry run computes everything, takes and gives back the SEC lease, and
//           writes nothing else.
// sec.gov rules: no request without CONTACT_EMAIL (secUserAgent); none while the SEC lease is held
// elsewhere or while sec-parties.js has paused SEC reads after a 403 or 429 (meta PAUSE_META); one reader
// at a time (the lease, given back in finally: only the lease this run took); requests paced by secPace(); only
// the daily-index URLs of www.sec.gov, no redirect followed; a body read up to 4 MB; at most 6 requests a run
// (the 5 days and one probe).
// A 404 is a day with no index. A 403 is how www.sec.gov answers for a day with no index too (a market holiday),
// but also how it refuses a reader, so a 403 does not stop the run: the day is held and the next weekday is read.
// Once the week's fetches are done, a held day is a day with no index only if a request made after it in the
// same run answered 200. When none did (no 200 came after the 403), one probe requests again the run's most
// recent day that answered 200 (its body unread, a 10 s timeout): a 200 makes the held days no index, anything
// else makes them failed; with no day of the run answering 200 there is no probe and the held days are failed
// (a refusal). Nor is there a probe when less than its timeout and a 5 s margin is left on the lease this run
// took: the held days are failed (the next window tries again).
// A 403 with a Location header or after a followed redirect, a 3xx, a 429, a 5xx, a timeout or a thrown error
// is a failure that stops that run's remaining fetches, the probe included (the next window tries again).
// Nothing is hidden, re-pended or graded; recall_events (recall.js, the owner's audit) is never touched.
// Every bound JSON is at most 60,000 bytes and 200 rows a statement. The stage never logs; a failure warns
// once and never throws.
// Switch (Worker secret): RECALL_CHECK=off (trimmed, any case): the stage returns before any read or fetch;
// unset or any other value is on.
import COVERED from "./covered.json";
import { nowIso } from "./lib.js";
import { secUserAgent, secPace, takeSecLease, releaseSecLease, secLeaseUntil } from "./excerpt.js";
import { PAUSE_META } from "./sec-parties.js";
import { textClass, TEXT_CLASSES } from "./text-class.js";
import { fnv1a } from "./triage.js";
import { universeFor } from "./ledger.js";
import { CHECK_SQL } from "./ledger-checks.js";

export const recallOn = (env) => String(env?.RECALL_CHECK ?? "").trim().toLowerCase() !== "off";

export const RECALL_EDGAR = "recall_edgar";
export const RECALL_SAMPLE = "recall_sample";
export const RECALL_FAMILIES = Object.freeze(["current", "periodic", "offering", "insider", "ownership", "proxy", "other"]);
export const RECALL_COUNTED = Object.freeze(["current", "periodic", "offering"]); // families whose losses the tile counts
export const RECALL_INDEX_MAX = 4 * 1024 * 1024; // bytes of one daily index read
export const RECALL_FETCH_MS = 20_000;
export const RECALL_PROBE_MS = 10_000; // the probe's timeout (it reads no body)
export const RECALL_LEASE_MARGIN_MS = 5_000; // left on the lease past the probe's timeout, or no probe
export const RECALL_ROWS_MAX = 5_000; // LIMIT of each item read
export const RECALL_JSON_MAX = 60_000; // bytes of bound JSON per statement
export const RECALL_CHUNK_ROWS = 200; // rows per statement
export const RECALL_CIK_ROWS = 40; // newest stored URLs read per edgar_ source
export const RECALL_KEYS_CHUNK = 90; // source keys per statement
export const RECHECK_WEEKS = 4;
export const SAMPLE_PER_CLASS = 5;
export const SAMPLE_WEEKS = 8;
export const SAMPLE_GRADED_WARN = 40;
export const PIPELINES = Object.freeze(["coverage", "aux"]);
const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;
const ERROR_MAX = 200;
const bytes = (s) => new TextEncoder().encode(s).length;

// --- Days and windows -----------------------------------------------------------------------------------
const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);
const dayMs = (day) => Date.parse(`${day}T00:00:00.000Z`);
const isDay = (d) => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d) && Number.isFinite(dayMs(d)) && dayOf(dayMs(d)) === d;
export const isMonday = (d) => isDay(d) && new Date(dayMs(d)).getUTCDay() === 1;
// Mondays 03:10-03:14, 04:10-04:14 and 05:10-05:14 UTC (one five-minute tick each).
export const isRecallTick = (t) => {
  const d = new Date(t);
  return Number.isFinite(d.getTime()) && d.getUTCDay() === 1 && d.getUTCHours() >= 3 && d.getUTCHours() <= 5 && d.getUTCMinutes() >= 10 && d.getUTCMinutes() < 15;
};
// The week a run at t checks: the Monday (UTC) of the week before t's week.
export const weekOf = (t) => {
  const today = dayMs(dayOf(Number(t)));
  return dayOf(today - (((new Date(today).getUTCDay() + 6) % 7) + 7) * DAY_MS);
};
export const weekDays = (week) => [0, 1, 2, 3, 4].map((k) => dayOf(dayMs(week) + k * DAY_MS));

// --- The EDGAR daily index ------------------------------------------------------------------------------
export function dailyIndexUrl(day) {
  const [y, m, d] = day.split("-");
  return `https://www.sec.gov/Archives/edgar/daily-index/${y}/QTR${Math.floor((Number(m) - 1) / 3) + 1}/master.${y}${m}${d}.idx`;
}
export const isDailyIndexUrl = (url) => /^https:\/\/www\.sec\.gov\/Archives\/edgar\/daily-index\/\d{4}\/QTR[1-4]\/master\.\d{8}\.idx$/.test(String(url));

// The 18-digit accession of a filing URL (/Archives/edgar/data/<cik>/<accession>/... or .../<cik>/<0000000000-00-000000>...).
export function accessionOf(url) {
  const s = String(url ?? "");
  let m = /\/Archives\/edgar\/data\/\d+\/(\d{18})(?:[/?#]|$)/.exec(s);
  if (m) return m[1];
  m = /\/Archives\/edgar\/data\/\d+\/(?:[^?#]*\/)?(\d{10})-(\d{2})-(\d{6})(?![\d])/.exec(s);
  return m ? `${m[1]}${m[2]}${m[3]}` : null;
}
export function cikOf(url) {
  const m = /\/Archives\/edgar\/data\/(\d{1,10})\//.exec(String(url ?? ""));
  return m ? Number(m[1]) : null;
}

// The form's family. Current, periodic and offering losses count on the tile; insider, ownership and proxy
// forms are reported, not counted.
export function formFamily(form) {
  const f = String(form ?? "").trim().toUpperCase();
  if (/^(?:8-K|6-K)(?:\/A)?$/.test(f)) return "current";
  if (/^(?:10-K|10-Q|20-F|40-F)(?:\/A)?$/.test(f)) return "periodic";
  if (/^(?:S-|F-|424B)/.test(f)) return "offering";
  if (/^[345](?:\/A)?$/.test(f)) return "insider";
  if (/^(?:SC|SCHEDULE) 13[DG](?:\/A)?$/.test(f)) return "ownership";
  if (/^DEFA? ?14A$/.test(f)) return "proxy";
  return "other";
}

// The lines (CIK|Company Name|Form Type|Date Filed|Filename) of the given CIKs (a Map or Set of numbers):
// [{ accession, cik, form, filed }], once per (accession, CIK). Header lines and other CIKs are skipped.
export function parseDailyIndex(text, ciks) {
  const out = [];
  const seen = new Set();
  for (const raw of String(text ?? "").split("\n")) {
    const bar = raw.indexOf("|");
    if (bar < 1 || bar > 10) continue;
    const head = raw.slice(0, bar);
    if (!/^\d+$/.test(head) || !ciks.has(Number(head))) continue;
    const parts = raw.replace(/\r$/, "").split("|");
    if (parts.length !== 5) continue;
    const form = parts[2].trim().slice(0, 20).trim();
    const date = parts[3].trim();
    const filed = /^\d{8}$/.test(date) ? `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6)}` : /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null;
    const m = /(\d{10})-(\d{2})-(\d{6})\.txt$/.exec(parts[4].trim());
    if (!form || !filed || !m) continue;
    const accession = `${m[1]}${m[2]}${m[3]}`;
    const cik = Number(head);
    const key = `${accession}:${cik}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ accession, cik, form, filed });
  }
  return out;
}

// Up to limit bytes of a body; capped: the body went on past them.
async function readCapped(body, limit) {
  const chunks = [];
  let size = 0, capped = false;
  if (body) {
    const reader = body.getReader();
    while (size < limit) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      size += value.length;
    }
    if (size >= limit) capped = true;
    try { await reader.cancel(); } catch { /* done */ }
  }
  const buf = new Uint8Array(Math.min(size, limit));
  let off = 0;
  for (const c of chunks) {
    if (off >= buf.length) break;
    const part = c.subarray(0, buf.length - off);
    buf.set(part, off);
    off += part.length;
  }
  return { buf, capped };
}

// One day's index: { day, http, status: ok | capped | none (404) | held (a 403 with no Location header and no
// followed redirect; edgarPart judges it) | failed, text? }. read false (the probe): a 200's body is given back
// unread. timeout: ms before the request is aborted. pace: tests only.
export async function fetchDailyIndex(day, ua, { pace = secPace, read = true, timeout = RECALL_FETCH_MS } = {}) {
  const url = dailyIndexUrl(day);
  if (!isDailyIndexUrl(url)) return { day, http: null, status: "failed" };
  await pace();
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort("timeout"), timeout);
  try {
    const r = await fetch(url, { headers: { "user-agent": ua, accept: "text/plain" }, redirect: "manual", signal: ctl.signal });
    if (r.status !== 200 || !read) {
      try { await r.body?.cancel(); } catch { /* done */ }
      const held = r.status === 403 && !r.redirected && !r.headers.get("location");
      return { day, http: r.status, status: r.status === 200 ? "ok" : r.status === 404 ? "none" : held ? "held" : "failed" };
    }
    const { buf, capped } = await readCapped(r.body, RECALL_INDEX_MAX);
    return { day, http: 200, status: capped ? "capped" : "ok", text: new TextDecoder().decode(buf) };
  } catch {
    return { day, http: null, status: "failed" };
  } finally {
    clearTimeout(timer);
  }
}

// --- SQL ------------------------------------------------------------------------------------------------
const marks = (n, from = 1) => Array.from({ length: n }, (_, k) => `?${k + from}`).join(", ");
export const RECALL_SQL = {
  metaGet: "SELECT value FROM meta WHERE key = ?1",
  // A finished week: its recall_edgar row (one primary-key read).
  done: "SELECT status, detail_json FROM ledger_checks WHERE universe_id = ?1 AND day = ?2 AND check_id = 'recall_edgar'",
  // The newest RECALL_CIK_ROWS stored URLs of each source, read per source so a quiet one is never crowded out.
  ciks: (n) => `SELECT source_key, url, rn FROM (SELECT source_key, url, ROW_NUMBER() OVER (PARTITION BY source_key ORDER BY id DESC) AS rn
  FROM items WHERE source_key IN (${marks(n)})) WHERE rn <= ${RECALL_CIK_ROWS} ORDER BY source_key, rn`,
  // zenith's stored SEC filing rows since ?1 (idx_items_seen).
  stored: `SELECT id, url, nm_first_seen FROM items WHERE nm_first_seen >= ?1 AND instr(url, 'sec.gov/Archives/edgar/data/') > 0 LIMIT ${RECALL_ROWS_MAX}`,
  // news-monitor's rows of the covered edgar_ sources since the last bind (its primary key, source_key first).
  news: (n) => `SELECT url, first_seen FROM items WHERE source_key IN (${marks(n)}) AND first_seen >= ?${n + 1} LIMIT ${RECALL_ROWS_MAX}`,
  // Earlier weeks' filings not stored: ?1 universe, ?2 first week, ?3 the checked week (excluded).
  recheck: `SELECT accession, cik, ticker, form, family, filed, status, item_id, lag_days, week FROM recall_filings
 WHERE universe_id = ?1 AND week >= ?2 AND week < ?3 AND status != 'stored' LIMIT ${RECALL_ROWS_MAX}`,
  // ?1 universe, ?2 checked_at, ?3 the rows' JSON. A status never falls (missed < collected_only < stored).
  filingsUpsert: `INSERT INTO recall_filings (universe_id, accession, cik, ticker, form, family, filed, status, item_id, lag_days, week, checked_at)
SELECT ?1, json_extract(value, '$.a'), json_extract(value, '$.c'), json_extract(value, '$.t'), json_extract(value, '$.f'), json_extract(value, '$.m'),
       json_extract(value, '$.d'), json_extract(value, '$.s'), json_extract(value, '$.i'), json_extract(value, '$.l'), json_extract(value, '$.w'), ?2
  FROM json_each(?3) WHERE true
ON CONFLICT (universe_id, accession, cik) DO UPDATE SET ticker = excluded.ticker, form = excluded.form, family = excluded.family, filed = excluded.filed,
  status = excluded.status, item_id = excluded.item_id, lag_days = excluded.lag_days, week = excluded.week, checked_at = excluded.checked_at
WHERE recall_filings.status = 'missed' OR excluded.status = 'stored' OR recall_filings.status = excluded.status`,
  // The checked week's samples so far (primary-key prefix).
  sampled: "SELECT COUNT(*) AS n FROM recall_samples WHERE universe_id = ?1 AND week = ?2",
  // The week's skipped rows: ?1 the week's start, ?2 the next week's start. Coverage reads idx_items_seen (the +
  // keeps it off the state indexes); aux reads aux_items_state (state, nm_first_seen).
  skipped: {
    coverage: `SELECT id, source_key, url, skip_reason, nm_first_seen FROM items WHERE +state = 'skipped' AND nm_first_seen >= ?1 AND nm_first_seen < ?2
 LIMIT ${RECALL_ROWS_MAX}`,
    aux: `SELECT id, source_key, url, skip_reason, nm_first_seen FROM aux_items WHERE state = 'skipped' AND nm_first_seen >= ?1 AND nm_first_seen < ?2
 LIMIT ${RECALL_ROWS_MAX}`,
  },
  // ?1 universe, ?2 pipeline, ?3 the picked ids' JSON.
  triage: "SELECT item_id, score FROM skip_triage WHERE universe_id = ?1 AND pipeline = ?2 AND item_id IN (SELECT value FROM json_each(?3))",
  // The last SAMPLE_WEEKS weeks' samples and their rows now: ?1 universe, ?2 first week, ?3 the checked week.
  outcomes: {
    coverage: `SELECT s.week, s.pipeline, s.item_id, s.class, s.skip_reason, s.triage, s.picked_at, s.outcome, s.outcome_score, i.state, g.score
  FROM recall_samples s LEFT JOIN items i ON i.id = s.item_id LEFT JOIN grades g ON g.id = i.grade_id
 WHERE s.universe_id = ?1 AND s.week >= ?2 AND s.week <= ?3 AND s.pipeline = 'coverage' LIMIT 1000`,
    aux: `SELECT s.week, s.pipeline, s.item_id, s.class, s.skip_reason, s.triage, s.picked_at, s.outcome, s.outcome_score, i.state, g.score
  FROM recall_samples s LEFT JOIN aux_items i ON i.id = s.item_id LEFT JOIN aux_grades g ON g.id = i.grade_id
 WHERE s.universe_id = ?1 AND s.week >= ?2 AND s.week <= ?3 AND s.pipeline = 'aux' LIMIT 1000`,
  },
  // ?1 universe, ?2 outcome_at, ?3 the rows' JSON. A new pick is inserted; a held one changes only its outcome.
  samplesUpsert: `INSERT INTO recall_samples (universe_id, week, pipeline, item_id, class, skip_reason, triage, picked_at, outcome, outcome_score, outcome_at)
SELECT ?1, json_extract(value, '$.w'), json_extract(value, '$.p'), json_extract(value, '$.i'), json_extract(value, '$.k'), json_extract(value, '$.r'),
       json_extract(value, '$.t'), json_extract(value, '$.at'), json_extract(value, '$.o'), json_extract(value, '$.s'), ?2
  FROM json_each(?3) WHERE true
ON CONFLICT (universe_id, week, pipeline, item_id) DO UPDATE SET outcome = excluded.outcome, outcome_score = excluded.outcome_score,
  outcome_at = excluded.outcome_at
WHERE recall_samples.outcome IS NOT excluded.outcome OR recall_samples.outcome_score IS NOT excluded.outcome_score`,
};

// Splits a list so each part holds at most RECALL_CHUNK_ROWS entries and RECALL_JSON_MAX bytes of JSON.
export function chunkJson(list, { max = RECALL_JSON_MAX, rows = RECALL_CHUNK_ROWS } = {}) {
  const parts = [];
  let part = [], size = 2;
  for (const x of list) {
    const n = bytes(JSON.stringify(x)) + 1;
    if (part.length && (size + n > max || part.length >= rows)) { parts.push(part); part = []; size = 2; }
    part.push(x);
    size += n;
  }
  if (part.length) parts.push(part);
  return parts;
}
const chunks = (list, n) => Array.from({ length: Math.ceil(list.length / n) }, (_, k) => list.slice(k * n, (k + 1) * n));
const changes = (r) => (Number.isFinite(r?.meta?.changes) ? r.meta.changes : 0);
const parse = (s) => { try { return s == null ? null : JSON.parse(s); } catch { return null; } };
const all = async (db, sql, ...a) => (await db.prepare(sql).bind(...a).all()).results || [];

// --- Warnings: once per stage and database binding ------------------------------------------------------
const warned = new WeakMap();
const shared = {};
export function recallWarnOnce(holder, stage, e) {
  try {
    const key = holder && typeof holder === "object" ? holder : shared;
    if (!warned.has(key)) warned.set(key, new Set());
    const seen = warned.get(key);
    if (seen.has(stage)) return;
    seen.add(stage);
    console.warn(`recall: ${stage} unavailable`, String(e?.message ?? e).slice(0, ERROR_MAX));
  } catch { /* never throws */ }
}

// --- The covered CIKs -----------------------------------------------------------------------------------
export const edgarKeys = (covered = COVERED) => Object.keys(covered?.sources || {}).filter((k) => k.startsWith("edgar_")).sort();

// Each covered edgar_ source's most common CIK among its newest stored URLs (a tie: the newest row's).
// { keys, ciks: Map(cik -> ticker), noCik: [keys with none] }; a CIK two sources share keeps the first key's ticker.
export async function coveredCiks(db, covered = COVERED) {
  const keys = edgarKeys(covered);
  const rows = [];
  for (const part of chunks(keys, RECALL_KEYS_CHUNK)) rows.push(...await all(db, RECALL_SQL.ciks(part.length), ...part));
  const byKey = new Map();
  for (const r of rows) {
    const cik = cikOf(r.url);
    if (cik == null || cik < 1) continue;
    if (!byKey.has(r.source_key)) byKey.set(r.source_key, new Map());
    const m = byKey.get(r.source_key);
    const e = m.get(cik) ?? { n: 0, first: Number(r.rn) };
    e.n += 1;
    m.set(cik, e);
  }
  const ciks = new Map();
  const noCik = [];
  for (const key of keys) {
    const m = byKey.get(key);
    if (!m?.size) { noCik.push(key); continue; }
    const [cik] = [...m.entries()].sort((a, b) => b[1].n - a[1].n || a[1].first - b[1].first)[0];
    if (!ciks.has(cik)) ciks.set(cik, String(covered.sources[key]).slice(0, 10));
  }
  return { keys, ciks, noCik };
}

// --- The EDGAR part -------------------------------------------------------------------------------------
const RANK = { missed: 0, collected_only: 1, stored: 2 };
const lagOf = (seen, filed) => {
  const ms = Date.parse(seen ?? "") - dayMs(filed);
  return Number.isFinite(ms) ? Math.max(0, Math.round((ms / DAY_MS) * 100) / 100) : null;
};
// A filing's row: stored (with the item and the lag), collected_only, or missed. collected: null when
// news-monitor could not be read (no row is called collected_only then).
function matchFiling(f, stored, collected) {
  const s = stored.get(f.accession);
  if (s) return { ...f, status: "stored", item_id: Number(s.id), lag_days: lagOf(s.nm_first_seen, f.filed) };
  return { ...f, status: collected?.has(f.accession) ? "collected_only" : "missed", item_id: null, lag_days: null };
}
const filingEntry = (r) => ({ a: r.accession, c: r.cik, t: r.ticker, f: r.form, m: r.family, d: r.filed, s: r.status, i: r.item_id ?? null,
  l: r.lag_days ?? null, w: r.week });

async function storedFilings(db, since) {
  const out = new Map();
  const rows = await all(db, RECALL_SQL.stored, since);
  for (const r of rows) {
    const a = accessionOf(r.url);
    if (a && (!out.has(a) || Number(r.id) < Number(out.get(a).id))) out.set(a, r);
  }
  return { map: out, capped: rows.length >= RECALL_ROWS_MAX };
}
async function collectedFilings(news, keys, since) {
  const out = new Set();
  let capped = false;
  for (const part of chunks(keys, RECALL_KEYS_CHUNK)) {
    const rows = await all(news, RECALL_SQL.news(part.length), ...part, since);
    if (rows.length >= RECALL_ROWS_MAX) capped = true;
    for (const r of rows) { const a = accessionOf(r.url); if (a) out.add(a); }
  }
  return { set: out, capped };
}

async function writeFilings(db, rows, { universe, at }) {
  if (!rows.length) return 0;
  const stmts = chunkJson(rows.map(filingEntry)).map((part) => db.prepare(RECALL_SQL.filingsUpsert).bind(universe, at, JSON.stringify(part)));
  return (await db.batch(stmts)).reduce((k, r) => k + changes(r), 0);
}

const skippedTile = (week, why, extra = {}) => ({ status: "warn", value: null, expect: 0, detail: { week, skipped: why, ...extra } });

// { tile, days, ciks, no_cik, filings, written, rechecked }.
export async function edgarPart(env, { week, now, dry = true, covered = COVERED, pace = secPace, universe = universeFor() } = {}) {
  const db = env.DB;
  const at = nowIso(now);
  const out = { days: [], ciks: 0, no_cik: 0, filings: 0, written: 0, rechecked: 0 };
  if (!env.CONTACT_EMAIL) return { ...out, tile: skippedTile(week, "no_contact") };
  const pause = (await db.prepare(RECALL_SQL.metaGet).bind(PAUSE_META).first())?.value;
  if (pause && String(pause) > at) return { ...out, tile: skippedTile(week, "sec_paused") };
  const { keys, ciks, noCik } = await coveredCiks(db, covered);
  out.ciks = ciks.size;
  out.no_cik = noCik.length;
  if (!ciks.size) return { ...out, tile: skippedTile(week, "no_cik", { ciks: 0, no_cik: noCik.length }) };
  // The lease runs on the clock (a late tick still holds it for its full span), as sec-parties.js takes it.
  const leaseAt = nowIso();
  if (!await takeSecLease(db, leaseAt)) return { ...out, tile: skippedTile(week, "lease_busy", { ciks: ciks.size, no_cik: noCik.length }) };
  const leaseUntil = secLeaseUntil(leaseAt);
  const fetched = [];
  try {
    const ua = secUserAgent(env);
    let stop = false, lastOk = null, held = [];
    for (const day of weekDays(week)) {
      const r = stop ? { day, http: null, status: "failed" } : await fetchDailyIndex(day, ua, { pace });
      if (r.status === "failed") stop = true;
      else if (r.http === 200) {
        // A 200 after a held day: that day had no index.
        lastOk = day;
        for (const h of held) h.status = "none";
        held = [];
      } else if (r.status === "held") held.push(r);
      fetched.push(r);
    }
    // 403s with no 200 after them: one probe of the run's most recent day that answered 200, unless a failure
    // stopped the run, no day answered 200, or the lease has too little left for the probe to end under it.
    if (held.length) {
      const room = Date.parse(leaseUntil) - Date.now() >= RECALL_PROBE_MS + RECALL_LEASE_MARGIN_MS;
      const probe = !stop && lastOk && room ? await fetchDailyIndex(lastOk, ua, { pace, read: false, timeout: RECALL_PROBE_MS }) : null;
      for (const h of held) h.status = probe?.http === 200 ? "none" : "failed";
    }
  } finally {
    try { await releaseSecLease(db, leaseUntil); } catch (e) { recallWarnOnce(db, "lease", e); }
  }
  const filings = [];
  const seen = new Set();
  for (const d of fetched) {
    const list = d.text ? parseDailyIndex(d.text, ciks) : [];
    let n = 0;
    for (const f of list) {
      const key = `${f.accession}:${f.cik}`;
      if (seen.has(key)) continue;
      seen.add(key);
      filings.push({ ...f, ticker: ciks.get(f.cik), family: formFamily(f.form), week });
      n += 1;
    }
    out.days.push({ day: d.day, http: d.http, status: d.status, filings: n });
  }
  // Matched against everything stored or collected since the first re-checked week.
  const since = nowIso(dayMs(week) - RECHECK_WEEKS * WEEK_MS);
  const stored = await storedFilings(db, since);
  let collected = null, newsCapped = false;
  try {
    if (!env.NEWS) throw new Error("NEWS binding missing");
    const c = await collectedFilings(env.NEWS, keys, since);
    collected = c.set;
    newsCapped = c.capped;
  } catch (e) { recallWarnOnce(db, "news", e); }
  const rows = filings.map((f) => matchFiling(f, stored.map, collected));
  // Earlier weeks' filings not stored: a status only rises.
  const earlier = await all(db, RECALL_SQL.recheck, universe, dayOf(dayMs(week) - RECHECK_WEEKS * WEEK_MS), week);
  const risen = [];
  for (const old of earlier) {
    const cur = matchFiling({ accession: old.accession, cik: old.cik, ticker: old.ticker, form: old.form, family: old.family, filed: old.filed, week: old.week },
      stored.map, collected);
    if (RANK[cur.status] > (RANK[old.status] ?? 0)) risen.push(cur);
  }
  out.filings = rows.length;
  out.rechecked = earlier.length;
  if (!dry) {
    out.written = await writeFilings(db, rows, { universe, at });
    out.written += await writeFilings(db, risen, { universe, at });
  }
  const families = Object.fromEntries(RECALL_FAMILIES.map((f) => [f, { stored: 0, collected_only: 0, missed: 0 }]));
  for (const r of rows) families[r.family][r.status] += 1;
  const value = RECALL_COUNTED.reduce((n, f) => n + families[f].collected_only + families[f].missed, 0);
  // none_403: the days counted none that answered 403 (judged by a later 200 or the probe).
  const days = { ok: 0, none: 0, failed: 0, capped: 0, none_403: 0 };
  for (const d of fetched) {
    days[d.status] += 1;
    if (d.status === "none" && d.http === 403) days.none_403 += 1;
  }
  const lags = rows.filter((r) => r.status === "stored" && r.lag_days != null).map((r) => r.lag_days);
  const detail = { week, ciks: ciks.size, no_cik: noCik.length, days, filings: rows.length, families,
    lag_days_max: lags.length ? Math.max(...lags) : null, recheck: { rows: earlier.length, risen: risen.length },
    ...(collected ? {} : { news_unread: 1 }), ...(stored.capped ? { stored_capped: 1 } : {}), ...(newsCapped ? { news_capped: 1 } : {}) };
  return { ...out, tile: { status: days.failed > 0 ? "error" : value > 0 ? "warn" : "ok", value, expect: 0, detail } };
}

// --- The sample part ------------------------------------------------------------------------------------
// Up to SAMPLE_PER_CLASS rows per class, in FNV-1a order of week + id (then id).
export function pickSample(rows, pipeline, week, { covered = COVERED, at } = {}) {
  const byClass = new Map(TEXT_CLASSES.map((c) => [c, []]));
  for (const r of rows) {
    const cls = textClass(r, { covered });
    (byClass.get(cls) ?? byClass.get("press")).push({ r, h: fnv1a(`${week}${Number(r.id)}`) });
  }
  const out = [];
  for (const [cls, list] of byClass) {
    list.sort((a, b) => (a.h < b.h ? -1 : a.h > b.h ? 1 : Number(a.r.id) - Number(b.r.id)));
    for (const { r } of list.slice(0, SAMPLE_PER_CLASS)) {
      out.push({ week, pipeline, item_id: Number(r.id), class: cls, skip_reason: r.skip_reason == null ? null : String(r.skip_reason).slice(0, 40), triage: null,
        picked_at: at });
    }
  }
  return out;
}
const outcomeOf = (state, score) => (state === "skipped" ? ["still_skipped", null]
  : state === "graded" ? ["graded", score == null || !Number.isFinite(Number(score)) ? null : Math.round(Number(score))]
    : state ? ["waiting", null] : [null, null]);
const sampleEntry = (r) => ({ w: r.week, p: r.pipeline, i: r.item_id, k: r.class, r: r.skip_reason, t: r.triage, at: r.picked_at, o: r.outcome, s: r.outcome_score });

// { tile, sampled, written }.
export async function samplePart(env, { week, now, dry = true, covered = COVERED, universe = universeFor() } = {}) {
  const db = env.DB;
  const at = nowIso(now);
  const lo = nowIso(dayMs(week)), hi = nowIso(dayMs(week) + WEEK_MS);
  const held = Number((await db.prepare(RECALL_SQL.sampled).bind(universe, week).first())?.n) || 0;
  const picks = [];
  const candidates = {};
  let triageUnread = false;
  if (!held) {
    for (const pipeline of PIPELINES) {
      const rows = await all(db, RECALL_SQL.skipped[pipeline], lo, hi);
      candidates[pipeline] = rows.length;
      const mine = pickSample(rows, pipeline, week, { covered, at });
      if (mine.length) {
        try {
          const scores = new Map((await all(db, RECALL_SQL.triage, universe, pipeline, JSON.stringify(mine.map((p) => p.item_id))))
            .map((r) => [Number(r.item_id), Number(r.score)]));
          for (const p of mine) p.triage = scores.has(p.item_id) && Number.isFinite(scores.get(p.item_id)) ? scores.get(p.item_id) : null;
        } catch { triageUnread = true; }
      }
      picks.push(...mine);
    }
  }
  const from = dayOf(dayMs(week) - (SAMPLE_WEEKS - 1) * WEEK_MS);
  const rows = [];
  for (const pipeline of PIPELINES) rows.push(...await all(db, RECALL_SQL.outcomes[pipeline], universe, from, week));
  const list = [
    ...rows.map((r) => ({ week: r.week, pipeline: r.pipeline, item_id: Number(r.item_id), class: r.class, skip_reason: r.skip_reason, triage: r.triage == null ? null : Number(r.triage),
      picked_at: r.picked_at, was: [r.outcome ?? null, r.outcome_score == null ? null : Number(r.outcome_score)], now: outcomeOf(r.state, r.score), held: true })),
    ...picks.map((p) => ({ ...p, was: [null, null], now: outcomeOf("skipped", null), held: false })),
  ];
  const changed = [];
  for (const r of list) {
    r.outcome = r.now[0] ?? r.was[0];
    r.outcome_score = r.now[0] ? r.now[1] : r.was[1];
    if (!r.held || r.outcome !== r.was[0] || r.outcome_score !== r.was[1]) changed.push(r);
  }
  let written = 0;
  if (!dry && changed.length) {
    const stmts = chunkJson(changed.map(sampleEntry)).map((part) => db.prepare(RECALL_SQL.samplesUpsert).bind(universe, at, JSON.stringify(part)));
    written = (await db.batch(stmts)).reduce((k, r) => k + changes(r), 0);
  }
  const classes = Object.fromEntries(TEXT_CLASSES.map((c) => [c, { sampled: 0, mean_triage: null, graded: 0, graded_40: 0 }]));
  const triage = Object.fromEntries(TEXT_CLASSES.map((c) => [c, []]));
  const thisWeek = list.filter((r) => r.week === week);
  for (const r of thisWeek) {
    if (!classes[r.class]) continue;
    classes[r.class].sampled += 1;
    if (r.triage != null) triage[r.class].push(r.triage);
  }
  let graded = 0, graded40 = 0;
  for (const r of list) {
    if (r.outcome !== "graded" || !classes[r.class]) continue;
    classes[r.class].graded += 1;
    graded += 1;
    if (r.outcome_score != null && r.outcome_score >= SAMPLE_GRADED_WARN) { classes[r.class].graded_40 += 1; graded40 += 1; }
  }
  for (const c of TEXT_CLASSES) if (triage[c].length) classes[c].mean_triage = Math.round(triage[c].reduce((a, b) => a + b, 0) / triage[c].length);
  const detail = { week, weeks: SAMPLE_WEEKS, sampled: thisWeek.length, coverage: thisWeek.filter((r) => r.pipeline === "coverage").length,
    aux: thisWeek.filter((r) => r.pipeline === "aux").length, ...(held ? {} : { candidates }), classes, graded, graded_40: graded40,
    ...(triageUnread ? { triage_unread: 1 } : {}) };
  return { sampled: thisWeek.length, written, tile: { status: graded40 > 0 ? "warn" : "ok", value: thisWeek.length, expect: null, detail } };
}

// --- One run --------------------------------------------------------------------------------------------
const errorTile = (week, e) => ({ status: "error", value: null, expect: null, detail: { week, error: String(e?.message ?? e).slice(0, ERROR_MAX) } });

async function writeTile(db, { universe, week, id, tile, at, ms }) {
  await db.prepare(CHECK_SQL.upsert).bind(universe, week, id, tile.status, tile.value ?? null, tile.expect ?? null,
    tile.detail == null ? null : JSON.stringify(tile.detail), at, ms).run();
}

// Both parts for one week. dry: compute, take and give back the SEC lease, write nothing else.
// Each part in its own try/catch: one that throws is an error tile. covered, pace: tests only.
export async function runRecall(env, { week, now, dry = true, covered = COVERED, pace = secPace } = {}) {
  const db = env.DB;
  const universe = universeFor();
  const at = nowIso(now);
  const opts = { week, now, dry, covered, pace, universe };
  const out = { week, days: [], ciks: 0, no_cik: 0, filings: 0, written: 0, rechecked: 0, sampled: 0, samples_written: 0 };
  let t0 = Date.now();
  let edgar;
  try {
    const r = await edgarPart(env, opts);
    edgar = r.tile;
    Object.assign(out, { days: r.days, ciks: r.ciks, no_cik: r.no_cik, filings: r.filings, written: r.written, rechecked: r.rechecked });
  } catch (e) { edgar = errorTile(week, e); recallWarnOnce(db, "edgar", e); }
  const msEdgar = Date.now() - t0;
  t0 = Date.now();
  let sample;
  try {
    const r = await samplePart(env, opts);
    sample = r.tile;
    Object.assign(out, { sampled: r.sampled, samples_written: r.written });
  } catch (e) { sample = errorTile(week, e); recallWarnOnce(db, "sample", e); }
  const msSample = Date.now() - t0;
  if (!dry) {
    for (const [id, tile, ms] of [[RECALL_EDGAR, edgar, msEdgar], [RECALL_SAMPLE, sample, msSample]]) {
      try { await writeTile(db, { universe, week, id, tile, at, ms }); } catch (e) { recallWarnOnce(db, "tile", e); }
    }
  }
  return { ...out, edgar, sample, dry_run: dry };
}

// A week is done once its recall_edgar row exists, is not an error and did not skip the fetch.
export async function weekDone(db, week, universe = universeFor()) {
  const r = await db.prepare(RECALL_SQL.done).bind(universe, week).first();
  return Boolean(r) && r.status !== "error" && !parse(r.detail_json)?.skipped;
}

// The cron stage (intake-stages.js). Returns { ran: false, skipped } or { ran: true, week, edgar, sample }
// (status and value of each tile). covered, pace: tests only.
export async function recallTick(env, { now, covered, pace } = {}) {
  if (!recallOn(env)) return { ran: false, skipped: "off" };
  const t = Number(now);
  if (!isRecallTick(t)) return { ran: false, skipped: "time" };
  const week = weekOf(t);
  if (await weekDone(env.DB, week)) return { ran: false, skipped: "done", week };
  const r = await runRecall(env, { week, now: t, dry: false, covered: covered ?? COVERED, pace: pace ?? secPace });
  return { ran: true, week, edgar: { status: r.edgar.status, value: r.edgar.value }, sample: { status: r.sample.status, value: r.sample.value } };
}

// POST /v1/admin/ledger {action: "recall_check", week? (a Monday, YYYY-MM-DD; default the last full week),
// dry_run}: both parts for that week, whatever the windows and the done mark. Dry unless dry_run is false; a
// dry run takes and gives back the SEC lease and writes nothing else. Answers { week, days: [{ day, http,
// status, filings }], ciks, no_cik, filings, written, rechecked, sampled, samples_written, edgar, sample,
// dry_run } (edgar and sample: the tiles, with their detail). Counts and codes only.
export async function recallCheck(env, body) {
  const now = Date.now();
  const last = weekOf(now);
  const week = body?.week == null ? last : body.week;
  if (!isMonday(week)) return { error: "week must be a Monday, YYYY-MM-DD" };
  if (week > last) return { error: `week must be ${last} or earlier (a full week)` };
  return runRecall(env, { week, now, dry: body?.dry_run !== false });
}
