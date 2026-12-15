// ROUTE_NAMED: the ingest name gate (ingest.js nameGate, nameExempt, coverageOwner, storedOwner), ingest end to
// end with the switch on and off, decide-once ownership after a rollback, the valve guard (auxiliary.js
// namedOrphans) and the rescue with stored ownership. Synthetic titles and own names (setOwnNamesForTest) on the
// catalog's real source keys; example.com URLs.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { hookJsonImports, zenithDb, newsDb } from "./helpers/worker-env.js";
import { insertNews } from "./helpers/aux-e2e.js";

hookJsonImports();
const ingestMod = await import("../worker/src/ingest.js");
const { routeFor, nameGate, nameExempt, coverageOwner, storedOwner, routeRow, TAG_OUTSIDE, ingest } = ingestMod;
const { ingestAux, namedOrphans } = await import("../worker/src/auxiliary.js");
const { rescueSkipped } = await import("../worker/src/budget.js");
const { setOwnNamesForTest } = await import("../worker/src/own-names.js");
const COVERED = (await import("../worker/src/covered.json", { with: { type: "json" } })).default;
const CP = COVERED.counterparty;

const NAMES = {
  near_default: 60,
  context_sets: {},
  names: {
    ONDS: [{ phrase: "Synthondo Systems", case: "i" }],
    AGLT: [{ phrase: "Synthagile Bots", case: "i" }],
    SERV: [{ phrase: "Synthserve Robots", case: "i" }],
    SATL: [{ phrase: "Synthsat Orbital", case: "i" }],
    PL: [{ phrase: "Synthplanet Imaging", case: "i" }],
    BOT: [{ phrase: "Synthbot Fund", case: "i" }],
  },
  traps: {},
};
before(() => setOwnNamesForTest(NAMES));
after(() => setOwnNamesForTest(null));

const DAY = 86_400_000, HOUR = 3_600_000;
const iso = (msAgo) => new Date(Date.now() - msAgo).toISOString();
const row = (source_key, title, extra = {}) => ({ source_key, title, url: `https://example.com/${source_key}/${encodeURIComponent(title)}`, nm_rowid: 1, ...extra });
const gate = (r, on = true) => nameGate(r, CP[r.source_key], routeFor(r, CP[r.source_key]), { on });

test("RN-1: switch off, nameGate returns the very route routeFor gives, for every counterparty key", () => {
  for (const key of Object.keys(CP)) {
    for (const title of ["Partner signs a deal", "[SERV] Partner adds couriers", "Synthondo Systems wins"]) {
      const r = row(key, title);
      const route = routeFor(r, CP[key]);
      assert.equal(nameGate(r, CP[key], route, { on: false }), route, key);
      assert.deepEqual(routeRow(r), routeRow(r, { on: false }), key);
      assert.deepEqual(coverageOwner(r), coverageOwner(r, { on: false }), key);
    }
  }
});

test("RN-2: switch on: a customer, relationship or rival row that names no affected company is not_named; naming it keeps it on Coverage", () => {
  const cust = gate(row("ssen_news", "SSEN connects a new substation"));
  assert.deepEqual([cust.ticker, cust.skip, cust.named], ["ONDS", "not_named", ""]);
  const named = gate(row("ssen_news", "SSEN picks Synthondo Systems drones"));
  assert.deepEqual([named.ticker, named.skip, named.named], ["ONDS", null, "ONDS"]);
  // A rival row: the name gate replaces the key-account skip.
  const off = routeFor(row("neura", "NEURA ships a humanoid"), CP.neura);
  assert.equal(off.skip, "rival_no_key_account");
  assert.equal(gate(row("neura", "NEURA ships a humanoid")).skip, "not_named");
  assert.deepEqual([gate(row("neura", "NEURA and Synthagile Bots compare notes")).skip, gate(row("neura", "NEURA and Synthagile Bots compare notes")).named], [null, "AGLT"]);
  // The feed lead counts too (title + body).
  assert.equal(gate(row("ssen_news", "SSEN update", { body: "<p>The order went to Synthondo Systems.</p>" })).skip, null);
  const own = coverageOwner(row("ssen_news", "SSEN connects a new substation"), { on: true });
  assert.deepEqual(own, { owns: false, dropped: "not_named", affects: ["ONDS"] });
  assert.deepEqual(coverageOwner(row("ssen_news", "SSEN picks Synthondo Systems drones"), { on: true }), { owns: true });
});

