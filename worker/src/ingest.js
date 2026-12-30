// Copies new covered-lane items, and items from counterparty sources (customers,
// partners, programs, rivals and index providers of the covered companies), from
// news-monitor-db (binding NEWS, read-only by convention: this module only
// SELECTs from it) into zenith-db by rowid cursor. The cursor advances over
// every scanned row, matched or not.
//
// Feed text (roadmap T8): news-monitor keeps the text a covered or counterparty
// feed carries in items.body. When that is the release itself, ingest turns it
// into the item's excerpt (lead and figures, excerpt_status 'feed') and enrich
// never fetches that page; a summary or teaser only becomes the fallback
// (excerpt_fallback) for a page that cannot be read. A covered item whose feed
// text only links a PDF gets the link as excerpt_source, and enrich reads the
// PDF. A news-monitor-db without the column is detected and read as before:
// ingest never fails over it.
import COVERED from "./covered.json";
import AUX from "./aux-sources.json";
import { MATCH, COVERED_NAMES } from "./rubric.generated.js";
import { copyId } from "./copy-guard.js";
import { LEFT_AT, isAdded, loadAdded, onList } from "./source-lists.js"; // the sources a private copy added by itself
import { nowIso, isHttpUrl, routeCounterparty, phraseRegex, chunk, isArchiveCandidate, archiveGroupKey, archiveSeedGroups, arrivalGate, isSecItem } from "./lib.js";
import { feedText, feedSummary, pdfLinkIn, isDocumentTitle, EXCERPT_CHARS } from "./excerpt.js";
import { HEADLINE_ONLY, headlineOnly } from "./no-open.js";
import { textClass, visibleBudgets } from "./text-class.js";
import { mutedSources } from "./tuning.js";
import { isOfficialRecord, isFpdsSource, isRegisterSource, groupAffects, isCoverageProgram } from "./records.js";
import { budgetSettings, fastPathCounter } from "./budget.js";
// INTAKE_STALE_LINE, INTAKE_DEFAULTS: the 21-day late line and the no-ceiling budget values (intake-gates.js).
import { gateEnv, staleLineOn } from "./intake-gates.js";
import { storyPlanner, storyDedupOn, hasFeedText, storyOfSql, storyOfArgs, swapStatement } from "./story.js";
// INTAKE_TRACE: the news-monitor rows neither pipeline stores, counted once a run (intake-trace.js).
import { traceOn, newTally, noteUnrouted, traceUnrouted } from "./intake-trace.js";
import { auxRoute } from "./aux-route.js";
// ROUTE_NAMED: the own-name matcher (own-names.js) and the holdings exemption (holdings.js).
import { namedTickers, nameText, NOT_NAMED, routeNamedOn } from "./own-names.js";
import { holdingKeyOf, holdingTickers, holdingInTitle } from "./holdings.js";
import { GATE_DROP_REASONS } from "./lib.js";
export { NOT_NAMED };

// Windowing, shared with the auxiliary ingest (auxiliary.js).
export const BATCH = 400;
export const MAX_BATCHES = 6;
const BACKFILL_DAYS = 30;
const COUNTERPARTY = COVERED.counterparty || {};
// Filtered in code, not with SQL IN (...): D1 allows at most 100 bound
// parameters per query and there are ~150 source keys.
const sourceKeys = onList(() => new Set([...Object.keys(COVERED.sources), ...Object.keys(COUNTERPARTY)]));
// Whether this build's catalog lists a source for either pipeline (feed-pull.js counts those it does not).
export const inCatalog = (key) => sourceKeys().has(key) || Object.prototype.hasOwnProperty.call(AUX.sources, key);

// Whether news-monitor-db has items.body, per NEWS binding in this isolate: a
// yes is kept, a no is checked again after BODY_RECHECK_MS (the column arrives
// with a news-monitor deploy). An error other than a missing column is not an
// answer; that run reads without the column.
const BODY_RECHECK_MS = 30 * 60_000;
const bodyColumn = new WeakMap();
const missingBody = (e) => /no such column|has no column named/i.test(String(e?.message || e)) && /\bbody\b/i.test(String(e?.message || e));
export async function newsHasBody(news, nowMs = Date.now()) {
  const known = bodyColumn.get(news);
  if (known?.has) return true;
  if (known && nowMs - known.at < BODY_RECHECK_MS) return false;
  try {
    await news.prepare("SELECT body FROM items WHERE rowid = 0").first();
    bodyColumn.set(news, { has: true, at: nowMs });
    return true;
  } catch (e) {
    if (missingBody(e)) bodyColumn.set(news, { has: false, at: nowMs });
    return false;
  }
}

const ROW_COLS = "rowid AS nm_rowid, source_key, url, title, published, category, first_seen, notified";
export async function newsRows(news, from, to) {
  const select = (cols) => news.prepare(`SELECT ${cols} FROM items WHERE rowid > ? AND rowid <= ? ORDER BY rowid`).bind(from, to).all();
  if (await newsHasBody(news)) {
    try { return (await select(`${ROW_COLS}, body`)).results || []; }
    catch (e) {
      if (!missingBody(e)) throw e;
      bodyColumn.set(news, { has: false, at: Date.now() });
    }
  }
  return (await select(ROW_COLS)).results || [];
}

