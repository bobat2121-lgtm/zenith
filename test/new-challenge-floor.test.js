// The new defense challenge floor (core.md 4.2.5 and section 6, auxiliary.md section 3): raise-only, flag
// floor:new_challenge, 60 (70 for unmanned or autonomous systems, their counters and their software, set by the
// rubric text). Both APIs reject a flagged grade under 60. Synthetic rows only (example.com URLs, made-up titles).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { hookJsonImports, zenithDb, TOKENS, request } from "./helpers/worker-env.js";

hookJsonImports();
const { default: worker } = await import("../worker/src/index.js");
const { CORE, AUX_RUBRIC } = await import("../worker/src/rubric.generated.js");
const { parseFloors, normalizeGrade } = await import("../worker/src/lib.js");
const { normalizeAuxGrade, AUX_FLOORS, AUX_FLOOR_IDS } = await import("../worker/src/auxiliary.js");
const { ruleIndex } = await import("../worker/src/rule-ids.js");
const { default: COVERED } = await import("../worker/src/covered.json");
const GRADER = readFileSync(new URL("../grader/GRADER.md", import.meta.url), "utf8").replace(/\s+/g, " ");

const FLOORS = parseFloors(CORE);
const HOUR = 3_600_000;
const iso = (msAgo = 0) => new Date(Date.now() - msAgo).toISOString();
const T = COVERED.tickers[0];
const between = (md, from, to) => { const i = md.indexOf(from); assert.ok(i >= 0, from); const j = md.indexOf(to, i + from.length); assert.ok(j > i, to); return md.slice(i, j); };
const CORE_SEC = between(CORE, "#### 4.2.5 New defense challenges", "### 4.3 ");
const AUX_SEC = between(AUX_RUBRIC, "### New defense challenges", "## 4. Stage");

test("the floor table carries new_challenge at 60, a plain minimum; the aux check reads the same number; the award floor is unchanged", () => {
  assert.deepEqual(FLOORS.new_challenge, { floor: 60, fixed: false, undisclosed: null });
  assert.deepEqual(FLOORS.unmanned_award, { floor: 65, fixed: false, undisclosed: null });
  assert.deepEqual(AUX_FLOOR_IDS, ["unmanned_award", "new_challenge", "av_authorization", "autonomy_order"]);
  assert.deepEqual({ ...AUX_FLOORS }, { unmanned_award: 65, new_challenge: 60, av_authorization: 80, autonomy_order: 90 });
});

