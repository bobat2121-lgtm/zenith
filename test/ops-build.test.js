// The build and deploy of zenith-ops (scripts/ops/build.mjs) on made-up folders and a made-up Cloudflare: which Zeniths it
// binds, that no database of any of them and no token is in what it makes or says, and that nothing runs without --apply.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { OPS_FOLDER, REPO, jsonText, mainValues } from "../scripts/copy/common.mjs";
import { OPS_DB, build, deployOps, main, mainToken, openOps } from "../scripts/ops/build.mjs";
import { targetsOf } from "../ops/src/check.js";
import { listFiles } from "../scripts/copy/common.mjs";
import { FAKE_TOKENS, dropTemp, tempDir } from "./helpers/copies.js";

after(dropTemp);
const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const read = (...p) => readFileSync(join(...p), "utf8");
const TEMPLATE = read(REPO, "ops", "wrangler.template.toml");

const workerOf = (copy) => `zn-0000000000${copy.slice(1)}`;
function copyAt(parent, copy, { deployed = true, tokens = FAKE_TOKENS, n = 1 } = {}) {
  const dir = join(parent, copy);
  mkdirSync(dir);
  writeFileSync(join(dir, "copy.json"), jsonText({ copy, worker: workerOf(copy), origin: null, core_db_id: uuid(n), mirror_db_id: uuid(n + 1), tick_offset_min: 1, switches: {} }));
  writeFileSync(join(dir, "secrets.local.json"), jsonText(Object.fromEntries(Object.entries(tokens).map(([k, v]) => [k, v.replace("fake", `fake-${copy}`)]))));
  if (deployed) writeFileSync(join(dir, "deploys.jsonl"), "{}\n");
}
// zenith-ops with a00 and a99 in it (deployed), and a50 beside it (never deployed).
function place() {
  const parent = tempDir(), folder = join(parent, OPS_FOLDER);
  mkdirSync(folder);
  copyAt(folder, "a00"); copyAt(folder, "a99", { n: 3 }); copyAt(parent, "a50", { deployed: false, n: 5 });
  return { parent, folder };
}
function cloud() {
  const c = { calls: [], dbs: [], piped: [] };
  c.run = (args, { cwd }) => {
    c.calls.push({ args, cwd });
    if (args[0] === "d1" && args[1] === "list") return { status: 0, stdout: JSON.stringify(c.dbs), stderr: "" };
    if (args[0] === "d1" && args[1] === "create") { c.dbs.push({ name: args[2], uuid: uuid(900) }); return { status: 0, stdout: "made", stderr: "" }; }
    return { status: c.fail ?? 0, stdout: "", stderr: c.fail ? `made-up failure ${FAKE_TOKENS.OPS_TOKEN}` : "" };
  };
  c.pipe = (args, { input }) => { c.piped.push({ args, input }); return { status: 0 }; };
  return c;
}
const ioOf = (c, apply) => { const lines = []; return { log: (l) => lines.push(l), lines, apply, run: c?.run, pipe: c?.pipe }; };
const committed = () => "c".repeat(40);