// ROUTE_NAMED (auxiliary.js namedOrphans): the news-monitor rows of a rowid list, as newsRows reads them, in rowid
// order (SELECT only; at most 80 rowids a statement).
export async function newsRowsByIds(news, ids) {
  const out = [];
  for (const part of chunk([...new Set(ids)], 80)) {
    const ph = part.map(() => "?").join(",");
    const select = (cols) => news.prepare(`SELECT ${cols} FROM items WHERE rowid IN (${ph}) ORDER BY rowid`).bind(...part).all();
    let rows = null;
    if (await newsHasBody(news)) {
      try { rows = (await select(`${ROW_COLS}, body`)).results || []; }
      catch (e) {
        if (!missingBody(e)) throw e;
        bodyColumn.set(news, { has: false, at: Date.now() });
      }
    }
    out.push(...(rows ?? ((await select(ROW_COLS)).results || [])));
  }
  return out.sort((a, b) => a.nm_rowid - b.nm_rowid);
}

// The excerpt fields an item starts with. Feed text that is the release itself
// is the excerpt (status 'feed'). A summary or a teaser leaves the item to
// enrich, which fetches the page as for any item; the summary is kept as
// excerpt_fallback, the excerpt only when the page cannot be read. A covered
// item whose feed text is only a PDF link, or a document's (deck, letter)
// title with one, gets the PDF as excerpt_source for enrich to read first.
// budget: the excerpt's characters (phase 2: the row's text class budget,
// 2,500 unless TEXT_BUDGETS=class).
// An item whose page is never opened (no-open.js) is final here: status
// 'headline_only', with what the feed says of it as the excerpt, however short.
export function feedFields(r, route, now, { budget = EXCERPT_CHARS } = {}) {
  const none = { excerpt: null, status: null, at: null, source: null, fallback: null };
  const closed = headlineOnly(r) ? { ...none, status: HEADLINE_ONLY, at: now } : null;
  if (!r.body || typeof r.body !== "string") return closed ?? none;
  const feed = feedText(r.body, r.title, budget);
  if (feed.full) return { ...none, excerpt: feed.excerpt, status: "feed", at: now };
  if (closed) return { ...closed, excerpt: feed.excerpt ?? feedSummary(r.body, r.title, budget) };
  const pdf = route.role ? null : pdfLinkIn(r.body);
  return { ...none, fallback: feed.excerpt, source: pdf && (!feed.excerpt || isDocumentTitle(r.title)) ? pdf : null };
}

export async function getMeta(db, key) {
  const row = await db.prepare("SELECT value FROM meta WHERE key = ?").bind(key).first();
  return row ? row.value : null;
}
export const setMeta = (db, key, value) =>
  db.prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(key, String(value));

// A first run starts just before the oldest row first seen in the last `days`
// days, or at the newest row when there is none.
export async function initialCursor(news, days = BACKFILL_DAYS) {
  const since = nowIso(Date.now() - days * 86_400_000);
  const row = await news.prepare("SELECT MIN(rowid) AS r FROM items WHERE first_seen >= ?").bind(since).first();
  const max = await news.prepare("SELECT MAX(rowid) AS r FROM items").first();
  return row?.r != null ? row.r - 1 : (max?.r ?? 0);
}

// Undated or old rows already stored from earlier batches (rowid <= cursor),
// per source and first_seen, for the groups in this batch. table: "items", or
// "aux_items" for the auxiliary ingest (same columns).
export const OLD_OR_UNDATED_SQL = "(published IS NULL OR julianday(nm_first_seen) - julianday(published) > 14)";
export async function storedArchiveCounts(db, rows, cursor, table = "items") {
  const firstSeen = [...new Set(rows.filter(isArchiveCandidate).map((r) => r.first_seen))];
  const out = new Map();
  for (const part of chunk(firstSeen, 80)) {
    const ph = part.map(() => "?").join(",");
    const res = await db.prepare(
      `SELECT source_key, nm_first_seen, COUNT(*) AS n FROM ${table}
        WHERE nm_first_seen IN (${ph}) AND nm_rowid <= ? AND ${OLD_OR_UNDATED_SQL} GROUP BY source_key, nm_first_seen`,
    ).bind(...part, cursor).all();
    for (const x of res.results || []) out.set(archiveGroupKey(x.source_key, x.nm_first_seen), x.n);
  }
  return out;
}

