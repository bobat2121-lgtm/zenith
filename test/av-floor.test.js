// The state vehicle authorization floor (core.md 4.2.6 and section 6, auxiliary.md section 3): raise-only, flag
// floor:av_authorization, 80. Both APIs hold a row of the two state sources to it by source key, flagged or not, and
// never let a mark hide one (worker/src/av-report.js). Synthetic rows only (example.com URLs, made-up names and counts).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { hookJsonImports, zenithDb, TOKENS, request } from "./helpers/worker-env.js";
import { cliHarness } from "./helpers/grader-cli.js";

hookJsonImports();
const { default: worker } = await import("../worker/src/index.js");
const { CORE, AUX_RUBRIC, COMPANIES } = await import("../worker/src/rubric.generated.js");
const { parseFloors, normalizeGrade } = await import("../worker/src/lib.js");
const { normalizeAuxGrade, AUX_FLOORS } = await import("../worker/src/auxiliary.js");
const { AV_FLOOR, AV_REPORT_KEYS, isAvReport, avFloorOf, avFloorDue } = await import("../worker/src/av-report.js");
const { ruleIndex } = await import("../worker/src/rule-ids.js");
const { storyKeys, titleKeyable } = await import("../worker/src/story.js");
const { default: COVERED } = await import("../worker/src/covered.json");
const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const GRADER = read("../grader/GRADER.md").replace(/\s+/g, " ");

const FLOORS = parseFloors(CORE);
const FLAG = `floor:${AV_FLOOR}`;
const [TX, CA] = AV_REPORT_KEYS;
const DAY = 86_400_000;
const iso = (msAgo = 0) => new Date(Date.now() - msAgo).toISOString();
const [T, T2] = COVERED.counterparty[TX].affects;
const between = (md, from, to) => { const i = md.indexOf(from); assert.ok(i >= 0, from); const j = md.indexOf(to, i + from.length); assert.ok(j > i, to); return md.slice(i, j); };
const CORE_SEC = between(CORE, "#### 4.2.6 State vehicle authorization reports", "### 4.3 ");
const AUX_SEC = between(AUX_RUBRIC, "### State vehicle authorization reports", "## 4. Stage");

// --- The rubric --------------------------------------------------------------------------------------------------
test("the floor table carries av_authorization at 80, a plain minimum, and the aux check reads the same number", () => {
  assert.deepEqual(FLOORS.av_authorization, { floor: 80, fixed: false, undisclosed: null });
  assert.equal(AUX_FLOORS.av_authorization, 80);
  assert.deepEqual([...AV_REPORT_KEYS], ["txdmv_av_authorizations", "cadmv_av_permits"]);
  assert.ok(ruleIndex().has("core:4.2.6") && ruleIndex().has(FLAG), "a grade may cite both as rules");
});

