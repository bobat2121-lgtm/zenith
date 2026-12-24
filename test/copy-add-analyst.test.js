// scripts/copy/add-analyst.mjs: a new analyst's copy from an empty folder to one that is graded and watched, a copy that is
// made and stays paused until it is started, and where a failed run goes on. Made-up copies against the stand-in for
// Wrangler, with made-up time; nothing here reaches a network.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { REPO, TEST_COPIES, freeMinute, jsonText, openCopy } from "../scripts/copy/common.mjs";
import { addAnalyst, main } from "../scripts/copy/add-analyst.mjs";
import { publish } from "../scripts/copy/publish.mjs";
import { deployFeed } from "../scripts/feed/deploy.mjs";
import { OPS_DB, deployOps } from "../scripts/ops/build.mjs";
import { COMMIT, besideCopies, buildStep, cloud, ioFor, repo } from "./helpers/copy-cloud.js";
import { dropTemp, editJson, opsIn, tempDir } from "./helpers/copies.js";

after(dropTemp);
const T0 = Date.parse("2026-12-20T00:00:00Z");
const FIXTURE = join(REPO, "test", "fixtures", "copies", "a00");

// An empty folder for a copy beside everything else, an analyst's under a name, which nothing may say. seen: how the checks were asked for. o.time moves with every sleep.
function place(copy = "a07", { faults, hold, lists = true } = {}) {
  const parent = tempDir(), ops = opsIn(parent), folder = TEST_COPIES.includes(copy) ? join(ops, copy) : join(parent, "TExample"), c = cloud({ faults }), beside = besideCopies(c, { hold });
  mkdirSync(folder);
  const o = { ...beside, c, parent, folder, copy, time: T0, seen: [], ask: async () => ({ passed: 1, failed: 0, results: [] }) };
  o.putLists = () => { for (const f of ["sources.json", "rubric"]) cpSync(join(FIXTURE, f), join(folder, f), { recursive: true }); };
  if (lists) o.putLists();
  o.options = { newsMonitor: o.newsMonitor, feedConfig: o.feedConfig, repo, now: () => o.time, build: (opened) => buildStep(opened)(),
    ask: async (opened) => { o.seen.push([opened.config.paused === true, opened.config.switches.GRADER_FIRE === "on"]); return o.ask(opened); }, watch: (ops, io) => deployOps(ops, io, { committed: () => COMMIT }) };
  o.io = (over = {}) => { const io = ioFor(c, { sleep: async (ms) => { o.time += ms; o.onSleep?.(); }, ...over }); o.lines = io.lines; return io; };
  o.go = async (stage = "create", over) => { c.calls.length = 0; const io = o.io(over);
    try { await addAnalyst({ copy, folder, stage }, io, o.options); } catch (e) { io.log(e.message); throw e; } finally { assert.doesNotMatch(io.lines.join("\n"), /TExample/i); }
    return o.lines; };
  o.config = () => openCopy({ copy, folder }, { needSources: false }).config;
  o.ops = () => c.dbs.get(OPS_DB).db;
  o.mode = () => o.ops().rows("SELECT mode FROM ops_targets WHERE target = ?", copy)[0]?.mode ?? null;
  o.alarm = (kind, open) => o.ops().exec(`INSERT INTO ops_alarms (target, kind, reader, open) VALUES ('${copy}', '${kind}', 'owner', ${open}) ON CONFLICT DO UPDATE SET open = ${open}`);
  o.grade = (at, model = "claude-made-up") => c.dbs.get(`zenith-${copy}-db`).db.exec(gradeSql(at, model));
  o.done = () => c.calls.map(({ cmd }) => cmd).filter((a) => a[0] === "deploy" || a.includes("--file") || (a[1] === "execute" && a[2] === OPS_DB && /^INSERT/.test(a.at(-1)))).map((a) => (a[0] === "deploy" ? "deploy" : a[2]));
  o.steps = () => readFileSync(join(folder, "steps.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)).map((l) => `${l.stage} ${l.step}`);
  return o;
}
let id = 0;
const gradeSql = (at, model) => `INSERT INTO items (id, nm_rowid, source_key, ticker, url, title, nm_first_seen, ingested_at) VALUES (${++id}, ${id}, 'src_1', 'TST', 'https://example.com/${id}', 't', '${at}', '${at}');
  INSERT INTO grades (item_id, rubric_version, model, score, band, why, graded_at) VALUES (${id}, 'r', '${model}', 50, 'reject', 'made up', '${at}');`;
const followed = (o) => o.feed.rows("SELECT source_key FROM subscriptions WHERE copy_id = ? AND status = 'active'", o.copy).length;

test("a new analyst: one command, in the one order, ends with a watched copy and what only the owner can do", async () => {
  const o = place();
  const said = await o.go();
  assert.deepEqual(o.steps(), ["prepare", "pool", "deploy", "feed", "check", "watch", "done"].map((s) => `create ${s}`));
  assert.deepEqual(o.done(), ["news-pool-db", "deploy", "zenith-feed-db", "deploy"], "one deploy of the copy, then zenith-ops's");
  const { worker, origin, tick_offset_min, paused } = o.config();
  assert.deepEqual([o.c.uploads, o.c.ops, tick_offset_min, paused, followed(o)], [1, 1, 1, undefined, 11]);
  assert.equal(o.mode(), null, "no row: dry");
  assert.ok(existsSync(join(o.folder, "packs", "20261220T000000Z", "from", "sources.json")));
  for (const l of [`      npx wrangler@4.169.1 secret put GRADER_FIRE_URL --name ${worker}`, `      npx wrangler@4.169.1 secret put GRADER_FIRE_TOKEN --name ${worker}`]) assert.ok(said.some((s) => s.trim() === l.trim()), l);
  assert.ok(said.some((l) => l.includes(`ZENITH_COPY=${worker}, ZENITH_API=${origin};`)) && said.some((l) => l.includes("--from=grading --apply")) && said.some((l) => l.includes(`code.mjs --copy=a07 --folder="a07's folder"`)));
  const secrets = JSON.parse(readFileSync(join(o.folder, "secrets.local.json"), "utf8"));
  for (const v of Object.values(secrets)) assert.ok(!said.join("\n").includes(v) && !readFileSync(join(o.folder, "steps.jsonl"), "utf8").includes(v));
  assert.deepEqual([(await o.go())[0], o.done()], ["a07: every step was done before", []], "again: nothing but the owner's list");
});

test("without --apply every step is named and nothing is made", async () => {
  const o = place();
  const said = await o.go("create", { apply: false });
  assert.deepEqual([said.length, said.at(-1), o.c.calls], [7, "nothing ran (--apply)", []]);
  for (const f of ["copy.json", "steps.jsonl", "out"]) assert.ok(!existsSync(join(o.folder, f)), f);
});

test("a run that stopped goes on after its last finished step, and from the pool on when the lists changed since", async () => {
  let broken = true;
  const o = place("a07", { lists: false, faults: { deploy: () => (broken ? { status: 1, stdout: "", stderr: "upload failed" } : null) } });
  await assert.rejects(o.go(), /prepared\. The folder has no sources\.json and rubric\/ yet: put them there, then run this again/);
  assert.ok(o.config().core_db_id && existsSync(join(o.folder, "secrets.local.json")), "the owner's part can begin");
  o.putLists();
  await assert.rejects(o.go(), /wrangler deploy failed: upload failed/);
  assert.equal(o.lines[0], "a07: goes on after prepare");
  broken = false;
  o.ask = async () => ({ passed: 0, failed: 1, results: [{ name: "feed", ok: false, why: "made up" }] });
  await assert.rejects(o.go(), /a07 runs, and a check fails/);
  assert.equal(o.lines[0], "a07: goes on after pool");
  assert.equal(o.time - T0, 25 * 60_000, "it waited for the first news");
  o.ask = async () => ({ passed: 1, failed: 0, results: [] });
  editJson(join(o.folder, "sources.json"), (l) => { l.rows.pop(); });
  await o.go();
  assert.equal(o.lines[0], "a07: goes on after prepare");
  assert.deepEqual([followed(o), o.steps().at(-1)], [10, "create done"]);
});

test("once its checks have passed, a changed list goes through publish only: an edit during them or before the last step is not taken", async () => {
  let broken = true;
  const o = place("a07", { faults: { deploy: (args, cwd) => (broken && /[\\/]zenith-ops[\\/]out/.test(cwd) ? { status: 1, stdout: "", stderr: "upload failed" } : null) } });
  o.ask = async () => { o.cut(); return { passed: 1, failed: 0, results: [] }; };
  o.cut = () => editJson(join(o.folder, "sources.json"), (l) => { l.rows = l.rows.filter((r) => r.entity !== "example_kites"); });
  await assert.rejects(o.go(), /upload failed/);
  assert.equal(JSON.parse(readFileSync(join(o.folder, "packs", "20261220T000000Z", "from", "sources.json"), "utf8")).rows.length, 11, "what was built");
  broken = false;
  await o.go();
  assert.deepEqual([o.lines[0], followed(o), o.steps().at(-1)], ["a07: goes on after check", 11, "create done"]);
  await assert.rejects(publish(openCopy({ copy: "a07", folder: o.folder }), o.io(), o.options), /2 changes nobody asked for: gone: other name Example Kites/);
});

test("--paused is refused once the pool collects for the copy", async () => {
  let broken = true;
  const o = place("a07", { faults: { deploy: () => (broken ? { status: 1, stdout: "", stderr: "upload failed" } : null) } });
  await assert.rejects(o.go(), /upload failed/);
  await assert.rejects(o.go("paused"), /the pool collects for a07 already, so it cannot be paused: go on without --paused/);
  assert.equal(o.config().paused, undefined);
  broken = false;
  await o.go();
  assert.equal(o.steps().at(-1), "create done");

  // Prepared only: it can still be paused. Its start has loaded the pool: it no longer can.
  const b = place("a07", { lists: false });
  await assert.rejects(b.go(), /prepared/);
  b.putLists();
  await b.go("paused");
  b.c.handlers.wasExecute = b.c.handlers["d1 execute"];
  b.c.handlers["d1 execute"] = (args, cwd) => (args[2] === "zenith-feed-db" ? { status: 1, stdout: "", stderr: "" } : b.c.handlers.wasExecute(args, cwd));
  await assert.rejects(b.go("live"), /the feed did not take the list/);
  await assert.rejects(b.go("paused"), /the pool collects for a07 already, so it cannot be paused: go on with --from=live/);
});

test("paused: the copy runs, the pool and the feed know nothing of it, its alarms are off and it takes changed lists; --from=live starts it", async () => {
  const o = place();
  const said = await o.go("paused");
  const nothing = () => [o.pool.rows("SELECT * FROM pool_sources").length, o.feed.rows("SELECT * FROM feed_copies").length, o.feed.rows("SELECT * FROM subscriptions").length];
  assert.deepEqual([nothing(), o.mode(), o.config().paused, o.config().switches.GRADER_FIRE], [[0, 0, 0], "off", true, undefined]);
  assert.equal(o.c.versions[0].vars.GRADER_FIRE, "off");
  assert.deepEqual([o.done(), o.seen], [["deploy", "deploy", OPS_DB], [[true, false]]]);
  assert.match(said.at(-2), /^Paused: nothing is collected for it, nothing is graded, no alarm is told, and no sign-in code can be made/);
  assert.match(said.at(-1), /--from=live --apply$/);
  await assert.rejects(o.go(), /a07 is paused: --paused goes on making it, --from=live starts it/);
  await assert.rejects(o.go("grading"), /a07 is paused: start it first, with --from=live/);
  assert.equal((await o.go("paused"))[0], "a07: every step was done before");

  // Its analyst's list changes before the start: a publish first, or the start stops.
  editJson(join(o.folder, "sources.json"), (l) => { l.rows = l.rows.filter((r) => r.entity !== "example_kites"); });
  await assert.rejects(o.go("live"), /2 changes in the lists are not in the running copy, first: gone: other name Example Kites\. Run publish\.mjs first/);
  const opened = openCopy({ copy: "a07", folder: o.folder });
  o.time += 60_000;
  await publish(opened, o.io(), { drop: ["example_kites"], repo, build: buildStep(opened), newsMonitor: o.newsMonitor, ask: o.options.ask, now: o.options.now });
  assert.deepEqual([nothing(), o.config().paused], [[0, 0, 0], true]);

  o.time += 30 * 86_400_000;
  const versions = o.c.versions.length;
  await o.go("live");
  assert.deepEqual(o.done(), ["news-pool-db", "zenith-feed-db", OPS_DB]);
  assert.deepEqual([o.c.versions.length, o.config().paused, o.mode(), followed(o)], [versions, undefined, "dry", 10]);
  assert.ok(!("paused" in JSON.parse(readFileSync(join(o.folder, "copy.json"), "utf8"))));
  assert.deepEqual(o.seen.at(-1), [false, false], "its checks are a running copy's from here on");
  const since = o.feed.rows("SELECT DISTINCT subscribed_at AS at FROM subscriptions").map((r) => r.at);
  assert.deepEqual(since, ["2027-01-19T00:01:00.000Z"], "the start counts, not the day it was made");
  await assert.rejects(place("a08").go("live"), /a08 is not paused, so there is nothing to start/);

  // Started, it is made: the plain command does nothing in it, whatever became of its lists.
  editJson(join(o.folder, "sources.json"), (l) => { l.rows.pop(); });
  const files = () => [readFileSync(join(o.folder, "steps.jsonl"), "utf8"), readFileSync(join(o.folder, "deploys.jsonl"), "utf8"), readdirSync(join(o.folder, "packs")).length];
  const was = files(), again = await o.go();
  assert.deepEqual([again[0], o.c.calls, followed(o), files()], ["a07: every step was done before", [], 10, was]);
  assert.ok(again.some((l) => l.includes("--from=grading --apply")));
  await assert.rejects(publish(openCopy({ copy: "a07", folder: o.folder }), o.io(), o.options), /nobody asked for: gone: /);
});

test("paused: a start that fails half way goes on", async () => {
  const o = place();
  await o.go("paused");
  o.ask = async () => ({ passed: 0, failed: 1, results: [{ name: "feed", ok: false, why: "made up" }] });
  await assert.rejects(o.go("live"), /a check fails/);
  assert.deepEqual([o.config().paused, o.mode()], [undefined, "off"]);
  await assert.rejects(o.go(), /a07 was made paused and its start is not finished: go on with --from=live/);
  o.ask = async () => ({ passed: 1, failed: 0, results: [] });
  await o.go("live");
  assert.deepEqual([o.lines[0], o.mode(), o.steps().at(-1)], ["a07: goes on after open", "dry", "live done"]);
});

test("paused: a start that goes on never turns alarms down that are on by then", async () => {
  const o = place();
  await o.go("paused");
  o.ask = async () => ({ passed: 0, failed: 1, results: [{ name: "feed", ok: false, why: "made up" }] });
  await assert.rejects(o.go("live"), /a check fails/);
  o.ops().exec("UPDATE ops_targets SET mode = 'on'");
  o.ask = async () => ({ passed: 1, failed: 0, results: [] });
  await o.go("live");
  assert.deepEqual([o.mode(), o.steps().at(-1)], ["on", "live done"]);
  assert.ok(!o.lines.some((l) => l.startsWith("alarms about")));
});

test("paused: a start that fails at its checks goes on after its lists were put right", async () => {
  const o = place();
  await o.go("paused");
  o.ask = async () => ({ passed: 0, failed: 1, results: [{ name: "feed", ok: false, why: "made up" }] });
  await assert.rejects(o.go("live"), /a check fails/);
  const since = () => o.feed.rows("SELECT DISTINCT subscribed_at AS at FROM subscriptions").map((r) => r.at), first = since();
  o.ask = async () => ({ passed: 1, failed: 0, results: [] });
  editJson(join(o.folder, "sources.json"), (l) => { l.rows = l.rows.filter((r) => r.entity !== "example_kites"); });
  await assert.rejects(o.go("live"), /2 changes in the lists are not in the running copy, .*Run publish\.mjs first/);
  await publish(openCopy({ copy: "a07", folder: o.folder }), o.io(), { ...o.options, build: buildStep(openCopy({ copy: "a07", folder: o.folder })), drop: ["example_kites"] });
  assert.equal(o.mode(), "off");
  o.time += 60_000;
  await o.go("live");
  assert.deepEqual([o.lines[0], o.mode(), followed(o), o.steps().at(-1)], ["1 of 5  pool: the lists into the source pool", "dry", 10, "live done"]);
  assert.deepEqual([since(), JSON.parse(readFileSync(join(o.folder, "out", "subscriptions.json"), "utf8"))[0].subscribed_at], [first, first[0]], "the start stays the first one");
});

test("from grading: a graded item, early starts with both secrets, then ten clean minutes turn the alarms on", async () => {
  const o = place();
  await assert.rejects(o.go("grading"), /a07 is not finished: run this without --from first/);
  await o.go();
  await assert.rejects(o.go("grading"), /nothing is graded yet: press Run now on grader-a07/);
  o.grade("2026-12-19T23:50:00Z", "isolation-check");
  await assert.rejects(o.go("grading"), /nothing is graded yet/, "what the live isolation check writes is no run");
  o.grade("2026-12-19T20:00:00Z");
  await assert.rejects(o.go("grading"), /nothing was graded in the last two hours \(last: 2026-12-19T20:00:00Z\)/);
  o.grade("2026-12-19T23:50:00Z");
  o.c.secrets.GRADER_FIRE_URL = "x";
  await assert.rejects(o.go("grading"), /GRADER_FIRE_TOKEN is not set yet/);
  assert.ok(o.lines.includes(`  npx wrangler@4.169.1 secret put GRADER_FIRE_TOKEN --name ${o.config().worker}`) && !o.lines.some((l) => /put GRADER_FIRE_URL/.test(l)));
  assert.equal(o.config().switches.GRADER_FIRE, undefined);

  o.c.secrets.GRADER_FIRE_TOKEN = "x";
  let sleeps = 0;
  const from = o.time;
  o.alarm("feed_stale", 1);
  o.onSleep = () => { if (++sleeps === 2) o.alarm("feed_stale", 0); };
  await o.go("grading");
  assert.equal(o.lines[0], "a07: goes on after graded");
  assert.deepEqual([o.config().switches.GRADER_FIRE, o.c.versions.at(-1).vars.GRADER_FIRE, o.seen.at(-1)], ["on", "on", [false, true]]);
  assert.ok(o.lines.includes("changed  setting GRADER_FIRE: none -> on") && o.lines.includes("waiting, wrong now: feed_stale"));
  assert.deepEqual([o.mode(), (o.time - from) / 60_000], ["on", 20], "five and ten minutes of trouble, then three clean looks");
  assert.equal(o.lines.at(-1), "a07 is graded and watched");
});

test("a test copy: no early starts, its alarms go off between two tests and on again after a graded run; a99 stays quiet", async () => {
  const o = place("a00");
  await o.go();
  assert.deepEqual(o.lines.filter((l) => /secret put/.test(l)).map((l) => / put (\S+)/.exec(l)[1]), ["EARNINGS_FIRE_URL", "EARNINGS_FIRE_TOKEN"], "its cards are started, its grader is not");
  o.grade("2026-12-19T23:50:00Z");
  o.alarm("no_answer", 0);
  const versions = o.c.versions.length;
  await o.go("grading");
  assert.deepEqual([o.mode(), o.c.versions.length], ["on", versions]);
  const io = o.io();
  await addAnalyst({ copy: "a00", folder: o.folder, alarms: "off" }, io, o.options);
  assert.deepEqual([o.mode(), io.lines], ["off", ["alarms about a00: off"]]);
  o.time += 86_400_000;
  await assert.rejects(o.go("grading"), /nothing was graded in the last two hours/, "the next test starts from the first step");
  o.grade(new Date(o.time).toISOString());
  o.ops().exec("DELETE FROM ops_alarms");
  o.onSleep = () => { if (o.mode() === "dry") o.alarm("no_answer", 0); };
  await o.go("grading");
  assert.ok(o.lines.includes("waiting for zenith-ops's first check"));
  assert.equal(o.mode(), "on");
  o.ops().exec("DELETE FROM ops_alarms; DELETE FROM ops_targets");
  o.onSleep = null;
  await assert.rejects(o.go("grading"), /no ten clean minutes in the last hour/);
  assert.equal(o.mode(), null);

  const b = place("a99");
  assert.match((await b.go()).at(-1), /^a99 has no grader/);
  await assert.rejects(b.go("grading"), /a99 has no grader/);
});

// What the running Worker writes when it starts a session for a card, and when a session takes one.
const fire = (o, at, outcome = "sent", gen = 1) => o.c.dbs.get(`zenith-${o.copy}-db`).db.exec(`INSERT INTO earnings_fires (event_id, stage, gen, attempt, reason, at, outcome) VALUES (1, 'full', ${gen}, 1, 'release', '${at}', '${outcome}')`);
const take = (o, at, actor = "earnings") => o.c.dbs.get(`zenith-${o.copy}-db`).db.exec(`INSERT INTO earnings_claims (event_id, stage, claim_id, actor, at, lease_until, text_ids_json) VALUES (1, 'full', '${randomUUID()}', '${actor}', '${at}', '${at}', '[]')`);
const iso = (o, min = 0) => new Date(o.time + min * 60_000).toISOString();

test("from earnings: the watch list, looking for results, both start secrets, cards, and a first start that this copy answered", async () => {
  const o = place();
  await assert.rejects(o.go("earnings"), /a07 is not finished: run this without --from first/);
  const made = await o.go(), { worker, origin } = o.config();
  for (const l of [`  1. an environment earnings-a07: ZENITH_COPY=${worker}, ZENITH_API=${origin}; network Limited to that address; its network secret is EARNINGS_TOKEN from secrets.local.json`,
    `    npx wrangler@4.169.1 secret put EARNINGS_FIRE_URL --name ${worker}`, `    npx wrangler@4.169.1 secret put EARNINGS_FIRE_TOKEN --name ${worker}`]) assert.ok(made.includes(l), l);
  assert.ok(made.some((l) => l.endsWith("--from=earnings --apply")));
  assert.equal(o.c.versions.at(-1).vars.EARNINGS, "off", "nothing of it runs until it is asked for");

  o.c.secrets.EARNINGS_FIRE_URL = "x";
  o.time += 60_000;
  await assert.rejects(o.go("earnings"), /EARNINGS_FIRE_TOKEN is not set yet: the owner runs the lines above/);
  assert.ok(o.lines.some((l) => l.startsWith("  2. a routine earnings-a07 on it, twice a day")) && !o.lines.some((l) => /put EARNINGS_FIRE_URL/.test(l)));
  assert.deepEqual([o.c.versions.at(-1).vars.EARNINGS, o.c.versions.length, o.steps().slice(-2)], ["detect", 2, ["earnings companies", "earnings detect"]]);
  const watched = () => o.c.dbs.get("zenith-a07-db").db.rows("SELECT subject FROM earnings_watch WHERE enabled = 1 ORDER BY id").map((r) => r.subject);
  assert.deepEqual(watched(), ["TST", "TSX", "digit_robotics", "example_port"]);

  o.c.secrets.EARNINGS_FIRE_TOKEN = "x";
  await assert.rejects(o.go("earnings"), /cards are on, and no start was sent yet: one goes out when a company of the list has reported/);
  assert.deepEqual([o.lines[0], o.c.versions.at(-1).vars.EARNINGS, o.config().switches.EARNINGS], ["a07: goes on after detect", "summarize", "summarize"]);
  fire(o, iso(o), "auth");
  await assert.rejects(o.go("earnings"), /no start went through \(auth\): set EARNINGS_FIRE_URL and EARNINGS_FIRE_TOKEN again/);
  // A start that another routine got: nobody here takes the card, and a card taken by hand is no answer.
  const sent = iso(o);
  fire(o, sent, "sent", 2); take(o, iso(o, 1), "admin");
  await assert.rejects(o.go("earnings"), new RegExp(`a start was sent at ${sent} and no session took a card of a07\\. Look at the routine earnings-a07: .*another routine's address`));
  o.onSleep = () => { o.onSleep = null; take(o, iso(o)); };
  const versions = o.c.versions.length;
  await o.go("earnings");
  assert.deepEqual([o.lines[0], o.c.versions.length, o.steps().at(-1)], ["a07: goes on after summarize", versions, "earnings done"]);
  assert.match(o.lines.at(-1), /^a07 writes earnings cards\. To stop it: EARNINGS "off" under switches in copy\.json, then publish\.mjs$/);
  assert.equal((await o.go("earnings"))[0], "a07: every step was done before");

  // Switched off, it is gone through again, and a run that is half way goes on.
  editJson(join(o.folder, "copy.json"), (j) => { j.switches.EARNINGS = "off"; });
  delete o.c.secrets.EARNINGS_FIRE_URL;
  await assert.rejects(o.go("earnings"), /EARNINGS_FIRE_URL is not set yet/);
  assert.equal(o.lines[0], "1 of 5  companies: the companies whose results are watched");
  o.c.secrets.EARNINGS_FIRE_URL = "x";
  await assert.rejects(o.go("earnings"), /no start was sent yet/, "the starts of last time do not count");
  assert.equal(o.lines[0], "a07: goes on after detect");
});

test("from earnings: switched off while the first start was still awaited, the same command begins again; one that fails after that goes on where it was", async () => {
  const o = place();
  await o.go();
  Object.assign(o.c.secrets, { EARNINGS_FIRE_URL: "x", EARNINGS_FIRE_TOKEN: "x" });
  await assert.rejects(o.go("earnings"), /no start was sent yet/);
  const live = () => o.c.versions.at(-1).vars.EARNINGS;
  assert.equal(live(), "summarize");
  editJson(join(o.folder, "copy.json"), (j) => { j.switches.EARNINGS = "off"; });
  const opened = openCopy({ copy: o.copy, folder: o.folder });
  await publish(opened, o.io(), { ...o.options, build: () => o.options.build(opened) });
  assert.equal(live(), "off");

  // The checks of the publish that sets detect fail; EARNINGS is on in copy.json by then.
  const ask = o.ask;
  o.ask = async () => ({ passed: 0, failed: 1, results: [{ ok: false, name: "made up", note: "" }] });
  await assert.rejects(o.go("earnings"), /a check fails/);
  assert.equal(o.lines[0], "1 of 5  companies: the companies whose results are watched");
  o.ask = ask;
  await assert.rejects(o.go("earnings"), /no start was sent yet/);
  assert.equal(o.lines[0], "a07: goes on after companies");
  assert.deepEqual([live(), o.config().switches.EARNINGS], ["summarize", "summarize"]);
});

test("from earnings: a99 has no routine, so nothing is asked of the owner; a paused copy is started first", async () => {
  const o = place("a99");
  assert.ok((await o.go()).some((l) => l.endsWith("--from=earnings --apply")) && !o.lines.some((l) => /secret put/.test(l)));
  await o.go("earnings");
  assert.deepEqual([o.c.versions.at(-1).vars.EARNINGS, o.steps().at(-1)], ["summarize", "earnings done"]);
  assert.equal(o.lines.filter((l) => l === "a99 has no earnings routine: nothing is started for it").length, 2);
  const b = place();
  await b.go("paused");
  await assert.rejects(b.go("earnings"), /a07 is paused: start it first, with --from=live/);
});

test("an analyst's copy waits while the feed serves the test copies only; a new folder takes a free tick minute", async () => {
  const o = place("a07", { hold: true });
  await assert.rejects(o.go(), /the feed serves the test copies only at the moment/);
  assert.deepEqual(o.steps(), ["create prepare"]);
  const beside = (copy, tick) => { mkdirSync(join(o.parent, copy)); writeFileSync(join(o.parent, copy, "copy.json"), jsonText({ copy, tick_offset_min: tick })); };
  const next = join(o.parent, "a50");
  mkdirSync(next);
  assert.equal(freeMinute({ copy: "a50", folder: next }), 2);
  assert.throws(() => freeMinute({ copy: "a07", folder: next }), /two folders are a07's/, "before anything is written there");
  beside("a10", 2); beside("a11", 4);
  assert.equal(freeMinute({ copy: "a50", folder: next }), 3);
  beside("a12", 3);
  assert.equal(freeMinute({ copy: "a50", folder: next }), 1, "all taken: the fewest");
  beside("a13", 1);
  assert.equal(freeMinute({ copy: "a50", folder: next }), 2);
});

test("a changed feed: what the feed's own deploy sets is what both commands ask; a test copy runs meanwhile, an analyst's waits for the second deploy", async () => {
  const source = { commit: () => COMMIT, changedSince: () => false }, wait = /test copies only at the moment: finish its check first \(scripts\/feed\/deploy\.mjs without --test-copies-only\)/;
  const t = place("a00");
  deployFeed(t.io(), { testCopiesOnly: true, source });
  await t.go();
  assert.equal(followed(t), 11);

  const o = place("a07");
  deployFeed(o.io(), { testCopiesOnly: true, source });
  await assert.rejects(o.go(), wait);
  deployFeed(o.io(), { source });
  await o.go();
  assert.deepEqual([followed(o), o.c.uploads], [11, 1]);
  deployFeed(o.io(), { testCopiesOnly: true, source });
  await assert.rejects(publish(openCopy({ copy: "a07", folder: o.folder }), o.io(), o.options), wait);
  assert.deepEqual([o.c.uploads, o.c.feeds], [1, 3]);
});

test("the command's words", async () => {
  const o = place(), io = { log() {}, run: () => assert.fail("ran") }, args = ["--copy=a07", `--folder=${o.folder}`];
  for (const [more, re] of [[["--from=start"], /--from is live, grading or earnings/], [["--alarms=on"], /--from=grading turns them on/], [["--paused", "--from=live"], /one each/], [["--alarms=off"], /not made yet/]]) await assert.rejects(main([...args, ...more], io), re);
  assert.equal(await main(args, io), 0);
});
