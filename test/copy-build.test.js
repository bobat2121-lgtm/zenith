// Building a private copy: the same commit and folder give the same files, nothing of the main Zenith is in them, and
// a folder that does not fit stops. Made-up copies only. Reading a commit's files is tested on a throwaway clone; the
// other tests build from the files of this worktree, so they test the code as it is now.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkBuild, mainValues, openCopy, sha256 } from "../scripts/copy/common.mjs";
import { buildCopy, commitFiles, commitOf, main, requireOwnCode } from "../scripts/copy/build.mjs";
import { COMMIT, REPO, builtCopy, copyFolder, dropTemp, editJson, tempDir, worktreeFiles, writePool } from "./helpers/copies.js";

after(dropTemp);
const git = (dir, ...args) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const read = (b, f) => readFileSync(join(b.dir, f), "utf8");

test("build: two builds in two folders are the same to the byte; one changed source, sheet or code line is not", async () => {
  const one = await builtCopy("a00"), two = await builtCopy("a00");
  assert.deepEqual(one.manifest, two.manifest);
  assert.deepEqual(readFileSync(join(one.folder, "out", "manifest.json")), readFileSync(join(two.folder, "out", "manifest.json")));
  for (const [f, sha] of Object.entries(one.manifest.files)) assert.equal(sha256(readFileSync(join(one.dir, f))), sha, f);
  const again = await buildCopy(one.opened, { files: worktreeFiles(), commit: COMMIT });
  assert.deepEqual(again.manifest, one.manifest, "a second build over the first");
  assert.deepEqual(readdirSync(join(one.folder, "out")).sort(), ["build", "lists", "manifest.json", "pool-rows.json", "subscriptions.json"]);

  const differ = (m) => [...new Set([...Object.keys(m.files), ...Object.keys(one.manifest.files)])].filter((f) => m.files[f] !== one.manifest.files[f]).sort();
  const source = await builtCopy("a00", { edit: (d) => editJson(join(d, "sources.json"), (s) => { s.rows[8].endpoint += "2"; }) });
  assert.deepEqual(differ(source.manifest), ["worker/src/aux-sources.json", "worker/src/covered.json", "worker/src/source-places.json"]);
  assert.equal(source.manifest.rubric_version, one.manifest.rubric_version);
  const sheet = await builtCopy("a00", { edit: (d) => { const f = join(d, "rubric", "companies", "TST.md"); writeFileSync(f, `${readFileSync(f, "utf8")}- One more line.\n`); } });
  assert.notEqual(sheet.manifest.rubric_version, one.manifest.rubric_version);
  assert.ok(differ(sheet.manifest).includes("rubric/companies/TST.md") && differ(sheet.manifest).includes("worker/src/rubric.generated.js"));
  const code = await builtCopy("a00", { files: { "worker/src/own-names.js": Buffer.concat([worktreeFiles()["worker/src/own-names.js"], Buffer.from("// x\n")]) } });
  assert.deepEqual(differ(code.manifest), ["worker/src/own-names.js"]);
});

