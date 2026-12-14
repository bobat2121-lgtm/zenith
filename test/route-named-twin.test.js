// ROUTE_NAMED twin SQL (lib.js GATE_DROP_REASONS, rivalDroppedSql, rivalOnCoverageSql, auxBandShownSql,
// movedOffSql) and item-record.js hiddenBy agree on every twin state. Synthetic rows only: ticker TST,
// syn_* source keys, example.com URLs.
import test from "node:test";
import assert from "node:assert/strict";
import { hookJsonImports, zenithDb } from "./helpers/worker-env.js";

hookJsonImports();
const lib = await import("../worker/src/lib.js");
const { hiddenBy } = await import("../worker/src/item-record.js");
const { AUX_RIVAL_TWIN_SQL } = await import("../worker/src/brief-sections.js");
const AT = "2026-01-15T00:00:00.000Z";

// Twin states: [state, skip_reason, role, named_via]
const STATES = [
  ["skipped", "rival_no_key_account", "rival", null],
  ["skipped", "not_named", "customer", "title"],
  ["skipped", "not_named", "customer", null],
  ["skipped", "not_named", "relationship", "owner:moved"],
  ["skipped", "stale_on_arrival", "rival", null],
  ["skipped", "muted_source", "customer", null],
  ["pending", null, "rival", null],
  ["graded", null, "rival", null],
  ["graded", null, "customer", "title"],
  ["pending", null, "customer", "aux:7"],
  ["claimed", null, "rival", "aux:7"],
  ["graded", null, "customer", "aux:7"],
  ["skipped", "grading_failed", "customer", "aux:7"],
  ["skipped", "muted_source", "rival", "aux:7"],
  null, // no coverage copy
];
const BANDS = [null, "covered", "digest", "duplicate"];

function seed(states = STATES) {
  const d1 = zenithDb();
  let row = 0;
  const cases = [];
  for (const st of states) {
    for (const band of BANDS) {
      for (const subject of [0, 1]) {
        row += 1;
        if (st) {
          d1.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, nm_first_seen, ingested_at, state, skip_reason, role, named_via)
            VALUES (?, 'syn_cp', 'TST', ?, 't', ?, ?, ?, ?, ?, ?)`).run(row, `https://example.com/${row}`, AT, AT, st[0], st[1], st[2], st[3]);
        }
        const a = d1.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, nm_first_seen, ingested_at, state, coverage_subject)
          VALUES (?, 'syn_aux', 'syn', 'Syn', 'private', ?, 't', ?, ?, ?, ?)`).run(row, `https://example.com/${row}`, AT, AT, band ? "graded" : "pending", subject);
        const id = Number(a.lastInsertRowid);
        if (band) {
          const g = d1.db.prepare(`INSERT INTO aux_grades (item_id, run_id, entity, score, band, graded_at) VALUES (?, 'syn_run', 'Syn', ?, ?, ?)`)
            .run(id, band === "digest" ? 75 : null, band, AT);
          d1.db.prepare("UPDATE aux_items SET grade_id = ? WHERE id = ?").run(Number(g.lastInsertRowid), id);
        }
        cases.push({ id, st, band, subject });
      }
    }
  }
  return { d1, cases };
}

test("RT-1: the twin SQL and item-record hiddenBy agree on every twin state, band and coverage_subject, switch on and off", () => {
  const { d1, cases } = seed();
  const shownSql = (routeNamed) => `SELECT i.id FROM aux_items i LEFT JOIN aux_grades g ON g.id = i.grade_id
    WHERE (g.band IS NULL OR g.band != 'covered' OR ${lib.rivalDroppedSql("i")})
      AND ${routeNamed ? `(i.coverage_subject = 0 OR i.grade_id IS NOT NULL OR ${lib.rivalDroppedSql("i")})` : "(i.coverage_subject = 0 OR i.grade_id IS NOT NULL)"}
      AND NOT ${lib.rivalOnCoverageSql("i")}`;
  for (const routeNamed of [false, true]) {
    const shown = new Set(d1.rows(shownSql(routeNamed)).map((r) => r.id));
    for (const c of cases) {
      const twin = c.st ? { kind: "coverage", state: c.st[0], skip_reason: c.st[1], role: c.st[2], named_via: c.st[3] } : null;
      const item = { state: c.band ? "graded" : "pending", coverage_subject: c.subject, grade_id: c.band ? 1 : null };
      const hidden = hiddenBy("aux", item, c.band ? { band: c.band } : null, twin, { routeNamed }).includes("covered");
      assert.equal(!hidden, shown.has(c.id), `${JSON.stringify(c)} routeNamed=${routeNamed}`);
    }
  }
  // auxBandShownSql adds the duplicate hide on top of the same twin rules.
  const band = new Set(d1.rows(`SELECT i.id FROM aux_items i LEFT JOIN aux_grades g ON g.id = i.grade_id WHERE ${lib.auxBandShownSql("i", "g.band")}`).map((r) => r.id));
  for (const c of cases) {
    const twin = c.st ? { kind: "coverage", state: c.st[0], skip_reason: c.st[1], role: c.st[2], named_via: c.st[3] } : null;
    const hid = hiddenBy("aux", { state: "graded", coverage_subject: 0, grade_id: 1 }, c.band ? { band: c.band } : null, twin);
    assert.equal(band.has(c.id), !hid.includes("covered") && !hid.includes("duplicate"), JSON.stringify(c));
  }
});

test("RT-2: with no not_named row and no named_via, the new SQL gives the old rows (switch off is byte-for-byte in results)", () => {
  const { d1 } = seed(STATES.filter((st) => !st || (st[1] !== "not_named" && st[3] == null)));
  const oldDropped = `EXISTS (SELECT 1 FROM items c WHERE c.nm_rowid = i.nm_rowid AND c.state = 'skipped' AND c.skip_reason = 'rival_no_key_account')`;
  const oldOn = `EXISTS (SELECT 1 FROM items c WHERE c.nm_rowid = i.nm_rowid AND c.state != 'skipped' AND c.role = 'rival')`;
  const ids = (where) => d1.rows(`SELECT i.id FROM aux_items i WHERE ${where} ORDER BY i.id`).map((r) => r.id);
  assert.deepEqual(ids(lib.rivalDroppedSql("i")), ids(oldDropped));
  assert.deepEqual(ids(lib.rivalOnCoverageSql("i")), ids(oldOn));
  assert.equal(AUX_RIVAL_TWIN_SQL, lib.rivalOnCoverageSql("i"));
  assert.equal(lib.gateDroppedSql, lib.rivalDroppedSql);
  assert.equal(lib.twinShownSql, lib.rivalOnCoverageSql);
});

test("RT-3: movedOffSql is a gate stub or a moved row (graded or not); nothing else", () => {
  const { d1 } = seed();
  const moved = d1.rows(`SELECT DISTINCT i.state, i.skip_reason FROM items i WHERE ${lib.movedOffSql("i")} ORDER BY 1, 2`).map((r) => `${r.state}:${r.skip_reason}`);
  assert.deepEqual(moved, ["skipped:not_named", "skipped:rival_no_key_account"]);
  assert.deepEqual(lib.GATE_DROP_REASONS, ["rival_no_key_account", "not_named"]);
});
