// The gate's private entrypoint asks the copy guard (copy-guard.js) before the portal sees a request.
// A file of its own: the guard remembers its answer for the process, so nothing else here may have asked it first.
import test from "node:test";
import assert from "node:assert/strict";
import { D1 } from "./helpers/d1.js";
import { hookJsonImports } from "./helpers/worker-env.js";
import { hookCloudflareWorkers } from "./helpers/cloudflare-workers.js";
import { sessionEnv, spyDb } from "./helpers/portal.js";
import { measuredGap } from "./helpers/sec-pace.js";

hookJsonImports();
hookCloudflareWorkers();
const { PortalEntry } = await import("../worker/src/gate-entry.js");
const { GATE_CLIENT } = await import("../worker/src/portal-gate.js");
const { copyGuard } = await import("../worker/src/copy-guard.js");

const GATE = "https://zenith-gate.example.workers.dev";
const WS = "wsp_0000000000000a01";
const ANALYST = { user_id: "usr_0000000000000b01", workspace_id: WS, role: "analyst", read_only: false };

test("main.js exports PortalEntry with the copy guard in front: a wrong copy answers 503 and the portal never runs", async () => {
  // Without the guard call, a copy on another copy's database would refuse on its own address and still serve the
  // portal through the gate. This one says it is a00, and its database holds no identity row that agrees.
  const db = spyDb(new D1());
  const env = sessionEnv({ DB: db, NEWS: new D1(), TENANT_ID: WS, COPY_ID: "a00" });
  assert.equal((await copyGuard(env)).ok, false, "the guard refuses this Worker");
  db.seen.length = 0;
  const entry = new PortalEntry({ props: { client: GATE_CLIENT }, waitUntil: () => {} }, env);
  for (const [path, principal] of [["/p/coverage", ANALYST], ["/s/manifest.webmanifest", null]]) {
    assert.equal((await entry.handlePortal(new Request(`${GATE}${path}`), principal)).status, 503, path);
  }
  assert.ok(db.seen.every((sql) => /copy_identity/.test(sql)), "the portal read nothing");
  assert.equal((await import("../worker/src/main.js")).PortalEntry, PortalEntry, "main.js exports the guarded entrypoint");
});

test("a request through the gate sets the pause that requests to sec.gov keep, as one on the Worker's own address does", async (t) => {
  const through = (over) => new PortalEntry({ props: { client: GATE_CLIENT }, waitUntil: () => {} }, sessionEnv({ DB: new D1(), NEWS: new D1(), TENANT_ID: WS, ...over }))
    .handlePortal(new Request(`${GATE}/p/ask`), ANALYST);
  // Each step starts from another pause than the one it must set.
  for (const [what, over, want] of [["a copy", { COPY_ID: "a00" }, 1000], ["the main Zenith", {}, 150], ["a copy with its own pause", { COPY_ID: "a00", SEC_GAP_MS: "2500" }, 2500]]) {
    await through(over);
    assert.equal(await measuredGap(t), want, what);
  }
});
