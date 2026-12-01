// Synthetic stand-in (test/fixtures/registry/README.md): the register watch sets.
import { groupAffects } from "./register-gov-watch.js";

export const TXDMV_RIVALS = ["tstbot"];
export const FMCSA_WATCH = { TST: { own: ["TST"], accounts: ["tstatlas"], rivals: ["tstbot"] } };
export const WATCH_GROUPS = groupAffects();