test("RN-3: ticker choice among named tickers: routeCounterparty's pick when named, else the first named affected ticker", () => {
  assert.deepEqual(CP.fedreg_fcc_space.affects, ["PL", "SATL"]);
  const r = gate(row("fedreg_fcc_space", "Order on Synthsat Orbital licence"));
  assert.deepEqual([r.ticker, r.skip, r.named], ["SATL", null, "SATL"]);
  const both = gate(row("fedreg_fcc_space", "Synthplanet Imaging and Synthsat Orbital licences"));
  assert.deepEqual([both.skip, both.named], [null, "PL,SATL"]);
});

test("RN-4: exemptions: a holding key, a holdings ticker's row naming exactly one holding, an FPDS record", () => {
  const [holdKey] = Object.keys(COVERED.holdings.BOT.keys).filter((k) => CP[k]);
  assert.ok(holdKey, "a holding key that is a counterparty key");
  assert.equal(nameExempt(row(holdKey, "Opens a new lab"), CP[holdKey]), "holding");
  assert.equal(gate(row(holdKey, "Opens a new lab")).skip, null);
  const [short] = Object.keys(COVERED.holdings.BOT.names);
  assert.equal(nameExempt(row("bot_rel", `${short} opens a new lab`), CP.bot_rel), "holding");
  assert.equal(gate(row("bot_rel", `${short} opens a new lab`)).exempt, "holding");
  assert.equal(gate(row("bot_rel", "A fund note")).skip, "not_named", "a bot_rel row naming no holding and not the fund");
  assert.equal(nameExempt(row("fpds_aglt", "AWARD 123 to A VENDOR"), CP.fpds_aglt), "fpds");
  assert.equal(gate(row("fpds_aglt", "AWARD 123 to A VENDOR")).skip, null);
});

test("RN-4b: program exemption: a coverage_program row naming no affected company stays on Coverage; without the flag it is not_named", () => {
  // A made-up program key and entry (pn_test), then a catalog key the sync marks coverage_program.
  const cp = { role: "program", affects: ["RCAT", "PUSA", "UMAC", "AXON"], coverage_program: true };
  const r = row("pn_test", "[RCAT/PUSA/AXON] Department announces new drone program pathways");
  assert.equal(nameExempt(r, cp), "program");
  const on = nameGate(r, cp, routeFor(r, cp), { on: true });
  assert.deepEqual([on.ticker, on.skip, on.exempt, on.named], ["RCAT", null, "program", undefined]);
  // programRoute: the leading tag is stripped (its "AXON" is never a company-term match) and narrows the affects.
  assert.equal(on.affects, "RCAT,PUSA,AXON");
  const counter = routeFor(row("pn_test", "[AXON/PUSA] Department funds counter-drone interceptors"), cp);
  assert.deepEqual([counter.ticker, counter.affects, counter.skip], ["AXON", "AXON,PUSA", null], "tag order decides with no company named");
  const untagged = routeFor(row("pn_test", "Department announces a drone program"), cp);
  assert.deepEqual([untagged.ticker, untagged.affects, untagged.skip], ["RCAT", "RCAT,PUSA,UMAC,AXON", null], "no tag: all affects, never skipped");
  const plain = { role: "program", affects: ["RCAT", "PUSA", "AXON"] };
  assert.equal(nameExempt(r, plain), null);
  assert.equal(nameGate(r, plain, routeFor(r, plain), { on: true }).skip, "not_named", "the same row from a program source without the flag");
  const [key] = Object.keys(CP).filter((k) => CP[k].coverage_program === true);
  assert.ok(key, "the catalog has a coverage_program key");
  const cat = row(key, "[RCAT/PUSA/UMAC/DPRO/ONDS] Department opens a drone competition");
  assert.equal(gate(cat).exempt, "program");
  assert.deepEqual(coverageOwner(cat, { on: true }), { owns: true });
  assert.deepEqual(storedOwner(cat, null, { on: true }), { owns: true });
});

test("RN-5: a tag_affects row tagged through a partner alias is not_named; through its own name it stays; TAG_OUTSIDE is untouched", () => {
  const partner = gate(row("widenet_covered", "[SERV] Delivery partner adds 2,000 couriers", { body: "The delivery app grows its fleet." }));
  assert.deepEqual([partner.ticker, partner.skip, partner.affects], ["SERV", "not_named", "SERV"]);
  assert.deepEqual(coverageOwner(row("widenet_covered", "[SERV] Delivery partner adds 2,000 couriers"), { on: true }).affects, ["SERV"]);
  const ownName = gate(row("widenet_covered", "[SERV] Partner deploys Synthserve Robots"));
  assert.deepEqual([ownName.skip, ownName.named], [null, "SERV"]);
  const outside = gate(row("widenet_covered", "[ZZZ] Unrelated"));
  assert.equal(outside.skip, TAG_OUTSIDE);
  assert.deepEqual(coverageOwner(row("widenet_covered", "[ZZZ] Unrelated"), { on: true }), { owns: true });
});

