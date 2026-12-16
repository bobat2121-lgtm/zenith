// The private entrypoint of zenith-ops (ops/): OpsEntry.health and OpsEntry.alert over a service binding whose props name
// the caller and the copy. A thin class with no fetch handler, so nothing reaches it from the internet. Both calls check
// the caller, the token and the copy guard themselves (ops-health.js opsCaller) and answer null to anyone else, and to
// everyone while the secret OPS_TOKEN is unset. Only main.js imports this file, as it does gate-entry.js.
import { WorkerEntrypoint } from "cloudflare:workers";
import { opsHealth } from "./ops-health.js";
import { opsAlert } from "./ops-alert.js";

export class OpsEntry extends WorkerEntrypoint {
  health(args) { return opsHealth(this.env, this.ctx?.props, args); }
  alert(args) { return opsAlert(this.env, this.ctx?.props, args); }
}