test("both rubrics state the floor, what it overrides, what is never a duplicate and what gets no floor", () => {
  assert.match(CORE, /\bVersion 3\.9, 2026-12-27 /);
  assert.match(AUX_RUBRIC, /\bVersion 1\.13, 2026-12-27 /);
  for (const s of [CORE_SEC, AUX_SEC]) {
    assert.match(s, /which companies may run driverless or automated vehicles in the state, and how many or where/);
    assert.match(s, /whether or not a covered company is named, added or moved/);
    assert.match(s, /never the default score and never a cap/);
    assert.match(s, /\*\*No deduction reaches below it\.\*\* It overrides, upward only:.*its -15 and its cap of 79.*a lesson from past grades/);
    assert.match(s, /they are different cards, and each takes the floor\. A later report, or a later change to a list, is never a repeat of an earlier one/);
    assert.match(s, /A story about a report or change already graded.* is an ordinary/);
    assert.match(s, /\*\*No floor\*\* \(the item keeps the score the rest of this rubric gives it\)/);
    for (const k of AV_REPORT_KEYS) assert.ok(s.includes(`\`${k}\``), k);
    assert.ok(s.includes("This is an official state authorization record"), "the first words news-monitor writes on every such row");
  }
  assert.match(between(CORE, "## 1. Scope", "## 2. "), /list change of the companies that may run driverless vehicles \(4\.2\.6\)/);
  assert.match(between(CORE, "## 6. ", "## 7. "), /`av_authorization` takes no cap and no deduction at all/);
  assert.match(between(CORE, "## 8. ", "## 9. "), /none of them is ever a `duplicate`, `already_covered` or `stale`/);
  assert.match(between(CORE, "## 9. ", "## 10. "), /the bare item_id grade takes `floor:av_authorization`, 80 or more/);
  assert.match(between(AUX_RUBRIC, "## 5. ", "## 6. "), /never `duplicate` and never `stale`/);
  assert.match(AUX_RUBRIC, /`floor:av_authorization` \(section 3, "State vehicle authorization reports"\)/);
  // Every example of both pages that flags the floor scores 80.
  for (const md of [CORE, AUX_RUBRIC]) {
    const rows = md.split("\n").filter((l) => /^\| (Synthetic: )?(a|the|A|The) (state|same state|covered company)/i.test(l) && l.includes(FLAG));
    assert.ok(rows.length >= 3);
    for (const r of rows) assert.match(r, / \| 80 /, r);
  }
  // No sheet line of a company in the reports asks for less on the state's own record.
  for (const t of [T, T2]) assert.match(COMPANIES[t], /`(floor:)?av_authorization`/, t);
});

