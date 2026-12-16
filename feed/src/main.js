// zenith-feed has no public answer: every request over HTTP gets 404. Copies call FeedEntry over a service binding.
export default { fetch: () => new Response("not found", { status: 404 }) };
export { FeedEntry } from "./entry.js";
