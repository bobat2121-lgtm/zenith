// The scripts that make, migrate, deploy and roll back a private copy, run against a stand-in for Wrangler that keeps
// databases and versions in memory: the exact commands, the folder each runs in, their order, and a stop at each check
// that fails. Nothing here reaches a network. Made-up copies and plainly fake tokens only.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkNeighbours, checkRoom, dbNames, graderEnv, jsonText, mainValues, openCopy, wranglerFor } from "../scripts/copy/common.mjs";
import { buildCopy } from "../scripts/copy/build.mjs";
import { CREATION_SWITCHES, create, firstDeploy, main as createMain, makeWorkerName, prepare } from "../scripts/copy/create.mjs";
import { TOKENS, makePushKeys, makeTokens } from "../scripts/copy/secrets.mjs";
import { deploy } from "../scripts/copy/deploy.mjs";
import { main as migrateMain } from "../scripts/copy/migrate.mjs";
import { main as sealMain, sealSql } from "../scripts/copy/seal.mjs";
import { main as rollbackMain, rollback } from "../scripts/copy/rollback.mjs";
import { main as feedAdmit } from "../scripts/copy/feed-admit.mjs";
import { addRow, binding, feedDb, feedEnv, iso, sha } from "./helpers/feed.js";
import { FakeD1, hookJsonImports } from "./helpers/worker-env.js";
import { FAKE_TOKENS, SHARED, builtCopy, copyFolder, dropTemp, editJson, identitySql, sealRow, tempDir, WORKERS, varsOf, worktreeFiles } from "./helpers/copies.js";

after(dropTemp);
hookJsonImports();
const { pushReady } = await import("../worker/src/push.js");

// A throwaway repo whose one commit is on origin/main, and a second that is not.
const repo = tempDir("zenith-repo-");
const git = (...a) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
git("init", "-q");
git("commit", "-q", "--allow-empty", "-m", "one");
const COMMIT = git("rev-parse", "HEAD");
git("update-ref", "refs/remotes/origin/main", COMMIT);
git("commit", "-q", "--allow-empty", "-m", "two");
const LATER = git("rev-parse", "HEAD");

const uuid = (n) => `11111111-2222-4333-8444-${String(n).padStart(12, "0")}`;

// Cloudflare and Wrangler in memory. faults: { name of a command: result or function } to break one.
function cloud({ faults = {} } = {}) {
  const c = { dbs: new Map(), versions: [], live: null, secrets: {}, calls: [], uploads: 0, triggers: 0, migrationsDone: {} };
  let n = 0;
  const ok = (v) => ({ status: 0, stdout: typeof v === "string" ? v : JSON.stringify(v), stderr: "" });
  const bad = (stderr) => ({ status: 1, stdout: "", stderr });
  const opt = (args, name) => args[args.indexOf(name) + 1];
  const viewOf = (v) => ({ id: v.id, annotations: { "workers/tag": v.tag }, resources: { bindings: [
    ...Object.entries(v.vars).map(([name, text]) => ({ type: "plain_text", name, text })), ...Object.keys(v.secrets).map((name) => ({ type: "secret_text", name })),
    { type: "d1", name: "DB", id: v.dbIds[0] }, { type: "d1", name: "NEWS", id: v.dbIds[1] },
    { type: "service", name: "FEED", service: "zenith-feed", entrypoint: "FeedEntry" }, ...(v.extra ?? []) ] } });
  c.newDb = (name, id = uuid(100 + ++n)) => { c.dbs.set(name, { id, db: new FakeD1() }); return id; };
  c.handlers = {
    "d1 list": () => ok([...c.dbs].map(([name, d]) => ({ name, uuid: d.id }))),
    "d1 create": (args) => { c.newDb(args[2]); return ok("made"); },
    "d1 execute": (args) => {
      const d = c.dbs.get(args[2]);
      if (!d) return bad("Couldn't find DB");
      const sql = opt(args, "--command");
      try { if (/^SELECT/.test(sql)) return ok([{ results: d.db.rows(sql), success: true }]); d.db.exec(sql); return ok([{ results: [], success: true }]); }
      catch (e) { return { status: 1, stdout: `${JSON.stringify({ error: { text: e.message, notes: ["a", "b", "c", "d", "e", "f", "g", "h"] } }, null, 2)}\n`, stderr: "" }; } // with --json, errors are on stdout
    },
    "d1 migrations": (args, cwd) => {
      const d = c.dbs.get(args[3]);
      const dir = join(cwd, /-news$/.test(args[3]) ? "mirror-migrations" : "migrations");
      d.db.exec("CREATE TABLE IF NOT EXISTS d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TEXT)");
      const done = new Set(d.db.rows("SELECT name FROM d1_migrations").map((r) => r.name));
      for (const f of readdirSync(dir).sort()) if (!done.has(f)) { d.db.exec(readFileSync(join(dir, f), "utf8")); d.db.db.prepare("INSERT INTO d1_migrations (name) VALUES (?)").run(f); }
      return ok("applied");
    },
    "deployments status": () => (c.live ? ok({ versions: [{ version_id: c.live, percentage: 100 }] }) : bad("This Worker does not exist on your account. [code: 10007]")),
    "versions view": (args) => ok(viewOf(c.versions.find((v) => v.id === args[2]))),
    "secret list": () => ok(Object.keys(c.secrets).map((name) => ({ name, type: "secret_text" }))),
    "upload": (args, cwd) => {
      if (args.includes("--secrets-file")) c.sent = opt(args, "--secrets-file");
      if (args.includes("--secrets-file")) c.secrets = { ...c.secrets, ...JSON.parse(readFileSync(opt(args, "--secrets-file"), "utf8")) };
      const toml = readFileSync(join(cwd, "wrangler.toml"), "utf8");
      const v = { id: uuid(++c.uploads), tag: opt(args, "--tag"), vars: varsOf(join(cwd, "..")), secrets: { ...c.secrets }, dbIds: [...toml.matchAll(/^database_id = "(.*)"$/gm)].map((m) => m[1]),
        rubric: /RUBRIC_VERSION = "([^"]+)"/.exec(readFileSync(join(cwd, "src", "rubric.generated.js"), "utf8"))[1], worker: /^name = "(.*)"$/m.exec(toml)[1] };
      c.versions.push(v);
      return v;
    },
    "deploy": (args, cwd) => { c.live = c.handlers.upload(args, cwd).id; c.triggers++; return ok(`Uploaded\n  https://${c.versions.at(-1).worker}.example.workers.dev\n`); },
    "versions deploy": (args) => {
      const tagged = c.versions.filter((v) => v.tag === opt(args, "--version-tag"));
      if (tagged.length !== 1) return bad(`Tag matches ${tagged.length} versions`); // as Wrangler does
      c.live = tagged[0].id;
      return ok("started");
    },
    "triggers deploy": () => { c.triggers++; return ok(`  https://${c.versions.at(-1).worker}.example.workers.dev\n  schedule: * * * * *`); },
    "rollback": (args) => { c.live = args[1]; return ok("rolled back"); },
  };
  const nameOf = (args) => Object.keys(c.handlers).filter((h) => h === args.slice(0, h.split(" ").length).join(" ")).sort((a, b) => b.length - a.length)[0];
  c.run = (args, { cwd }) => {
    c.calls.push({ cmd: args, cwd });
    const name = nameOf(args);
    assert.ok(name, `the stand-in does not know: ${args.join(" ")}`);
    const f = faults[name];
    const r = typeof f === "function" ? f(args, cwd, c) : f;
    return r ?? c.handlers[name](args, cwd);
  };
  c.fetch = async (url) => {
    if (!String(url).endsWith("/health")) throw new Error("only /health");
    const v = c.versions.find((x) => x.id === c.live);
    return new Response(JSON.stringify({ ok: true, rubric_version: v.rubric }), { headers: { "x-zenith-copy": v.vars.WORKER_NAME, "content-type": "application/json" } });
  };
  c.names = () => c.calls.map(({ cmd }) => nameOf(cmd));
  return c;
}
const ioFor = (c, over = {}) => { const lines = []; return { lines, log: (l) => lines.push(l), run: c.run, fetch: c.fetch, sleep: async () => {}, apply: true, ...over }; };
const buildStep = (opened, over = {}) => () => buildCopy(opened, { files: worktreeFiles(), commit: COMMIT, ...over });
const bare = (copy = "a00", opts = {}) => copyFolder(copy, { ...opts, edit: (d) => { editJson(join(d, "copy.json"), (j) => { delete j.worker; j.core_db_id = null; j.mirror_db_id = null; }); opts.edit?.(d); } });
const deploysOf = (folder) => readFileSync(join(folder, "deploys.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));

// A copy made by create.mjs, once, and reused: { c, folder, opened }.
async function created(opts = {}) {
  const c = cloud(opts);
  const folder = bare();
  const opened = openCopy({ copy: "a00", folder });
  const io = ioFor(c);
  await create(opened, io, { repo, build: buildStep(opened) });
  return { c, folder, io, opened: openCopy({ copy: "a00", folder }) };
}
// Never a token in anything printed, logged or built.
function noToken(folder, lines) {
  const valuesIn = (f) => Object.values(JSON.parse(readFileSync(join(folder, f), "utf8")));
  const secrets = [...valuesIn("secrets.local.json"), ...valuesIn("push-keys.local.json"), SHARED.contact_email];
  for (const s of secrets) assert.ok(!lines.join("\n").includes(s));
  const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]));
  for (const f of [...walk(join(folder, "out")), join(folder, "deploys.jsonl")]) { const t = readFileSync(f, "latin1"); for (const s of secrets) assert.ok(!t.includes(s), f); }
}