test("RN-6: storedOwner: a stored gate stub is Auxiliary's whatever routing says now; any other stored row is Coverage's", () => {
  const r = row("ssen_news", "SSEN picks Synthondo Systems drones");
  assert.deepEqual(storedOwner(r, { state: "skipped", skip_reason: "not_named" }), { owns: false, dropped: "not_named", affects: ["ONDS"] });
  assert.deepEqual(storedOwner(row("ssen_news", "SSEN connects"), { state: "skipped", skip_reason: "stale_on_arrival" }), { owns: true });
  assert.deepEqual(storedOwner(row("ssen_news", "SSEN connects"), { state: "graded", skip_reason: null }), { owns: true });
  assert.deepEqual(storedOwner(row("ssen_news", "SSEN connects"), null, { on: true }), coverageOwner(row("ssen_news", "SSEN connects"), { on: true }));
});

// --- end to end -------------------------------------------------------------------------------------------
function setup() {
  const news = newsDb();
  news.exec("ALTER TABLE items ADD COLUMN body TEXT");
  return { DB: zenithDb(), NEWS: news };
}
const rows = (env, sql, ...a) => env.DB.rows(sql, ...a).map((x) => ({ ...x }));
const byTitle = (env, table, re) => rows(env, `SELECT * FROM ${table}`).find((x) => re.test(x.title));

test("RN-7: ingest e2e, switch on: a not_named row is a Coverage stub and a pending coverage-subject aux row; a named row is Coverage only; a holding row stays; a late record naming nobody is admitted record_late on Auxiliary", async () => {
  const env = { ...setup(), ROUTE_NAMED: "on" };
  const [holdKey] = Object.keys(COVERED.holdings.BOT.keys).filter((k) => CP[k]);
  insertNews(env.NEWS, [
    { source_key: "ssen_news", title: "SSEN connects a new substation", first_seen: iso(3 * HOUR) },
    { source_key: "ssen_news", title: "SSEN picks Synthondo Systems drones", first_seen: iso(2 * HOUR) },
    { source_key: holdKey, title: "Holding opens a new lab", first_seen: iso(2 * HOUR) },
    { source_key: "fedreg_fcc_space", title: "Spectrum rule for small operators", first_seen: iso(HOUR), published: iso(HOUR + 60 * DAY) },
  ]);
  await ingest(env);
  await ingestAux(env);
  const stub = byTitle(env, "items", /substation/);
  assert.deepEqual([stub.state, stub.skip_reason, stub.ticker, stub.named, stub.named_via], ["skipped", "not_named", "ONDS", "", null]);
  const twin = byTitle(env, "aux_items", /substation/);
  assert.deepEqual([twin.state, twin.coverage_subject, twin.affects], ["pending", 1, "ONDS"]);
  const named = byTitle(env, "items", /Synthondo/);
  assert.deepEqual([named.state, named.named, named.named_via], ["pending", "ONDS", "title"]);
  assert.equal(byTitle(env, "aux_items", /Synthondo/), undefined, "Coverage only");
  const held = byTitle(env, "items", /new lab/);
  assert.deepEqual([held.state, held.skip_reason, held.named], ["pending", null, null], "exempt: not tested");
  assert.equal(byTitle(env, "aux_items", /new lab/), undefined);
  const rec = byTitle(env, "items", /Spectrum rule/);
  assert.deepEqual([rec.state, rec.skip_reason], ["skipped", "not_named"]);
  const recAux = byTitle(env, "aux_items", /Spectrum rule/);
  assert.deepEqual([recAux.state, recAux.admit, recAux.coverage_subject], ["pending", "record_late", 1], "Coverage's record rule on Auxiliary");
  assert.ok(rows(env, "SELECT value FROM meta WHERE key = 'route_named_since'")[0]?.value, "decide-once mode recorded");
  // Nothing on both tabs, nothing on neither.
  for (const r of rows(env, "SELECT i.nm_rowid, i.state AS cs, i.skip_reason AS cr, a.state AS ast FROM items i LEFT JOIN aux_items a ON a.nm_rowid = i.nm_rowid")) {
    const covLive = r.cs !== "skipped";
    assert.ok(covLive !== (r.ast != null && r.ast !== "skipped"), JSON.stringify(r));
  }
});

