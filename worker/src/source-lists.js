// Sources that a private copy added by itself (table added_sources), read as if its build listed them.
//
// The build's two lists, covered.json (counterparty) and aux-sources.json (sources), are objects that every reader
// shares, so an entry written into them is seen by all of them. loadAdded writes two entries per added source:
//   Coverage   role "media", affects every covered company of this build: an article that names one goes to Coverage;
//   Auxiliary  the publisher, the company or the agency it belongs to, for everything else. Never coverage_subject and
//              never affects, which would make the source a channel of every covered company.
// A key that the build lists itself keeps the build's entries. Paused and stopped sources are read too: their stored
// articles still need a name.
//
// What a reader copies out of the lists when it loads is made again when listVersion changes: onList(make).
//
// On the main Zenith (no copy id) loadAdded returns at once: no statement, and the lists are the build's. In a copy it
// reads whatever any switch says, so a switched-off feature never loses the articles of a source that is still read.
// A read that fails throws. The pull or ingest it belongs to is then left out for that minute and its position stays, so
// no article is passed over. Only page requests may use a list up to LIST_MAX_AGE_MS old, and only one of the database they
// have now: Cloudflare may keep an isolate when only the bindings change, and the names are then another database's.
import COVERED from "./covered.json";
import AUX from "./aux-sources.json";
import { BUILD_COPY_ID } from "./copy-id.generated.js";
import { isWideNetSource, wideNetKeys } from "./records.js";
import { termsOf } from "./terms.js";

export const LIST_MAX_AGE_MS = 60_000;
// Where a version that does not know the added sources began, when one ran in between (rollback.mjs and publish.mjs write
// them). Both ingests go once more through the added sources' rows from there on, and delete them at the end.
export const LEFT_AT = Object.freeze({ coverage: "added_left_nm", aux: "added_left_aux_nm" });

export const STOP_KEY = "source_stopped:"; // meta, and the source's key: the analyst stopped this added source

export const ADDED_SQL = Object.freeze({
  sources: "SELECT source_key, name, adapter, lane, entity, status_label, official FROM added_sources",
  holders: "SELECT source_key, request_id FROM source_holders WHERE released_at IS NULL",
  words: "SELECT source_key, word, request_id FROM ask_words WHERE removed_at IS NULL",
  left: `SELECT key, value FROM meta WHERE key IN ('${LEFT_AT.coverage}', '${LEFT_AT.aux}')`,
});

const own = (obj, key) => Object.prototype.hasOwnProperty.call(obj || {}, key);
const isCopy = (env) => Boolean(String(env?.COPY_ID ?? "").trim() || BUILD_COPY_ID);

let version = 0;            // goes up when an entry was added, changed or taken away
let every = new Set();      // the key of every added source, also of one the build has listed since
let added = new Map();      // source_key -> its row as text, for the entries written here
let wordTests = new Map();  // source_key -> a test of a row, for a source whose every holder has words
let started = 0, applied = 0, readAt = 0, readFrom = null, left = null;

export const listVersion = () => version;
// A value made from the lists, made again when they have changed.
export function onList(make) {
  let at = -1, value;
  return () => {
    if (at !== version) { value = make(); at = version; }
    return value;
  };
}

// Whether a source is an outlet: its rows are stored with every covered company in affects, so affects says nothing
// about what an article of it is about.
export const isMediaSource = (key, covered = COVERED) => own(covered?.counterparty, key) && covered.counterparty[key]?.role === "media";
export const mediaKeys = (covered = COVERED) => Object.keys(covered?.counterparty || {}).filter((k) => isMediaSource(k, covered)).sort();
export const isAdded = (key) => every.has(key);
export const isBuildListed = (key) => !added.has(key) && listed(key);
// For the batch that lets a source of the build's list be followed again (tuning.js postSourcePrefs): when the copy had added it before
// and it was stopped, it is live again. Else the next publish would take it for stopped and mute it again (scripts/copy/added.mjs
// muteListed). No statement for any other source, so none on the main Zenith.
export const followedAgain = (db, key, at) => (!isAdded(key) || !isBuildListed(key) ? [] : [
  db.prepare("UPDATE added_sources SET state = 'live', live_at = ?2, stopped_at = NULL WHERE source_key = ?1 AND state = 'stopped'").bind(key, at),
  db.prepare("DELETE FROM meta WHERE key = ?1").bind(`${STOP_KEY}${key}`),
]);
const isAddedOutlet = (key) => added.has(key) && AUX.sources[key]?.status === "media";
// Claimed after every other waiting row: the wide-net sources, and the news sites that were added.
export const claimLastKeys = () => [...wideNetKeys(), ...[...added.keys()].filter(isAddedOutlet).sort()];
export const isClaimLast = (key) => isWideNetSource(key) || isAddedOutlet(key);

