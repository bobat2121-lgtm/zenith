// scripts/feed/deploy.mjs against a stand-in for Wrangler that keeps versions in memory: the exact commands and their
// order, the setting on the command line alone, and a stop at each check that fails. Nothing here reaches a network.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { deployFeed, gitSource, liveFeed, main } from "../scripts/feed/deploy.mjs";
import { REPO, mainValues } from "../scripts/copy/common.mjs";
import { holdFor } from "../feed/src/auth.js";
import { dropTemp, tempDir } from "./helpers/copies.js";

after(dropTemp);
const TOML = readFileSync(join(REPO, "feed", "wrangler.toml"), "utf8");
const [FEED_ID, POOL_ID] = [...TOML.matchAll(/^database_id = "(.*)"$/gm)].map((m) => m[1]);
const A = "a".repeat(40), B = "b".repeat(40);

// Cloudflare in memory: every deploy adds a version with the bindings it was given. bend(version): what went wrong.
function cloud({ fail = {}, bend = () => {} } = {}) {
  const c = { calls: [], versions: [], live: null };
  const ok = (v) => ({ status: 0, stdout: typeof v === "string" ? v : JSON.stringify(v), stderr: "" }), bad = (stderr) => ({ status: 1, stdout: "", stderr });
  const opt = (args, name) => args[args.indexOf(name) + 1];
  c.run = (args, { cwd }) => {
    c.calls.push(args);
    assert.equal(cwd, join(REPO, "feed"));
    const name = args.slice(0, 2).join(" "), broken = fail[args[0]] ?? fail[name];
    if (name === "deployments status") return c.live ? ok({ versions: [{ version_id: c.live.id, percentage: 100 }] }) : bad("This Worker does not exist on your account. [code: 10007]");
    if (name === "versions view") return ok(c.versions.find((v) => v.id === args[2]));
    if (name === "versions deploy") { c.live = c.versions.find((v) => v.annotations["workers/tag"] === opt(args, "--version-tag")); return ok("started"); }
    if (args[0] === "d1") return broken ? bad(broken) : ok("applied");
    assert.equal(args[0], "deploy");
    const [key, ...text] = opt(args, "--var").split(":");
    const v = { id: `version-${c.versions.length + 1}`, annotations: { "workers/tag": opt(args, "--tag"), "workers/message": opt(args, "--message") }, resources: { bindings: [
      { type: "plain_text", name: key, text: text.join(":") }, { type: "d1", name: "DB", id: FEED_ID }, { type: "d1", name: "POOL", database_id: POOL_ID },
      { type: "service", name: "POOL_REGISTRY", service: "news-monitor-pool", entrypoint: "PoolRegistry" }] } };
    bend(v);
    if (broken) { if (/10013/.test(broken)) c.versions.push(v); return bad(broken); }
    c.versions.push(v);
    c.live = v;
    return ok("Uploaded zenith-feed");
  };
  c.names = () => c.calls.map((a) => (["d1", "versions", "deployments"].includes(a[0]) ? a.slice(0, a[0] === "d1" ? 3 : 2) : a.slice(0, 1)).join(" "));
  return c;
}
const ioOf = (c, apply = true) => { const lines = []; return { lines, log: (l) => lines.push(l), run: c?.run ?? (() => assert.fail("a command ran")), apply }; };
const at = (commit, changed = []) => ({ commit: () => commit, changedSince: (c) => changed.includes(c) });
const LOOK = ["deployments status", "versions view"];

