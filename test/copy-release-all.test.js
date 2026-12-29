// scripts/copy/release-all.mjs: a new version for every copy, test copies first, and one copy's own lists on the version it
// runs. The real build, migrate, deploy, publish and rollback scripts, on a throwaway repo with a few versions of this
// checkout, against the stand-in for Wrangler; nothing here reaches a network. The tests go on from one another.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { OPS_FOLDER, openCopy, readDeploys } from "../scripts/copy/common.mjs";
import { create } from "../scripts/copy/create.mjs";
import { packsOf, publish, savePack } from "../scripts/copy/publish.mjs";
import { LOCK, NOT_MINE, codeOf, main, readRecord, settingsFor } from "../scripts/copy/release-all.mjs";
import { rollback } from "../scripts/copy/rollback.mjs";
import { bare, besideCopies, cloud, ioFor } from "./helpers/copy-cloud.js";
import { REPO, dropTemp, editJson, tempDir, worktreeFiles } from "./helpers/copies.js";

after(dropTemp);

// --- A repo with versions of this checkout: V1 as it is; V2 a new text in the template and a database change; V3 a setting
// with a new name; V4 and V5 a line of code each.
const V = {}, repo = tempDir("zenith-repo-");
const git = (...a) => execFileSync("git", ["-C", repo, ...a], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const change = (f, fn) => { const p = join(repo, f), was = existsSync(p) ? readFileSync(p, "utf8") : "", now = fn(was); assert.notEqual(now, was, f); mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, now); };
const commit = (name) => { git("add", "-A"); git("commit", "-q", "-m", name); V[name] = git("rev-parse", "HEAD"); };
// main is at this version, and the checkout too. at: another one for the checkout.
const mainAt = (name, at = name) => { git("update-ref", "refs/remotes/origin/main", V[name]); git("checkout", "-q", "--detach", V[at]); };
const NEW_SQL = "9001_example.sql", OLD_NAME = "GRADER_FIRE_PER_DAY", NEW_NAME = "GRADER_FIRE_DAILY";

const FOLDERS = { a01: "first-analyst", a02: "second-analyst" };
const parent = tempDir(), c = cloud(), beside = besideCopies(c), F = {};
let bad = () => false, asked = [];
// The checks' answer, made up: right unless bad(copy, commit of its build).
const ask = async (o) => {
  const { commit: id, rubric_version: rubric } = JSON.parse(readFileSync(join(o.folder, "out", "manifest.json"), "utf8")), wrong = bad(o.copy, id);
  asked.push(`${o.copy} ${Object.keys(V).find((k) => V[k] === id)}`);
  assert.equal(rubric === "none", o.copy === "a01");
  return { passed: wrong ? 0 : 1, failed: wrong ? 1 : 0, results: [{ name: "minute tick", ok: !wrong, why: wrong ? "made up" : null }] };
};
const opened = (copy) => openCopy({ copy, folder: F[copy] });
const live = (copy) => c.versions.find((v) => v.id === c.lives[opened(copy).config.worker]);
const runs = (copy) => { const id = readDeploys(F[copy]).findLast((d) => d.after === live(copy).id && !d.rollback)?.commit; return Object.keys(V).find((k) => V[k] === id); };
const board = () => Object.keys(F).map((k) => `${k} ${runs(k)}`).join(", ");
const rules = new Map(); // of each uploaded version, the made-up rules it holds
const rulesIn = (copy) => rules.get(live(copy).id);
const applied = (copy) => c.dbs.get(`zenith-${copy}-db`).db.rows("SELECT name FROM d1_migrations").some((r) => r.name === NEW_SQL);
const rule = (copy, text) => appendFileSync(join(F[copy], "rubric", "analyst-rules.md"), `- ${text}\n`);
const filesOf = (dir) => readdirSync(dir, { recursive: true }).map(String).sort().join("\n");