// --- Phase 0 gates: a source's first poll (its seed batch) -------------------
// news-monitor stores a source's first poll with one shared first_seen, so a
// row is in its source's seed batch iff its first_seen is the source's
// MIN(first_seen) in news-monitor-db. Cached per NEWS binding, per isolate: a
// source's MIN(first_seen) never changes once it has rows. SELECT only.
const firstPoll = new WeakMap();   // news binding -> Map(source_key -> MIN(first_seen))
// A copy's own news database (a mirror, feed-pull.js) starts at the copy's start date, so the oldest row it holds of a
// source is not that source's first poll. A binding marked here reads the true first poll the feed gave
// (mirror_sources.first_poll_at; null until known, and a null is never cached). The main Worker's is never marked.
const mirrors = new WeakSet();
export function useMirror(news) {
  if (!news || mirrors.has(news)) return;
  mirrors.add(news);
  firstPoll.delete(news);
}
// Every ingest marks its copy's mirror itself, so one that runs without a pull before it (an admin ingest, a held feed
// lease, the pull switched off) reads the true first poll too. On the main Worker there is no copy id and no mark.
export const markMirror = (env) => { if (copyId(env)) useMirror(env.NEWS); };
export async function sourceFirstSeen(news, keys) {
  let known = firstPoll.get(news);
  if (!known) firstPoll.set(news, (known = new Map()));
  const need = [...new Set(keys)].filter((k) => k != null && !known.has(k));
  for (const part of chunk(need)) {
    const res = await news.prepare(mirrors.has(news)
      ? `SELECT source_key, first_poll_at AS f FROM mirror_sources WHERE source_key IN (${part.map(() => "?").join(",")})`
      : `SELECT source_key, MIN(first_seen) AS f FROM items WHERE source_key IN (${part.map(() => "?").join(",")}) GROUP BY source_key`,
    ).bind(...part).all();
    for (const x of res.results || []) if (x.f != null) known.set(x.source_key, x.f);
  }
  return new Map([...new Set(keys)].map((k) => [k, known.get(k)]));
}
export const isSeedRow = (r, first) => first.get(r.source_key) != null && first.get(r.source_key) === r.first_seen;

// A covered company's own source (the covered lane): its fresh rows always
// take the fast path.
export const isOwnLane = (key) => Object.prototype.hasOwnProperty.call(COVERED.sources, key);
// The rows whose gate decision depends on seed membership: undated or old
// rows (the 21-day window and the burst labels), and every row of a source
// that is neither own-lane nor SEC (seed_fresh, integration ruling A1).
const needsSeed = (r) => isArchiveCandidate(r) || !(isOwnLane(r.source_key) || isSecItem(r));
export const seedMap = (news, rows) => sourceFirstSeen(news, rows.filter(needsSeed).map((r) => r.source_key));

// Phase 1: a Legistar decision row, news-monitor's second item for a matter
// (its URL plus a fragment): a vote result '#vote-<event id>' or a decisive
// status '#<status>'. The base row (no fragment) is not one.
export const isDecisionRow = (r) => String(r?.source_key ?? "").startsWith("legistar_") && /#[a-z0-9-]+$/i.test(String(r?.url ?? ""));

// The gate's context for one row (lib.js arrivalGate). fpds: an FPDS source
// (records.js isFpdsSource). decision: a Legistar decision row. register: a
// register source (records.js isRegisterSource; phase 2). capped: the row's
// source is at the day's fast-path cap (budget.js fastPathCounter). lateLine:
// the rubric's 21-day line (INTAKE_STALE_LINE, intake-gates.js), passed only
// by each ingest's real gate call. program: a coverage_program source (records.js
// isCoverageProgram; program-news.js), whose fresh first-poll rows are not held.
export function gateContext(r, pipeline, first, park, { capped = false, lateLine = false } = {}) {
  return { pipeline, record: isOfficialRecord(r), seed: isSeedRow(r, first), burst: park.has(archiveGroupKey(r.source_key, r.first_seen)),
    ownLane: isOwnLane(r.source_key), sec: isSecItem(r), fpds: isFpdsSource(r.source_key), decision: isDecisionRow(r),
    register: isRegisterSource(r.source_key), program: isCoverageProgram(r.source_key), capped, lateLine };
}

// The park UPDATE for a group that is a burst in this window: parks what the
// gate would have skipped (undated rows, and record_late rows over 21 days,
// which core.md's archive-burst rule scores 0-9), never an admission that is
// still valid (15-21 days) nor a released row. table: items or aux_items.
export function parkGroupStatement(db, table, { sourceKey, firstSeen, cursor, seed }) {
  return db.prepare(
    `UPDATE ${table} SET state = 'skipped', claim_id = NULL, claimed_until = NULL, admit = NULL,
            skip_reason = CASE WHEN published IS NULL THEN ? ELSE ? END
      WHERE source_key = ? AND nm_first_seen = ? AND nm_rowid <= ? AND state = 'pending' AND released_at IS NULL
        AND (published IS NULL OR (admit = 'record_late' AND julianday(nm_first_seen) - julianday(published) > 21))`,
  ).bind(seed ? "archive_seed" : "undated_burst", seed ? "archive_seed" : "stale_on_arrival", sourceKey, firstSeen, cursor);
}

