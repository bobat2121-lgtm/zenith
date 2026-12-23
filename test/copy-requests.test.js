// A source that a request found, in a copy that really runs, with the scripts: an older pair put back, the way back to a version that
// does not know it and forward again, and requests.mjs, the daily look at what waits. Made-up copy; nothing reaches a network.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pauseAdded, writeLeft } from "../scripts/copy/added.mjs";
import { backup } from "../scripts/copy/backup.mjs";
import { openCopy, wranglerFor } from "../scripts/copy/common.mjs";
import { ANSWERS, main } from "../scripts/copy/requests.mjs";
import { restore } from "../scripts/copy/restore.mjs";
import { BUILD, metaOf, runningCopy } from "./helpers/added.js";
import { dropTemp } from "./helpers/copies.js";
import { feedEnv } from "./helpers/feed.js";
import { craneRegistry, follow, signIn } from "./helpers/isolation.js";
import { pairCloud, redeployOn } from "./helpers/pair.js";

after(dropTemp);
let built;
before(async () => { built = await BUILD(); appendFileSync(join(built.folder, "deploys.jsonl"), `${JSON.stringify({ commit: "c".repeat(40), tag: "t1", before: null, after: "v1" })}\n`); });
async function searching() {
  const c = await runningCopy(built, { env: { ASK_EXTEND: "on" }, feed: feedEnv({ copies: [], registry: craneRegistry() }) }), cloud = pairCloud({ ...c, built });
  c.cookie = await signIn(c);
  await c.tick();
  return { c, cloud, io: cloud.io(), opened: openCopy({ copy: "a00", folder: built.folder }) };
}
const source = (c) => ({ ...c.dbs.DB.rows("SELECT source_key, state, tested_request AS request FROM added_sources")[0] });
const sub = (c) => c.feed.DB.rows("SELECT source_key, status FROM subscriptions WHERE origin = 'ask'").map((r) => ({ ...r }));

test("an older pair put back: the source a request found since is paused and named, and the next request finds it again under a new number", async () => {
  const { c, io, opened } = await searching();
  let clock = Date.now();
  const now = () => (clock += 60_000), pair = backup(opened, io, { now: now() });
  const first = await follow(c), found = source(c);
  assert.equal(found.state, "live");
  c.dbs.DB.exec("UPDATE runs SET last_seen_at = '2025-12-31T00:00:00.000Z'"); // no grader is at work
  await restore(opened, io, { pair, now, ...redeployOn({ steps: [] }) });
  assert.deepEqual([c.dbs.DB.rows("SELECT 1 FROM added_sources"), sub(c)], [[], [{ source_key: found.source_key, status: "paused" }]]);
  assert.ok(io.lines.some((l) => l.endsWith(found.source_key)));
  c.cookie = await signIn(c);
  await c.tick();
  assert.equal(c.dbs.NEWS.rows("SELECT value FROM mirror_meta WHERE key = 'sources_unknown'")[0].value, "0");
  const again = await follow(c);
  assert.ok(again.id > first.id, "a number the feed has not answered");
  assert.deepEqual([source(c), sub(c)], [{ ...found, request: again.id }, [{ source_key: found.source_key, status: "trial" }]]);
});

