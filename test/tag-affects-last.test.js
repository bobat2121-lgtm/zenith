// Phase 5 (wide net), before the switch: rows of wide-net sources (records.js
// isWideNetSource: the catalog flags tag_affects and drain, never a key name) come
// after every other source.
//   WN-A  story dedup: rank -1 (story.js rankOf), so a wide-net copy never holds
//         another source's row; the orphan pass promotes another source's copy first
//   WN-B  the cron release (budget.js releaseHeld): their held rows go after every
//         other held row, and claimable ones never take another source's room
//   WN-C  the claims (index.js claim, auxiliary.js auxClaim): their claimable rows
//         come last, and a queue with no claimable tag_affects row is claimed with
//         today's exact statements and answer bytes
// Synthetic rows (example.com, syn_* sources); catalog keys and covered tickers are
// picked from the bundled catalog by property at run time. "Today" is the same
// source tree with isWideNetSource patched to false (no wide-net key, so no
// probe and every statement is the pre-change text), loaded from a temp copy.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { hookJsonImports, zenithDb, newsDb, TOKENS } from "./helpers/worker-env.js";

hookJsonImports();
const { default: worker } = await import("../worker/src/index.js");
const { ingest, coverageOwner, routeRow } = await import("../worker/src/ingest.js");
const { ingestAux } = await import("../worker/src/auxiliary.js");
const { releaseHeld, storyOrphans, rescueSkipped } = await import("../worker/src/budget.js");
const { rankOf, decideCopy, storyKeys } = await import("../worker/src/story.js");
const { isTagAffectsSource, tagAffectsKeys, tagLastSql, isOfficialRecord, isRecordSource, isRegisterSource, isFpdsSource, isDrainSource, isWideNetSource, wideNetKeys,
  wideNetListSql, notWideNetSql } = await import("../worker/src/records.js");
const { isSecItem } = await import("../worker/src/lib.js");
const { auxRoute } = await import("../worker/src/aux-route.js");
const R = await import("../worker/src/rubric.generated.js");
const { default: COVERED } = await import("../worker/src/covered.json", { with: { type: "json" } });
const { default: AUX } = await import("../worker/src/aux-sources.json", { with: { type: "json" } });

// --- "Today": the same tree with the flags ignored -----------------------------------------------------
const SRC = new URL("../worker/src/", import.meta.url);
const FLAG_OFF = ["export const isWideNetSource = (key, covered = COVERED, aux = AUX) => {", "export const isWideNetSource = (key, covered = COVERED, aux = AUX) => {\n  return false;"];
async function loadToday() {
  const dir = mkdtempSync(join(tmpdir(), "zenith-tagoff-"));
  let patched = false;
  for (const f of readdirSync(SRC).filter((f) => f.endsWith(".js"))) {
    let code = readFileSync(new URL(f, SRC), "utf8").replace(/from\s+"\.\/([^"]+\.json)"/g, (m, rel) => `from "${new URL(rel, SRC).href}" with { type: "json" }`);
    if (f === "records.js") { assert.ok(code.includes(FLAG_OFF[0])); code = code.replace(FLAG_OFF[0], FLAG_OFF[1]); patched = true; }
    writeFileSync(join(dir, f), code);
  }
  assert.ok(patched);
  const at = async (f) => import(pathToFileURL(join(dir, f)).href);
  return { worker: (await at("index.js")).default, budget: await at("budget.js"), records: await at("records.js"), story: await at("story.js"), aux: await at("auxiliary.js") };
}
const TODAY = await loadToday();

// --- Catalog picks (by property, sorted, first match) ------------------------------------------------------
const CP = COVERED.counterparty || {};
const keys = (o) => Object.keys(o || {}).sort();
const own = (o, k) => Object.prototype.hasOwnProperty.call(o || {}, k);
const routes = (k) => (CP[k]?.affects || []).some((t) => R.MATCH[t]);
const special = (k) => isRecordSource(k) || isRegisterSource(k) || isFpdsSource(k) || k.startsWith("legistar_") || k.startsWith("edgar_");
const TAG = wideNetKeys();
const TAGCOV = keys(CP).find((k) => CP[k].tag_affects === true && CP[k].role !== "rival" && routes(k));
const TAGRIV = keys(CP).find((k) => CP[k].tag_affects === true && CP[k].role === "rival" && auxRoute(k) != null);
const PARTNER = keys(CP).find((k) => ["relationship", "customer"].includes(CP[k].role) && !CP[k].tag_affects && !CP[k].group_routed && routes(k) && !special(k) && !own(COVERED.sources, k));
const AUXSRC = keys(AUX.sources).find((k) => !own(CP, k) && !own(COVERED.sources, k) && auxRoute(k) != null && !AUX.sources[k].coverage_subject
  && !AUX.sources[k].group_routed && !AUX.sources[k].tag_affects && !special(k) && !AUX.sources[k].register);
const T = COVERED.tickers.find((t) => R.MATCH[t] && (CP[TAGCOV]?.affects || []).includes(t));
// A drain-flagged plain program source: drain, no tag_affects, no counterparty entry (the wide net's industry drain).
const DRAIN = keys(AUX.sources).find((k) => AUX.sources[k].drain === true && !isTagAffectsSource(k) && !own(CP, k) && auxRoute(k) != null);

test("WN-0 the picks exist: the bundled catalog has wide-net keys on both pipelines, a drain-only one included", () => {
  assert.ok(TAG.length >= 1, "a wide-net key");
  for (const k of [TAGCOV, TAGRIV, PARTNER, AUXSRC, T, DRAIN]) assert.ok(k, "pick");
  for (const k of TAG) assert.ok(CP[k]?.tag_affects === true || AUX.sources[k]?.tag_affects === true || AUX.sources[k]?.drain === true, k);
  for (const k of tagAffectsKeys()) assert.ok(TAG.includes(k), `${k}: every tag_affects key is a wide-net key`);
  assert.ok(!tagAffectsKeys().includes(DRAIN) && TAG.includes(DRAIN), "the drain-only key is wide-net by its drain flag alone");
});

// --- WN-A: story dedup ----------------------------------------------------------------------------------------
const SEC_URL = "https://www.sec.gov/Archives/edgar/data/1/000123456726000123/a.htm";
test("WN-A1 rankOf: every wide-net key (tag_affects or drain) is -1 on any URL; every other catalog key keeps today's rank (and today's module agrees)", () => {
  const before = (row) => {
    const sec = isSecItem(row);
    if (own(COVERED.sources, String(row.source_key)) && !sec) return 3;
    if (sec) return 2;
    return isOfficialRecord(row) ? 1 : 0;
  };
  const all = [...new Set([...keys(COVERED.sources), ...keys(CP), ...keys(AUX.sources), "syn_media", "edgar_syn"])];
  for (const key of all) {
    for (const url of ["https://news.example.com/a/1", SEC_URL, "https://www.example.gov/x"]) {
      const row = { source_key: key, url };
      assert.equal(rankOf(row), TAG.includes(key) ? -1 : before(row), `${key} ${url}`);
      assert.equal(TODAY.story.rankOf(row), before(row), `today: ${key} ${url}`);
    }
  }
});

