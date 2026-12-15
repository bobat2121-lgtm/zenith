// ROUTE_NAMED, after the gate: the stub's page read and copied to the aux row (excerpt.js enrich), the aux claim's hold,
// order and payload (auxiliary.js auxClaim), promotion on an aux grade naming a covered company (submitAuxGrades), the
// Coverage regrade floored at the aux score and the "#T" check (lib.js normalizeGrade). The move of existing rows and
// parked rows out of the Coverage reads: test/reroute-named.test.js. Synthetic titles and own names on the catalog's
// real source keys; example.com URLs.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { hookJsonImports, zenithDb, newsDb, request, TOKENS } from "./helpers/worker-env.js";
import { insertNews } from "./helpers/aux-e2e.js";

hookJsonImports();
const { default: worker } = await import("../worker/src/index.js");
const { ingest } = await import("../worker/src/ingest.js");
const { ingestAux, normalizeAuxGrade, MAX_NAMES_FLAGS, promoteStatement } = await import("../worker/src/auxiliary.js");
const { enrich } = await import("../worker/src/excerpt.js");
const { normalizeGrade } = await import("../worker/src/lib.js");
const { setOwnNamesForTest } = await import("../worker/src/own-names.js");

const NAMES = {
  near_default: 60,
  context_sets: {},
  names: {
    ONDS: [{ phrase: "Synthondo Systems", case: "i" }],
    AGLT: [{ phrase: "Synthagile Bots", case: "i" }],
  },
  traps: {},
};
before(() => setOwnNamesForTest(NAMES));
after(() => setOwnNamesForTest(null));

const HOUR = 3_600_000, DAY = 86_400_000;
const iso = (msAgo) => new Date(Date.now() - msAgo).toISOString();
const PAGE = "https://example.com/ssen/substation";
const PAGE_HTML = `<html><head><title>SSEN connects a new substation</title></head><body><article>
<p>SSEN connected a new 132kV substation in the north of Scotland this week, finishing a two-year build on time.</p>
<p>The inspection contract for the line went to Synthondo Systems, which will fly its drones over the route every month.</p>
<p>The substation serves about 40,000 homes and two wind farms, the network operator said in its statement.</p>
</article></body></html>`;

function setup(extra = {}) {
  const news = newsDb();
  news.exec("ALTER TABLE items ADD COLUMN body TEXT");
  return { DB: zenithDb(), NEWS: news, ...TOKENS, ...extra };
}
const rows = (env, sql, ...a) => env.DB.rows(sql, ...a).map((x) => ({ ...x }));
const one = (env, sql, ...a) => rows(env, sql, ...a)[0];
const byTitle = (env, table, re) => rows(env, `SELECT * FROM ${table}`).find((x) => re.test(x.title));
function serve(routes) {
  const real = globalThis.fetch;
  globalThis.fetch = async (u) => {
    const hit = routes(String(u));
    return hit ? new Response(hit, { status: 200, headers: { "content-type": "text/html; charset=utf-8" } })
      : new Response("not found", { status: 404, headers: { "content-type": "text/html" } });
  };
  return () => { globalThis.fetch = real; };
}
const claimAux = async (env, body = { limit: 10, run_id: "run-a" }) => (await request(worker, env, "POST", "/v1/aux/claim", { role: "grader", body })).body;
const claimCov = async (env, body = { limit: 10, run_id: "run-c" }) => (await request(worker, env, "POST", "/v1/queue/claim", { role: "grader", body })).body;
const auxGrade = (item_id, over = {}) => ({ item_id, entity: "SSEN", score: 75, band: "digest", event_type: "contract", why: "SSEN picked a drone inspector.",
  reads_through: [], flags: ["reason:material"], confidence: 0.8, read_source: true, dup_of: null, covered_ticker: null, ...over });