test("RN-8: ingest e2e, switch off: no row is tested (named NULL), the rival skip and the routing are today's, no meta key", async () => {
  const env = setup();
  insertNews(env.NEWS, [
    { source_key: "ssen_news", title: "SSEN connects a new substation", first_seen: iso(3 * HOUR) },
    { source_key: "neura", title: "NEURA ships a humanoid", first_seen: iso(2 * HOUR) },
  ]);
  await ingest(env);
  await ingestAux(env);
  const cov = rows(env, "SELECT title, state, skip_reason, named, named_via FROM items ORDER BY nm_rowid").filter((x) => !/earlier poll/.test(x.title));
  assert.deepEqual(cov, [
    { title: "SSEN connects a new substation", state: "pending", skip_reason: null, named: null, named_via: null },
    { title: "NEURA ships a humanoid", state: "skipped", skip_reason: "rival_no_key_account", named: null, named_via: null },
  ]);
  assert.deepEqual(rows(env, "SELECT title FROM aux_items WHERE title NOT LIKE '%earlier poll%'").map((x) => x.title), ["NEURA ships a humanoid"]);
  assert.deepEqual(rows(env, "SELECT key FROM meta WHERE key = 'route_named_since'"), []);
});

test("RN-9: decide once: flip on, ingest Coverage only, flip off, ingest Auxiliary: the stub gets its aux row, no row is on both tabs, and the aux scan never passes nm_cursor", async () => {
  const base = setup();
  insertNews(base.NEWS, [
    { source_key: "ssen_news", title: "SSEN connects a new substation", first_seen: iso(3 * HOUR) },
    { source_key: "ssen_news", title: "SSEN picks Synthondo Systems drones", first_seen: iso(2 * HOUR) },
  ]);
  await ingest({ ...base, ROUTE_NAMED: "on" });
  // Rows Coverage has not stored yet.
  insertNews(base.NEWS, [{ source_key: "ssen_news", title: "SSEN later news", first_seen: iso(HOUR) }]);
  const off = { ...base };
  const r = await ingestAux(off);
  const nmCursor = Number(rows(base, "SELECT value FROM meta WHERE key = 'nm_cursor'")[0].value);
  assert.equal(r.cursor, nmCursor, "the aux scan stops at Coverage's cursor");
  assert.equal(Number(rows(base, "SELECT value FROM meta WHERE key = 'aux_nm_cursor'")[0].value), nmCursor);
  assert.equal(byTitle(base, "aux_items", /later news/), undefined, "not scanned before Coverage stores it");
  assert.equal(byTitle(base, "aux_items", /substation/)?.state, "pending", "the stub's aux row, switch off");
  assert.equal(byTitle(base, "aux_items", /Synthondo/), undefined, "the named row stays Coverage's");
  // Coverage (off) stores the later row as today; then aux leaves it to Coverage.
  await ingest(off);
  await ingestAux(off);
  assert.equal(byTitle(base, "items", /later news/).state, "pending");
  assert.equal(byTitle(base, "aux_items", /later news/), undefined);
});

test("RN-10: the valve guard stores a recent stub's aux row through the gated path (muted, stale); a stub above the aux cursor is untouched", async () => {
  const env = setup();
  env.DB.db.prepare("INSERT INTO source_prefs (source_key, action, updated_at) VALUES ('ssen_news', 'mute', ?)").run(iso(0));
  insertNews(env.NEWS, [
    { source_key: "ssen_news", title: "SSEN muted news", first_seen: iso(3 * HOUR) },
    { source_key: "fedreg_fcc_space", title: "Spectrum note, old", first_seen: iso(2 * HOUR), published: iso(2 * HOUR + 200 * DAY) },
  ]);
  // Auxiliary scans first with the switch off: Coverage owned both rows then, so nothing is stored.
  await ingestAux(env);
  assert.equal(rows(env, "SELECT COUNT(*) AS n FROM aux_items WHERE title NOT LIKE '%earlier poll%'")[0].n, 0);
  // The flip: Coverage stores them as stubs, then the guard copies them.
  await ingest({ ...env, ROUTE_NAMED: "on" });
  const stubs = rows(env, "SELECT nm_rowid FROM items WHERE skip_reason = 'not_named' ORDER BY nm_rowid").map((x) => x.nm_rowid);
  assert.equal(stubs.length, 2);
  const low = await namedOrphans(env.DB, env.NEWS, { cursor: stubs[0] - 1 });
  assert.equal(low, null, "a stub above the aux cursor is the main scan's, not the guard's");
  const r = await ingestAux({ ...env, ROUTE_NAMED: "on" });
  assert.deepEqual([r.named_orphans.found, r.named_orphans.inserted], [2, 2]);
  assert.deepEqual([byTitle(env, "aux_items", /muted/).state, byTitle(env, "aux_items", /muted/).skip_reason], ["skipped", "muted_source"]);
  assert.deepEqual([byTitle(env, "aux_items", /old/).state, byTitle(env, "aux_items", /old/).skip_reason], ["skipped", "stale_on_arrival"]);
  const again = await ingestAux(env);
  assert.equal(again.named_orphans, undefined, "nothing left: no write");
});

