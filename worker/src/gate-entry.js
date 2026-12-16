// The private entrypoint the sign-in gate calls over a service binding: PortalEntry.handlePortal(request, principal).
// It has no fetch handler, so it is never reachable from the internet; the binding's props say which client calls.
// The checks live in portal-gate.js (dark until the TENANT_ID secret is set); this file only wires them to the portal.
// index.js, which the tests load, never imports this file or cloudflare:workers. The Worker's main module exports
// PortalEntry; until it does, no binding can reach this class. Before it does, handlePortal must ask the copy guard
// first and answer 503 when that refuses, because a call over the binding passes no other guard (test/gate-wiring.test.js).
import { WorkerEntrypoint } from "cloudflare:workers";
import { portalRequest } from "./index.js";
import { gatePortal } from "./portal-gate.js";

export class PortalEntry extends WorkerEntrypoint {
  async handlePortal(request, principal) {
    return gatePortal(request, principal, {
      env: this.env,
      props: this.ctx?.props,
      run: (req, p) => portalRequest(req, this.env, this.ctx, p),
    });
  }
}
