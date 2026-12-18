// War.gov contract paragraph rows (source wargov_contracts_matched, one row per contract paragraph): the three routing
// paths (a covered name in the title goes to Coverage; a paragraph picked for its subject goes to a not_named Coverage
// stub and an Auxiliary coverage-subject row; a covered subsidiary the name list missed is promoted by the aux
// grade), the ROUTE_NAMED stub-read hold that never applies to them (claimable.js auxStubHoldSql, one string for the
// claim, the replay check, the queue counts and the grader fire), and the grader fire that a pending row starts.
// Synthetic titles and own names, example.com URLs; the source key is the catalog's own.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { hookJsonImports, zenithDb, newsDb, request, TOKENS } from "./helpers/worker-env.js";
import { insertNews } from "./helpers/aux-e2e.js";

hookJsonImports();
const { default: worker } = await import("../worker/src/index.js");
const { ingest } = await import("../worker/src/ingest.js");
const { ingestAux } = await import("../worker/src/auxiliary.js");
const { setOwnNamesForTest } = await import("../worker/src/own-names.js");
const { auxStubHoldSql, auxClaimableSql, WARGOV_PARAGRAPH_KEY } = await import("../worker/src/claimable.js");
const F = await import("../worker/src/grader-fire.js");
const { default: AUX } = await import("../worker/src/aux-sources.json");

const KEY = "wargov_contracts_matched";
const NAMES = { near_default: 60, context_sets: {}, names: { AGLT: [{ phrase: "Synthagile Bots", case: "i" }] }, traps: {} };
before(() => setOwnNamesForTest(NAMES));
after(() => setOwnNamesForTest(null));

const MIN = 60_000, HOUR = 60 * MIN;
const iso = (msAgo) => new Date(Date.now() - msAgo).toISOString();
const rows = (env, sql, ...a) => env.DB.rows(sql, ...a).map((x) => ({ ...x }));
const byTitle = (env, table, re) => rows(env, `SELECT * FROM ${table}`).find((x) => re.test(x.title));
const claimAux = async (env) => (await request(worker, env, "POST", "/v1/aux/claim", { role: "grader", body: { limit: 10, run_id: "run-a" } })).body;
const topic = (winner, n) => `War.gov contracts Dec 18, 2026 · ARMY · $9,000,000: ${winner} (unmanned systems: unmanned aircraft) — ${winner}, Testville, Ohio, `
  + `was awarded a $9,000,000 firm-fixed-price contract for small unmanned aircraft systems and spares. Contract TST26C000${n}.`;

async function flowEnv(news, extra = {}) {
  const env = { DB: zenithDb(), NEWS: newsDb(), ...TOKENS, ROUTE_NAMED: "on", ...extra };
  env.NEWS.exec("ALTER TABLE items ADD COLUMN body TEXT");
  insertNews(env.NEWS, news);
  await ingest(env);
  await ingestAux(env);
  return env;
}

test("WP-0: the catalog keeps the paragraph key a coverage-subject record source, never coverage_program or tag_affects", () => {
  const s = AUX.sources[KEY];
  assert.equal(WARGOV_PARAGRAPH_KEY, KEY);
  assert.deepEqual([s.coverage_subject, s.record, s.coverage_program, s.tag_affects], [true, true, undefined, undefined]);
  assert.ok(Array.isArray(s.affects) && s.affects.includes("AGLT"));
});

test("WP-1: a covered name in the title goes to Coverage; a paragraph picked for its subject leaves a not_named stub and an Auxiliary row the claim takes at once", async () => {
  const env = await flowEnv([
    { source_key: KEY, title: "[AGLT] War.gov contracts Dec 18, 2026 · NAVY · $3,000,000: Synthagile Bots Inc. — ground robot spares. Contract TST26C0001.",
      url: "https://example.com/contracts/1#TST26C0001", first_seen: iso(5 * MIN) },
    { source_key: KEY, title: topic("Example Aero Inc.", 2), url: "https://example.com/contracts/1#TST26C0002", first_seen: iso(5 * MIN) },
  ]);
  const named = byTitle(env, "items", /Synthagile/);
  assert.deepEqual([named.state, named.ticker, named.skip_reason], ["pending", "AGLT", null], "path 1: Coverage owns it");
  assert.equal(byTitle(env, "aux_items", /Synthagile/), undefined, "path 1: no Auxiliary copy");
  const stub = byTitle(env, "items", /Example Aero/);
  assert.deepEqual([stub.state, stub.skip_reason, stub.excerpt_status], ["skipped", "not_named", null], "path 2: a stub, not read");
  const row = byTitle(env, "aux_items", /Example Aero/);
  assert.deepEqual([row.state, row.coverage_subject, row.excerpt], ["pending", 1, null]);
  const claim = await claimAux(env);
  assert.deepEqual(claim.items.map((i) => i.item_id), [row.id], "no stub-read hold: claimable at once");
  assert.equal(claim.items[0].coverage_copy, "none");
});

