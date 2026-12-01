// Grade checks: the store of the shadow checker (grade_checks, grader_texts, replay_checks, ground_submits).
// Synthetic rows only (example.com, syn_* ids, TST and TS2).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { zenithDb } from "./helpers/worker-env.js";

const MIGRATION = new URL("../worker/migrations/0042_grade_checks.sql", import.meta.url);
const H64 = "a".repeat(64);

function checkRow(over = {}) {
  return { universe_id: "u1", pipeline: "coverage", grade_id: 1, item_id: 1, v: 1, mode: "shadow", at: "2026-06-10T00:00:00.000Z", raw: "matched",
    sent_facts: 0, served_text: 1, entity: "named", flags_json: "[]", detail_json: "{}", ...over };
}
function insert(db, table, row) {
  const keys = Object.keys(row);
  db.db.prepare(`INSERT INTO ${table} (${keys.join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`).run(...keys.map((k) => row[k]));
}

test("KC-T1: the tables refuse UPDATE and DELETE; CHECKs refuse long JSON, long bodies and another class; the file is idempotent", () => {
  const db = zenithDb();
  insert(db, "grade_checks", checkRow());
  insert(db, "grader_texts", { universe_id: "u1", pipeline: "coverage", grade_id: 1, item_id: 1, class: "grader", url: "https://example.com/syn",
    sha: H64, chars: 30, body: "A synthetic passage of thirty.", at: "2026-06-10T00:00:00.000Z" });
  insert(db, "replay_checks", { universe_id: "u1", replay_id: "syn_replay", golden_id: 1, ticker: "TST", pass: 1, v: 1, at: "2026-06-10T00:00:00.000Z",
    sent_facts: 0, entity: "named", flags_json: "[]", detail_json: "{}" });
  insert(db, "ground_submits", { universe_id: "u1", pipeline: "replay", at: "2026-06-10T00:00:00.000Z", attempt: 1, replay_id: "syn_replay" });
  for (const t of ["grade_checks", "grader_texts", "replay_checks", "ground_submits"]) {
    assert.throws(() => db.db.prepare(`UPDATE ${t} SET universe_id = 'u2'`).run(), /append-only/, `${t} update`);
    assert.throws(() => db.db.prepare(`DELETE FROM ${t}`).run(), /append-only/, `${t} delete`);
  }
  assert.throws(() => insert(db, "grade_checks", checkRow({ grade_id: 2, detail_json: JSON.stringify({ x: "y".repeat(12_000) }) })), /CHECK/);
  assert.throws(() => insert(db, "grade_checks", checkRow({ grade_id: 3, flags_json: JSON.stringify(["z".repeat(1_000)]) })), /CHECK/);
  assert.throws(() => insert(db, "grade_checks", checkRow({ grade_id: 4, facts: 17 })), /CHECK/);
  assert.throws(() => insert(db, "grade_checks", checkRow({ grade_id: 5, mag_set: 2 })), /CHECK/);
  assert.throws(() => insert(db, "grade_checks", checkRow({ grade_id: 6, entity: "maybe" })), /CHECK/);
  assert.throws(() => insert(db, "grade_checks", checkRow({ grade_id: 1 })), /UNIQUE/);
  const gt = (over) => ({ universe_id: "u1", pipeline: "coverage", grade_id: 9, item_id: 1, class: "grader", url: null, sha: H64, chars: 20,
    body: "x".repeat(20), at: "2026-06-10T00:00:00.000Z", ...over });
  assert.throws(() => insert(db, "grader_texts", gt({ body: "x".repeat(1_501), chars: 1_500 })), /CHECK/);
  assert.throws(() => insert(db, "grader_texts", gt({ class: "worker" })), /CHECK/);
  assert.throws(() => insert(db, "grader_texts", gt({ url: `https://example.com/${"p".repeat(300)}` })), /CHECK/);
  const gs = (over) => ({ universe_id: "u1", pipeline: "coverage", at: "2026-06-10T00:00:00.000Z", attempt: 1, ...over });
  assert.throws(() => insert(db, "ground_submits", gs({ attempt: 100 })), /CHECK/);
  assert.throws(() => insert(db, "ground_submits", gs({ guide: "abc" })), /CHECK/);
  assert.throws(() => insert(db, "ground_submits", gs({ pipeline: "headlines" })), /CHECK/);
  assert.throws(() => insert(db, "ground_submits", gs({ refs_json: JSON.stringify({ held: ["r".repeat(2_000)] }) })), /CHECK/);
  const before = db.rows("SELECT type, name, sql FROM sqlite_master ORDER BY name");
  db.exec(readFileSync(MIGRATION, "utf8"));
  assert.deepEqual(db.rows("SELECT type, name, sql FROM sqlite_master ORDER BY name"), before, "applying the file again changes nothing");
  const names = ["grade_checks", "grader_texts", "replay_checks", "ground_submits", "grade_checks_at", "grade_checks_item", "replay_checks_replay",
    "ground_submits_at", "grade_checks_no_update", "grade_checks_no_delete", "grader_texts_no_update", "grader_texts_no_delete",
    "replay_checks_no_update", "replay_checks_no_delete", "ground_submits_no_update", "ground_submits_no_delete"];
  assert.equal(db.rows(`SELECT COUNT(*) AS n FROM sqlite_master WHERE name IN (${names.map(() => "?").join(", ")})`, ...names)[0].n, 16);
});
