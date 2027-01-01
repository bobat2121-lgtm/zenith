// worker/src/aux-route.js: static routing from aux-sources.json and covered.json, and
// the runtime fallback for source keys news-monitor creates on the fly.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { hookJsonImports } from "./helpers/worker-env.js";

hookJsonImports();
const { auxRoute, makeAuxRoute, humanize } = await import("../worker/src/aux-route.js");

const json = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url), "utf8"));
const AUX = {
  sources: {
    anduril: { entity: "anduril", name: "Anduril (private)", status: "private", lane: "private_adjacent" },
    maymobility_news: { entity: "maymobility", name: "May Mobility", status: "private", lane: "private_adjacent" },
    maymobility_sec: { entity: "maymobility", name: "May Mobility", status: "public", lane: "public_adjacent" },
    verkada: { entity: "verkada", name: "Verkada (private)", status: "private", lane: "private_adjacent" },
    verkada_updates: { entity: "verkada", name: "Verkada (private)", status: "private", lane: "private_adjacent" },
    nga: { entity: "nga", name: "NGA", status: "program", lane: "strategic_noncompany" },
    aglt_rel: { entity: "aglt_rel", name: "Agility Robotics partner mentions", status: "public", lane: "public_adjacent", coverage_subject: true, affects: ["AGLT"] },
    fpds_pl: { entity: "fpds", name: "FPDS contracts", status: "program", lane: "strategic_noncompany", coverage_subject: true, affects: ["PL"] },
    uber: { entity: "uber", name: "Uber", status: "public", lane: "public_adjacent", coverage_subject: true, affects: ["AUR", "SERV"] },
  },
  exclude: { site_kodiak: "ops" },
};
const COVERED = {
  tickers: ["DPRO", "MBAI", "RCAT", "SERV"],
  sources: { draganfly: "DPRO", mbody: "MBAI", redcat: "RCAT", edgar_rcat: "RCAT", serv_blog: "SERV" },
  counterparty: { aglt_rel: { role: "relationship", affects: ["AGLT"] } },
};
const route = makeAuxRoute(AUX, COVERED);
const unknown = (entity_key, entity_name) => ({ entity_key, entity_name, status: "unknown" });
const HEX = "0123456789abcdef0123456789abcdef";

test("aux-sources.json sources route to their entity, name and status", () => {
  assert.deepEqual(route("anduril"), { entity_key: "anduril", entity_name: "Anduril (private)", status: "private" });
  assert.deepEqual(route("maymobility_sec"), { entity_key: "maymobility", entity_name: "May Mobility", status: "public" });
  assert.deepEqual(route("nga"), { entity_key: "nga", entity_name: "NGA", status: "program" });
});

test("coverage-subject sources route with coverage_subject and the covered tickers they affect", () => {
  assert.deepEqual(route("aglt_rel"), { entity_key: "aglt_rel", entity_name: "Agility Robotics partner mentions", status: "public",
    coverage_subject: true, affects: ["AGLT"] });
  assert.deepEqual(route("fpds_pl"), { entity_key: "fpds", entity_name: "FPDS contracts", status: "program", coverage_subject: true, affects: ["PL"] });
  const a = route("uber");
  a.affects.push("XYZ");
  assert.deepEqual(route("uber").affects, ["AUR", "SERV"], "each route gets its own affects list");
  // A runtime key that only shares the name is that company's own channel.
  assert.deepEqual(route("managed_uber_news"), { entity_key: "uber", entity_name: "Uber", status: "public" });
  assert.deepEqual(route("ia_uber"), { entity_key: "uber", entity_name: "Uber", status: "public" });
  assert.equal(route("anduril").coverage_subject, undefined);
});

test("excluded and covered sources route to null", () => {
  for (const key of ["site_kodiak", "redcat", "edgar_rcat", "draganfly"]) assert.equal(route(key), null, key);
  assert.equal(route(""), null);
  assert.equal(route(null), null);
});

