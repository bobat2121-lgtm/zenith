// Where the copies lie: a folder of any name for an analyst's copy, zenith-ops beside it with the made-up copies, the shared
// file and the alarm checker. Every script finds every copy by the id in its copy.json, and none says a folder's name: the
// commands are run as they are, each without --apply. Made-up names and copies only.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { REPO, checkNeighbours, copiesUnder, freeMinute, hideFolder, jsonText, openCopy, tagStart, topOf, wranglerFor } from "../scripts/copy/common.mjs";
import { checkOwnTokens } from "../scripts/copy/create.mjs";
import { sharedValue } from "../scripts/copy/secrets.mjs";
import { openOps } from "../scripts/ops/build.mjs";
import { FAKE_TOKENS, SHARED, builtCopy, copyFolder, dropTemp, editJson, opsIn, tempDir } from "./helpers/copies.js";

after(dropTemp);
const NAME = "TExample";
const MINUTES = { a00: 1, a01: 2, a99: 3 };

// The two made-up copies in zenith-ops and a01 in a folder of its own, all once deployed. -> { top, ops, of: { a00, a01, a99 } }
function three() {
  const top = tempDir(), ops = opsIn(top), of = { a00: join(ops, "a00"), a01: join(top, NAME), a99: join(ops, "a99") };
  for (const [i, [copy, dir]] of Object.entries(of).entries()) {
    mkdirSync(dir);
    writeFileSync(join(dir, "copy.json"), jsonText({ copy, worker: `zn-0000000000${copy.slice(1)}`, tick_offset_min: MINUTES[copy] }));
    writeFileSync(join(dir, "secrets.local.json"), jsonText(Object.fromEntries(Object.entries(FAKE_TOKENS).map(([k, v]) => [k, `${i}${v.slice(1)}`]))));
    writeFileSync(join(dir, "deploys.jsonl"), "{}\n");
  }
  // What else lies there is no copy: a closed one, a folder without copy.json, a file.
  const closed = join(ops, "closed", "a05");
  mkdirSync(closed, { recursive: true });
  writeFileSync(join(closed, "copy.json"), jsonText({ copy: "a05", tick_offset_min: 4 }));
  mkdirSync(join(top, "a06")); writeFileSync(join(top, "a07"), "");
  return { top, ops, of, open: (copy) => openCopy({ copy, folder: of[copy] }, { needSources: false }) };
}
const quiet = (re) => (e) => { assert.match(e.message, re); assert.doesNotMatch(e.message, /TExample/i); return true; };