test("WN-A2 the flag, not the key: isTagAffectsSource, tagAffectsKeys and tagLastSql on synthetic catalogs", () => {
  const cov = { counterparty: { syn_drain: { role: "relationship", affects: ["TST"], tag_affects: true }, syn_plain: { role: "relationship", affects: ["TST"] },
    widenet_lookalike: { role: "rival", affects: ["TS2"] } } };
  const aux = { sources: { syn_aux_drain: { entity: "syn_aux_drain", tag_affects: true }, syn_plain: { entity: "syn_plain" }, syn_false: { entity: "x", tag_affects: "true" } } };
  assert.equal(isTagAffectsSource("syn_drain", cov, aux), true);
  assert.equal(isTagAffectsSource("syn_aux_drain", cov, aux), true);
  for (const k of ["syn_plain", "widenet_lookalike", "syn_false", "constructor", "__proto__", "", null, undefined]) assert.equal(isTagAffectsSource(k, cov, aux), false, String(k));
  assert.deepEqual(tagAffectsKeys(cov, aux), ["syn_aux_drain", "syn_drain"]);
  assert.equal(tagLastSql("i.source_key", ["syn_a", "syn_b'c"]), "(i.source_key IN ('syn_a', 'syn_b''c'))");
  assert.equal(tagLastSql("source_key", []), null);
  assert.equal(TODAY.records.tagLastSql("source_key"), null, "today's tree has no tag_affects key");
  // drain (the wide net's drain adapter, scripts/sync-covered.mjs): a wide-net source with or without tag_affects.
  const aux2 = { sources: { ...aux.sources, syn_drain_only: { entity: "syn_drain_only", drain: true }, syn_drain_str: { entity: "x", drain: "true" } } };
  assert.equal(isDrainSource("syn_drain_only", aux2), true);
  assert.equal(isDrainSource("syn_drain_str", aux2), false, "only a literal true");
  assert.equal(isDrainSource("syn_drain", aux2), false, "drain is read from the aux entry");
  for (const k of ["syn_drain", "syn_aux_drain", "syn_drain_only"]) assert.equal(isWideNetSource(k, cov, aux2), true, k);
  for (const k of ["syn_plain", "widenet_lookalike", "syn_false", "syn_drain_str", "constructor", "", null]) assert.equal(isWideNetSource(k, cov, aux2), false, String(k));
  assert.deepEqual(wideNetKeys(cov, aux2), ["syn_aux_drain", "syn_drain", "syn_drain_only"]);
  assert.equal(wideNetListSql(["syn_a", "syn_b'c"]), "('syn_a', 'syn_b''c')");
  assert.equal(wideNetListSql([]), null);
  assert.equal(notWideNetSql("i.source_key", ["syn_a"]), " AND i.source_key NOT IN ('syn_a')");
  assert.equal(notWideNetSql("i.source_key", []), "", "no key: the statement keeps today's text");
  assert.equal(TODAY.records.notWideNetSql("i.source_key"), "", "today's tree has no wide-net key");
  assert.ok(isDrainSource(DRAIN) && isWideNetSource(DRAIN) && !isTagAffectsSource(DRAIN));
});

test("WN-A3 decideCopy with the ranks: a wide-net candidate never holds another row; a wide-net row is held by any earlier claimable copy; swaps", () => {
  const seen = (h) => new Date(Date.parse("2026-11-20T12:00:00Z") + h * 3_600_000).toISOString();
  const cand = (id, rank, h, over = {}) => ({ id, nm_rowid: id, nm_first_seen: seen(h), rank, has_text: false, held: false, ...over });
  const row = (rank, admit = null) => ({ nm_rowid: 99, first_seen: seen(10), rank, has_text: false, admit });
  for (const r of [0, 1, 2, 3]) {
    assert.equal(decideCopy(row(r), [cand(1, -1, 1)]).action, "none", `rank ${r} after a wide-net copy`);
    assert.deepEqual(decideCopy(row(-1), [cand(2, r, 1)]), { action: "hold", canonical: cand(2, r, 1) }, `wide-net after rank ${r}`);
    assert.equal(decideCopy(row(r), [cand(3, -1, 1, { held: true })]).action, "swap", `a fresh rank ${r} row takes over a held wide-net copy`);
    assert.equal(decideCopy(row(-1), [cand(4, r, 1, { held: true })]).action, "none", `a fresh wide-net row never takes over a held rank ${r} row`);
  }
  assert.equal(decideCopy(row(-1), [cand(5, -1, 1)]).action, "hold", "a later wide-net copy is held behind an earlier one");
  assert.equal(decideCopy(row(-1), [cand(6, -1, 1), cand(7, 0, 2)]).canonical.id, 6, "the earliest copy it does not outrank");
});

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const ago = (ms) => new Date(Date.now() - ms).toISOString();
const plain = (r) => (r ? { ...r } : r);
function ingestEnv(extra = {}) {
  const env = { DB: zenithDb(), NEWS: newsDb(), ...TOKENS, ...extra };
  env.DB.db.prepare("INSERT INTO meta (key, value) VALUES ('nm_cursor', '0'), ('aux_nm_cursor', '0'), ('aux_cs_cursor', 'done'), ('aux_rv_cursor', 'done')").run();
  return env;
}
let seq = 0;
function nm(env, { source_key, first_seen, title, url }) {
  seq++;
  const r = env.NEWS.db.prepare("INSERT INTO items (source_key, url, title, published, category, first_seen, notified) VALUES (?, ?, ?, ?, NULL, ?, 1)")
    .run(source_key, url ?? `https://news.example.com/${source_key}/${seq}`, title, first_seen, first_seen);
  return Number(r.lastInsertRowid);
}
// An earlier poll 40 days back, so the rows below are not a first poll (seed_fresh).
const earlierPoll = (env, ...ks) => { for (const k of ks) nm(env, { source_key: k, first_seen: ago(40 * DAY), title: `Earlier synthetic poll row of the source ${seq}` }); };
const covRow = (env, n) => plain(env.DB.rows("SELECT id, source_key, ticker, state, skip_reason, admit, story_key, story_of FROM items WHERE nm_rowid = ?", n)[0]);
const auxRow = (env, n) => plain(env.DB.rows("SELECT id, source_key, entity_key, state, skip_reason, admit, story_key, url_key, story_of FROM aux_items WHERE nm_rowid = ?", n)[0]);