test("a changed feed: first for the test copies only, then the same commit for every copy; the setting is on the command line alone", () => {
  const c = cloud(), io = ioOf(c);
  assert.deepEqual(deployFeed(io, { testCopiesOnly: true, source: at(A) }), { before: null, after: "version-1", commit: A, hold: true });
  assert.deepEqual(c.names(), ["deployments status", "d1 migrations apply", "deploy", ...LOOK]);
  assert.deepEqual(c.calls[1], ["d1", "migrations", "apply", "zenith-feed-db", "--remote", "--force"]);
  assert.deepEqual(c.calls[2].filter((x) => x !== c.live.annotations["workers/tag"]), ["deploy", "--var", "TEST_COPIES_ONLY:on", "--tag", "--message", `commit ${A}`]);
  assert.match(c.live.annotations["workers/tag"], /^a{12}-[0-9a-f]{8}$/);
  assert.match(io.lines.join("\n"), /version version-1, before none\nTEST_COPIES_ONLY is on: only the test copies are served/);
  assert.ok(!/^\s*(?:\[vars\]|TEST_COPIES_ONLY)/m.test(TOML), "in no file, so the commit stays the same");

  c.calls.length = 0;
  assert.deepEqual(deployFeed(io, { source: at(A) }), { before: "version-1", after: "version-2", commit: A, hold: false });
  assert.deepEqual(c.names(), [...LOOK, "d1 migrations apply", "deploy", ...LOOK]);
  assert.equal(c.calls[3][2], "TEST_COPIES_ONLY:off");
  assert.equal(io.lines.at(-1), "TEST_COPIES_ONLY is off: every copy is served");
  assert.notEqual(c.versions[0].annotations["workers/tag"], c.versions[1].annotations["workers/tag"], "a tag of its own for each upload");
  // The words the script sets are the ones the feed reads.
  const env = (v) => ({ TEST_COPIES_ONLY: v.resources.bindings[0].text });
  assert.deepEqual([holdFor(env(c.versions[0]), "a77"), holdFor(env(c.versions[1]), "a77")], [{ copy: "a77", hold: true }, null]);
});

test("while the test copies check a feed, only that feed's code goes to every copy; a newer one is checked first", () => {
  const c = cloud(), io = ioOf(c);
  deployFeed(io, { testCopiesOnly: true, source: at(A) });
  c.calls.length = 0;
  assert.throws(() => deployFeed(io, { source: at(B, ["a".repeat(12)]) }), /changed since a{12}, which the test copies are checking/);
  assert.deepEqual(c.names(), LOOK, "nothing was applied or deployed");
  assert.equal(deployFeed(io, { testCopiesOnly: true, source: at(B, ["a".repeat(12)]) }).after, "version-2");
  assert.equal(deployFeed(io, { source: at(B) }).hold, false);
  assert.equal(deployFeed(io, { source: at(A, ["b".repeat(12)]) }).hold, false, "with no check going on, any commit");
});

test("the end reads what is live: a setting that did not arrive, a wrong or missing binding, or no new version stops", () => {
  const binding = (v, name) => v.resources.bindings.find((b) => b.name === name);
  for (const [bend, said] of [
    [(v) => { binding(v, "TEST_COPIES_ONLY").text = "on"; }, /TEST_COPIES_ONLY is not off/],
    [(v) => { v.resources.bindings.shift(); }, /TEST_COPIES_ONLY is missing/],
    [(v) => { binding(v, "DB").id = POOL_ID; }, /DB is another one/],
    [(v) => { binding(v, "POOL_REGISTRY").service = "another"; }, /POOL_REGISTRY is another one/],
    [(v) => { v.resources.bindings.push({ type: "plain_text", name: "LEFT_OVER", text: "x" }); }, /LEFT_OVER does not belong there/],
  ]) assert.throws(() => deployFeed(ioOf(cloud({ bend })), { source: at(A) }), said);
  const c = cloud();
  deployFeed(ioOf(c), { source: at(A) });
  const stuck = (args, o) => (args[0] === "deploy" ? { status: 0, stdout: "", stderr: "" } : c.run(args, o));
  assert.throws(() => deployFeed({ ...ioOf(c), run: stuck }, { source: at(A) }), /did not change/);
});

test("a failed migration stops before the deploy, a failed deploy says why, and 10013 starts the uploaded version", () => {
  const c = cloud({ fail: { d1: "made-up migration error" } });
  assert.throws(() => deployFeed(ioOf(c), { source: at(A) }), /made-up migration error/);
  assert.ok(!c.names().includes("deploy"));
  assert.throws(() => deployFeed(ioOf(cloud({ fail: { deploy: `made-up error ${"x".repeat(43)}` } })), { source: at(A) }), /deploy failed: made-up error \[removed\]/);
  const late = cloud({ fail: { deploy: "An unknown error [code: 10013]" } });
  assert.equal(deployFeed(ioOf(late), { source: at(A) }).after, "version-1");
  assert.deepEqual(late.names(), ["deployments status", "d1 migrations apply", "deploy", "versions deploy", ...LOOK]);
});

