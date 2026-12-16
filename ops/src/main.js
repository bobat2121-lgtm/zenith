// zenith-ops: asks every Zenith how it is doing, every five minutes, and tells the owner's phone when one needs a look
// (check.js). It has no public answer: every request over HTTP gets 404. It holds a binding and a token for each Zenith
// and none to any Zenith's database, so it cannot read an article, a grade or a note.
import { check } from "./check.js";

export default {
  fetch: () => new Response("not found", { status: 404 }),
  scheduled(event, env, ctx) { ctx.waitUntil(check(env)); },
};