test("back to a version that does not know it, and forward: paused meanwhile, no search goes on, then on again with its words", async () => {
  const { c, io, opened } = await searching(), { id } = await follow(c), key = source(c).source_key, wrangler = wranglerFor(opened, io, { noBuild: true });
  const left = await pauseAdded(wrangler, "a00", { ...io, sleep: () => c.tick() });
  assert.deepEqual([left, sub(c)[0].status], [{ coverage: Number(metaOf(c, "nm_cursor")), aux: Number(metaOf(c, "aux_nm_cursor")) }, "paused"]);
  // Something is waiting to be switched on: not now.
  c.dbs.DB.exec(`UPDATE ask_extend SET state = 'applying', next_at = '2026-01-01T00:00:00.000Z', answer_json = json_set(answer_json, '$.picks[0].state', 'todo') WHERE request_id = ${id}`);
  await c.tick();
  assert.deepEqual([sub(c)[0].status, c.dbs.DB.rows("SELECT state FROM ask_extend")[0].state], ["paused", "applying"]);
  writeLeft(wrangler, "a00", left, io.log);
  await c.tick();
  assert.deepEqual([sub(c), source(c).state, c.dbs.DB.rows("SELECT state FROM ask_extend")[0].state], [[{ source_key: key, status: "trial" }], "live", "live"]);
  assert.equal(c.dbs.DB.rows("SELECT COUNT(*) AS n FROM source_holders WHERE released_at IS NULL")[0].n, 1);
});

test("requests.mjs: what waits, the added sources and the sites that could not be read; without --apply only its commands", async () => {
  const { c, cloud } = await searching();
  await follow(c);
  const company = await c.fetch("/p/api/ask", { cookie: c.cookie, body: { kind: "list", input: "Made-up Works, please" } }), n = company.json.request.id;
  c.dbs.DB.exec(`INSERT INTO ask_tested (request_id, n, source_json, result, reason, next_at) VALUES (1, 90, '{"host":"closed.example.com"}', 'failed', 'robots', '2099-01-01T00:00:00.000Z');
    UPDATE added_sources SET lane = 'aux_fast'`);
  const run = async (...argv) => { const io = cloud.io({ apply: undefined }); return { code: await main([`--folder=${built.folder}`, ...argv], io), lines: io.lines }; };
  cloud.steps.length = 0;
  const dry = await run();
  assert.deepEqual([cloud.steps, dry.lines.length, /wrangler d1 execute zenith-a00-db/.test(dry.lines[0])], [[], 1, true]);
  const { code, lines } = await run("--apply");
  assert.equal(code, 0);
  assert.match(lines[0], /^a00: 1 articles sent in seven days, 1 added sources on$/);
  assert.ok(lines.includes(`  company a00-R${n}, 0 h: Made-up Works, please`), lines.join("\n"));
  assert.ok(lines.some((l) => l.startsWith("  a covered company's own page, not on the list yet: daily.example.org, https://daily.example.org/feed/")));
  assert.equal(lines.at(-1), "sites that could not be read: closed.example.com (robots)");
  assert.ok(!lines.join("\n").includes(built.folder));
  // Tried again.
  await run("--try-again", "--apply");
  assert.ok(c.dbs.DB.rows("SELECT next_at FROM ask_tested WHERE n = 90")[0].next_at < "2099");
  // Closed with one of three answers, once; nothing else can be closed.
  for (const bad of [["--done=1", "--answer=added", "--copy=a00"], [`--done=${n}`, "--answer=please", "--copy=a00"], [`--done=${n}`, "--answer=added"], ["--done=x", "--answer=added", "--copy=a00"], ["--copy=a77"], ["--what=1"]]) await assert.rejects(run(...bad, "--apply"));
  await run("--copy=a00", `--done=${n}`, "--answer=added");
  assert.equal(c.dbs.DB.rows("SELECT state FROM ask_requests WHERE id = ?", n)[0].state, "queued", "without --apply nothing is written");
  await run("--copy=a00", `--done=${n}`, "--answer=added", "--apply");
  assert.match((await c.fetch(`/p/ask?r=${n}`, { cookie: c.cookie })).text, /is done\.<\/b><p>This company is on your list now\. You asked for: Made-up Works, please/);
  await assert.rejects(run("--copy=a00", `--done=${n}`, "--answer=added", "--apply"), /is done already/);
  const words = readFileSync(new URL("../worker/src/portal-ask.js", import.meta.url), "utf8").match(/const LISTED = \{(.*)\}/)[1];
  for (const a of ANSWERS) assert.ok(words.includes(`${a}: "`), a);
});
