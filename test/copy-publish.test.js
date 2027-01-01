// scripts/copy/publish.mjs and pool.mjs: an analyst's changed lists go live in their own copy only, and nothing goes away
// or comes in that nobody named. Made-up copies against the stand-in for Wrangler; nothing here reaches a network.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { openCopy, parseArgs } from "../scripts/copy/common.mjs";
import { create } from "../scripts/copy/create.mjs";
import { crowdedLines } from "../scripts/copy/pool.mjs";
import { compareSets, lastPack, main, publish, savePack, setOf, wordsOf } from "../scripts/copy/publish.mjs";
import { sourceKey } from "../scripts/copy/source-key.mjs";
import { bare, besideCopies, buildStep, cloud, ioFor, repo } from "./helpers/copy-cloud.js";
import { copyFolder, dropTemp, editJson, tempDir } from "./helpers/copies.js";
import { LIST_READERS_REPO, realPoolSql } from "./stubs/pool.js";

after(dropTemp);
const passes = async () => ({ passed: 1, failed: 0, results: [{ name: "health", ok: true }] });
const lines = (file) => readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l));

// Both test copies running beside one feed and one pool, with their first good set.
async function running({ copies = ["a00"], hold, ...more } = {}) {
  const parent = tempDir(), c = cloud(), beside = besideCopies(c, { hold, ...more }), out = { c, ...beside };
  for (const [i, copy] of copies.entries()) {
    const folder = bare(copy, { parent, edit: (d) => editJson(join(d, "copy.json"), (j) => { j.tick_offset_min = i + 1; }) });
    const opened = openCopy({ copy, folder });
    await create(opened, ioFor(c), { repo, build: buildStep(opened) });
    savePack(opened, Date.parse("2026-12-01T00:00:00Z"));
    out[copy] = folder;
  }
  c.calls.length = 0;
  // A publish as the command makes it. -> its lines
  out.go = async (words = [], { copy = "a00", apply = true, ask = passes, wanted, now = () => Date.parse("2026-12-20T00:00:00Z") } = {}) => {
    const opened = openCopy({ copy, folder: out[copy] }), io = ioFor(c, { apply }), args = parseArgs(words, { values: ["add", "drop"] });
    out.lines = io.lines;
    const code = await publish(opened, io, { add: wordsOf(args.add), drop: wordsOf(args.drop), repo, build: buildStep(opened), newsMonitor: out.newsMonitor, feedConfig: out.feedConfig, ask, now });
    assert.equal(code, 0);
    return io.lines;
  };
  out.rows = (fn, copy = "a00") => editJson(join(out[copy], "sources.json"), (l) => { l.rows = fn(l.rows) ?? l.rows; });
  out.steps = () => c.calls.map(({ cmd }) => cmd).filter((a) => a[0] === "deploy" || (a[1] === "execute" && a.includes("--file"))).map((a) => (a[0] === "deploy" ? "deploy" : a[2]));
  out.followed = (copy = "a00") => out.feed.rows(`SELECT source_key AS k, status AS s FROM subscriptions WHERE copy_id = '${copy}'`).filter((r) => r.s === "active").map((r) => r.k).sort();
  return out;
}
const KITES = { name: "Example Sleds", entity: "example_sleds", ticker: null, list: "aux", status: "private", lane: "aux_private", adapter: "rss", endpoint: "https://sleds.example.com/feed", config: {}, affects: ["TST"], role: "rival", terms: null };

