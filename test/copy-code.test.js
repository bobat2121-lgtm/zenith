// The owner's command for one-time codes (scripts/copy/code.mjs), with a stand-in fetch and made-up folders: the code goes
// to the terminal and nowhere else, only its hash is sent, and nothing is made in a session's shell or into a file.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { main, newCode, hashCode } from "../scripts/copy/code.mjs";
import { ownTempDir } from "./helpers/temp.js";

const ADMIN = "made-up-admin-token-of-a-test-copy";
const REDO = /--revoke-all/;
const CODE = /^ {4}([A-Z2-7]{5}) ([A-Z2-7]{5})$/m;
const made = [];
test.after(() => made.forEach((d) => rmSync(d, { recursive: true, force: true })));

function folder({ copy = { copy: "a00", origin: "https://a00.example.com" }, secrets = { ADMIN_TOKEN: ADMIN, APP_TOKEN: "x" }, git = null } = {}) {
  const root = ownTempDir("copy-code-");
  made.push(root);
  const dir = join(root, "a00");
  mkdirSync(dir);
  if (git === "dir") mkdirSync(join(root, ".git"));
  if (git === "file") writeFileSync(join(root, ".git"), "gitdir: elsewhere\n");
  const put = (name, v) => v !== null && writeFileSync(join(dir, name), typeof v === "string" ? v : JSON.stringify(v));
  put("copy.json", copy);
  put("secrets.local.json", secrets);
  return dir;
}
const accept = (body) => ({ status: 200, body: { ok: true, copy: "a00", label: body.label, expires_at: "2030-01-10T15:00:00.000Z", revoked: 2 } });

// Runs the command; answer(body) -> { status, body, headers } or throws. -> { exit, out, calls }
async function run(args, { answer = accept, env = {}, isTTY = true, dir = folder() } = {}) {
  let out = "";
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url: String(url), init, body: JSON.parse(init.body) });
    const a = await answer(JSON.parse(init.body));
    return new Response(a.body == null ? null : typeof a.body === "string" ? a.body : JSON.stringify(a.body), { status: a.status, headers: a.headers });
  };
  const exit = await main({ argv: [...(dir ? [`--folder=${dir}`] : []), ...args], env, stdout: { write: (s) => { out += s; } }, isTTY, fetch });
  return { exit, out, calls };
}

test("a code: 10 characters from the portal's alphabet, different each time", () => {
  const all = new Set(Array.from({ length: 500 }, newCode));
  assert.equal(all.size, 500);
  for (const c of all) assert.match(c, /^[A-Z2-7]{10}$/);
  assert.equal(new Set([...all].join("")).size, 32, "every character is used");
  assert.equal(hashCode("ABCDE23456"), createHash("sha256").update("ABCDE23456").digest("hex"));
});

for (const label of ["computer", "phone"]) {
  test(`${label}: only the hash is sent, to the copy's own address, and the code is shown once`, async () => {
    const { exit, out, calls } = await run(["--copy=a00", `--label=${label}`]);
    assert.equal(exit, 0, out);
    assert.match(out.split("\n")[0], /outside the Claude app/, "the first line");
    const m = CODE.exec(out);
    const code = m[1] + m[2];
    assert.equal(out.split(m[1]).length, 2, "shown once");
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "https://a00.example.com/v1/admin/portal-code");
    assert.deepEqual(calls[0].body, { action: "issue", label, code_sha256: hashCode(code) });
    assert.equal(calls[0].init.redirect, "manual");
    assert.equal(calls[0].init.headers.authorization, `Bearer ${ADMIN}`);
    assert.ok(!JSON.stringify(calls[0]).includes(code));
    assert.ok(!out.includes(ADMIN));
    assert.match(out, /https:\/\/a00\.example\.com\/p\/login/);
  });
}

test("--revoke-all sends no hash and reports the count", async () => {
  const { exit, out, calls } = await run(["--copy=a00", "--revoke-all"]);
  assert.equal(exit, 0);
  assert.deepEqual(calls[0].body, { action: "revoke_all" });
  assert.match(out, /Unused codes ended for a00: 2\./);
  assert.doesNotMatch(out, CODE);
});

const OK = ["--copy=a00", "--label=phone"];
async function refuses(args, opts, re, label) {
  const { exit, out, calls } = await run(args, opts);
  assert.equal(exit, 1, label);
  assert.match(out, re, label);
  assert.match(out.split("\n")[0], /outside the Claude app/, label);
  assert.doesNotMatch(out, CODE, label);
  assert.ok(!out.includes(ADMIN), label);
  return calls.length;
}

