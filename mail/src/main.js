// zenith-mail takes in e-mail lists (take.js). It has no public answer: every request over HTTP gets 404. It never replies,
// never forwards and never opens a link: the only thing that leaves it is a row in the source pool.
import { take, tick } from "./take.js";

export default {
  fetch: () => new Response("not found", { status: 404 }),
  email: (message, env) => take(message, env),
  scheduled: (event, env) => tick(env),
};