test("the comparison: a name that went missing and one nobody asked for stop a publish before anything runs", async () => {
  const r = await running();
  r.rows((rows) => rows.filter((x) => x.entity !== "example_kites").concat(KITES));
  await assert.rejects(r.go(), (e) => {
    for (const re of [/^4 changes nobody asked for: /, /gone: other name Example Kites/, /gone: source of Example Kites: https:\/\/kites\.example\.com\/feed/, /new: other name Example Sleds/, /Name each with --add or --drop/]) assert.match(e.message, re);
    return true;
  });
  await assert.rejects(r.go(["--drop=example_kites"]), /^Error: 2 changes nobody asked for: new: other name Example Sleds/);
  await assert.rejects(r.go(["--add=example_sleds"]), /^Error: 2 changes nobody asked for: gone: other name Example Kites/);
  assert.deepEqual([r.c.calls, existsSync(join(r.a00, "publishes.jsonl"))], [[], false]);
  assert.ok(r.lines.includes("gone     other name Example Kites") && r.lines.includes("new      source of Example Sleds: https://sleds.example.com/feed"), "every change is listed");

  // Named, but without --apply: still nothing.
  const shown = await r.go(["--drop=example_kites", "--add=Example Sleds,example_nobody"], { apply: false });
  assert.ok(shown.includes("note: --add=example_nobody fits nothing that changed"));
  assert.match(shown.at(-1), /^nothing ran \(--apply\)/);
  assert.deepEqual(r.c.calls, []);
});

test("the comparison: a covered company by its ticker takes its sources, sheet and names along; texts and settings are shown and never stop", () => {
  const was = setOf(copyFolder("a00")), folder = copyFolder("a00", { edit: (d) => {
    editJson(join(d, "sources.json"), (l) => { l.rows = l.rows.filter((x) => x.ticker !== "TSX").map((x) => ({ ...x, affects: x.affects.filter((t) => t !== "TSX") })); l.rows[0].insider_buys = 1; l.rows[4].terms = ["Testco"]; });
    rmSync(join(d, "rubric", "companies", "TSX.md"));
    writeFileSync(join(d, "rubric", "companies", "TST.md"), "another text\n");
    editJson(join(d, "rubric", "key-accounts.json"), (k) => { delete k.TSX; delete k.company_names.TSX; k.TST.pop(); });
    editJson(join(d, "rubric", "own-names.json"), (n) => { delete n.names.TSX; });
    editJson(join(d, "copy.json"), (j) => { j.switches.OWNER_GRADES = "on"; });
  }, sources: false });
  const now = setOf(folder);
  const diff = compareSets(was, now, { drop: wordsOf("tsx, Harbor Robot Program,nobody") });
  assert.deepEqual([diff.added, diff.unasked, diff.idle], [[], [], ["--drop=nobody"]]);
  assert.deepEqual(diff.dropped.map((i) => i.text).sort(), ["company name of TSX: Samplex", "covered company TSX (Samplex Systems, Inc.)", "key account of TST: Harbor Robot Program", "own name of TSX: Samplex", "sheet of TSX",
    "source of Samplex Systems, Inc.: https://samplex.example.org/wp-json/wp/v2/posts"]);
  for (const c of ["setting OWNER_GRADES: none -> on", "sheet TST", "file key-accounts.json", "source of Testco Holdings, Inc.: SEC filings: insider_buys 0 -> 1", "source of Example Port Authority: https://port.example.com/news: terms none -> Testco"]) assert.ok(diff.changed.includes(c), `${c}\n${diff.changed.join("\n")}`);
  assert.equal(compareSets(was, now).unasked.length, 6, "unnamed, each of them stops");
  assert.deepEqual(compareSets(was, was), { added: [], dropped: [], changed: [], unasked: [], idle: [] });
});

