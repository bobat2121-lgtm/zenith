// The DIU open-solicitations and DRPM RAS sources in the catalog. DIU's page is read by two keys that share its list:
// diu_solicitations_unmanned (challenges about unmanned or autonomous systems) is a coverage_program source, so its
// items reach Coverage with no covered company named; diu_solicitations (every other challenge) and drpm_ras_dvids are
// not, so their unnamed items are graded on the Auxiliary page under the office and only an item that names a covered
// company is Coverage's. Titles and URLs are made up.
import test from "node:test";
import assert from "node:assert/strict";
import { hookJsonImports, zenithDb, newsDb } from "./helpers/worker-env.js";
import { insertNews } from "./helpers/aux-e2e.js";

hookJsonImports();
const { default: COVERED } = await import("../worker/src/covered.json");
const { default: AUX } = await import("../worker/src/aux-sources.json");
const { ingest, coverageOwner } = await import("../worker/src/ingest.js");
const { ingestAux } = await import("../worker/src/auxiliary.js");

const PROGRAM_KEY = "diu_solicitations_unmanned";
const KEYS = ["diu_solicitations", "drpm_ras_dvids"];
const AFFECTS = ["RCAT", "PUSA", "UMAC", "DPRO", "ONDS", "AXON", "PDYN"];
const SWARM = "DIU open solicitation (Prize Challenge): Synthetic Swarm Trial, closes 2099-01-31";
const OPENING = "DIU open solicitation (Prize Challenge): Synthetic Battery Trial, closes 2099-01-31";
const RELEASE = "Synthetic portfolio office opens a prize challenge for uncrewed boats";
const HOUR = 3_600_000;
const at = (h) => new Date(Date.now() - h * HOUR).toISOString();
const newEnv = () => {
  const env = { DB: zenithDb(), NEWS: newsDb(), ROUTE_NAMED: "on" };
  env.NEWS.exec("ALTER TABLE items ADD COLUMN body TEXT");
  return env;
};

test("the catalog carries the sources as program channels for the drone and autonomy names; only the unmanned half of DIU's page is coverage_program", () => {
  assert.deepEqual(COVERED.counterparty[PROGRAM_KEY], { role: "program", affects: AFFECTS, coverage_program: true });
  assert.equal(AUX.sources[PROGRAM_KEY].coverage_program, true);
  for (const k of KEYS) {
    assert.deepEqual(COVERED.counterparty[k], { role: "program", affects: AFFECTS }, k);
    assert.equal(AUX.sources[k].status, "program", k);
    assert.equal(AUX.sources[k].coverage_program, undefined, k);
  }
  for (const k of ["diu_solicitations", PROGRAM_KEY]) {
    assert.equal(AUX.sources[k].entity, AUX.sources.diu.entity, `${k}: one DIU entity, so aux-recent finds every DIU source`);
    assert.equal(AUX.sources[k].record, true, k);
  }
});

test("ingest, ROUTE_NAMED on: an unnamed unmanned challenge is Coverage's; any other unnamed one is an Auxiliary row under the office; one naming a covered company is Coverage's", async () => {
  const env = newEnv();
  insertNews(env.NEWS, [
    { source_key: "diu_solicitations", title: OPENING, url: "https://example.com/c/1", first_seen: at(1), published: at(1), body: "First seen on the open list today." },
    { source_key: "drpm_ras_dvids", title: RELEASE, url: "https://example.com/c/2", first_seen: at(1), published: at(3), body: "The office opened a prize challenge." },
    { source_key: "drpm_ras_dvids", title: "Red Cat joins a synthetic uncrewed boat trial", url: "https://example.com/c/3", first_seen: at(1), published: at(3), body: "Red Cat joined." },
    { source_key: PROGRAM_KEY, title: SWARM, url: "https://example.com/c/4", first_seen: at(1), published: at(1), body: "First seen on the open list today." },
  ]);
  await ingest(env);
  await ingestAux(env);
  const aux = env.DB.rows("SELECT source_key, entity_name, status, affects, state FROM aux_items WHERE url LIKE 'https://example.com/c/%' ORDER BY url").map((x) => ({ ...x }));
  assert.deepEqual(aux.map((x) => [x.source_key, x.status, x.affects, x.state]), KEYS.map((k) => [k, "program", AFFECTS.join(","), "pending"]));
  assert.equal(aux[0].entity_name, "DIU");
  const cov = env.DB.rows("SELECT source_key, ticker, affects, state FROM items WHERE url LIKE 'https://example.com/c/%' AND state != 'skipped' ORDER BY url").map((x) => ({ ...x }));
  assert.deepEqual(cov.map((x) => [x.source_key, x.ticker, x.state]), [["drpm_ras_dvids", "RCAT", "pending"], [PROGRAM_KEY, "RCAT", "pending"]]);
  assert.equal(cov[1].affects, AFFECTS.join(","));
  assert.deepEqual(coverageOwner({ source_key: "diu_solicitations", title: "DIU opens a synthetic trial with Red Cat", url: "https://example.com/c/5" }, { on: true }), { owns: true });
});