test("every copy counts every other one, wherever its folder is and whatever it is called", () => {
  const p = three();
  for (const copy of ["a00", "a01", "a99"]) {
    assert.equal(topOf(p.of[copy]), topOf(p.ops));
    for (const deployed of [true, false]) assert.equal(checkNeighbours(p.open(copy), { deployed }).copies, 3, copy);
    assert.equal(sharedValue(p.of[copy], "contact_email"), SHARED.contact_email);
  }
  const minute = (copy, tick_offset_min) => { const o = p.open(copy); return () => checkNeighbours({ ...o, config: { ...o.config, tick_offset_min } }); };
  assert.throws(minute("a00", 2), /another copy's minute; 1, 4 are free/, "a01's");
  assert.throws(minute("a01", 1), /another copy's minute; 2, 4 are free/, "a00's");
  const next = join(p.top, "TSecond");
  mkdirSync(next);
  assert.equal(freeMinute({ copy: "a02", folder: next }), 4, "the closed copy's minute is free");
  // The alarm checker, which stands in zenith-ops itself.
  assert.deepEqual(openOps(p.ops).copies.map((c) => [c.copy, c.worker]), [["a00", "zn-000000000000"], ["a01", "zn-000000000001"], ["a99", "zn-000000000099"]]);
  rmSync(join(p.of.a01, "deploys.jsonl"));
  assert.deepEqual([openOps(p.ops).copies.map((c) => c.copy), checkNeighbours(p.open("a00"), { deployed: true }).copies], [["a00", "a99"], 2], "never deployed");
});

test("a token, a Worker or an id that two folders have stops, and so does a broken copy.json, without the folder's name", () => {
  const p = three(), tokens = (copy) => join(p.of[copy], "secrets.local.json"), was = readFileSync(tokens("a00"), "utf8");
  const own = () => checkOwnTokens({ ...p.open("a00"), config: { ...p.open("a00").config, core_db_id: "x", mirror_db_id: "x" } });
  own();
  writeFileSync(tokens("a00"), readFileSync(tokens("a01"), "utf8"));
  assert.throws(own, quiet(/holds a token of a01: .* copied from a01's/));
  writeFileSync(tokens("a00"), was);
  const theirs = join(p.of.a01, "copy.json"), good = readFileSync(theirs, "utf8");
  const all = [() => checkNeighbours(p.open("a00")), () => openOps(p.ops), () => copiesUnder(p.top)];
  editJson(theirs, (j) => { j.worker = "zn-000000000000"; });
  assert.throws(all[0], quiet(/names the Worker of a01/));
  for (const [text, re] of [[good.replace("a01", "a00"), /^two folders are a00's by their copy\.json/], ["{", /^a folder beside the copies' that is not named after an id: copy\.json is not valid JSON$/]]) {
    writeFileSync(theirs, text);
    for (const f of all) assert.throws(f, quiet(re));
  }
  // Work on each copy by itself can go on without the broken one, but not when two folders are one copy's.
  for (const text of ["{", "null"]) {
    writeFileSync(theirs, text);
    const told = [];
    assert.deepEqual(copiesUnder(p.top, { onBroken: (e) => told.push(e) }).map((c) => c.copy), ["a00", "a99"]);
    assert.equal(told.length, 1);
    assert.throws(() => { throw told[0]; }, quiet(/^a folder beside the copies' that is not named after an id: copy\.json/));
  }
  writeFileSync(theirs, good.replace("a01", "a00"));
  assert.throws(() => copiesUnder(p.top, { onBroken: assert.fail }), quiet(/^two folders are a00's/));
  writeFileSync(theirs, good);
  // A folder for an id that another folder has already.
  const next = join(p.top, "TSecond");
  mkdirSync(next);
  assert.throws(() => freeMinute({ copy: "a01", folder: next }), quiet(/^two folders are a01's/));
});

test("without zenith-ops beside it nothing goes on, a closed copy included", () => {
  const p = three();
  assert.throws(() => sharedValue(join(p.ops, "closed", "a05"), "workers_dev"), /there is no zenith-ops folder/);
  const alone = join(tempDir(), "a00");
  mkdirSync(alone);
  assert.throws(() => freeMinute({ copy: "a00", folder: alone }), /there is no zenith-ops folder/);
});

test("the folder's path and its last part are replaced in every spelling, and nothing else is", () => {
  const at = { copy: "a01", folder: join(tempDir(), NAME) }, hide = (t) => hideFolder(t, at), slashes = at.folder.replace(/\\/g, "/");
  for (const [said, want] of [[at.folder, "a01's folder"], [`open '${slashes}/out/x.sql'`, "open 'a01's folder/out/x.sql'"], [JSON.stringify(`${at.folder}`), "\"a01's folder\""],
    [at.folder.toUpperCase(), "a01's folder"], [`/other/${NAME}\\out`, "/other/a01's folder\\out"], [`_${NAME}_`, "_a01's folder_"], [`${at.folder}s and ${NAME}s`, `${at.folder}s and ${NAME}s`]]) assert.equal(hide(said), want);
  const own = join(tempDir(), "a00");
  assert.equal(hideFolder(`${own} zenith-a00-db`, { copy: "a00", folder: own }), "a00's folder zenith-a00-db", "an id is no name");
  // A link with another name, an id included: the folder it leads to is hidden too.
  mkdirSync(at.folder);
  for (const name of ["a01", "TLink"]) {
    const link = join(tempDir(), name);
    symlinkSync(at.folder, link, "junction");
    assert.equal(hideFolder(`${link} is ${at.folder}, ${NAME}`, { copy: "a01", folder: link }), "a01's folder is a01's folder, a01's folder", name);
  }
  const w = wranglerFor(at, { apply: true, run: (_, { cwd }) => ({ status: 1, stdout: "", stderr: `cannot read ${cwd}` }) }, { noBuild: true });
  assert.throws(() => w(["d1", "list"]), quiet(/failed: cannot read a01's folder.out$/));
});

test("no command says the folder's name: not in what it prints, not in a refusal, not in an error of Node's own", async () => {
  const top = tempDir(), edit = (d) => editJson(join(d, "copy.json"), (j) => { j.copy = "a01"; j.origin = "https://zn-0a0b0c0d0e0f.example.workers.dev"; });
  const { folder } = await builtCopy("a01", { from: "a00", parent: top, name: NAME, edit });
  const run = (script, ...more) => {
    const r = spawnSync(process.execPath, [join(REPO, "scripts", ...script.split("/")), ...more], { cwd: top, encoding: "utf8" }), said = `${r.stdout}${r.stderr}`;
    assert.doesNotMatch(said, /TExample/i, script);
    return { code: r.status, said };
  };
  const of = ["--copy=a01", `--folder=${folder}`], says = (re, script, ...more) => { const r = run(script, ...more); assert.match(r.said, re, script); };
  says(/--secrets-file "?a01's folder.deploy-secrets\.local\.json/, "copy/create.mjs", ...of);
  for (const s of ["copy/backup.mjs", "copy/migrate.mjs", "copy/seal.mjs"]) says(/wrangler d1/, s, ...of);
  says(/a01's folder.backups/, "copy/backup.mjs", ...of);
  says(/1 of 6 {2}prepare/, "copy/add-analyst.mjs", ...of);
  says(/publish runs only from inside a01's folder/, "copy/publish.mjs", ...of);
  says(/names\.txt is missing/, "copy/resolve-names.mjs", ...of);
  says(/the file of --list is missing/, "copy/resolve-names.mjs", ...of, `--list=${join(folder, "none.txt")}`);
  says(/unknown argument --foldr$/m, "copy/deploy.mjs", "--copy=a01", `--foldr=${folder}`);
  says(/unknown argument without --<name>=$/m, "copy/deploy.mjs", "--copy=a01", folder);
  says(/^feed-admit stopped: unknown argument without --<name>=$/m, "copy/feed-admit.mjs", "--copy=a01", folder);
  says(/^feed-admit stopped: unknown argument --foldr$/m, "copy/feed-admit.mjs", "--copy=a01", `--foldr=${folder}`);
  says(/names no folder that is there/, "copy/deploy.mjs", "--copy=a01", `--folder=${folder}/none`);
  says(/this is a copy's folder/, "ops/build.mjs", `--folder=${folder}`);
  says(/watches the main Zenith and no copy yet/, "ops/build.mjs", `--folder=${join(top, "zenith-ops")}`);
  writeFileSync(join(folder, "secrets.local.json"), jsonText(FAKE_TOKENS));
  writeFileSync(join(folder, "deploys.jsonl"), `${JSON.stringify({ tag: tagStart(JSON.parse(readFileSync(join(folder, "out", "manifest.json"), "utf8"))) })}\n`);
  says(/--file "?a01's folder.out.feed-admit\.sql"/, "copy/feed-admit.mjs", ...of);
  says(/watches the main Zenith and a01$/m, "ops/build.mjs", `--folder=${join(top, "zenith-ops")}`);
  // A file where a folder must be: Node's own error, with the full path in it.
  rmSync(join(folder, "out"), { recursive: true }); writeFileSync(join(folder, "out"), "");
  says(/EEXIST.*a01's folder.out/, "copy/gen-sources.mjs", ...of, "--start=2026-12-15T12:00:00.000Z");
});
