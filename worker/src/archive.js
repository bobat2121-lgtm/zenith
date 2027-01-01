// Grade ledger (GL-B3): the archive, every grade with no time window.
//   GET /v1/archive (app, admin) and the portal's /p/archive (portal-archive.js).
// One list per pipeline (coverage: grades, aux: aux_grades), newest first by (graded_at, id),
// paged by a keyset cursor "<graded_at>~<grade id>", with filters: ticker (coverage only; any
// ticker, covered or dropped), band, from and to (ET days, inclusive, on graded time), and
// current (1 = current only, 0 = superseded or retracted only). Read-only: SELECT only, no write.
// Rules:
//   - Two statements a page. A1 (the scan) holds only predicates its covering index answers, and
//     its LIMIT (at most 200) bounds the rows it returns. The rows it reads are that LIMIT plus the
//     grades stored at its upper graded_at with an id at or above the upper id: the index range is
//     on graded_at only, so it reads those and refuses them one by one. One grade submission stores
//     all its grades at one graded_at (at most 120 coverage, 80 aux), so a scan whose cursor sits in
//     such a group reads at most LIMIT + 120 rows. A2 (the hydrate) reads those ids by
//     primary key, binds the caller's universe and applies the filters no index serves (band
//     under a ticker; current). A2 is skipped when A1 finds nothing.
//   - A page with such a residual filter may hold fewer than `limit` rows and still have a
//     next_cursor; `partial: true` says so.
//   - The archive hides nothing: skipped, held, muted-source and dropped-ticker rows are listed
//     with their flags. The status of a grade comes from grade-current.js.
//   - Never a short walk: a scanned graded_at that is not in the cursor's own form throws, so the
//     route answers 500 instead of a page whose next_cursor it would then refuse.
//   - A bad parameter is 400 with one fixed message per parameter, and no statement runs.
// Imports lib.js, et.js and grade-current.js only (the portal import rule, S18, allows all three).
import { json, HELD_SQL, notTakenBack } from "./lib.js";
import { etToUtc, addDays } from "./et.js";
import { coverageCurrentSql, coverageStatusSql, auxCurrentSql, auxStatusSql, ledgerUniverse } from "./grade-current.js";

const COVERAGE_BANDS = ["lead", "digest", "borderline", "reject", "duplicate"];
export const ARCHIVE = {
  pipelines: ["coverage", "aux"],
  bands: { coverage: COVERAGE_BANDS, aux: [...COVERAGE_BANDS, "covered"] },
  page: 50, maxLimit: 100, scanCap: 200,
  // The scan's upper bound with no cursor and no `to`.
  top: "9999-12-31T23:59:59.999Z",
};
export const ARCHIVE_ERRORS = {
  pipeline: "pipeline must be coverage or aux",
  ticker: "ticker must be a ticker in capitals, with pipeline coverage",
  band: "band must be lead, digest, borderline, reject or duplicate (aux: also covered)",
  from: "from must be a YYYY-MM-DD date, not after to",
  to: "to must be a YYYY-MM-DD date",
  current: "current must be 0 or 1",
  limit: "limit must be an integer from 1 to 100",
  cursor: "cursor must be the next_cursor of the previous page",
};
export const ARCHIVE_UNAVAILABLE = "archive unavailable";

const TICKER_RE = /^[A-Z][A-Z0-9.]{0,9}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const AT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const CURSOR_RE = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)~(\d{1,15})$/;
const LIMIT_RE = /^[1-9]\d{0,2}$/;
const NO_MUTE = "(SELECT NULL WHERE 0)";
const TABLE = { coverage: "grades", aux: "aux_grades" };

