// The scripts and the sources a running copy added by itself: back to a version that does not know them and forward again,
// an older pair put back, and a list that takes one of them over. A made-up copy that really runs, on the stand-in for
// Wrangler; nothing here reaches a network.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { knowsAdded, leftIn, liveListed, muteListed, settleRestored, writeLeft } from "../scripts/copy/added.mjs";
import { backup } from "../scripts/copy/backup.mjs";
import { wranglerFor } from "../scripts/copy/common.mjs";
import { restore } from "../scripts/copy/restore.mjs";
import { rollback } from "../scripts/copy/rollback.mjs";
import { BUILD, PRESS, addSource, asOlderVersion, metaOf, placeOf, post, runningCopy, unknownOf } from "./helpers/added.js";
import { dropTemp, tempDir } from "./helpers/copies.js";
import { pairCloud, redeployOn } from "./helpers/pair.js";

after(dropTemp);
let built;
before(async () => { built = await BUILD(); });

// A throwaway repo: one commit from before source-lists.js, and one that has it.
const repo = tempDir("zenith-repo-");
const git = (...a) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
git("init", "-q"); git("commit", "-q", "--allow-empty", "-m", "one");
const OLD = git("rev-parse", "HEAD");
mkdirSync(join(repo, "worker", "src"), { recursive: true });
writeFileSync(join(repo, "worker", "src", "source-lists.js"), "// made up\n");
git("add", "-A"); git("commit", "-q", "-m", "two");
const NEW = git("rev-parse", "HEAD");
const V = { old: "11111111-2222-4333-8444-000000000001", new: "11111111-2222-4333-8444-000000000002" };

