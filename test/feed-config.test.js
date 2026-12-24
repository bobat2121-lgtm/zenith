// zenith-feed's config and entry: no public address, never the main Worker's databases, and the lane numbers.
import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { LANES, isLane } from "../scripts/copy/lanes.mjs";
import { mainValues } from "../scripts/copy/feed-admit.mjs";
import { PARTS } from "../scripts/feed/deploy.mjs";
import { loadRubric } from "../scripts/rubric-hash.mjs";
import { stripComments } from "../scripts/tenant-guards.mjs";
import { SAID } from "../feed/src/propose.js";
import { feedEnv, subscribe, addRow, seedAt, quiet, TOKENS } from "./helpers/feed.js";

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");

test("the feed has no public address and no cron, and holds none of the main Worker's name and database ids", () => {
  const toml = read("feed/wrangler.toml"), code = toml.replace(/^\s*#.*$/gm, "");
  assert.match(code, /^name = "zenith-feed"$/m);
  assert.match(code, /^workers_dev = false$/m);
  assert.match(code, /^preview_urls = false$/m);
  assert.doesNotMatch(code, /\b(?:routes?|crons|triggers|custom_domain)\b/);
  assert.deepEqual([...code.matchAll(/binding = "(\w+)"/g)].map((m) => m[1]), ["DB", "POOL", "POOL_REGISTRY"]);
  const ids = [...code.matchAll(/^database_id = "(.*)"$/gm)].map((m) => m[1]);
  assert.equal(new Set(ids).size, 2, "two databases of its own");
  for (const id of ids) assert.match(id, /^(?!0{8}-)[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/, "a real id, not the placeholder");
  assert.deepEqual([...code.matchAll(/^(?:database_name|service|entrypoint) = "(.*)"$/gm)].map((m) => m[1]), ["zenith-feed-db", "news-pool-db", "news-monitor-pool", "PoolRegistry"]);
  const own = mainValues();
  assert.equal(own.length, 3, "a name and two database ids were read");
  for (const v of own) assert.ok(!toml.includes(v), "feed/wrangler.toml holds one of the main Worker's values");
});

test("the lanes' minutes and charges are exactly these", () => {
  assert.deepEqual(Object.entries(LANES).map(([k, v]) => [k, v.minutes, v.charge]), [["covered_release", 2, 30], ["covered_wire", 1, 60], ["covered_sec", 2, 1],
    ["aux_fast", 2, 30], ["program", 15, 4], ["aux_public", 60, 1], ["aux_private", 120, 0.5]]);
  assert.deepEqual([isLane("program"), isLane("toString"), isLane(null)], [true, false, false]);
});

test("the Worker answers 404 to everyone, and FeedEntry passes its own binding's props on", async () => {
  const src = new URL("../feed/src/", import.meta.url);
  const users = readdirSync(src).filter((f) => /from\s+"cloudflare:workers"/.test(readFileSync(new URL(f, src), "utf8")));
  assert.deepEqual(users, ["entry.js"], "the only file that needs the Workers runtime");
  const hook = registerHooks({ resolve: (spec, ctx, next) => (spec === "cloudflare:workers"
    ? { url: "data:text/javascript,export class WorkerEntrypoint { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }", shortCircuit: true } : next(spec, ctx)) });
  const main = await import("../feed/src/main.js");
  hook.deregister();
  for (const path of ["/", "/health", "/pull"]) assert.equal((await main.default.fetch(new Request(`https://feed.example.com${path}`))).status, 404);
  assert.deepEqual(Object.getOwnPropertyNames(main.FeedEntry.prototype).sort(), ["change", "constructor", "done", "propose", "pull", "slot", "test", "transcript"]);
  assert.deepEqual(Object.getOwnPropertyNames(main.ReaderDesk.prototype).sort(), ["constructor", "done", "here", "resume", "slot"]);
  assert.deepEqual(Object.keys(main).sort(), ["FeedEntry", "ReaderDesk", "default"]);
  const env = feedEnv();
  subscribe(env, "a00", "src_one000000001");
  seedAt(env, "src_one000000001", "2026-01-01T00:00:00.000Z");
  addRow(env, "src_one000000001");
  const entry = (copy) => new main.FeedEntry({ props: { copy } }, env);
  assert.equal((await quiet(() => entry("a00").pull({ token: TOKENS.a00, positions: {} }))).out.rows.length, 1);
  assert.equal(await entry("a99").pull({ token: TOKENS.a00, positions: {} }), null);
  assert.deepEqual(await entry("a00").propose({ token: TOKENS.a00, request_id: 1, source: null }), { result: "refused", reason: "unsupported", words: SAID.unsupported });
  // The transcript reader is stopped by hand from the start, so nothing goes out here; its work is handed to waitUntil.
  const work = [], reader = new main.FeedEntry({ props: { copy: "a00" }, waitUntil: (p) => work.push(p) }, env);
  const ask = { token: TOKENS.a00, source: "stockanalysis:tst", period: "FY2026Q3", release_date: "2026-01-05", call_start: "2026-01-05T21:30:00Z", assumed: false, priority: "coverage" };
  assert.deepEqual(await reader.transcript(ask), { answer: "stopped" });
  assert.equal(work.length, 1);
  assert.deepEqual(await reader.slot({ token: TOKENS.a00, priority: "coverage" }), { answer: "stopped" });
  assert.deepEqual(await reader.done({ token: TOKENS.a00, status: "not_sent" }), { ok: true });
  const desk = new main.ReaderDesk({}, env);
  assert.deepEqual([await desk.slot(), await desk.done("ok", null), await desk.resume()], ["ok", true, true]);
  assert.deepEqual(await desk.here({ paused_until: null, reason: null, unconfirmed: [], waiting_since: null }), { paused_until: null, reason: null, pause_ended_at: null });
});

test("the feed's tables refuse a status or an origin that is not known", () => {
  const { DB } = feedEnv({ copies: ["a00"] });
  const put = (origin, status) => DB.db.prepare("INSERT INTO subscriptions (copy_id, source_key, lane, start_at, subscribed_at, terms_json, polls_per_hour, origin, status) VALUES ('a00', 'src_x', 'program', 't', 't', NULL, 4, ?, ?)").run(origin, status);
  assert.throws(() => put("owner", "active"), /CHECK/);
  assert.throws(() => put("ask", "on"), /CHECK/);
  put("ask", "trial");
  assert.throws(() => put("ask", "trial"), /UNIQUE/);
  assert.throws(() => DB.exec("INSERT INTO feed_copies VALUES ('a99', 'x', 'maybe', 't')"), /CHECK/);
});

// Every file that the bundle is made of, from the entry on.
function bundle() {
  const root = new URL("../", import.meta.url), seen = new Map();
  const reach = (file) => {
    if (seen.has(file)) return;
    const text = readFileSync(new URL(file, root), "utf8");
    seen.set(file, text);
    for (const [, spec] of stripComments(text).matchAll(/^(?:import|export)\b[^;]*?\bfrom\s+"([^"]+)"/gm)) {
      if (spec !== "cloudflare:workers") reach(posix.join(dirname(file), spec));
    }
  };
  reach("feed/src/main.js");
  return seen;
}

test("the bundle: the feed's own files and eleven others, each of which counts as a change of the feed", () => {
  const files = [...bundle().keys()], own = readdirSync(new URL("../feed/src/", import.meta.url)).map((f) => `feed/src/${f}`);
  assert.deepEqual(files.filter((f) => f.startsWith("feed/")).sort(), own.sort());
  assert.deepEqual(files.filter((f) => !f.startsWith("feed/")).sort(), PARTS.filter((p) => p !== "feed").sort());
  assert.equal(PARTS.length, 12);
});

test("the bundle holds no list, no rubric and no company that the main Zenith covers", () => {
  const live = loadRubric(fileURLToPath(new URL("../", import.meta.url))), code = [...bundle()].map(([f, text]) => [f, stripComments(text)]);
  for (const [f] of code) assert.doesNotMatch(f, /generated|\.json$|rubric/);
  const esc = (n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), names = Object.values(live.MATCH).flatMap((m) => m.terms).filter((n) => n.length > 4 && /[A-Z]/.test(n));
  assert.ok(live.tickers.length > 5 && names.length > 5);
  // A ticker as a value of its own, because some are also words of the code; a name as whole words anywhere.
  const held = [...live.tickers.map((t) => new RegExp(`["'\`]${esc(t)}["'\`]`)), ...names.map((n) => new RegExp(`(?<![A-Za-z0-9_])${esc(n)}(?![A-Za-z0-9_])`))];
  for (const [f, text] of code) assert.ok(!held.some((re) => re.test(text)), `${f} holds a covered name`);
});