const covGrade = (item_id, over = {}) => ({ item_id, score: 50, why: "Synthetic", read_source: true, confidence: 0.7, flags: ["reason:material"], ...over });
const feedIds = async (env, path) => (await request(worker, env, "GET", path, { role: "app" })).body.items.map((i) => i.item_id);

async function stubEnv(extra = {}) {
  const env = setup({ ROUTE_NAMED: "on", ...extra });
  insertNews(env.NEWS, [{ source_key: "ssen_news", title: "SSEN connects a new substation", url: PAGE, first_seen: iso(2 * HOUR) }]);
  await ingest(env);
  await ingestAux(env);
  return env;
}

test("BT-1: switch on: the stub's aux row waits for the page read; enrich reads the stub and copies its text; the claim names the body's covered companies", async () => {
  const env = await stubEnv();
  const stub = byTitle(env, "items", /substation/);
  assert.deepEqual([stub.state, stub.skip_reason, stub.excerpt_status], ["skipped", "not_named", null]);
  assert.equal((await claimAux(env)).items.length, 0, "held for the stub's page read");
  const restore = serve((u) => (u === PAGE ? PAGE_HTML : null));
  try { await enrich(env); } finally { restore(); }
  const read = byTitle(env, "items", /substation/);
  assert.equal(read.state, "skipped", "the read never touches the stub's state");
  assert.match(read.excerpt || "", /Synthondo Systems/);
  const twin = byTitle(env, "aux_items", /substation/);
  assert.equal(twin.excerpt, read.excerpt, "the stub's text copied to the aux row");
  assert.equal(twin.excerpt_status, read.excerpt_status);
  const claim = await claimAux(env);
  assert.equal(claim.items.length, 1);
  const it = claim.items[0];
  assert.deepEqual([it.coverage_subject, it.coverage_copy, it.role, it.body_names], [true, "none", stub.role, ["ONDS"]]);
  assert.equal(it.prior_grade, undefined);
});

test("BT-2: the hold ends after STUB_READ_HOLD_MINUTES; switch off: no hold, no payload field, the stub is not read", async () => {
  const env = await stubEnv();
  env.DB.db.prepare("UPDATE aux_items SET ingested_at = ?").run(iso(46 * 60_000));
  const claim = await claimAux(env);
  assert.equal(claim.items.length, 1, "past the hold");
  assert.equal(claim.items[0].body_names.length, 0, "no text yet: the title names nobody");
  const off = await stubEnv();
  const offEnv = { DB: off.DB, NEWS: off.NEWS, ...TOKENS };
  const c2 = await claimAux(offEnv);
  assert.equal(c2.items.length, 1, "off: no hold");
  for (const k of ["coverage_copy", "body_names", "prior_grade"]) assert.ok(!(k in c2.items[0]), k);
  let fetched = 0;
  const restore = serve(() => { fetched++; return PAGE_HTML; });
  try { await enrich(offEnv); } finally { restore(); }
  assert.equal(byTitle(off, "items", /substation/).excerpt_status, null, "off: the stub is not read");
});

test("BT-3: the aux feed shows a fresh gate-dropped row ungraded with the switch on, not with it off", async () => {
  const env = await stubEnv();
  const id = byTitle(env, "aux_items", /substation/).id;
  assert.ok((await feedIds(env, "/v1/aux/feed?order=newest")).includes(id));
  assert.ok(!(await feedIds({ DB: env.DB, NEWS: env.NEWS, ...TOKENS }, "/v1/aux/feed?order=newest")).includes(id));
});