// The instant's ISO text, or "" when the text is not a real instant (no throw).
const isoOf = (s) => {
  const ms = Date.parse(s);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : "";
};
// The 24-character ISO form of a stored graded_at, and a real instant: the cursor's own form.
export const isArchiveTime = (s) => typeof s === "string" && AT_RE.test(s) && isoOf(s) === s;
// A real calendar date "YYYY-MM-DD" in the years 1970-9998 (so the day after it is a date too).
const isDay = (d) => DATE_RE.test(d) && d >= "1970-01-01" && d <= "9998-12-31" && isoOf(`${d}T00:00:00.000Z`).slice(0, 10) === d;

// parseArchiveQuery(URLSearchParams) -> { query } or { error, param }. An empty value is the same as
// an absent one (the portal's form sends its empty fields).
export function parseArchiveQuery(params) {
  const v = (k) => {
    const s = params?.get?.(k);
    return typeof s === "string" && s !== "" ? s : null;
  };
  const bad = (param) => ({ error: ARCHIVE_ERRORS[param], param });
  const pipeline = v("pipeline") ?? "coverage";
  if (!ARCHIVE.pipelines.includes(pipeline)) return bad("pipeline");
  const ticker = v("ticker");
  if (ticker !== null && (pipeline !== "coverage" || !TICKER_RE.test(ticker))) return bad("ticker");
  const band = v("band");
  if (band !== null && !ARCHIVE.bands[pipeline].includes(band)) return bad("band");
  const from = v("from"), to = v("to");
  if (to !== null && !isDay(to)) return bad("to");
  if (from !== null && (!isDay(from) || (to !== null && from > to))) return bad("from");
  const current = v("current");
  if (current !== null && current !== "0" && current !== "1") return bad("current");
  const limit = v("limit");
  if (limit !== null && (!LIMIT_RE.test(limit) || Number(limit) > ARCHIVE.maxLimit)) return bad("limit");
  const c = v("cursor");
  let cursor = null;
  if (c !== null) {
    const m = CURSOR_RE.exec(c);
    if (!m || !isArchiveTime(m[1])) return bad("cursor");
    cursor = { at: m[1], id: Number(m[2]) };
  }
  return { query: { pipeline, ticker, band, from, to, current: current === null ? null : Number(current),
    limit: limit === null ? ARCHIVE.page : Number(limit), cursor } };
}

// The scan's bounds: (graded_at, id) strictly below the cursor, else graded_at below the start of
// the ET day after `to` (or below `top`); graded_at at or after the start of the ET day `from`.
// A cursor never reaches past `to`.
export function archiveBounds(q) {
  const toUpper = q.to ? new Date(etToUtc(addDays(q.to, 1))).toISOString() : ARCHIVE.top;
  const useCursor = Boolean(q.cursor) && q.cursor.at < toUpper;
  return {
    upperAt: useCursor ? q.cursor.at : toUpper,
    upperId: useCursor ? q.cursor.id : 0,
    lower: q.from ? new Date(etToUtc(q.from)).toISOString() : "",
  };
}

// Which index drives the scan: the ticker's, the band's, or graded_at alone.
export const archiveDriver = (q) => (q.ticker ? "ticker" : q.band ? "band" : "none");

// --- Statements ------------------------------------------------------------------------------------
// A1: ?1 upper graded_at, ?2 upper id (0 = none), ?3 lower graded_at, ?4 rows, ?5 the ticker or band.
export function scanSql(pipeline, driver = "none") {
  if (!TABLE[pipeline]) throw new TypeError(`archive: bad pipeline ${pipeline}`);
  const lead = { none: "", ticker: "g.ticker = ?5 AND ", band: "g.band = ?5 AND " }[driver];
  if (lead === undefined || (pipeline === "aux" && driver === "ticker")) throw new TypeError(`archive: bad driver ${driver}`);
  return `SELECT g.id, g.graded_at FROM ${TABLE[pipeline]} g WHERE ${lead}g.graded_at <= ?1 AND (g.graded_at < ?1 OR g.id < ?2) AND g.graded_at >= ?3 ORDER BY g.graded_at DESC, g.id DESC LIMIT ?4`;
}