test("RN-11: rescue kind=both with the switch on runs on stored ownership; a pre-flip stale row is still rescued on Coverage; a not_named stub never is", async () => {
  const env = setup();
  insertNews(env.NEWS, [
    { source_key: "ssen_news", title: "SSEN old feature", first_seen: iso(3 * HOUR), published: iso(3 * HOUR + 30 * DAY) },
  ]);
  await ingest(env);
  assert.equal(byTitle(env, "items", /old feature/).skip_reason, "stale_on_arrival");
  insertNews(env.NEWS, [{ source_key: "ssen_news", title: "SSEN connects a new substation", first_seen: iso(2 * HOUR), published: iso(2 * HOUR + 30 * DAY) }]);
  const on = { ...env, ROUTE_NAMED: "on" };
  await ingest(on);
  await ingestAux(on);
  const since = iso(40 * DAY).slice(0, 10);
  const r = await rescueSkipped(on, { since, kind: "both", fit: "all", dry_run: true });
  assert.equal(r.error, undefined);
  const picked = r.items.map((x) => [x.kind, x.title]);
  assert.ok(picked.some(([k, t]) => k === "coverage" && /old feature/.test(t)), JSON.stringify(picked));
  assert.ok(!picked.some(([k, t]) => k === "coverage" && /substation/.test(t)), "a not_named stub is never requeued on Coverage");
  assert.ok(picked.some(([k, t]) => k === "aux" && /substation/.test(t)), "its stale aux copy is Auxiliary's to rescue");
});

test("RN-12: the ledger valve check counts not_named stubs on neither tab (no aux row after an hour, or an aux row skipped for another reason), by reason; warn, never red", async () => {
  const { runChecks, CHECKS } = await import("../worker/src/ledger-checks.js");
  assert.ok(CHECKS.includes("named_valve"));
  const env = setup();
  const add = (nm, at, title) => env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, nm_first_seen, ingested_at, state, skip_reason, role)
    VALUES (?, 'ssen_news', 'ONDS', ?, ?, ?, ?, 'skipped', 'not_named', 'customer')`).run(nm, `https://example.com/${nm}`, title, at, at);
  const aux = (nm, state, reason) => env.DB.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, nm_first_seen, ingested_at, state, skip_reason, coverage_subject)
    VALUES (?, 'ssen_news', 'ssen_news', 'SSEN', 'public', ?, 't', ?, ?, ?, ?, 1)`).run(nm, `https://example.com/${nm}`, iso(DAY), iso(DAY), state, reason);
  add(1, iso(2 * HOUR), "no aux row, old enough");
  add(2, iso(10 * 60_000), "no aux row, fresh");
  add(3, iso(DAY), "aux grading_failed"); aux(3, "skipped", "grading_failed");
  add(4, iso(DAY), "aux muted"); aux(4, "skipped", "muted_source");
  add(5, iso(DAY), "aux pending"); aux(5, "pending", null);
  add(6, iso(20 * DAY), "too old");
  const r = await runChecks(env, { dry: true });
  const v = r.rows.find((x) => x.check_id === "named_valve");
  assert.deepEqual([v.status, v.value, v.expect, v.detail], ["warn", 2, 0, { by_reason: { grading_failed: 1, no_aux_row: 1 } }]);
  const empty = await runChecks(setup(), { dry: true });
  assert.deepEqual(empty.rows.find((x) => x.check_id === "named_valve").status, "ok");
});