test("PR-1: an aux grade flagged names:ONDS promotes the stub; the Coverage claim carries the aux grade; the regrade is floored at it; the aux card hides once Coverage grades", async () => {
  const env = await stubEnv();
  env.DB.db.prepare("UPDATE aux_items SET ingested_at = ?").run(iso(HOUR));
  const claim = await claimAux(env);
  const auxId = claim.items[0].item_id;
  const file = { claim_id: claim.claim_id, run_id: "run-a", grades: [auxGrade(auxId, { flags: ["reason:material", "names:ONDS"] })] };
  const res = await request(worker, env, "POST", "/v1/aux/grades", { role: "grader", body: file });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.deepEqual([res.body.accepted, res.body.promoted, res.body.names_no_stub], [1, [{ item_id: auxId, ticker: "ONDS" }], 0]);
  const g = one(env, "SELECT id FROM aux_grades WHERE item_id = ?", auxId);
  const stub = byTitle(env, "items", /substation/);
  assert.deepEqual([stub.state, stub.skip_reason, stub.ticker, stub.named, stub.named_via], ["pending", null, "ONDS", "ONDS", `aux:${g.id}`]);
  // A resubmit is a no-op.
  const again = await request(worker, env, "POST", "/v1/aux/grades", { role: "grader", body: file });
  assert.equal(again.body.already_accepted, 1);
  assert.equal(byTitle(env, "items", /substation/).named_via, `aux:${g.id}`);
  // Until Coverage grades the copy the aux card shows.
  assert.ok((await feedIds(env, "/v1/aux/feed?order=newest")).includes(auxId));
  const cov = await claimCov(env);
  const item = cov.items.find((i) => i.item_id === stub.id);
  assert.deepEqual([item.named, item.named_by, item.prior_aux_grade], ["ONDS", "aux", { entity: "SSEN", score: 75 }]);
  assert.ok(!("named_via" in item));
  const graded = await request(worker, env, "POST", "/v1/grades", { role: "grader", body: { claim_id: cov.claim_id, run_id: "run-c", grades: [covGrade(stub.id, { score: 50 })] } });
  assert.equal(graded.body.accepted, 1, JSON.stringify(graded.body));
  const cg = one(env, "SELECT g.score, g.band, g.flags FROM items i JOIN grades g ON g.id = i.grade_id WHERE i.id = ?", stub.id);
  assert.equal(cg.score, 75, "raise-first: never below the aux grade that promoted it");
  assert.ok(JSON.parse(cg.flags).includes("floor:aux_prior"));
  assert.ok(!(await feedIds(env, "/v1/aux/feed?order=newest")).includes(auxId), "Coverage shows it now: the aux card hides");
});

test("PR-2: names:<T> checks (covered, at most 3, never on a duplicate); a plain aux row with no stub counts names_no_stub; switch off never promotes", async () => {
  const base = auxGrade(1);
  const n = (flags, over = {}) => normalizeAuxGrade({ ...base, flags: ["reason:material", ...flags], ...over }, { named: true, item: { published: iso(HOUR), nm_first_seen: iso(HOUR) } });
  assert.equal(n(["names:ONDS"]).ok, true);
  assert.match(n(["names:ZZZQ"]).error, /covered ticker/);
  assert.match(n(["names:ONDS", "names:AGLT", "names:PL", "names:SATL"].slice(0, MAX_NAMES_FLAGS + 1)).error, /at most 3/);
  assert.equal(normalizeAuxGrade({ ...base, flags: ["reason:material", "names:ZZZQ"] }).ok, true, "switch off: not checked");
  assert.match(n(["late_first_sighting"]).error, /late_first_sighting does not apply/);
  const env = await stubEnv();
  env.DB.db.prepare("UPDATE items SET state = 'graded' WHERE skip_reason = 'not_named'").run(); // no stub to promote
  env.DB.db.prepare("UPDATE aux_items SET ingested_at = ?").run(iso(HOUR));
  const claim = await claimAux(env);
  const res = await request(worker, env, "POST", "/v1/aux/grades", { role: "grader", body: { claim_id: claim.claim_id, run_id: "run-a",
    grades: [auxGrade(claim.items[0].item_id, { flags: ["reason:material", "names:ONDS"] })] } });
  assert.deepEqual([res.body.accepted, res.body.promoted, res.body.names_no_stub], [1, [], 1]);
  const off = await stubEnv();
  const offEnv = { DB: off.DB, NEWS: off.NEWS, ...TOKENS };
  const c2 = await claimAux(offEnv);
  const r2 = await request(worker, offEnv, "POST", "/v1/aux/grades", { role: "grader", body: { claim_id: c2.claim_id, run_id: "run-a",
    grades: [auxGrade(c2.items[0].item_id, { flags: ["reason:material", "names:ONDS"] })] } });
  assert.equal(r2.body.accepted, 1);
  assert.ok(!("promoted" in r2.body));
  assert.equal(byTitle(off, "items", /substation/).state, "skipped");
});