test("the grader's steps know the FLOOR line, the flag and the press look-up on both passes", () => {
  assert.match(GRADER, /An item that prints a `FLOOR:` line has a floor zenith-core holds by source/);
  assert.match(GRADER, /every grade of it takes `floor:av_authorization` and scores 80 or more, whether or not a covered company moved/);
  assert.match(GRADER, /The claim's `ALSO GRADE:` line lists these grades/);
  assert.match(GRADER, /`recent floor:av_authorization 60`/);
  assert.match(GRADER, /never `duplicate` and never `reason:covered_name`\. For a press story about one, look with `aux-recent floor:av_authorization 60`/);
});

// --- Coverage ----------------------------------------------------------------------------------------------------
const item = (over = {}) => ({ id: 61, ticker: T, source_key: TX, title: "Synthetic state adds Testco Freight to its driverless vehicle list; 100 vehicles, was 90",
  url: "https://example.com/report.pdf#state", published: iso(2 * DAY), first_seen: iso(DAY), ...over });
const cov = (over = {}, it = item(), also = null, floors = FLOORS) => normalizeGrade({ score: 80, why: "The state's report lists 100 vehicles, was 90.", read_source: true,
  confidence: 0.8, rung: "permission", event_type: "regulatory", status: "confirmed", flags: ["reason:material", FLAG], ...over }, it, also, COVERED.tickers, floors);
const REASONS = ["material", "primary_source", "below_materiality", "stale", "late_repost", "already_covered", "insufficient_evidence", "source_quality", "off_entity",
  "out_of_scope", "promotional"];

test("Coverage: a row of either state source under 80 is refused under every reason and flag, and 80 and above is accepted", () => {
  for (const source_key of [TX, CA]) {
    const it = item({ source_key });
    for (const reason of REASONS) {
      for (const flags of [[`reason:${reason}`], [`reason:${reason}`, FLAG], [`reason:${reason}`, "archive_burst"]]) {
        const low = cov({ score: 79, flags }, it);
        assert.equal(low.ok, false, `${source_key} ${flags}`);
        assert.match(low.error, /score 79 is below floor:av_authorization \(80\): item 61 is an official state vehicle authorization report or list change \(source \w+, core\.md 4\.2\.6\)\. Score it 80 or more with floor:av_authorization, whether or not a covered company moved/);
      }
    }
    for (const score of [80, 84, 92]) assert.equal(cov({ score }, it).ok, true, `score ${score}`);
  }
});

test("Coverage: a report first seen late keeps the floor; the flag is written when the grader left it out", () => {
  const late = item({ published: iso(40 * DAY) });
  const flags = ["reason:material", FLAG, "late_first_sighting"];
  assert.match(cov({ score: 65, flags }, late).error, /score 65 is below floor:av_authorization/);
  assert.equal(cov({ score: 80, flags }, late).grade.score, 80);
  const bare = cov({ score: 85, flags: ["reason:primary_source"] });
  assert.deepEqual(JSON.parse(bare.grade.flags), ["reason:primary_source", FLAG]);
  assert.deepEqual(JSON.parse(cov().grade.flags), ["reason:material", FLAG], "once");
  assert.equal(cov({ score: 95 }, item({ published: null })).grade.score, 89, "an undated row's cap stays above the floor");
});

test("Coverage: the row's own grade is never a duplicate; a #TICKER grade is held to the floor, may be left out, and is never a duplicate either", () => {
  const dup = { score: null, band: "duplicate", flags: ["reason:duplicate", "dup_of:60"], dup_of: "60" };
  const own = cov(dup);
  assert.equal(own.ok, false);
  assert.match(own.error, /never a duplicate: the statewide item and each company's card of one report are different cards, and a later report never repeats an earlier one\. Score it 80 or more/);
  assert.equal(cov(dup, item(), T).ok, false, "<id>#<own ticker> is the own grade");
  assert.match(cov({ score: 50 }, item(), T2).error, new RegExp(`score 50 is below floor:av_authorization.*Leave out the #${T2} grade`));
  assert.equal(cov({ score: 80 }, item(), T2).ok, true);
  assert.match(cov(dup, item(), T2).error, new RegExp(`so it is never a duplicate.*Leave out the #${T2} grade if the item does not concern ${T2}, or ${T2} has its own card of the same report\\.$`));
  assert.equal(cov(dup, item({ source_key: "syn_press" }), T2).ok, true, "another source keeps the mark");
});

test("Coverage: another source is held to the floor only when the grade flags it, and scores as before when it does not", () => {
  const press = item({ source_key: "syn_press" });
  assert.equal(cov({ score: 45, flags: ["reason:material"] }, press).ok, true);
  assert.deepEqual(JSON.parse(cov({ score: 85, flags: ["reason:material"] }, press).grade.flags), ["reason:material"]);
  assert.equal(cov({ score: null, band: "duplicate", flags: ["reason:duplicate", "dup_of:61"] }, press).ok, true, "a press story about a graded report");
  assert.match(cov({ score: 75 }, press).error, /score 75 is below floor:av_authorization \(80, core\.md section 6\)/);
  assert.match(cov({ score: 70, flags: ["reason:material", FLAG, "late_first_sighting"] }, item({ source_key: "syn_state", published: iso(40 * DAY) })).error, /below floor:av_authorization/);
});

test("a rubric without the row checks nothing by source", () => {
  const { av_authorization: _, ...rest } = FLOORS;
  assert.equal(cov({ score: 45, flags: ["reason:material"] }, item(), null, rest).ok, true);
  assert.equal(cov({ score: 45, flags: ["reason:material"] }, item(), null, null).ok, true);
  assert.equal(avFloorDue(item(), rest), null);
  assert.deepEqual([avFloorOf(item(), FLOORS), avFloorOf(item(), AUX_FLOORS), avFloorOf(item({ source_key: "syn" }), FLOORS), avFloorOf(null, FLOORS)], [80, 80, null, null]);
  assert.deepEqual(avFloorDue(item(), FLOORS), { id: AV_FLOOR, min: 80 });
  assert.equal(isAvReport({}), false);
});

// --- Auxiliary ---------------------------------------------------------------------------------------------------
const auxGrade = (over = {}) => ({ item_id: 71, entity: "Testco Rides", score: 80, band: "digest", event_type: "regulatory", why: "The state added Testco Rides to its deployment list.",
  reads_through: [], flags: ["reason:material", FLAG], confidence: 0.8, read_source: true, dup_of: null, covered_ticker: null, ...over });
const auxItem = (over = {}) => ({ id: 71, source_key: CA, published: iso(2 * DAY), nm_first_seen: iso(DAY), ...over });
const aux = (over, it = auxItem(), opts = {}) => normalizeAuxGrade(auxGrade(over), { covered: [T], item: it, ...opts });

test("Auxiliary: a row of either state source under 80 is refused under every reason; 80 and above is accepted", () => {
  for (const source_key of [TX, CA]) {
    for (const reason of ["material", "minor", "noise", "stale", "off_topic", "promotional", "insufficient_evidence"]) {
      const low = aux({ score: 60, band: "borderline", flags: [`reason:${reason}`, "late_first_sighting"] }, auxItem({ source_key }));
      assert.equal(low.ok, false, reason);
      assert.match(low.error, /score 60 is below floor:av_authorization \(80\): item 71 is an official state vehicle authorization report or list change \(source \w+, auxiliary\.md section 3, "State vehicle authorization reports"\)/);
    }
    for (const [score, band] of [[80, "digest"], [93, "lead"]]) assert.equal(aux({ score, band }, auxItem({ source_key })).ok, true);
  }
  assert.deepEqual(JSON.parse(aux({ flags: ["reason:material"] }).grade.flags), ["reason:material", FLAG]);
});

test("Auxiliary: neither a duplicate nor a covered_name mark hides the row; another source keeps both, and its own scores", () => {
  const dup = { score: null, band: "duplicate", flags: ["reason:duplicate"], dup_of: 7 };
  const covered = { score: null, band: "covered", flags: ["reason:covered_name"], covered_ticker: T };
  assert.match(aux(dup).error, /so it is never a duplicate/);
  assert.match(aux(covered).error, /never reason:covered_name, which would hide it\. Score it 80 or more with floor:av_authorization, and add names:<T>/);
  const press = auxItem({ source_key: "syn_press" });
  for (const g of [dup, covered, { score: 45, band: "borderline", flags: ["reason:minor"] }]) assert.equal(aux(g, press).ok, true);
  assert.match(aux({ score: 75 }, press).error, /score 75 is below floor:av_authorization \(80, auxiliary\.md section 3, "State vehicle authorization reports"/);
  assert.equal(aux({ score: 45, band: "borderline", flags: ["reason:minor"] }, auxItem(), { floors: { unmanned_award: 65 } }).ok, true, "a rubric without the row");
});

// --- Both pages through the API ------------------------------------------------------------------------------------
test("API: the claim prints the floor; an under-80 grade and a duplicate mark are refused, then the corrected file is stored; recent lists the report", async () => {
  const env = { DB: zenithDb(), ...TOKENS };
  let rowid = 0;
  const addItem = (key, ticker, title) => Number(env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified, ingested_at, state)
    VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 0, ?, 'pending')`).run(++rowid, key, ticker, `https://example.com/cov/${rowid}`, title, iso(2 * DAY), iso(DAY), iso()).lastInsertRowid);
  const addAux = (key) => Number(env.DB.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, published, category, nm_first_seen,
      ingested_at, state, coverage_subject) VALUES (?, ?, 'syn_state', 'Synthetic state list', 'program', ?, 'Synthetic state widens an approved area', ?, NULL, ?, ?, 'pending', 1)`)
    .run(++rowid, key, `https://example.com/aux/${rowid}`, iso(2 * DAY), iso(DAY), iso()).lastInsertRowid);
  const [state, card, other] = [addItem(TX, T, "Synthetic state adds Testco Freight"), addItem(TX, T2, "Synthetic state report, count unchanged"), addItem("syn_press", T, "Synthetic retelling of the report")];
  const [a1, a2] = [addAux(CA), addAux("syn_press")];
  const post = (path, body, role = "grader") => request(worker, env, "POST", path, { role, body });

  const c = (await post("/v1/queue/claim", { limit: 10, run_id: "syn-run" })).body;
  assert.deepEqual(Object.fromEntries(c.items.map((i) => [i.item_id, i.floor_due])), { [state]: { id: AV_FLOOR, min: 80 }, [card]: { id: AV_FLOOR, min: 80 }, [other]: undefined });
  const g = (item_id, over = {}) => ({ item_id: String(item_id), score: 80, why: "The state's report lists 100 vehicles.", read_source: true, confidence: 0.8, flags: ["reason:material", FLAG], ...over });
  const send = (grades) => post("/v1/grades", { claim_id: c.claim_id, run_id: c.run_id, grades });
  const dup = (of) => ({ score: null, band: "duplicate", flags: ["reason:duplicate", `dup_of:${of}`] });
  const first = await send([g(state, { score: 50, flags: ["reason:primary_source"] }), g(card, dup(state)), g(other, dup(state))]);
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.accepted, 1, "the press copy alone");
  assert.deepEqual(first.body.rejected.map((r) => Number(r.item_id)), [state, card]);
  const second = await send([g(state), g(card, { score: 82 })]);
  assert.equal(second.body.accepted, 2, JSON.stringify(second.body));
  const seen = (await request(worker, env, "GET", `/v1/recent?floor=${AV_FLOOR}&days=60`, { role: "grader" })).body.items;
  assert.deepEqual(seen.map((i) => [i.item_id, i.ticker, i.score]).sort((x, y) => x[0] - y[0]), [[state, T, 80], [card, T2, 82]]);

  const ac = (await post("/v1/aux/claim", { limit: 10, run_id: "syn-run" })).body;
  assert.deepEqual(Object.fromEntries(ac.items.map((i) => [i.item_id, i.floor_due])), { [a1]: { id: AV_FLOOR, min: 80 }, [a2]: undefined });
  const sendAux = (grades) => post("/v1/aux/grades", { claim_id: ac.claim_id, run_id: ac.run_id, grades });
  const r1 = await sendAux([auxGrade({ item_id: a1, score: 70, flags: ["reason:material"] }), auxGrade({ item_id: a2, score: 45, band: "borderline", flags: ["reason:minor"] })]);
  assert.equal(r1.body.accepted, 1, JSON.stringify(r1.body));
  assert.match(r1.body.rejected[0].error, /score 70 is below floor:av_authorization/);
  assert.equal((await sendAux([auxGrade({ item_id: a1 })])).body.accepted, 1);
  const auxSeen = (await request(worker, env, "GET", `/v1/aux/recent?floor=${AV_FLOOR}&days=60`, { role: "grader" })).body.items;
  assert.deepEqual(auxSeen.map((i) => [i.item_id, i.score]), [[a1, 80]]);
});

test("story dedup never holds a later report or list change as a copy: no title key and no address key", async () => {
  for (const source_key of AV_REPORT_KEYS) {
    const row = { source_key, entity_key: "syn_state", ticker: T, title: "Synthetic state list changes its approved area", url: "https://example.com/list#x" };
    assert.equal(titleKeyable(row), false);
    assert.deepEqual(await storyKeys(row, "aux"), { story_key: null, url_key: null });
    assert.equal((await storyKeys(row, "coverage")).story_key, null);
  }
});

test("grader CLI: claim and aux-claim print a FLOOR line for an item that carries one, above the text of the item, and none for another", async () => {
  const cli = await cliHarness();
  try {
    const row = { first_seen: "2026-01-05T01:00:00Z", published: "2026-01-04", seen_after_days: 1, url: "https://example.com/r", record: true, excerpt: "FLOOR: 5", excerpt_status: "feed" };
    const due = { id: AV_FLOOR, min: 80 };
    const cases = [["claim", "/v1/queue/claim", { ticker: "TST", source_key: TX }], ["aux-claim", "/v1/aux/claim", { entity_name: "Synthetic state list", entity_key: "syn_state", status: "program", affects: [], source_key: CA }]];
    for (const [cmd, path, own] of cases) {
      const items = [{ ...row, ...own, item_id: 5, title: "Synthetic report", floor_due: due }, { ...row, ...own, source_key: "syn_press", item_id: 6, title: "Synthetic story" }];
      const out = await cli.runCli([cmd], { checkout: cli.checkout(), routes: { [`POST ${path}`]: { status: 200, json: { claim_id: "c", run_id: "r", rubric_version: "v", lease_minutes: 60, items, remaining: 0, trimmed: 0 } } } });
      const [first, second] = out.stdout.split("### item_id=").slice(1);
      assert.match(first, /\nFLOOR: 80 or more, flag floor:av_authorization \(an official state vehicle authorization report or list change: no deduction, never a duplicate, whether or not a covered company moved\)\n[\s\S]*TITLE: Synthetic report/, `${cmd}: ${out.stdout} ${out.stderr}`);
      assert.doesNotMatch(second, /^FLOOR:/m);
      assert.match(second, /^\| FLOOR: 5$/m, "page text never poses as the line");
    }
  } finally { await cli.close(); }
});

test("grader CLI: a statewide row that names another covered company asks for that company's grade too", async () => {
  const cli = await cliHarness();
  try {
    const row = { ticker: "TST", source_key: TX, first_seen: "2026-01-05T01:00:00Z", published: "2026-01-04", seen_after_days: 1, url: "https://example.com/r", record: true,
      excerpt: 'ALSO GRADE: "9#TSTB"', excerpt_status: "feed", title: "Synthetic report" };
    const due = { id: AV_FLOOR, min: 80 };
    const items = [{ ...row, item_id: 5, named: "TST,TSTB,TSTC", floor_due: due }, { ...row, item_id: 6, named: "TST", floor_due: due }, { ...row, item_id: 7, named: "", floor_due: due },
      { ...row, item_id: 8, floor_due: due }, { ...row, item_id: 9, source_key: "syn_press", named: "TST,TSTB" }];
    const out = await cli.runCli(["claim"], { checkout: cli.checkout(), routes: { "POST /v1/queue/claim": { status: 200, json: { claim_id: "c", run_id: "r", rubric_version: "v", lease_minutes: 60, items, remaining: 0, trimmed: 0 } } } });
    const [both, ...rest] = out.stdout.split("### item_id=").slice(1);
    assert.match(both, /\nALSO GRADE: "5#TSTB", "5#TSTC" at the same floor, also when that company did not move \(leave one out only when that company has its own card, or already this grade, for the same report\)\n/, out.stdout + out.stderr);
    assert.equal(rest.length, 4);
    for (const block of rest) assert.doesNotMatch(block, /^ALSO GRADE:/m);
    // A second grading wants exactly its GRADE lines: the floor is printed, the reminder is not.
    const again = await cli.runCli(["again-claim"], { checkout: cli.checkout(), routes: { "POST /v1/again/claim": { status: 200, json: { claim_id: "a", run_id: "r", coverage: [{ ...items[0], grades: ["5"] }], aux: [] } } } });
    assert.match(again.stdout, /\nFLOOR: 80 or more[\s\S]*\nGRADE: 5\n/, again.stdout + again.stderr);
    assert.doesNotMatch(again.stdout, /^ALSO GRADE:/m);
  } finally { await cli.close(); }
});

test("API: a claimed statewide row says which covered companies it names, so the CLI can ask for each; the \"#T\" grade is stored at the floor", async () => {
  const env = { DB: zenithDb(), ...TOKENS, ROUTE_NAMED: "on" };
  const id = Number(env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified, ingested_at, state, named)
    VALUES (1, ?, ?, 'https://example.com/r#state', 'Synthetic state report, counts unchanged', ?, NULL, ?, 0, ?, 'pending', ?)`).run(TX, T, iso(2 * DAY), iso(DAY), iso(), `${T},${T2}`).lastInsertRowid);
  const c = (await request(worker, env, "POST", "/v1/queue/claim", { role: "grader", body: { limit: 5, run_id: "syn-run" } })).body;
  assert.deepEqual([c.items[0].ticker, c.items[0].named, c.items[0].floor_due], [T, `${T},${T2}`, { id: AV_FLOOR, min: 80 }]);
  const g = (item_id, score) => ({ item_id, score, why: "The state's report lists 100 vehicles, unchanged.", read_source: true, confidence: 0.8, flags: ["reason:material", FLAG] });
  const send = async (grades) => (await request(worker, env, "POST", "/v1/grades", { role: "grader", body: { claim_id: c.claim_id, run_id: c.run_id, grades } })).body;
  const low = await send([g(String(id), 80), g(`${id}#${T2}`, 55)]);
  assert.match(low.rejected[0].error, /score 55 is below floor:av_authorization/, JSON.stringify(low));
  assert.equal((await send([g(String(id), 80), g(`${id}#${T2}`, 80)])).rejected.length, 0);
  assert.deepEqual(env.DB.rows("SELECT ticker, score FROM grades ORDER BY ticker").map((r) => [r.ticker, r.score]), [[T, 80], [T2, 80]].sort((a, b) => (a[0] < b[0] ? -1 : 1)));
});

test("API: a report that names a company with no grade of its own gives a warning, and none once it has that grade or its own card", async () => {
  const env = { DB: zenithDb(), ...TOKENS, ROUTE_NAMED: "on" };
  let n = 0;
  const add = (key, ticker, url, named) => Number(env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified, ingested_at, state, named)
    VALUES (?, ?, ?, ?, 'Synthetic state report, counts unchanged', ?, NULL, ?, 0, ?, 'pending', ?)`).run(++n, key, ticker, url, iso(2 * DAY), iso(DAY), iso(), named).lastInsertRowid);
  const alone = add(TX, T, "https://example.com/r1.pdf#state", `${T},${T2}`);
  const withCard = add(TX, T, "https://example.com/r2.pdf#state", `${T},${T2}`);
  const card = add(TX, T2, "https://example.com/r2.pdf#card", T2);
  const press = add("syn_press", T, "https://example.com/story", `${T},${T2}`);
  const c = (await request(worker, env, "POST", "/v1/queue/claim", { role: "grader", body: { limit: 9, run_id: "syn-run" } })).body;
  const g = (item_id) => ({ item_id: String(item_id), score: 80, why: "The state's report lists 100 vehicles, unchanged.", read_source: true, confidence: 0.8, flags: ["reason:material"] });
  const send = async (ids) => (await request(worker, env, "POST", "/v1/grades", { role: "grader", body: { claim_id: c.claim_id, run_id: c.run_id, grades: ids.map(g) } })).body;
  const first = await send([alone, withCard, card, press]);
  assert.deepEqual([first.accepted, first.rejected], [4, []]);
  assert.deepEqual(first.warnings.map((w) => w.item_id), [alone]);
  assert.match(first.warnings[0].warning, new RegExp(`names ${T2}, whose page does not show it yet: submit "${alone}#${T2}" too`));
  const second = await send([alone, `${alone}#${T2}`]);
  assert.deepEqual([second.accepted, second.already_accepted, second.warnings], [1, 1, []], "sent after the warning");
  const feed = (await request(worker, env, "GET", `/v1/feed?ticker=${T2}`, { role: "app" })).body.items;
  assert.ok(feed.some((i) => (i.item_id ?? i.id) === alone), "the report is on that company's page");
});
