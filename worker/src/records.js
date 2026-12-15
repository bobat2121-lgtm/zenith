// Phase 0 gates: official records (registers and government documents). The
// rule lives in scripts/sync-covered.mjs isRecordSource, applied to
// news-monitor's own source definitions: aux-sources.json marks record (and
// sec) entries, and covered.json lists the covered (own-lane) record keys
// under records. Used by the arrival gate (lib.js arrivalGate), the claim
// payload, Tuning suggestions and the admin rescue (budget.js).
import COVERED from "./covered.json";
import AUX from "./aux-sources.json";
import { isSecItem } from "./lib.js";
export { RECORD_LOOKBACK_DAYS } from "./lib.js";

// The government and register hosts of scripts/sync-covered.mjs
// OFFICIAL_HOST_RE, copied here because the Worker cannot import the script.
// This is the one Worker copy (the rarity class in rarity.js reads it);
// test/rarity.test.js asserts the two stay equal.
export const OFFICIAL_HOST_RE = /(^|\.)(gov|mil)$|\.gov\.[a-z]{2}$|(^|\.)legistar\.com$|(^|\.)canada\.ca$|(^|\.)fmv\.se$/i;

const RECORDS = new Set(COVERED.records || []);
const own = (obj, key) => Object.prototype.hasOwnProperty.call(obj || {}, key);

// Source level (tuning, rescue): a covered record source (edgar_*, unusual,
// strive_sec_northland), or an auxiliary entry marked record or sec.
export const isRecordSource = (key) => {
  const k = String(key || "");
  if (k.startsWith("edgar_") || RECORDS.has(k)) return true;
  const a = own(AUX.sources, k) ? AUX.sources[k] : null;
  return a?.record === true || a?.sec === true;
};

// Item level (gates, claim payload): the source is a record source, or the
// item itself is on sec.gov.
export const isOfficialRecord = (row) => isRecordSource(row?.source_key) || isSecItem(row);

// Phase 1: an FPDS source (aux-sources.json entity "fpds"). Its undated rows
// after the first poll are held 'record_fresh' (lib.js arrivalGate). `aux` is
// for tests; production passes only the key.
export const isFpdsSource = (key, aux = AUX) => {
  const k = String(key ?? "");
  return own(aux?.sources, k) && aux.sources[k]?.entity === "fpds";
};

// Phase 2: a register source (aux-sources.json register: true, set by
// scripts/sync-covered.mjs for register adapters). Its fresh rows after the
// first poll are held 'register' (lib.js arrivalGate). `aux` is for tests;
// production passes only the key.
export const isRegisterSource = (key, aux = AUX) => {
  const k = String(key ?? "");
  return own(aux?.sources, k) && aux.sources[k]?.register === true;
};

// Phase 4 (Part B): a group-routed register source (aux-sources.json
// group_routed: true, set by scripts/sync-covered.mjs for the OIRA review and
// committee-report adapters). Each of its cards is about one topic group, a
// shared program entity, not about a ticker. `aux` is for tests.
export const isGroupRouted = (key, aux = AUX) => {
  const k = String(key ?? "");
  return own(aux?.sources, k) && aux.sources[k]?.group_routed === true;
};

// Phase 5 (wide net): a tag_affects source, keyed on the catalog flag and never
// on a key name: its covered.json counterparty entry or its aux-sources.json
// entry carries tag_affects: true (scripts/sync-covered.mjs copies it from
// news-monitor's config.tagAffects). Its rows are third-party articles routed
// by a leading ticker tag (ingest.js tagRoute, which reads the flag itself).
// The ranking below keys on isWideNetSource. `covered` and `aux` are for tests.
export const isTagAffectsSource = (key, covered = COVERED, aux = AUX) => {
  const k = String(key ?? "");
  return (own(covered?.counterparty, k) && covered.counterparty[k]?.tag_affects === true)
    || (own(aux?.sources, k) && aux.sources[k]?.tag_affects === true);
};
// The catalog's tag_affects keys, sorted.
export const tagAffectsKeys = (covered = COVERED, aux = AUX) =>
  [...new Set([...Object.keys(covered?.counterparty || {}), ...Object.keys(aux?.sources || {})])].filter((k) => isTagAffectsSource(k, covered, aux)).sort();