test("NT-1: switch on: <id>#T only for a ticker the item names, its named column, or flag named_in_body; off: not checked", () => {
  const item = { id: 7, ticker: "ONDS", title: "SSEN picks Synthondo Systems drones", excerpt: null, named: "ONDS" };
  const names = (t, flags) => flags.includes("named_in_body") || String(item.named).split(",").includes(t);
  const g = covGrade(7, { score: 60 });
  assert.equal(normalizeGrade(g, item, "AGLT", null, null, {}).ok, true, "off");
  const bad = normalizeGrade(g, item, "AGLT", null, null, { alsoNamed: names });
  assert.equal(bad.ok, false);
  assert.match(bad.error, /^#AGLT: the item does not name AGLT/);
  assert.equal(normalizeGrade({ ...g, flags: ["reason:material", "named_in_body"] }, item, "AGLT", null, null, { alsoNamed: names }).ok, true);
  assert.equal(normalizeGrade(g, item, "ONDS", null, null, { alsoNamed: names }).ok, true);
});

test("NT-2: /v1/grades rejects a #T grade for a ticker the item does not name, switch on; accepts it switch off", async () => {
  for (const on of [true, false]) {
    const env = setup(on ? { ROUTE_NAMED: "on" } : {});
    insertNews(env.NEWS, [{ source_key: "ssen_news", title: "SSEN picks Synthondo Systems drones", first_seen: iso(HOUR) }]);
    await ingest(env);
    const claim = await claimCov(env);
    const id = claim.items[0].item_id;
    const res = await request(worker, env, "POST", "/v1/grades", { role: "grader", body: { claim_id: claim.claim_id, run_id: "run-c",
      grades: [covGrade(id, { score: 60 }), covGrade(`${id}#AGLT`, { score: 55 })] } });
    assert.equal(res.body.accepted, on ? 1 : 2, JSON.stringify(res.body));
    if (on) assert.match(res.body.rejected[0].error, /does not name AGLT/);
  }
});

test("NT-3: a coverage_program row: <id>#T for any T in its stored affects, named or not, switch on; a T outside them and every other row keep the rejection", async () => {
  // Unit: programAffects lifts the naming check for its tickers only.
  const item = { id: 9, ticker: "RCAT", title: "[RCAT/AXON] Department funds counter-drone systems", excerpt: null, named: null };
  const names = (t, flags) => flags.includes("named_in_body") || String(item.named ?? "").split(",").includes(t);
  const g = covGrade(9, { score: 80 });
  assert.equal(normalizeGrade(g, item, "AXON", null, null, { alsoNamed: names, programAffects: ["RCAT", "AXON"] }).ok, true);
  assert.match(normalizeGrade(g, item, "PUSA", null, null, { alsoNamed: names, programAffects: ["RCAT", "AXON"] }).error, /^#PUSA: the item does not name PUSA/);
  assert.match(normalizeGrade(g, item, "AXON", null, null, { alsoNamed: names }).error, /^#AXON: the item does not name AXON/, "no programAffects: rejected as before");
  // End to end, on a catalog coverage_program key: the title names no covered company.
  const COVERED = (await import("../worker/src/covered.json", { with: { type: "json" } })).default;
  const key = Object.keys(COVERED.counterparty).find((k) => COVERED.counterparty[k].coverage_program === true && COVERED.counterparty[k].affects.includes("AXON"));
  const env = setup({ ROUTE_NAMED: "on" });
  insertNews(env.NEWS, [{ source_key: key, title: "[RCAT/PUSA/AXON] Department funds counter-drone interceptors", first_seen: iso(HOUR) },
    { source_key: "ssen_news", title: "SSEN picks Synthondo Systems drones", first_seen: iso(HOUR) }]);
  await ingest(env);
  const claim = await claimCov(env);
  const prog = claim.items.find((i) => i.source_key === key).item_id, other = claim.items.find((i) => i.source_key === "ssen_news").item_id;
  const res = await request(worker, env, "POST", "/v1/grades", { role: "grader", body: { claim_id: claim.claim_id, run_id: "run-c",
    grades: [covGrade(prog, { score: 70 }), covGrade(`${prog}#AXON`, { score: 82 }), covGrade(`${prog}#PUSA`, { score: 78 }), covGrade(`${prog}#UMAC`, { score: 75 }),
      covGrade(other, { score: 60 }), covGrade(`${other}#AGLT`, { score: 55 })] } });
  assert.equal(res.body.accepted, 4, JSON.stringify(res.body));
  assert.deepEqual(res.body.rejected.map((r) => r.item_id).sort(), [`${other}#AGLT`, `${prog}#UMAC`].sort(), "UMAC is outside the row's stored affects; AGLT is not named");
  assert.match(res.body.rejected.find((r) => r.item_id === `${prog}#UMAC`).error, /does not name UMAC/);
});

test("PR-3: covered_name promotes too; a promoted copy later skipped shows its covered aux card again", async () => {
  const env = await stubEnv();
  env.DB.db.prepare("UPDATE aux_items SET ingested_at = ?").run(iso(HOUR));
  const claim = await claimAux(env);
  const auxId = claim.items[0].item_id;
  const res = await request(worker, env, "POST", "/v1/aux/grades", { role: "grader", body: { claim_id: claim.claim_id, run_id: "run-a",
    grades: [auxGrade(auxId, { entity: "Synthondo Systems", score: null, band: "covered", event_type: "covered", flags: ["reason:covered_name"], covered_ticker: "ONDS" })] } });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.deepEqual(res.body.promoted, [{ item_id: auxId, ticker: "ONDS" }]);
  const stub = byTitle(env, "items", /substation/);
  assert.deepEqual([stub.state, stub.ticker, stub.grade_id], ["pending", "ONDS", null]);
  // Coverage gives up on the copy: the covered aux card is the only place the item shows, so it shows.
  env.DB.db.prepare("UPDATE items SET state = 'skipped', skip_reason = 'grading_failed' WHERE id = ?").run(stub.id);
  assert.ok((await feedIds(env, "/v1/aux/feed?order=newest")).includes(auxId));
});

test("PR-4: the promotion finds a gated story copy behind a plain canonical; never an owner-moved stub; a second promotion is a no-op", async () => {
  const env = setup({ ROUTE_NAMED: "on" });
  const db = env.DB.db;
  const now = iso(0);
  db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, nm_first_seen, ingested_at, state, skip_reason, role, named)
    VALUES (?, 'ssen_news', 'ONDS', ?, ?, ?, ?, 'skipped', 'not_named', 'customer', '')`).run(11, "https://example.com/copy", "SSEN copy", now, now);
  db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, nm_first_seen, ingested_at, state, skip_reason, role, named, named_via)
    VALUES (?, 'ssen_news', 'ONDS', ?, ?, ?, ?, 'skipped', 'not_named', 'customer', '', 'owner:moved')`).run(12, "https://example.com/moved", "SSEN moved", now, now);
  const aux = (nm, extra = "") => db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, nm_first_seen, ingested_at, state${extra ? ", story_of" : ""})
    VALUES (?, 'syn_plain', 'syn_plain', 'Synthco', 'public', ?, 'Synthco story', ?, ?, ${extra ? "'skipped', ?" : "'pending'"})`).run(nm, `https://example.com/a${nm}`, now, now, ...(extra ? [extra] : [])).lastInsertRowid;
  const canon = Number(aux(10));
  aux(11, canon);
  const moved = Number(aux(12));
  db.prepare("INSERT INTO aux_grades (item_id, run_id, entity, score, band, why, flags, graded_at) VALUES (?, 'run-a', 'Synthco', 75, 'digest', 'w', '[]', ?)").run(canon, now);
  db.prepare("INSERT INTO aux_grades (item_id, run_id, entity, score, band, why, flags, graded_at) VALUES (?, 'run-a', 'Synthco', 75, 'digest', 'w', '[]', ?)").run(moved, now);
  const run = (nm, itemId) => promoteStatement(env.DB, { nmRowid: nm, ticker: "ONDS", named: "ONDS", itemId, runId: "run-a" }).run();
  assert.equal((await run(10, canon)).meta.changes, 1, "the canonical has no stub of its own: its held story copy's stub is promoted");
  const copy = one(env, "SELECT * FROM items WHERE nm_rowid = 11");
  assert.deepEqual([copy.state, copy.named_via], ["pending", `aux:${one(env, "SELECT id FROM aux_grades WHERE item_id = ?", canon).id}`]);
  assert.equal((await run(10, canon)).meta.changes, 0, "promotion is sticky: no second promotion");
  assert.equal((await run(12, moved)).meta.changes, 0, "an owner-moved stub stays on Auxiliary");
  assert.equal(one(env, "SELECT state FROM items WHERE nm_rowid = 12").state, "skipped");
});

