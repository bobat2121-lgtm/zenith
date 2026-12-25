// zenith-feed has no public answer: every request over HTTP gets 404. Copies call FeedEntry over a service binding, and the
// main Zenith calls ReaderDesk over its own.
export default { fetch: () => new Response("not found", { status: 404 }) };
export { FeedEntry, ReaderDesk } from "./entry.js";