// Phase 0 gates (d), one pipeline per item: Coverage owns every news-monitor
// row its ingest queues, a covered source's row or a counterparty row whose
// route has a ticker and no key-account skip. Auxiliary stores a row only when
// Coverage does not own it: a plain auxiliary source, a counterparty row the
// key-account gate drops (dropped, with the covered tickers the source
// affects), or one with no routable ticker. Decided from routing, never from
// a stored skip_reason, so a coverage-owned row that Coverage parks (stale,
// archive, muted, bad_url) is not stored on Auxiliary either.
// A row of a tag_affects source whose tag is outside its affects is stored on
// Coverage as skipped (countable, never graded) and Auxiliary never stores it.
// A row whose leading tag names only covered tickers that have no rubric sheet
// yet (unsheetedTag) has no ticker: Auxiliary stores it as a coverage-subject
// row whose affects are those tagged tickers.
// ROUTE_NAMED (opts.on): the name gate (nameGate) runs after routeFor, so a
// counterparty row whose title or feed lead names no affected covered company
// is dropped (not_named) and stored on Auxiliary. Off (the default): today's.
export function coverageOwner(r, { on = false } = {}) {
  if (isOwnLane(r.source_key)) return { owns: true };
  const cp = COUNTERPARTY[r.source_key];
  if (!cp) return { owns: false };
  const route = nameGate(r, cp, routeFor(r, cp), { on });
  if (!route?.ticker) {
    const unsheeted = unsheetedTag(r, cp);
    return unsheeted ? { owns: false, affects: unsheeted } : { owns: false };
  }
  if (route.skip === TAG_OUTSIDE) return { owns: true };
  return route.skip ? { owns: false, dropped: route.skip, affects: droppedAffects(cp, route, on) } : { owns: true };
}
// A dropped tag_affects row keeps only its tagged tickers (tagRoute narrowed them); with ROUTE_NAMED a
// group_routed row keeps its group's tickers too.
const droppedAffects = (cp, route, on) => (cp.tag_affects || (on && cp.group_routed)
  ? String(route.affects || "").split(",").filter(Boolean) : [...(cp.affects || [])]);

// ROUTE_NAMED, ownership decided once (decide-once mode: the switch on, or meta
// route_named_since set): a row's owner comes from its stored Coverage row,
// never from routing it again. cov: { state, skip_reason } of the stored
// Coverage row for r.nm_rowid, or null when Coverage stored none (then
// coverageOwner, as today). A stored row is Auxiliary's only when its Coverage
// row is a gate stub (GATE_DROP_REASONS); its affects are the ones
// coverageOwner gives a dropped row.
export function storedOwner(r, cov, { on = false } = {}) {
  if (!cov) return coverageOwner(r, { on });
  if (!(cov.state === "skipped" && GATE_DROP_REASONS.includes(cov.skip_reason))) return { owns: true };
  const cp = COUNTERPARTY[r.source_key];
  const route = cp ? routeFor(r, cp) : null;
  const affects = cp && route?.ticker ? droppedAffects(cp, route, true) : (cp ? [...(cp.affects || [])] : []);
  return { owns: false, dropped: cov.skip_reason, affects };
}

// Ticker, role and skip reason for one news-monitor row (opts.on: ROUTE_NAMED's name gate).
export function routeRow(r, { on = false } = {}) {
  const cp = COUNTERPARTY[r.source_key];
  if (!cp) return { ticker: COVERED.sources[r.source_key], role: null, affects: null, skip: null };
  return nameGate(r, cp, routeFor(r, cp), { on });
}

// --- ROUTE_NAMED: the name gate ----------------------------------------------
// Exempt from the name test: the rows of a covered fund's holding keys, and a
// holdings ticker's row that names exactly one holding in its title (they show
// under that fund as "[Holding] ..."), FPDS award records (per-vendor feeds
// of the covered company itself), and the rows of a named funding-program
// source (cp.coverage_program, program-news.js: news for every covered name in
// its affects, named or not). Everything else is tested, whatever its tag
// or topic: wide-net tags come from counterparty aliases too.
export function nameExempt(r, cp) {
  if (holdingKeyOf(r?.source_key)) return "holding";
  const held = holdingTickers();
  if ((cp?.affects || []).some((t) => held.includes(t) && holdingInTitle(r?.title, t))) return "holding";
  if (isFpdsSource(r?.source_key)) return "fpds";
  if (cp?.coverage_program === true) return "program";
  return null;
}
// Post-processes a route (never changes routeFor): with the switch on, a
// routed counterparty row (not tag_outside_affects) that is not exempt and
// whose title or feed lead names none of its affected tickers gets skip
// not_named and named ''; one that names some keeps routeCounterparty's ticker
// when that one is named (else the first named), loses any gate skip (the
// key-account skip included), and carries named. Off: the route as given.
export function nameGate(r, cp, route, { on = false } = {}) {
  if (!on || !route?.ticker || route.skip === TAG_OUTSIDE) return route;
  const exempt = nameExempt(r, cp);
  if (exempt) return { ...route, exempt };
  const affects = String(route.affects || "").split(",").filter(Boolean);
  const named = namedTickers(nameText(r), affects);
  if (!named.length) return { ...route, skip: NOT_NAMED, named: "" };
  return { ...route, ticker: named.includes(route.ticker) ? route.ticker : named[0], skip: null, named: named.join(",") };
}
// Decide-once mode (storedOwner): the switch on, or the meta key the first on ingest wrote.
export const ROUTE_NAMED_SINCE = "route_named_since";
export async function decideOnce(env) {
  return routeNamedOn(env) || (await getMeta(env.DB, ROUTE_NAMED_SINCE)) !== null;
}

// --- Phase 5: routing for tagged and media rows ------------------------------
// One helper for every counterparty row, keyed on the catalog entry's flags
// (sync-covered.mjs), never on a source key. A key carries at most one flag;
// the order is group routing (group_routed, phase 4 Part B), then tag
// narrowing (tag_affects), then program routing (coverage_program,
// programRoute), then the media gate (role "media"); any other
// counterparty row is routeCounterparty, unchanged.
export const TAG_OUTSIDE = "tag_outside_affects";
const LEAD_GROUP = /^\s*\[([^\]]*)\]\s*/;
const LEAD_TAG = /^\[([A-Z][A-Z0-9.]{0,7}(?:\/[A-Z][A-Z0-9.]{0,7})*)\]/;

