// Phase 3 search (Part D): one bounded substring search over both pipelines'
// stored text, ranked in SQL, plus a no-read names block from the bundled catalog.
//   GET /v1/search (admin only; index.js): the same function as JSON, with
//   cost.rows_read, for the deploy's live cost checks. The portal's Search view
//   (portal-search.js, PR-D2) calls searchRows with the viewer's context.
//
// What it searches: coverage title, grader headline, excerpt, grade why and
// note_hook; aux title, headline, excerpt, page_excerpt, entity_name, grade why
// and entity. Excerpts are the first 2,500 characters of fetched text.
//
// Query shape (one statement per pipeline, both in one env.DB.batch()):
//   - the window is a range on nm_first_seen (idx_items_seen / aux_items_seen);
//     unscoped searches are at most SEARCH_MAX_DAYS, scoped ones (ticker,
//     entity or source, each bounded by its own index) SEARCH_SCOPED_MAX_DAYS;
//   - terms are ANDed, the columns of one term ORed. A column matches a term
//     when instr(lower(column), needle) > 0, the needle being the term with A-Z
//     lowered (termNeedle): the term as literal text, A-Z in either case, every
//     other character exact. That is the match `column LIKE '%term%'` made with
//     % _ \ escaped, but D1 refuses a LIKE pattern over 50 bytes (a term of 49
//     ASCII characters), and instr has no pattern limit. A term holding U+0000
//     keeps the match LIKE gave it (termMatchSql);
//   - every value is bound with a numbered ?NNN placeholder (never an anonymous
//     ?), in a fixed order: ?1 from, ?2 to, ?3 limit, ?4 first term lowercased,
//     then one needle per term, one ticker literal per term that is a covered
//     ticker (coverage only), the scope value, the newest cursor (2) and the
//     muted keys;
//   - sort=best orders by tier (graded Lead/Digest, Borderline, other graded,
//     waiting or held, skipped), then newest, LIMIT 51; sort=newest orders by
//     the window index itself (no temp B-tree) and pages with a compound
//     (nm_first_seen, id) cursor written as an explicit OR.
//   - muted sources are bound as literals (a NOT IN subquery costs about one
//     extra read per scanned row when the statement has a join); with more
//     than SEARCH_MUTED_LITERALS keys the statement uses deps.muted, the
//     MUTED_SQL fragment index.js passes (this module never imports tuning.js,
//     which reaches delivery.js and discord.js).
//   - with NOT_SHOWN on (view-switches.js), one more batch after the search counts, per
//     pipeline the search covers, the rows its statement leaves out over the whole window
//     (hiddenStatement), fail-open. Every page of a newest search counts the same window,
//     so the count reads the window while the page's own statement may stop at limit + 1.
//   - with FULL_WHY on (view-switches.js), each statement also selects why_cut (the grade's
//     why is longer than the 280 characters shown), and a cut row carries why_more: 1.
//
// No writes, no news-monitor-db read, no query text in logs: an error is logged as its
// class name only, never q or the message.
import COVERED from "./covered.json";
import AUX from "./aux-sources.json";
import { COVERED_NAMES } from "./rubric.generated.js";
import { json, universeSql } from "./lib.js";
import { parseRange } from "./portal-html.js";
import { notShownOn, fullWhyOn } from "./view-switches.js"; // NOT_SHOWN, FULL_WHY
import { addLines } from "./current-lines.js"; // CARD_LINES
import { andLive, labelRemoveOn } from "./label-live.js"; // LABEL_REMOVE: a removed label is skipped

export const SEARCH_DEFAULT_RANGE = "30d";
export const SEARCH_MAX_DAYS = 90;
export const SEARCH_SCOPED_MAX_DAYS = 400;
export const SEARCH_LIMIT = 50;
export const SEARCH_MAX_TERMS = 5;
export const SEARCH_MAX_Q = 120;
export const SEARCH_MUTED_LITERALS = 60;
// The "not shown here" count reads at most this many hidden rows per pipeline (hiddenStatement).
export const SEARCH_NOT_SHOWN_CAP = 1000;
const MAX_TERM = 60;
const NEWEST_MAX = 100;
const LABEL_ROWS = 200;
const MUTED_QUERY = "SELECT source_key FROM source_prefs WHERE action = 'mute' LIMIT 500";

const PIPELINES = ["all", "coverage", "aux"];
const STATUSES = ["all", "graded"];
const SORTS = ["best", "newest"];
const ENTITY_RE = /^[a-z0-9_]{1,60}$/;
const SOURCE_RE = /^[A-Za-z0-9_.:-]{1,80}$/;
const CURSOR_RE = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z)~(\d{1,9})$/;

