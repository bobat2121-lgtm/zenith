// DPRO "Canadian drone lines" (owner:2026-12-18): federal Government of Canada drone procurement and the Canadian
// drone competition count for DPRO when the item does not name Draganfly. These checks pin the sheet text the
// graders read: the owner mark, the thesis driver, the 8-field block, the anchor rung, the raise-only edits to the
// Competitors paragraph and the 2026-11-24 "Not covered" bullet, and that aux-lines prints the section.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseOwnerMarks, checkOwnerMarks } from "../scripts/owner-marks.mjs";
import { readThroughSections } from "../grader/aux-lines.mjs";

const HEAD = "## Canadian drone lines (owner:2026-12-18)";
const FIELDS = ["id", "category", "what counts", "actors", "band", "overrides", "sources", "worked example"];
const md = readFileSync(new URL("../rubric/companies/DPRO.md", import.meta.url), "utf8");
const fm = /^---\n([\s\S]*?)\n---/.exec(md)[1];
const section = (head) => {
  const at = md.indexOf(`\n${head}\n`);
  if (at < 0) return "";
  const rest = md.slice(at + head.length + 2);
  const end = rest.search(/^## /m);
  return end < 0 ? rest : rest.slice(0, end);
};
const sec = section(HEAD);

test("CDL-1: the section, its owner mark and its thesis driver", () => {
  assert.ok(sec, HEAD);
  const { marks, errors } = parseOwnerMarks(fm);
  assert.deepEqual(errors, []);
  const mark = marks.find((m) => m.line === "Canadian drone lines" && m.mark === "owner:2026-12-18");
  assert.ok(mark && /core 4\.1 reported deduction for the credible-report band only/.test(mark.overrides));
  assert.deepEqual(checkOwnerMarks(md, fm), []);
  assert.match(fm, /^thesis_drivers: \[[^\]]*\bcanada_drone_competition\]/m);
  // After both Driver lines sections, so the GRADER.md Driver lines command still prints those two together.
  assert.ok(md.indexOf(HEAD) > md.indexOf("## Driver lines (owner:2026-12-15)"));
  assert.ok(readThroughSections(md).includes(HEAD), "aux-lines prints it");
});

test("CDL-2: one block with the 8 fixed fields, the anchor and the rungs", () => {
  const blocks = sec.split(/^### /m).slice(1);
  assert.deepEqual(blocks.map((b) => b.split("\n")[0].trim()), ["Canadian drone procurement and competition"]);
  const b = blocks[0];
  assert.deepEqual([...b.matchAll(/^- \*\*([a-z ]+):\*\*/gm)].map((m) => m[1]), FIELDS);
  assert.match(b, /^- \*\*id:\*\* `canada_drone_competition` \(thesis driver added with these lines\)\./m);
  const band = /^- \*\*band:\*\*[\s\S]*?(?=^- \*\*overrides:\*\*)/m.exec(b)[0];
  assert.match(band, /Digest 85-89 \(87 for the worked example below/);
  assert.match(band, /DDI award round that names several suppliers but not Draganfly: 80-84/);
  assert.match(band, /Borderline 55-65[^\n]*`why` states the category literally/);
  assert.match(band, /with no recipient or amount: under 40/);
  assert.match(band, /An item that names Draganfly or Astiia: the Event ladder and its floors, never below the rung above for a rival's award of the same size or kind/);
  // Rungs for items that do not name Draganfly stay at or below 89.
  for (const line of band.split("\n").filter((l) => /^ {2}- /.test(l) && !/names Draganfly or Astiia/.test(l))) {
    assert.doesNotMatch(line, /\b9\d\b/, line);
  }
  assert.match(b, /^- \*\*worked example:\*\* 2026-12-17, National Defence: [^\n]*840 FPV drones[^\n]*: 87, tag `Program notice`/m);
  assert.match(sec, /never above 89/);
  assert.match(sec, /flag no `floor:` id/);
  assert.match(sec, /\*\*Published text:\*\* facts only \(core 9\)\.[^\n]*Never write Draganfly, DPRO or Astiia unless the item names them/);
  assert.match(sec, /start `why` with "Rival award:"/);
  assert.match(sec, /never list any other losing bidder/);
});

test("CDL-3: the earlier exclusions now point to the new section", () => {
  const comp = section("## Competitors & read-through");
  assert.match(comp, /are graded under "Canadian drone lines" below \(owner:2026-12-18\)/);
  const notCovered = /^- \*\*Not covered:\*\* .*$/m.exec(section("## Driver lines (owner:2026-11-24)"))[0];
  assert.match(notCovered, /are graded under "Canadian drone lines \(owner:2026-12-18\)" below/);
  assert.doesNotMatch(notCovered, /Canadian budgets and DND items[^;]*keep the rules above/);
});
