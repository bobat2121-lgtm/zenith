// D-Fend Solutions (a Motorola Solutions company): its items reach the
// Motorola Solutions peers.md entry, that entry's owner band and its
// reads-through, whatever source they come from. The grader names the entity
// (auxiliary.md section 1) and then looks peer notes up by heading
// (grader/GRADER.md: grep -i -A5 "^### <name>" peers.md), so the entity rule
// must lead to a heading the grep finds. Titles below are made up.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { hookJsonImports } from "./helpers/worker-env.js";

hookJsonImports();
const { coverageOwner } = await import("../worker/src/ingest.js");
const { auxRoute } = await import("../worker/src/aux-route.js");
const { default: COVERED } = await import("../worker/src/covered.json");

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const aux = read("rubric/auxiliary.md");
const peersMd = read("rubric/peers.md");
const peers = JSON.parse(read("rubric/peers.json"));

// The grader's peer-notes step: the heading line and the five lines after it.
function grepPeer(name) {
  const lines = peersMd.split("\n");
  const at = lines.findIndex((l) => l.toLowerCase().startsWith(`### ${name.toLowerCase()}`));
  return at < 0 ? "" : lines.slice(at, at + 6).join("\n");
}

test("auxiliary.md section 1 gives D-Fend items the entity Motorola Solutions, and its heading grep finds the D-Fend lines", () => {
  const rule = aux.split("\n").find((l) => l.startsWith("- **Subsidiaries are their own entity**"));
  assert.ok(rule, "section 1 subsidiaries rule");
  assert.match(rule, /D-Fend Solutions items, from any source [^:]*, take the entity "Motorola Solutions"/);
  const entry = grepPeer("Motorola Solutions");
  assert.ok(entry, "peers.md has a Motorola Solutions heading");
  assert.match(entry, /\*\*Reads through to:\*\*[^\n]*AXON −[^\n]*ONDS −/);
  assert.match(entry, /\*\*Matters:\*\*[^\n]*counter-UAS contract awards to D-Fend/);
  assert.equal(grepPeer("D-Fend"), "", "no heading of its own: the entity rule is what leads there");
});

test("the D-Fend owner band is a floor, and the 1.8 mechanism never caps a higher ladder score", () => {
  const msi = peers.find((p) => p.key === "motorola");
  assert.match(msi.matters, /owner:2026-12-14: Lead, at least 90/);
  assert.doesNotMatch(msi.matters, /Lead 90-\d\d/, "no upper bound on a Lead band");
  const mechanism = aux.split("\n").find((l) => l.startsWith("- **peers.md overrides this ladder for its company.**"));
  assert.match(mechanism, /the band is a floor, never a cap; an event this ladder scores above the band keeps the ladder's score/);
});

test("a D-Fend item scores no lower than as D-Fend itself: the Motorola entry only adds", () => {
  const rule = aux.split("\n").find((l) => l.startsWith("- **Subsidiaries are their own entity**"));
  assert.match(rule, /scores the higher of two gradings: under the Motorola Solutions entry[^.]*and as D-Fend, its own entity sized against itself/);
  assert.match(rule, /the entity written is "Motorola Solutions" and `reads_through` comes from its line/);
});

test("the D-Fend award band holds through the first 21 days, and the AXON link names counter-UAS", () => {
  const msi = peers.find((p) => p.key === "motorola");
  assert.match(msi.matters, /owner:2026-12-14: Lead, at least 90, about 92 for an award near \$200M, with no section 5 age deduction when first seen within 21 days of the award/);
  const age = aux.split("\n").find((l) => l.startsWith("- **The clock is first sighting**"));
  assert.match(age, /4-21 days: -5 to -10, with the original date in `why`, unless a band that covers the event waives it \(a peers\.md owner band with its own timeliness rule, section 3/);
  const mechanism = aux.split("\n").find((l) => l.startsWith("- **peers.md overrides this ladder for its company.**"));
  assert.match(mechanism, /that rule replaces section 5's age deduction for the event/);
  const axon = msi.reads_through.find((r) => r.ticker === "AXON");
  assert.equal(axon.direction, "-");
  assert.match(axon.why, /counter-UAS \(D-Fend vs Dedrone\)/);
  assert.match(grepPeer("Motorola Solutions"), /AXON − \([^)]*counter-UAS \(D-Fend vs Dedrone\)\)/);
  assert.match(aux, /a ticker the entity's peers\.md Reads through to line already lists keeps that line's direction/);
});

test("a D-Fend press-list item is routed to Auxiliary under Motorola Solutions with AXON and ONDS", () => {
  assert.deepEqual(COVERED.counterparty.motorola_dfend, { role: "rival", affects: ["AXON", "ONDS"] });
  assert.deepEqual(auxRoute("motorola_dfend"), auxRoute("motorola"), "the same entity, name and status as the Motorola newsroom");
  assert.equal(auxRoute("motorola_dfend")?.entity_key, "motorola");
  const r = { source_key: "motorola_dfend", title: "D-Fend Solutions Receives Example Agency C-UAS Award", url: "https://example.com/a" };
  for (const on of [false, true]) {
    const owner = coverageOwner(r, { on });
    assert.equal(owner.owns, false, `on=${on}: not a Coverage row`);
    assert.deepEqual(owner.affects, ["AXON", "ONDS"], `on=${on}`);
  }
});

// news-monitor jiatf401_dvids (Dec 14 2026): the JIATF-401 DVIDS unit feed, a
// counter-UAS program channel that affects ONDS, AXON and PUSA. A task-force
// release naming none of them (an award to D-Fend) is not a Coverage row under
// ROUTE_NAMED: it is graded in the auxiliary pass as a coverage-subject item,
// whose entity is the company it is about (auxiliary.md section 1: D-Fend
// items take Motorola Solutions), with the three reads-through.
test("a JIATF-401 DVIDS release naming no covered company goes to Auxiliary with the counter-UAS reads-through", () => {
  assert.deepEqual(COVERED.counterparty.jiatf401_dvids, { role: "program", affects: ["ONDS", "AXON", "PUSA"] });
  const route = auxRoute("jiatf401_dvids");
  assert.equal(route?.status, "program");
  assert.equal(route?.coverage_subject, true, "the grader names the outside company each item is about");
  assert.deepEqual(route?.affects, ["ONDS", "AXON", "PUSA"]);
  const r = { source_key: "jiatf401_dvids", title: "JIATF 401 Awards IDIQ Contract to Example Vendor for Counter-UAS Equipment", url: "https://example.com/n" };
  assert.deepEqual(coverageOwner(r, { on: true }), { owns: false, dropped: "not_named", affects: ["ONDS", "AXON", "PUSA"] });
  // A release that names a covered company stays on its Coverage page.
  assert.deepEqual(coverageOwner({ ...r, title: "JIATF 401 Selects Ondas Example System" }, { on: true }), { owns: true });
});