// --- Parse -----------------------------------------------------------------------------------
const depsOf = (deps = {}) => ({
  tickers: deps.tickers || COVERED.tickers,
  names: deps.names || COVERED_NAMES,
  aux: deps.aux || AUX,
  covered: deps.covered || COVERED,
  muted: deps.muted,
  now: deps.now ?? Date.now(),
  parseRange: deps.parseRange || parseRange,
});

// "quoted phrases" stay whole, the rest splits on whitespace; terms under 2
// characters are dropped, each is cut to 60, and at most 5 are kept.
function splitTerms(q) {
  const out = [];
  for (const m of q.matchAll(/"([^"]*)"|(\S+)/g)) {
    const t = (m[1] !== undefined ? m[1] : m[2].replace(/^"+|"+$/g, "")).trim().slice(0, MAX_TERM);
    if (t.length >= 2) out.push(t);
  }
  return out;
}

const fail = (error) => ({ error });

// params: URLSearchParams. Returns the parsed query, or { error } (no statement runs).
export function parseQuery(params, deps = {}) {
  const d = depsOf(deps);
  const p = params instanceof URLSearchParams ? params : new URLSearchParams(params || "");
  const q = (p.get("q") || "").trim().slice(0, SEARCH_MAX_Q);
  const all = splitTerms(q);
  if (!all.length) return fail("q needs a word of 2 or more characters");
  const terms = all.slice(0, SEARCH_MAX_TERMS);
  const ignored_terms = all.slice(SEARCH_MAX_TERMS);

  const pick = (key, allowed, dflt) => {
    const v = p.get(key);
    if (v === null || v === "") return dflt;
    return allowed.includes(v) ? v : undefined;
  };
  let pipeline = pick("pipeline", PIPELINES, "all");
  if (pipeline === undefined) return fail(`pipeline must be one of ${PIPELINES.join(", ")}`);
  const status = pick("status", STATUSES, "all");
  if (status === undefined) return fail(`status must be one of ${STATUSES.join(", ")}`);
  const sort = pick("sort", SORTS, "best");
  if (sort === undefined) return fail(`sort must be one of ${SORTS.join(", ")}`);

  const rawTicker = (p.get("ticker") || "").trim();
  const entity = (p.get("entity") || "").trim();
  const source = (p.get("source") || "").trim();
  if ([rawTicker, entity, source].filter(Boolean).length > 1) return fail("use one of ticker, entity or source");
  const ticker = rawTicker.toUpperCase();
  if (ticker) {
    if (!d.tickers.includes(ticker)) return fail("ticker must be a covered ticker");
    if (pipeline === "aux") return fail("a ticker search covers coverage items only");
    pipeline = "coverage";
  }
  if (entity) {
    if (!ENTITY_RE.test(entity)) return fail("entity must be an entity key");
    if (pipeline === "coverage") return fail("an entity search covers auxiliary items only");
    pipeline = "aux";
  }
  if (source && !SOURCE_RE.test(source)) return fail("source must be a source key");

  let limit = SEARCH_LIMIT;
  const rawLimit = p.get("limit");
  if (rawLimit !== null && rawLimit !== "") {
    const n = Number(rawLimit);
    if (!Number.isInteger(n) || n < 1 || n > NEWEST_MAX) return fail(`limit must be 1-${NEWEST_MAX}`);
    if (sort === "newest") limit = n;
  }
  const cursors = {};
  for (const key of ["cc", "ca"]) {
    const v = p.get(key);
    if (v === null || v === "") { cursors[key] = null; continue; }
    if (v === "end") { cursors[key] = "end"; continue; }
    const m = CURSOR_RE.exec(v);
    if (!m) return fail(`${key} must be a cursor from a previous page`);
    cursors[key] = { at: m[1], id: Number(m[2]) };
  }

  const scoped = Boolean(ticker || entity || source);
  const maxDays = scoped ? SEARCH_SCOPED_MAX_DAYS : SEARCH_MAX_DAYS;
  const url = new URL(`https://search.invalid/?${p.toString()}`);
  const r = d.parseRange(url, { now: d.now, def: SEARCH_DEFAULT_RANGE, maxDays });
  const askedCustom = Boolean(p.get("start") || p.get("end"));
  const asked = askedCustom ? "custom" : p.get("range") || null;
  const range = { key: r.key, label: r.label, fromIso: r.fromIso, toIso: r.toIso, days: r.days, fell_back: asked !== null && r.key !== asked };

  return { q, terms, ignored_terms, pipeline, status, sort, ticker: ticker || null, entity: entity || null, source: source || null,
    limit, cursors, range, mutedKeys: [] };
}