const STORY = "Synthetic partner ships a quiet test fleet order";
test("WN-A4 Coverage, both arrival orders: a wide-net exact-title copy never holds a partner's later release; a later wide-net copy is held", async () => {
  const pRoute = routeRow({ source_key: PARTNER, title: STORY, url: "https://news.example.com/p" });
  const wide = (tk) => `[${tk}] ${STORY}`;
  assert.ok(pRoute?.ticker && !pRoute.skip, "the partner's row routes to a ticker");
  const tk = pRoute.ticker;
  assert.ok((CP[TAGCOV].affects || []).includes(tk), "the drain affects that ticker");
  assert.equal(routeRow({ source_key: TAGCOV, title: wide(tk), url: "https://news.example.com/w" }).ticker, tk, "the tag routes the drain row to it");

  // Wide net first, then the partner's own release, then a second wide-net copy.
  const env = ingestEnv();
  earlierPoll(env, PARTNER, TAGCOV);
  const w = nm(env, { source_key: TAGCOV, first_seen: ago(2 * DAY), title: wide(tk) });
  await ingest(env);
  const p = nm(env, { source_key: PARTNER, first_seen: ago(DAY), title: STORY });
  const r = await ingest(env);
  assert.equal(r.story_held, 0);
  assert.equal(covRow(env, p).story_key, covRow(env, w).story_key, "the two share the exact title key");
  assert.deepEqual([covRow(env, p).state, covRow(env, p).skip_reason, covRow(env, p).story_of], ["pending", null, null], "the partner's release is never held by the wide-net copy");
  assert.equal(covRow(env, w).state, "pending", "the wide-net row stays as it was");
  const w2 = nm(env, { source_key: TAGCOV, first_seen: ago(12 * HOUR), title: wide(tk) });
  await ingest(env);
  assert.deepEqual([covRow(env, w2).skip_reason, covRow(env, w2).story_of], ["story_dup", covRow(env, w).id], "a later wide-net copy is held behind the earlier wide-net copy");

  // The partner first, then the wide-net copy: held behind the partner's row.
  const env2 = ingestEnv();
  earlierPoll(env2, PARTNER, TAGCOV);
  const p2 = nm(env2, { source_key: PARTNER, first_seen: ago(2 * DAY), title: STORY });
  await ingest(env2);
  const w3 = nm(env2, { source_key: TAGCOV, first_seen: ago(DAY), title: wide(tk) });
  assert.equal((await ingest(env2)).story_held, 1);
  assert.deepEqual([covRow(env2, w3).state, covRow(env2, w3).skip_reason, covRow(env2, w3).story_of], ["skipped", "story_dup", covRow(env2, p2).id]);
  assert.equal(covRow(env2, p2).state, "pending");

  // In one ingest batch, wide net first: the partner's row is not held either.
  const env3 = ingestEnv();
  earlierPoll(env3, PARTNER, TAGCOV);
  const w4 = nm(env3, { source_key: TAGCOV, first_seen: ago(2 * HOUR), title: wide(tk) });
  const p4 = nm(env3, { source_key: PARTNER, first_seen: ago(HOUR), title: STORY });
  assert.equal((await ingest(env3)).story_held, 0);
  assert.equal(covRow(env3, p4).skip_reason, null);
  assert.equal(covRow(env3, w4).skip_reason, null);
});

test("WN-A5 Auxiliary, both arrival orders: a wide-net copy on the same URL never holds another source's later row; it is held behind an earlier one", async () => {
  const url = "https://news.example.com/shared/story-1";
  const tk = (CP[TAGRIV].affects || []).find((t) => R.MATCH[t]);
  const title = `[${tk}] Synthetic outfit opens a quiet test yard`;
  const own0 = coverageOwner({ source_key: TAGRIV, title, url });
  assert.equal(own0.owns, false, "the drain's rival row is Auxiliary's (no key account named)");
  const other = "Synthetic outfit opens a quiet test yard in a far town";

  const env = ingestEnv();
  earlierPoll(env, TAGRIV, AUXSRC);
  const w = nm(env, { source_key: TAGRIV, first_seen: ago(2 * DAY), title, url });
  await ingestAux(env);
  assert.equal(auxRow(env, w).state, "pending");
  const o = nm(env, { source_key: AUXSRC, first_seen: ago(DAY), title: other, url });
  assert.equal((await ingestAux(env)).story_held, 0);
  assert.equal(auxRow(env, o).url_key, auxRow(env, w).url_key, "the two share the URL key");
  assert.deepEqual([auxRow(env, o).state, auxRow(env, o).skip_reason, auxRow(env, o).story_of], ["pending", null, null]);
  const w2 = nm(env, { source_key: TAGRIV, first_seen: ago(12 * HOUR), title, url });
  await ingestAux(env);
  assert.deepEqual([auxRow(env, w2).skip_reason, auxRow(env, w2).story_of], ["story_dup", auxRow(env, w).id], "a later wide-net copy is held behind the earlier one");

  const env2 = ingestEnv();
  earlierPoll(env2, TAGRIV, AUXSRC);
  const o2 = nm(env2, { source_key: AUXSRC, first_seen: ago(2 * DAY), title: other, url });
  await ingestAux(env2);
  const w3 = nm(env2, { source_key: TAGRIV, first_seen: ago(DAY), title, url });
  assert.equal((await ingestAux(env2)).story_held, 1);
  assert.deepEqual([auxRow(env2, w3).skip_reason, auxRow(env2, w3).story_of], ["story_dup", auxRow(env2, o2).id]);
  assert.equal(auxRow(env2, o2).state, "pending");

  // The drain-flagged plain program source (no tag_affects): its earlier row never holds another source's
  // later row on the same URL; a later drain row is held behind the earlier one. Today the other source's row was held.
  const plainTitle = "Synthetic outfit opens a quiet test yard";
  const runs = [];
  for (const mod of [{ ingestAux }, null]) {
    const env3 = ingestEnv();
    earlierPoll(env3, DRAIN, AUXSRC);
    const d1 = nm(env3, { source_key: DRAIN, first_seen: ago(30 * HOUR), title: plainTitle, url });
    await (mod ? ingestAux(env3) : TODAY.aux.ingestAux(env3));
    const o3 = nm(env3, { source_key: AUXSRC, first_seen: ago(DAY), title: other, url });
    const held = (await (mod ? ingestAux(env3) : TODAY.aux.ingestAux(env3))).story_held;
    runs.push({ env3, d1, o3, held });
  }
  const [now3, today3] = runs;
  assert.equal(now3.held, 0);
  assert.deepEqual([auxRow(now3.env3, now3.o3).state, auxRow(now3.env3, now3.o3).skip_reason, auxRow(now3.env3, now3.o3).story_of], ["pending", null, null],
    "another source's row is never held behind a drain row");
  assert.equal(auxRow(now3.env3, now3.o3).url_key, auxRow(now3.env3, now3.d1).url_key);
  assert.deepEqual([today3.held, auxRow(today3.env3, today3.o3).skip_reason, auxRow(today3.env3, today3.o3).story_of], [1, "story_dup", auxRow(today3.env3, today3.d1).id],
    "today: held as story_dup behind the drain row");
  const d2 = nm(now3.env3, { source_key: DRAIN, first_seen: ago(6 * HOUR), title: plainTitle, url });
  await ingestAux(now3.env3);
  assert.deepEqual([auxRow(now3.env3, d2).skip_reason, auxRow(now3.env3, d2).story_of], ["story_dup", auxRow(now3.env3, now3.d1).id], "a later drain copy is held behind the earlier one");
});