test("create: from nothing to a running copy, in order, each command inside the copy's own folder", async () => {
  const { c, folder, io, opened } = await created();
  const order = c.names().filter((n, i, a) => n !== a[i - 1]);
  assert.deepEqual(order, ["d1 list", "d1 create", "d1 list", "d1 create", "d1 list", // the databases
    "d1 execute", "d1 migrations", "d1 execute", "d1 migrations", "d1 execute", // whose they are, migrations, seal
    "deployments status", "deploy", "deployments status", "versions view"]); // the deploy, and what is live after it
  const out = join(folder, "out"), worker = join(out, "build", "worker");
  for (const { cmd, cwd } of c.calls) {
    assert.equal(cwd, ["list", "create"].includes(cmd[1]) && cmd[0] === "d1" ? out : worker, cmd.join(" "));
    if (cmd[0] === "d1" && cmd[1] === "execute") assert.ok(Object.values(dbNames("a00")).includes(cmd[2]), "a database is named in full");
  }
  assert.deepEqual([opened.config.core_db_id, opened.config.mirror_db_id], [c.dbs.get("zenith-a00-db").id, c.dbs.get("zenith-a00-news").id]);
  assert.match(opened.config.worker, /^zn-[0-9a-f]{12}$/);
  assert.equal(opened.config.origin, `https://${opened.config.worker}.example.workers.dev`);
  assert.ok(io.lines.includes(`the Worker's name: ${opened.config.worker}`));
  for (const [kind, name] of Object.entries(dbNames("a00"))) assert.deepEqual({ ...c.dbs.get(name).db.rows("SELECT copy_id, kind FROM copy_identity")[0] }, { copy_id: "a00", kind });
  const meta = Object.fromEntries(c.dbs.get("zenith-a00-db").db.rows("SELECT key, value FROM meta").map((r) => [r.key, r.value]));
  assert.deepEqual([meta.nm_cursor, meta.aux_nm_cursor, meta.aux_cs_cursor, meta.aux_rv_cursor], ["0", "0", "done", "done"]);

  const secrets = JSON.parse(readFileSync(join(folder, "secrets.local.json"), "utf8"));
  assert.deepEqual(Object.keys(secrets), TOKENS);
  assert.equal(new Set(Object.values(secrets)).size, 5);
  for (const s of Object.values(secrets)) assert.match(s, /^[A-Za-z0-9_-]{43}$/);
  const keys = JSON.parse(readFileSync(join(folder, "push-keys.local.json"), "utf8"));
  assert.deepEqual(c.secrets, { ...secrets, ...keys, VAPID_SUBJECT: `${opened.config.origin}/`, CONTACT_EMAIL: SHARED.contact_email });
  assert.equal(c.sent, join(folder, "deploy-secrets.local.json"));
  assert.ok(!existsSync(c.sent), "the file that carried them is gone");
  noToken(folder, io.lines);
  assert.deepEqual(opened.config.switches, CREATION_SWITCHES);
  assert.equal(await pushReady({ ...c.versions[0].vars, ...c.secrets }), true, "phone alerts work from the first deploy");

  const [line] = deploysOf(folder);
  assert.deepEqual(Object.keys(line), ["at", "commit", "tag", "before", "after"]);
  assert.deepEqual([line.commit, line.before, line.after], [COMMIT, null, c.live]);
  assert.ok(line.tag.startsWith(`${COMMIT.slice(0, 12)}-`) && c.versions[0].tag === line.tag);
  assert.doesNotMatch(io.lines.join("\n"), /^note:/m, "nothing waits for the owner");
});

