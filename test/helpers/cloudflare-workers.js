// cloudflare:workers exists only inside the Workers runtime. Call this before importing gate-entry.js, or any module
// that loads it: a stand-in WorkerEntrypoint takes its place.
import { registerHooks } from "node:module";

export function hookCloudflareWorkers() {
  registerHooks({
    resolve(specifier, context, next) {
      if (specifier === "cloudflare:workers") {
        return { url: "data:text/javascript,export class WorkerEntrypoint { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }", shortCircuit: true };
      }
      return next(specifier, context);
    },
  });
}