// Whether a row misses the words asked for: every live holder of its source has live words, and none of them is in the
// row's title or text. That alone never leaves a row out: auxiliary.js leftByWords. row: { source_key, title, body }.
export const missesWords = (row) => {
  const test = wordTests.get(row?.source_key);
  return test ? !test(row) : false;
};

export const auxEntry = (r) => ({ entity: r.entity, name: r.name, status: r.status_label, lane: r.lane,
  ...(r.adapter === "edgar" ? { sec: true } : {}), ...(Number(r.official) === 1 ? { record: true } : {}) });
export const coverageEntry = () => ({ role: "media", affects: [...(COVERED.tickers || [])] });

const listed = (key) => own(COVERED.sources, key) || own(COVERED.counterparty, key) || own(AUX.sources, key);
function writeEntries(rows) {
  every = new Set(rows.map((r) => r.source_key));
  const next = new Map();
  let changed = false;
  for (const r of rows) {
    const key = r.source_key;
    if (!added.has(key) && listed(key)) continue; // the build's own
    const text = JSON.stringify([r.name, r.adapter, r.lane, r.entity, r.status_label, r.official]);
    next.set(key, text);
    if (added.get(key) === text) continue;
    COVERED.counterparty[key] = coverageEntry();
    AUX.sources[key] = auxEntry(r);
    changed = true;
  }
  for (const key of added.keys()) {
    if (next.has(key)) continue;
    delete COVERED.counterparty[key];
    delete AUX.sources[key];
    changed = true;
  }
  added = next;
  if (changed) version++;
}

function testsOf(holders, words) {
  const by = new Map();
  for (const h of holders) {
    if (!by.has(h.source_key)) by.set(h.source_key, new Map());
    by.get(h.source_key).set(Number(h.request_id), []);
  }
  for (const w of words) by.get(w.source_key)?.get(Number(w.request_id))?.push(w.word);
  const out = new Map();
  for (const [key, lists] of by) {
    if ([...lists.values()].some((l) => !l.length)) continue;
    const test = termsOf(JSON.stringify([...lists.values()].flat()));
    if (test) out.set(key, test);
  }
  return out;
}

// Reads the added sources and writes their entries. -> null on the main Zenith; else { left }, the two positions of
// LEFT_AT (numbers, or null). Throws when a read fails.
export async function loadAdded(env, { maxAgeMs = 0, now = Date.now() } = {}) {
  if (!isCopy(env)) return null;
  if (maxAgeMs > 0 && applied > 0 && readFrom === env.DB && now - readAt < maxAgeMs) return { left };
  const turn = ++started;
  const res = await env.DB.batch(["sources", "holders", "words", "left"].map((k) => env.DB.prepare(ADDED_SQL[k])));
  const [sources, holders, words, at] = res.map((r) => r?.results || []);
  // Two reads at once: one that started earlier never undoes what a later one wrote.
  if (turn > applied) {
    applied = turn;
    readAt = now;
    readFrom = env.DB;
    writeEntries(sources);
    wordTests = testsOf(holders, words);
    const of = (key) => { const v = at.find((r) => r.key === key)?.value; return v == null || !Number.isFinite(Number(v)) ? null : Number(v); };
    left = { coverage: of(LEFT_AT.coverage), aux: of(LEFT_AT.aux) };
  }
  return { left };
}
// For a request: an older list is good enough, and a read that fails leaves the lists as they are.
export async function loadAddedForPage(env) {
  try { await loadAdded(env, { maxAgeMs: LIST_MAX_AGE_MS }); }
  catch (e) { console.warn("added sources unavailable", e?.name || "Error"); }
}

// Tests only: the lists as the build has them.
export function forgetAdded() {
  writeEntries([]);
  wordTests = new Map();
  started = applied = readAt = 0;
  readFrom = left = null;
}