// --- SQL -------------------------------------------------------------------------------------
// A term's bound needle: A-Z lowered and nothing else, as SQLite's built-in
// lower() and LIKE fold case (ASCII only). JS toLowerCase would also fold
// non-ASCII letters, which LIKE never did. A term holding U+0000 is cut there
// (termMatchSql).
export const termNeedle = (t) => String(t).split("\0", 1)[0].replace(/[A-Z]+/g, (s) => s.toLowerCase());
// The SQL that is true when column `col` matches `term`, `needle` being the
// placeholder bound to termNeedle(term): instr(lower(col), needle) > 0, the
// match `col LIKE '%term%'` made with % _ \ escaped. Only a hand-made URL
// (?q=...%00) sends a term holding U+0000, and for it LIKE matched differently:
// it read its pattern and the text as C strings, so '%ab\0cd%' was '%ab', true
// when the text up to its own first U+0000 ends with "ab" ('%\0...' was '%',
// any text). The second form keeps that match: the first "ab" + U+0000 in
// lower(col) || char(0) is the one that ends at the text's first U+0000.
export function termMatchSql(col, needle, term) {
  if (!String(term).includes("\0")) return `instr(lower(${col}), ${needle}) > 0`;
  const text = `lower(${col}) || char(0)`, at = `instr(${text}, ${needle} || char(0))`;
  return `(${at} > 0 AND ${at} + length(${needle}) = instr(${text}, char(0)))`;
}
// Graded Lead/Digest 0, Borderline 1, other graded 2, waiting or held 3, skipped 4.
const tierSql = (a) => `CASE WHEN ${a}.state = 'graded' AND g.band IN ('lead','digest') THEN 0
               WHEN ${a}.state = 'graded' AND g.band = 'borderline' THEN 1
               WHEN ${a}.state = 'graded' THEN 2
               WHEN ${a}.state = 'skipped' THEN 4 ELSE 3 END`;
const hitSql = (cols) => `CASE ${cols.map(([sql, name]) => `WHEN instr(lower(COALESCE(${sql}, '')), ?4) > 0 THEN '${name}'`).join(" ")} END AS hit`;
const COVERAGE_HIT = [["i.title", "title"], ["i.headline", "headline"], ["i.excerpt", "excerpt"], ["g.why", "why"], ["g.note_hook", "note_hook"]];
const AUX_HIT = [["a.title", "title"], ["a.headline", "headline"], ["a.entity_name", "entity_name"], ["a.excerpt", "excerpt"],
  ["a.page_excerpt", "page_excerpt"], ["g.why", "why"], ["g.entity", "entity"]];