// A tag_affects source (cp.tag_affects: its title starts with the tag of the
// tickers it is about, "[T]" or "[T/U]"): only the first leading [...] group is
// read, then stripped, so the tag can never be a company-term match; the row
// is routed among the tagged tickers that are in the source's affects. With
// none, it is stored skipped tag_outside_affects under affects[0]: never
// graded, never on Auxiliary. A dropped rival row's affects are the tagged ones.
export function tagRoute(r, cp, match = MATCH) {
  const title = String(r?.title || "");
  const group = LEAD_GROUP.exec(title);
  const tags = group ? group[1].split("/").map((t) => t.trim().toUpperCase()).filter(Boolean) : [];
  const affects = cp?.affects || [];
  const tagged = [...new Set(tags)].filter((t) => affects.includes(t));
  if (!tagged.length) return { ticker: affects[0] ?? null, role: cp?.role || "counterparty", affects: affects.join(","), skip: TAG_OUTSIDE };
  return routeCounterparty(group ? title.slice(group[0].length) : title, { ...cp, affects: tagged }, match);
}

// An outlet article (role "media") is on Coverage only when news-monitor's
// press matcher tagged it [T] (T in affects), or its title names T's own name
// (COVERED_NAMES, corporate suffix stripped) or a program-kind key account of T
// (covered.json media_accounts). Everything else is the skipped stub on
// Coverage and a coverage_subject row on Auxiliary: graded there, never lost.
// The stub keeps rival_no_key_account so the existing rescue and aux-band SQL
// work unchanged (with ROUTE_NAMED on, the name gate relabels it not_named or
// keeps the row when it names an affected company; both labels are
// lib.js GATE_DROP_REASONS).
const stripSuffix = (n) => String(n).replace(/,?\s+(?:Inc\.?|Corp\.?|Corporation|Ltd\.?|LLC|plc)$/i, "").replace(/\s+(?:Holdings|Group)$/i, "");
// A stripped name that is now one bare word is kept only when MATCH already
// uses that word as a term; otherwise the full legal name stays, so a legal
// name that strips to a common word never gates outlet headlines by itself.
const mediaName = (n, terms) => {
  const full = String(n), s = stripSuffix(full);
  if (s === full || /\s/.test(s.trim())) return s;
  return (terms || []).some((x) => String(x).toLowerCase() === s.toLowerCase()) ? s : full;
};
export function mediaMatch(match = MATCH, names = COVERED_NAMES, programs = COVERED.media_accounts || {}) {
  const out = {};
  for (const t of Object.keys(match || {})) out[t] = { terms: [...new Set((names?.[t] || []).map((n) => mediaName(n, match[t]?.terms)))], accounts: programs?.[t] || [] };
  return out;
}
const MEDIA_MATCH = mediaMatch();
export function routeCp(title, cp, match = MATCH, media = MEDIA_MATCH) {
  if (cp?.role !== "media") return routeCounterparty(title, cp, match);
  const g = routeCounterparty(title, { ...cp, role: "rival" }, media);
  if (!g) return g;
  const tag = (String(title || "").match(LEAD_TAG) || [])[1];
  const tagged = tag ? tag.split("/").some((t) => (cp.affects || []).includes(t)) : false;
  return { ...g, role: "media", skip: tagged ? null : g.skip };
}
// Phase 4 (Part B): a group_routed register's card names its topic group in
// its URL's "g=<entity>" fragment (records.js groupAffects). It is routed among
// that group's tickers that are in the source's affects: stored affects = the
// group's tickers in its mirror channel's order; ticker = a company or key
// account the title names, else the group's first ticker. null when the URL
// names no group this catalog knows (or none of its tickers is routable): the
// caller then routes the row as before, among all of the source's affects,
// and ingest counts it (group_unknown). `aux` is for tests.
export function groupRoute(r, cp, match = MATCH, aux) {
  const group = groupAffects(r?.url, aux);
  const affects = group ? group.affects.filter((t) => (cp?.affects || []).includes(t)) : [];
  if (!affects.length) return null;
  return routeCounterparty(r?.title, { ...cp, affects }, match);
}
// A covered ticker joins a counterparty source's affects (the catalog sync)
// before its rubric sheet lands, so it has no MATCH entry and
// routeCounterparty leaves it out: a row news-monitor tagged "[T]" for that
// ticker alone would fall back to another ticker's key account or to
// affects[0], and be graded as that company's news. unsheetedTag returns the
// row's tagged tickers when every one of them that is in the source's affects
// has no MATCH entry and the title (tag stripped) names no affected company
// that has one; else null. Such a row is not routed to a ticker (routeFor
// returns null): Coverage does not own it and Auxiliary stores it, its affects
// the tagged tickers. A title that names a sheeted affected company still
// routes as before, so no existing company's row moves. Once the sheet lands,
// the ticker has a MATCH entry and the tag routes it on Coverage.
const companyRe = new WeakMap();
function namesCompany(match, t, text) {
  let m = companyRe.get(match);
  if (!m) companyRe.set(match, (m = new Map()));
  if (!m.has(t)) m.set(t, phraseRegex(match[t]?.terms));
  return Boolean(m.get(t)?.test(text));
}
export function unsheetedTag(r, cp, match = MATCH) {
  const title = String(r?.title || "");
  const tag = (title.match(LEAD_TAG) || [])[1];
  if (!tag) return null;
  const affects = cp?.affects || [];
  const tagged = [...new Set(tag.split("/"))].filter((t) => affects.includes(t));
  if (!tagged.length || tagged.some((t) => match?.[t])) return null;
  const rest = title.replace(LEAD_GROUP, "");
  if (affects.some((t) => match?.[t] && namesCompany(match, t, rest))) return null;
  return tagged;
}
// A coverage_program row (cp.coverage_program, program-news.js): news-monitor
// tags each passing title with the tickers of every term group it matched
// ("[RCAT/PUSA/AXON] ..."). Only the first leading [...] group is read, then
// stripped, so a tag is never a company-term match (the "AXON" in a tag is not
// Axon named); the row is routed among the tagged tickers in the source's
// affects, which become its stored affects (the tickers a "#T" grade may
// name). A row with no such tag is routed among all of the source's affects,
// never skipped. Not tag_affects: such a source is not wide-net.
export function programRoute(r, cp, match = MATCH) {
  const title = String(r?.title || "");
  const group = LEAD_GROUP.exec(title);
  const tags = group ? group[1].split("/").map((t) => t.trim().toUpperCase()).filter(Boolean) : [];
  const tagged = [...new Set(tags)].filter((t) => (cp?.affects || []).includes(t) && match?.[t]);
  const rest = group ? title.slice(group[0].length) : title;
  return routeCounterparty(rest, tagged.length ? { ...cp, affects: tagged } : cp, match);
}
// A row whose leading tag names a covered company outside its source's affects, and whose title (tag stripped) names that
// same company: routed with it among the affects, so the item is on that company's Coverage page and not on Auxiliary.
// A source's affects are the few names its unnamed items read through to; news-monitor tags every covered name it finds.
// Both signs are needed: a tag alone can stand for a program or a rival. Never a media row (the media gate reads its tag)
// nor a row the name gate exempts (a fund's holdings and a vendor's award feed stay under their own name).
export function withNamedTags(r, cp, match = MATCH) {
  if (!cp || cp.role === "media" || nameExempt(r, cp)) return cp;
  const title = String(r?.title || "");
  const tag = (title.match(LEAD_TAG) || [])[1];
  if (!tag) return cp;
  const affects = cp.affects || [], rest = title.replace(LEAD_GROUP, "");
  const more = [...new Set(tag.split("/"))].filter((t) => !affects.includes(t) && match?.[t] && namesCompany(match, t, rest));
  return more.length ? { ...cp, affects: [...affects, ...more] } : cp;
}
export function routeFor(r, cp, match = MATCH, media = MEDIA_MATCH, aux) {
  if (cp?.group_routed) {
    const g = groupRoute(r, cp, match, aux);
    if (g) return g;
  }
  if (cp?.tag_affects) return tagRoute(r, cp, match);
  if (cp?.coverage_program) return programRoute(r, cp, match);
  if (unsheetedTag(r, cp, match)) return null;
  return routeCp(r?.title, withNamedTags(r, cp, match), match, media);
}