test("WP-2: any other coverage-subject row in the same state still waits for its stub's read", async () => {
  const env = await flowEnv([{ source_key: "ssen_news", title: "SSEN connects a new substation", url: "https://example.com/ssen/1", first_seen: iso(5 * MIN) }]);
  const row = byTitle(env, "aux_items", /substation/);
  assert.ok(row, "stored on Auxiliary");
  assert.equal((await claimAux(env)).items.length, 0, "held for the stub's page read");
});

test("WP-3: a covered subsidiary the name list missed: the aux grade says covered_name and the stub is promoted to Coverage", async () => {
  const env = await flowEnv([{ source_key: KEY, title: topic("Synthunit Labs LLC", 3), url: "https://example.com/contracts/1#TST26C0003", first_seen: iso(5 * MIN) }]);
  const claim = await claimAux(env);
  assert.equal(claim.items.length, 1);
  const id = claim.items[0].item_id;
  const res = await request(worker, env, "POST", "/v1/aux/grades", { role: "grader", body: { claim_id: claim.claim_id, run_id: "run-a", grades: [{
    item_id: id, entity: "Agility Robotics", score: null, band: "covered", event_type: "covered", why: "Army UAS contract to a covered company's unit.",
    reads_through: [], flags: ["reason:covered_name"], confidence: 0.8, read_source: true, dup_of: null, covered_ticker: "AGLT" }] } });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.deepEqual([res.body.accepted, res.body.promoted], [1, [{ item_id: id, ticker: "AGLT" }]]);
  const stub = byTitle(env, "items", /Synthunit/);
  assert.deepEqual([stub.state, stub.ticker, stub.skip_reason], ["pending", "AGLT", null]);
});

test("WP-4: the stub-hold string skips the paragraph key and is the one the claim, the replay check, the queue counts and the grader fire use", () => {
  const hold = auxStubHoldSql("?9");
  assert.match(hold, new RegExp(`i\\.source_key != '${KEY}'`));
  assert.ok(auxClaimableSql({ nowP: "?1", wargovP: "?2", attemptsP: "?3", named: true, stubP: "?9" }).includes(`NOT ${hold}`));
  assert.ok(F.stateSql(F.priorityKeys(), { minute: true, named: true }).includes(`NOT ${hold}`));
  // No module writes the hold inline: claimable.js holds the only copy, and each user calls it.
  const src = (f) => readFileSync(new URL(`../worker/src/${f}`, import.meta.url), "utf8");
  const inline = "i.coverage_subject = 1 AND i.excerpt IS NULL";
  assert.equal(src("claimable.js").split(inline).length - 1, 1);
  for (const f of ["auxiliary.js", "replay.js", "ops-health.js", "grader-fire.js"]) {
    assert.ok(!src(f).includes(inline), `${f} has no inline copy`);
    assert.match(src(f), /auxStubHoldSql|auxClaimableSql/, `${f} uses the shared string`);
  }
});

// --- The grader fire (MINUTE_TICK on, ROUTE_NAMED on, GRADER_FIRE dry) -----------------------------------------
const NOW = Date.parse("2026-12-08T15:00:00.000Z");
const at = (ms) => new Date(NOW - ms).toISOString();
let rowid = 8_000_000;
function seedSubject(env, source) {
  const nm = ++rowid;
  env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, nm_first_seen, ingested_at, state, skip_reason)
    VALUES (?, ?, 'SYN', ?, 'Synthetic paragraph', ?, ?, 'skipped', 'not_named')`).run(nm, source, `https://example.com/s/${nm}`, at(3 * MIN), at(3 * MIN));
  env.DB.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, nm_first_seen, ingested_at, state, coverage_subject)
    VALUES (?, ?, 'syn_entity', 'Syn Entity', 'program', ?, 'Synthetic paragraph', ?, ?, 'pending', 1)`).run(nm, source, `https://example.com/s/${nm}`, at(3 * MIN), at(3 * MIN));
}

test("WP-5: a pending paragraph row is a priority row and fires the grader at once; another coverage-subject record row waits out its stub hold", async () => {
  assert.ok(F.priorityKeys().aux.includes(KEY), "a record source: built-in priority, no owner list entry needed");
  const other = Object.keys(AUX.sources).find((k) => k !== KEY && AUX.sources[k].coverage_subject === true && AUX.sources[k].record === true
    && F.priorityKeys().aux.includes(k));
  assert.ok(other, "a control key");
  for (const [source, want] of [[KEY, "fire"], [other, "none"]]) {
    const env = { DB: zenithDb(), GRADER_FIRE: "dry", MINUTE_TICK: "on", ROUTE_NAMED: "on" };
    seedSubject(env, source);
    const r = await F.graderFireTick(env, { now: NOW, fetchImpl: async () => { throw new Error("dry: no request"); } });
    assert.equal(r.action, want, source);
  }
});
