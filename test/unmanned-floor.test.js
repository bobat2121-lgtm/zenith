// The unmanned-system award floor (core.md 4.2.1 and section 6, auxiliary.md section 3): raise-only, flag
// floor:unmanned_award. The floor table row is read by parseFloors, so the Coverage API rejects a flagged grade under
// its minimum; normalizeAuxGrade takes the same minimum from core.md and rejects a flagged Auxiliary grade under it.
// Synthetic rows only (TST-style tickers picked from covered.json, example.com URLs, Example Corp).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { hookJsonImports, zenithDb, TOKENS, request } from "./helpers/worker-env.js";

hookJsonImports();
const { default: worker } = await import("../worker/src/index.js");
const { CORE, AUX_RUBRIC } = await import("../worker/src/rubric.generated.js");
const { parseFloors, normalizeGrade } = await import("../worker/src/lib.js");
const { normalizeAuxGrade, AUX_FLOORS, AUX_FLOOR_IDS } = await import("../worker/src/auxiliary.js");
const { default: COVERED } = await import("../worker/src/covered.json");

const FLOORS = parseFloors(CORE);
const HOUR = 3_600_000;
const iso = (msAgo = 0) => new Date(Date.now() - msAgo).toISOString();
const T = COVERED.tickers[0];

test("the floor table carries unmanned_award at 65, a plain minimum; the aux check reads the same number", () => {
  assert.deepEqual(FLOORS.unmanned_award, { floor: 65, fixed: false, undisclosed: null });
  assert.ok(AUX_FLOOR_IDS.includes("unmanned_award"));
  assert.equal(AUX_FLOORS.unmanned_award, 65);
  assert.ok(Object.isFrozen(AUX_FLOORS));
});