// --- Direct rows for the release, orphan and claim tests ------------------------------------------------
const NOW = Date.parse("2026-11-26T15:00:00.000Z");
const at = (ms) => new Date(NOW - ms).toISOString();
let rid = 0;
function addItem(db, over = {}) {
  const it = { source_key: "syn_a", ticker: T, url: `https://news.example.com/c/${++rid}`, title: `Synthetic coverage row ${rid}`, published: at(2 * HOUR),
    nm_first_seen: at(HOUR), state: "pending", claim_id: null, claimed_until: null, admit: null, released_at: null, excerpt: null, excerpt_status: null,
    skip_reason: null, story_key: null, story_of: null, ...over };
  const r = db.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified, ingested_at, state,
      claim_id, claimed_until, admit, released_at, excerpt, excerpt_status, skip_reason, story_key, story_of) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(rid, it.source_key, it.ticker, it.url, it.title, it.published, it.nm_first_seen, at(0), it.state, it.claim_id, it.claimed_until, it.admit, it.released_at,
      it.excerpt, it.excerpt_status, it.skip_reason, it.story_key, it.story_of);
  return Number(r.lastInsertRowid);
}
function addAux(db, over = {}) {
  const it = { source_key: "syn_b", url: `https://news.example.com/x/${++rid}`, title: `Synthetic outside row ${rid}`, published: at(2 * HOUR),
    nm_first_seen: at(HOUR), state: "pending", claim_id: null, claimed_until: null, admit: null, released_at: null, excerpt: null, excerpt_status: null,
    skip_reason: null, story_key: null, story_of: null, ...over };
  const r = db.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, published, category, nm_first_seen,
      ingested_at, state, claim_id, claimed_until, admit, released_at, excerpt, excerpt_status, skip_reason, story_key, story_of)
      VALUES (?, ?, 'synent', 'Synent (private)', 'private', ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(rid, it.source_key, it.url, it.title, it.published, it.nm_first_seen, at(0), it.state, it.claim_id, it.claimed_until, it.admit, it.released_at, it.excerpt,
      it.excerpt_status, it.skip_reason, it.story_key, it.story_of);
  return Number(r.lastInsertRowid);
}
const released = (db, table) => db.rows(`SELECT id FROM ${table} WHERE released_at IS NOT NULL`).map((x) => x.id).sort((a, b) => a - b);
const sorted = (a) => [...a].sort((x, y) => x - y);
const BIG = { GATE_BUDGET_TOTAL: "100000", GATE_BUDGET_PER_SOURCE: "100000" };

// --- WN-B: the release --------------------------------------------------------------------------------------------
test("WN-B1 releaseHeld, both pipelines: held tag_affects rows go after every other held row (fresh tier, rescue and record_late included); today's order took them first", async () => {
  for (const [table, add, key] of [["items", addItem, TAGCOV], ["aux_items", addAux, TAGRIV], ["aux_items", addAux, DRAIN]]) {
    const dbs = [zenithDb(), zenithDb()];
    const made = dbs.map((db) => {
      const wide = [];
      for (let k = 0; k < 6; k++) wide.push(add(db, { source_key: key, admit: "seed_fresh", nm_first_seen: at(3 * HOUR) }));
      const others = [
        add(db, { source_key: "syn_vote", admit: "vote", nm_first_seen: at(HOUR) }),
        add(db, { source_key: "syn_new", admit: "seed_fresh", nm_first_seen: at(30 * MIN) }),
        add(db, { source_key: "syn_res", admit: "rescue", nm_first_seen: at(2 * HOUR) }),
        add(db, { source_key: "syn_late", admit: "record_late", nm_first_seen: at(5 * HOUR) }),
      ];
      return { wide, others };
    });
    const env = { DB: dbs[0], GATE_QUEUE_GUARD: "5", ...BIG };
    const r = await releaseHeld(env, { now: NOW });
    const kind = table === "items" ? "coverage" : "aux";
    assert.equal(r.released[kind], 5);
    assert.deepEqual(released(dbs[0], table), sorted([...made[0].others, made[0].wide[0]]), `${table}: every other held row, then the oldest wide-net row`);
    // A second tick: the claimable queue is at the guard; nothing more.
    assert.equal((await releaseHeld(env, { now: NOW + 5 * MIN })).released[kind], 0);
    // Today: the fresh tier oldest first, so the six wide-net rows (3 hours old) came first.
    await TODAY.budget.releaseHeld({ DB: dbs[1], GATE_QUEUE_GUARD: "5", ...BIG }, { now: NOW });
    assert.deepEqual(released(dbs[1], table), sorted(made[1].wide.slice(0, 5)), `${table}: today's order`);
  }
});

test("WN-B2 releaseHeld: claimable tag_affects rows never take another source's room; other claimable rows still do; tag rows only under the whole guard", async () => {
  // 5 claimable wide-net rows fill a guard of 5: another source's held row is still released, a held wide-net row is not.
  let db = zenithDb();
  for (let k = 0; k < 5; k++) addItem(db, { source_key: TAGCOV, admit: "seed_fresh", released_at: at(HOUR), nm_first_seen: at(2 * HOUR) });
  const v = addItem(db, { source_key: "syn_vote", admit: "vote", nm_first_seen: at(10 * MIN) });
  const wHeld = addItem(db, { source_key: TAGCOV, admit: "seed_fresh", nm_first_seen: at(2 * HOUR) });
  let r = await releaseHeld({ DB: db, GATE_QUEUE_GUARD: "5", ...BIG }, { now: NOW });
  assert.equal(r.released.coverage, 1);
  assert.ok(db.rows("SELECT released_at FROM items WHERE id = ?", v)[0].released_at, "the vote row is released");
  assert.equal(db.rows("SELECT released_at FROM items WHERE id = ?", wHeld)[0].released_at, null, "the held wide-net row waits");
  // Today the same queue released nothing for any source.
  db = zenithDb();
  for (let k = 0; k < 5; k++) addItem(db, { source_key: TAGCOV, admit: "seed_fresh", released_at: at(HOUR), nm_first_seen: at(2 * HOUR) });
  addItem(db, { source_key: "syn_vote", admit: "vote", nm_first_seen: at(10 * MIN) });
  assert.equal((await TODAY.budget.releaseHeld({ DB: db, GATE_QUEUE_GUARD: "5", ...BIG }, { now: NOW })).released.coverage, 0);
  // 5 claimable rows of other sources: the guard binds every source, as today.
  db = zenithDb();
  for (let k = 0; k < 5; k++) addItem(db, { source_key: "syn_fast" });
  addItem(db, { source_key: "syn_vote", admit: "vote" });
  addItem(db, { source_key: TAGCOV, admit: "seed_fresh" });
  assert.equal((await releaseHeld({ DB: db, GATE_QUEUE_GUARD: "5", ...BIG }, { now: NOW })).released.coverage, 0);
  // Mixed, guard 4: 2 claimable wide-net + 1 other claimable: room 1, other sources' room 3. Three held others go; no held wide-net row.
  db = zenithDb();
  for (let k = 0; k < 2; k++) addItem(db, { source_key: TAGCOV, admit: "seed_fresh", released_at: at(HOUR) });
  addItem(db, { source_key: "syn_fast" });
  const others = [0, 1, 2, 3].map((k) => addItem(db, { source_key: `syn_h${k}`, admit: "seed_fresh", nm_first_seen: at((10 - k) * MIN) }));
  for (let k = 0; k < 2; k++) addItem(db, { source_key: TAGCOV, admit: "seed_fresh", nm_first_seen: at(DAY) });
  r = await releaseHeld({ DB: db, GATE_QUEUE_GUARD: "4", ...BIG }, { now: NOW });
  assert.equal(r.released.coverage, 3);
  assert.deepEqual(released(db, "items").filter((id) => others.includes(id)), others.slice(0, 3), "the three oldest others");
  assert.equal(db.rows(`SELECT COUNT(*) AS n FROM items WHERE source_key = ? AND admit IS NOT NULL AND released_at IS NULL`, TAGCOV)[0].n, 2);
  // Only wide-net rows held and room: they are released up to the whole guard.
  db = zenithDb();
  for (let k = 0; k < 6; k++) addItem(db, { source_key: TAGCOV, admit: "seed_fresh" });
  addItem(db, { source_key: "syn_fast" });
  assert.equal((await releaseHeld({ DB: db, GATE_QUEUE_GUARD: "4", ...BIG }, { now: NOW })).released.coverage, 3);
});