test("without --apply every command is printed and none runs; no argument is guessed", () => {
  const io = ioOf(null, false);
  assert.equal(main(["--test-copies-only"], io), 0);
  assert.equal(io.lines.filter((l) => l.startsWith("  [feed] wrangler ")).length, 4);
  assert.ok(io.lines.some((l) => l.includes("TEST_COPIES_ONLY:on")));
  assert.equal(io.lines.at(-1), "nothing ran (--apply)");
  for (const v of [...mainValues().ids, ...mainValues().names]) assert.ok(!io.lines.join("\n").includes(v));
  for (const arg of ["--copy=a00", "--folder=x", "--test-copies-only=on", "--force"]) assert.throws(() => main([arg], io), /not arguments here|unknown argument/, arg);
});

test("liveFeed: what a script that must wait for the end of a hold asks", () => {
  const c = cloud(), ask = (args) => c.run(args, { cwd: join(REPO, "feed") });
  assert.equal(liveFeed(ask), null, "never deployed");
  assert.equal(liveFeed(() => null), undefined, "not asked");
  deployFeed(ioOf(c), { testCopiesOnly: true, source: at(A) });
  assert.deepEqual([liveFeed(ask).hold, liveFeed(ask).commit], [true, "a".repeat(12)]);
  deployFeed(ioOf(c), { source: at(A) });
  assert.equal(liveFeed(ask).hold, false);
  c.live.resources.bindings.shift();
  assert.equal(liveFeed(ask).hold, false, "a version without the setting serves every copy");
  assert.throws(() => liveFeed(() => ({ status: 1, stdout: "", stderr: "made-up outage" })), /cannot read the feed's live version/);
  assert.throws(() => liveFeed(() => ({ status: 0, stdout: '{"versions":[{"version_id":"x","percentage":50},{"version_id":"y","percentage":50}]}', stderr: "" })), /one single version/);
});

test("the commit: nothing uncommitted in the feed's code, on origin/main, and a change is one of that code", () => {
  const repo = tempDir("zenith-feed-repo-");
  const git = (...a) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  const put = (file, text) => writeFileSync(join(repo, ...file.split("/")), text);
  const save = (what) => { git("add", "-A"); git("commit", "-q", "-m", what); const c = git("rev-parse", "HEAD"); git("update-ref", "refs/remotes/origin/main", c); return c; };
  git("init", "-q");
  mkdirSync(join(repo, "feed")); mkdirSync(join(repo, "scripts", "copy"), { recursive: true });
  put("feed/x.js", "1"); put("scripts/copy/lanes.mjs", "1");
  const source = gitSource(repo), first = save("one");
  assert.equal(source.commit(), first);
  put("notes.md", "1");
  assert.equal(source.commit(), first, "a change elsewhere is not the feed's");
  save("two");
  assert.equal(source.changedSince(first.slice(0, 12)), false);
  put("scripts/copy/lanes.mjs", "2");
  assert.throws(() => source.commit(), /not committed/);
  save("three");
  assert.equal(source.changedSince(first), true, "the lanes are in the bundle");
  // So is the word matcher, which the feed shares with the copies.
  const third = git("rev-parse", "HEAD");
  mkdirSync(join(repo, "worker", "src"), { recursive: true });
  put("worker/src/terms.js", "1");
  assert.throws(() => source.commit(), /not committed/);
  save("matcher");
  assert.equal(source.changedSince(third), true);
  // And the parts of the transcript reader that the main Worker uses too.
  const fourth = git("rev-parse", "HEAD");
  put("worker/src/transcript-pages.js", "1");
  put("worker/src/other.js", "1");
  assert.throws(() => source.commit(), /not committed/);
  save("pages");
  assert.equal(source.changedSince(fourth), true);
  const fifth = git("rev-parse", "HEAD");
  put("worker/src/other.js", "2");
  save("another file");
  assert.equal(source.changedSince(fifth), false);
  assert.throws(() => source.changedSince("0".repeat(12)), /not known here/);
  git("commit", "-q", "--allow-empty", "-m", "four");
  assert.throws(() => source.commit(), /not on origin\/main/);
});