test("both rubrics write the ladders and the flag", () => {
  assert.match(CORE, /\bVersion 3\.6, 2026-12-18 /);
  assert.match(CORE, /\| Unmanned-system award floor \| 94 \| 92 \| 90 \| 82 \| 76 \| 72 \| 65 \|/);
  assert.match(CORE, /a later copy of the same award .* is a duplicate only when the canonical item is graded at or above/);
  assert.match(CORE, /`ceiling_only`, `multi_award`, `estimate`/);
  assert.match(AUX_RUBRIC, /\bVersion 1\.10, 2026-12-18 /);
  assert.match(AUX_RUBRIC, /\| Floor \| 89 \| 86 \| 82 \| 76 \| 72 \| 65 \|/);
  assert.match(AUX_RUBRIC, /\| Floor \| 92 \| 90 \| 82 \| 76 \| 72 \| 65 \|/);
  assert.match(AUX_RUBRIC, /`floor:unmanned_award` \(section 3, "Unmanned-system awards"\)/);
  assert.match(AUX_RUBRIC, /The digest is never a duplicate of a paragraph row\./);
  assert.match(AUX_RUBRIC, /\(unmanned systems: <term>\)`\).*`reason:off_topic`/);
});

test("both rubrics count a prize-challenge winner as an award; finalists and advancing teams are left as they were", () => {
  const line = (md) => { const m = /^- \*\*Prize-challenge wins \(owner:2026-12-22, raise-only\):\*\*.*$/m.exec(md); assert.ok(m); return m[0]; };
  for (const s of [line(CORE), line(AUX_RUBRIC)]) {
    assert.match(s, /a named winner of a government prize challenge or prize competition/);
    assert.match(s, /the software, autonomy or AI that runs them/);
    assert.match(s, /Each of several equal winners counts, with `multi_award`/);
    assert.match(s, /with no amount the (rung|floor) is 65/);
    assert.match(s, /Finalists, and teams that only advance to a next phase or round, get nothing from this line and are graded as before\./);
  }
  assert.match(line(CORE), /on this page only a covered winner takes the floor/);
  assert.match(line(CORE), /The section 7 noise line for awards and "named to" lists never applies to such a win/);
  assert.match(line(AUX_RUBRIC), /No awards and recognition line .* holds such a win below it/);
  assert.match(CORE, /awards and "named to" lists \(a prize-challenge win under 4\.2\.1 is not one\)/);
  assert.match(AUX_RUBRIC, /\| `promotional` \| Awards and recognition \(not a prize-challenge win, section 3\)/);
  assert.ok(CORE.indexOf("**Prize-challenge wins") < CORE.indexOf("**Who gets the unmanned floor:**"), "inside the unmanned award block");
});

test("Coverage: a prize-challenge win by outside companies on a program row takes 65 on the item's own grade; other peer wins stay out of scope", () => {
  const from = CORE.indexOf("- **Outside winners (raise-only):**");
  assert.ok(from > CORE.indexOf("**Who gets the unmanned floor:**"));
  const rule = CORE.slice(from, CORE.indexOf("| p | ≥50", from));
  assert.match(rule, /`COUNTERPARTY: role=program`/);
  assert.match(rule, /own grade \(the bare item_id\) then takes `floor:unmanned_award` at 65, whatever ticker the row carries/);
  assert.match(rule, /The score is the higher of 65 and every other reading/);
  assert.match(rule, /Not for finalists or advancing teams, a contract or order outside a prize challenge, .*Drone Dominance Program .*Army SRR/);
  const section = (n) => CORE.slice(CORE.indexOf(`\n## ${n}. `), CORE.indexOf(`\n## ${n + 1}. `));
  assert.match(section(1), /a prize-challenge win by outside companies on a program row \(4\.2\.1, "Outside winners"\)/);
  assert.match(section(8), /`recent floor:unmanned_award 60`.*under any ticker/);
  assert.match(section(9), /\*\*Outside prize-challenge winners:\*\*.*the bare item_id grade takes `floor:unmanned_award` at 65/);
  assert.match(readFileSync(new URL("../grader/GRADER.md", import.meta.url), "utf8").replace(/\s+/g, " "), /\(core\.md 4\.2\.1, "Outside winners"\), that bare grade takes `floor:unmanned_award` at 65/);
});

// --- Coverage: normalizeGrade with the bundled floors ------------------------------------------------------------
const item = { id: 41, ticker: T, source_key: "syn_contracts", title: "Synthetic Army UAS order", url: "https://example.com/a/41",
  published: iso(2 * HOUR), first_seen: iso(HOUR) };
const cov = (over = {}) => normalizeGrade({ score: 70, why: "Army UAS order, obligated $1.2M.", read_source: true, confidence: 0.8,
  flags: ["reason:material", "floor:unmanned_award"], ...over }, item, null, COVERED.tickers, FLOORS);

test("Coverage: a flagged grade under 65 is rejected; at 65 and above it is accepted; the no-floor reasons and late_first_sighting are not checked", () => {
  const low = cov({ score: 60 });
  assert.equal(low.ok, false);
  assert.match(low.error, /score 60 is below floor:unmanned_award \(65, core\.md section 6\)/);
  for (const score of [65, 72, 94]) assert.equal(cov({ score }).ok, true, `score ${score}`);
  assert.equal(cov({ score: 60, flags: ["reason:material"] }).ok, true, "no flag, no floor");
  assert.equal(cov({ score: 20, flags: ["reason:stale", "floor:unmanned_award"] }).ok, true, "the floor never rescues stale");
  assert.equal(cov({ score: null, band: "duplicate", flags: ["reason:duplicate", "floor:unmanned_award", "dup_of:40"] }).ok, true, "a duplicate has no score");
  const late = { ...item, published: iso(40 * 24 * HOUR), first_seen: iso(HOUR) };
  const r = normalizeGrade({ score: 60, why: "Late record of an Army UAS order.", read_source: true, confidence: 0.8,
    flags: ["reason:material", "floor:unmanned_award", "late_first_sighting"] }, late, null, COVERED.tickers, FLOORS);
  assert.equal(r.ok, true, r.error);
});

// --- Auxiliary: normalizeAuxGrade ---------------------------------------------------------------------------------
const auxGrade = (over = {}) => ({ item_id: 12, entity: "Example Corp", score: 70, band: "digest", event_type: "contract",
  why: "Army awarded Example Corp an obligated $9M UAS order.", reads_through: [], flags: ["reason:material", "floor:unmanned_award"],
  confidence: 0.8, read_source: true, dup_of: null, covered_ticker: null, ...over });
const aux = (over, opts = {}) => normalizeAuxGrade(auxGrade(over), { covered: [T], dupExists: () => true, ...opts });

test("Auxiliary: normalizeAuxGrade accepts floor:unmanned_award and rejects a flagged grade under 65", () => {
  const ok = aux({ score: 65, band: "borderline" });
  assert.equal(ok.ok, true, ok.error);
  assert.deepEqual(JSON.parse(ok.grade.flags), ["reason:material", "floor:unmanned_award"]);
  for (const [score, band] of [[72, "digest"], [89, "digest"], [92, "lead"]]) assert.equal(aux({ score, band }).ok, true, `score ${score}`);
  const low = aux({ score: 60, band: "borderline", flags: ["reason:minor", "floor:unmanned_award"] });
  assert.equal(low.ok, false);
  assert.match(low.error, /score 60 is below floor:unmanned_award \(65, auxiliary\.md section 3/);
  assert.match(low.error, /drop the flag if the award is not for an unmanned, uncrewed or autonomous system/);
  assert.equal(aux({ score: 60, band: "borderline", flags: ["reason:minor"] }).ok, true, "no flag, no floor");
});

test("Auxiliary: the floor never rescues stale, off_topic, duplicate or covered_name, and a late_first_sighting keeps its own rule", () => {
  assert.equal(aux({ score: 20, band: "reject", flags: ["reason:stale", "floor:unmanned_award"] }).ok, true);
  assert.equal(aux({ score: 8, band: "reject", flags: ["reason:off_topic", "floor:unmanned_award"] }).ok, true);
  assert.equal(aux({ score: null, band: "duplicate", flags: ["reason:duplicate", "floor:unmanned_award"], dup_of: 7 }).ok, true);
  assert.equal(aux({ score: null, band: "covered", flags: ["reason:covered_name", "floor:unmanned_award"], covered_ticker: T }).ok, true);
  assert.equal(aux({ score: 60, band: "borderline", flags: ["reason:material", "floor:unmanned_award", "late_first_sighting"] }).ok, true);
});

test("Auxiliary: the floors option replaces the bundled minimums; unknown floor ids are ignored", () => {
  assert.equal(aux({ score: 70, band: "digest" }, { floors: { unmanned_award: 75 } }).ok, false);
  assert.equal(aux({ score: 60, band: "borderline" }, { floors: {} }).ok, true);
  assert.equal(aux({ score: 30, band: "reject", flags: ["reason:noise", "floor:syn_unknown"] }).ok, true);
});

// --- Both pages through the API (admin submissions, no claim) --------------------------------------------------
let rowid = 0;
function addAux(env) {
  const r = env.DB.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, published, category, nm_first_seen,
      ingested_at, state, coverage_subject) VALUES (?, 'syn_contracts', 'syn_contracts', 'Synthetic contracts', 'program', ?, ?, ?, NULL, ?, ?, 'pending', 1)`)
    .run(++rowid, `https://example.com/aux/${rowid}`, "War.gov contracts (unmanned systems: unmanned aircraft) synthetic row", iso(2 * HOUR), iso(HOUR), iso());
  return Number(r.lastInsertRowid);
}
function addItem(env) {
  const r = env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified, ingested_at, state)
    VALUES (?, 'syn_contracts', ?, ?, 'Synthetic Army UAS order', ?, NULL, ?, 0, ?, 'pending')`).run(++rowid, T, `https://example.com/cov/${rowid}`, iso(2 * HOUR), iso(HOUR), iso());
  return Number(r.lastInsertRowid);
}