test("WN-B3 releaseHeld with no tag_affects row anywhere: the same rows as today, tick after tick, with the phase 0 defaults and the no-ceiling values", async () => {
  const build = (db) => {
    for (let k = 0; k < 30; k++) addItem(db, { source_key: `syn_s${k % 4}`, admit: ["seed_fresh", "vote", "rescue", "record_late", "source_cap"][k % 5], nm_first_seen: at((k % 7) * HOUR) });
    for (let k = 0; k < 8; k++) addItem(db, { source_key: "syn_fast" });
    for (let k = 0; k < 20; k++) addAux(db, { source_key: `syn_x${k % 3}`, admit: k % 2 ? "seed_window" : "seed_fresh", nm_first_seen: at((k % 5) * HOUR) });
  };
  for (const extra of [{}, { GATE_QUEUE_GUARD: "12", ...BIG }, { GATE_QUEUE_GUARD: "0" }]) {
    const a = zenithDb(), b = zenithDb();
    rid = 1000;
    build(a);
    rid = 1000;
    build(b);
    for (let tick = 0; tick < 3; tick++) {
      const ra = await releaseHeld({ DB: a, ...extra }, { now: NOW + tick * 5 * MIN });
      const rb = await TODAY.budget.releaseHeld({ DB: b, ...extra }, { now: NOW + tick * 5 * MIN });
      assert.deepEqual(ra, rb, JSON.stringify(extra));
      assert.deepEqual(released(a, "items"), released(b, "items"));
      assert.deepEqual(released(a, "aux_items"), released(b, "aux_items"));
      // The grader takes four rows a tick.
      for (const db of [a, b]) db.db.exec("UPDATE items SET state = 'graded' WHERE id IN (SELECT id FROM items WHERE state = 'pending' AND (admit IS NULL OR released_at IS NOT NULL) ORDER BY id LIMIT 4)");
    }
  }
});

test("WN-A6 storyOrphans: another source's copy is promoted before an earlier wide-net copy, which then points to it; wide-net-only groups as today", async () => {
  for (const [table, add, key] of [["items", addItem, TAGCOV], ["aux_items", addAux, TAGRIV]]) {
    const db = zenithDb();
    const c = add(db, { source_key: "syn_c", state: "skipped", skip_reason: "grading_failed", nm_first_seen: at(5 * HOUR) });
    const copy = (src, ms) => add(db, { source_key: src, state: "skipped", skip_reason: "story_dup", nm_first_seen: at(ms), story_key: "t:0000000000000001", story_of: c });
    const w = copy(key, 4 * HOUR);
    const p = copy("syn_p", 3 * HOUR);
    const r = await storyOrphans({ DB: db }, { now: NOW });
    const kind = table === "items" ? "coverage" : "aux";
    assert.equal(r.promoted[kind], 1);
    const row = (id) => plain(db.rows(`SELECT state, admit, story_of FROM ${table} WHERE id = ?`, id)[0]);
    assert.deepEqual(row(p), { state: "pending", admit: "rescue", story_of: null }, `${table}: the other source's copy`);
    assert.deepEqual(row(w), { state: "skipped", admit: null, story_of: p }, `${table}: the wide-net copy points to it`);
    // Today: the earliest copy, the wide-net one, was promoted.
    const db2 = zenithDb();
    rid = 3000;
    const c2 = add(db2, { source_key: "syn_c", state: "skipped", skip_reason: "grading_failed", nm_first_seen: at(5 * HOUR) });
    const w2 = add(db2, { source_key: key, state: "skipped", skip_reason: "story_dup", nm_first_seen: at(4 * HOUR), story_key: "t:0000000000000001", story_of: c2 });
    add(db2, { source_key: "syn_p", state: "skipped", skip_reason: "story_dup", nm_first_seen: at(3 * HOUR), story_key: "t:0000000000000001", story_of: c2 });
    await TODAY.budget.storyOrphans({ DB: db2 }, { now: NOW });
    assert.equal(db2.rows(`SELECT state FROM ${table} WHERE id = ?`, w2)[0].state, "pending", `${table}: today`);
  }
  // Only wide-net copies: the earliest is promoted, as today.
  const db = zenithDb();
  const c = addItem(db, { source_key: "syn_c", state: "skipped", skip_reason: "grading_failed", nm_first_seen: at(5 * HOUR) });
  const w1 = addItem(db, { source_key: TAGCOV, state: "skipped", skip_reason: "story_dup", story_key: "t:0000000000000002", story_of: c, nm_first_seen: at(4 * HOUR) });
  addItem(db, { source_key: TAGCOV, state: "skipped", skip_reason: "story_dup", story_key: "t:0000000000000002", story_of: c, nm_first_seen: at(3 * HOUR) });
  await storyOrphans({ DB: db }, { now: NOW });
  assert.equal(db.rows("SELECT state FROM items WHERE id = ?", w1)[0].state, "pending");
});