test("no code is made in a session's shell or when the output is not a terminal", async () => {
  for (const name of ["CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_CODE_SESSION_ID", "AI_AGENT"]) {
    for (const value of ["1", ""]) assert.equal(await refuses(OK, { env: { [name]: value } }, /Claude session's shell/, name), 0);
  }
  for (const isTTY of [false, null]) assert.equal(await refuses(OK, { isTTY }, /not a terminal/), 0);
  // The file run as a command, with its output into a pipe and a session's variables taken out.
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDE|AI_AGENT)/.test(k)));
  const file = fileURLToPath(new URL("../scripts/copy/code.mjs", import.meta.url));
  const r = spawnSync(process.execPath, [file, ...OK, `--folder=${folder()}`], { env, encoding: "utf8" });
  assert.deepEqual([r.status, r.stderr], [1, ""]);
  assert.match(r.stdout, /not a terminal/);
});

test("bad arguments and folders stop before anything is sent", async () => {
  for (const args of [["--copy=a00"], ["--label=phone"], ["--copy=a00", "--label=tablet"], ["--copy=u1", "--label=phone"], [...OK, "--revoke-all"], [...OK, "--force"],
    [...OK, "--label=computer"], ["--copy=a00", "--revoke-all", "--revoke-all"]]) {
    assert.equal(await refuses(args, {}, /^Usage: /m, args.join(" ")), 0);
  }
  await refuses(OK, { dir: null }, /^Usage: /m);
  const at = (origin) => ({ dir: folder({ copy: { copy: "a00", origin } }) });
  for (const [opts, re] of [
    [{ dir: join(tmpdir(), "no-such-copy-folder") }, /does not exist/],
    [{ dir: folder({ git: "dir" }) }, /inside a git tree/],
    [{ dir: folder({ git: "file" }) }, /inside a git tree/],
    [{ dir: fileURLToPath(new URL("./fixtures", import.meta.url)) }, /inside a git tree/], // this repository
    [{ dir: folder({ copy: { copy: "a99", origin: "https://a99.example.com" } }) }, /not for a00/],
    [{ dir: folder({ copy: null }) }, /copy\.json is missing/],
    [at("http://a00.example.com"), /https address/], [at("http://127.0.0.1:8787"), /https address/], [at("https://a00.example.com/x"), /https address/],
    [at("https://user:pw@a00.example.com"), /https address/], [at(undefined), /https address/],
    [{ dir: folder({ secrets: null }) }, /secrets\.local\.json is missing/],
    [{ dir: folder({ secrets: {} }) }, /no usable ADMIN_TOKEN/],
    [{ dir: folder({ secrets: { ADMIN_TOKEN: `${ADMIN}\n` } }) }, /no usable ADMIN_TOKEN/],
    // A parser quotes the text it fails on, so its words are never shown.
    [{ dir: folder({ secrets: `${ADMIN} {` }) }, /not readable JSON/],
  ]) assert.equal(await refuses(OK, opts, re, String(re)), 0);
});

test("a refused, lost or foreign answer shows no code", async () => {
  const says = (status, body, headers) => ({ answer: () => ({ status, body, headers }) });
  const good = accept({ label: "phone" }).body;
  for (const [opts, re] of [
    [says(409, { error: "code_live" }), /already has a code/], [says(409, { error: "limit_off" }), /LOGIN_LIMIT is not on/], [says(409, { error: "portal_off" }), /sign-in is off/],
    [says(409, { error: "portal_moved" }), /sign-in page at that address is closed/],
    [says(401, { error: "unauthorized" }), /refused the ADMIN_TOKEN/], [says(403, { error: "forbidden" }), /refused the ADMIN_TOKEN/], [says(404, { error: "not found" }), /does not make codes/],
    [says(503, { error: "copy_mismatch" }), /status 503, copy_mismatch/], [says(500, "<html>"), REDO], [says(400, { error: `${ADMIN}!` }), /status 400, no reason given/],
    [says(308, null, { location: "https://elsewhere.example.com/" }), /status 308/],
    [says(200, { ...good, copy: "a99" }), REDO], [says(200, { ...good, ok: false }), REDO], [says(200, "not json"), REDO],
    [says(200, { ...good, label: "computer" }), REDO], [says(200, { ...good, expires_at: "soon" }), REDO],
    [{ answer: () => { throw new Error(`socket closed while sending ${ADMIN}`); } }, REDO],
  ]) assert.equal(await refuses(OK, opts, re, String(re)), 1, "one request, no retry");
});

test("a paused copy: no code is made and nothing is sent, and ending the unused ones still works", async () => {
  const dir = folder({ copy: { copy: "a00", origin: "https://a00.example.com", paused: true } });
  const { exit, out, calls } = await run(["--copy=a00", "--label=phone"], { dir });
  assert.deepEqual([exit, calls], [1, []]);
  assert.match(out, /a00 is paused, so no code is made\. Start it first: add-analyst\.mjs --from=live\./);
  assert.doesNotMatch(out, CODE);
  assert.equal((await run(["--copy=a00", "--revoke-all"], { dir })).exit, 0);
});
