// Phase 2: the rarity class of a graded row, computed at read time from its
// source key and URL. It answers "is this a rare find?" (a register record or
// an outlet's own reporting) and never feeds the score, the band, the claim
// payload or normalizeGrade: the grader never sees it. Nothing is stored.
//
//   register  an official record: an aux record entry, or a government or
//             register host (records.js OFFICIAL_HOST_RE)
//   original  a named outlet's own reporting, reached through a filter feed
//   issuer    the company's own words: SEC filings, a covered company's own
//             lane, an outside company's own channel
//   wire      a wire or syndication copy (WIRE_HOSTS)
//
// rareData reads the Rare finds rows (the /p/rare page, phase 3); rareRoute is
// GET /v1/rare over it.
import COVERED from "./covered.json";
import AUX from "./aux-sources.json";
import { OFFICIAL_HOST_RE, isWideNetSource, notWideNetSql, wideNetListSql } from "./records.js";
import { mediaKeys } from "./source-lists.js";
import { json, nowIso, universeSql, auxBandShownSql, ownNewsSql, movedOffSql } from "./lib.js";

// The covered peers whose peer entry reads through to ticker (relations.js), [] for none.
export const peersReadingTo = (rel, ticker) => (typeof rel?.coveredPeersReadingTo === "function" ? rel.coveredPeersReadingTo(ticker) : []);

export const RARITY = ["register", "original", "issuer", "wire"];

// Newswires, syndication portals and market-data sites that re-serve other
// people's text. A URL host matches when it is one of these or a subdomain.
export const WIRE_HOSTS = [
  "prnewswire.com", "globenewswire.com", "businesswire.com", "accessnewswire.com", "accesswire.com",
  "newsfilecorp.com", "newmediawire.com", "einpresswire.com", "stocktitan.net", "nasdaq.com",
  "finance.yahoo.com", "yahoo.com", "msn.com", "marketscreener.com", "seekingalpha.com", "fool.com",
  "markets.businessinsider.com", "ad-hoc-news.de", "investing.com", "tipranks.com", "benzinga.com",
  "marketbeat.com", "247wallst.com", "zacks.com", "simplywall.st", "theglobeandmail.com",
  "streetinsider.com", "morningstar.com", "tradingview.com", "gurufocus.com", "aol.com",
  "finanznachrichten.de",
];

const own = (obj, key) => Object.prototype.hasOwnProperty.call(obj || {}, key);
const SEC_HOST = /(^|\.)sec\.gov$/;

export function hostOf(url) {
  try { return new URL(String(url ?? "")).hostname.toLowerCase().replace(/\.$/, ""); } catch { return ""; }
}

export const isWireHost = (host) => !!host && WIRE_HOSTS.some((w) => host === w || host.endsWith("." + w));

// row: an items or aux_items row ({ source_key, url }). covered and aux are
// covered.json and aux-sources.json (injected in tests). The first rule that
// matches wins. The record test is done here from the injected maps, with the
// logic of records.js isRecordSource.
// Phase 5 (wide net): a wide-net row (records.js isWideNetSource: third-party
// articles a drain found about many names) has no class: it is not a rare find.
export function rarityClass(row, { covered = COVERED, aux = AUX } = {}) {
  const key = String(row?.source_key ?? "").trim();
  if (isWideNetSource(key, covered, aux)) return null;
  const host = hostOf(row?.url);
  const a = own(aux?.sources, key) ? aux.sources[key] : null;
  // 1. Filings are the filer's own disclosure (a policy choice: never register).
  if (key.startsWith("edgar_") || (covered?.records || []).includes(key) || a?.sec === true || SEC_HOST.test(host)) return "issuer";
  // 2. A covered company's own lane.
  if (own(covered?.sources, key)) return "issuer";
  // 3. An official record.
  if (a?.record === true || (host && OFFICIAL_HOST_RE.test(host))) return "register";
  // 4. A wire or syndication copy.
  if (isWireHost(host)) return "wire";
  // 5. Runtime keys in neither map, by the aux-route.js prefixes: ia_media_* is
  // industry media; managed_* and every other ia_<x> are that company's own
  // channel. Any other unknown key (a name dropped from coverage) has no class.
  if (!a && !own(covered?.counterparty, key)) {
    if (/^ia_media_./.test(key)) return "original";
    if (/^(managed|ia)_/.test(key)) return "issuer";
    return null;
  }
  // 6. An outside company's own channel (an aux entry that is not a filter
  // built for a covered company, nor a news site).
  if (a && !a.coverage_subject && a.status !== "media") return "issuer";
  // 7. A coverage-subject or counterparty filter feed whose URL is a named outlet.
  return "original";
}

