// Wrangler and Cloudflare as the scripts of the private copies see them, kept in memory: databases, versions, secrets. Every
// command and the folder it runs in is noted in c.calls. Nothing here reaches a network.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildCopy } from "../../scripts/copy/build.mjs";
import { REPO } from "../../scripts/copy/common.mjs";
import { FEED_DB } from "../../scripts/feed/deploy.mjs";
import { earningsAdmin, earningsAdminRoute } from "../../worker/src/earnings-admin.js";
import { FakeD1 } from "./worker-env.js";
import { copyFolder, editJson, tempDir, varsOf, worktreeFiles } from "./copies.js";

// A throwaway repo whose one commit is on origin/main, and a second that is not.
export const repo = tempDir("zenith-repo-");
const git = (...a) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
git("init", "-q");
git("commit", "-q", "--allow-empty", "-m", "one");
export const COMMIT = git("rev-parse", "HEAD");
git("update-ref", "refs/remotes/origin/main", COMMIT);
git("commit", "-q", "--allow-empty", "-m", "two");
export const LATER = git("rev-parse", "HEAD");

export const uuid = (n) => `11111111-2222-4333-8444-${String(n).padStart(12, "0")}`;

// Cloudflare and Wrangler in memory. faults: { name of a command: result or function } to break one. c.live is the running
// version of the Worker that was deployed last, c.lives each one's; c.services: { name: bindings } of Workers that were
// there before, c.feeds the deploys of zenith-feed among them; c.ops counts the deploys of zenith-ops. c.fetch is the running
// Worker over HTTP: /health and, for its admin token, the real earnings admin route on its database; c.asked: what that was asked.
export function cloud({ faults = {} } = {}) {
  const c = { dbs: new Map(), versions: [], lives: {}, services: {}, secrets: {}, calls: [], asked: [], uploads: 0, triggers: 0, ops: 0, feeds: 0,
    get live() { return c.lives[c.versions.at(-1)?.worker] ?? null; }, set live(id) { c.lives[c.versions.at(-1).worker] = id; } };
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
      const sql = args.includes("--file") ? readFileSync(opt(args, "--file"), "utf8") : opt(args, "--command");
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
    "deployments status": (args) => { const name = opt(args, "--name"), id = c.services[name] ? `v-${name}.${c.feeds}` : c.lives[name]; return id ? ok({ versions: [{ version_id: id, percentage: 100 }] }) : bad("This Worker does not exist on your account. [code: 10007]"); },
    "versions view": (args) => ok(args[2].startsWith("v-") ? { id: args[2], resources: { bindings: c.services[/^v-([^.]+)/.exec(args[2])[1]] } } : viewOf(c.versions.find((v) => v.id === args[2]))),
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
    "deploy": (args, cwd) => {
      const toml = readFileSync(join(cwd, "wrangler.toml"), "utf8");
      if (/^name = "zenith-ops"$/m.test(toml)) { c.ops++; return ok("Uploaded"); }
      if (/^name = "zenith-feed"$/m.test(toml)) {
        const part = (re, type) => [...toml.matchAll(re)].map((m) => ({ type, ...m.groups })), [name, text] = opt(args, "--var").split(":");
        c.feeds++;
        c.services["zenith-feed"] = [{ type: "plain_text", name, text }, ...part(/^binding = "(?<name>.+)"\r?\ndatabase_name = .+\r?\ndatabase_id = "(?<id>.+)"$/gm, "d1"),
          ...part(/^binding = "(?<name>.+)"\r?\nservice = "(?<service>.+)"\r?\nentrypoint = "(?<entrypoint>.+)"$/gm, "service")];
        return ok("Uploaded");
      }
      c.live = c.handlers.upload(args, cwd).id;
      c.triggers++;
      return ok(`Uploaded\n  https://${c.versions.at(-1).worker}.example.workers.dev\n`);
    },
    "versions deploy": (args) => {
      const tagged = c.versions.filter((v) => v.tag === opt(args, "--version-tag"));
      if (tagged.length !== 1) return bad(`Tag matches ${tagged.length} versions`); // as Wrangler does
      c.live = tagged[0].id;
      return ok("started");
    },
    "triggers deploy": () => { c.triggers++; return ok(`  https://${c.versions.at(-1).worker}.example.workers.dev\n  schedule: * * * * *`); },
    "rollback": (args) => { c.lives[opt(args, "--name")] = args[1]; return ok("rolled back"); },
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
  c.fetch = async (url, init = {}) => {
    const u = new URL(url), admin = u.pathname === "/v1/admin/earnings";
    if (u.pathname !== "/health" && !admin) throw new Error("only /health and the earnings admin route");
    const v = c.versions.find((x) => x.id === c.lives[new URL(url).hostname.split(".")[0]]) ?? c.versions.find((x) => x.id === c.live);
    if (admin) {
      if (init.headers?.authorization !== `Bearer ${v.secrets.ADMIN_TOKEN}`) return new Response("{}", { status: 401 });
      const env = { ...v.vars, DB: c.dbs.get(`zenith-${v.vars.COPY_ID}-db`).db }, body = init.body ? JSON.parse(init.body) : null;
      c.asked.push(body ?? { get: u.search });
      return body ? earningsAdmin(env, body) : earningsAdminRoute(env, u);
    }
    return new Response(JSON.stringify({ ok: true, rubric_version: v.rubric }), { headers: { "x-zenith-copy": v.vars.WORKER_NAME, "content-type": "application/json" } });
  };
  c.names = () => c.calls.map(({ cmd }) => nameOf(cmd));
  return c;
}
export const ioFor = (c, over = {}) => { const lines = []; return { lines, log: (l) => lines.push(l), run: c.run, fetch: c.fetch, sleep: async () => {}, apply: true, ...over }; };
export const buildStep = (opened, over = {}) => () => buildCopy(opened, { files: worktreeFiles(), commit: COMMIT, ...over });
export const bare = (copy = "a00", opts = {}) => copyFolder(copy, { ...opts, edit: (d) => { editJson(join(d, "copy.json"), (j) => { delete j.worker; j.core_db_id = null; j.mirror_db_id = null; }); opts.edit?.(d); } });

