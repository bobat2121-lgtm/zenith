// Every temp folder of a test comes from test/helpers/temp.js, which removes it when the test process ends. A folder left
// behind holds a copy of the Worker, and the full suite made hundreds of megabytes of them on every run.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ownTempDir } from "./helpers/temp.js";

const TEST = fileURLToPath(new URL(".", import.meta.url));

test("no test makes a folder straight in the system's temp folder", () => {
  const files = readdirSync(TEST, { recursive: true }).map(String).filter((f) => f.endsWith(".js") && !f.startsWith("fixtures"));
  assert.ok(files.length > 100, "the test folder is read");
  const own = [join("helpers", "temp.js"), "temp-folders.test.js"];
  const bad = files.filter((f) => !own.includes(f) && /mkdtemp(?:Sync)?\(\s*(?:path\.)?join\(\s*(?:os\.)?tmpdir\(\)/.test(readFileSync(join(TEST, f), "utf8")));
  assert.deepEqual(bad, [], "take the folder from ownTempDir (test/helpers/temp.js)");
});

test("the folder is gone when the process ends, also after a throw and after process.exit", () => {
  const dir = ownTempDir("zenith-temp-"), temp = JSON.stringify(new URL("./helpers/temp.js", import.meta.url).href);
  for (const [name, end] of [["ends", ""], ["throws", "throw new Error('made-up');"], ["exits", "process.exit(3);"]]) {
    const file = join(dir, `${name}.mjs`);
    writeFileSync(file, `import { ownTempDir } from ${temp};\nimport { writeFileSync } from "node:fs";\nconst d = ownTempDir("zenith-temp-child-");\n`
      + `writeFileSync(d + "/a.txt", "x");\nprocess.stdout.write(d);\n${end}\n`);
    const r = spawnSync(process.execPath, [file], { encoding: "utf8" });
    assert.match(r.stdout, /zenith-temp-child-/, name);
    assert.equal(existsSync(r.stdout), false, name);
  }
});