// For both ingests: a copy's added sources, and the last article the copy held before that list was read. The ingest stops
// there: a source is stored in added_sources before its first article can arrive, so every source up to that article is
// known. One that came in later waits for the next ingest. -> null on the main Zenith; else { left, top }.
export async function loadForIngest(env) {
  if (!copyId(env)) return null;
  const top = Number((await env.NEWS.prepare("SELECT MAX(rowid) AS top FROM items").first())?.top) || 0;
  return { ...await loadAdded(env), top };
}

// INTAKE_TRACE: one tally for the run; the run's one write follows the window loop on every exit, after the
// cursors and under a timer, so a throw in a later window still counts the windows already committed.
// traceUnrouted never throws (intake-trace.js), so the loop's own error propagates unchanged.
export async function ingest(env) {
  markMirror(env);
  const lists = await loadForIngest(env); // a copy's added sources, read fresh; a failure leaves this ingest out and its cursor where it is
  const trace = traceOn(env) ? newTally(env) : null;
  let out, unrouted = 0;
  try {
    out = await ingestWindows(env, trace, { end: lists?.top });
    if (lists && lists.left.coverage !== null) out = { ...out, added_again: await addedAgain(env, lists.left.coverage, out.cursor) };
  } finally {
    if (trace) unrouted = await traceUnrouted(env, trace, nowIso());
  }
  return unrouted > 0 ? { ...out, unrouted } : out;
}