test("WN-A6b storyOrphans: a promoted wide-net copy never becomes the canonical of another source's copy past the 50 read or of a muted one", async () => {
  for (const [table, add, key] of [["items", addItem, TAGCOV], ["aux_items", addAux, TAGRIV], ["aux_items", addAux, DRAIN]]) {
    const row = (db, id) => plain(db.rows(`SELECT state, skip_reason, admit, story_of FROM ${table} WHERE id = ?`, id)[0]);
    const kind = table === "items" ? "coverage" : "aux";
    // (1) 49 older orphan groups fill the read, then group G: the wide-net copy W is read row 50, the partner copy N row 51.
    const build = (db) => {
      for (let k = 0; k < 49; k++) {
        const c = add(db, { source_key: "syn_c", state: "skipped", skip_reason: "grading_failed", nm_first_seen: at((100 - k) * HOUR) });
        add(db, { source_key: `syn_o${k}`, state: "skipped", skip_reason: "story_dup", nm_first_seen: at((99 - k) * HOUR), story_key: `t:${String(k).padStart(16, "0")}`, story_of: c });
      }
      const c = add(db, { source_key: "syn_c", state: "skipped", skip_reason: "grading_failed", nm_first_seen: at(40 * HOUR) });
      const w = add(db, { source_key: key, state: "skipped", skip_reason: "story_dup", nm_first_seen: at(30 * HOUR), story_key: "t:00000000000000ff", story_of: c });
      const n = add(db, { source_key: "syn_n", state: "skipped", skip_reason: "story_dup", nm_first_seen: at(20 * HOUR), story_key: "t:00000000000000ff", story_of: c });
      return { c, w, n };
    };
    const db = zenithDb();
    const g = build(db);
    const r = await storyOrphans({ DB: db }, { now: NOW });
    assert.equal(r.orphans[kind], 50);
    assert.deepEqual(row(db, g.w), { state: "pending", skip_reason: null, admit: "rescue", story_of: null }, `${table} ${key}: W, the only copy read, is promoted`);
    assert.deepEqual(row(db, g.n), { state: "skipped", skip_reason: "story_dup", admit: null, story_of: g.c }, `${table} ${key}: N stays an orphan of its canonical`);
    // The next day's pass promotes N.
    await storyOrphans({ DB: db }, { now: NOW + DAY });
    assert.deepEqual(row(db, g.n), { state: "pending", skip_reason: null, admit: "rescue", story_of: null }, `${table} ${key}: N is promoted the next day`);
    // Today: N pointed to W, and the next day's pass left it there.
    const db2 = zenithDb();
    rid = 20_000;
    const g2 = build(db2);
    await TODAY.budget.storyOrphans({ DB: db2 }, { now: NOW });
    await TODAY.budget.storyOrphans({ DB: db2 }, { now: NOW + DAY });
    assert.deepEqual(row(db2, g2.n), { state: "skipped", skip_reason: "story_dup", admit: null, story_of: g2.w }, `${table} ${key}: today`);

    // (2) A muted partner copy M and an unmuted wide-net copy W: W is promoted, M stays an orphan; unmuted, it is promoted.
    const db3 = zenithDb();
    db3.db.prepare("INSERT INTO source_prefs (source_key, action, updated_at) VALUES ('syn_muted', 'mute', ?)").run(at(DAY));
    const c3 = add(db3, { source_key: "syn_c", state: "skipped", skip_reason: "grading_failed", nm_first_seen: at(6 * HOUR) });
    const m3 = add(db3, { source_key: "syn_muted", state: "skipped", skip_reason: "story_dup", nm_first_seen: at(5 * HOUR), story_key: "t:00000000000000fe", story_of: c3 });
    const w3 = add(db3, { source_key: key, state: "skipped", skip_reason: "story_dup", nm_first_seen: at(4 * HOUR), story_key: "t:00000000000000fe", story_of: c3 });
    await storyOrphans({ DB: db3 }, { now: NOW });
    assert.equal(row(db3, w3).state, "pending", `${table} ${key}: W promoted`);
    assert.equal(row(db3, m3).story_of, c3, `${table} ${key}: the muted copy is not pointed to W`);
    db3.db.prepare("DELETE FROM source_prefs WHERE source_key = 'syn_muted'").run();
    await storyOrphans({ DB: db3 }, { now: NOW + DAY });
    assert.deepEqual(row(db3, m3), { state: "pending", skip_reason: null, admit: "rescue", story_of: null }, `${table} ${key}: unmuted, it is promoted`);
    // Only wide-net copies: the earliest is promoted and the others point to it, as today.
    const db4 = zenithDb();
    const c4 = add(db4, { source_key: "syn_c", state: "skipped", skip_reason: "grading_failed", nm_first_seen: at(6 * HOUR) });
    const wa = add(db4, { source_key: key, state: "skipped", skip_reason: "story_dup", nm_first_seen: at(5 * HOUR), story_key: "t:00000000000000fd", story_of: c4 });
    const wb = add(db4, { source_key: key, state: "skipped", skip_reason: "story_dup", nm_first_seen: at(4 * HOUR), story_key: "t:00000000000000fd", story_of: c4 });
    await storyOrphans({ DB: db4 }, { now: NOW });
    assert.equal(row(db4, wa).state, "pending");
    assert.equal(row(db4, wb).story_of, wa, `${table} ${key}: the other wide-net copy points to it`);
  }
});

test("WN-A7 admin rescue: a live wide-net copy never blocks another source's pick (has_live_copy); a wide-net pick is still blocked by any live copy", async () => {
  const url = "https://news.example.com/rescue/story-1";
  const since = at(30 * DAY).slice(0, 10);
  const keysOf = async (key) => (await storyKeys({ source_key: key, url, title: "Synthetic rescued row", entity_key: "synent" }, "aux")).url_key;
  // A tagged rival row is Auxiliary's only with its tag (no key account named; WN-A5).
  const tk = (CP[TAGRIV].affects || []).find((t) => R.MATCH[t]);
  const build = async (db, pickKey, liveKey) => {
    const title = pickKey === TAGRIV ? `[${tk}] Synthetic rescued row` : "Synthetic rescued row";
    const pick = addAux(db, { source_key: pickKey, state: "skipped", skip_reason: "stale_on_arrival", url, title, published: at(12 * DAY), nm_first_seen: at(2 * DAY) });
    const live = addAux(db, { source_key: liveKey, url, title: "Synthetic live copy", nm_first_seen: at(DAY) });
    db.db.prepare("UPDATE aux_items SET url_key = ? WHERE id = ?").run(await keysOf(liveKey), live);
    return { pick, live };
  };
  for (const wide of [TAGRIV, DRAIN]) {
    const body = { mode: "rescue", since, kind: "aux", dry_run: true };
    const db = zenithDb();
    const m = await build(db, AUXSRC, wide);
    const r = await rescueSkipped({ DB: db }, body, { now: NOW });
    assert.deepEqual(r.has_live_copy, { coverage: 0, aux: 0 }, wide);
    assert.deepEqual(r.items.map((i) => i.id), [m.pick], `${wide}: the other source's row is rescued`);
    const db2 = zenithDb();
    rid = 30_000;
    const m2 = await build(db2, AUXSRC, wide);
    const r2 = await TODAY.budget.rescueSkipped({ DB: db2 }, body, { now: NOW });
    assert.deepEqual([r2.has_live_copy.aux, r2.items.map((i) => i.id)], [1, []], `${wide}: today the wide-net copy blocked it (${m2.pick})`);
    // A wide-net pick with a live copy of another source: blocked, as today.
    const db3 = zenithDb();
    const m3 = await build(db3, wide, AUXSRC);
    const r3 = await rescueSkipped({ DB: db3 }, body, { now: NOW });
    assert.deepEqual([r3.has_live_copy, r3.items.map((i) => i.id)], [{ coverage: 0, aux: 1 }, []], `${wide}: a wide-net pick is blocked (${m3.pick})`);
  }
});