test("build: nothing of the main Zenith is in it, and no time, path or machine name", async () => {
  const a = await builtCopy("a00"), b = await builtCopy("a99");
  const main = mainValues();
  const covered = JSON.parse(readFileSync(join(REPO, "worker", "src", "covered.json"), "utf8"));
  for (const c of [a, b]) {
    const files = Object.keys(c.manifest.files);
    const tops = [...new Set(files.map((f) => f.split("/")[0]))].sort();
    for (const t of tops) assert.ok(["package.json", "registry", "rubric", "rubric-template", "scripts", "worker"].includes(t), t);
    assert.deepEqual(files.filter((f) => f.startsWith("registry/")), ["registry/rivals.json"]);
    assert.deepEqual(files.filter((f) => f.startsWith("rubric/companies/")), Object.keys(JSON.parse(read(c, "rubric/own-names.json")).names).sort().map((t) => `rubric/companies/${t}.md`));
    assert.ok(!files.includes("rubric/analyst-rules.md"), "the rules go into the two rulebooks");
    for (const f of files) {
      const text = readFileSync(join(c.dir, f), "latin1");
      for (const id of main.ids) assert.ok(!text.includes(id), f);
      assert.ok(!text.includes(c.folder) && !text.includes(c.folder.replaceAll("\\", "/")), `${f} holds the folder's path`);
    }
    for (const f of ["covered.json", "aux-sources.json", "rubric.generated.js", "calendar.generated.js", "relations.generated.js", "segments.json", "grader-priority.json", "site-sources.json"]) {
      const text = read(c, `worker/src/${f}`);
      for (const t of covered.tickers) assert.ok(!new RegExp(`"${t.replace(".", "\\.")}"`).test(text), `${f} holds ${t}`);
    }
    assert.ok(!("time" in c.manifest));
    assert.deepEqual(Object.keys(c.manifest), ["copy", "commit", "rubric_version", "files"]);
    assert.match(read(c, "worker/src/copy-id.generated.js"), new RegExp(`BUILD_COPY_ID = "${c.copy}"`));
    assert.match(read(c, "rubric/core.md"), new RegExp(`made-up rule of ${c.copy}`));
  }
  // The shared company brings nothing over from the other copy.
  assert.deepEqual(Object.keys(JSON.parse(read(a, "registry/rivals.json"))), ["TST", "TSX"]);
  assert.notDeepEqual(JSON.parse(read(a, "registry/rivals.json")).TST, JSON.parse(read(b, "registry/rivals.json")).TST);
  assert.ok(!read(b, "rubric/companies/TST.md").includes("Toboggans") && !read(b, "worker/src/rubric.generated.js").includes("Toboggans"));
});

test("build: --empty is asked for by name, and a folder that does not fit stops with no manifest left", async () => {
  const empty = await builtCopy("a00", { empty: true });
  assert.equal(empty.manifest.rubric_version, "none");
  assert.deepEqual(empty.notes, ["--empty leaves out the 11 sources of sources.json"]);
  assert.deepEqual(JSON.parse(read(empty, "worker/src/covered.json")).tickers, []);
  assert.ok(checkBuild(empty.opened));

  const stop = async (edit, re, opts = {}) => {
    const b = await builtCopy("a00");
    edit(b.folder);
    const opened = openCopy({ copy: "a00", folder: b.folder });
    await assert.rejects(buildCopy(opened, { files: worktreeFiles(), commit: COMMIT, ...opts }), re);
    return b;
  };
  await stop((d) => rmSync(join(d, "rubric"), { recursive: true }), /built only with --empty/);
  await stop(() => {}, /--empty, but the folder has a rubric/, { empty: true });
  await stop((d) => rmSync(join(d, "out", "pool-rows.json")), /pool-rows\.json is missing/);
  await stop((d) => editJson(join(d, "sources.json"), (s) => { s.rows.pop(); }), /changed after out\/pool-rows\.json/);
  // What no pool row holds: the words a source is filtered by, and the dates the feed keeps.
  const PRESS = 6;
  for (const terms of [["Samplex"], null]) await stop((d) => editJson(join(d, "sources.json"), (s) => { s.rows[PRESS].terms = terms; }), /changed after out\/subscriptions\.json .*run gen-sources\.mjs/);
  await stop((d) => rmSync(join(d, "out", "subscriptions.json")), /subscriptions\.json is missing/);
  await stop((d) => editJson(join(d, "out", "subscriptions.json"), (s) => { s[0].copy_id = "a99"; }), /changed after out\/subscriptions\.json/);
  const dated = await builtCopy("a00");
  editJson(join(dated.folder, "out", "subscriptions.json"), (s) => { for (const r of s) r.start_at = r.subscribed_at = "2027-01-01T00:00:00.000Z"; });
  assert.ok(await buildCopy(dated.opened, { files: worktreeFiles(), commit: COMMIT }), "a source added later has its own dates");
  for (const [edit, re] of [
    [(d) => rmSync(join(d, "rubric", "analyst-rules.md")), /analyst-rules\.md is missing/],
    [(d) => rmSync(join(d, "rubric", "companies", "TSX.md")), /no sheet for TSX/],
    [(d) => writeFileSync(join(d, "rubric", "core.md"), "# mine\n"), /core\.md comes from the template/],
    [(d) => { const f = join(d, "rubric", "companies", "TSX.md"); writeFileSync(f, readFileSync(f, "utf8").replace(/^open_items:\n.*\n/m, "")); }, /build-rubric\.mjs refused the rubric/],
  ]) {
    const b = await stop(edit, re);
    assert.ok(!existsSync(join(b.folder, "out", "manifest.json")), "an old build never deploys after a failed one");
    assert.ok(!existsSync(join(b.folder, "out", "build.next")) && !existsSync(join(b.folder, "out", "lists.next")));
    assert.throws(() => checkBuild(b.opened), /manifest/);
  }
  const rules = await builtCopy("a00", { edit: (d) => writeFileSync(join(d, "rubric", "analyst-rules.md"), "") });
  assert.match(rules.manifest.rubric_version, /^r-/, "an empty rules file means none");
});