test("BT-4: when the page fails for good the stub's feed summary is its final text, and the aux row gets it", async () => {
  const env = setup({ ROUTE_NAMED: "on" });
  // A summary (200-1499 characters): kept as the fallback, the page is read first.
  const summary = "SSEN says the substation work finished on time and the line inspection contract went to a drone company. "
    + "The network operator connected the new 132kV site to two wind farms and about 40,000 homes in the north of Scotland. "
    + "Monthly flights over the route start next spring, the operator said.";
  insertNews(env.NEWS, [{ source_key: "ssen_news", title: "SSEN connects a new substation", url: PAGE, first_seen: iso(2 * HOUR), body: `<p>${summary}</p>` }]);
  await ingest(env);
  await ingestAux(env);
  const restore = serve(() => null);
  try {
    for (let i = 0; i < 4 && byTitle(env, "items", /substation/).excerpt_status == null; i++) {
      await enrich(env);
      env.DB.db.prepare("UPDATE items SET excerpt_next_at = ?").run(iso(60_000));
    }
  } finally { restore(); }
  const stub = byTitle(env, "items", /substation/);
  assert.ok(stub.excerpt_status != null, "the stub's read ended");
  const twin = byTitle(env, "aux_items", /substation/);
  assert.ok(String(stub.excerpt).includes(summary), "the feed summary is the stub's final text");
  assert.deepEqual([twin.excerpt, twin.excerpt_status], [stub.excerpt, stub.excerpt_status]);
  assert.equal(stub.state, "skipped");
});