// A running copy that was deployed twice, with its Wrangler. wait: what happens during a script's waits.
async function deployed({ wait } = {}) {
  const c = await runningCopy(built), cloud = pairCloud({ ...c, built }), state = { live: V.new };
  c.lines = () => readFileSync(join(built.folder, "deploys.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  writeFileSync(join(built.folder, "deploys.jsonl"), [{ commit: OLD, tag: "t1", before: null, after: V.old }, { commit: NEW, tag: "t2", before: V.old, after: V.new }].map((l) => `${JSON.stringify(l)}\n`).join(""));
  cloud.on["deployments status"] = () => ({ status: 0, stdout: JSON.stringify({ versions: [{ version_id: state.live, percentage: 100 }] }), stderr: "" });
  cloud.on[`rollback ${V.old}`] = cloud.on[`rollback ${V.new}`] = (args) => { state.live = args[1]; return { status: 0, stdout: "", stderr: "" }; };
  const opened = { ...built.opened, config: { ...built.opened.config, origin: "https://zn-0a0b0c0d0e0f.example.workers.dev" } };
  const fetch = async () => new Response(JSON.stringify({ ok: true, rubric_version: "made-up" }), { headers: { "x-zenith-copy": opened.config.worker } });
  const io = cloud.io({ fetch, sleep: async () => { cloud.slept++; await wait?.(c); } });
  // The build differs from the made-up versions, which the comparison at the end says; the step itself is done by then.
  const go = async (to) => { try { await rollback(opened, io, { to, repo }); } catch (e) { if (!/^the rollback is done/.test(e.message)) throw e; } };
  return { c, cloud, io, go, opened, state };
}
const statusOf = (c, key) => c.feed.DB.rows("SELECT status FROM subscriptions WHERE source_key = ?", key)[0]?.status;
const resumes = (c) => { c.env.FEED.change = async ({ source_key, do: what }) => { if (what === "resume") c.feed.DB.db.prepare("UPDATE subscriptions SET status = 'trial' WHERE source_key = ? AND status = 'paused'").run(source_key); return { result: "changed" }; }; };

test("which versions know added sources, and which positions the way forward gets", () => {
  assert.deepEqual([knowsAdded(NEW, repo), knowsAdded(OLD, repo), knowsAdded(null, repo), knowsAdded("0".repeat(40), repo)], [true, false, false, false]);
  const knows = (c) => c === "new", left = (coverage, aux) => ({ commit: "old", left: { coverage, aux } });
  assert.equal(leftIn([{ commit: "old" }, { commit: "new" }], knows), null);
  assert.deepEqual(leftIn([{ commit: "new" }, left(5, 7)], knows), { coverage: 5, aux: 7 });
  assert.deepEqual(leftIn([{ commit: "new" }, left(5, 7), { commit: "older" }], knows), { coverage: 5, aux: 7 });
  assert.deepEqual(leftIn([{ commit: "new" }, left(9, 6), left(5, 7)], knows), { coverage: 5, aux: 6 });
  assert.equal(leftIn([{ commit: "new" }, left(5, 7), { commit: "new" }], knows), null, "done already");
});

test("back and forward again: the sources are paused first, the positions noted, and no article is lost or under a made-up name", async () => {
  const { c, io, go } = await deployed({ wait: (copy) => copy.tick() });
  addSource(c);
  resumes(c);
  post(c, PRESS.source_key, "Testco before the way back");
  await c.tick();
  post(c, PRESS.source_key, "Testco in the last minute");
  post(c, PRESS.source_key, "Nobody Corp in the last minute");
  await go(V.old);
  assert.equal(statusOf(c, PRESS.source_key), "paused");
  const line = c.lines().at(-1);
  assert.deepEqual([line.rollback, line.commit, line.left], [true, OLD, { coverage: Number(metaOf(c, "nm_cursor")), aux: Number(metaOf(c, "aux_nm_cursor")) }]);
  assert.ok(io.lines.includes("1 added sources paused in the feed") && io.lines.includes("both ingests have taken in what was there"), io.lines.join("\n"));
  await asOlderVersion(c, async () => {
    post(c, PRESS.source_key, "Testco while it is paused");
    await c.tick();
    assert.equal(unknownOf(c), "0");
    assert.equal(c.dbs.NEWS.rows("SELECT 1 FROM items WHERE title = 'Testco while it is paused'").length, 0, "it waits in the feed");
  });
  await go(V.new);
  assert.equal(metaOf(c, "added_left_nm"), String(line.left.coverage));
  for (let i = 0; i < 3; i++) await c.tick();
  assert.equal(statusOf(c, PRESS.source_key), "trial");
  for (const t of ["Testco before the way back", "Testco in the last minute", "Testco while it is paused"]) assert.equal(placeOf(c, t).coverage.state, "pending", t);
  assert.equal(placeOf(c, "Nobody Corp in the last minute").aux.entity, PRESS.entity);
  assert.equal(c.dbs.DB.rows("SELECT COUNT(*) AS n FROM aux_items WHERE status = 'unknown'")[0].n, 0);
  assert.equal(metaOf(c, "added_left_nm"), null);
});

test("the same while the running version cannot read its added sources: back within the ten minutes, and nothing is missing afterwards", async () => {
  const { c, cloud, io, go } = await deployed();
  addSource(c); // the ingests stand still: no tick runs while the script waits
  await c.tick();
  post(c, PRESS.source_key, "Testco in the broken minutes");
  const at = [metaOf(c, "nm_cursor"), metaOf(c, "aux_nm_cursor")].map(Number);
  await go(V.old);
  assert.equal(cloud.slept, 40);
  assert.ok(io.lines.some((l) => /going back anyway/.test(l)));
  assert.deepEqual(c.lines().at(-1).left, { coverage: at[0], aux: at[1] });
  // The pause failed as well: the older version gets rows it cannot name.
  c.feed.DB.exec("UPDATE subscriptions SET status = 'trial' WHERE origin = 'ask'");
  await asOlderVersion(c, () => c.tick());
  assert.equal(placeOf(c, "Testco in the broken minutes").aux.status, "unknown");
  await go(V.new);
  for (let i = 0; i < 3; i++) await c.tick();
  assert.deepEqual([placeOf(c, "Testco in the broken minutes").coverage.state, placeOf(c, "Testco in the broken minutes").aux.reason], ["pending", "on_coverage"]);
});

test("a feed that takes no command, or a table that cannot be read, never stops the way back", async () => {
  for (const broken of [/^UPDATE subscriptions/, /FROM added_sources/]) {
    const { c, cloud, io, go, state } = await deployed();
    addSource(c);
    await c.tick();
    const fail = (args) => (broken.test(args[args.indexOf("--command") + 1]) ? { status: 1, stdout: "", stderr: "made up" } : undefined);
    cloud.on["sql feed"] = fail; cloud.on["sql core"] = fail;
    await go(V.old);
    assert.equal(state.live, V.old);
    assert.ok(c.lines().at(-1).left, io.lines.join("\n"));
  }
});

test("a way back that then does not happen: after half an hour the copy starts its sources again by itself", async () => {
  const { c, cloud, go } = await deployed({ wait: (copy) => copy.tick() });
  addSource(c); resumes(c);
  cloud.on[`rollback ${V.old}`] = () => ({ status: 1, stdout: "", stderr: "made up" });
  await assert.rejects(go(V.old), /rollback/);
  await c.tick();
  assert.equal(statusOf(c, PRESS.source_key), "paused");
  c.dbs.DB.exec(`UPDATE meta SET value = '${new Date().toISOString()}' WHERE key = 'added_hold_until'`);
  await c.tick();
  assert.equal(statusOf(c, PRESS.source_key), "trial");
});

test("with no added source on, the hold and the two positions are written all the same; nothing is paused or waited for", async () => {
  for (const state of [null, "stopped"]) {
    const { c, cloud, go } = await deployed();
    if (state) addSource(c, PRESS, { state });
    await c.tick();
    const at = { coverage: Number(metaOf(c, "nm_cursor")), aux: Number(metaOf(c, "aux_nm_cursor")) };
    await go(V.old);
    assert.deepEqual([c.lines().at(-1).left, cloud.steps.includes("sql feed"), cloud.slept], [at, false, 0]);
    assert.ok(Date.parse(metaOf(c, "added_hold_until")) > Date.now() + 25 * 60_000);
    await go(V.new);
    assert.deepEqual([metaOf(c, "added_left_nm"), metaOf(c, "added_hold_until")], [String(at.coverage), null]);
  }
});

test("a source that is just being switched on is paused as well, once more after a minute", async () => {
  const { c, io, go } = await deployed({ wait: async (copy) => { // the switch that was under way comes through after the first pause
    copy.feed.DB.exec("UPDATE subscriptions SET status = 'trial' WHERE origin = 'ask'"); copy.dbs.DB.exec("UPDATE added_sources SET state = 'live'"); await copy.tick();
  } });
  addSource(c, PRESS, { state: "paused", sub: { status: "paused" } });
  await c.tick();
  await go(V.old);
  assert.equal(statusOf(c, PRESS.source_key), "paused", io.lines.join("\n"));
});

test("an older pair put back: a source it does not know is paused and named, nothing is unknown, and a new request has a new number", async () => {
  const { c, io, opened } = await deployed();
  let clock = Date.now();
  const now = () => (clock += 60_000);
  addSource(c, { ...PRESS, source_key: "src_synknown" });
  c.dbs.DB.exec("INSERT INTO ask_requests (kind, input, state, created_at, updated_at) VALUES ('list', 'x', 'queued', 't', 't')");
  await c.tick();
  const pair = backup(opened, io, { now: now() });
  addSource(c);
  addSource(c, { ...PRESS, source_key: "src_synwaits" }, { state: "paused" });
  c.feed.DB.exec("INSERT INTO proposals (copy_id, request_id, source_json, result, created_at) VALUES ('a00', 902, '{}', 'available', 't'), ('a99', 5001, '{}', 'available', 't')");
  await c.tick();
  const { onMain } = redeployOn({ steps: [] });
  let atDeploy;
  await restore({ ...built.opened }, io, { pair, now, onMain, redeploy: async () => { atDeploy = statusOf(c, PRESS.source_key); } });
  assert.deepEqual([atDeploy, statusOf(c, PRESS.source_key), statusOf(c, "src_synknown"), statusOf(c, "src_synwaits")], ["trial", "paused", "trial", "paused"]);
  assert.ok(io.lines.some((l) => l.startsWith("1 sources were added after this pair was saved") && l.endsWith(PRESS.source_key)));
  await c.tick();
  assert.equal(unknownOf(c), "0");
  c.dbs.DB.exec("INSERT INTO ask_requests (kind, input, state, created_at, updated_at) VALUES ('list', 'y', 'queued', 't', 't')");
  assert.equal(c.dbs.DB.rows("SELECT MAX(id) AS n FROM ask_requests")[0].n, 10);
});

test("a restore with nothing asked, and the scripts without --apply, write nothing", async () => {
  const { c, io, opened, cloud } = await deployed();
  const was = JSON.stringify(c.dbs.DB.rows("SELECT * FROM sqlite_sequence")), wrangler = wranglerFor(opened, io, { noBuild: true });
  assert.deepEqual(settleRestored(wrangler, "a00", io.log), []);
  writeLeft(wrangler, "a00", null, io.log);
  assert.equal(JSON.stringify(c.dbs.DB.rows("SELECT * FROM sqlite_sequence")), was);
  cloud.steps.length = 0;
  const dry = cloud.io({ apply: false }), shown = wranglerFor(opened, dry, { noBuild: true });
  settleRestored(shown, "a00", dry.log);
  muteListed(shown, "a00", { covered: new Set(), all: new Set() }, dry.log);
  liveListed(shown, "a00", { covered: new Set() });
  await rollback(opened, dry, { to: V.old, repo });
  assert.deepEqual(cloud.steps, []);
});

test("a list that takes added sources over: a covered company's page is live, one its reader had stopped is muted, others stay", async () => {
  const { c, io, opened } = await deployed(), wrangler = wranglerFor(opened, io, { noBuild: true });
  const add = (source_key, state) => addSource(c, { ...PRESS, source_key }, { state, follow: false });
  add("src_synown", "stopped"); add("src_synpress", "stopped"); add("src_synlive", "live"); add("src_synelse", "stopped");
  const list = { covered: new Set(["src_synown"]), all: new Set(["src_synown", "src_synpress", "src_synlive"]) };
  for (let i = 0; i < 2; i++) { muteListed(wrangler, "a00", list, io.log); liveListed(wrangler, "a00", list); }
  assert.deepEqual(c.dbs.DB.rows("SELECT source_key, state FROM added_sources ORDER BY 1").map((r) => [r.source_key, r.state]),
    [["src_synelse", "stopped"], ["src_synlive", "live"], ["src_synown", "live"], ["src_synpress", "stopped"]]);
  assert.deepEqual(c.dbs.DB.rows("SELECT source_key, action FROM source_prefs").map((r) => [r.source_key, r.action]), [["src_synpress", "mute"]]);
  assert.equal(io.lines.filter((l) => /^note: 1 of the covered companies' own pages had been stopped or undone by their reader\./.test(l)).length, 1, "said once, when it happens");
});

test("a stopped source with left-out articles that a publish lists: they stay out until it is followed again", async () => {
  const { c, io, opened } = await deployed(), wrangler = wranglerFor(opened, io, { noBuild: true });
  resumes(c);
  addSource(c, PRESS, { holders: { 7: ["radar order"] } });
  post(c, PRESS.source_key, "Nobody Corp opens a ferry line");
  await c.tick();
  const reason = () => placeOf(c, "Nobody Corp opens a ferry line").aux.reason;
  assert.equal(reason(), "own_words");
  c.dbs.DB.exec("UPDATE added_sources SET state = 'stopped'");
  const list = { covered: new Set(), all: new Set([PRESS.source_key]) };
  muteListed(wrangler, "a00", list, io.log);
  liveListed(wrangler, "a00", list);
  for (let i = 0; i < 2; i++) await c.tick();
  assert.deepEqual([reason(), metaOf(c, `requeue_due:${PRESS.source_key}`) !== null], ["own_words", true]);
  c.dbs.DB.exec("DELETE FROM source_prefs; UPDATE added_sources SET state = 'live'");
  await c.tick();
  assert.deepEqual([reason(), metaOf(c, `requeue_due:${PRESS.source_key}`)], [null, null]);
});

test("a list that takes over a source a request follows with words: the list follows it too, and what the words left out comes back", async () => {
  const { c, io, opened } = await deployed(), wrangler = wranglerFor(opened, io, { noBuild: true });
  resumes(c);
  addSource(c, PRESS, { holders: { 7: ["radar order"] } });
  addSource(c, { ...PRESS, source_key: "src_synwords" }, { holders: { 7: ["radar order"] } });
  for (const k of [PRESS.source_key, "src_synwords"]) { post(c, k, `Nobody Corp opens a ferry line, ${k}`); post(c, k, `Nobody Corp hires a cook, ${k}`); }
  await c.tick();
  const reason = (t, k) => placeOf(c, `Nobody Corp ${t}, ${k}`).aux.reason;
  assert.equal(reason("opens a ferry line", PRESS.source_key), "own_words");
  const list = { covered: new Set(), all: new Set([PRESS.source_key, "src_synwords", "src_synelse"]), terms: { src_synwords: ["ferry", " ", "a cook's hat"] } };
  for (let i = 0; i < 2; i++) liveListed(wrangler, "a00", list);
  await c.tick();
  assert.deepEqual(["opens a ferry line", "hires a cook"].flatMap((t) => [reason(t, PRESS.source_key), reason(t, "src_synwords")]), [null, null, null, "own_words"]);
  assert.deepEqual(c.dbs.DB.rows("SELECT source_key, word FROM ask_words WHERE request_id = 0 ORDER BY word").map((r) => [r.source_key, r.word]), [["src_synwords", "a cook's hat"], ["src_synwords", "ferry"]]);
  assert.deepEqual([c.dbs.DB.rows("SELECT COUNT(*) AS n FROM source_holders WHERE request_id = 0")[0].n, metaOf(c, `requeue_due:${PRESS.source_key}`)], [2, null]);
});

test("a stopped source that a publish listed and muted, switched back on by the Sources page: later publishes leave it on", async () => {
  for (const action of ["normal", "demote"]) {
    const { c, io, opened } = await deployed(), wrangler = wranglerFor(opened, io, { noBuild: true }), { isBuildListed } = c.lists;
    const { default: AUX } = await c.imp("aux-sources.json"), { default: COVERED } = await c.imp("covered.json"), { STOP_KEY } = c.lists;
    const key = Object.keys(AUX.sources).find((k) => !k.startsWith("edgar_") && !AUX.sources[k].sec && !COVERED.sources[k]);
    addSource(c, { ...PRESS, source_key: key }, { state: "stopped", follow: false });
    c.dbs.DB.exec(`INSERT INTO meta (key, value) VALUES ('${STOP_KEY}${key}', 't')`);
    const list = { covered: new Set(), all: new Set([key]) }, publishes = () => { muteListed(wrangler, "a00", list, io.log); liveListed(wrangler, "a00", list); };
    const pref = () => c.dbs.DB.rows("SELECT action FROM source_prefs WHERE source_key = ?", key)[0]?.action ?? null, state = () => c.dbs.DB.rows("SELECT state FROM added_sources WHERE source_key = ?", key)[0].state;
    publishes(); publishes();
    assert.deepEqual([pref(), state()], ["mute", "stopped"], "nobody has switched it on");
    const said = await c.call("/v1/source-prefs", "APP", { source_key: key, action });
    assert.deepEqual([said.ok, said.parked, isBuildListed(key)], [true, { coverage: 0, aux: 0 }, true]);
    const now = action === "normal" ? null : "demote";
    assert.deepEqual([pref(), state(), metaOf(c, `${STOP_KEY}${key}`)], [now, "live", null]);
    for (let i = 0; i < 2; i++) { publishes(); assert.deepEqual([pref(), state()], [now, "live"], `${action}, publish ${i + 2}`); }
    // A mute after that is the analyst's again, and stays.
    await c.call("/v1/source-prefs", "APP", { source_key: key, action: "mute" });
    publishes();
    assert.equal(pref(), "mute");
  }
});