// A private copy that went back to a version without source-lists.js and forward again: that version passed the rows of
// the added sources for good. They are read once more from where it began (meta LEFT_AT.coverage) to the cursor, and the
// ones that are not stored are stored as any other. The Auxiliary half follows when this one is done (auxiliary.js).
async function addedAgain(env, from, end) {
  const r = await ingestWindows(env, null, { again: { from }, end });
  if (r.cursor < end && !r.empty) return { inserted: r.inserted, done: false };
  await env.DB.prepare("DELETE FROM meta WHERE key = ?1").bind(LEFT_AT.coverage).run();
  return { inserted: r.inserted, done: true };
}
// Which rows of (from, to] that pass still stores: an added source's, not stored yet, and not standing graded on
// Auxiliary, where the version in between may have put it. An article graded there as one of a covered company is hidden
// there, so it is stored here. null: a grader holds one of them right now, so the pass goes on another minute.
async function notStoredYet(db, rows, from, to, now) {
  const stored = new Set(((await db.prepare("SELECT nm_rowid FROM items WHERE nm_rowid > ?1 AND nm_rowid <= ?2").bind(from, to).all()).results || []).map((x) => x.nm_rowid));
  const aux = new Map(((await db.prepare(`SELECT a.nm_rowid, a.state, a.claimed_until, g.band FROM aux_items a LEFT JOIN aux_grades g ON g.id = a.grade_id
     WHERE a.nm_rowid > ?1 AND a.nm_rowid <= ?2`).bind(from, to).all()).results || []).map((x) => [x.nm_rowid, x]));
  const again = rows.filter((r) => isAdded(r.source_key) && !stored.has(r.nm_rowid));
  if (again.some((r) => { const a = aux.get(r.nm_rowid); return a?.state === "claimed" && a.claimed_until >= now; })) return null;
  return again.filter((r) => { const a = aux.get(r.nm_rowid); return a?.state !== "graded" || a.band === "covered"; });
}