// Phase 5 (wide net): a drain source, keyed on the catalog flag: its
// aux-sources.json entry carries drain: true (scripts/sync-covered.mjs, by the
// collector's drain adapter, with or without a role or tag_affects).
export const isDrainSource = (key, aux = AUX) => {
  const k = String(key ?? "");
  return own(aux?.sources, k) && aux.sources[k]?.drain === true;
};
// Phase 5 (wide net): a wide-net source, tag_affects or drain. Its rows are
// third-party articles the wide net found, and they come after every other
// source: they rank below every other source as a story canonical (story.js
// rankOf), their held rows are released after every other held row and never
// take another source's release room (budget.js releaseHeld), a claim takes
// them after every other claimable row (index.js claim, auxiliary.js
// auxClaim), the daily orphan pass and the admin rescue never let one hold
// another source's row (budget.js storyOrphans, rescueSkipped), and the read
// views give them room of their own, never another source's (company.js,
// portal-nextup.js, rarity.js, near-miss.js, brief.js) and never let one
// carry another source's duplicate (dup-fold.js target_wide).
export const isWideNetSource = (key, covered = COVERED, aux = AUX) => {
  return isTagAffectsSource(key, covered, aux) || isDrainSource(key, aux);
};
// The catalog's wide-net keys, sorted.
export const wideNetKeys = (covered = COVERED, aux = AUX) =>
  [...new Set([...Object.keys(covered?.counterparty || {}), ...Object.keys(aux?.sources || {})])].filter((k) => isWideNetSource(k, covered, aux)).sort();
// The keys as an SQL literal list, "('a', 'b')", or null for none. The keys
// come from the bundled catalog and are written as quoted literals (a quote
// doubled), so no bound parameter is added to the statement that uses it.
export const wideNetListSql = (keys = wideNetKeys()) =>
  (keys.length ? `(${keys.map((k) => `'${String(k).replaceAll("'", "''")}'`).join(", ")})` : null);
// The covered lane's counterparty keys that are official records
// (isRecordSource) and not wide-net, sorted: on Latest (dup-fold.js tier) a
// record ranks with the company's own lane as a story's card.
export const recordCounterpartyKeys = (covered = COVERED) =>
  Object.keys(covered?.counterparty || {}).filter((k) => isRecordSource(k) && !isWideNetSource(k, covered)).sort();
// A named funding-program source (covered.json counterparty coverage_program,
// from the source-level coverageProgram, scripts/sync-covered.mjs): its rows
// go to Coverage for every covered name in its affects, even when they name
// none (program-news.js says where that is applied).
export const isCoverageProgram = (key, covered = COVERED) => covered?.counterparty?.[key]?.coverage_program === true;
// The catalog's coverage_program keys, sorted.
export const coverageProgramKeys = (covered = COVERED) =>
  Object.keys(covered?.counterparty || {}).filter((k) => isCoverageProgram(k, covered)).sort();
// " AND <col> NOT IN (<keys>)", or "" with no wide-net key (the statement is
// then today's text): a read that leaves the wide-net rows out.
export const notWideNetSql = (col = "source_key", keys = wideNetKeys()) => {
  const list = wideNetListSql(keys);
  return list ? ` AND ${col} NOT IN ${list}` : "";
};
// A SQL sort key over column `col`: 1 for a wide-net row, 0 for any other;
// null when the catalog has no wide-net key.
export const tagLastSql = (col = "source_key", keys = wideNetKeys()) => {
  const list = wideNetListSql(keys);
  return list ? `(${col} IN ${list})` : null;
};
// Whether a probe statement (SELECT 1 ... LIMIT 1) finds a row. null sql (no
// wide-net key in the catalog) runs nothing; an error reads as no row (the
// claim keeps today's text). Pure apart from the one D1 read.
let probeWarned = false;
export async function tagLastProbe(db, sql, binds = []) {
  if (!sql) return false;
  try {
    return Boolean(await db.prepare(sql).bind(...binds).first());
  } catch (e) {
    if (!probeWarned) { probeWarned = true; console.warn("tag-last probe unavailable", String(e?.message || e).slice(0, 200)); }
    return false;
  }
}

// The aux-sources.json register_groups entry ({ entity, name, affects, from })
// named by a card URL's trailing "g=<entity>" fragment (news-monitor puts it
// after "#", "&" or "-": "#baseline-g=<entity>", "#p3-g=<entity>"), else null:
// no fragment, or a group this catalog does not know. affects: the covered
// tickers the group feeds, in its mirror channel's order. `aux` is for tests.
const GROUP_FRAGMENT = /[#&-]g=([a-z][a-z0-9_]{2,63})$/;
export const groupAffects = (url, aux = AUX) => {
  const m = GROUP_FRAGMENT.exec(String(url ?? ""));
  if (!m || !own(aux?.register_groups, m[1])) return null;
  const g = aux.register_groups[m[1]];
  return { entity: m[1], name: g?.name ?? null, affects: Array.isArray(g?.affects) ? [...g.affects] : [], from: g?.from ?? null };
};
