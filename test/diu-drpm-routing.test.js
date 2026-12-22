// The DIU open-solicitations and DRPM RAS sources in the catalog: official program channels whose unnamed items are
// graded on the Auxiliary page under the office, with the drone and autonomy names in affects, and whose items that
// name a covered company stay on Coverage. Neither is a coverage_program source. Titles and URLs are made up.
import test from "node:test";
import assert from "node:assert/strict";
import { hookJsonImports, zenithDb, newsDb } from "./helpers/worker-env.js";
import { insertNews } from "./helpers/aux-e2e.js";

hookJsonImports();
const { default: COVERED } = await import("../worker/src/covered.json");
const { default: AUX } = await import("../worker/src/aux-sources.json");
const { ingest, coverageOwner } = await import("../worker/src/ingest.js");
const { ingestAux } = await import("../worker/src/auxiliary.js");

const KEYS = ["diu_solicitations", "drpm_ras_dvids"];
const AFFECTS = ["RCAT", "PUSA", "UMAC", "DPRO", "ONDS", "AXON", "PDYN"];
const OPENING = "DIU open solicitation (Prize Challenge): Synthetic Swarm Trial, closes 2099-01-31";
const RELEASE = "Synthetic portfolio office opens a prize challenge for uncrewed boats";

test("the catalog carries both sources as program channels for the drone and autonomy names, not coverage_program", () => {
  for (const k of KEYS) {
    assert.deepEqual(COVERED.counterparty[k], { role: "program", affects: AFFECTS }, k);
    assert.equal(AUX.sources[k].status, "program", k);
    assert.equal(AUX.sources[k].coverage_program, undefined, k);
  }
  assert.equal(AUX.sources.diu_solicitations.entity, AUX.sources.diu.entity, "one DIU entity, so aux-recent finds both");
  assert.equal(AUX.sources.diu_solicitations.record, true);
});

test("ingest, ROUTE_NAMED on: an unnamed opening is an Auxiliary row under the office; one naming a covered company is Coverage's", async () => {
  const env = { DB: zenithDb(), NEWS: newsDb(), ROUTE_NAMED: "on" };
  env.NEWS.exec("ALTER TABLE items ADD COLUMN body TEXT");
  const at = (h) => new Date(Date.now() - h * 3_600_000).toISOString();
  insertNews(env.NEWS, [
    { source_key: "diu_solicitations", title: OPENING, url: "https://example.com/c/1", first_seen: at(1), published: at(1), body: "First seen on the open list today." },
    { source_key: "drpm_ras_dvids", title: RELEASE, url: "https://example.com/c/2", first_seen: at(1), published: at(3), body: "The office opened a prize challenge." },
    { source_key: "drpm_ras_dvids", title: "Red Cat joins a synthetic uncrewed boat trial", url: "https://example.com/c/3", first_seen: at(1), published: at(3), body: "Red Cat joined." },
  ]);
  await ingest(env);
  await ingestAux(env);
  const aux = env.DB.rows("SELECT source_key, entity_name, status, affects, state FROM aux_items WHERE url LIKE 'https://example.com/c/%' ORDER BY url").map((x) => ({ ...x }));
  assert.deepEqual(aux.map((x) => [x.source_key, x.status, x.affects, x.state]), KEYS.map((k) => [k, "program", AFFECTS.join(","), "pending"]));
  assert.equal(aux[0].entity_name, "DIU");
  const cov = env.DB.rows("SELECT source_key, ticker, state FROM items WHERE url LIKE 'https://example.com/c/%' AND state != 'skipped'").map((x) => ({ ...x }));
  assert.deepEqual(cov, [{ source_key: "drpm_ras_dvids", ticker: "RCAT", state: "pending" }]);
  assert.deepEqual(coverageOwner({ source_key: "diu_solicitations", title: "DIU opens a synthetic trial with Red Cat", url: "https://example.com/c/4" }, { on: true }), { owns: true });
});