test("PR-5: a row with its own Coverage row never promotes a story copy: not when that row is owner-moved, already promoted or live", async () => {
  const env = setup({ ROUTE_NAMED: "on" });
  const db = env.DB.db;
  const now = iso(0);
  const item = (nm, state, skip, via) => db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, nm_first_seen, ingested_at, state, skip_reason, role, named, named_via)
    VALUES (?, 'ssen_news', 'ONDS', ?, ?, ?, ?, ?, ?, 'customer', '', ?)`).run(nm, `https://example.com/i${nm}`, `SSEN ${nm}`, now, now, state, skip, via);
  const aux = (nm, storyOf = null) => Number(db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, nm_first_seen, ingested_at, state, story_of)
    VALUES (?, 'syn_plain', 'syn_plain', 'Synthco', 'public', ?, 'Synthco story', ?, ?, ?, ?)`).run(nm, `https://example.com/a${nm}`, now, now, storyOf ? "skipped" : "pending", storyOf).lastInsertRowid);
  const grade = (id, run) => db.prepare("INSERT INTO aux_grades (item_id, run_id, entity, score, band, why, flags, graded_at) VALUES (?, ?, 'Synthco', 75, 'digest', 'w', '[]', ?)").run(id, run, now);
  const run = (nm, itemId, runId) => promoteStatement(env.DB, { nmRowid: nm, ticker: "ONDS", named: "ONDS", itemId, runId }).run();
  // (1) owner-moved canonical with a gated story copy.
  item(12, "skipped", "not_named", "owner:moved"); item(13, "skipped", "not_named", null);
  const c1 = aux(12); aux(13, c1); grade(c1, "run-a");
  assert.equal((await run(12, c1, "run-a")).meta.changes, 0, "the owner-moved story stays on Auxiliary");
  assert.equal(one(env, "SELECT state FROM items WHERE nm_rowid = 13").state, "skipped");
  // (2) already promoted and graded, regraded in a new run.
  item(20, "graded", null, "aux:1"); item(21, "skipped", "not_named", null);
  const c2 = aux(20); aux(21, c2); grade(c2, "run-b");
  assert.equal((await run(20, c2, "run-b")).meta.changes, 0, "never a second Coverage copy");
  assert.equal(one(env, "SELECT state FROM items WHERE nm_rowid = 21").state, "skipped");
  // (3) a live Coverage row (a rival kept at ingest).
  item(30, "graded", null, null); item(31, "skipped", "not_named", null);
  const c3 = aux(30); aux(31, c3); grade(c3, "run-c");
  assert.equal((await run(30, c3, "run-c")).meta.changes, 0);
  // A canonical with no Coverage row still finds its story copy (PR-4).
  item(41, "skipped", "not_named", null);
  const c4 = aux(40); aux(41, c4); grade(c4, "run-d");
  assert.equal((await run(40, c4, "run-d")).meta.changes, 1);
});