// --- WN-C: the claims ----------------------------------------------------------------------------------------------
async function fixed(fn, start = 0) {
  let n = start;
  mock.timers.enable({ apis: ["Date"], now: NOW });
  const uuid = mock.method(globalThis.crypto, "randomUUID", () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`);
  try { return await fn(); } finally { uuid.mock.restore(); mock.timers.reset(); }
}
const BEARER = `Bearer ${TOKENS.GRADER_TOKEN}`;
async function claimOn(w, env, path, body) {
  const seen = [];
  const prepare = env.DB.prepare.bind(env.DB);
  env.DB.prepare = (sql) => { seen.push(sql); return prepare(sql); };
  const pending = [];
  const r = await w.fetch(new Request(`https://zenith.test${path}`, { method: "POST", headers: { authorization: BEARER, "content-type": "application/json" }, body: JSON.stringify(body) }),
    env, { waitUntil: (p) => { pending.push(p); } });
  const out = { status: r.status, ct: r.headers.get("content-type"), text: await r.text() };
  await Promise.all(pending);
  env.DB.prepare = prepare;
  return { ...out, seen };
}
const COV_PROBE = (sql) => sql.startsWith("SELECT 1 AS x FROM items INDEXED BY idx_items_source WHERE ") && sql.includes(wideNetListSql());
const AUX_PROBE = (sql) => sql.startsWith("SELECT 1 AS x FROM aux_items i INDEXED BY aux_items_source WHERE ") && sql.includes(wideNetListSql());
const text = (n) => "Synthetic excerpt words. ".repeat(Math.ceil(n / 25)).slice(0, n);

// Queues with no claimable tag_affects row (a held one and one under a live lease are in some).
const COV_QUEUES = {
  "mixed excerpt status, ties": (db) => {
    for (let k = 0; k < 14; k++) addItem(db, { nm_first_seen: at((k % 5) * 37 * MIN), excerpt_status: k % 3 ? "ok" : null, excerpt: k % 3 ? text(300) : null });
    addItem(db, { state: "claimed", claim_id: "old", claimed_until: at(HOUR), excerpt_status: "ok" });
    addItem(db, { admit: "seed_fresh" });
  },
  "held and leased tag rows": (db) => {
    for (let k = 0; k < 9; k++) addItem(db, { nm_first_seen: at(k * 11 * MIN), excerpt_status: "ok", excerpt: text(200) });
    addItem(db, { source_key: TAGCOV, admit: "seed_fresh", excerpt_status: "ok" });
    addItem(db, { source_key: TAGCOV, state: "claimed", claim_id: "live", claimed_until: at(-HOUR), excerpt_status: "ok" });
  },
  "drain backlog": (db) => {
    for (let k = 0; k < 6; k++) addItem(db, { nm_first_seen: at((8 + k) * HOUR), excerpt_status: "ok", excerpt: text(400) });
    for (let k = 0; k < 6; k++) addItem(db, { nm_first_seen: at(k * 13 * MIN), excerpt_status: k % 2 ? "ok" : null, excerpt: text(400) });
  },
  "long excerpts": (db) => { for (let k = 0; k < 12; k++) addItem(db, { nm_first_seen: at(k * 7 * MIN), excerpt_status: "ok", excerpt: text(3000) }); },
};
const AUX_QUEUES = {
  "old and new": (db) => {
    for (let k = 0; k < 6; k++) addAux(db, { nm_first_seen: at((80 + k * 3) * HOUR) });
    for (let k = 0; k < 9; k++) addAux(db, { nm_first_seen: at(k * 17 * MIN), excerpt: k % 2 ? text(500) : null, excerpt_status: k % 2 ? "feed" : null });
    addAux(db, { admit: "seed_fresh" });
  },
  "held and leased tag rows": (db) => {
    for (let k = 0; k < 8; k++) addAux(db, { nm_first_seen: at(k * 9 * MIN), excerpt: text(2500), excerpt_status: "feed" });
    addAux(db, { source_key: TAGRIV, admit: "seed_fresh" });
    addAux(db, { source_key: TAGRIV, state: "claimed", claim_id: "live", claimed_until: at(-HOUR) });
  },
};
// AUX_TEXT_SHOW=1 only: released wide-net rows with no feed text and no page read yet, inside their text hold
// (auxiliary.js textHoldSql), so the claim cannot take them; the probe applies the same hold and finds none.
const AUX_TEXT_HELD = (db) => {
  for (let k = 0; k < 7; k++) addAux(db, { nm_first_seen: at(k * 13 * MIN), excerpt: text(900), excerpt_status: "feed" });
  addAux(db, { source_key: TAGRIV, admit: "seed_fresh", released_at: at(10 * MIN), nm_first_seen: at(3 * HOUR) });
  addAux(db, { source_key: DRAIN, nm_first_seen: at(2 * HOUR) });
};

test("WN-C1 the property: a queue with no claimable tag_affects row is claimed with today's exact statements (the probe aside) and answer bytes", async () => {
  const runs = [
    ...Object.entries(COV_QUEUES).flatMap(([name, build]) => [
      [name, build, "/v1/queue/claim", { limit: 5, run_id: "syn-run" }, {}],
      [`${name} max_chars`, build, "/v1/queue/claim", { limit: 20, run_id: "syn-run", max_chars: 6000 }, {}],
      [`${name} drain`, build, "/v1/queue/claim", { limit: 4, run_id: "syn-run", max_chars: 5000 }, { COVERAGE_DRAIN: "on" }],
    ]),
    ...Object.entries(AUX_QUEUES).flatMap(([name, build]) => [
      [`aux ${name}`, build, "/v1/aux/claim", { limit: 5, run_id: "syn-run" }, {}],
      [`aux ${name} max_chars`, build, "/v1/aux/claim", { limit: 20, run_id: "syn-run", max_chars: 6000 }, {}],
      [`aux ${name} text shown`, build, "/v1/aux/claim", { limit: 6, run_id: "syn-run" }, { AUX_TEXT_SHOW: "1" }],
    ]),
    ["aux text-held wide-net rows text shown", AUX_TEXT_HELD, "/v1/aux/claim", { limit: 6, run_id: "syn-run" }, { AUX_TEXT_SHOW: "1" }],
    ["aux text-held wide-net rows text shown, max_chars", AUX_TEXT_HELD, "/v1/aux/claim", { limit: 20, run_id: "syn-run", max_chars: 4000 }, { AUX_TEXT_SHOW: "1" }],
  ];
  for (const [name, build, path, body, extra] of runs) {
    const a = { DB: zenithDb(), ...TOKENS, ...extra }, b = { DB: zenithDb(), ...TOKENS, ...extra };
    rid = 5000;
    build(a.DB);
    rid = 5000;
    build(b.DB);
    let items = 0;
    for (let k = 0; k < 3; k++) {
      const ra = await fixed(() => claimOn(worker, a, path, body), k * 100);
      const rb = await fixed(() => claimOn(TODAY.worker, b, path, body), k * 100);
      assert.equal(ra.status, 200, name);
      assert.equal(ra.text, rb.text, `${name}: claim ${k}`);
      const probe = path === "/v1/queue/claim" ? COV_PROBE : AUX_PROBE;
      assert.equal(ra.seen.filter(probe).length, 1, `${name}: one probe`);
      assert.deepEqual(ra.seen.filter((s) => !probe(s)), rb.seen, `${name}: claim ${k}, the same statements`);
      items += JSON.parse(ra.text).items.length;
    }
    assert.ok(items > 0, `${name}: something was claimed`);
  }
});