const mutedIn = (muted) => (typeof muted === "string" && muted ? muted : NO_MUTE);
const currentClause = (pred, current) => (current === 1 ? `\n   AND ${pred}` : current === 0 ? `\n   AND NOT ${pred}` : "");

// A2: ?1 the scanned ids as a JSON array, ?2 the universe, ?3 the band (coverage, under a ticker only).
// The band test is written "+g.band" so it is never served by idx_grades_band_graded: with that
// index the planner would otherwise walk the whole band instead of reading the ids by key.
export function hydrateSql(pipeline, { bandResidual = false, current = null, muted } = {}) {
  if (pipeline === "aux") {
    return `SELECT g.id AS grade_id, g.item_id, g.entity, a.entity_key, g.covered_ticker, g.reads_through, g.score, g.band, g.event_type, g.why,
       g.confidence, g.read_source, g.dup_of, g.graded_at, g.rubric_version, g.model, g.run_id, ${auxStatusSql("g", "a")} AS status,
       a.title, a.headline, a.url, a.source_key, a.published, a.nm_first_seen AS first_seen, a.state, a.skip_reason,
       ${HELD_SQL("a.")} AS held, (a.source_key IN ${mutedIn(muted)}) AS muted_source
  FROM aux_grades g CROSS JOIN aux_items a ON a.id = g.item_id
 WHERE g.id IN (SELECT value FROM json_each(?1)) AND g.universe_id = ?2 AND ${notTakenBack("a")}${currentClause(auxCurrentSql("g", "a"), current)}`;
  }
  if (pipeline !== "coverage") throw new TypeError(`archive: bad pipeline ${pipeline}`);
  return `SELECT g.id AS grade_id, g.item_id, g.ticker, i.ticker AS item_ticker, g.score, g.band, g.rung, g.event_type, g.why,
       g.confidence, g.read_source, g.dup_of, g.graded_at, g.rubric_version, g.model, g.run_id, ${coverageStatusSql("g", "i")} AS status,
       i.title, i.headline, i.url, i.source_key, i.role, i.published, i.nm_first_seen AS first_seen, i.state, i.skip_reason,
       ${HELD_SQL("i.")} AS held, (i.source_key IN ${mutedIn(muted)}) AS muted_source
  FROM grades g CROSS JOIN items i ON i.id = g.item_id
 WHERE g.id IN (SELECT value FROM json_each(?1)) AND g.universe_id = ?2 AND ${notTakenBack("i")}${bandResidual ? " AND +g.band = ?3" : ""}${
  currentClause(coverageCurrentSql("g", "i"), current)}`;
}

// --- Shaping ---------------------------------------------------------------------------------------
const rowsOf = (res) => res?.results || [];
function list(v) {
  if (typeof v !== "string" || !v) return [];
  try {
    const x = JSON.parse(v);
    return Array.isArray(x) ? x : [];
  } catch {
    return [];
  }
}
const flag = (v) => (Number(v) ? 1 : 0);
const newestFirst = (a, b) => (a.graded_at < b.graded_at ? 1 : a.graded_at > b.graded_at ? -1 : Number(b.grade_id) - Number(a.grade_id));
const cursorOf = (at, id) => `${at}~${Number(id)}`;

