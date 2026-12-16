// The private entrypoint the sign-in gate calls over a service binding: PortalEntry.handlePortal(request, principal).
// It has no fetch handler, so it is never reachable from the internet; the binding's props say which client calls.
// The checks live in portal-gate.js (dark until the TENANT_ID secret is set); this file only wires them to the portal.
// index.js, which the tests load, never imports this file or cloudflare:workers; the Worker's main module (main.js) does.
// handlePortal sets the pause between requests to sec.gov and asks the copy guard first, as guardWorker does in front
// of fetch, because a call over the binding does not pass that one (test/gate-wiring.test.js).
import { WorkerEntrypoint } from "cloudflare:workers";
import { portalRequest } from "./index.js";
import { gatePortal } from "./portal-gate.js";
import { copyGuard } from "./copy-guard.js";
import { bindSecGap } from "./excerpt.js";
import { json } from "./lib.js";

export class PortalEntry extends WorkerEntrypoint {
  async handlePortal(request, principal) {
    try { bindSecGap(this.env); } catch { /* the gap it had */ }
    const guard = await copyGuard(this.env);
    if (!guard.ok) return json({ error: "copy_mismatch", reason: guard.reason }, 503);
    return gatePortal(request, principal, {
      env: this.env,
      props: this.ctx?.props,
      run: (req, p) => portalRequest(req, this.env, this.ctx, p),
    });
  }
}
