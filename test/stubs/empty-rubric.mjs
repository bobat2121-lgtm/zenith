// A stand-in used by the copy tests only while scripts/build-rubric.mjs has no --empty: the text of a script that
// writes the bundle of a copy without a rubric, and hands every other build to the repo's own script, which the test
// saves beside it as REAL_SCRIPT. Text and not code, because node --test runs every file under test/.
export const REAL_SCRIPT = "build-rubric-of-the-repo.mjs";
const EMPTY = { RUBRIC_VERSION: "none", CORE: "", COMPANIES: {}, PEERS: "", MATCH: {}, COVERED_NAMES: {}, OWN_NAMES: null, AUX_RUBRIC_VERSION: "none",
  AUX_RUBRIC: null, INDUSTRY: {}, CANDIDATE_VERSION: null, CANDIDATE_FLOORS: null, CANDIDATE_INDUSTRY: null, CANDIDATE_SCOPE: null };
const BUNDLE = Object.entries(EMPTY).map(([k, v]) => `export const ${k} = ${JSON.stringify(v)};\n`).join("");
export const SCRIPT = `import { writeFileSync } from "node:fs";
import { join } from "node:path";
const root = process.argv.find((a) => a.startsWith("--root=")).slice(7);
if (process.argv.includes("--empty")) writeFileSync(join(root, "worker", "src", "rubric.generated.js"), ${JSON.stringify(BUNDLE)});
else await import("./${REAL_SCRIPT}");
`;
