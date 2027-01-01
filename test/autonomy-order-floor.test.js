// The autonomous warfare order floor (core.md 4.2.7 and section 6, auxiliary.md section 3): an official order of the
// President or the Department of War for Project Agincourt or the Autonomous Warfare Command scores at least 90, flag floor:autonomy_order, also when
// first seen late or undated. Raise-only. Synthetic rows only (example.com URLs, made-up titles).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { hookJsonImports, zenithDb, newsDb, request, TOKENS } from "./helpers/worker-env.js";
import { insertNews } from "./helpers/aux-e2e.js";

hookJsonImports();
const { default: worker } = await import("../worker/src/index.js");
const { ingest } = await import("../worker/src/ingest.js");
const { CORE, AUX_RUBRIC, COMPANIES } = await import("../worker/src/rubric.generated.js");
const { parseFloors, normalizeGrade, capUndated, ORDER_FLOOR } = await import("../worker/src/lib.js");
const { normalizeAuxGrade, AUX_FLOORS } = await import("../worker/src/auxiliary.js");
const { ruleIndex } = await import("../worker/src/rule-ids.js");
const { default: COVERED } = await import("../worker/src/covered.json");
const GRADER = readFileSync(new URL("../grader/GRADER.md", import.meta.url), "utf8").replace(/\s+/g, " ");

const FLOORS = parseFloors(CORE);
const FLAG = `floor:${ORDER_FLOOR}`;
const SHEETS = ["RCAT", "PUSA", "UMAC", "DPRO", "ONDS", "AXON"];
const HOUR = 3_600_000, DAY = 24 * HOUR;
const iso = (msAgo = 0) => new Date(Date.now() - msAgo).toISOString();
const T = COVERED.tickers[0];
const between = (md, from, to) => { const i = md.indexOf(from); assert.ok(i >= 0, from); const j = md.indexOf(to, i + from.length); assert.ok(j > i, to); return md.slice(i, j); };
const CORE_SEC = between(CORE, "#### 4.2.7 Autonomous warfare orders", "### 4.3 ");
const AUX_SEC = between(AUX_RUBRIC, "### Autonomous warfare orders", "## 4. Stage");

// --- The rubric --------------------------------------------------------------------------------------------------
test("the floor table carries autonomy_order at 90, a plain minimum, and the aux check reads the same number", () => {
  assert.deepEqual(FLOORS.autonomy_order, { floor: 90, fixed: false, undisclosed: null });
  assert.equal(AUX_FLOORS.autonomy_order, 90);
  assert.ok(ruleIndex().has("core:4.2.7") && ruleIndex().has(FLAG), "a grade may cite both as rules");
});