test("WN-C2 Coverage: claimable tag_affects rows come after every other claimable row; today a drain backlog or a finished read put them first", async () => {
  const build = (db) => {
    const wide = [];
    for (let k = 0; k < 6; k++) wide.push(addItem(db, { source_key: TAGCOV, nm_first_seen: at((7 + k) * HOUR), released_at: at(30 * MIN), admit: "seed_fresh", excerpt_status: "ok", excerpt: text(800) }));
    const fresh = [
      addItem(db, { source_key: "syn_own", nm_first_seen: at(20 * MIN), excerpt_status: null }),           // not read yet
      addItem(db, { source_key: "syn_sec", nm_first_seen: at(10 * MIN), excerpt_status: "ok", excerpt: text(800) }),
    ];
    return { wide, fresh };
  };
  for (const extra of [{}, { COVERAGE_DRAIN: "on" }]) {
    await fixed(async () => {
      const a = { DB: zenithDb(), ...TOKENS, ...extra }, b = { DB: zenithDb(), ...TOKENS, ...extra };
      rid = 7000;
      const ma = build(a.DB);
      rid = 7000;
      build(b.DB);
      const ra = JSON.parse((await claimOn(worker, a, "/v1/queue/claim", { limit: 2, run_id: "syn-run" })).text);
      assert.deepEqual(sorted(ra.items.map((i) => i.item_id)), sorted(ma.fresh), `${JSON.stringify(extra)}: the fresh rows first`);
      const rb = JSON.parse((await claimOn(TODAY.worker, b, "/v1/queue/claim", { limit: 2, run_id: "syn-run" })).text);
      // Today: the drain takes the wide-net rows past 6 hours first, oldest first; without it the
      // read-first key puts every wide-net row (read) ahead of the unread fresh row.
      assert.deepEqual(sorted(rb.items.map((i) => i.item_id)), extra.COVERAGE_DRAIN ? sorted(ma.wide.slice(4)) : sorted([ma.fresh[1], ma.wide[0]]),
        `${JSON.stringify(extra)}: today`);
      // The next claim takes the wide-net rows, oldest first under the drain.
      const next = JSON.parse((await claimOn(worker, a, "/v1/queue/claim", { limit: 3, run_id: "syn-run" })).text);
      assert.ok(next.items.every((i) => ma.wide.includes(i.item_id)));
      if (extra.COVERAGE_DRAIN) assert.deepEqual(sorted(next.items.map((i) => i.item_id)), sorted(ma.wide.slice(3)), "the three oldest");
    });
  }
  // The max_chars trim keeps the claim's own order: newer wide-net rows never push other rows out.
  await fixed(async () => {
    const env = { DB: zenithDb(), ...TOKENS };
    const others = [0, 1, 2].map((k) => addItem(env.DB, { nm_first_seen: at((5 + k) * HOUR), excerpt_status: "ok", excerpt: text(1000) }));
    for (let k = 0; k < 7; k++) addItem(env.DB, { source_key: TAGCOV, nm_first_seen: at(k * MIN), excerpt_status: "ok", excerpt: text(1000) });
    const r = JSON.parse((await claimOn(worker, env, "/v1/queue/claim", { limit: 10, run_id: "syn-run", max_chars: 5000 })).text);
    assert.equal(r.trimmed, 6);
    const ids = r.items.map((i) => i.item_id);
    for (const id of others) assert.ok(ids.includes(id), `other row ${id} kept`);
    assert.deepEqual(r.items.map((i) => i.first_seen), [...r.items.map((i) => i.first_seen)].sort().reverse(), "the answer is still newest first");
  });
});

test("WN-C3 Auxiliary: claimable wide-net rows (tag_affects or drain) come after every other claimable row, in the claim and the answer; today rows past 72 hours came first", async () => {
  for (const key of [TAGRIV, DRAIN]) await fixed(async () => {
    const build = (db) => {
      const wide = [0, 1, 2, 3].map((k) => addAux(db, { source_key: key, nm_first_seen: at((80 + k) * HOUR), released_at: at(HOUR), admit: "seed_fresh" }));
      const fresh = [0, 1, 2].map((k) => addAux(db, { nm_first_seen: at((k + 1) * 10 * MIN) }));
      return { wide, fresh };
    };
    const a = { DB: zenithDb(), ...TOKENS }, b = { DB: zenithDb(), ...TOKENS };
    rid = 9000;
    const ma = build(a.DB);
    rid = 9000;
    build(b.DB);
    const ra = JSON.parse((await claimOn(worker, a, "/v1/aux/claim", { limit: 5, run_id: "syn-run" })).text);
    assert.deepEqual(ra.items.map((i) => i.item_id), [...ma.fresh, ma.wide[3], ma.wide[2]], `${key}: the others newest first, then the wide-net rows oldest first`);
    const rb = JSON.parse((await claimOn(TODAY.worker, b, "/v1/aux/claim", { limit: 5, run_id: "syn-run" })).text);
    assert.deepEqual(rb.items.map((i) => i.item_id), [ma.wide[3], ma.wide[2], ma.wide[1], ma.wide[0], ma.fresh[0]], `${key}: today: the old rows first`);
  });
});

test("WN-C4 the probes: they seek the (source_key, state) index, never read every stored wide-net row; the aux probe applies the claim's holds", async () => {
  const explain = (db, sql, binds) => db.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...binds).map((r) => r.detail);
  await fixed(async () => {
    const env = { DB: zenithDb(), ...TOKENS };
    // Stored wide-net rows that are not claimable (graded and skipped), as a long-running drain leaves them.
    for (let k = 0; k < 30; k++) addItem(env.DB, { source_key: TAGCOV, state: k % 2 ? "graded" : "skipped" });
    for (let k = 0; k < 30; k++) addAux(env.DB, { source_key: TAGRIV, state: k % 2 ? "graded" : "skipped" });
    addItem(env.DB, {});
    addAux(env.DB, { excerpt: text(300), excerpt_status: "feed" });
    env.DB.db.exec("ANALYZE");
    const cov = await claimOn(worker, env, "/v1/queue/claim", { limit: 5, run_id: "syn-run" });
    const covProbe = cov.seen.find(COV_PROBE);
    const covPlan = explain(env.DB, covProbe, [at(0), at(0)]);
    assert.ok(covPlan.some((l) => /USING (COVERING )?INDEX idx_items_source \(source_key=\? AND state=\?\)/.test(l)), covPlan.join(" | "));
    for (const show of [{}, { AUX_TEXT_SHOW: "1" }]) {
      const aux = await claimOn(worker, { ...env, ...show }, "/v1/aux/claim", { limit: 5, run_id: "syn-run" });
      const auxProbe = aux.seen.find(AUX_PROBE);
      assert.match(auxProbe, /i\.source_key = 'wargov_contracts' AND i\.excerpt_status IS NULL AND i\.nm_first_seen > \?2/, "the war.gov hold");
      assert.equal(/excerpt_status IS NULL AND i\.page_status IS NULL/.test(auxProbe), Boolean(show.AUX_TEXT_SHOW), "the text hold, with AUX_TEXT_SHOW=1 only");
      const auxPlan = explain(env.DB, auxProbe, [at(0), at(0), ...(show.AUX_TEXT_SHOW ? [at(0)] : [])]);
      assert.ok(auxPlan.some((l) => /USING (COVERING )?INDEX aux_items_source \(source_key=\? AND state=\?\)/.test(l)), auxPlan.join(" | "));
    }
  });
});