test("the template: no public address, one cron, its own database only, and none of the main Zenith's values", () => {
  const code = TEMPLATE.replace(/^\s*#.*$/gm, "");
  for (const re of [/^name = "zenith-ops"$/m, /^workers_dev = false$/m, /^preview_urls = false$/m, /^crons = \["\*\/5 \* \* \* \*"\]$/m]) assert.match(code, re);
  assert.doesNotMatch(code, /\b(?:routes?|custom_domain)\b/);
  assert.deepEqual([...code.matchAll(/database_name = "(.*)"/g)].map((m) => m[1]), [OPS_DB]);
  const { ids, names } = mainValues();
  for (const v of [...ids, ...names]) assert.ok(!TEMPLATE.includes(v));
});

test("the build: one binding and one secret name for each deployed copy and the main Zenith, each with its own props; no Zenith's database and no token", async () => {
  const { folder } = place(), c = cloud(), io = ioOf(c, true);
  deployOps(openOps(folder), io, { committed });
  const toml = read(folder, "out", "build", "wrangler.toml"), own = mainValues();
  const services = [...toml.matchAll(/\[\[services\]\]\nbinding = "(\w+)"\nservice = "([\w-]+)"\nentrypoint = "(\w+)"\nprops = \{ (.*) \}/g)].map((m) => m.slice(1));
  assert.deepEqual(services, [["Z_MAIN", own.names[0], "OpsEntry", 'client = "zenith-ops"'], ["Z_A00", "zn-000000000000", "OpsEntry", 'client = "zenith-ops", copy = "a00"'],
    ["Z_A99", "zn-000000000099", "OpsEntry", 'client = "zenith-ops", copy = "a99"']]);
  assert.deepEqual([...toml.matchAll(/database_id = "(.*)"/g)].map((m) => m[1]), [uuid(900)]);
  const secrets = JSON.parse(read(folder, "secrets.local.json"));
  assert.deepEqual(Object.keys(secrets), ["TOKEN_MAIN", "TOKEN_A00", "TOKEN_A99"]);
  assert.equal(secrets.TOKEN_MAIN.length, 43);
  assert.deepEqual(targetsOf({ ...Object.fromEntries(services.map(([b]) => [b, {}])), ...secrets }).map((t) => [t.target, typeof t.token]), [["main", "string"], ["a00", "string"], ["a99", "string"]]);
  // Nothing made or said holds a token, a Zenith's database id, or the main Zenith's databases.
  const texts = [...Object.values(listFiles(join(folder, "out"))).map((f) => readFileSync(f, "utf8")), io.lines.join("\n"), JSON.stringify(c.calls)];
  for (const v of [...Object.values(secrets), ...own.ids, ...own.names.slice(1), ...[1, 2, 3, 4, 5, 6].map(uuid)]) assert.ok(!texts.some((t) => t.includes(v)));
  assert.deepEqual(Object.keys(listFiles(join(folder, "out", "build"))).sort(), ["migrations/0001_ops.sql", "src/check.js", "src/main.js", "src/rules.js", "wrangler.toml"]);
  assert.deepEqual(c.calls.map((x) => x.args.slice(0, 3).join(" ").replace(/ --.*/, "")), ["d1 list", "d1 create zenith-ops-db", "d1 list", "d1 migrations apply", "deploy"]);
  // Again: the same token and database; a new copy joins.
  copyAt(join(folder, ".."), "a51", { n: 7 });
  deployOps(openOps(folder), ioOf(c, true), { committed });
  const now = JSON.parse(read(folder, "secrets.local.json"));
  assert.deepEqual([now.TOKEN_MAIN, Object.keys(now).length, c.dbs.length], [secrets.TOKEN_MAIN, 4, 1]);
});

test("without --apply nothing runs and no token is made; the main Zenith's token is a step of its own, on stdin only", async () => {
  const { folder } = place(), never = () => { throw new Error("ran"); };
  const io = { ...ioOf(null), apply: undefined, run: never, pipe: never };
  await main([`--folder=${folder}`], io);
  assert.ok(existsSync(join(folder, "out", "build", "wrangler.toml")) && !existsSync(join(folder, "secrets.local.json")) && !existsSync(join(folder, "ops.json")));
  assert.equal(io.lines.filter((l) => l.startsWith("  [out")).length, 4);
  assert.ok(io.lines.some((l) => /--secrets-file zenith-ops[\\/]secrets\.local\.json$/.test(l)) && !io.lines.join("\n").includes(folder), "the PC's path is not said");
  await main([`--folder=${folder}`, "--main-token"], io);
  assert.match(io.lines.at(-2), /wrangler secret put OPS_TOKEN --name/);
  const c = cloud();
  assert.throws(() => mainToken(openOps(folder), ioOf(c, true)), /missing/);
  deployOps(openOps(folder), ioOf(c, true), { committed });
  const calls = c.calls.length, live = ioOf(c, true);
  mainToken(openOps(folder), live);
  const { TOKEN_MAIN } = JSON.parse(read(folder, "secrets.local.json"));
  assert.deepEqual(c.piped, [{ args: ["secret", "put", "OPS_TOKEN", "--name", mainValues().names[0]], input: TOKEN_MAIN }]);
  assert.ok(c.calls.length === calls && !live.lines.join().includes(TOKEN_MAIN));
});

test("it stops on a folder in a repo, a copy's folder, a copy without its fifth token, a shared token, a wrong id, a failed command and changed files", () => {
  const stop = (fn, re) => assert.throws(fn, (e) => re.test(e.message) && !e.message.includes("fake-"), String(re));
  stop(() => openOps(join(REPO, "ops")), /outside every repo/);
  stop(() => openOps(undefined), /--folder/);
  const { parent, folder } = place(), c = cloud();
  mkdirSync(join(parent, "ops"));
  stop(() => openOps(join(parent, "ops")), /the one named zenith-ops/);
  stop(() => openOps(join(folder, "a00")), /a copy's folder/);
  const go = (opts = { committed }) => deployOps(openOps(folder), ioOf(c, true), opts);
  const tokens = join(folder, "a99", "secrets.local.json"), was = readFileSync(tokens, "utf8");
  const { OPS_TOKEN, ...four } = JSON.parse(was);
  writeFileSync(tokens, jsonText(four)); stop(go, /a99 has no OPS_TOKEN yet/);
  writeFileSync(tokens, jsonText({ ...four, OPS_TOKEN: FAKE_TOKENS.OPS_TOKEN.replace("fake", "fake-a00") })); stop(go, /two Zeniths have the same token/);
  writeFileSync(tokens, was);
  assert.equal(c.calls.length, 0);
  c.dbs.push({ name: OPS_DB, uuid: uuid(900) });
  writeFileSync(join(folder, "ops.json"), jsonText({ db_id: uuid(901) })); stop(go, /another id/);
  writeFileSync(join(folder, "ops.json"), jsonText({ db_id: uuid(3) })); c.dbs[0].uuid = uuid(3); stop(go, /a copy's database id/);
  writeFileSync(join(folder, "ops.json"), jsonText({ db_id: mainValues().ids[0] }));
  stop(() => build(openOps(folder)), /database id of the main Zenith/);
  writeFileSync(join(folder, "ops.json"), jsonText({ db_id: uuid(900) })); c.dbs[0].uuid = uuid(900);
  c.fail = 1; stop(go, /migrations apply failed: made-up failure \[removed\]/);
  c.fail = 0; stop(() => go({ committed: () => { throw new Error("ops/ has changes that are not committed"); } }), /not committed/);
});