test("both rubrics state what an order is, where the line to a story lies, what is lifted and how copies count", () => {
  assert.match(CORE, /\bVersion 3\.10, 2026-12-31 /);
  assert.match(AUX_RUBRIC, /\bVersion 1\.14, 2026-12-31 /);
  for (const s of [CORE_SEC, AUX_SEC]) {
    assert.match(s, /official order, memo or directive of the President or the Department of War that creates, directs, funds or sets binding milestones for Project Agincourt or the U\.S\. Autonomous Warfare Command/);
    assert.match(s, /the signed document itself; the White House's or the Department's own release on it; and the first credible report of it/);
    assert.match(s, /\*\*No company needs to be named\.\*\*/);
    assert.match(s, /\*\*Yes: an order, 90 or more\.\*\*/);
    const story = /- \*\*No: a story about the command or the program.*/.exec(s)[0];
    assert.match(story, /keeps the score the rest of this rubric gives it/);
    for (const w of ["speech, interview", "industry day", "opinion or analysis", "not signed yet", "looks back on an order", "contract, selection or award", "budget request", "a signed act such as the NDAA", "only repeats a date an earlier order set", "unit with a like name"]) assert.ok(story.includes(w), w);
    assert.match(s, /a release that says the program's milestones were set, finalized or changed is an order/);
    assert.match(s, /never the default score and never a cap/);
    assert.match(s, /\*\*No deduction reaches below it\.\*\* It overrides, upward only:.*`reported` deduction.*age deduction.*its -15.*its cap of 79.*the cap of 89 on an undated item.*a lesson from past grades/);
    assert.match(s, /\*\*Seen late\.\*\* An order first seen late takes the floor however old it is/);
  }
  // The two pages draw the same line, but for the pointer to the award and challenge rules.
  const line = (s) => between(s, "- **What counts:**", "- **The floor").replace(/award under the program \([^)]*\)/, "award under the program");
  assert.equal(line(CORE_SEC), line(AUX_SEC));
  // Coverage: every tagged ticker with the program lines, and the duplicate rule.
  assert.match(CORE_SEC, /a `<item_id>#<TICKER>` grade for every other ticker in the item's `affects` whose sheet has the "DoW drone program pathways" lines, whatever product line the order names/);
  assert.match(CORE_SEC, /\*\*Copies: the duplicate rule stays\*\*.*a `duplicate`, but only of a copy graded at or above the floor/);
  // The signed document and an official release that add a fact take the floor again; a press copy does not.
  const five = between(AUX_RUBRIC, "## 5. ", "## 6. ");
  for (const s of [CORE_SEC, five]) assert.match(s, /A later copy with a new fact of the order \(an office, a task, an amount or a date\) is an update.*: when it is the signed document or the White House's or the Department's own release, it scores 90 or more too, with the flag; a press copy is graded on that fact, with no second floor/);
  assert.match(CORE_SEC, /on a company sheet, the "DoW drone program pathways" and "Presidential drone and airspace actions" bands, their product-line limits, the "never above 89" line and the Copies rule;/);
  assert.match(between(CORE, "## 1. Scope", "## 2. "), /an official order for Project Agincourt or the Autonomous Warfare Command \(4\.2\.7\)/);
  assert.match(between(CORE, "### 4.5 ", "## 5. "), /Nor does either take an official order.*below its floor \(4\.2\.7\)/);
  assert.match(between(CORE, "## 6. ", "## 7. "), /`autonomy_order` takes neither either, and an order is never `stale`/);
  assert.match(between(CORE, "## 8. ", "## 9. "), /\*\*Autonomous warfare orders \(4\.2\.7\):\*\*.*duplicate only of a copy graded at or above the floor of 90/);
  assert.match(between(CORE, "- **Freshness:**", "- **Archive bursts"), /never `stale` for its age, and takes neither the -15 nor the cap of 79 \(4\.2\.7\)/);
  assert.match(between(CORE, "## 9. ", "## 10. "), /the bare item_id grade takes `floor:autonomy_order`, 90 or more/);
  assert.match(five, /Nor does an official order for Project Agincourt/);
  assert.match(five, /\*\*Autonomous warfare orders\*\* \(section 3\).*only of a copy graded at or above the floor of 90/);
  assert.match(AUX_RUBRIC, /`floor:autonomy_order` \(section 3, "Autonomous warfare orders"\)/);
  // The worked examples: a flagged row is 90, a story row carries no flag.
  for (const md of [CORE, AUX_RUBRIC]) {
    const rows = md.split("\n").filter((l) => /^\| /.test(l) && l.includes(FLAG));
    assert.ok(rows.length >= 2);
    for (const r of rows) assert.match(r, / \| 90 /, r);
    for (const w of ["The President signs|the President signs", "signed memo arrives after a press report of it was graded 90"]) assert.ok(rows.some((r) => new RegExp(w).test(r)), w);
    assert.match(md, /^\| .*open letter to industry and repeats the start date.*\| (as before|the ladder's score, no floor) \|/m);
    assert.match(md, /^\| .*praises the Autonomous Warfare Command at an industry day.*\| (as before|the ladder's score, no floor) \|/m);
  }
});

test("the six sheets with the program lines carry the order line, after the band, which stays as it was", () => {
  const with_ = Object.keys(COMPANIES).filter((t) => COMPANIES[t].includes("### DoW drone program pathways"));
  assert.deepEqual(with_.sort(), [...SHEETS].sort());
  for (const t of SHEETS) {
    const block = between(COMPANIES[t], "### DoW drone program pathways", "\n## ");
    const line = /^- \*\*Orders for Project Agincourt or the Autonomous Warfare Command \(core 4\.2\.7\):\*\* .*$/m.exec(block)?.[0];
    assert.ok(line, t);
    assert.ok(line.includes(`scores 90 or more for ${t} with \`${FLAG}\`, whenever ${t} is in the item's \`affects\` or the row is ${t}'s`), t);
    assert.match(line, /The shared Copies rule and the copies line under \*\*sources\*\* do not apply to it: it is a `duplicate` only of a copy graded 90 or more, as core 4\.2\.7 says\./, t);
    assert.match(line, /order, memo or directive of the President or the Department of War/, t);
    assert.equal(line.includes('the "Presidential drone and airspace actions" block'), COMPANIES[t].includes("### Presidential drone and airspace actions"), t);
    assert.match(line, /is not an order and keeps the bands above\.$/);
    assert.ok(block.indexOf("- **band:**") < block.indexOf(line) && block.indexOf(line) < block.indexOf("- **overrides:**"), t);
  }
});

test("the grader's steps name the floor, the tagged tickers and the look-up on both passes", () => {
  assert.match(GRADER, /\(core\.md 4\.2\.7\), the bare grade takes `floor:autonomy_order` and scores 90 or more, with or without a company named and however late it was first seen; so does a `"<item_id>#<TICKER>"` grade for every other ticker in `affects`/);
  assert.match(GRADER, /A speech, event, interview, opinion or later story about the command is not an order: grade it as before/);
  assert.match(GRADER, /whatever a sheet's Copies rule says\. The signed document or an official release that adds a fact scores 90 or more again/);
  assert.match(GRADER, /run `recent floor:autonomy_order 60`, then `recent <TICKER> 60`/);
  assert.match(GRADER, /look with `aux-recent floor:autonomy_order 60`/);
});

// --- The API's checks ----------------------------------------------------------------------------------------------
const item = (over = {}) => ({ id: 71, ticker: T, source_key: "syn_program", title: "Synthetic Department memo sets up an office under Project Agincourt",
  url: "https://example.com/memo.pdf", published: iso(2 * HOUR), first_seen: iso(HOUR), ...over });
const cov = (over = {}, it = item()) => normalizeGrade({ score: 90, why: "The memo sets up an office and a 30-day deadline.", read_source: true, confidence: 0.8,
  rung: "permission", event_type: "regulatory", status: "confirmed", flags: ["reason:material", FLAG], ...over }, it, null, COVERED.tickers, FLOORS);
const aux = (over = {}) => normalizeAuxGrade({ item_id: 14, entity: "Project Agincourt", score: 90, band: "lead", event_type: "program",
  why: "A memo sets up an office and a 30-day deadline.", reads_through: [], flags: ["reason:material", FLAG], confidence: 0.8, read_source: true,
  dup_of: null, covered_ticker: null, ...over }, { covered: [T], dupExists: () => true });

test("Coverage: a flagged grade under 90 is refused, late or not; a story without the flag and a duplicate are left alone", () => {
  assert.match(cov({ score: 89 }).error, /score 89 is below floor:autonomy_order \(90, core\.md section 6\)/);
  for (const score of [90, 94, 100]) assert.equal(cov({ score }).ok, true, `score ${score}`);
  const late = item({ published: iso(60 * DAY) });
  const flags = ["reason:material", FLAG, "late_first_sighting"];
  assert.match(cov({ score: 79, flags }, late).error, /below floor:autonomy_order \(90/);
  assert.equal(cov({ score: 92, flags }, late).grade.score, 92);
  assert.equal(cov({ score: 75, flags: ["reason:material"] }).ok, true, "a story about the command");
  assert.equal(cov({ score: 90, flags: ["reason:new_information", FLAG] }).ok, true, "the document, as an update on a graded report");
  assert.equal(cov({ score: null, band: "duplicate", flags: ["reason:duplicate", FLAG, "dup_of:70"] }).ok, true, "a copy of a graded order");
});

test("an undated order keeps its score; every other undated item is still held at 89", () => {
  const undated = item({ published: null });
  const g = cov({ score: 92 }, undated).grade;
  assert.deepEqual([g.score, g.band], [92, "lead"]);
  assert.doesNotMatch(g.flags, /undated_capped/);
  assert.equal(cov({ score: 92, flags: ["reason:material"] }, undated).grade.score, 89);
  assert.equal(capUndated(95, null, ["floor:buyout"]), 89);
});

test("Auxiliary: a flagged grade under 90 is refused with this floor's own words, late or not", () => {
  const low = aux({ score: 79, band: "digest" });
  assert.match(low.error, /score 79 is below floor:autonomy_order \(90, auxiliary\.md section 3, "Autonomous warfare orders"; core\.md section 6\)/);
  assert.match(low.error, /drop the flag if the item is not an official order, memo or directive of the President or the Department of War/);
  assert.equal(aux({ score: 79, band: "digest", flags: ["reason:material", FLAG, "late_first_sighting"] }).ok, false);
  assert.equal(aux().ok, true);
  assert.equal(aux({ score: 75, band: "digest", flags: ["reason:material"] }).ok, true, "no flag, no floor");
});

test("end to end: one release that names no company takes the floor for every tagged name, and its card ranks at 90+", async () => {
  const news = newsDb();
  news.exec("ALTER TABLE items ADD COLUMN body TEXT");
  const env = { DB: zenithDb(), NEWS: news, ...TOKENS, ROUTE_NAMED: "on" };
  const source_key = Object.keys(COVERED.counterparty).find((k) => COVERED.counterparty[k].coverage_program === true && ["RCAT", "AXON"].every((t) => COVERED.counterparty[k].affects.includes(t)));
  insertNews(news, [{ source_key, title: "[RCAT/PUSA/UMAC/DPRO/ONDS] Synthetic release: Project Agincourt leaders fix the command's start date", first_seen: iso(HOUR) }]);
  await ingest(env);
  const claim = (await request(worker, env, "POST", "/v1/queue/claim", { role: "grader", body: { limit: 10, run_id: "run-o" } })).body;
  const [it] = claim.items;
  assert.equal(it.affects, "RCAT,PUSA,UMAC,DPRO,ONDS");
  const one = (item_id, score) => ({ item_id, score, why: "Synthetic", read_source: true, confidence: 0.7, flags: ["reason:material", FLAG] });
  const others = it.affects.split(",").filter((t) => t !== it.ticker);
  const post = (grades) => request(worker, env, "POST", "/v1/grades", { role: "grader", body: { claim_id: claim.claim_id, run_id: "run-o", grades } });
  const low = (await post([one(it.item_id, 90), one(`${it.item_id}#${others[0]}`, 79)])).body;
  assert.deepEqual([low.accepted, low.rejected.length], [1, 1]);
  assert.match(JSON.stringify(low.rejected), /below floor:autonomy_order/);
  const ok = (await post(others.map((t) => one(`${it.item_id}#${t}`, 90)))).body;
  assert.deepEqual([ok.accepted, ok.rejected.length], [others.length, 0], JSON.stringify(ok));
  for (const t of it.affects.split(",")) {
    const feed = (await request(worker, env, "GET", `/v1/feed?ticker=${t}`, { role: "app" })).body.items;
    assert.deepEqual([feed[0]?.item_id, feed[0]?.score, feed[0]?.band], [it.item_id, 90, "lead"], t);
  }
  const recent = (await request(worker, env, "GET", `/v1/recent?floor=${ORDER_FLOOR}&days=60`, { role: "grader" })).body;
  assert.ok(JSON.stringify(recent).includes(`"item_id":${it.item_id}`), "recent floor:autonomy_order lists it");
});