// One pipeline's statement: { pipeline, sql, binds }. q.mutedKeys are the muted source keys.
function statement(pipeline, q, d, cursor) {
  const binds = [];
  const add = (v) => { binds.push(v); return `?${binds.length}`; };
  const cov = pipeline === "coverage";
  const a = cov ? "i" : "a";
  const newest = q.sort === "newest";
  // Fixed bind order: from, to, limit, first term, needles, ticker literals, scope, cursor, muted.
  const pFrom = add(q.range.fromIso), pTo = add(q.range.toIso);
  add((newest ? q.limit : SEARCH_LIMIT) + 1);
  add(q.terms[0].toLowerCase());
  const needles = q.terms.map((t) => add(termNeedle(t)));
  const tickerOf = (t) => d.tickers.find((x) => x.toLowerCase() === t.toLowerCase()) || null;
  const tick = cov ? q.terms.map((t) => (tickerOf(t) ? add(tickerOf(t)) : null)) : [];
  const scopeVal = cov ? q.ticker || q.source : q.entity || q.source;
  const pScope = scopeVal ? add(scopeVal) : null;
  const pCur = cursor ? [add(cursor.at), add(cursor.id)] : null;
  const keys = q.mutedKeys || [];
  const pMuted = keys.length && keys.length <= SEARCH_MUTED_LITERALS ? keys.map(add) : null;

  const where = [`${a}.nm_first_seen >= ${pFrom} AND ${a}.nm_first_seen < ${pTo}`];
  if (cov) where.push(`COALESCE(g.ticker, i.ticker) IN ${universeSql(d.tickers)}`);
  if (pMuted) where.push(`${a}.source_key NOT IN (${pMuted.join(", ")})`);
  else if (keys.length) {
    if (!d.muted) throw new Error("deps.muted is required when more than SEARCH_MUTED_LITERALS sources are muted");
    where.push(`${a}.source_key NOT IN ${d.muted}`);
  }
  where.push("(g.band IS NULL OR g.band != 'duplicate')");
  const cols = cov ? ["i.title", "i.headline", "i.excerpt", "g.why", "g.note_hook"]
    : ["a.title", "a.headline", "a.excerpt", "a.page_excerpt", "a.entity_name", "g.why", "g.entity"];
  needles.forEach((needle, k) => {
    const ors = cols.map((c) => termMatchSql(c, needle, q.terms[k]));
    if (tick[k]) ors.push(`i.ticker = ${tick[k]}`);
    where.push(`(${ors.join(" OR ")})`);
  });
  if (cov && q.ticker) where.push(`(i.ticker = ${pScope} OR i.id IN (SELECT g2.item_id FROM grades g2 WHERE g2.ticker = ${pScope}))`);
  else if (!cov && q.entity) where.push(`a.entity_key = ${pScope}`);
  else if (q.source) where.push(`${a}.source_key = ${pScope}`);
  // status=graded: coverage's idx_items_state has no date column, so the planner
  // would read every graded row ever; the unary + keeps the window index. Aux's
  // aux_items_state(state, nm_first_seen) is itself windowed, so an unscoped
  // (90-day) search may use it; under an entity or source scope the + keeps the
  // scope's own index instead of every graded aux row in a 400-day window.
  if (q.status === "graded") where.push(cov || q.entity || q.source ? `+${a}.state = 'graded'` : "a.state = 'graded'");
  if (pCur) where.push(`(${a}.nm_first_seen < ${pCur[0]} OR (${a}.nm_first_seen = ${pCur[0]} AND ${a}.id < ${pCur[1]}))`);

  // FULL_WHY (q.whyCut): one more column, whether the grade's why is longer than the 280 characters selected.
  const whyCut = q.whyCut ? ", length(g.why) > 280 AS why_cut" : "";
  const select = cov
    ? `SELECT i.id AS item_id, i.nm_rowid, i.ticker, i.source_key, i.role, i.title, i.headline, i.url, i.published,
       i.nm_first_seen AS first_seen, i.state, i.skip_reason, (i.admit IS NOT NULL AND i.released_at IS NULL) AS held,
       g.id AS grade_id, g.ticker AS grade_ticker, g.score, g.band, g.event_type, g.read_source,
       substr(g.why, 1, 280) AS why${whyCut}, substr(g.note_hook, 1, 200) AS note_hook, ${hitSql(COVERAGE_HIT)},
       substr(i.excerpt, max(1, instr(lower(i.excerpt), ?4) - 100), 280) AS ex_snip, ${tierSql("i")} AS tier
  FROM items i LEFT JOIN grades g ON g.id = i.grade_id`
    : `SELECT a.id AS item_id, a.nm_rowid, a.entity_key, COALESCE(g.entity, a.entity_name) AS entity, a.entity_name,
       a.status AS entity_status, a.source_key, a.title, a.headline, a.url, a.published, a.nm_first_seen AS first_seen, a.state,
       a.skip_reason, (a.admit IS NOT NULL AND a.released_at IS NULL) AS held, g.id AS grade_id, g.score, g.band, g.event_type,
       g.covered_ticker, substr(g.why, 1, 280) AS why${whyCut}, ${hitSql(AUX_HIT)},
       CASE WHEN instr(lower(COALESCE(a.page_excerpt, '')), ?4) > 0
            THEN substr(a.page_excerpt, max(1, instr(lower(a.page_excerpt), ?4) - 100), 280)
            ELSE substr(a.excerpt, max(1, instr(lower(a.excerpt), ?4) - 100), 280) END AS ex_snip,
       ${tierSql("a")} AS tier
  FROM aux_items a LEFT JOIN aux_grades g ON g.id = a.grade_id`;
  const order = newest ? `${a}.nm_first_seen DESC, ${a}.id DESC` : `tier, ${a}.nm_first_seen DESC, ${a}.id DESC`;
  const sql = `${select}
 WHERE ${where.join("\n   AND ")}
 ORDER BY ${order}
 LIMIT ?3`;
  return { pipeline, sql, binds };
}

// The search statements for a parsed query (q.mutedKeys set), one per pipeline
// that runs: under newest a pipeline whose cursor is "end" does not run.
export function buildStatements(q, deps = {}) {
  const d = depsOf(deps);
  const out = [];
  for (const [pipeline, key] of [["coverage", "cc"], ["aux", "ca"]]) {
    if (q.pipeline !== "all" && q.pipeline !== pipeline) continue;
    const cursor = q.sort === "newest" ? q.cursors?.[key] ?? null : null;
    if (cursor === "end") continue;
    out.push(statement(pipeline, q, d, cursor));
  }
  return out;
}