test("build: the finished build is checked: a changed, missing or added file, another copy's, or a later copy.json", async () => {
  const b = await builtCopy("a00");
  assert.deepEqual(checkBuild(b.opened).manifest, b.manifest);
  mkdirSync(join(b.dir, "worker", ".wrangler"));
  writeFileSync(join(b.dir, "worker", ".wrangler", "state"), "x");
  assert.ok(checkBuild(b.opened), "Wrangler's own folder is not part of the build");
  const f = join(b.dir, "worker", "src", "main.js"), was = readFileSync(f);
  writeFileSync(f, `${was}\n`);
  assert.throws(() => checkBuild(b.opened), /1 files differ, first worker\/src\/main\.js/);
  rmSync(f);
  assert.throws(() => checkBuild(b.opened), /1 files differ/);
  writeFileSync(f, was);
  writeFileSync(join(b.dir, "worker", "src", "extra.js"), "");
  assert.throws(() => checkBuild(b.opened), /extra\.js/);
  rmSync(join(b.dir, "worker", "src", "extra.js"));
  assert.throws(() => checkBuild({ ...b.opened, copy: "a99" }), /a00's build, not a99's/);
  assert.throws(() => checkBuild({ ...b.opened, config: { ...b.opened.config, tick_offset_min: 2 } }), /copy\.json changed after the build/);
  assert.throws(() => checkBuild({ ...b.opened, config: { ...b.opened.config, never_open: ["wire.example.org"] } }), /never_open in copy\.json changed after the build/);
});

test("build: what the copy never opens is in its bundle, and a version that knows no such list is refused", async () => {
  const edit = (d) => { editJson(join(d, "copy.json"), (j) => { j.never_open = ["wire.example.org"]; }); editJson(join(d, "sources.json"), (l) => { l.rows[1].headline_only = true; }); };
  const b = await builtCopy("a00", { edit }), file = readFileSync(join(b.dir, "worker", "src", "no-open.generated.js"), "utf8");
  assert.match(file, /export const NO_OPEN = \{"hosts":\["wire\.example\.org"\],"sources":\["src_7848e97e4993"\]\};/);
  assert.ok(checkBuild(b.opened));
  assert.match(readFileSync(join((await builtCopy("a00")).dir, "worker", "src", "no-open.generated.js"), "utf8"), /\{"hosts":\[\],"sources":\[\]\}/);
  const { "worker/src/no-open.js": gone, ...files } = worktreeFiles();
  await assert.rejects(buildCopy(b.opened, { files, commit: COMMIT }), /this version of the program opens every page/);
});

test("build: a setting the code reads and the list lacks stops the build", async () => {
  const files = { "worker/src/own-names.js": Buffer.concat([worktreeFiles()["worker/src/own-names.js"], Buffer.from("export const odd = (env) => env.UNLISTED_SWITCH;\n")]) };
  await assert.rejects(builtCopy("a00", { files }), /reads UNLISTED_SWITCH/);
});

