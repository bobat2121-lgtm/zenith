// scripts/copy/release-all.mjs: a new version for every copy, test copies first, and one copy's own lists on the version it
// runs. The real build, migrate, deploy, publish and rollback scripts, on a throwaway repo with a few versions of this
// checkout, against the stand-in for Wrangler; nothing here reaches a network. The tests go on from one another.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { addAnalyst } from "../scripts/copy/add-analyst.mjs";
import { LOCK, OPS_FOLDER, openCopy, readDeploys } from "../scripts/copy/common.mjs";
import { create } from "../scripts/copy/create.mjs";
import { main as publishMain, packsOf, publish, savePack } from "../scripts/copy/publish.mjs";
import { NOT_MINE, codeOf, main, readRecord, settingsFor } from "../scripts/copy/release-all.mjs";
import { rollback } from "../scripts/copy/rollback.mjs";
import { smokeCopy } from "../scripts/copy/smoke.mjs";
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
const go = async (words, over = {}, options = {}) => {
  const io = ioFor(c, { ...over });
  if (over.apply === undefined) delete io.apply;
  asked = []; said = io.lines;
  try { return { code: await main([`--folder=${join(parent, OPS_FOLDER)}`, ...words], io, { repo, ask, ...(words.includes("--everyone") ? {} : { newsMonitor: beside.newsMonitor, feedConfig: beside.feedConfig }), ...options }), said }; }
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
  // a00, a99 and a02 have lists, a01 is blank. A source of a02 needs a website closed, as a company's e-mail list does. a99 is paused, and one database change ahead of the others.
  for (const [i, copy] of ["a00", "a99", "a01", "a02"].entries()) {
    mainAt("V2", copy === "a99" ? "V2" : "V1");
    F[copy] = bare(copy, { parent, name: FOLDERS[copy], from: copy === "a99" ? "a99" : "a00", sources: copy !== "a01", edit: (d) => {
      editJson(join(d, "copy.json"), (j) => { j.copy = copy; j.tick_offset_min = i + 1; j.origin = null; if (copy === "a99") j.paused = true; if (copy === "a02") { j.switches = { [OLD_NAME]: "40" }; j.never_open = ["closed.example.org"]; } });
      if (copy === "a02") editJson(join(d, "sources.json"), (s) => { s.rows[0].closed_site = "closed.example.org"; });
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
  rule("a02", "DRAFT-1: not finished."); editJson(join(F.a02, "copy.json"), (j) => { j.transcripts = "none"; }); // and a blank copy whose lists are being prepared
  mkdirSync(join(F.a01, "rubric")); writeFileSync(join(F.a01, "rubric", "analyst-rules.md"), "- DRAFT-2: not finished.\n");
  mainAt("V2");
  const was = filesOf(parent);
  assert.deepEqual(await go(["--everyone"], { run: () => assert.fail("ran a command") }), { code: 0, said });
  assert.equal(filesOf(parent), was);
  const [v1, v2] = [V.V1.slice(0, 7), V.V2.slice(0, 7)];
  for (const l of [`version ${v2} for a00, a99, a01, a02. The main Zenith is not touched`, `a00: test copy; ${v1} -> ${v2}`, `a99: test copy, paused; runs ${v2} already, so it is only checked`, `a01: analyst's copy, blank; ${v1} -> ${v2}`,
    "  stays in its folder, not live: lists that are being prepared", `a02: analyst's copy; ${v1} -> ${v2}`, "  stays in its folder, not live: 2 unpublished changes"]) assert.ok(said.includes(l), `${l}\n${said.join("\n")}`);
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
  assert.deepEqual([readDeploys(F.a02).at(-1).settings.transcripts, opened("a02").config.transcripts], [null, "none"], "a drafted setting of any kind stays in the folder");
  assert.equal(opened("a99").config.paused, true);
  assert.deepEqual(beside.feed.rows("SELECT * FROM subscriptions"), [], "neither the feed nor the pool hears of a release");
  const record = readRecord(parent);
  assert.deepEqual(Object.values(record).map((r) => [r.commit, r.checked]), Array(4).fill([V.V2, true]));
  assert.deepEqual([record.a01.lists, record.a02.lists, record.a02.version, record.a99.paused], ["blank", "20261201T000000Z", live("a02").id, true]);
  assert.ok(!existsSync(join(parent, OPS_FOLDER, LOCK)));

  // Again: nothing to do but to look. The draft in a02 leaves it out of nothing.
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
  editJson(join(F.a02, "copy.json"), (j) => { delete j.switches[OLD_NAME]; j.switches[NEW_NAME] = "40"; j.switches.ASK = "off"; delete j.transcripts; });
  assert.equal((await go(["--everyone", "--apply"])).code, 0, said.join("\n"));
  says(new RegExp(`setting: ${OLD_NAME} is gone, ${NEW_NAME}="40" from its copy\\.json takes its place`));
  assert.deepEqual([runs("a02"), live("a02").vars[NEW_NAME], live("a02").vars.ASK, rulesIn("a02")], ["V3", "40", "on", ""], "only the new name was taken from there");
  assert.equal(packsOf(F.a02).length, 2, "the set with the new name is the good one now");
  const list = [{ name: "NEW", kind: "var" }], before = [{ name: "OLD", kind: "var" }];
  assert.deepEqual(settingsFor("a07", { OLD: "1" }, {}, { list, before }), { switches: {}, moved: "OLD is gone, and nothing takes its place" });
  assert.throws(() => settingsFor("a07", { OLD: "1" }, { NEW: "1", OTHER: "on" }, { list: [...list, { name: "OTHER", kind: "var" }], before }), /OLD is gone in this version, and its copy\.json sets NEW and OTHER, which are all new: nobody can say which takes its place/);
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

const lineOf = (k) => JSON.parse(readFileSync(join(parent, OPS_FOLDER, "releases.json"), "utf8")).copies[k];
const backTo = (k, name, how, to = "") => { const i = said.findIndex((l) => l === `  node scripts/copy/rollback.mjs --copy=${k} --folder="<${k}'s folder>"${to && ` --to=${to}`} --apply`); assert.ok(i >= 0, said.join("\n")); assert.equal(said[i + 1], `  (back to ${V[name].slice(0, 7)}, ${how})`); };

test("everyone: an upload that went live before something failed is said and noted, and the way back is there", async () => {
  // Before that, a02 gets a source that the pool refuses, by hand: out/ then holds rows that nobody took. The list is put back.
  const list = join(F.a02, "sources.json"), was = readFileSync(list, "utf8");
  editJson(list, ({ rows }) => { rows.push({ ...rows.find((r) => r.list === "aux" && r.adapter === "rss"), endpoint: "https://held.example.com/feed.xml" }); });
  await assert.rejects(publish(opened("a02"), ioFor(c), { repo, ref: V.V4, add: ["feed", ...JSON.parse(was).rows.flatMap((r) => [r.entity])], newsMonitor: beside.newsMonitor, feedConfig: beside.feedConfig, ask }), /the pool refused 1 of/);
  writeFileSync(list, was);

  const { deploy: upload, "deployments status": status } = c.handlers, before = live("a00").id;
  let once = false;
  c.handlers.deploy = (...a) => { const v = upload(...a); once = true; return v; };
  c.handlers["deployments status"] = (...a) => { if (!once) return status(...a); once = false; return { status: 1, stdout: "", stderr: "fetch failed" }; };
  const r = await go(["--everyone", "--apply"]);
  Object.assign(c.handlers, { deploy: upload, "deployments status": status });
  assert.match(r.why, /^a00: cannot read the live version: fetch failed\. Nothing after it was touched$/);
  says(new RegExp(`^a02: analyst's copy; ${V.V3.slice(0, 7)} -> ${V.V4.slice(0, 7)}$`)); // not left out for what lies in its out/
  says(new RegExp(`^a00 runs ${V.V4.slice(0, 7)} now\\. To put it back:$`));
  backTo("a00", "V3", "which passed its checks");
  assert.deepEqual([runs("a00"), readDeploys(F.a00).at(-1).before], ["V4", before]);
  assert.deepEqual([lineOf("a00").version, lineOf("a00").checked, lineOf("a00").passed.at(-1)], [live("a00").id, false, before]);

  // With the real checks: the stand-in's Worker answers /health only, so a00 fails the others and nobody else is touched.
  const real = await go(["--everyone", "--apply"], {}, { ask: smokeCopy, minutes: 0 });
  assert.match(real.why, /^a00: it runs the new version, and a check fails/);
  says(/^pass {2}health/); says(/^FAIL {2}minute tick/);
  assert.equal(board(), "a00 V4, a99 V3, a01 V3, a02 V3");
});

test("everyone: the second copy fails, so no analyst gets it, and it says how to go back; the way back works", async () => {
  bad = (copy, id) => copy === "a99" && id === V.V4;
  const r = await go(["--everyone", "--apply"]);
  assert.match(r.why, /^a99: it runs the new version, and a check fails\. Nothing after it was touched$/);
  assert.equal(board(), "a00 V4, a99 V4, a01 V3, a02 V3");
  for (const l of [/^STOPPED at a99/, /^ {2}node scripts\/copy\/rollback\.mjs --copy=a99 --folder="<a99's folder>" --apply$/, /^a00 has .* and passed\. If it should go there too:$/, /^not touched: a01, a02$/]) says(l);
  assert.deepEqual([readRecord(parent).a99.checked, readRecord(parent).a01.commit], [false, V.V3]);
  backTo("a99", "V3", "which passed its checks");
  const good = readDeploys(F.a99).at(-1).before;

  // The repair fails there too: the way back is the version that passed, not the one just before.
  mainAt("V5");
  bad = (copy) => copy === "a99";
  assert.match((await go(["--everyone", "--apply"])).why, /^a99: /);
  backTo("a99", "V3", `the last one that passed its checks; ${V.V4.slice(0, 7)}, just before this one, did not`, good);
  backTo("a00", "V4", "which passed its checks");
  await rollback(opened("a99"), ioFor(c), { to: good, repo });
  assert.equal(board(), "a00 V5, a99 V3, a01 V3, a02 V3");
  bad = () => false;
});

test("everyone: cut off between the upload and its line, and started again; what runs beside it is refused, or not written over", async () => {
  const upload = c.handlers.deploy, lock = join(parent, OPS_FOLDER, LOCK);
  const uploads = c.uploads;
  let n = 0, off = false; // a00 has the version already; a99, then a01
  c.handlers.deploy = (...a) => { const out = upload(...a); if (++n === 2) { off = true; throw new Error(`power cut in ${F.a01}`); } return out; };
  const cut = await go(["--everyone", "--apply"], { run: (...a) => { if (off) throw new Error("no network"); return c.run(...a); } });
  assert.match(cut.why, /^power cut in a01's folder$/);
  c.handlers.deploy = upload;
  says(new RegExp(`^whether a01 runs ${V.V5.slice(0, 7)} now is not known: Cloudflare gives no answer\\. Running the same command again finds out`));
  assert.ok(!said.some((l) => /still runs its version from before/.test(l)));
  assert.ok(said.includes(`  node scripts/copy/rollback.mjs --copy=a01 --folder="<a01's folder>" --to=${readDeploys(F.a01).at(-1).after} --apply`), said.join("\n"));
  assert.deepEqual([lineOf("a01").version, lineOf("a01").checked], [null, false]);
  assert.equal(runs("a01"), undefined, "live, and in no line of its deploys.jsonl");
  writeFileSync(lock, String(process.pid));
  const refused = /another release, publish or setup runs at the moment/;
  assert.match((await go(["--everyone", "--apply"])).why, refused);
  await assert.rejects(publishMain(["--copy=a02", `--folder=${F.a02}`, "--apply"], { ...ioFor(c), cwd: F.a02 }), refused);
  await assert.rejects(addAnalyst({ copy: "a02", folder: F.a02, stage: "create" }, ioFor(c), { repo }), refused);
  writeFileSync(lock, String(spawnSync(process.execPath, ["-e", ""]).pid)); // a run that is gone
  // And while it checks a00, a02's own lists go live from another window, which looks at no lock.
  let other = async () => { other = null; rule("a02", "RULE-4: approved."); await publish(opened("a02"), ioFor(c), { repo, ref: V.V5, newsMonitor: beside.newsMonitor, feedConfig: beside.feedConfig, ask }); };
  const r = await go(["--everyone", "--apply"], {}, { ask: async (o) => { if (o.copy === "a00") await other?.(); return ask(o); } });
  assert.equal(r.code, 1, said.join("\n"));
  assert.match(said.at(-1), /^left out, without this version: a02: something else went live in it while this ran/);
  says(new RegExp(`^a02: analyst's copy; ${V.V3.slice(0, 7)} -> `)); // read before that publish
  assert.equal(rulesIn("a02"), "DRAFT-1 RULE-1 RULE-2 RULE-4", "the publish stands");
  assert.equal((await go(["--everyone", "--apply"])).code, 0, said.join("\n"));
  assert.equal(board(), "a00 V5, a99 V5, a01 V5, a02 V5");
  assert.deepEqual([c.uploads - uploads, readDeploys(F.a01).at(-1).before], [3, readDeploys(F.a01).at(-2).after], "a01 is not deployed twice, and its way back is known");
  assert.equal(rulesIn("a02"), "DRAFT-1 RULE-1 RULE-2 RULE-4", "a02 keeps the lists of its own publish");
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
  const good = live("a02").id;
  await go(["--only=a02"]);
  bad = (copy) => copy === "a02";
  assert.match((await go(["--only=a02", `--set=${/--set=([0-9a-f]{8})/.exec(said.at(-1))[1]}`, "--apply"])).why, /a check fails/);
  bad = () => false;
  says(/^a02 runs the new lists now, and they are not checked\. To put it back:$/);
  backTo("a02", "V5", "which passed its checks");
  assert.deepEqual([lineOf("a02").version, lineOf("a02").checked, lineOf("a02").passed.at(-1)], [live("a02").id, false, good], "the record says what runs");
  change("worker/src/domain.js", (s) => `${s}// V6\n`); commit("V6"); mainAt("V6");
  assert.equal((await go(["--everyone", "--apply"])).code, 1);
  assert.match(said.at(-1), /a02: it runs lists that never passed their checks, so they are no good set yet\. Finish that publish first \(--only=a02\)/);
  assert.equal(board(), "a00 V6, a99 V6, a01 V6, a02 V5");
  const [own, older] = [await codeOf(repo, V.V6), await codeOf(repo, V.V5)];
  older.done();
  assert.deepEqual([own.publish === publish, older.publish === publish], [true, false], "this checkout's scripts are V6's and not V5's");
  await go(["--only=a02"]);
  assert.equal((await go(["--only=a02", `--set=${/--set=([0-9a-f]{8})/.exec(said.at(-1))[1]}`, "--apply"])).code, 0, said.join("\n"));
  assert.deepEqual([runs("a02"), rulesIn("a02")], ["V5", "DRAFT-1 RULE-1 RULE-2 RULE-3 RULE-4"]);
});

test("everyone: a version that reads the same sources in another way needs a publish; when no made-up copy can take a version first, no analyst's copy is touched", async () => {
  // The version that the copies run made other rows of the same lists. (What builds in this test is this checkout's code.)
  const gen = "scripts/copy/gen-sources.mjs", was = readFileSync(join(repo, gen), "utf8");
  change(gen, (s) => s.replace('lane, origin: "onboarding", insider_buys', 'lane, origin: "made_up", insider_buys')); commit("V7"); mainAt("V7");
  assert.equal((await go(["--everyone", "--apply"])).code, 0, said.join("\n"));
  change(gen, () => was); commit("V8"); mainAt("V8");
  rule("a02", "RULE-5: not finished.");
  rmSync(join(F.a00, "packs"), { recursive: true });
  const r = await go(["--everyone", "--apply"]);
  assert.match(r.why, /no made-up copy \(a00, a99\) could take this version first/);
  assert.equal(board(), "a00 V7, a99 V7, a01 V7, a02 V7");
  says(/^a00: LEFT OUT, and it stays as it is: its first setup is not finished/);
  says(/^a99: LEFT OUT, and it stays as it is: this version reads the same sources in another way.*publish\.mjs from its folder$/);
  says(new RegExp(`^a02: LEFT OUT.* in another way.*there is 1 unpublished change: if it is not to go live too, first put back the lists it runs \\(packs/${packsOf(F.a02).at(-1).split(/[\\/]/).at(-1)}/from\\)$`));
});