test("publish: an addition is in the pool, then built and deployed, then in the feed; the other copy stays exactly as it was", async () => {
  const r = await running({ copies: ["a00", "a99"] });
  const other = () => JSON.stringify([r.c.lives[openCopy({ copy: "a99", folder: r.a99 }).config.worker], readdirSync(r.a99).sort(), readFileSync(join(r.a99, "deploys.jsonl"), "utf8"), r.feed.rows("SELECT * FROM subscriptions WHERE copy_id = 'a99'")]);
  await r.go([], { copy: "a99" });
  const was = other(), before = r.c.lives[openCopy({ copy: "a00", folder: r.a00 }).config.worker];
  r.c.calls.length = 0;
  r.rows((rows) => [...rows, KITES]);
  const said = await r.go(["--add=example_sleds"]);
  assert.deepEqual(r.steps(), ["news-pool-db", "deploy", "zenith-feed-db"]);
  assert.equal(other(), was, "a99: version, files and subscriptions");
  // Its id as a word of its own: a hash in a file's name, or a temporary folder's, can hold the same three characters.
  const names = (text) => /(?<![0-9A-Za-z])a99(?![0-9A-Za-z])/.test(text);
  assert.deepEqual(["zenith-a99-db", "x/a99/y", "copy_id = 'a99'", "x-4fa99c.sql", "zenith-repo-Xa99b1"].map(names), [true, true, true, false, false]);
  for (const { cmd } of r.c.calls) assert.ok(!names(cmd.join(" ")), cmd.join(" "));
  const key = sourceKey(KITES);
  assert.ok(r.followed().includes(key) && r.pool.rows("SELECT key FROM pool_sources").some((x) => x.key === key));
  assert.equal(r.followed().length, 12);
  assert.ok(said.includes("crowded  news.example.net: 1 source read every 8 minutes instead of 5 minutes"), said.join("\n"));
  assert.equal(said.at(-1), "a00: published. 2 new, 0 gone, 0 changed");
  const [line] = lines(join(r.a00, "publishes.jsonl"));
  const live = lines(join(r.a00, "deploys.jsonl")).at(-1);
  assert.deepEqual([line.before, line.version, line.added, line.dropped, line.pack], [before, live.after, ["other name Example Sleds", "source of Example Sleds: https://sleds.example.com/feed"], [], "20261220T000000Z"]);

  // The good set: eleven files, and the lists they came from; the one before stays.
  assert.equal(lastPack(r.a00), join(r.a00, "packs", line.pack));
  assert.deepEqual(readdirSync(join(r.a00, "packs")), ["20261201T000000Z", "20261220T000000Z"]);
  assert.deepEqual(readdirSync(lastPack(r.a00)).sort(), ["aux-sources.json", "calendar.generated.js", "copy-id.generated.js", "covered.json", "from", "grader-priority.json", "no-open.generated.js", "relations.generated.js", "rubric.generated.js", "segments.json", "site-sources.json", "source-places.json"]);
  assert.deepEqual(readFileSync(join(lastPack(r.a00), "from", "sources.json"), "utf8"), readFileSync(join(r.a00, "sources.json"), "utf8"));
  assert.ok((await r.go([], { apply: false })).includes("nothing differs from the last good set"));
});

test("publish: a source the copy had added and its reader had stopped is muted there before the feed gets the list that holds it", async () => {
  const r = await running(), core = r.c.dbs.get("zenith-a00-db").db, key = sourceKey(KITES);
  core.db.prepare("INSERT INTO added_sources (source_key, name, adapter, lane, entity, status_label, state, added_at) VALUES (?, 'Example Sleds', 'rss', 'aux_public', 'example_sleds', 'private', 'stopped', 't')").run(key);
  r.rows((rows) => rows.concat(KITES));
  const at = [], run = r.c.handlers["d1 execute"];
  r.c.handlers["d1 execute"] = (args, cwd) => { if (args[2] === "zenith-feed-db" && args.includes("--file")) at.push(core.rows("SELECT source_key FROM source_prefs WHERE action = 'mute'").map((x) => x.source_key)); return run(args, cwd); };
  await r.go(["--add=example_sleds"]);
  assert.deepEqual(at, [[key]]);
});

test("publish: a covered company's page that was undone is live in the copy only once the feed has it back", async () => {
  const r = await running(), core = r.c.dbs.get("zenith-a00-db").db;
  let page;
  r.rows((rows) => { page = { ...rows.find((x) => x.list === "covered" && x.adapter !== "edgar"), endpoint: "https://more.example.com/feed", adapter: "rss", config: {} }; return rows.concat(page); });
  const key = sourceKey(page), state = () => core.rows("SELECT state FROM added_sources")[0].state;
  core.db.prepare("INSERT INTO added_sources (source_key, name, adapter, lane, entity, status_label, state, added_at) VALUES (?, 'Testco', 'rss', 'aux_fast', 'tst', 'public', 'stopped', 't')").run(key);
  const at = [], run = r.c.handlers["d1 execute"];
  r.c.handlers["d1 execute"] = (args, cwd) => { const out = run(args, cwd); if (args[2] === "zenith-feed-db" && args.includes("--file")) at.push([state(), r.followed().includes(key)]); return out; };
  await r.go([`--add=${page.ticker}`]);
  assert.deepEqual([at, state()], [[["stopped", true]], "live"]);
});

