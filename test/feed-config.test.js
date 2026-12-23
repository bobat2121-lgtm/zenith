// zenith-feed's config and entry: no public address, never the main Worker's databases, and the lane numbers.
import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { readFileSync, readdirSync } from "node:fs";
import { LANES, isLane } from "../scripts/copy/lanes.mjs";
import { mainValues } from "../scripts/copy/feed-admit.mjs";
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
  assert.deepEqual(Object.getOwnPropertyNames(main.FeedEntry.prototype).sort(), ["change", "constructor", "propose", "pull", "test"]);
  const env = feedEnv();
  subscribe(env, "a00", "src_one000000001");
  seedAt(env, "src_one000000001", "2026-01-01T00:00:00.000Z");
  addRow(env, "src_one000000001");
  const entry = (copy) => new main.FeedEntry({ props: { copy } }, env);
  assert.equal((await quiet(() => entry("a00").pull({ token: TOKENS.a00, positions: {} }))).out.rows.length, 1);
  assert.equal(await entry("a99").pull({ token: TOKENS.a00, positions: {} }), null);
  assert.deepEqual(await entry("a00").propose({ token: TOKENS.a00, request_id: 1, source: null }), { result: "refused", reason: "unsupported", words: SAID.unsupported });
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