// --- The pool and the feed beside the copies ----------------------------------------------------------------------
// A news-monitor checkout with only what a copy's scripts read of it: a pool that takes every row, except one whose
// address holds "closed" (its website is closed to the pool) or "held" (by its operator), and that calls one website crowded.
export function poolCheckout() {
  const dir = tempDir("zenith-pool-");
  mkdirSync(join(dir, "scripts")); mkdirSync(join(dir, "src", "pool"), { recursive: true });
  writeFileSync(join(dir, "package.json"), '{"type":"module"}');
  writeFileSync(join(dir, "src", "pool", "admission.js"), `export const ADMISSION_STATE_SQL = "SELECT key FROM pool_sources ORDER BY key";
export const parseAdmissionState = (rows) => ({ sources: rows, holds: null }), checkRow = async (row) => ({ row });
export const admit = (row, { sources, holds }) => (holds === null ? { action: "refuse", reason: "held", detail: "made up" } : { action: sources.some((s) => s.key === row.key) ? "none" : "insert" });
`);
  writeFileSync(join(dir, "scripts", "pool-admit.mjs"), `export async function planRows(rows, state) {
  const have = new Set(state.map((s) => s.key)), refused = [], sql = [];
  for (const row of rows) {
    const reason = /closed/.test(row.endpoint) ? "closed_site" : /held/.test(row.endpoint) ? "held" : null;
    if (reason) refused.push({ row, reason, detail: "made up" });
    else if (!have.has(row.key)) sql.push("INSERT INTO pool_sources (key, insider_buys) VALUES ('" + row.key + "', " + row.insider_buys + ");");
  }
  return { sql, refused, counts: { added: sql.length, raised: 0, restarted: 0, marked: 0, moved: 0, unchanged: rows.length - sql.length },
    crowded: [{ website: "news.example.net", reads: 90, room: 60, slower: [...rows, { key: "src_of_another_copy", lane: "covered_wire" }].filter((r) => r.lane === "covered_wire").map((r) => ({ key: r.key, lane: r.lane, from: 5, to: 8 })) }] };
}
`);
  return dir;
}
// Adds both databases and the running feed to a cloud. hold: the feed serves the test copies only.
// -> { newsMonitor, feedConfig, pool, feed }: what the scripts are given, and the two databases.
export function besideCopies(c, { hold = false, newsMonitor = poolCheckout(), poolSql = "CREATE TABLE pool_sources (key TEXT PRIMARY KEY, insider_buys INTEGER)" } = {}) {
  c.newDb("news-pool-db"); c.newDb(FEED_DB);
  const pool = c.dbs.get("news-pool-db").db, feed = c.dbs.get(FEED_DB).db;
  pool.exec(poolSql);
  c.handlers["d1 migrations"](["d1", "migrations", "apply", FEED_DB], join(REPO, "feed"));
  c.services["zenith-feed"] = hold ? [{ type: "plain_text", name: "TEST_COPIES_ONLY", text: "on" }] : [];
  const feedConfig = join(tempDir("zenith-feed-"), "wrangler.toml");
  writeFileSync(feedConfig, `name = "zenith-feed"\ndatabase_id = "${uuid(77)}"\n`);
  return { newsMonitor, feedConfig, pool, feed };
}
