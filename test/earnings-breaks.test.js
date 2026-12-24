// The list behind npm run test:breaks stays usable: an edit whose old text has moved would test nothing, and a gap that is closed or
// new must be said in both places. The breaks themselves are slow and run by that command only.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { BREAKS, BREAK_TESTS, GAPS, misplaced } from "./helpers/earnings-breaks.js";
import { REPO } from "../scripts/copy/common.mjs";

test("every break's old text stands in the program exactly once, and its new text differs", () => {
  assert.equal(BREAKS.length, 37);
  assert.equal(new Set(BREAKS.map((b) => b.id)).size, BREAKS.length);
  for (const b of BREAKS) {
    assert.deepEqual(misplaced(REPO, b.edits), [], b.id);
    assert.ok(b.edits.every(([, old, now]) => old !== now), b.id);
  }
});

test("the known gaps are the todo tests of these files, with the same reasons", () => {
  const marked = BREAK_TESTS.flatMap((file) => [...readFileSync(join(REPO, file), "utf8").matchAll(/^test\("([^"]+)", \{ todo: "([^"]+)" \}/gm)].map(([, name, reason]) => ({ file, test: name, reason })));
  const order = (l) => l.map((g) => JSON.stringify([g.file, g.test, g.reason])).sort();
  assert.deepEqual(order(marked), order(GAPS));
  for (const file of BREAK_TESTS) assert.equal((readFileSync(join(REPO, file), "utf8").match(/\btodo: /g) ?? []).length, GAPS.filter((g) => g.file === file).length, file);
});