test("the commit's files are read from git, whatever the checkout holds, and only its own code builds", async () => {
  const clone = join(tempDir("zenith-clone-"), "clone");
  // A clone of made-up content, so the test does not depend on what is committed here yet.
  mkdirSync(clone);
  git(clone, "init", "-q");
  const put = (f, data) => { mkdirSync(join(clone, f, ".."), { recursive: true }); writeFileSync(join(clone, f), data); };
  const content = { "package.json": "{}\n", "worker/src/a.js": "export const a = 1;\r\nconst b = 'é';\n", "worker/src/empty.js": "", "worker/copy-switches.json": "[]\n", "worker/src/domain.js": "//\n",
    "worker/picture.png": Buffer.from([0x89, 0x50, 0, 10, 13, 10, 255]), "scripts/copy/build.mjs": "// one\n", "rubric-template/core.md": "# x\n", "rubric/core.md": "# the main one\n", "README.md": "x\n",
    "registry/rivals.json": "{}\n", "grader/x": "x\n", "test/x": "x\n", "app/x": "x\n", "docs/worker/x": "x\n" };
  for (const [f, d] of Object.entries(content)) put(f, d);
  git(clone, "config", "core.autocrlf", "false");
  git(clone, "add", "-A");
  git(clone, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "one");
  const commit = commitOf(clone, "HEAD");
  assert.equal(commit, git(clone, "rev-parse", "HEAD"));
  requireOwnCode(clone, commit);
  const want = Object.fromEntries(Object.entries(content).filter(([f]) => !/^(rubric|registry|grader|test|app|docs)\/|^README/.test(f)).map(([f, d]) => [f, Buffer.from(d)]));
  const same = () => { const got = commitFiles(clone, commit); assert.deepEqual(Object.keys(got).sort(), Object.keys(want).sort()); for (const f of Object.keys(want)) assert.deepEqual(got[f], want[f], f); };
  same();

  put("worker/src/a.js", "changed\n"); put("worker/src/new.js", "new\n"); rmSync(join(clone, "package.json"));
  same();
  requireOwnCode(clone, commit); // the Worker's code is taken from the commit, so an edit there changes nothing
  put("scripts/copy/build.mjs", "// two\n");
  assert.throws(() => requireOwnCode(clone, commit), /not the commit's own \(scripts\/copy\/build\.mjs\)/);
  put("scripts/copy/build.mjs", "// one\n"); put("scripts/copy/new.mjs", "//\n");
  assert.throws(() => requireOwnCode(clone, commit), /scripts\/copy\/new\.mjs/);
  rmSync(join(clone, "scripts", "copy", "new.mjs")); put("worker/copy-switches.json", "[1]\n");
  assert.throws(() => requireOwnCode(clone, commit), /copy-switches\.json/);
  assert.throws(() => commitOf(clone, "no-such-ref"), /no commit no-such-ref/);
});

test("the commit's files of this repo come back byte for byte from a shared clone with an edited checkout", async () => {
  const clone = join(tempDir("zenith-clone-"), "clone");
  const head = git(REPO, "rev-parse", "HEAD");
  execFileSync("git", ["clone", "-q", "--shared", "--no-checkout", "--no-tags", REPO, clone], { stdio: "ignore" });
  git(clone, "checkout", "-q", "--detach", head);
  const one = commitFiles(clone, head);
  // Nothing else of this repo goes into a copy's folder, named here and not read from the build's own pattern.
  const all = git(clone, "ls-tree", "-r", "--name-only", head).split("\n");
  for (const top of ["registry/", "grader/", "rubric/", "test/", "app/"]) assert.ok(all.some((f) => f.startsWith(top)), top);
  assert.deepEqual(Object.keys(one).filter((f) => !/^(worker|scripts|rubric-template)\//.test(f)), ["package.json"]);
  writeFileSync(join(clone, "worker", "src", "index.js"), "edited\n");
  writeFileSync(join(clone, "worker", "src", "added.js"), "added\n");
  const two = commitFiles(clone, head);
  assert.deepEqual(Object.keys(one), Object.keys(two));
  for (const f of Object.keys(one)) assert.ok(one[f].equals(two[f]), f);
  assert.ok(!two["worker/src/added.js"] && two["worker/src/index.js"].length > 10_000);
  const sha = git(clone, "rev-parse", `${head}:worker/src/index.js`);
  assert.equal(execFileSync("git", ["-C", clone, "hash-object", "--no-filters", "--stdin"], { input: two["worker/src/index.js"], encoding: "utf8" }).trim(), sha);
});

test("build.mjs: the command needs a copy and a folder, and refuses an argument it does not know", async () => {
  const io = { log: () => {} };
  await assert.rejects(main([], io), /--copy/);
  await assert.rejects(main(["--copy=a00"], io), /--folder/);
  await assert.rejects(main(["--copy=a00", `--folder=${copyFolder("a00")}`, "--emtpy"], io), /unknown argument/);
  await assert.rejects(main(["--copy=a00", `--folder=${copyFolder("a00")}`, "--commit=no-such-ref"], io), /no commit/);
  assert.ok(writePool("a00", copyFolder("a00")));
});