// end: the last article it may take in; none on the main Zenith.
// again: { from } for the pass above; it has a position of its own and leaves the ingest's alone.
async function ingestWindows(env, trace, { again = null, end = null } = {}) {
  const db = env.DB;
  const news = env.NEWS;
  let cursor = again ? again.from : Number(await getMeta(db, "nm_cursor"));
  if (!again && (!Number.isFinite(cursor) || (await getMeta(db, "nm_cursor")) === null)) {
    cursor = await initialCursor(news);
    await setMeta(db, "nm_cursor", cursor).run();
  }
  let empty = false;
  let scanned = 0, inserted = 0, skipped = 0, parkedEarlier = 0, fromFeed = 0, held = 0, storyHeld = 0, storySwapped = 0, groupUnknown = 0;
  // A muted source's rows are stored skipped (source prefs, tuning.js).
  const muted = await mutedSources(db);
  // INTAKE_DEFAULTS: an unset GATE_FAST_CAP reads as the no-ceiling value. INTAKE_STALE_LINE: the late line, for the real gate call only.
  const fastCap = budgetSettings(gateEnv(env)).fast_cap, lateLine = staleLineOn(env);
  const dedupOn = storyDedupOn(env);
  const budgets = visibleBudgets(env);
  // ROUTE_NAMED: the name gate (nameGate), on only with the switch.
  const on = routeNamedOn(env);
  // INTAKE_TRACE: the auxiliary ingest stores a row auxRoute names and Coverage does not own.
  const auxStores = (r) => auxRoute(r.source_key) != null && !coverageOwner(r, { on }).owns;
  for (let b = 0; b < MAX_BATCHES; b++) {
    // Find the window end first so the cursor can advance past unmatched rows.
    const win = await news.prepare(`SELECT MAX(rowid) AS hi, COUNT(*) AS n FROM (SELECT rowid FROM items WHERE rowid > ?${end !== null ? " AND rowid <= ?" : ""} ORDER BY rowid LIMIT ?)`)
      .bind(...(end !== null ? [cursor, end, BATCH] : [cursor, BATCH])).first();
    if (!win || win.hi == null) { empty = true; break; }
    const scannedRows = await newsRows(news, cursor, win.hi); // INTAKE_TRACE: the whole window, before the source filter
    const now = nowIso();
    const ours = scannedRows.filter((r) => sourceKeys().has(r.source_key));
    const rows = again ? await notStoredYet(db, ours, cursor, win.hi, now) : ours;
    if (!rows) break;
    const stmts = [];
    const routed = rows.map((r) => ({ r, route: routeRow(r, { on }) })).filter((x) => x.route?.ticker);
    // Phase 4 Part B: group-routed rows whose URL names no known group (routed among all the source's affects).
    groupUnknown += rows.filter((r) => COUNTERPARTY[r.source_key]?.group_routed && !groupRoute(r, COUNTERPARTY[r.source_key])).length;
    // Day-one archive rows (a seed or backfill of undated or old pages): parked,
    // not queued as fresh news. Earlier rows of the same poll are parked too.
    const park = archiveSeedGroups(routed.map((x) => x.r), await storedArchiveCounts(db, routed.map((x) => x.r), cursor));
    // Phase 0 gates: seed membership (news-monitor MIN(first_seen), SELECT only).
    const first = await seedMap(news, routed.map((x) => x.r));
    const groupRow = new Map(routed.map(({ r }) => [archiveGroupKey(r.source_key, r.first_seen), r]));
    for (const key of park) {
      const g = groupRow.get(key);
      stmts.push(parkGroupStatement(db, "items", { sourceKey: g.source_key, firstSeen: g.first_seen, cursor, seed: isSeedRow(g, first) }));
    }
    const updates = stmts.length;
    // Phase 1: the per-source fast-path cap (budget.js fastPathCounter): the
    // day's stored fast-path rows, both tables, plus this batch's own.
    const fast = await fastPathCounter(db, routed.map((x) => x.r), fastCap);
    // Only http(s) links are ever fetched or shown in the feed. Precedence:
    // bad_url, then the key-account gate (a rival row it drops is labelled
    // rival_no_key_account whatever its age, so its Auxiliary copy is the
    // one graded; ROUTE_NAMED: the name gate's not_named likewise), then the arrival gate, then a muted source, then (phase 2)
    // story_dup. The gate's skip reason never depends on the fast-path cap.
    const skipOf = (r, route, gate) => (!isHttpUrl(r.url) ? "bad_url" : route.skip || gate.reason || (muted.has(r.source_key) ? "muted_source" : null));
    // Phase 2: exact-key story dedup (story.js). Rows skipped on arrival get
    // no keys and are never held: they keep their own reason.
    const entries = routed.map(({ r, route }) => {
      const feed = feedFields(r, route, now, { budget: budgets[textClass(r)] });
      return { r, route, feed, scope: route.ticker, has_text: hasFeedText(feed),
        live: !skipOf(r, route, arrivalGate(r, gateContext(r, "coverage", first, park))) };
    });
    const story = await storyPlanner(db, "coverage", entries, { on: dedupOn });
    const holds = [], swaps = [];
    const inserts = []; // INTAKE_TRACE: [nm_rowid, statement index] of each INSERT
    for (const e of entries) {
      const { r, route, feed } = e;
      // The arrival gate (lib.js arrivalGate): the stale gate, archive bursts,
      // and the admissions held for the daily grading budget (budget.js).
      // INTAKE_STALE_LINE: not for a muted source, whose late row keeps stale_on_arrival (so Left out's Grade it still takes it).
      const gate = arrivalGate(r, gateContext(r, "coverage", first, park, { capped: fast.capped(r), lateLine: lateLine && !muted.has(r.source_key) }));
      let reason = skipOf(r, route, gate);
      // A copy the gate admitted, whose canonical is claimable, takes no budget slot.
      const d = story.decide(e, reason ? null : gate.admit);
      if (!reason && d.action === "hold") reason = "story_dup";
      const admit = reason ? null : gate.admit;
      if (reason) skipped++;
      if (admit) held++;
      if (!reason && !admit) fast.add(r);
      if (feed.excerpt) fromFeed++;
      if (d.action === "hold") holds.push(stmts.length);
      inserts.push([r.nm_rowid, stmts.length]);
      // ROUTE_NAMED: the gate's verdict (named, named_via 'title'); off, today's statement.
      const tested = on && route.named != null;
      stmts.push(db.prepare(
        `INSERT OR IGNORE INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified, ingested_at, state, skip_reason, role, affects,
           excerpt, excerpt_status, excerpt_at, excerpt_source, excerpt_fallback, admit, story_key, story_of${tested ? ", named, named_via" : ""})
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${storyOfSql("items")}${tested ? ", ?, ?" : ""})`,
      ).bind(r.nm_rowid, r.source_key, route.ticker, r.url, r.title || "(untitled)", r.published, r.category,
        r.first_seen, r.notified, now, reason ? "skipped" : "pending", reason || null, route.role, route.affects,
        feed.excerpt, feed.status, feed.at, feed.source, feed.fallback, admit, d.keys.story_key, ...storyOfArgs(d),
        ...(tested ? [route.named, route.named ? "title" : null] : [])));
      if (d.action === "swap") {
        swaps.push(stmts.length);
        stmts.push(swapStatement(db, "items", r.nm_rowid, d.canonical.nm_rowid));
      }
    }
    const n = stmts.length;
    stmts.push(setMeta(db, again ? LEFT_AT.coverage : "nm_cursor", win.hi));
    stmts.push(setMeta(db, "last_ingest_at", now));
    // ROUTE_NAMED: decide-once mode from the first on window on (never cleared, never rewritten).
    if (on) stmts.push(db.prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO NOTHING").bind(ROUTE_NAMED_SINCE, now));
    const res = await db.batch(stmts);
    noteUnrouted(trace, scannedRows, { inserts, results: res, auxStores }); // INTAKE_TRACE: pure, no D1
    const swapSet = new Set(swaps);
    inserted += res.slice(updates, n).reduce((k, r, j) => k + (swapSet.has(updates + j) ? 0 : r.meta?.changes || 0), 0);
    storyHeld += holds.reduce((k, j) => k + (res[j]?.meta?.changes || 0), 0);
    storySwapped += swaps.reduce((k, j) => k + (res[j]?.meta?.changes || 0), 0);
    parkedEarlier += res.slice(0, updates).reduce((k, r) => k + (r.meta?.changes || 0), 0);
    scanned += win.n;
    cursor = win.hi;
    if (win.n < BATCH) break;
  }
  return { cursor, scanned, inserted, skipped_on_arrival: skipped, archive_parked_after_insert: parkedEarlier, feed_excerpts: fromFeed, held,
    story_held: storyHeld, story_swapped: storySwapped, group_unknown: groupUnknown, ...(again ? { empty } : {}) };
}
