// The Canadian drone watch for DPRO (catalog sync of Dec 2026): Canadian rival firms' own channels (role rival,
// affects DPRO) and Government of Canada sources (CanadaBuys award and tender notices, News Centre department feeds,
// National Defence's Maple Leaf and IDEaS indexes: role program, coverage_program, affects DPRO).
//  CW-1: the catalog shapes. Each rival is a plain Auxiliary name tied to DPRO as a rival, never on Coverage by
//        itself; each government source is a coverage_program filter and an official record.
//  CW-2: the sync rule on synthetic definitions: the four Government of Canada adapters are filters and records
//        whatever their host or lane.
//  CW-3: routing. An unnamed government row (a CanadaBuys award, tender or supply-arrangement row, an IDEaS row)
//        is owned by Coverage under DPRO, with the switch off and on; a rival's own row that names no DPRO term goes
//        to Auxiliary under the rival with DPRO in its affects; one that names Draganfly stays on Coverage.
//  CW-4: end to end through ingest and the auxiliary ingest.
// Synthetic titles only: made-up suppliers, amounts and example.com URLs.
import test from "node:test";
import assert from "node:assert/strict";
import { hookJsonImports, zenithDb, newsDb } from "./helpers/worker-env.js";
import { insertNews } from "./helpers/aux-e2e.js";
import { buildCovered, buildAux, CANADA_ADAPTERS, FILTER_ADAPTERS, RECORD_ADAPTERS, isRecordSource } from "../scripts/sync-covered.mjs";

hookJsonImports();
const { coverageOwner, routeRow, ingest } = await import("../worker/src/ingest.js");
const { ingestAux } = await import("../worker/src/auxiliary.js");
const { auxRoute } = await import("../worker/src/aux-route.js");
const { loadRelations } = await import("../worker/src/relations.js");
const COVERED = (await import("../worker/src/covered.json", { with: { type: "json" } })).default;
const AUX = (await import("../worker/src/aux-sources.json", { with: { type: "json" } })).default;

const RIVALS = ["avss", "beonyx", "dominion_dynamics", "fpdynamics", "northvector", "objexis"];
const GOVERNMENT = ["canadabuys_awards", "canadabuys_tenders", "canada_ised_drones", "canada_pspc_drones", "canada_dia_drones",
  "canada_maple_drones", "canada_ideas_drones"];

test("CW-1: rivals are Auxiliary names tied to DPRO; the government sources are DPRO coverage_program records", () => {
  for (const k of RIVALS) {
    assert.deepEqual(COVERED.counterparty[k], { role: "rival", affects: ["DPRO"] }, k);
    assert.equal(Object.hasOwn(COVERED.sources, k), false, `${k} is not a covered source`);
    const a = AUX.sources[k];
    assert.deepEqual([a?.entity, a?.status, a?.lane], [k, "private", "private_adjacent"], k);
    assert.equal(a.coverage_subject, undefined, `${k}: the firm's own channel, a plain auxiliary name`);
    assert.equal(a.coverage_program, undefined, k);
    assert.equal(auxRoute(k).entity_key, k);
    assert.ok(COVERED.channels[k], `${k}: its own domain is a channel`);
  }
  for (const k of [...GOVERNMENT, "canada_dnd_drones"]) {
    assert.deepEqual(COVERED.counterparty[k], { role: "program", affects: ["DPRO"], coverage_program: true }, k);
    const a = AUX.sources[k];
    assert.deepEqual([a?.status, a?.coverage_subject, a?.affects, a?.record, a?.coverage_program], ["program", true, ["DPRO"], true, true], k);
    assert.equal(COVERED.channels[k], undefined, `${k}: a filtered feed, not a channel`);
  }
});

test("CW-2: the Government of Canada adapters are filters and official records on any host or lane", () => {
  assert.deepEqual(CANADA_ADAPTERS, ["canadabuys_awards", "canadabuys_tenders", "dnd_maple_leaf", "dnd_ideas"]);
  for (const a of CANADA_ADAPTERS) assert.ok(FILTER_ADAPTERS.includes(a) && RECORD_ADAPTERS.includes(a), a);
  const list = [
    { key: "testco", lane: "covered", covered: true, coveredTicker: "TST" },
    { key: "syn_cb_awards", lane: "secondary_noncompany", adapter: "canadabuys_awards", endpoint: "https://data.example.com/awards.csv",
      name: "Synthetic award notices — test", role: "program", affects: ["TST"], coverageProgram: true },
    { key: "syn_index", lane: "secondary_noncompany", adapter: "dnd_ideas", endpoint: "https://data.example.com/index.json",
      name: "Synthetic index", role: "program", affects: ["TST"], coverageProgram: true },
    { key: "syn_rival", lane: "private_adjacent", adapter: "rss", endpoint: "https://rival.example.com/feed/", name: "Synthetic Rival — news",
      companyStatus: "private", role: "rival", affects: ["TST"] },
  ];
  for (const s of list.slice(1, 3)) assert.equal(isRecordSource(s), true, s.key);
  assert.equal(isRecordSource(list[3]), false);
  const covered = buildCovered(list);
  const aux = buildAux(list, covered, []);
  assert.deepEqual(aux.sources.syn_cb_awards, { entity: "syn_cb_awards", name: "Synthetic award notices", status: "program",
    lane: "secondary_noncompany", coverage_subject: true, affects: ["TST"], record: true, coverage_program: true });
  assert.equal(aux.sources.syn_index.record, true);
  assert.deepEqual(aux.sources.syn_rival, { entity: "syn_rival", name: "Synthetic Rival", status: "private", lane: "private_adjacent" });
  assert.deepEqual(covered.counterparty.syn_rival, { role: "rival", affects: ["TST"] });
});