test("API: a flagged 60 is rejected on both pages and a flagged 65 is accepted", async () => {
  const env = { DB: zenithDb(), ...TOKENS };
  const [c60, c65] = [addItem(env), addItem(env)];
  const g = (item_id, score) => ({ item_id, score, why: "Army UAS order, obligated, small against the base.", read_source: true, confidence: 0.8,
    flags: ["reason:material", "floor:unmanned_award"] });
  const covRes = await request(worker, env, "POST", "/v1/grades", { role: "admin", body: { grades: [g(c60, 60), g(c65, 65)] } });
  assert.equal(covRes.status, 200, JSON.stringify(covRes.body));
  assert.equal(covRes.body.accepted, 1);
  assert.equal(covRes.body.rejected.length, 1);
  assert.match(JSON.stringify(covRes.body.rejected[0]), /below floor:unmanned_award \(65/);

  const [a60, a65] = [addAux(env), addAux(env)];
  const ag = (item_id, score) => auxGrade({ item_id, score, band: score >= 70 ? "digest" : "borderline" });
  const auxRes = await request(worker, env, "POST", "/v1/aux/grades", { role: "admin", body: { run_id: "syn-run", grades: [ag(a60, 60), ag(a65, 65)] } });
  assert.equal(auxRes.status, 200, JSON.stringify(auxRes.body));
  assert.equal(auxRes.body.accepted, 1);
  assert.equal(auxRes.body.rejected.length, 1);
  assert.equal(auxRes.body.rejected[0].item_id, a60);
  assert.match(auxRes.body.rejected[0].error, /below floor:unmanned_award \(65/);
});