test("runtime ops keys route to null", () => {
  for (const key of ["probe_new_ir_rss", "site_newco", "edgar_latest"]) assert.equal(route(key), null, key);
});

test("managed sources: covered duplicates drop, known names keep their entry, others are unknown", () => {
  assert.equal(route("managed_draganfly_news"), null);
  assert.equal(route("managed_mbody_news"), null);
  assert.equal(route("managed_mbody"), null);
  assert.equal(route("managed_serv-blog"), null, "'-' read as '_'");
  assert.deepEqual(route("managed_anduril_news"), route("anduril"));
  assert.deepEqual(route("managed_verkada"), route("verkada"));
  assert.deepEqual(route("managed_maymobility_news"), route("maymobility_news"));
  assert.deepEqual(route(`managed_${HEX}_news`), { entity_key: `managed_${HEX}_news`, entity_name: "Other company", status: "unknown" });
  assert.deepEqual(route(`managed_${HEX}`), { entity_key: `managed_${HEX}`, entity_name: "Other company", status: "unknown" });
  assert.deepEqual(route("managed_fort_robotics_news"), unknown("fort_robotics", "Fort Robotics"));
  assert.deepEqual(route("managed_fort_robotics"), unknown("fort_robotics", "Fort Robotics"));
});

test("ia_ collectors: industry media, a known name, or an unknown one", () => {
  assert.deepEqual(route("ia_media_dronelife"), { entity_key: "media_dronelife", entity_name: "Industry media", status: "media" });
  assert.deepEqual(route("ia_anduril"), route("anduril"));
  assert.deepEqual(route("ia_fort_robotics"), unknown("fort_robotics", "Fort Robotics"));
});

test("any other unknown key is its own entity, without a leading edgar_", () => {
  assert.deepEqual(route("edgar_ssti"), unknown("ssti", "Ssti"));
  assert.deepEqual(route("soundthinking"), unknown("soundthinking", "Soundthinking"));
  assert.deepEqual(route("edgar_anduril"), route("anduril"));
  // A retired key named after a known entity keeps that entity's name.
  assert.deepEqual(route("maymobility"), { entity_key: "maymobility", entity_name: "May Mobility", status: "private" });
});

test("humanize capitalises each _-separated word", () => {
  assert.equal(humanize("fort_robotics"), "Fort Robotics");
  assert.equal(humanize("nga"), "Nga");
  assert.equal(humanize("a__b"), "A B");
  assert.equal(humanize(""), "");
});

