// The excerpt reader's outputs, held to digests recorded before any document-store change:
// XD-1 every pure builder over the synthetic corpus (test/helpers/syn-docs.js) and every
// fetchExcerpt() result through a fetch stub, as deep JSON; XD-2 one enrich() tick over a
// database of corpus items, its result and the items rows it writes, with DOC_STORE unset, on
// and off. The digests (test/fixtures/excerpt-digests.json) were recorded on the base commit;
// later commits only compare. TEXT_DIGESTS_RECORD=1 rewrites the file (base commit only).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { hookJsonImports, zenithDb } from "./helpers/worker-env.js";
import { builderOutputs, readResults, enrichScenario, sha, corpus } from "./helpers/syn-docs.js";

hookJsonImports();
const X = await import("../worker/src/excerpt.js");
const { pdfText } = await import("../worker/src/pdf-text.js");

const FIXTURE = new URL("./fixtures/excerpt-digests.json", import.meta.url);
const RECORD = process.env.TEXT_DIGESTS_RECORD === "1";
const digest = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, sha(v)]));
const recorded = () => JSON.parse(readFileSync(FIXTURE, "utf8"));
const SWITCHES = [{}, { DOC_STORE: "on" }, { DOC_STORE: "off" }, { DOC_STORE: " OFF " }];

let got = null;
async function current() {
  if (!got) {
    const builders = digest(await builderOutputs(X, pdfText));
    const reads = digest(await readResults(X));
    const e = await enrichScenario(X, { DB: zenithDb() });
    got = { builders, reads, enrich: { result: sha(e.result), rows: sha(e.rows) } };
    if (RECORD) {
      writeFileSync(FIXTURE, `${JSON.stringify({ note: "sha256 of each excerpt builder output, fetchExcerpt result and enrich() tick over test/helpers/syn-docs.js (synthetic).", ...got }, null, 1)}\n`);
    }
  }
  return got;
}

test("XD-1: every builder output over the synthetic corpus equals the recorded digest", async () => {
  assert.ok(corpus().length >= 40, "at least 40 documents");
  const have = (await current()).builders;
  const want = recorded();
  assert.deepEqual(Object.keys(have).sort(), Object.keys(want.builders).sort());
  for (const [k, d] of Object.entries(want.builders)) assert.equal(have[k], d, k);
});

test("XD-1: every fetchExcerpt() result (deep JSON) through the fetch stub equals the recorded digest", async () => {
  const have = (await current()).reads;
  const want = recorded();
  assert.deepEqual(Object.keys(have).sort(), Object.keys(want.reads).sort());
  for (const [k, d] of Object.entries(want.reads)) assert.equal(have[k], d, k);
});

test("XD-2: one enrich() tick returns and writes the recorded items rows with DOC_STORE unset, on and off", async () => {
  const first = (await current()).enrich;
  const want = recorded().enrich;
  assert.deepEqual(first, want, "the first run");
  for (const sw of SWITCHES) {
    const e = await enrichScenario(X, { DB: zenithDb(), ...sw });
    assert.deepEqual({ result: sha(e.result), rows: sha(e.rows) }, want, JSON.stringify(sw));
  }
});
