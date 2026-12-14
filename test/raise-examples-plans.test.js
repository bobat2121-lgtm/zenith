// Query plans of the raise statements (worker/src/raise-examples.js) on a database built from every migration file:
//   EC-P1 the claim pool is two covering-index searches and a primary-key read, its in-force test on the label
//         index; the capture reads label rows by primary-key range; the raise_shown read starts on run_facts_first
//         then claim_inputs_run; raise_kept on the label index; the golden twin reads on their indexes (the story
//         indexes are partial, so each statement keeps IS NOT NULL); the no-ref golden read a scan of golden_items;
//         the first-seen read by primary key. No statement scans items, grades, feedback or raise_examples.
import test from "node:test";
import assert from "node:assert/strict";
import { hookJsonImports, zenithDb } from "./helpers/worker-env.js";

hookJsonImports();
const RX = await import("../worker/src/raise-examples.js");
const db = zenithDb();
const plan = (sql) => db.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all().map((r) => r.detail);
const has = (p, re, label) => assert.ok(p.some((d) => re.test(d)), `${label}: ${p.join(" | ")}`);
const noScan = (p, tables, label) => {
  for (const t of tables) assert.ok(!p.some((d) => new RegExp(`^SCAN ${t}\\b(?! USING COVERING INDEX)`).test(d)), `${label} scans ${t}: ${p.join(" | ")}`);
};

test("EC-P1: the claim pool: two covering-index searches, the rows by primary key, the in-force test on the label index", () => {
  const cov = plan(RX.CLAIM_SQL.pool.coverage);
  has(cov, /SEARCH raise_examples USING COVERING INDEX raise_examples_subject \(pipeline=\? AND universe_id=\? AND subject=\?\)/, "pool subject");
  has(cov, /SEARCH raise_examples USING COVERING INDEX raise_examples_source \(pipeline=\? AND universe_id=\? AND source_key=\?\)/, "pool source");
  has(cov, /SEARCH x USING INTEGER PRIMARY KEY/, "pool rows");
  has(cov, /SEARCH f USING INTEGER PRIMARY KEY/, "pool label");
  has(cov, /SEARCH n USING INDEX idx_feedback_item \(item_id=\? AND ticker=\? AND id>\?\)/, "pool in force");
  noScan(cov, ["raise_examples", "feedback", "x", "f", "n"], "pool");
  const aux = plan(RX.CLAIM_SQL.pool.aux);
  has(aux, /COVERING INDEX raise_examples_subject/, "aux pool subject");
  has(aux, /COVERING INDEX raise_examples_source/, "aux pool source");
  has(aux, /SEARCH n USING INDEX aux_feedback_item \(item_id=\? AND rowid>\?\)/, "aux pool in force");
  noScan(aux, ["raise_examples", "aux_feedback", "x", "f", "n"], "aux pool");
});

test("EC-P1: the golden twin reads: story twins on the partial story indexes, duplicates on idx_grades_dup_of and idx_grades_item, no-ref golden a scan of golden_items, first sightings by primary key", () => {
  const story = plan(RX.CLAIM_SQL.storyTwins);
  has(story, /SEARCH items USING INDEX idx_items_story_key \(story_key=\?\)/, "story_key");
  has(story, /SEARCH items USING INDEX idx_items_story_of \(story_of=\?\)/, "story_of");
  noScan(story, ["items"], "story twins");
  for (const k of ["storyTwins", "dupTwins", "refDups"]) assert.match(RX.CLAIM_SQL[k], /IS NOT NULL/, k);
  has(plan(RX.CLAIM_SQL.dupTwins), /SEARCH grades USING INDEX idx_grades_dup_of \(dup_of=\?\)/, "dup_of read (text bound)");
  assert.match(RX.CLAIM_SQL.dupTwins, /CAST\(value AS TEXT\)/);
  has(plan(RX.CLAIM_SQL.refDups), /SEARCH grades USING INDEX idx_grades_item \(item_id=\?\)/, "the refs' own dup_of");
  assert.deepEqual(plan(RX.CLAIM_SQL.noRef), ["SCAN golden_items"]);
  assert.deepEqual(plan(RX.CLAIM_SQL.golden), ["SCAN golden_items"]);
  // The armed tests' item copies: the armed replays on replays_status, their copies by primary key.
  const copies = plan(RX.CLAIM_SQL.copies);
  has(copies, /SEARCH replay_items USING PRIMARY KEY \(replay_id=\?\)/, "copies by test");
  has(copies, /SEARCH replays USING INDEX replays_status \(status=\?\)/, "armed tests");
  noScan(copies, ["replay_items", "replays"], "copies");
  const first = plan(RX.CLAIM_SQL.firstSeen);
  has(first, /SEARCH items USING INTEGER PRIMARY KEY \(rowid=\?\)/, "first sightings");
  noScan(first, ["items"], "first sightings");
});

test("EC-P1: the capture on primary-key ranges; raise_shown on run_facts_first then claim_inputs_run, its other reads by index; raise_kept on the label index", () => {
  for (const p of ["coverage", "aux"]) {
    const c = plan(RX.RAISE_SQL.candidates[p]);
    assert.equal(c[0], "SEARCH f USING INTEGER PRIMARY KEY (rowid>?)", p);
    noScan(c, ["f", "i", "g"], `capture ${p}`);
  }
  assert.deepEqual(plan(RX.SHOWN_SQL.served), ["SEARCH f USING COVERING INDEX run_facts_first (first_at>? AND first_at<?)", "SEARCH c USING INDEX claim_inputs_run (run_id=?)"]);
  has(plan(RX.SHOWN_SQL.bySubject), /SEARCH raise_examples USING INDEX raise_examples_subject \(pipeline=\? AND universe_id=\? AND subject=\?\)/, "shown by subject");
  has(plan(RX.SHOWN_SQL.byId), /SEARCH raise_examples USING INTEGER PRIMARY KEY/, "shown by id");
  has(plan(RX.SHOWN_SQL.later.coverage), /SEARCH feedback USING INDEX idx_feedback_item \(item_id=\?\)/, "shown labels");
  has(plan(RX.SHOWN_SQL.later.aux), /SEARCH aux_feedback USING INDEX aux_feedback_item \(item_id=\?\)/, "shown aux labels");
  has(plan(RX.RAISE_SQL.inForce.coverage), /SCAN feedback USING COVERING INDEX idx_feedback_item/, "raise_kept");
  has(plan(RX.RAISE_SQL.inForce.aux), /SCAN aux_feedback USING COVERING INDEX aux_feedback_item/, "raise_kept aux");
});