test("create: run again after a failure, it goes on: the same databases, the same tokens, one seal", async () => {
  let broken = true;
  const c = cloud({ faults: { "deploy": () => (broken ? { status: 1, stdout: "", stderr: "upload failed" } : null) } });
  const folder = bare();
  const go = () => { const opened = openCopy({ copy: "a00", folder }); return create(opened, ioFor(c), { repo, build: buildStep(opened) }); };
  await assert.rejects(go(), /wrangler deploy failed: upload failed/);
  const both = () => ["secrets.local.json", "push-keys.local.json"].map((f) => readFileSync(join(folder, f), "utf8"));
  const made = both(), copyJson = readFileSync(join(folder, "copy.json"), "utf8");
  assert.ok(!existsSync(join(folder, "deploys.jsonl")) && !existsSync(join(folder, "deploy-secrets.local.json")));
  broken = false;
  c.calls.length = 0;
  await go();
  assert.deepEqual(both(), made);
  assert.equal(readFileSync(join(folder, "copy.json"), "utf8"), copyJson, "the address was there before the first deploy");
  assert.ok(!c.names().includes("d1 create") && !c.names().includes("d1 migrations"));
  assert.ok(!c.calls.some(({ cmd }) => cmd.some((a) => a.includes("INSERT INTO copy_identity"))), "no second seal");
  assert.equal(c.dbs.size, 2);
});