test("the committed aux-sources.json agrees with covered.json and the spec's spot checks", async () => {
  const aux = json("../worker/src/aux-sources.json");
  const covered = json("../worker/src/covered.json");
  for (const key of Object.keys(covered.sources)) {
    assert.ok(!(key in aux.sources) && !(key in aux.exclude), `${key} is covered`);
    assert.equal(auxRoute(key), null, key);
  }
  for (const [key, e] of Object.entries(aux.sources)) {
    assert.ok(!(key in aux.exclude), key);
    assert.ok(["public", "private", "program"].includes(e.status), `${key} status ${e.status}`);
    assert.ok(e.entity && e.name && e.lane, key);
    if (e.coverage_subject !== undefined) {
      // A counterparty filter built for covered companies, affecting only covered tickers.
      assert.equal(e.coverage_subject, true, key);
      assert.ok(key in covered.counterparty, `${key} is a counterparty source`);
      assert.ok(e.affects.length && e.affects.every((t) => covered.tickers.includes(t)), `${key} affects ${e.affects}`);
      assert.deepEqual(auxRoute(key).affects, e.affects, key);
    }
  }
  for (const [key, why] of Object.entries(aux.exclude)) {
    assert.ok(why === "ops" || why === "shadow", `${key} ${why}`);
    if (why === "shadow") assert.ok(!(key in covered.sources) && !(key in covered.counterparty), `${key} shadow is not covered`);
    assert.equal(auxRoute(key), null, key);
  }
  assert.equal(auxRoute("anduril").entity_key, "anduril");
  assert.equal(auxRoute("skydio").status, "private");
  assert.equal(auxRoute("maymobility_news").entity_key, "maymobility");
  assert.equal(auxRoute("nga").status, "program");
  // Round 2: coverage-subject sources are auxiliary; ops sources stay excluded.
  assert.equal(aux.exclude.site_kodiak, "ops");
  assert.equal(auxRoute("site_kodiak"), null);
  const cs = (key) => { const r = auxRoute(key); return [r.entity_key, r.entity_name, r.status, r.coverage_subject, r.affects]; };
  assert.deepEqual(cs("dronedominance"), ["dronedominance", "Drone Dominance", "program", true, ["RCAT", "DPRO", "PUSA", "UMAC", "ONDS"]]);
  assert.deepEqual(cs("dronedominance_lists"), ["dronedominance", "Drone Dominance", "program", true, ["RCAT", "DPRO", "PUSA", "UMAC", "ONDS"]]);
  assert.deepEqual(cs("fpds_pl"), ["fpds", "FPDS contracts", "program", true, ["PL"]]);
  assert.deepEqual(cs("aglt_rel"), ["aglt_rel", "Agility Robotics partner mentions", "public", true, ["AGLT"]]);
  assert.equal(auxRoute("wargov_contracts_matched").coverage_subject, true);
  assert.ok(auxRoute("wargov_contracts_matched").affects.includes("RCAT"));
  assert.equal(auxRoute("wargov_contracts").coverage_subject, undefined, "the unfiltered contracts feed is a plain program source");
  assert.equal(auxRoute("skydio").coverage_subject, undefined, "a counterparty company's own channel is a plain auxiliary name");
  // The two FMCSA register keys sync together (test/nm-sources-sync.test.js Z-C1); the merge-time regeneration
  // carries both, so the literal is 138 (spec Part C 5.4) and a sync that leaves them out fails here.
  // Phase 4 Part B: each group-routed register key adds one (oira_reviews, govinfo_committee_reports), so the literal is 140.
  // AI Applications catalog sync: +fpds_pltr, fpds_bbai, fpds_ai (vendor FPDS feeds for three of the new covered names), so 143.
  // Wide-net catalog sync: +widenet_covered, widenet_rivals (tag-routed wide-net drains; widenet_industry is a plain program source), so 145.
  // Holdings wave 1: +3 filtered feeds about a covered fund's holdings (an FPDS vendor feed, a partner feed, the Form D name match), so 148.
  // Blue UAS: +4 FlightBrief program sources (the Blue UAS and NDAA feed, the covered-name feed, and the Framework and Cleared List diffs), so 152.
  // Orbital compute (Dec 8 2026): +6 filtered PL program feeds (two Google blogs, NVIDIA's releases, SpaceNews, Via Satellite,
  // DatacenterDynamics); spacex_starmind is SpaceX's own channel, a plain auxiliary name. So 158.
  // JIATF-401 DVIDS feed (Dec 14 2026): +jiatf401_dvids, a title-filtered counter-UAS program feed
  // (ONDS, AXON, PUSA); motorola_dfend is Motorola's own channel, a plain auxiliary name. So 159.
  // Program news (Dec 15 2026): +5 term-filtered drone program feeds (pn_*, rss_filtered, coverage_program), so 164.
  // Canadian drone watch for DPRO (Dec 18 2026): +3 filtered News Centre department feeds (rss_filtered) and +4 filtered
  // Government of Canada notice files and indexes (CanadaBuys awards and tenders, Maple Leaf, IDEaS), so 171. The six
  // Canadian rival firms' own channels are plain auxiliary names.
  // DIU and DRPM RAS (Dec 22 2026): +drpm_ras_dvids, a DVIDS unit feed (rss_filtered), so 172; diu_solicitations is DIU's
  // own channel, a plain auxiliary name.
  // FCC releases (Dec 25 2026): +fcc_releases, the FCC's daily papers kept by their words (fcc_releases), so 173.
  // Passed bills (Dec 25 2026): +govinfo_passed_bills, bills that passed both chambers, kept by their words
  // (govinfo_passed_bills), so 174.
  // Contract notices (Dec 25 2026): +contract_notices, the nightly federal contract notices file, kept by its words, so 175. The six
  // AI launch readers (ai_launches) are each company's own channel, plain auxiliary names.
  // Drone contracts, drone news and state permit lists (Dec 27 2026): +cadmv_av_permits (a register), fpds_civil_drones, ted_eu_awards,
  // flightbrief_contracts, ukmod_news and resilience_media (each kept by its words) and flightbrief_news (by the site's tags), so 182;
  // eos_news is Electro Optic Systems' own channel, a plain auxiliary name.
  // War.gov publications (Dec 31 2026): +pn_wargov_publications, the Department's memos and fact sheets, kept by the program words, so 183.
  assert.equal(Object.values(aux.sources).filter((e) => e.coverage_subject).length, 183);
  for (const key of ["pn_breakingdefense", "pn_defensescoop", "pn_defensenews_unmanned", "pn_wargov_news", "pn_wargov_publications", "pn_wargov_releases"]) {
    assert.equal(aux.sources[key]?.coverage_program, true, `${key}: coverage_program on the auxiliary entry`);
    assert.equal(covered.counterparty[key]?.coverage_program, true, `${key}: coverage_program on the counterparty entry`);
  }
  assert.deepEqual(cs("jiatf401_dvids"), ["jiatf401_dvids", "JIATF-401 (Joint Interagency Task Force 401)", "program", true, ["ONDS", "AXON", "PUSA"]]);
  assert.deepEqual(cs("odc_spacenews"), ["odc_spacenews", "SpaceNews", "program", true, ["PL"]], "wp_search is a filter adapter");
  assert.deepEqual(cs("nvidia_space_compute"), ["nvidia", "NVIDIA (NVDA)", "public", true, ["PL"]]);
  assert.deepEqual([auxRoute("spacex_starmind").entity_key, auxRoute("spacex_starmind").coverage_subject], ["spacex", undefined]);
  assert.deepEqual(cs("flightbrief_blue_uas"), ["flightbrief_blue_uas", "FlightBrief", "program", true, ["UMAC", "RCAT", "ONDS", "PUSA", "DPRO"]]); // +fedreg_bis_ai_compute, grrr_policy (GRRR program sources); +4 drv_ drone group program sources; +4 drv_ defense budget sources (Phase 1a.2); +12 legistar_* fan-out, +fedreg_fcc_space (Phase 0 nm-sources); +7 fpds_* vendor-UEI keys (Phase 1 FPDS); +txdmv_av_authorizations (Phase 2 TxDMV register); +legistar_fanout (Phase 4 Legistar fan-out), +fmcsa_inspections, fmcsa_census (Phase 4 FMCSA registers); +oira_reviews, govinfo_committee_reports (Phase 4 OIRA and committee-report registers)
  assert.deepEqual([auxRoute("legistar_fresno").coverage_subject, auxRoute("legistar_fresno").affects], [true, ["AXON", "SERV", "EVLV", "XTRAF"]]);
  assert.deepEqual(auxRoute("fedreg_fcc_space").affects, ["PL", "SATL"]);
});

test("runtime keys never route a covered company's channel or a blank name to the auxiliary page", () => {
  assert.equal(route("ia_draganfly"), null, "ia_<covered source key>");
  assert.equal(route("ia_redcat"), null);
  assert.deepEqual(route("edgar_"), unknown("edgar_", "Edgar"), "nothing after the prefix keeps the key");
  assert.deepEqual(route("ia_"), unknown("ia_", "Ia"));
  assert.deepEqual(route("ia_rockwell"), unknown("rockwell", "Rockwell"));
});