const coverageRow = (r, tickers) => ({
  grade_id: r.grade_id, item_id: r.item_id, ticker: r.ticker, item_ticker: r.item_ticker, in_universe: tickers.includes(r.ticker ?? r.item_ticker),
  status: r.status, score: r.score, band: r.band, rung: r.rung, event_type: r.event_type, why: r.why, confidence: r.confidence,
  read_source: r.read_source, dup_of: r.dup_of, graded_at: r.graded_at, rubric_version: r.rubric_version, model: r.model, run_id: r.run_id,
  title: r.title, headline: r.headline, url: r.url, source_key: r.source_key, role: r.role, published: r.published, first_seen: r.first_seen,
  state: r.state, skip_reason: r.skip_reason, held: flag(r.held), muted_source: flag(r.muted_source),
});
const auxRow = (r) => ({
  grade_id: r.grade_id, item_id: r.item_id, entity: r.entity, entity_key: r.entity_key, covered_ticker: r.covered_ticker,
  reads_through: list(r.reads_through), status: r.status, score: r.score, band: r.band, event_type: r.event_type, why: r.why,
  confidence: r.confidence, read_source: r.read_source, dup_of: r.dup_of, graded_at: r.graded_at, rubric_version: r.rubric_version,
  model: r.model, run_id: r.run_id, title: r.title, headline: r.headline, url: r.url, source_key: r.source_key, published: r.published,
  first_seen: r.first_seen, state: r.state, skip_reason: r.skip_reason, held: flag(r.held), muted_source: flag(r.muted_source),
});

// loadArchivePage(db, query, { tickers, muted, universe }) -> the page GET /v1/archive returns.
// query is parseArchiveQuery's. Throws when a read throws, or when a scanned graded_at is not in
// the cursor's form (archiveRoute answers 500).
export async function loadArchivePage(db, q, { tickers = [], muted, universe = "u1" } = {}) {
  const page = q.limit;
  const driver = archiveDriver(q);
  const bandResidual = driver === "ticker" && q.band !== null;
  const residual = bandResidual || q.current !== null;
  const lim = residual ? ARCHIVE.scanCap : page + 1;
  const { upperAt, upperId, lower } = archiveBounds(q);
  const scanArgs = [upperAt, upperId, lower, lim];
  if (driver !== "none") scanArgs.push(driver === "ticker" ? q.ticker : q.band);
  const scanned = rowsOf(await db.prepare(scanSql(q.pipeline, driver)).bind(...scanArgs).all());
  if (!scanned.every((s) => isArchiveTime(s.graded_at))) throw new RangeError("archive: a scanned graded_at is not in the cursor form");
  const ids = (residual ? scanned : scanned.slice(0, page)).map((s) => Number(s.id));
  let rows = [];
  if (ids.length) {
    const args = [JSON.stringify(ids), universe];
    if (bandResidual) args.push(q.band);
    rows = rowsOf(await db.prepare(hydrateSql(q.pipeline, { bandResidual, current: q.current, muted })).bind(...args).all()).sort(newestFirst);
  }
  let next = null;
  let partial = false;
  if (rows.length > page) {
    next = cursorOf(rows[page - 1].graded_at, rows[page - 1].grade_id);
  } else if (scanned.length === lim) {
    const last = residual ? scanned[scanned.length - 1] : scanned[page - 1];
    next = cursorOf(last.graded_at, last.id);
    partial = residual;
  }
  const shape = q.pipeline === "aux" ? auxRow : (r) => coverageRow(r, Array.isArray(tickers) ? tickers : []);
  return {
    pipeline: q.pipeline,
    filters: { ticker: q.ticker, band: q.band, from: q.from, to: q.to, current: q.current },
    limit: page, scanned: scanned.length, partial,
    rows: rows.slice(0, page).map(shape),
    next_cursor: next,
  };
}

// GET /v1/archive. deps: { tickers, muted, who } (index.js passes the bundled covered tickers,
// tuning.js MUTED_SQL and the caller). 400 with no statement for a bad parameter.
export async function archiveRoute(env, url, { tickers = [], muted, who } = {}) {
  const p = parseArchiveQuery(url.searchParams);
  if (p.error) return json({ error: p.error }, 400);
  try {
    return json(await loadArchivePage(env.DB, p.query, { tickers, muted, universe: ledgerUniverse(who) }));
  } catch (e) {
    console.error("archive failed", e?.name);
    return json({ error: ARCHIVE_UNAVAILABLE }, 500);
  }
}
