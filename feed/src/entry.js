// The two private entrypoints: FeedEntry, which the copies' FEED binding names, and ReaderDesk, which only the main Zenith
// binds (READER_DESK). Thin classes, and the only file that imports cloudflare:workers (plain Node cannot load that
// module), so the tests call the files below directly.
import { WorkerEntrypoint } from "cloudflare:workers";
import { pull } from "./pull.js";
import { propose } from "./propose.js";
import { test } from "./read-once.js";
import { change } from "./change.js";
import { done, slot, transcript } from "./transcripts.js";
import * as desk from "./desk.js";

export class FeedEntry extends WorkerEntrypoint {
  pull(args) { return pull(this.env, this.ctx.props, args); }
  propose(args) { return propose(this.env, this.ctx.props, args); }
  test(args) { return test(this.env, this.ctx.props, args); }
  change(args) { return change(this.env, this.ctx.props, args); }
  transcript(args) { return transcript(this.env, this.ctx.props, args, { later: (p) => this.ctx.waitUntil(p) }); }
  slot(args) { return slot(this.env, this.ctx.props, args); }
  done(args) { return done(this.env, this.ctx.props, args); }
}

// No token and no copy's name: the binding is the proof, and no copy's build may hold it (scripts/copy/common.mjs).
export class ReaderDesk extends WorkerEntrypoint {
  slot() { return desk.slot(this.env); }
  done(status, retryAfterMs) { return desk.done(this.env, status, retryAfterMs); }
  here(report) { return desk.here(this.env, report); }
  resume() { return desk.resume(this.env); }
}