// The rows one pipeline's search statement leaves out (a duplicate grade, a muted source, a name no
// longer covered), counted by cause for the "not shown here" line (NOT_SHOWN): the same window,
// terms, scope and status, with those three filters inverted, no cursor, at most
// SEARCH_NOT_SHOWN_CAP + 1 rows. Binds, in order: from, to, one needle per term, the ticker
// literals, the scope, the muted keys (at most 2 + 5 + 5 + 1 + 60). Aux has no universe arm.
export function hiddenStatement(pipeline, q, deps = {}) {
  const d = depsOf(deps);
  const binds = [];
  const add = (v) => { binds.push(v); return `?${binds.length}`; };
  const cov = pipeline === "coverage";
  const a = cov ? "i" : "a";
  const pFrom = add(q.range.fromIso), pTo = add(q.range.toIso);
  const needles = q.terms.map((t) => add(termNeedle(t)));
  const tickerOf = (t) => d.tickers.find((x) => x.toLowerCase() === t.toLowerCase()) || null;
  const tick = cov ? q.terms.map((t) => (tickerOf(t) ? add(tickerOf(t)) : null)) : [];
  const scopeVal = cov ? q.ticker || q.source : q.entity || q.source;
  const pScope = scopeVal ? add(scopeVal) : null;
  const keys = q.mutedKeys || [];
  const pMuted = keys.length && keys.length <= SEARCH_MUTED_LITERALS ? keys.map(add) : null;
  if (keys.length && !pMuted && !d.muted) throw new Error("deps.muted is required when more than SEARCH_MUTED_LITERALS sources are muted");

  const where = [`${a}.nm_first_seen >= ${pFrom} AND ${a}.nm_first_seen < ${pTo}`];
  const cols = cov ? ["i.title", "i.headline", "i.excerpt", "g.why", "g.note_hook"]
    : ["a.title", "a.headline", "a.excerpt", "a.page_excerpt", "a.entity_name", "g.why", "g.entity"];
  needles.forEach((needle, k) => {
    const ors = cols.map((c) => termMatchSql(c, needle, q.terms[k]));
    if (tick[k]) ors.push(`i.ticker = ${tick[k]}`);
    where.push(`(${ors.join(" OR ")})`);
  });
  if (cov && q.ticker) where.push(`(i.ticker = ${pScope} OR i.id IN (SELECT g2.item_id FROM grades g2 WHERE g2.ticker = ${pScope}))`);
  else if (!cov && q.entity) where.push(`a.entity_key = ${pScope}`);
  else if (q.source) where.push(`${a}.source_key = ${pScope}`);
  if (q.status === "graded") where.push(cov || q.entity || q.source ? `+${a}.state = 'graded'` : "a.state = 'graded'");
  // The search's three filters, inverted. `IS` keeps the grade a LEFT JOIN, so the window index drives.
  const outside = cov ? `COALESCE(g.ticker, i.ticker) NOT IN ${universeSql(d.tickers)}` : null;
  const muted = pMuted ? `${a}.source_key IN (${pMuted.join(", ")})` : keys.length ? `${a}.source_key IN ${d.muted}` : null;
  where.push(`(${[outside, muted, "g.band IS 'duplicate'"].filter(Boolean).join(" OR ")})`);
  const arms = `${outside ? `WHEN ${outside} THEN 'outside' ` : ""}${muted ? `WHEN ${muted} THEN 'muted' ` : ""}`;
  const cause = arms ? `CASE ${arms}ELSE 'duplicate' END` : "'duplicate'";
  const from = cov ? "items i LEFT JOIN grades g ON g.id = i.grade_id" : "aux_items a LEFT JOIN aux_grades g ON g.id = a.grade_id";
  const sql = `SELECT TOTAL(c = 'duplicate') AS duplicate, TOTAL(c = 'muted') AS muted, TOTAL(c = 'outside') AS outside, COUNT(*) AS n
  FROM (SELECT ${cause} AS c
          FROM ${from}
         WHERE ${where.join("\n           AND ")}
         LIMIT ${SEARCH_NOT_SHOWN_CAP + 1})`;
  return { pipeline, sql, binds };
}

// The "not shown here" counts of a search (NOT_SHOWN): one hidden-row count per pipeline the search
// covers (also one whose newest cursor is at its end, so every page counts the same window), in one
// batch after the search, plus twins: the copies this page dropped when one row is stored in both
// pipelines. null on any error (logged by its class name only); never throws.
async function hiddenCounts(db, q, d, twins, cost) {
  try {
    const stmts = ["coverage", "aux"].filter((p) => q.pipeline === "all" || q.pipeline === p).map((p) => hiddenStatement(p, q, d));
    const got = {};
    if (stmts.length) {
      const res = await db.batch(stmts.map((s) => db.prepare(s.sql).bind(...s.binds)));
      stmts.forEach((s, k) => {
        cost.statements++;
        cost.rows_read += Number(res[k]?.meta?.rows_read) || 0;
        got[s.pipeline] = res[k]?.results?.[0] || {};
      });
    }
    const n = (v) => Math.max(0, Math.trunc(Number(v)) || 0);
    const capped = (r) => n(r.n) > SEARCH_NOT_SHOWN_CAP;
    return {
      ...(got.coverage ? { coverage: { duplicate: n(got.coverage.duplicate), muted: n(got.coverage.muted), outside: n(got.coverage.outside),
        capped: capped(got.coverage) } } : {}),
      ...(got.aux ? { aux: { duplicate: n(got.aux.duplicate), muted: n(got.aux.muted), capped: capped(got.aux) } } : {}),
      twin_copies: twins,
    };
  } catch (e) {
    console.warn("search: not-shown count unavailable", e?.name);
    return null;
  }
}