test("create: a database that is another copy's, or not the one in copy.json, stops before anything is written", async () => {
  const c = cloud();
  c.newDb("zenith-a00-db"); c.newDb("zenith-a00-news");
  const mirror = c.dbs.get("zenith-a00-news").db;
  mirror.exec(identitySql()); sealRow(mirror, "a99", "mirror");
  const folder = bare(), opened = openCopy({ copy: "a00", folder });
  await assert.rejects(create(opened, ioFor(c), { repo, build: buildStep(opened) }), /zenith-a00-news is sealed as a99's mirror database/);
  assert.ok(!c.names().some((n) => ["d1 migrations", "deploy", "d1 create"].includes(n)));
  const other = copyFolder("a00"); // its copy.json has ids that Cloudflare does not
  const o = openCopy({ copy: "a00", folder: other });
  await assert.rejects(create(o, ioFor(c), { repo, build: buildStep(o) }), /another id than Cloudflare/);
});

test("create --prepare: everything the grader's settings need, with no Worker online; the second part goes on from it", async () => {
  const c = cloud(), folder = bare("a00", { sources: false }), io = ioFor(c);
  for (const f of ["sources.json", "rubric"]) rmSync(join(folder, f), { recursive: true });
  delete io.apply;
  assert.equal(await createMain(["--copy=a00", `--folder=${folder}`, "--prepare", "--apply"], io), 0);
  assert.deepEqual([...new Set(c.names())], ["d1 list", "d1 create"]);
  const { config } = openCopy({ copy: "a00", folder }, { needSources: false });
  assert.deepEqual(Object.keys(config).sort(), ["copy", "core_db_id", "mirror_db_id", "origin", "switches", "tick_offset_min", "worker"]);
  assert.equal(config.origin, `https://${config.worker}.${SHARED.workers_dev}`);
  assert.deepEqual(graderEnv(config), { ZENITH_API: config.origin, ZENITH_COPY: config.worker });
  assert.deepEqual(io.lines.slice(-2), [`ZENITH_API=${config.origin}`, `ZENITH_COPY=${config.worker}`]);
  for (const f of ["secrets.local.json", "push-keys.local.json"]) for (const v of Object.values(JSON.parse(readFileSync(join(folder, f), "utf8")))) assert.ok(!io.lines.join("\n").includes(v), f);
  // Again: nothing is made twice.
  const files = () => ["copy.json", "secrets.local.json", "push-keys.local.json"].map((f) => readFileSync(join(folder, f), "utf8"));
  const was = files();
  await prepare(openCopy({ copy: "a00", folder }, { needSources: false }), ioFor(c));
  assert.deepEqual(files(), was);
  assert.equal(c.dbs.size, 2);
  // The sources and the rules come, and the rest follows.
  const full = copyFolder("a00");
  for (const f of ["sources.json", "rubric", "out"]) cpSync(join(full, f), join(folder, f), { recursive: true });
  c.calls.length = 0;
  const opened = openCopy({ copy: "a00", folder });
  await firstDeploy(opened, ioFor(c), { repo, build: buildStep(opened) });
  assert.ok(!c.names().some((n) => ["d1 list", "d1 create"].includes(n)));
  assert.deepEqual(files(), was);
});

test("create: a switch that copy.json already sets stays, and a missing or wrong private file stops without its value", async () => {
  const c = cloud(), folder = bare("a00", { edit: (d) => editJson(join(d, "copy.json"), (j) => { j.switches = { RAISE_LIFT: "shadow", ASK: "off" }; }) });
  const shared = join(folder, "..", "shared.local.json");
  const go = (step = prepare) => { const opened = openCopy({ copy: "a00", folder }); return step(opened, ioFor(c), { repo, build: buildStep(opened) }); };
  const stop = (re, step) => assert.rejects(go(step), (e) => re.test(e.message) && !/wrong-value/.test(e.message), String(re));
  for (const [text, re] of [[null, /shared\.local\.json in the folder above the copy's is missing/], ["{", /not valid JSON/], ["[]", /must hold an object/], [jsonText({ workers_dev: "https://wrong-value.example.com" }), /workers_dev is missing or not <account>\.workers\.dev/]]) {
    if (text === null) rmSync(shared); else writeFileSync(shared, text);
    await stop(re);
  }
  assert.deepEqual(c.calls, []);
  writeFileSync(shared, jsonText({ workers_dev: SHARED.workers_dev }));
  await go(); // the contact address is needed for the deploy only
  assert.deepEqual(openCopy({ copy: "a00", folder }).config.switches, { ...CREATION_SWITCHES, RAISE_LIFT: "shadow", ASK: "off" });
  await stop(/contact_email is missing or not an email address/, firstDeploy);
  writeFileSync(shared, jsonText({ ...SHARED, contact_email: "wrong-value" })); await stop(/contact_email/, firstDeploy);
  writeFileSync(shared, jsonText(SHARED));
  const keys = join(folder, "push-keys.local.json");
  writeFileSync(keys, jsonText({ VAPID_PUBLIC_KEY: "wrong-value" })); await stop(/push-keys\.local\.json does not hold the copy's two alert keys/, firstDeploy); await stop(/two alert keys/);
  rmSync(keys); await stop(/push-keys\.local\.json is missing \(create\.mjs --prepare/, firstDeploy);
  assert.ok(!c.names().includes("deploy"));
});

test("create: a first deploy that Cloudflare put at another address stops, and is right after the correction", async () => {
  const c = cloud(), folder = bare(), shared = join(folder, "..", "shared.local.json");
  writeFileSync(shared, jsonText({ ...SHARED, workers_dev: "another.workers.dev" }));
  const go = () => { const opened = openCopy({ copy: "a00", folder }); return create(opened, ioFor(c), { repo, build: buildStep(opened) }); };
  await assert.rejects(go(), /runs at https:\/\/zn-[0-9a-f]{12}\.example\.workers\.dev, not at copy\.json's .*another\.workers\.dev: correct workers_dev/);
  assert.equal(deploysOf(folder).length, 1, "the version that is live is noted");
  writeFileSync(shared, jsonText(SHARED));
  await go();
  const { config } = openCopy({ copy: "a00", folder });
  assert.equal(config.origin, `https://${config.worker}.example.workers.dev`);
  assert.equal(c.secrets.VAPID_SUBJECT, `${config.origin}/`);
});

test("create: the Worker's name is made once, differs from copy to copy, and one taken over from another copy's folder stops", async () => {
  const { folder, opened } = await created();
  const other = openCopy({ copy: "a99", folder: bare("a99") });
  assert.deepEqual([makeWorkerName(opened), makeWorkerName(other), makeWorkerName(other)], [false, true, false]);
  assert.notEqual(other.config.worker, opened.config.worker);
  assert.equal(openCopy({ copy: "a99", folder: other.folder }).config.worker, other.config.worker, "kept in copy.json");
  const beside = join(folder, "..", "a99");
  mkdirSync(beside);
  writeFileSync(join(beside, "copy.json"), jsonText({ copy: "a99", worker: opened.config.worker, tick_offset_min: 2, switches: {} }));
  const c = cloud(), copied = { copy: "a99", folder: beside, config: openCopy({ copy: "a99", folder: beside }, { needSources: false }).config };
  await assert.rejects(create(copied, ioFor(c), { repo }), /names the Worker of a00: every copy has its own/);
  assert.deepEqual(c.calls, []);
});

test("create: the SEC rate and the tick minute must fit beside the main Zenith, the pool and the other copies", () => {
  const parent = tempDir();
  const put = (copy, off, gap) => { const d = join(parent, copy); mkdirSync(d); writeFileSync(join(d, "copy.json"), jsonText({ copy, tick_offset_min: off, switches: gap ? { SEC_GAP_MS: gap } : {} })); return { folder: d, config: JSON.parse(readFileSync(join(d, "copy.json"), "utf8")), copy }; };
  const one = put("a00", 1);
  assert.equal(checkNeighbours(one).copies, 1);
  assert.equal(checkNeighbours(one).rate.toFixed(2), "7.37", "6.67 of the main Zenith, 0.5 of the pool, 0.2 of the copy");
  const two = put("a99", 2);
  assert.equal(checkNeighbours(two).copies, 2);
  assert.ok(checkNeighbours(two).rate < 10);
  assert.throws(() => checkNeighbours({ ...two, config: { ...two.config, tick_offset_min: 1 } }), /another copy's minute; 2, 3, 4 are free/);
  writeFileSync(join(parent, "a00", "copy.json"), jsonText({ copy: "a00", tick_offset_min: 1, switches: { SEC_GAP_MS: "300" } }));
  assert.throws(() => checkNeighbours(two), /10\.7 a second with 2 copies/);
  // More copies than there are made-up ids, so as a bare list: every one of them counts, and so does every minute taken.
  const list = (n, gap, mine = n) => [{ gap, offset: mine }, ...Array.from({ length: n - 1 }, (_, i) => ({ gap, offset: i + 1 }))];
  assert.throws(() => checkRoom(list(3, 5000, 2)), /another copy's minute; 3, 4 are free/);
  assert.throws(() => checkRoom(list(3, 1000)), /10\.2 a second with 3 copies/);
  assert.deepEqual([checkRoom(list(10, 5000)).copies, checkRoom(list(10, 5000)).rate.toFixed(2)], [10, "9.17"], "ten copies fit");
});

test("deploy: the SEC rate and the tick minute are checked against every copy that was ever deployed, before the upload", async () => {
  const { c, folder, opened } = await created();
  const uploads = c.uploads;
  const beside = (copy, offset, gap, deployed) => { const d = join(folder, "..", copy); mkdirSync(d, { recursive: true });
    writeFileSync(join(d, "copy.json"), jsonText({ copy, tick_offset_min: offset, switches: gap ? { SEC_GAP_MS: gap } : {} })); if (deployed) writeFileSync(join(d, "deploys.jsonl"), "{}\n"); };
  beside("a99", 3, "300", false);
  await deploy(opened, ioFor(c), { repo });
  assert.equal(c.uploads, uploads + 1, "a folder that never ran sends nothing to SEC");
  beside("a99", 3, "300", true);
  await assert.rejects(deploy(opened, ioFor(c), { repo }), /10\.7 a second with 2 copies/);
  beside("a99", 1, null, true);
  await assert.rejects(deploy(opened, ioFor(c), { repo }), /tick_offset_min 1 is another copy's minute/);
  assert.equal(c.uploads, uploads + 1);
  // A file beside this one that cannot be read is named by its folder: this copy's own file is fine.
  const theirs = join(folder, "..", "a99", "copy.json");
  for (const [text, re] of [["{", /^the copy beside this one in folder a99: copy\.json is not valid JSON$/], [jsonText({ copy: "a99", tick_offset_min: 9 }), /^the copy beside this one in folder a99: copy\.json: tick_offset_min/]]) {
    writeFileSync(theirs, text);
    await assert.rejects(deploy(opened, ioFor(c), { repo }), (e) => re.test(e.message), String(re));
  }
  assert.equal(c.uploads, uploads + 1);
  // This copy's own pause, shortened and built.
  beside("a99", 3, null, true);
  editJson(join(folder, "copy.json"), (j) => { j.switches.SEC_GAP_MS = "150"; });
  const short = openCopy({ copy: "a00", folder });
  await buildStep(short)();
  await assert.rejects(deploy(short, ioFor(c), { repo }), /14\.0 a second with 2 copies/);
  assert.equal(c.uploads, uploads + 1);
});

test("create: a token file that came with a copied folder stops, before anything is made, and no token is said", async () => {
  const tokens = (c) => Object.fromEntries(TOKENS.map((t) => [t, `fake-${c}-${t.toLowerCase()}`.padEnd(43, "0")]));
  const parent = tempDir();
  const put = (copy, secrets) => writeFileSync(join(parent, copy, "secrets.local.json"), jsonText(secrets));
  bare("a99", { parent }); put("a99", tokens("a99"));
  const folder = bare("a00", { parent });
  const c = cloud();
  const go = (io = ioFor(c)) => { const opened = openCopy({ copy: "a00", folder }); return create(opened, io, { repo, build: buildStep(opened) }); };
  const stop = async (re, io) => { await assert.rejects(go(io), (e) => re.test(e.message) && !e.message.includes("fake-"), String(re)); assert.ok(!c.names().some((n) => ["d1 create", "deploy"].includes(n)) && c.dbs.size === 0); };
  put("a00", tokens("a99")); await stop(/holds a token of a99: every copy has its own five/);
  await stop(/holds a token of a99/, ioFor(c, { apply: false }));
  put("a00", { ...tokens("a00"), FEED_TOKEN: tokens("a99").FEED_TOKEN }); await stop(/holds a token of a99/);
  // Its source is gone from the folder above, but a copy that never ran has made no tokens either.
  put("a00", tokens("a00")); await stop(/a00 was never deployed: the file is not this copy's/);
  rmSync(join(folder, "secrets.local.json")); await go();
  // A live copy whose copy.json lost its ids keeps its tokens.
  editJson(join(folder, "copy.json"), (j) => { j.core_db_id = j.mirror_db_id = null; });
  const was = readFileSync(join(folder, "secrets.local.json"), "utf8");
  await go();
  assert.equal(readFileSync(join(folder, "secrets.local.json"), "utf8"), was);
  assert.equal(c.dbs.size, 2);
});

test("tokens: made once, a file with the first four gains the fifth, and any other shape stops", () => {
  const dir = tempDir();
  assert.equal(makeTokens(dir).made, true);
  const was = readFileSync(join(dir, "secrets.local.json"), "utf8");
  assert.equal(makeTokens(dir).made, false);
  assert.equal(readFileSync(join(dir, "secrets.local.json"), "utf8"), was);
  const { OPS_TOKEN, ...four } = FAKE_TOKENS;
  writeFileSync(join(dir, "secrets.local.json"), JSON.stringify(four));
  assert.deepEqual([makeTokens(dir).added, makeTokens(dir).added], [true, undefined]);
  const now = JSON.parse(readFileSync(join(dir, "secrets.local.json"), "utf8"));
  assert.ok(now.OPS_TOKEN.length === 43 && now.OPS_TOKEN !== OPS_TOKEN);
  assert.deepEqual({ ...now, OPS_TOKEN: null }, { ...four, OPS_TOKEN: null });
  for (const bad of [{ ...four, OTHER_TOKEN: OPS_TOKEN }, { ...four, APP_TOKEN: "short" }, { ...FAKE_TOKENS, OPS_TOKEN: "short" }, { ...FAKE_TOKENS, EXTRA: "x" }, { ADMIN_TOKEN: FAKE_TOKENS.ADMIN_TOKEN }, { ...FAKE_TOKENS, APP_TOKEN: "short" }]) {
    writeFileSync(join(dir, "secrets.local.json"), JSON.stringify(bad));
    assert.throws(() => makeTokens(dir), (e) => /five tokens/.test(e.message) && !e.message.includes("fake-"));
  }
});

test("alert keys: made once, a pair that fits, and never the same for two copies", async () => {
  const a = tempDir(), b = tempDir(), read = (d) => JSON.parse(readFileSync(join(d, "push-keys.local.json"), "utf8"));
  assert.deepEqual([await makePushKeys(a), await makePushKeys(a), await makePushKeys(b)], [true, false, true]);
  assert.notEqual(read(a).VAPID_PUBLIC_KEY, read(b).VAPID_PUBLIC_KEY);
  const env = { PUSH_ENABLED: "1", VAPID_SUBJECT: "https://zn-0a0b0c0d0e0f.example.workers.dev/" };
  assert.deepEqual([await pushReady({ ...env, ...read(a) }), await pushReady({ ...env, ...read(a), VAPID_PUBLIC_KEY: read(b).VAPID_PUBLIC_KEY })], [true, false]);
});

test("without --apply nothing runs: every script prints its commands and changes no file", async () => {
  const never = () => { throw new Error("ran a command"); };
  const io = () => ioFor({ run: never, fetch: never }, { apply: false });
  const files = (d) => readdirSync(d, { recursive: true }).sort().join("\n");
  const folder = bare("a00", { sources: false });
  const was = files(folder);
  const i = io();
  await create(openCopy({ copy: "a00", folder }), i, { build: never });
  assert.equal(files(folder), was);
  for (const s of ["d1 create zenith-a00-db", "d1 create zenith-a00-news", "d1 migrations apply zenith-a00-news --remote", "deploy-secrets.local.json", "make the Worker's name"]) assert.ok(i.lines.some((l) => l.includes(s)), s);

  const b = await builtCopy("a00", { commit: COMMIT });
  const args = ["--copy=a00", `--folder=${b.folder}`];
  for (const m of [sealMain, migrateMain]) { const x = io(); delete x.apply; m(args, x); assert.ok(x.lines.length > 2); }
  const d = io();
  b.opened.config.origin = `https://${WORKERS.a00}.example.workers.dev`;
  await deploy(b.opened, d, { repo });
  assert.ok(d.lines.some((l) => /^  \[out\/build\/worker\] wrangler deploy --tag /.test(l)), d.lines.join("\n"));
  appendFileSync(join(b.folder, "deploys.jsonl"), `${JSON.stringify({ before: uuid(1), after: uuid(2) })}\n`);
  const r = io();
  await rollback(b.opened, r);
  assert.ok(r.lines.some((l) => l.includes(`wrangler rollback ${uuid(1)} --name ${WORKERS.a00}`)));
});

test("seal and migrate: each needs the right rows first", async () => {
  const { c, folder, opened } = await created();
  const args = ["--copy=a00", `--folder=${folder}`, "--apply"];
  const io = () => { const x = ioFor(c); delete x.apply; return x; };
  c.calls.length = 0;
  const s = io();
  sealMain(args, s);
  assert.deepEqual(s.lines, ["zenith-a00-db: already sealed", "zenith-a00-news: already sealed"]);
  const m = io();
  migrateMain(args, m);
  assert.deepEqual(m.lines, ["zenith-a00-db: no migration to apply", "zenith-a00-news: no migration to apply"]);
  assert.ok(!c.names().includes("d1 migrations"));
  // A later build with one file more: applied, and looked at again.
  const last = "9999_example.sql";
  await buildStep(opened, { files: { ...worktreeFiles(), [`worker/migrations/${last}`]: Buffer.from("CREATE TABLE syn_example (id INTEGER PRIMARY KEY);\n") } })();
  const m2 = io();
  migrateMain(args, m2);
  assert.deepEqual(m2.lines, [`zenith-a00-db: applied 1 (${last} to ${last})`, "zenith-a00-news: no migration to apply"]);
  // A database with no row, or of another copy, is never migrated by hand.
  const fresh = new FakeD1(); fresh.exec(identitySql());
  c.dbs.get("zenith-a00-news").db = fresh;
  assert.throws(() => migrateMain(args, io()), /zenith-a00-news is not sealed/);
  sealRow(fresh, "a00", "core");
  assert.throws(() => migrateMain(args, io()), /sealed as a00's core database, not a00's mirror/);
  assert.throws(() => sealMain(args, io()), /sealed as a00's core/);
  assert.match(sealSql("a00", "mirror"), /^INSERT INTO copy_identity [^;]*;$/);
});

test("deploy: a second one notes the version before, checks the live Worker, and adds one line", async () => {
  const { c, folder, opened } = await created();
  const first = c.live;
  const io = ioFor(c);
  await buildStep(opened)();
  c.calls.length = 0;
  await deploy(opened, io, { repo });
  assert.deepEqual(c.names().filter((n, i, a) => n !== a[i - 1]), ["d1 execute", "deployments status", "secret list", "deploy", "deployments status", "versions view"]);
  const lines = deploysOf(folder);
  assert.equal(lines.length, 2);
  assert.deepEqual([lines[1].before, lines[1].after], [first, c.live]);
  assert.ok(!c.calls.some(({ cmd }) => cmd.includes("--secrets-file")), "only the first deploy carries the tokens");
  noToken(folder, io.lines);
});

test("deploy: error 10013: the uploaded version is started by its tag, then the cron and address are set", async () => {
  let once = true;
  const { c, opened } = await created();
  const triggers = c.triggers;
  const run = c.run;
  const io = ioFor({ ...c, run: (args, o) => {
    if (args[0] === "deploy" && once) { once = false; c.handlers.upload(args, o.cwd); c.calls.push({ cmd: args, cwd: o.cwd }); return { status: 1, stdout: "", stderr: "✘ An unknown error has occurred [code: 10013]" }; }
    return run(args, o);
  } });
  c.calls.length = 0;
  await deploy(opened, io, { repo });
  const names = c.names();
  const at = names.indexOf("deploy");
  assert.deepEqual(names.slice(at, at + 3), ["deploy", "versions deploy", "triggers deploy"]);
  const tag = c.versions.at(-1).tag;
  assert.deepEqual(c.calls[at + 1].cmd, ["versions", "deploy", "--version-tag", tag, "--name", opened.config.worker, "--yes"]);
  assert.equal(c.triggers, triggers + 1);
  assert.equal(c.live, c.versions.at(-1).id);
});

test("deploy: stops before the upload on each failed check", async () => {
  const { c, folder, opened } = await created();
  const uploads = c.uploads;
  const stop = async (re, o = opened, io = ioFor(c)) => { await assert.rejects(deploy(o, io, { repo }), re); assert.equal(c.uploads, uploads, String(re)); };
  const build = join(folder, "out", "build");
  const main = join(build, "worker", "src", "main.js"), was = readFileSync(main);
  writeFileSync(main, "//\n"); await stop(/not what was built/); writeFileSync(main, was);

  c.secrets.RECS = "on"; await stop(/RECS is a live secret and a variable/); delete c.secrets.RECS;

  const core = c.dbs.get("zenith-a00-db").db;
  core.exec("DELETE FROM d1_migrations WHERE name LIKE '0001%'"); await stop(/core database has 1 migrations waiting/);
  core.exec("INSERT INTO d1_migrations (name) SELECT '0001_init.sql'");

  const mine = c.dbs.get("zenith-a00-news").db, theirs = new FakeD1(); theirs.exec(identitySql()); sealRow(theirs, "a99", "mirror");
  c.dbs.get("zenith-a00-news").db = theirs; await stop(/sealed as a99's mirror/); c.dbs.get("zenith-a00-news").db = mine;

  const live = c.live; c.live = null; await stop(/never been deployed/); c.live = live;

  await buildStep(opened, { commit: LATER })(); await stop(/not on origin\/main/);
  // An empty build over a working copy.
  rmSync(join(folder, "rubric"), { recursive: true });
  await buildStep(opened, { empty: true })(); await stop(/has no rubric, and the live copy has one/);
});

test("deploy: a live Worker that is not the build is named, value for value", async () => {
  const cases = [
    [(v) => { v.vars.SEGMENT_FILTER = "on"; }, /variable SEGMENT_FILTER has another value/], [(v) => { delete v.vars.RECS; }, /variable RECS is missing/],
    [(v) => { v.vars.OLD = "1"; }, /variable OLD is not in the build/], [(v) => { delete v.secrets.FEED_TOKEN; }, /secret FEED_TOKEN is missing/],
    [(v) => { v.secrets.DISCORD_OPS_WEBHOOK = "x"; }, /DISCORD_OPS_WEBHOOK does not belong/], [(v) => { v.dbIds.reverse(); }, /binding DB is another database/],
    [(v) => { v.extra = [{ type: "kv_namespace", name: "KV" }]; }, /binding KV \(kv_namespace\) does not belong/],
  ];
  const { c, opened } = await created();
  for (const [change, re] of cases) {
    const io = ioFor({ ...c, run: (args, o) => { const r = c.run(args, o); if (args[0] === "deploy") change(c.versions.at(-1)); return r; } });
    await assert.rejects(deploy(opened, io, { repo }), re, String(re));
  }
  const sick = ioFor({ ...c, fetch: async () => new Response(JSON.stringify({ error: "copy_mismatch", reason: "core_db" }), { status: 503 }) });
  await assert.rejects(deploy(opened, sick, { repo }), /\/health is not right after 6 tries: 503 core_db\. The way back: rollback\.mjs/);
});

test("deploy: a live Worker that does not name this copy on /health runs without its guard, and deploy stops", async () => {
  const { c, opened } = await created();
  for (const [name, said] of [[null, "none"], [WORKERS.a99, WORKERS.a99], ["a00", "a00"]]) {
    const io = ioFor({ ...c, fetch: async (url) => { const r = await c.fetch(url); const headers = new Headers(r.headers); headers.delete("x-zenith-copy"); if (name) headers.set("x-zenith-copy", name); return new Response(r.body, { status: 200, headers }); } });
    await assert.rejects(deploy(opened, io, { repo }), new RegExp(`/health is not right after 6 tries: status 200, Worker ${said}, rubric r-`));
  }
  // The same entry is refused before that: in a build whose commit has another one.
  const index = { "worker/wrangler.copy.template.toml": Buffer.from(String(worktreeFiles()["worker/wrangler.copy.template.toml"]).replace('main = "src/main.js"', 'main = "src/index.js"')) };
  await assert.rejects(buildCopy(opened, { files: { ...worktreeFiles(), ...index }, commit: COMMIT }), /entry is "src\/index\.js", not "src\/main\.js": the copy would run without its guard/);
});

test("rollback: the version before the last deploy, with the same checks after it", async () => {
  const { c, folder, opened } = await created();
  const first = c.live;
  await assert.rejects(rollback(opened, ioFor(c)), /no earlier version/);
  await deploy(opened, ioFor(c), { repo });
  const second = c.live;
  const core = c.dbs.get("zenith-a00-db").db;
  const armed = (args) => (/FROM replays/.test(args.join(" ")) ? { status: 0, stdout: JSON.stringify([{ results: [{ n: 1 }] }]), stderr: "" } : null);
  await assert.rejects(rollback(opened, ioFor({ ...c, run: (a, o) => armed(a) ?? c.run(a, o) })), /replay is armed/);
  assert.ok(core.rows("SELECT COUNT(*) AS n FROM replays WHERE status = 'armed'"), "the real table has that column");
  assert.equal(c.live, second);
  const io = ioFor(c);
  await rollback(opened, io);
  assert.equal(c.live, first);
  const last = deploysOf(folder).at(-1);
  assert.deepEqual([last.rollback, last.commit, last.before, last.after], [true, COMMIT, second, first]);
  await assert.rejects(rollback(opened, ioFor(c)), /name the version with --to/);
  await assert.rejects(rollback(opened, ioFor(c), { to: uuid(77) }), /not in deploys\.jsonl/);
  await rollback(opened, ioFor(c), { to: second });
  assert.equal(c.live, second);
  c.live = uuid(50); // someone deployed from elsewhere
  appendFileSync(join(folder, "deploys.jsonl"), `${JSON.stringify({ at: "t", commit: COMMIT, tag: "x", before: first, after: second })}\n`);
  await assert.rejects(rollback(opened, ioFor(c)), /not the last one deployed from this folder/);
  // A version from before a secret was set says what it lacks.
  c.live = second; delete c.versions.find((v) => v.id === first).secrets.APP_TOKEN;
  await assert.rejects(rollback(opened, ioFor(c)), /the rollback is done, and .* differs from the build in out\/: secret APP_TOKEN is missing/);
  assert.equal(c.live, first);
});

test("rollback: works after a failed build, with no build at all, and after an edit that was never built", async () => {
  const { c, folder, opened } = await created();
  const first = c.live;
  await deploy(opened, ioFor(c), { repo });
  const bad = c.live;
  const args = ["--copy=a00", `--folder=${folder}`, "--apply"];
  const back = async (note) => {
    c.calls.length = 0;
    const io = ioFor(c); delete io.apply;
    await rollbackMain(args, io);
    assert.equal(c.live, first);
    assert.ok(c.names().includes("rollback") && !c.names().includes("versions view"), "there is nothing to compare with");
    assert.ok(c.calls.every(({ cwd }) => cwd === join(folder, "out")), "no command reads a build's config");
    assert.ok(io.lines.some((l) => l.startsWith("note: no comparison with the build") && note.test(l)), io.lines.join("\n"));
    const lines = deploysOf(folder);
    assert.deepEqual([lines.at(-1).rollback, lines.at(-1).before, lines.at(-1).after], [true, bad, first]);
    // The bad version again, as if just deployed.
    c.live = bad;
    writeFileSync(join(folder, "deploys.jsonl"), lines.slice(0, 2).map((l) => `${JSON.stringify(l)}\n`).join(""));
  };
  // The operator's fix does not build, and the failed build took the manifest with it.
  const rules = join(folder, "rubric", "analyst-rules.md"), was = readFileSync(rules);
  rmSync(rules);
  await assert.rejects(buildStep(opened)(), /analyst-rules\.md is missing/);
  await back(/manifest\.json \(build first\) is missing/);
  writeFileSync(rules, was);
  // A switch changed since the build, and a list of sources that is half edited.
  await buildStep(opened)();
  editJson(join(folder, "copy.json"), (j) => { j.switches.RECS = "on"; });
  writeFileSync(join(folder, "sources.json"), "{ \"rows\": [");
  await back(/copy\.json changed after the build/);
  rmSync(join(folder, "out"), { recursive: true });
  await back(/is missing/);
  // Its own checks still stand.
  c.dbs.get("zenith-a00-news").db.exec("DROP TRIGGER copy_identity_no_update; UPDATE copy_identity SET copy_id = 'a99'");
  const io = ioFor(c); delete io.apply;
  await assert.rejects(rollbackMain(args, io), /sealed as a99's mirror/);
  assert.equal(c.live, bad);
});

test("the fence: no command names the main Zenith, and none runs outside the copy's out folder", () => {
  const folder = copyFolder("a00"), main = mainValues();
  const w = wranglerFor(openCopy({ copy: "a00", folder }), ioFor(cloud()));
  for (const id of main.ids) assert.throws(() => w(["d1", "execute", "x", "--command", `SELECT '${id}'`]), /main Zenith/);
  for (const n of main.names) assert.throws(() => w(["d1", "execute", n]), /main Zenith's/);
  for (const cwd of [folder, join(folder, "..", "x"), process.cwd(), join(folder, "outer")]) assert.throws(() => w(["d1", "list"], { cwd }), /only inside the copy's out/);
});

test("feed-admit: takes a copy made by the real create, build and deploy, and only while its running build is the one in out/", async () => {
  const { c, folder, opened } = await created();
  const config = join(tempDir(), "feed.toml");
  writeFileSync(config, 'name = "zenith-feed"\ndatabase_id = "11111111-2222-3333-4444-555555555555"\n');
  const db = feedDb();
  const run = (a) => { const at = (k) => a[a.indexOf(k) + 1];
    if (a.includes("--file")) { db.exec(readFileSync(at("--file"), "utf8")); return { ok: true, stdout: "" }; }
    return { ok: true, stdout: JSON.stringify([{ results: db.rows(at("--command")), success: true }]) }; };
  const admit = () => { const lines = []; const code = feedAdmit(["--copy=a00", `--folder=${folder}`, "--apply"], { run, config, log: (l) => lines.push(l), error: (l) => lines.push(l) }); return { code, text: lines.join("\n") }; };
  const listed = JSON.parse(readFileSync(join(folder, "out", "subscriptions.json"), "utf8"));
  const first = admit();
  assert.equal(first.code, 0, first.text);
  assert.ok(listed.length > 5);
  assert.deepEqual(db.rows("SELECT source_key FROM subscriptions WHERE status = 'active' ORDER BY source_key").map((r) => r.source_key), listed.map((r) => r.source_key).sort());

  // The feed then answers the copy's own token, with the row its source published.
  const { FEED_TOKEN } = JSON.parse(readFileSync(join(folder, "secrets.local.json"), "utf8"));
  const feed = { ...feedEnv({ copies: [] }), DB: db };
  addRow(feed, listed[0].source_key, { title: "TST news", first_seen: iso(Date.parse(listed[0].start_at) + 60_000) });
  const answer = await binding(feed, "a00").pull({ token: FEED_TOKEN, positions: {}, limit: 200 });
  assert.deepEqual([answer.copy, answer.sources.length, answer.rows.map((r) => r.title)], ["a00", listed.length, ["TST news"]]);
  assert.equal(db.rows("SELECT token_sha256 FROM feed_copies")[0].token_sha256, sha(FEED_TOKEN));

  // A newer build that was not deployed is refused, a deploy of it is enough, and a rollback to the older one is refused again.
  editJson(join(folder, "copy.json"), (j) => { j.switches.OWNER_GRADES = "off"; });
  const later = openCopy({ copy: "a00", folder });
  await buildStep(later)();
  assert.match(admit().text, /the build in out\/ is not the one deployed last: deploy it first/);
  await deploy(later, ioFor(c), { repo });
  assert.equal(admit().code, 0);
  await assert.rejects(rollback(later, ioFor(c)), /the rollback is done/); // and it says that out/ is another build
  assert.match(admit().text, /not the one deployed last/);
  await deploy(later, ioFor(c), { repo });
  assert.equal(admit().code, 0);
});
