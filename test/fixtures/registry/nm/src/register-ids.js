// Synthetic stand-in for a news-monitor register table (test/fixtures/registry/README.md).
import { REGISTER_TRAPS } from "./register-traps.generated.js";

export const REGISTER_ADAPTERS = ["txdmv_av_report"];
export const REGISTERS = ["lda", "txdmv"];
const n = (name, qualifiers = {}) => ({ name, ...qualifiers });
export const REGISTER_ENTITIES = {
  TST: {
    name: "Tstco", ticker: "TST", affects: [],
    lda: { names: [n("TSTCO INNOVATION, INC."), n("TSTCO", { min_effective: "2026-07-01" })], ids: [90001, 90002] },
    txdmv: { names: [n("Tstco Innovation Inc.")] },
    ids_by_kind: { usdot: ["9000001"], usdot_name: ["TSTCO INNOVATION INC"] },
  },
  tstatlas: { name: "Tstatlas", ticker: null, affects: ["TST"], txdmv: { names: [n("Tstatlas Freight LLC")] }, ids_by_kind: { usdot: ["9000002"], usdot_name: ["TSTATLAS FREIGHT LLC"] } },
  tstbot: { name: "Tstbot Auto", ticker: null, affects: ["TST", "TS2"], txdmv: { names: [n("Tstbot Auto TX Inc.")] } },
};
export const SEARCH_NEAR = { Tstco: "TST" };
export const EXTRA_TRAPS = [
  { name: "TSTCO FLIGHT SCIENCES", register: "any", near: "TST", class: "off_entity", evidence: "synthetic" },
  { name: "Tstbot Auto TX Inc.", register: "txdmv", near: "TS2", class: "collision", also_entity: "tstbot", evidence: "synthetic" },
];
// SHA-256 of a made-up normalized name.
export const PERSON_NAME_HASHES = ["1b3b0ed2427d9b140296e185e44b5177c9a648081aa8c1fcd9aecaa121ba957a"];
export { REGISTER_TRAPS };