test("publish: a source that only goes away leaves the feed before the build; one that comes back is active again", async () => {
  const r = await running();
  await r.go();
  const all = r.followed();
  assert.equal(all.length, 11);
  r.c.calls.length = 0;
  let row;
  r.rows((rows) => { row = rows.find((x) => x.entity === "example_kites"); return rows.filter((x) => x !== row); });
  const faulty = r.c.handlers.deploy;
  r.c.handlers.deploy = (...a) => { r.atDeploy = r.followed().length; return faulty(...a); };
  await r.go(["--drop=example_kites"], { now: () => Date.parse("2026-12-21T00:00:00Z") });
  assert.deepEqual(r.steps(), ["zenith-feed-db", "deploy", "zenith-feed-db"], "the pool has nothing to do");
  assert.deepEqual([r.atDeploy, r.followed().length], [10, 10]);
  r.rows((rows) => [...rows, row]);
  await r.go(["--add=example_kites"], { now: () => Date.parse("2026-12-22T00:00:00Z") });
  assert.deepEqual(r.followed(), all);
});

test("publish: a source the pool refuses stops before the build, and one on a closed website moves to cannot-read.md", async () => {
  const r = await running();
  const held = { ...KITES, entity: "example_held", name: "Example Held", endpoint: "https://held.example.com/feed" }, closed = { ...KITES, entity: "example_closed", name: "Example Closed", endpoint: "https://closed.example.com/feed" };
  r.rows((rows) => [...rows, held, closed]);
  await assert.rejects(r.go(["--add=example_held,example_closed"]), /the pool refused 2 of 13 sources, so nothing was loaded or built\. 1 on closed websites moved from sources\.json to cannot-read\.md\. Put the others right in sources\.json, then run this again/);
  assert.ok(r.lines.includes("refused  Example Held, https://held.example.com/feed: held (made up)"));
  assert.deepEqual(r.steps(), []);
  assert.match(readFileSync(join(r.a00, "cannot-read.md"), "utf8"), /^# Sources that cannot be read\n\n- Example Closed: https:\/\/closed\.example\.com\/feed, a website/);
  r.rows((rows) => { assert.equal(rows.length, 12, "the closed one is out, the held one stays"); });
  r.pool.exec(`INSERT INTO pool_sources (key) VALUES ('${sourceKey(held)}')`);
  assert.ok((await r.go(["--add=example_held"])).includes("held     Example Held, https://held.example.com/feed: in the pool already, and not read while it is held"), "once the pool has it, the list goes through");
  assert.deepEqual(crowdedLines([{ website: "w.example.com", slower: [{ key: "a", from: 5, to: 130 }, { key: "b", from: 5, to: 130 }, { key: "c", from: 60, to: 90 }, { key: "z", from: 1, to: 2 }] }, { website: "x.example.com", slower: [{ key: "z", from: 1, to: 2 }] }], ["a", "b", "c"]),
    ["crowded  w.example.com: 2 sources read every 2.2 hours instead of 5 minutes, 1 source read every 90 minutes instead of 60 minutes"]);
});

test("publish: checks that keep failing leave the last good set as it is; without any set there is nothing to compare with", async () => {
  const r = await running();
  r.rows((rows) => [...rows, KITES]);
  const fails = async () => ({ passed: 1, failed: 1, results: [{ name: "feed", ok: false, why: "made up" }] });
  let slept = 0;
  const opened = openCopy({ copy: "a00", folder: r.a00 });
  const io = ioFor(r.c, { sleep: async () => { slept++; } });
  await assert.rejects(publish(opened, io, { add: ["example_sleds"], repo, build: buildStep(opened), newsMonitor: r.newsMonitor, feedConfig: r.feedConfig, ask: fails }), /a00 runs the new version, and a check fails\. Run this again, or go back: rollback\.mjs --copy=a00/);
  assert.equal(slept, 8);
  assert.ok(io.lines.includes("waiting up to 8 minutes for: feed") && io.lines.includes("FAIL  feed: made up"));
  assert.deepEqual([readdirSync(join(r.a00, "packs")).length, existsSync(join(r.a00, "publishes.jsonl"))], [1, false]);
  await r.go(["--add=example_sleds"]); // the same words again
  assert.equal(lines(join(r.a00, "publishes.jsonl"))[0].added.length, 2);
  rmSync(join(r.a00, "packs"), { recursive: true });
  await assert.rejects(r.go(), /no good set to compare with yet: add-analyst\.mjs keeps the first one/);
});

test("publish: the good set is what was built: an edit during the checks is the next publish's, and one before the build stops this one", async () => {
  const r = await running();
  r.rows((rows) => [...rows, KITES]);
  const cut = () => { r.rows((rows) => rows.filter((x) => x.entity !== "example_kites")); writeFileSync(join(r.a00, "rubric", "companies", "TST.md"), `${readFileSync(join(r.a00, "rubric", "companies", "TST.md"), "utf8")}- One more line.\n`); };
  await r.go(["--add=example_sleds"], { ask: async () => { cut(); return passes(); } });
  assert.equal(JSON.parse(readFileSync(join(lastPack(r.a00), "from", "sources.json"), "utf8")).rows.length, 12);
  await assert.rejects(r.go(), /^Error: 2 changes nobody asked for: gone: other name Example Kites/);
  assert.ok(r.lines.includes("changed  sheet TST"));

  // The pool's answer takes a while: a sheet that goes meanwhile was never compared.
  const uploads = r.c.uploads, packs = readdirSync(join(r.a00, "packs")).length, answer = r.c.handlers["d1 execute"];
  r.c.handlers["d1 execute"] = (args, cwd) => { if (args[2] === "news-pool-db") editJson(join(r.a00, "rubric", "key-accounts.json"), (k) => { k.TST.pop(); }); return answer(args, cwd); };
  await assert.rejects(r.go(["--drop=example_kites"]), /the lists changed while this ran, first: gone: key account of TST: .*The new version is not deployed: run this again/);
  assert.deepEqual([r.c.uploads, readdirSync(join(r.a00, "packs")).length], [uploads, packs]);
  r.c.handlers["d1 execute"] = answer;
  await assert.rejects(r.go(["--drop=example_kites"]), /1 change nobody asked for: gone: key account of TST/);
});

test("publish: it runs only from inside that analyst's own folder", async () => {
  const folder = copyFolder("a00"), io = { log() {}, run: () => assert.fail("ran") };
  await assert.rejects(main(["--copy=a00", `--folder=${folder}`], io), /publish runs only from inside a00's folder: go there first/);
  await assert.rejects(main(["--copy=a00", `--folder=${folder}`], { ...io, cwd: folder }), /no good set/, "from there it goes on");
});

test("publish: while the feed serves the test copies only, an analyst's copy waits and a test copy does not", async () => {
  const r = await running({ hold: true });
  await r.go();
  const folder = copyFolder("a00", { edit: (d) => editJson(join(d, "copy.json"), (j) => { j.copy = "a07"; }) }), c = r.c;
  const opened = openCopy({ copy: "a07", folder });
  opened.sources.length = 0;
  writeFileSync(join(folder, "sources.json"), '{"rows":[]}');
  mkdirSync(join(folder, "packs", "20261201T000000Z", "from"), { recursive: true });
  for (const f of ["sources.json", "copy.json", "rubric"]) cpSync(join(folder, f), join(folder, "packs", "20261201T000000Z", "from", f), { recursive: true });
  c.calls.length = 0;
  await assert.rejects(publish(opened, ioFor(c), { newsMonitor: r.newsMonitor }), /the feed serves the test copies only at the moment/);
  assert.deepEqual(c.names(), ["deployments status", "versions view"]);
  delete c.services["zenith-feed"];
  await assert.rejects(publish(opened, ioFor(c), {}), /zenith-feed does not run yet: deploy it first/);
});

test("publish: a paused copy is built and deployed, its sources are only checked, and neither the pool nor the feed learns of it", async () => {
  const r = await running();
  editJson(join(r.a00, "copy.json"), (j) => { j.paused = true; });
  r.rows((rows) => [...rows, KITES]);
  const said = await r.go(["--add=example_sleds"]);
  assert.deepEqual(r.steps(), ["deploy"]);
  assert.deepEqual([r.pool.rows("SELECT * FROM pool_sources"), r.feed.rows("SELECT * FROM feed_copies")], [[], []]);
  assert.ok(said.includes("a00: the pool would take all 12 sources. Nothing was written there"));
  assert.match(said.at(-1), /The copy stays paused$/);
});

test("publish with news-monitor's own pool: its rows arrive, and a refusal names the source", { skip: realPoolSql() ? false : "NEWS_MONITOR_REPO holds no source pool" }, async () => {
  const r = await running({ newsMonitor: process.env.NEWS_MONITOR_REPO, poolSql: realPoolSql() });
  await assert.rejects(r.go(), /the pool refused 2 of 11 sources/);
  assert.ok(r.lines.some((l) => /^refused {2}Example Port Authority, https:\/\/port\.example\.com\/news: unsupported \(html: config\.linkPrefix/.test(l)), "two of the made-up pages name no link");
  r.rows((rows) => { rows[0].insider_buys = 1; for (const x of rows) if (x.adapter === "html") x.config.linkPrefix ??= `${x.endpoint}/`; });
  const named = ["--add=example_port,standards_board", "--drop=example_port,standards_board"], said = await r.go(named);
  assert.ok(said.includes("a00: 11 sources in the pool (11 new, 0 started again, 0 read more often, 0 as they were)"), said.join("\n"));
  const rows = r.pool.rows("SELECT key, insider_buys, status FROM pool_sources ORDER BY key");
  assert.deepEqual(rows.map((x) => x.key), r.followed(), "the feed follows exactly what the pool reads");
  assert.deepEqual(rows.filter((x) => x.insider_buys).map((x) => x.key), ["edgar_1234"]);
  const same = "a00: 11 sources in the pool (0 new, 0 started again, 0 read more often, 11 as they were)";
  assert.ok((await r.go()).includes(same));

  // The pool's operator holds a website: what is there stays as it is, and a copy that has it can go on being published.
  const kites = "https://kites.example.com/feed", key = r.pool.rows(`SELECT key FROM pool_sources WHERE endpoint = '${kites}'`)[0].key, stored = () => r.pool.rows("SELECT * FROM pool_sources ORDER BY key").map((x) => ({ ...x })), before = stored();
  r.pool.exec("INSERT INTO pool_holds (target, reason, held_at) VALUES ('kites.example.com', 'made up', 'x')");
  const again = await r.go();
  assert.ok(again.includes(same) && again.includes(`held     Example Kites, ${kites}: in the pool already, and not read while it is held`), again.join("\n"));
  assert.deepEqual(stored(), before);
  r.pool.exec(`UPDATE pool_holds SET target = '${key}'`);
  assert.ok((await r.go()).includes(same), "held by its key");
  // A new one there, one on a faster lane, and one that was stopped: refused as before.
  const refused = async (name, n = 11) => { await assert.rejects(r.go(["--add=example_kites"]), new RegExp(`the pool refused 1 of ${n} sources`)); assert.match(r.lines.find((l) => l.startsWith("refused")), new RegExp(`${name}: held \\(`)); };
  r.pool.exec("UPDATE pool_holds SET target = 'kites.example.com'");
  r.rows((list) => { list.push({ ...list.find((x) => x.endpoint === kites), endpoint: `${kites}/two` }); });
  await refused("feed/two", 12);
  r.rows((list) => { list.pop(); list.find((x) => x.endpoint === kites).lane = "aux_fast"; });
  await refused("kites\\.example\\.com/feed");
  r.rows((list) => { list.find((x) => x.endpoint === kites).lane = "aux_private"; });
  r.pool.exec(`UPDATE pool_sources SET status = 'stopped' WHERE key = '${key}'`);
  await refused("kites\\.example\\.com/feed");
  assert.deepEqual(stored(), before.map((x) => (x.key === key ? { ...x, status: "stopped" } : x)));
});

test("publish with news-monitor's own pool: a JSON list goes in, and a site map only counts once the pool's registry has added it", { skip: LIST_READERS_REPO ? false : "no news-monitor checkout whose pool reads JSON lists and site maps" }, async () => {
  const r = await running({ newsMonitor: LIST_READERS_REPO, poolSql: realPoolSql(LIST_READERS_REPO) });
  const row = (over) => ({ ...KITES, affects: [], role: null, config: {}, ...over });
  const list = row({ name: "Example Register", entity: "example_register", adapter: "json", endpoint: "https://register.example.com/api/cases?q=tst", config: { list: "data.items", title: "{name} ({id})", link: "/case/{id}", date: "filed" } });
  const map = row({ name: "Example Maps", entity: "example_maps", adapter: "sitemap", endpoint: "https://maps.example.com/sitemap.xml" });
  r.rows((rows) => { for (const x of rows) if (x.adapter === "html") x.config.linkPrefix ??= `${x.endpoint}/`; rows.push(list, map); });
  const named = ["--add=example_port,standards_board,example_register,example_maps", "--drop=example_port,standards_board"], count = () => r.pool.rows("SELECT COUNT(*) AS n FROM pool_sources")[0].n;
  const refused = async (re) => { await assert.rejects(r.go(named), /the pool refused 1 of 13 sources, so nothing was loaded or built/); assert.ok(r.lines.some((l) => l.startsWith(`refused  Example Maps, ${map.endpoint}: `) && re.test(l)), r.lines.join("\n")); };
  await refused(/unsupported \(the loading script takes no site map, .* its live registry has to add it first\)/);
  assert.equal(count(), 0);

  // As the registry adds it.
  const key = sourceKey(map), { upsertSource } = await import(pathToFileURL(join(LIST_READERS_REPO, "src", "pool", "registry.js")).href), real = globalThis.fetch;
  globalThis.fetch = async () => new Response('<urlset><url><loc>https://maps.example.com/news/tst-opens-a-plant</loc></url></urlset>');
  try {
    const { name, entity, ticker, lane, adapter, endpoint, config } = map;
    assert.deepEqual(await upsertSource({ DB: r.pool }, { client: "zenith-feed" }, { name, entity, ticker, lane, adapter, endpoint, config }), { key, result: "added" }, "under the key the list gives it");
  } finally { globalThis.fetch = real; }
  r.pool.exec("UPDATE pool_sources SET status = 'stopped'");
  await refused(/start it again: it is stopped/);
  r.pool.exec("UPDATE pool_sources SET status = 'active'; INSERT INTO pool_holds (target, reason, held_at) VALUES ('maps.example.com', 'made up', 'x')");
  const said = await r.go(named);
  assert.ok(said.includes("a00: 13 sources in the pool (12 new, 0 started again, 0 read more often, 1 as they were)"), said.join("\n"));
  assert.ok(said.includes(`held     Example Maps, ${map.endpoint}: in the pool already, and not read while it is held`));
  assert.deepEqual(r.pool.rows("SELECT key FROM pool_sources ORDER BY key").map((x) => x.key), r.followed(), "the feed follows both");
  assert.deepEqual(JSON.parse(r.pool.rows(`SELECT config_json AS c FROM pool_sources WHERE key = '${sourceKey(list)}'`)[0].c), list.config);

  // A website closed to the pool: out of the list, as for every other kind.
  r.rows((rows) => { rows.at(-1).endpoint = "https://www.nasdaq.com/sitemap.xml"; });
  await assert.rejects(r.go(["--add=example_maps", "--drop=example_maps"]), /1 on closed websites moved from sources\.json to cannot-read\.md/);
});
