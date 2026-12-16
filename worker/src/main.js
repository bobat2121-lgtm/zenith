// The Worker's entry point: index.js behind the copy guard (copy-guard.js), and the sign-in gate's private entrypoint,
// which asks the same guard. Tests import index.js; one that needs this file calls hookCloudflareWorkers() first.
import index from "./index.js";
import { guardWorker } from "./copy-guard.js";

export default guardWorker(index);
export { PortalEntry } from "./gate-entry.js";
export { OpsEntry } from "./ops-entry.js"; // zenith-ops, the alarm checker; dark until OPS_TOKEN is set
