// The private entrypoint the copies' FEED binding names. A thin class, and the only file that imports
// cloudflare:workers (plain Node cannot load that module), so the tests call pull.js and propose.js directly.
import { WorkerEntrypoint } from "cloudflare:workers";
import { pull } from "./pull.js";
import { propose } from "./propose.js";

export class FeedEntry extends WorkerEntrypoint {
  pull(args) { return pull(this.env, this.ctx.props, args); }
  propose(args) { return propose(this.env, this.ctx.props, args); }
}