let said = [];
// The command as it is typed, from zenith-ops. -> { code, why, said }
const go = async (words, over = {}) => {
  const io = ioFor(c, { ...over });
  if (over.apply === undefined) delete io.apply;
  asked = []; said = io.lines;
  try { return { code: await main([`--folder=${join(parent, OPS_FOLDER)}`, ...words], io, { repo, ask, ...(words.includes("--everyone") ? {} : { newsMonitor: beside.newsMonitor, feedConfig: beside.feedConfig }) }), said }; }
  catch (e) { return { why: e.message, said }; }
  finally { for (const l of io.lines) for (const n of Object.values(FOLDERS)) assert.ok(!l.includes(n), `a folder's name is said: ${l}`); }
};
const says = (re) => assert.ok(said.some((l) => re.test(l)), `${re}\n${said.join("\n")}`);

before(async () => {
  for (const [p, data] of Object.entries(worktreeFiles())) { mkdirSync(dirname(join(repo, p)), { recursive: true }); writeFileSync(join(repo, p), data); }
  git("init", "-q");
  for (const [k, v] of [["user.name", "t"], ["user.email", "t@example.com"], ["core.autocrlf", "false"]]) git("config", k, v);
  for (const f of execFileSync("git", ["-C", REPO, "ls-files", "feed"], { encoding: "utf8" }).trim().split("\n")) change(f, () => readFileSync(join(REPO, f), "utf8"));
  commit("V1");
  change("rubric-template/core.md", (s) => s.replace(/^## 12\./m, "A made-up line of the second version.\n\n## 12."));
  change(`worker/migrations/${NEW_SQL}`, () => "CREATE TABLE example_note (id INTEGER PRIMARY KEY, text TEXT);\n");
  commit("V2");
  change("worker/copy-switches.json", (s) => s.replace(`"${OLD_NAME}"`, `"${NEW_NAME}"`));
  change("worker/src/grader-fire.js", (s) => s.replaceAll(OLD_NAME, NEW_NAME));
  commit("V3");
  for (const n of ["V4", "V5"]) { change("worker/src/domain.js", (s) => `${s}// ${n}\n`); commit(n); }

  const upload = c.handlers.upload;
  c.handlers.upload = (args, cwd) => { const v = upload(args, cwd); rules.set(v.id, [...new Set(readFileSync(join(cwd, "src", "rubric.generated.js"), "utf8").match(/(?:RULE|DRAFT)-\d/g) ?? [])].sort().join(" ")); return v; };
  // a00, a99 and a02 have lists, a01 is blank. a99 is paused, and one database change ahead of the others.
  for (const [i, copy] of ["a00", "a99", "a01", "a02"].entries()) {
    mainAt("V2", copy === "a99" ? "V2" : "V1");
    F[copy] = bare(copy, { parent, name: FOLDERS[copy], from: copy === "a99" ? "a99" : "a00", sources: copy !== "a01", edit: (d) => {
      editJson(join(d, "copy.json"), (j) => { j.copy = copy; j.tick_offset_min = i + 1; j.origin = null; if (copy === "a99") j.paused = true; if (copy === "a02") j.switches = { [OLD_NAME]: "40" }; });
      if (copy === "a01") { rmSync(join(d, "rubric"), { recursive: true }); writeFileSync(join(d, "sources.json"), '{"rows":[]}'); }
      else if (i > 1) for (const t of ["TST", "TSX"]) appendFileSync(join(d, "rubric", "companies", `${t}.md`), `- A made-up note of ${copy}.\n`);
    } });
    const o = opened(copy);
    await create(o, ioFor(c), { repo, empty: copy === "a01" });
    if (copy !== "a01") savePack(o, Date.parse("2026-12-01T00:00:00Z"));
  }
  assert.equal(board(), "a00 V1, a99 V2, a01 V1, a02 V1");
});

test("the three uses: the main Zenith is not its job, and nothing is guessed", async () => {
  const never = { run: () => assert.fail("ran a command") };
  assert.deepEqual((await go(["--mine", "--apply"], never)).why, NOT_MINE);
  for (const [words, re] of [[[], /say what this update is: --everyone .* or --only=<id>/], [["--everyone", "--only=a00"], /say what this update is/], [["--only=zenith"], /is a copy's id/], [["--copy=a00", "--everyone"], /one copy is --only/],
    [["--only=a00", "--commit=HEAD"], /--commit does not go with --only: that copy stays on the version it runs/], [["--everyone", "--add=x"], /--add does not go with --everyone/], [["--only=a07"], /there is no copy a07/]]) assert.match((await go(words, never)).why, re);
});

test("everyone: a dry run says who gets what and changes nothing", async () => {
  rule("a02", "DRAFT-1: not finished."); // and a blank copy whose lists are being prepared
  mkdirSync(join(F.a01, "rubric")); writeFileSync(join(F.a01, "rubric", "analyst-rules.md"), "- DRAFT-2: not finished.\n");
  mainAt("V2");
  const was = filesOf(parent);
  assert.deepEqual(await go(["--everyone"], { run: () => assert.fail("ran a command") }), { code: 0, said });
  assert.equal(filesOf(parent), was);
  const [v1, v2] = [V.V1.slice(0, 7), V.V2.slice(0, 7)];
  for (const l of [`version ${v2} for a00, a99, a01, a02. The main Zenith is not touched`, `a00: test copy; ${v1} -> ${v2}`, `a99: test copy, paused; runs ${v2} already, so it is only checked`, `a01: analyst's copy, blank; ${v1} -> ${v2}`,
    "  stays in its folder, not live: lists that are being prepared", `a02: analyst's copy; ${v1} -> ${v2}`, "  stays in its folder, not live: 1 unpublished change"]) assert.ok(said.includes(l), `${l}\n${said.join("\n")}`);
  assert.equal(said.filter((l) => l.startsWith(`  database changes since its version: ${NEW_SQL}. A backup first is backup.mjs`)).length, 3, "all but a99");
  assert.equal(said.at(-1), "nothing ran (--apply)");
});

test("everyone: all get it, the made-up copies first; drafts stay drafts, a blank copy stays blank, each gets the database changes it lacks", async () => {
  c.calls.length = 0;
  assert.equal((await go(["--everyone", "--apply"])).code, 0, said.join("\n"));
  assert.equal(board(), "a00 V2, a99 V2, a01 V2, a02 V2");
  assert.deepEqual(asked, ["a00 V2", "a99 V2", "a01 V2", "a02 V2"]);
  assert.deepEqual(c.calls.filter(({ cmd }) => cmd[1] === "migrations").map(({ cmd }) => cmd[3]), ["zenith-a00-db", "zenith-a01-db", "zenith-a02-db"]);
  assert.ok(Object.keys(F).every(applied));
  assert.deepEqual([rulesIn("a02"), rulesIn("a01"), live("a01").rubric], ["", "", "none"]);
  assert.match(readFileSync(join(F.a02, "rubric", "analyst-rules.md"), "utf8"), /DRAFT-1/);
  assert.equal(opened("a99").config.paused, true);
  assert.deepEqual(beside.feed.rows("SELECT * FROM subscriptions"), [], "neither the feed nor the pool hears of a release");
  const record = readRecord(parent);
  assert.deepEqual(Object.values(record).map((r) => [r.commit, r.checked]), Array(4).fill([V.V2, true]));
  assert.deepEqual([record.a01.lists, record.a02.lists, record.a02.version, record.a99.paused], ["blank", "20261201T000000Z", live("a02").id, true]);
  assert.ok(!existsSync(join(parent, OPS_FOLDER, LOCK)));

  // Again: nothing to do but to look.
  const uploads = c.uploads;
  assert.equal((await go(["--everyone", "--apply"])).code, 0);
  assert.deepEqual([c.uploads, asked.length], [uploads, 4]);
});

test("everyone: a renamed setting that one copy has set leaves out that copy alone, by name, until its copy.json is right", async () => {
  mainAt("V3");
  assert.equal((await go(["--everyone", "--apply"])).code, 1);
  assert.equal(board(), "a00 V3, a99 V3, a01 V3, a02 V2");
  const re = new RegExp(`a02: it sets ${OLD_NAME} to "40", and this version has no setting of that name any more\\. New in this version: ${NEW_NAME}\\. Put the new name into a02's copy\\.json`);
  assert.match(said.at(-1), re);
  editJson(join(F.a02, "copy.json"), (j) => { delete j.switches[OLD_NAME]; j.switches[NEW_NAME] = "40"; j.switches.ASK = "off"; });
  assert.equal((await go(["--everyone", "--apply"])).code, 0, said.join("\n"));
  says(new RegExp(`setting: ${OLD_NAME} is gone, ${NEW_NAME}="40" from its copy\\.json takes its place`));
  assert.deepEqual([runs("a02"), live("a02").vars[NEW_NAME], live("a02").vars.ASK, rulesIn("a02")], ["V3", "40", "on", ""], "only the new name was taken from there");
  assert.equal(packsOf(F.a02).length, 2, "the set with the new name is the good one now");
  const list = [{ name: "NEW", kind: "var" }], before = [{ name: "OLD", kind: "var" }];
  assert.deepEqual(settingsFor("a07", { OLD: "1" }, {}, { list, before }), { switches: {}, moved: "OLD is gone, and nothing takes its place" });
});

test("one copy: its own lists on the version it runs, although a newer one is on main; and only what somebody has looked at", async () => {
  mainAt("V4");
  const others = () => JSON.stringify(["a00", "a99", "a01"].map((k) => [live(k).id, filesOf(F[k])])), was = others();
  editJson(join(F.a02, "copy.json"), (j) => { delete j.switches.ASK; });
  rule("a02", "RULE-1: approved.");
  assert.match((await go(["--only=a02", "--apply"])).why, /the lists in a02's folder are a draft until somebody has looked at them: run this without --apply first/);
  assert.equal((await go(["--only=a02"], { run: () => assert.fail("ran a command") })).code, 0, said.join("\n"));
  says(/^changed {2}file analyst-rules\.md$/);
  const set = /--set=([0-9a-f]{8}) --apply$/.exec(said.at(-1))[1];
  rule("a02", "RULE-2: added since.");
  assert.match((await go(["--only=a02", `--set=${set}`, "--apply"])).why, /a02's lists are not the ones that were looked at/);
  await go(["--only=a02"]);
  const now = /--set=([0-9a-f]{8})/.exec(said.at(-1))[1];
  assert.equal((await go(["--only=a02", `--set=${now}`, "--apply"])).code, 0, said.join("\n"));
  assert.deepEqual([runs("a02"), rulesIn("a02"), others()], ["V3", "DRAFT-1 RULE-1 RULE-2", was]);
  assert.ok(!said.some((l) => /the program itself changes/.test(l)));
  assert.deepEqual([readRecord(parent).a02.commit, readRecord(parent).a02.lists], [V.V3, packsOf(F.a02).at(-1).split(/[\\/]/).at(-1)]);
  assert.match((await go(["--only=a01"])).why, /a01 is blank, so there is no set of lists to change yet: add-analyst\.mjs/);
});

test("everyone: the second copy fails, so no analyst gets it, and it says how to go back; the way back works", async () => {
  bad = (copy, id) => copy === "a99" && id === V.V4;
  const r = await go(["--everyone", "--apply"]);
  assert.match(r.why, /^a99: it runs the new version, and a check fails\. Nothing after it was touched$/);
  assert.equal(board(), "a00 V4, a99 V4, a01 V3, a02 V3");
  for (const l of [/^STOPPED at a99/, /^ {2}node scripts\/copy\/rollback\.mjs --copy=a99 --folder="<a99's folder>" --apply$/, /^a00 has .* and passed\. If it should go there too:$/, /^not touched: a01, a02$/]) says(l);
  assert.deepEqual([readRecord(parent).a99.checked, readRecord(parent).a01.commit], [false, V.V3]);
  await rollback(opened("a99"), ioFor(c), { repo });
  assert.equal(board(), "a00 V4, a99 V3, a01 V3, a02 V3");
  bad = () => false;
});

test("everyone: cut off between the upload and its line, and started again; a run beside it is refused", async () => {
  mainAt("V5");
  const upload = c.handlers.deploy, lock = join(parent, OPS_FOLDER, LOCK);
  const uploads = c.uploads;
  let n = 0;
  c.handlers.deploy = (...a) => { const out = upload(...a); if (++n === 3) throw new Error(`power cut in ${F.a01}`); return out; };
  const cut = await go(["--everyone", "--apply"]);
  assert.match(cut.why, /^power cut in a01's folder$/);
  c.handlers.deploy = upload;
  assert.equal(runs("a01"), undefined, "live, and in no line of its deploys.jsonl");
  writeFileSync(lock, String(process.pid));
  assert.match((await go(["--everyone", "--apply"])).why, /another release runs at the moment/);
  writeFileSync(lock, String(spawnSync(process.execPath, ["-e", ""]).pid)); // a run that is gone
  assert.equal((await go(["--everyone", "--apply"])).code, 0, said.join("\n"));
  assert.equal(board(), "a00 V5, a99 V5, a01 V5, a02 V5");
  assert.deepEqual([c.uploads - uploads, readDeploys(F.a01).at(-1).before], [4, readDeploys(F.a01).at(-2).after], "a01 is not deployed twice, and its way back is known");
  assert.equal(rulesIn("a02"), "DRAFT-1 RULE-1 RULE-2", "a02 keeps the lists of its own publish");
  assert.ok(!existsSync(lock));
});

test("everyone: code that is not committed, or not on main, stops all; lists that never passed their checks leave out their copy", async () => {
  const uploads = c.uploads;
  mainAt("V4", "V5");
  assert.match((await go(["--everyone", "--commit=HEAD", "--apply"])).why, /is not on origin\/main/);
  mainAt("V5");
  change("scripts/copy/build.mjs", (s) => `${s}// not committed\n`);
  assert.match((await go(["--everyone", "--apply"])).why, /the build scripts here are not the commit's own \(scripts\/copy\/build\.mjs\)/);
  git("checkout", "-q", "--", ".");
  assert.equal(c.uploads, uploads);

  // a02's own publish goes live and fails a check: no good set holds those lists.
  rule("a02", "RULE-3: fails.");
  bad = (copy) => copy === "a02";
  await assert.rejects(publish(opened("a02"), ioFor(c), { repo, ref: V.V5, newsMonitor: beside.newsMonitor, feedConfig: beside.feedConfig, ask }), /a check fails/);
  bad = () => false;
  change("worker/src/domain.js", (s) => `${s}// V6\n`); commit("V6"); mainAt("V6");
  assert.equal((await go(["--everyone", "--apply"])).code, 1);
  assert.match(said.at(-1), /a02: it runs lists that never passed their checks, so they are no good set yet\. Finish that publish first \(--only=a02\)/);
  assert.equal(board(), "a00 V6, a99 V6, a01 V6, a02 V5");
  const [own, older] = [await codeOf(repo, V.V6), await codeOf(repo, V.V5)];
  older.done();
  assert.deepEqual([own.publish === publish, older.publish === publish], [true, false], "this checkout's scripts are V6's and not V5's");
  await go(["--only=a02"]);
  assert.equal((await go(["--only=a02", `--set=${/--set=([0-9a-f]{8})/.exec(said.at(-1))[1]}`, "--apply"])).code, 0, said.join("\n"));
  assert.deepEqual([runs("a02"), rulesIn("a02")], ["V5", "DRAFT-1 RULE-1 RULE-2 RULE-3"]);
});

test("everyone: when no made-up copy can take a version first, no analyst's copy is touched; a version that reads the same sources in another way needs a publish", async () => {
  editJson(join(F.a02, "out", "pool-rows.json"), (rows) => { rows[0].lane = "made_up"; }); // as a version with other lanes finds it
  for (const k of ["a00", "a99"]) rmSync(join(F[k], "packs"), { recursive: true });
  const r = await go(["--everyone", "--apply"]);
  assert.match(r.why, /no made-up copy \(a00, a99\) could take this version first/);
  assert.equal(runs("a02"), "V5");
  says(/^a00: LEFT OUT, and it stays as it is: its first setup is not finished/);
  says(/^a02: LEFT OUT, and it stays as it is: this version reads the same sources in another way.*publish\.mjs from its folder$/);
});