test("AC-1: the aux claim prints a prior Coverage grade only for a moved row, never for a shown graded twin; a scoreless aux grade is no prior aux grade", async () => {
  const env = await stubEnv();
  // The Coverage copy is shown and graded (a twin that was never moved).
  env.DB.db.prepare("UPDATE items SET state = 'pending', skip_reason = NULL, named = 'ONDS' WHERE skip_reason = 'not_named'").run();
  const cov = await claimCov(env);
  const stub = byTitle(env, "items", /substation/);
  const g = await request(worker, env, "POST", "/v1/grades", { role: "grader", body: { claim_id: cov.claim_id, run_id: "run-c", grades: [covGrade(stub.id, { score: 78 })] } });
  assert.equal(g.body.accepted, 1, JSON.stringify(g.body));
  const claim = await claimAux(env);
  const it = claim.items.find((i) => i.title === stub.title);
  assert.equal(it.coverage_copy, "shown");
  assert.ok(!("prior_grade" in it), "not moved: no prior Coverage grade");
  // A covered_name promotion (no score): the Coverage claim carries no prior aux grade.
  const env2 = await stubEnv();
  env2.DB.db.prepare("UPDATE aux_items SET ingested_at = ?").run(iso(HOUR));
  const c2 = await claimAux(env2);
  const auxId = c2.items[0].item_id;
  await request(worker, env2, "POST", "/v1/aux/grades", { role: "grader", body: { claim_id: c2.claim_id, run_id: "run-a",
    grades: [auxGrade(auxId, { entity: "Synthondo Systems", score: null, band: "covered", event_type: "covered", flags: ["reason:covered_name"], covered_ticker: "ONDS" })] } });
  const cc = await claimCov(env2);
  const ci = cc.items.find((i) => i.item_id === byTitle(env2, "items", /substation/).id);
  assert.equal(ci.named_by, "aux");
  assert.ok(!("prior_aux_grade" in ci));
});