// --- Names block (0 reads) -------------------------------------------------------------------
export function nameMatches(q, deps = {}) {
  const d = depsOf(deps);
  const needle = String(q || "").replace(/"/g, "").trim().toLowerCase();
  const empty = { companies: [], names: [], sources: [] };
  if (needle.length < 2) return empty;
  const companies = [];
  for (const t of d.tickers) {
    const names = d.names?.[t] || [];
    if (t.toLowerCase() === needle || names.some((n) => String(n).toLowerCase().includes(needle))) companies.push({ ticker: t, name: names[0] || t });
    if (companies.length >= 5) break;
  }
  const byEntity = new Map();
  for (const [key, s] of Object.entries(d.aux?.sources || {})) {
    if (!String(s?.name || "").toLowerCase().includes(needle)) continue;
    const entity = s.entity || key;
    if (!byEntity.has(entity)) {
      if (byEntity.size >= 8) continue;
      byEntity.set(entity, { entity_key: entity, name: s.name, sources: [] });
    }
    byEntity.get(entity).sources.push(key);
  }
  const keys = new Set([...Object.keys(d.covered?.sources || {}), ...Object.keys(d.aux?.sources || {})]);
  const sources = [...keys].filter((k) => k.toLowerCase().includes(needle)).sort().slice(0, 8);
  return { companies, names: [...byEntity.values()], sources };
}

// --- Highlight -------------------------------------------------------------------------------
// Match offsets on the raw, unescaped text: [{ text, mark }] segments. The view
// escapes each segment, so a term never lands inside an HTML entity.
const lowerSameLength = (s) => s.split("").map((c) => { const l = c.toLowerCase(); return l.length === 1 ? l : c; }).join("");
export function highlight(text, terms) {
  const s = String(text ?? "");
  if (!s) return [];
  const low = lowerSameLength(s);
  const spans = [];
  for (const t of terms || []) {
    const n = lowerSameLength(String(t || ""));
    if (!n) continue;
    for (let i = low.indexOf(n); i !== -1; i = low.indexOf(n, i + n.length)) spans.push([i, i + n.length]);
  }
  spans.sort((x, y) => x[0] - y[0] || y[1] - x[1]);
  const merged = [];
  for (const sp of spans) {
    const last = merged[merged.length - 1];
    if (last && sp[0] <= last[1]) last[1] = Math.max(last[1], sp[1]);
    else merged.push([...sp]);
  }
  const out = [];
  let at = 0;
  for (const [a, b] of merged) {
    if (a > at) out.push({ text: s.slice(at, a), mark: false });
    out.push({ text: s.slice(a, b), mark: true });
    at = b;
  }
  if (at < s.length) out.push({ text: s.slice(at), mark: false });
  return out;
}

// --- Search ----------------------------------------------------------------------------------
// The muted source keys (its own query: tuning.js reaches delivery.js). A zenith-db
// without source_prefs mutes nothing, as tuning.js mutedSources.
export async function searchMutedKeys(db) {
  try {
    const r = await db.prepare(MUTED_QUERY).all();
    return { keys: (r.results || []).map((x) => x.source_key), rows_read: Number(r.meta?.rows_read) || 0 };
  } catch (e) {
    if (/no such table/i.test(String(e?.message || e))) return { keys: [], rows_read: 0 };
    throw e;
  }
}

const statusOf = (r) => (r.state === "graded" ? "graded" : r.state === "skipped" ? "skipped" : r.held ? "held" : "waiting");
const copyRank = (r) => (r.state === "graded" ? 0 : r.state === "skipped" ? 2 : 1);
const lc = (s) => String(s ?? "").toLowerCase();

// One news-monitor row stored in both pipelines: keep graded, then waiting or
// held, then skipped; ties go to coverage (spec 5.3 step 6). Under sort=best
// (`byTier`) the copy in the better tier is kept first, so a graded Lead copy is
// never dropped for a graded Reject copy that then falls outside the top 50
// (spec 5.2: every graded Lead and Digest is found). Within one tier the state
// rule above decides, ties to coverage; the hit and headline tiebreaks of the
// best order play no part. Returns the set of dropped rows.
function droppedCopies(cov, aux, byTier = false) {
  const byRowid = new Map(cov.map((r) => [r.nm_rowid, r]));
  const dropped = new Set();
  for (const r of aux) {
    const c = byRowid.get(r.nm_rowid);
    if (!c) continue;
    const auxWins = ((byTier ? r.tier - c.tier : 0) || copyRank(r) - copyRank(c)) < 0;
    dropped.add(auxWins ? c : r);
  }
  return dropped;
}

function snippetOf(r) {
  if (r.hit === "title") return r.title;
  if (r.hit === "headline") return r.headline;
  if (r.hit === "why") return r.why;
  if (r.hit === "note_hook") return r.note_hook;
  if (r.hit === "entity") return r.entity;
  if (r.hit === "entity_name") return r.entity_name;
  return r.ex_snip ?? null;
}

function shape(r, q, labels) {
  const cov = r.pipeline === "coverage";
  const band = r.band === "lead" && !r.published ? "digest" : r.band ?? null;
  const out = { pipeline: r.pipeline, item_id: r.item_id };
  if (cov) Object.assign(out, { ticker: r.ticker, grade_ticker: r.grade_ticker ?? null, role: r.role ?? null });
  else Object.assign(out, { entity: r.entity, entity_key: r.entity_key, entity_status: r.entity_status, covered_ticker: r.covered_ticker ?? null });
  let hit = r.hit ?? null;
  if (!hit && cov && q.terms.some((t) => t.toUpperCase() === r.ticker)) hit = "ticker";
  Object.assign(out, {
    source_key: r.source_key, title: r.title, headline: r.headline ?? null, url: r.url, published: r.published ?? null,
    first_seen: r.first_seen, status: statusOf(r), skip_reason: r.skip_reason ?? null, grade_id: r.grade_id ?? null,
    score: r.score ?? null, band, event_type: r.event_type ?? null, hit, snippet: snippetOf({ ...r, hit }) ?? null,
    why: r.why ?? null, note_hook: cov ? r.note_hook ?? null : null,
    label: labels.get(`${r.pipeline}:${r.item_id}:${cov ? r.grade_ticker ?? r.ticker : ""}`) ?? null,
  });
  if (Number(r.why_cut) === 1) out.why_more = 1; // FULL_WHY: the note above is cut; the item page shows it whole
  if (cov && q.ticker && r.ticker !== q.ticker) out.also_graded_for = q.ticker;
  return out;
}

// Every term in the title, headline or entity: ranked first within a tier.
const strongHit = (r, terms) => terms.every((t) => [r.title, r.headline, r.entity].some((f) => lc(f).includes(lc(t))));

// The sort=best order: tier, then a strong hit, then newest, then coverage first.
const bestOrder = (terms) => (x, y) => x.tier - y.tier || (strongHit(y, terms) - strongHit(x, terms))
  || (x.first_seen < y.first_seen ? 1 : x.first_seen > y.first_seen ? -1 : 0)
  || (x.pipeline === y.pipeline ? y.item_id - x.item_id : x.pipeline === "coverage" ? -1 : 1);

export async function searchRows(env, params, deps = {}) {
  const d = depsOf(deps);
  const q = parseQuery(params, d);
  if (q.error) return q;
  const cost = { rows_read: 0, statements: 0 };
  const muted = await searchMutedKeys(env.DB);
  cost.statements++;
  cost.rows_read += muted.rows_read;
  q.mutedKeys = muted.keys;
  q.whyCut = fullWhyOn(env); // FULL_WHY

  const stmts = buildStatements(q, d);
  const fetched = { coverage: [], aux: [] };
  if (stmts.length) {
    const res = await env.DB.batch(stmts.map((s) => env.DB.prepare(s.sql).bind(...s.binds)));
    stmts.forEach((s, k) => {
      cost.statements++;
      cost.rows_read += Number(res[k]?.meta?.rows_read) || 0;
      fetched[s.pipeline] = (res[k]?.results || []).map((r) => ({ ...r, pipeline: s.pipeline }));
    });
  }
  const best = q.sort === "best" ? bestOrder(q.terms) : null;
  const dropped = droppedCopies(fetched.coverage, fetched.aux, Boolean(best));
  const ran = new Set(stmts.map((s) => s.pipeline));

  let shown = [];
  let twins = dropped.size; // NOT_SHOWN: the copies this page drops (newest: the ones its cursor moves past)
  let cursors = null;
  const truncated = { coverage: false, aux: false };
  if (best) {
    const rows = [...fetched.coverage, ...fetched.aux].filter((r) => !dropped.has(r));
    rows.sort(best);
    shown = rows.slice(0, SEARCH_LIMIT);
    truncated.coverage = fetched.coverage.length > SEARCH_LIMIT;
    truncated.aux = fetched.aux.length > SEARCH_LIMIT;
  } else {
    // Newest: merge by (first_seen, pipeline, item_id) descending. A dropped copy
    // before the page edge is consumed (its cursor moves past it) but not shown.
    // A pipeline that hit LIMIT+1 has unfetched rows that may sort ahead of the
    // other pipeline's remaining rows, so the merge stops once its last fetched
    // row is consumed; only a pipeline that returned at most `limit` rows and
    // had all of them consumed is at its end.
    const rows = [...fetched.coverage, ...fetched.aux];
    rows.sort((x, y) => (x.first_seen < y.first_seen ? 1 : x.first_seen > y.first_seen ? -1 : 0)
      || (x.pipeline === y.pipeline ? y.item_id - x.item_id : x.pipeline === "coverage" ? -1 : 1));
    const consumed = { coverage: [], aux: [] };
    const more = (p) => fetched[p].length > q.limit;
    for (const r of rows) {
      if (shown.length >= q.limit) break;
      consumed[r.pipeline].push(r);
      if (!dropped.has(r)) shown.push(r);
      if (more(r.pipeline) && consumed[r.pipeline].length === fetched[r.pipeline].length) break;
    }
    const next = {};
    for (const [pipeline, key] of [["coverage", "cc"], ["aux", "ca"]]) {
      const got = fetched[pipeline], used = consumed[pipeline];
      const incoming = q.cursors[key];
      if (!ran.has(pipeline) || (!more(pipeline) && got.length === used.length)) next[key] = "end";
      else if (!used.length) next[key] = incoming && incoming !== "end" ? `${incoming.at}~${incoming.id}` : null;
      else { const last = used[used.length - 1]; next[key] = `${last.first_seen}~${last.item_id}`; }
      truncated[pipeline] = next[key] !== "end";
    }
    cursors = next.cc === "end" && next.ca === "end" ? null : next;
    twins = [...consumed.coverage, ...consumed.aux].filter((r) => dropped.has(r)).length; // NOT_SHOWN
  }
  // "Not shown here" counts (NOT_SHOWN): absent when off, null when the count failed.
  const notShown = notShownOn(env) ? await hiddenCounts(env.DB, q, d, twins, cost) : undefined;

  // Labels for the shown ids (one statement, both tables; latest label first).
  // Each table has its own id sequence, so each arm has its own LIMIT (M20).
  const labels = new Map();
  if (shown.length) {
    const ids = (p) => JSON.stringify(shown.filter((r) => r.pipeline === p).map((r) => r.item_id));
    // LABEL_REMOVE: removed rows leave before each arm's LIMIT; the first live row per key wins.
    const live = labelRemoveOn(env);
    const r = await env.DB.prepare(
      `SELECT * FROM (SELECT 'coverage' AS pipeline, id, item_id, ticker, label FROM feedback
         WHERE item_id IN (SELECT value FROM json_each(?1))${andLive(live, "feedback", "coverage")} ORDER BY id DESC LIMIT ${LABEL_ROWS})
       UNION ALL
       SELECT * FROM (SELECT 'aux' AS pipeline, id, item_id, '' AS ticker, label FROM aux_feedback
         WHERE item_id IN (SELECT value FROM json_each(?2))${andLive(live, "aux_feedback", "aux")} ORDER BY id DESC LIMIT ${LABEL_ROWS})
       ORDER BY pipeline, id DESC`,
    ).bind(ids("coverage"), ids("aux")).all();
    cost.statements++;
    cost.rows_read += Number(r.meta?.rows_read) || 0;
    for (const l of r.results || []) {
      const key = `${l.pipeline}:${l.item_id}:${l.ticker ?? ""}`;
      if (!labels.has(key)) labels.set(key, l.label);
    }
  }

  const { companies, names, sources } = nameMatches(q.q, d);
  return {
    q: q.q, terms: q.terms, ignored_terms: q.ignored_terms, range: q.range, pipeline: q.pipeline, sort: q.sort, status: q.status,
    ticker: q.ticker, entity: q.entity, source: q.source, companies, names, sources,
    results: await addLines(env, shown.map((r) => shape(r, q, labels)), (r) => r.pipeline), truncated, cursors, cost,
    ...(notShown === undefined ? {} : { not_shown: notShown }), // NOT_SHOWN
  };
}

// GET /v1/search (admin): the body echoes q, so nosniff is set. A failure is
// logged by its class name only and answered with no detail.
export async function searchRoute(env, url, deps = {}) {
  try {
    const result = await searchRows(env, url.searchParams, deps);
    if (result.error) return json({ error: result.error }, 400, { "x-content-type-options": "nosniff" });
    return json(result, 200, { "x-content-type-options": "nosniff" });
  } catch (e) {
    console.error("search failed", e?.name);
    return json({ error: "search failed" }, 500, { "x-content-type-options": "nosniff" });
  }
}