export const RARE = ["register", "original"];
const RARE_TOP = 50;
const SCAN = 200;
const DAY_MS = 86_400_000;

// A query parameter as an integer in [lo, hi]; missing or not a number gives def.
export function bounded(q, name, def, lo, hi) {
  const raw = q.get(name);
  const n = raw === null || raw === "" ? NaN : Math.trunc(Number(raw));
  return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : def;
}

// A ticker for /v1/rare and the Rare finds page: upper-cased, then it must be a
// covered ticker. Returns the ticker, null when absent, or false when unknown.
export function rareTicker(raw, tickers = COVERED.tickers) {
  if (raw === null || raw === undefined || raw === "") return null;
  const t = String(raw).trim().toUpperCase();
  return (tickers || []).includes(t) ? t : false;
}

// The Rare finds rows. The latest grade of each row at or above the floor,
// highest score first: coverage rows graded in [since, until) (in the
// universe, not muted), aux rows first seen in [since, until) and graded (not
// muted, shown on the aux feed). Then the rarity class keeps register and
// original rows, the top 50 of each pipeline. Rarity only filters; the order
// is the score's. muted: tuning.js MUTED_SQL (the portal passes vctx.muted).
// ticker (one of tickers, by default the covered list; checked here before any
// statement): coverage rows graded for it, aux rows whose affects or
// reads_through names it. It is bound, never spliced, and filters in SQL before
// the scan limit, so other tickers' higher scores cannot cut its rows.
// Coverage still joins only the primary grade, so a cross-ticker (#T) grade is
// never a Rare find for T.
// Phase 5 (wide net): both scans leave the wide-net rows out (they have no
// class), so the 200 rows scanned are the ones they were before the wide net.
// peers (with ticker): the covered peers whose peer entry reads through to it
// (relations.js coveredPeersReadingTo). Their own rows (primary grade for their
// own ticker, not a rival, program or outlet row: relations.js readThrough) are
// Rare finds for the ticker too, as their aux rows were through reads_through
// before those companies were covered. Bound as one JSON list; none, the text is
// as before.
// until: an exclusive upper bound (a custom date range), or null for now.
export async function rareData(env, { since, until = null, floor, ticker = null, tickers = COVERED.tickers, muted, universe = universeSql(tickers), peers = [], now = Date.now() } = {}) {
  if (ticker !== null && rareTicker(ticker, tickers) !== ticker) throw new RangeError("rareData: unknown ticker");
  const notMuted = (a) => (muted ? `AND ${a}.source_key NOT IN ${muted}` : "");
  const covBinds = [since, floor];
  let covExtra = "";
  if (until) { covExtra += " AND g.graded_at < ?"; covBinds.push(until); }
  const peerList = ticker && Array.isArray(peers) ? peers.filter((p) => p !== ticker && (tickers || []).includes(p)) : [];
  if (ticker && peerList.length) {
    covExtra += ` AND (g.ticker = ? OR (g.ticker IN (SELECT value FROM json_each(?)) AND g.ticker = i.ticker AND ${ownNewsSql("i")}))`;
    covBinds.push(ticker, JSON.stringify(peerList));
  } else if (ticker) { covExtra += " AND g.ticker = ?"; covBinds.push(ticker); }
  const coverage = (await env.DB.prepare(
    `SELECT i.id AS item_id, COALESCE(g.ticker, i.ticker) AS ticker, i.source_key, i.url, i.title, i.headline, i.headline_tag,
        i.nm_first_seen AS first_seen, g.id AS grade_id, g.score, g.band, g.graded_at
       FROM grades g JOIN items i ON i.id = g.item_id AND i.grade_id = g.id
      WHERE g.graded_at >= ? AND g.score >= ?${covExtra} AND COALESCE(g.ticker, i.ticker) IN ${universe} AND NOT ${movedOffSql("i")} ${notMuted("i")}${notWideNetSql("i.source_key")}
      ORDER BY g.score DESC, i.id DESC LIMIT ${SCAN}`,
  ).bind(...covBinds).all()).results || [];
  const auxBinds = [since, floor];
  let auxExtra = "";
  if (until) { auxExtra += " AND a.nm_first_seen < ?"; auxBinds.push(until); }
  if (ticker) {
    // An outlet's rows are stored with every covered company in affects (source-lists.js): only what the grade reads
    // through to counts for them. With no outlet in the catalog the text is as before.
    const outlets = wideNetListSql(mediaKeys());
    auxExtra += ` AND ((',' || COALESCE(a.affects, '') || ',') LIKE '%,' || ? || ',%'${outlets ? ` AND a.source_key NOT IN ${outlets}` : ""}
        OR EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(g.reads_through) THEN g.reads_through END) r WHERE json_extract(r.value, '$.ticker') = ?))`;
    auxBinds.push(ticker, ticker);
  }
  const aux = (await env.DB.prepare(
    `SELECT a.id AS item_id, COALESCE(g.entity, a.entity_name) AS entity, a.entity_key, a.source_key, a.url, a.title, a.headline, a.headline_tag,
        a.nm_first_seen AS first_seen, g.id AS grade_id, g.score, g.band, g.graded_at, g.reads_through, a.affects
       FROM aux_items a JOIN aux_grades g ON g.id = a.grade_id
      WHERE a.state = 'graded' AND a.nm_first_seen >= ? AND g.score >= ?${auxExtra} ${notMuted("a")} AND ${auxBandShownSql("a", "g.band")}${notWideNetSql("a.source_key")}
      ORDER BY g.score DESC, a.id DESC LIMIT ${SCAN}`,
  ).bind(...auxBinds).all()).results || [];
  const keep = (rows) => rows.map((r) => ({ ...r, rarity: rarityClass(r) })).filter((r) => RARE.includes(r.rarity)).slice(0, RARE_TOP);
  return { coverage: keep(coverage), aux: keep(aux), floor, as_of: nowIso(now) };
}

// GET /v1/rare?days=14&floor=60&ticker=T (days 1-30, floor 40-100; ticker a
// covered ticker, else 400 with no statement run). The fields of rareData plus
// days; as_of is when the rows were read.
// rel: a loadRelations() object (tests); else the bundle's, loaded on first use with a ticker
// (views.js imports this file and stays free of relations.js).
export async function rareRoute(env, url, { muted, universe = universeSql(COVERED.tickers), now = Date.now(), rel = null } = {}) {
  const q = url.searchParams;
  const ticker = rareTicker(q.get("ticker"));
  if (ticker === false) return json({ error: "unknown ticker" }, 400);
  const days = bounded(q, "days", 14, 1, 30);
  const floor = bounded(q, "floor", 60, 40, 100);
  const since = nowIso(now - days * DAY_MS);
  const peers = ticker ? peersReadingTo(rel ?? await (await import("./relations.js")).loadRelations(), ticker) : [];
  const { coverage, aux, as_of } = await rareData(env, { since, floor, ticker, muted, universe, peers, now });
  return json({ coverage, aux, floor, days, as_of });
}