const AWARD = "CanadaBuys award: Example Aerial Systems Inc. · C$1,234,567 · Synthetic small quadcopters for field trials · Example Department";
const AMENDED = "CanadaBuys award (amendment 001): Example Aerial Systems Inc. · C$2,000,000 · Synthetic small quadcopters for field trials · Example Department";
const QUALIFIED = "CanadaBuys award: Example Robotics Ltd. · supply arrangement · Synthetic drone marketplace · Example Department";
const TENDER = "CanadaBuys tender: Synthetic uncrewed aircraft for training · Example Department · closes 2026-12-31";
const IDEAS = "IDEaS opportunity: Synthetic counter-drone sandbox · Sandbox · closes 2026-12-31";
const MAPLE = "Maple Leaf: Soldiers test synthetic drones at an example range";

test("CW-3: an unnamed government row is Coverage's under DPRO (switch off and on); a rival's own row goes to Auxiliary unless it names Draganfly", () => {
  const rows = [
    ["canadabuys_awards", AWARD], ["canadabuys_awards", AMENDED], ["canadabuys_awards", QUALIFIED], ["canadabuys_tenders", TENDER],
    ["canada_ideas_drones", IDEAS], ["canada_maple_drones", MAPLE], ["canada_pspc_drones", "Example department awards a drone contract"],
  ];
  for (const [source_key, title] of rows) {
    const r = { source_key, title, url: "https://www.example.com/notice" };
    for (const on of [false, true]) {
      const route = routeRow(r, { on });
      assert.deepEqual([route.ticker, route.role, route.skip ?? null], ["DPRO", "program", null], `${source_key} on=${on}: ${title}`);
      if (on) assert.equal(route.exempt, "program");
      assert.deepEqual(coverageOwner(r, { on }), { owns: true }, `${source_key} on=${on}`);
    }
  }
  for (const k of RIVALS) {
    const plain = { source_key: k, title: "Example Corp opens a synthetic drone test range", url: "https://rival.example.com/p" };
    const off = coverageOwner(plain, { on: false });
    assert.deepEqual([off.owns, off.dropped, off.affects], [false, "rival_no_key_account", ["DPRO"]], k);
    const on = coverageOwner(plain, { on: true });
    assert.deepEqual([on.owns, on.affects], [false, ["DPRO"]], k);
    const named = { ...plain, title: "Example Corp and Draganfly sign a synthetic teaming agreement" };
    assert.deepEqual(coverageOwner(named, { on: false }), { owns: true }, `${k}: names Draganfly`);
    assert.deepEqual(coverageOwner(named, { on: true }), { owns: true }, `${k}: names Draganfly (switch on)`);
  }
  // On the Auxiliary page a rival's row lists under DPRO's competitors.
  const rel = loadRelations();
  for (const k of RIVALS) {
    assert.deepEqual(rel.rivalTickers({ source_key: k, entity_key: k, status: "private", coverage_subject: 0 }, "aux"), ["DPRO"], k);
  }
});

test("CW-4 (ingest): a CanadaBuys award and tender are DPRO Coverage rows; a rival's unnamed post is an Auxiliary row under the rival", async () => {
  const env = { DB: zenithDb(), NEWS: newsDb() };
  env.NEWS.exec("ALTER TABLE items ADD COLUMN body TEXT");
  const now = Date.now(), at = (h) => new Date(now - h * 3_600_000).toISOString();
  insertNews(env.NEWS, [
    { source_key: "canadabuys_awards", title: AWARD, first_seen: at(1), published: at(5), body: "Supplier: Example Aerial Systems Inc.\nValue: C$1,234,567" },
    { source_key: "canadabuys_tenders", title: TENDER, first_seen: at(1), published: at(3) },
    { source_key: "avss", title: "Example Corp opens a synthetic drone test range", first_seen: at(1), published: at(2) },
  ]);
  await ingest(env);
  await ingestAux(env);
  const items = env.DB.rows("SELECT source_key, ticker, role, state, skip_reason FROM items WHERE title NOT LIKE '%earlier poll%' ORDER BY source_key").map((x) => ({ ...x }));
  const by = (k) => items.find((x) => x.source_key === k);
  assert.deepEqual([by("canadabuys_awards").ticker, by("canadabuys_awards").role, by("canadabuys_awards").skip_reason], ["DPRO", "program", null]);
  assert.deepEqual([by("canadabuys_tenders").ticker, by("canadabuys_tenders").role, by("canadabuys_tenders").skip_reason], ["DPRO", "program", null]);
  assert.equal(by("canadabuys_awards").state, "pending");
  const aux = env.DB.rows("SELECT source_key, entity_key, status, affects FROM aux_items WHERE title NOT LIKE '%earlier poll%'").map((x) => ({ ...x }));
  assert.deepEqual(aux.map((x) => [x.source_key, x.entity_key, x.status, x.affects]), [["avss", "avss", "private", "DPRO"]],
    "only the rival's post is on Auxiliary");
});