test("both rubrics state the two levels, the no-company rule, what the floor overrides and what gets none", () => {
  assert.match(CORE, /\bVersion 3\.7, 2026-12-22 /);
  assert.match(AUX_RUBRIC, /\bVersion 1\.11, 2026-12-22 /);
  for (const s of [CORE_SEC, AUX_SEC]) {
    assert.match(s, /60; \*\*70\*\* when the challenge concerns unmanned, uncrewed or autonomous systems or their counters/);
    assert.match(s, /the software or AI that runs them/);
    assert.match(s, /\*\*No company needs to be named/);
    assert.match(s, /never the default score and never a cap/);
    assert.match(s, /the (4\.5|section 5) age deduction;? and the section (8|5) late rules, as "Still open, seen late" says/);
    const late = between(s, "**Still open, seen late.**", "\n- **");
    assert.match(late, /takes the floor however long before that it opened/);
    assert.match(late, /never `stale` for its age alone/);
    assert.match(late, /never score below the floor \(60, or 70 on topic\)/);
    assert.match(late, /If nothing shows that, section (8|5) grades an old opening as before/);
    assert.match(s, /already closed when first seen gets no floor, `late_first_sighting` or not/);
    assert.doesNotMatch(s, /`late_first_sighting` keeps/, "the old cap line is gone");
    assert.match(s, /\*\*No floor\*\* \(the item keeps the score the rest of this rubric gives it\)/);
    for (const none of ["teaser", "reminder", "deadline extension", "industry day", "recap", "already closed or cancelled when first seen"]) assert.ok(s.includes(none), none);
    const winners = between(s, "- **Winners are awards:**", "\n- **");
    assert.match(winners, /winners, finalists, selections and prize results never take this floor/);
    assert.match(winners, /names the winners of one round and also opens a new round, phase or challenge to entrants, the opening part takes this floor \(60, or 70 on topic\), and the score is the higher of the two readings/);
  }
  assert.match(CORE_SEC, /the out-of-scope rule \(section 1\) and the read-through boundary \(section 9\)/);
  assert.match(CORE_SEC, /a missing or small prize never holds it below the floor/);
  assert.match(CORE_SEC, /gets no second floor/);
  assert.match(CORE_SEC, /\*\*Once per opening, whatever the source\.\*\*.*`recent floor:new_challenge 60`.*under any ticker/);
  assert.match(between(CORE, "## 6. ", "## 7. "), /`new_challenge` still holds under that cap/);
  assert.match(between(CORE, "- **Freshness:**", "- **Archive bursts"), /still open when first seen is never `stale` for its age, and the -15 never takes it below its floor \(4\.2\.5\)/);
  assert.match(between(AUX_RUBRIC, "- **The clock is first sighting**", "- **One event"), /never for age alone when.*still open when first seen.*never below the floor of a new defense challenge still open/s);
  assert.match(AUX_SEC, /the Programs line's small-solicitation rung.*the big-company rule, a peers\.md Usually noise line/);
  assert.match(between(CORE, "## 1. Scope", "## 2. "), /a newly opened defense challenge \(4\.2\.5\) is in scope with no company named/);
  assert.match(between(CORE, "## 8. ", "## 9. "), /\*\*New defense challenges \(4\.2\.5\):\*\*.*duplicate only when the canonical item is graded at or above/);
  assert.match(between(CORE, "## 9. ", "## 10. "), /the bare item_id grade takes the floor/);
  assert.match(between(AUX_RUBRIC, "## 5. ", "## 6. "), /one floor per opening, whatever the source.*`node grader\/zenith\.mjs aux-recent floor:new_challenge 60`.*gets no second floor/);
  assert.match(AUX_RUBRIC, /`floor:new_challenge` \(section 3, "New defense challenges"\)/);
  assert.doesNotMatch(AUX_RUBRIC, /\| 48 `minor` \|/, "the old small-solicitation example is gone");
});

test("both rubrics and the grader's steps give a U.S. unmanned-systems gauntlet 70 at its opening and again at its start, once per milestone, whoever runs it", () => {
  assert.match(CORE, /\bVersion 3\.8, 2026-12-22 /);
  assert.match(AUX_RUBRIC, /\bVersion 1\.12, 2026-12-22 /);
  const parts = [CORE_SEC, AUX_SEC].map((s) => between(s, "- **Gauntlets: 70 at each of two milestones, whoever runs it.**", "\n- **What it overrides"));
  for (const g of parts) {
    assert.match(g, /at 70 when it \*\*opens for entries\*\*, and at 70 again when \*\*the event itself starts\*\*/);
    assert.match(g, /held in the United States or run by a U\.S\. body: a defense office, another agency, a state, a company or an industry group/);
    assert.match(g, /Air, ground, sea, underwater, counter-drone and swarm-software gauntlets all count/);
    assert.match(g, /This only adds to the lines above and below/);
    assert.match(g, /\*\*The start:\*\*.*any credible outlet's\. The first sighting takes the floor, whoever reports it, with or without a company named, also when it comes on a later day of the event\. Entries closed long before do not matter/);
    assert.match(g, /within 21 days of its first day; seen later than that, only while the event still runs/);
    const none = /- \*\*Not a start:\*\*.*/.exec(g)[0];
    for (const w of ["save-the-date", "invitees or entrants on its own", "qualifier or practice", "a later day, heat or stage of it once"]) assert.ok(none.includes(w), w);
    // A later day is excluded only once the start is graded; a report that the event is over never is a start.
    assert.match(none, /a later day, heat or stage of it once a report of the start is graded at or above the floor\. Until one is, the first report that the event is under way is the start and takes the floor\./);
    assert.match(none, /A report that the event is over, its final results, its winners or a look back is not a start either, also when that is the first sighting\./);
    assert.equal(none.split("also when that is the first sighting").length, 2, "said of the finished event only");
    assert.match(none, /What is not a start keeps the score the rest of this rubric gives it\.$/);
    assert.match(g, /\*\*Once per milestone:\*\* the opening and the start are two events\. A graded opening or teaser never makes the start a `?duplicate/);
  }
  // The two pages state one rule: the milestone lines are the same but for the page's own duplicate wording.
  const lines = (g, id) => new RegExp(`- \\*\\*${id}.*`).exec(g)[0];
  for (const id of ["The start:", "Not a start:"]) assert.equal(lines(parts[0], id), lines(parts[1], id), id);
  // A line no covered company sells: the item's own grade, and the sheets' product-line fit stays as it is.
  assert.match(parts[0], /\*\*A line no covered company sells\*\* \(underwater drones, for example\) still scores 70 as the item's own grade/);
  assert.match(CORE_SEC, /Driver lines call the product line or a gauntlet round out of scope\. A `<item_id>#<TICKER>` grade follows that ticker's own lines, their product-line fit included/);
  assert.match(parts[1], /The `entity` is the gauntlet's program or the body that runs it, never `off_topic`/);
  // The look-back compares milestones on both pages and in the grader's steps.
  for (const s of [CORE_SEC, between(AUX_RUBRIC, "## 5. ", "## 6. ")]) assert.match(s, /for a gauntlet also the same milestone, its opening or its start/);
  assert.match(between(CORE, "## 8. ", "## 9. "), /A gauntlet has two milestones.*a copy is a copy only of the same milestone/);
  assert.match(GRADER, /or a U\.S\. gauntlet that opens for entries or starts \(core\.md 4\.2\.5\), look back 60 days/);
  assert.match(GRADER, /or a U\.S\. gauntlet that opens for entries or starts \(aux\.md section 3\), look back 60 days/);
  assert.match(GRADER, /also when no covered company sells that product line/);
  assert.equal(GRADER.split("With no start graded yet, the first report that the event is under way is the start.").length, 3, "both passes");
  // Every other place that names the floor names the gauntlet too.
  assert.match(between(CORE, "## 1. Scope", "## 2. "), /a U\.S\. gauntlet for unmanned or autonomous systems that opens for entries or starts \(4\.2\.5\)/);
  assert.match(/^\| `new_challenge` \|.*$/m.exec(CORE)[0], /opens for entries \(70\) or whose event starts \(70\) \| 60 \|$/);
  assert.match(between(CORE, "## 9. ", "## 10. "), /when it opens for entries and again when its event starts/);
  assert.match(between(CORE, "## 11. ", "## 12. "), /underwater drones opened for entries; no covered company sells the line.* \| 70 \|/);
  assert.match(AUX_RUBRIC, /^\| A U\.S\. gauntlet for underwater drones opens for entries.*its trials began today \| 70 `material`, `floor:new_challenge`, each \|/m);
  // First seen on day three with no start graded: 70. A day-four story after that: no floor.
  const [c11, a9] = [between(CORE, "## 11. ", "## 12. "), AUX_RUBRIC];
  for (const [md, day3, day4] of [[c11, "70", "as before"], [a9, "70 `material`, `floor:new_challenge`", "the ladder's score, no floor"]]) {
    const at3 = md.split("\n").findIndex((l) => /no report of its start was graded; on Wednesday .* on day three \|/.test(l));
    assert.ok(at3 > 0, "the day-three example");
    const [three, four] = md.split("\n").slice(at3, at3 + 2).map((l) => l.split(" | "));
    assert.equal(three[1], day3);
    assert.match(four[0], /[Aa]fter that grade, a story on day four of the same event/);
    assert.equal(four[1], day4);
  }
});

test("the grader's steps name the exception to the out-of-scope fallback and the longer look-back", () => {
  assert.match(GRADER, /\(core\.md 4\.2\.5\), that bare grade takes `floor:new_challenge` instead, with or without a company named/);
  assert.match(GRADER, /`recent floor:new_challenge 60`, then `recent <TICKER> 60`/);
  assert.match(GRADER, /`aux-recent floor:new_challenge 60`, then/);
  assert.match(GRADER, /`aux-recent "<office>" 60`/);
});

// --- Coverage ----------------------------------------------------------------------------------------------------
const item = { id: 51, ticker: T, source_key: "syn_program", title: "Synthetic office opens a prize challenge for swarm software", url: "https://example.com/c/51",
  published: iso(2 * HOUR), first_seen: iso(HOUR) };
const cov = (over = {}, it = item) => normalizeGrade({ score: 70, why: "Synthetic office opened a prize challenge for swarm control software.", read_source: true, confidence: 0.8,
  rung: "permission", event_type: "pre_award", status: "pre_award", flags: ["reason:material", "floor:new_challenge"], ...over }, it, null, COVERED.tickers, FLOORS);

test("Coverage: a flagged grade under 60 is rejected, 60 and above is accepted, and nothing the floor never rescues is checked", () => {
  const low = cov({ score: 59 });
  assert.equal(low.ok, false);
  assert.match(low.error, /score 59 is below floor:new_challenge \(60, core\.md section 6\)/);
  for (const score of [60, 70, 88]) assert.equal(cov({ score }).ok, true, `score ${score}`);
  assert.equal(cov({ score: 20, flags: ["reason:promotional"] }).ok, true, "a teaser carries no flag and no floor");
  for (const reason of ["stale", "already_covered", "late_repost", "off_entity"]) assert.equal(cov({ score: 15, flags: [`reason:${reason}`, "floor:new_challenge"] }).ok, true, reason);
  assert.equal(cov({ score: null, band: "duplicate", flags: ["reason:duplicate", "floor:new_challenge", "dup_of:50"] }).ok, true, "a repost has no score");
  assert.equal(cov({ score: 10, flags: ["reason:out_of_scope", "floor:new_challenge"] }).ok, false, "out_of_scope never holds a flagged opening under the floor");
});

test("Coverage: a late_first_sighting keeps this floor and no other; a challenge closed when first seen carries no flag and no floor", () => {
  const late = { ...item, published: iso(40 * 24 * HOUR) };
  const L = "late_first_sighting";
  const low = cov({ score: 55, flags: ["reason:material", "floor:new_challenge", L] }, late);
  assert.equal(low.ok, false);
  assert.match(low.error, /score 55 is below floor:new_challenge \(60/);
  for (const score of [60, 70, 79]) assert.equal(cov({ score, flags: ["reason:material", "floor:new_challenge", L] }, late).ok, true, `score ${score}`);
  assert.equal(cov({ score: 20, flags: ["reason:stale"] }, late).ok, true, "closed when first seen");
  assert.equal(cov({ score: 45, flags: ["reason:material", L] }, late).ok, true, "closed when first seen, a late record");
  assert.equal(cov({ score: 50, flags: ["reason:material", "floor:unmanned_award", L] }, late).ok, true, "the award floor is still unchecked");
  assert.match(cov({ score: 55, flags: ["reason:material", "floor:unmanned_award", "floor:new_challenge", L] }, late).error, /below floor:new_challenge \(60/);
  assert.equal(cov({ score: 5, flags: ["reason:material", "floor:new_challenge", L, "archive_burst"] }, late).ok, true, "an archive burst keeps its own rule");
});

test("an item that names one round's winners and opens the next is held to the higher floor on both pages", () => {
  const both = ["reason:material", "floor:new_challenge", "floor:unmanned_award"];
  assert.equal(cov({ score: 70, flags: both }).ok, true);
  assert.match(cov({ score: 62, flags: both }).error, /below floor:unmanned_award \(65/);
  assert.equal(aux({ score: 70, flags: both }).ok, true);
  assert.match(aux({ score: 62, band: "borderline", flags: both }).error, /below floor:unmanned_award \(65/);
  for (const md of [CORE, AUX_RUBRIC]) assert.match(md, /^\| .*winners of a drone challenge's first round.*opens its second round for entries \| 70 /m);
});

test("a grade may cite core 4.2.5 and the floor as rules", () => {
  const index = ruleIndex();
  for (const id of ["core:4.2.5", "floor:new_challenge"]) assert.ok(index.has(id), id);
});

// --- Auxiliary ---------------------------------------------------------------------------------------------------
const auxGrade = (over = {}) => ({ item_id: 14, entity: "DIU", score: 70, band: "digest", event_type: "program",
  why: "DIU opened a prize challenge for drone-swarm control software; no amount stated.", reads_through: [],
  flags: ["reason:material", "floor:new_challenge"], confidence: 0.8, read_source: true, dup_of: null, covered_ticker: null, ...over });
const aux = (over, opts = {}) => normalizeAuxGrade(auxGrade(over), { covered: [T], dupExists: () => true, ...opts });

test("Auxiliary: a flagged grade under 60 is rejected with this floor's own words; 60 and above is accepted", () => {
  const low = aux({ score: 48, band: "borderline", flags: ["reason:minor", "floor:new_challenge"] });
  assert.equal(low.ok, false);
  assert.match(low.error, /score 48 is below floor:new_challenge \(60, auxiliary\.md section 3, "New defense challenges"; core\.md section 6\)/);
  assert.match(low.error, /drop the flag if the item is not the opening of a challenge, prize competition or solicitation/);
  assert.match(low.error, /and is not a U\.S\. gauntlet for unmanned or autonomous systems opening for entries or starting/);
  const ok = aux({ score: 60, band: "borderline", flags: ["reason:minor", "floor:new_challenge"] });
  assert.equal(ok.ok, true, ok.error);
  assert.deepEqual(JSON.parse(ok.grade.flags), ["reason:minor", "floor:new_challenge"]);
  for (const [score, band] of [[70, "digest"], [84, "digest"], [93, "lead"]]) assert.equal(aux({ score, band }).ok, true, `score ${score}`);
  assert.equal(aux({ score: 48, band: "borderline", flags: ["reason:minor"] }).ok, true, "no flag, no floor");
});

test("Auxiliary: stale, off_topic and duplicate keep their own rules; a late_first_sighting keeps this floor; an unnamed floors option entry still rejects", () => {
  assert.equal(aux({ score: 20, band: "reject", flags: ["reason:stale", "floor:new_challenge"] }).ok, true);
  assert.equal(aux({ score: 8, band: "reject", flags: ["reason:off_topic", "floor:new_challenge"] }).ok, true);
  assert.equal(aux({ score: null, band: "duplicate", flags: ["reason:duplicate", "floor:new_challenge"], dup_of: 7 }).ok, true);
  const late = aux({ score: 55, band: "borderline", flags: ["reason:minor", "floor:new_challenge", "late_first_sighting"] });
  assert.match(late.error, /score 55 is below floor:new_challenge \(60.*or had already closed when first seen/);
  assert.equal(aux({ score: 60, band: "borderline", flags: ["reason:minor", "floor:new_challenge", "late_first_sighting"] }).ok, true);
  assert.equal(aux({ score: 55, band: "borderline", flags: ["reason:minor", "late_first_sighting"] }).ok, true, "closed when first seen: no flag, no floor");
  assert.match(aux({ score: 60, band: "borderline", flags: ["reason:minor", "floor:syn_other"] }, { floors: { syn_other: 65 } }).error,
    /below floor:syn_other \(65, auxiliary\.md section 3; core\.md section 6\)\. Score at least the floor, or drop the flag if the floor does not apply\./);
});

// --- Both pages through the API (admin submissions, no claim) ------------------------------------------------------
test("API: a flagged 48 is rejected on both pages and a flagged 60 is accepted", async () => {
  const env = { DB: zenithDb(), ...TOKENS };
  let rowid = 0;
  const addItem = () => Number(env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified, ingested_at, state)
    VALUES (?, 'syn_program', ?, ?, 'Synthetic office opens a challenge', ?, NULL, ?, 0, ?, 'pending')`).run(++rowid, T, `https://example.com/cov/${rowid}`, iso(2 * HOUR), iso(HOUR), iso()).lastInsertRowid);
  const addAux = () => Number(env.DB.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, published, category, nm_first_seen,
      ingested_at, state, coverage_subject) VALUES (?, 'syn_program', 'syn_program', 'Synthetic program', 'program', ?, 'Synthetic office opens a challenge', ?, NULL, ?, ?, 'pending', 1)`)
    .run(++rowid, `https://example.com/aux/${rowid}`, iso(2 * HOUR), iso(HOUR), iso()).lastInsertRowid);
  const flags = ["reason:material", "floor:new_challenge"];
  const [c48, c60, a48, a60] = [addItem(), addItem(), addAux(), addAux()];
  const g = (item_id, score) => ({ item_id, score, why: "Synthetic office opened a small solicitation.", read_source: true, confidence: 0.8, flags });
  const covRes = await request(worker, env, "POST", "/v1/grades", { role: "admin", body: { grades: [g(c48, 48), g(c60, 60)] } });
  assert.equal(covRes.status, 200, JSON.stringify(covRes.body));
  assert.equal(covRes.body.accepted, 1);
  assert.match(JSON.stringify(covRes.body.rejected), /below floor:new_challenge \(60/);
  const ag = (item_id, score) => auxGrade({ item_id, score, band: "borderline", flags });
  const auxRes = await request(worker, env, "POST", "/v1/aux/grades", { role: "admin", body: { run_id: "syn-run", grades: [ag(a48, 48), ag(a60, 60)] } });
  assert.equal(auxRes.status, 200, JSON.stringify(auxRes.body));
  assert.equal(auxRes.body.accepted, 1);
  assert.equal(auxRes.body.rejected.length, 1);
  assert.equal(auxRes.body.rejected[0].item_id, a48);
  assert.match(auxRes.body.rejected[0].error, /below floor:new_challenge \(60/);
});
