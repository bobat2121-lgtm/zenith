// scripts/copy/feed-admit.mjs: a copy's token hash and subscriptions into the feed's database. Runs against made-up
// folders in a temp directory; the stand-in for wrangler runs the SQL on an in-memory feed database.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main, mainValues } from "../scripts/copy/feed-admit.mjs";
import { feedDb, feedEnv, seedAt, addRow, ask, binding, quiet, sha, TOKENS } from "./helpers/feed.js";
import { registry } from "./stubs/pool.js";

const AT = "2026-06-15T00:00:00.000Z";
const sub = (key, over = {}) => ({ copy_id: "a00", source_key: key, lane: "aux_public", start_at: "2026-06-01T00:00:00.000Z", subscribed_at: AT, terms: null,
  polls_per_hour: 1, origin: "onboarding", status: "active", ...over });
const TWO = [sub("edgar_1234", { lane: "covered_sec" }), sub("src_000000000001", { terms: ["it's", " ", "TST"] })];

// A finished build whose catalog lists keys, and the line its deploy left: the tag is the commit, the manifest's hash
// and a random end.
const jsonText = (v) => `${JSON.stringify(v, null, 2)}\n`;
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
function build(dir, keys, { copy = "a00", deployed = true } = {}) {
  const src = join(dir, "out", "build", "worker", "src"), third = (n) => keys.filter((_, i) => i % 3 === n);
  mkdirSync(src, { recursive: true });
  const catalog = {
    "covered.json": { sources: Object.fromEntries(third(0).map((k) => [k, "TST"])), counterparty: Object.fromEntries(third(1).map((k) => [k, { role: "rival", affects: ["TST"] }])) },
    "aux-sources.json": { sources: Object.fromEntries(third(2).map((k) => [k, { entity: "tst", name: "TST", status: "public" }])), exclude: {} },
  };
  const files = {};
  for (const [f, v] of Object.entries(catalog)) { writeFileSync(join(src, f), jsonText(v)); files[`worker/src/${f}`] = sha(jsonText(v)); }
  const manifest = { copy, commit: COMMIT, rubric_version: "r-000000000000", files };
  writeFileSync(join(dir, "out", "manifest.json"), jsonText(manifest));
  const line = JSON.stringify({ at: AT, commit: COMMIT, tag: `${COMMIT.slice(0, 12)}-${sha(jsonText(manifest)).slice(0, 8)}-beef`, before: null, after: "v" });
  if (deployed) writeFileSync(join(dir, "deploys.jsonl"), `${line}\n`, { flag: "a" });
  return line;
}

function folder({ copy = "a00", rows = TWO, secrets = { FEED_TOKEN: TOKENS.a00 }, files = {} } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "zenith-admit-"));
  mkdirSync(join(dir, "out"));
  build(dir, rows.map((r) => r.source_key));
  const put = (name, v) => writeFileSync(join(dir, name), typeof v === "string" ? v : JSON.stringify(v));
  put("copy.json", { copy });
  put("out/subscriptions.json", rows);
  put("secrets.local.json", secrets);
  for (const [name, v] of Object.entries(files)) put(name, v);
  return dir;
}
// A config with a made-up database id, as the real one will have once the database exists.
const CONFIG = join(mkdtempSync(join(tmpdir(), "zenith-admit-cfg-")), "wrangler.toml");
writeFileSync(CONFIG, 'name = "zenith-feed"\ndatabase_id = "11111111-2222-3333-4444-555555555555"\n');

function go(dir, { db = feedDb(), args = [], copy = "a00", run, config = CONFIG } = {}) {
  const lines = [], commands = [];
  const wrangler = (a) => {
    commands.push(a);
    const at = (k) => a[a.indexOf(k) + 1];
    if (a.includes("--file")) { db.exec(readFileSync(at("--file"), "utf8")); return { ok: true, stdout: "src_000000000001 ran" }; }
    return { ok: true, stdout: `a line before\n${JSON.stringify([{ results: db.rows(at("--command")), success: true }])}` };
  };
  const say = (l) => lines.push(l);
  const code = main([`--copy=${copy}`, `--folder=${dir}`, ...args], { run: run ?? wrangler, now: Date.parse(AT), log: say, error: say, config });
  const text = lines.join("\n");
  for (const secret of [TOKENS.a00, sha(TOKENS.a00), "edgar_1234", "src_0000", "INSERT", "it's"]) assert.ok(!text.includes(secret), `printed ${secret}`);
  return { code, text, commands, db };
}
const subs = (db, copy = "a00") => db.rows("SELECT source_key, lane, start_at, subscribed_at, terms_json, polls_per_hour, origin, status FROM subscriptions WHERE copy_id = ? ORDER BY source_key", copy).map((r) => ({ ...r }));

test("without --apply it writes the SQL in the private folder, prints counts and one command, and runs nothing", () => {
  const dir = folder();
  const r = go(dir);
  assert.deepEqual([r.code, r.commands], [0, []]);
  assert.match(r.text, /2 subscriptions in the file, 1 with words/);
  assert.equal(r.text.match(/npx wrangler d1 execute zenith-feed-db --remote/g).length, 1);
  const sql = readFileSync(join(dir, "out", "feed-admit.sql"), "utf8");
  assert.ok(!sql.includes(TOKENS.a00), "the token itself is nowhere in the SQL");
  r.db.exec(sql);
  assert.deepEqual({ ...r.db.rows("SELECT * FROM feed_copies")[0] }, { copy_id: "a00", token_sha256: sha(TOKENS.a00), status: "active", created_at: AT });
  assert.deepEqual(subs(r.db), [
    { source_key: "edgar_1234", lane: "covered_sec", start_at: "2026-06-01T00:00:00.000Z", subscribed_at: AT, terms_json: null, polls_per_hour: 1, origin: "onboarding", status: "active" },
    { source_key: "src_000000000001", lane: "aux_public", start_at: "2026-06-01T00:00:00.000Z", subscribed_at: AT, terms_json: '["it\'s","TST"]', polls_per_hour: 1, origin: "onboarding", status: "active" },
  ]);
});

test("run again it changes only lane, words, charge and the token hash: no date, no status, no copy switched on, no source removed", () => {
  const { db } = go(folder(), { args: ["--apply"] });
  db.exec(`UPDATE subscriptions SET status = 'paused' WHERE source_key = 'edgar_1234'; UPDATE feed_copies SET status = 'off';
    INSERT INTO subscriptions (copy_id, source_key, lane, start_at, subscribed_at, terms_json, polls_per_hour, origin, status) VALUES ('a00', 'src_gone00000001', 'program', 's', 's', NULL, 4, 'onboarding', 'active'),
      ('a00', 'src_asked0000001', 'program', 's', 's', NULL, 4, 'ask', 'trial'), ('a99', 'src_gone00000001', 'program', 's', 's', NULL, 4, 'onboarding', 'active')`);
  const later = { start_at: "2026-07-01T00:00:00.000Z", subscribed_at: "2026-07-15T00:00:00.000Z" };
  const rows = [sub("edgar_1234", { ...later, lane: "covered_sec" }), sub("src_000000000001", { ...later, lane: "program", polls_per_hour: 4 }), sub("src_000000000002", later)];
  const token = "syn-token-second-cccccccccccccccccccccccc";
  const r = go(folder({ rows, secrets: { FEED_TOKEN: token } }), { db, args: ["--apply"] });
  assert.equal(r.code, 0, r.text);
  assert.match(r.text, /applied: 1 new, 2 already there/);
  assert.match(r.text, /1 in the file are paused in the feed and stay paused/);
  assert.match(r.text, /1 in the feed are not in the file: unchanged/);
  assert.deepEqual([db.rows("SELECT status FROM feed_copies")[0].status, db.rows("SELECT token_sha256 AS t FROM feed_copies")[0].t], ["off", sha(token)]);
  const now = Object.fromEntries(subs(db).map((s) => [s.source_key, s]));
  assert.deepEqual([now.edgar_1234.status, now.edgar_1234.subscribed_at], ["paused", AT]);
  assert.deepEqual(now.src_000000000001, { source_key: "src_000000000001", lane: "program", start_at: "2026-06-01T00:00:00.000Z", subscribed_at: AT, terms_json: null, polls_per_hour: 4, origin: "onboarding", status: "active" });
  assert.equal(now.src_000000000002.subscribed_at, later.subscribed_at);
  // Only --remove-missing removes, and never a source the copy asked for, nor another copy's.
  const m = go(folder({ rows, secrets: { FEED_TOKEN: token } }), { db, args: ["--apply", "--remove-missing"] });
  assert.match(m.text, /1 not in the file: removed/);
  assert.deepEqual(db.rows("SELECT copy_id, source_key, status FROM subscriptions WHERE source_key LIKE 'src_gone%' OR source_key LIKE 'src_asked%' ORDER BY 1, 2").map((x) => Object.values(x)),
    [["a00", "src_asked0000001", "trial"], ["a00", "src_gone00000001", "removed"], ["a99", "src_gone00000001", "active"]]);
  const back = go(folder({ rows: [...rows, sub("src_gone00000001")], secrets: { FEED_TOKEN: token } }), { db, args: ["--apply"] });
  assert.match(back.text, /1 in the file are removed in the feed and stay removed \(--restore-removed/);
});

test("a listed source the copy had asked for becomes the list's own and is on, with its old dates; the first build's rows keep their status", async () => {
  const { db } = go(folder(), { args: ["--apply"] });
  const at = "2026-06-10T00:00:00.000Z", keys = ["trial", "active", "paused", "removed"].map((s, i) => [`src_asked000000${i}`, s]);
  for (const [k, s] of keys) db.exec(`INSERT INTO subscriptions (copy_id, source_key, lane, start_at, subscribed_at, terms_json, polls_per_hour, origin, status) VALUES ('a00', '${k}', 'aux_fast', '${at}', '${at}', NULL, 30, 'ask', '${s}'),
    ('a99', '${k}', 'aux_fast', '${at}', '${at}', NULL, 30, 'ask', '${s}')`);
  db.exec("UPDATE subscriptions SET status = 'paused' WHERE source_key = 'edgar_1234'; UPDATE subscriptions SET status = 'removed' WHERE source_key = 'src_000000000001'");
  const rows = [...TWO, ...keys.map(([k]) => sub(k, { lane: "covered_release", polls_per_hour: 30 }))];
  const r = go(folder({ rows }), { db, args: ["--apply"] });
  assert.match(r.text, /4 in the file were asked for by the copy itself: they are the list's now, and on/);
  assert.match(r.text, /1 in the file are paused in the feed and stay paused/);
  assert.match(r.text, /1 in the file are removed in the feed and stay removed/);
  const now = Object.fromEntries(subs(db).map((s) => [s.source_key, s]));
  for (const [k] of keys) assert.deepEqual(now[k], { source_key: k, lane: "covered_release", start_at: at, subscribed_at: at, terms_json: null, polls_per_hour: 30, origin: "onboarding", status: "active" });
  assert.deepEqual([now.edgar_1234.status, now.src_000000000001.status], ["paused", "removed"]);
  assert.deepEqual(db.rows("SELECT origin, status FROM subscriptions WHERE copy_id = 'a99' ORDER BY source_key").map((x) => Object.values(x)), keys.map(([, s]) => ["ask", s]), "another copy's rows are its own");
  // Dropped from the list later, it goes as every other source of the list does.
  assert.match(go(folder(), { db, args: ["--apply", "--remove-missing"] }).text, /4 not in the file: removed/);
});

test("a source marked whole keeps coming whole after a publish that lists words for it; any other takes the list's words", async () => {
  const env = feedEnv(), db = env.DB, key = "src_000000000001", other = "src_000000000002";
  const words = (key, terms) => sub(key, { terms });
  const rows = [words(key, ["drone"]), words(other, ["drone"])];
  assert.equal(go(folder({ rows }), { db, args: ["--apply"] }).code, 0);
  for (const k of [key, other]) { seedAt(env, k, "2026-01-01T00:00:00.000Z"); addRow(env, k, { title: `kite ${k}` }); }
  const titles = async () => (await quiet(() => ask(env, "a00"))).out.rows.map((r) => r.title);
  assert.deepEqual(await titles(), []);
  assert.deepEqual((await binding(env, "a00").change({ token: TOKENS.a00, source_key: key, do: "take_everything" })).before.words, ["drone"]);
  const was = subs(db);
  assert.deepEqual(await titles(), [`kite ${key}`]);
  for (const terms of [["drone"], ["radar order"], null]) {
    assert.equal(go(folder({ rows: [words(key, terms), words(other, terms ?? ["drone"])] }), { db, args: ["--apply"] }).code, 0);
    assert.deepEqual([(await titles()), subs(db)[0]], [[`kite ${key}`], was[0]], JSON.stringify(terms));
  }
  // One the copy asked for whole, and the list then names with words.
  env.POOL_REGISTRY = registry({ result: "added", key: "src_000000000003" });
  await binding(env, "a00").propose({ token: TOKENS.a00, request_id: 101, source: { adapter: "rss", endpoint: "https://example.com/feed", name: "TST", entity: "tst", lane: "aux_public" } });
  assert.equal(go(folder({ rows: [...rows, words("src_000000000003", ["drone"])] }), { db, args: ["--apply"] }).code, 0);
  assert.deepEqual([subs(db)[2].terms_json, subs(db)[2].origin, subs(db)[2].status], [null, "onboarding", "active"]);
});

test("it stops while the copy's running build does not know every source in the file", () => {
  const stops = (want, dir, args = []) => {
    for (const a of [args, [...args, "--apply"]]) {
      const r = go(dir, { args: a });
      assert.equal(r.code, 1, r.text);
      assert.match(r.text, want);
      assert.deepEqual(r.commands, []);
      assert.throws(() => readFileSync(join(dir, "out", "feed-admit.sql")));
    }
  };
  const late = [...TWO, sub("src_000000000002"), sub("src_000000000003")], keys = late.map((r) => r.source_key);
  const write = (dir, rows) => writeFileSync(join(dir, "out", "subscriptions.json"), JSON.stringify(rows));
  // Two sources added to the list, the copy still on its old build.
  const dir = folder();
  write(dir, late);
  stops(/2 of the 4 sources in the file are not in the build's catalog \(first: row 3\): build and deploy/, dir);
  // Built, not deployed.
  const line = build(dir, keys, { deployed: false });
  stops(/not the one deployed last/, dir);
  writeFileSync(join(dir, "deploys.jsonl"), `${line}\n`, { flag: "a" });
  assert.equal(go(dir, { args: ["--apply"] }).code, 0, "deployed: it goes ahead, with keys of all three catalog lists");
  // A rollback is the last step: its line names the older build, or none.
  rmSync(join(dir, "out", "feed-admit.sql"));
  for (const tag of ["0123456789ab-00000000-beef", null]) {
    writeFileSync(join(dir, "deploys.jsonl"), `${JSON.stringify({ at: AT, rollback: true, commit: null, tag, before: "w", after: "v" })}\n`, { flag: "a" });
    stops(/not the one deployed last/, dir);
  }
  const broken = (change) => { const d = folder(); change(d); return d; };
  stops(/records no deploy/, broken((d) => rmSync(join(d, "deploys.jsonl"))));
  stops(/last line of deploys\.jsonl is not valid JSON/, broken((d) => writeFileSync(join(d, "deploys.jsonl"), "{")));
  stops(/no finished build/, broken((d) => rmSync(join(d, "out", "manifest.json"))));
  stops(/not this copy's build/, broken((d) => build(d, TWO.map((r) => r.source_key), { copy: "a99" })));
  stops(/not what its manifest says \(covered\.json\)/, broken((d) => writeFileSync(join(d, "out", "build", "worker", "src", "covered.json"), "{}")));
  stops(/not what its manifest says \(aux-sources\.json\)/, broken((d) => rmSync(join(d, "out", "build", "worker", "src", "aux-sources.json"))));
});

test("--restore-removed brings back the onboarding sources the file lists, dates kept, and what they missed arrives", async () => {
  const env = feedEnv(), db = env.DB, gone = "src_000000000001";
  const on = [sub("edgar_1234", { lane: "covered_sec" }), sub(gone), sub("src_000000000002")];
  assert.equal(go(folder({ rows: on }), { db, args: ["--apply"] }).code, 0);
  db.exec(`INSERT INTO subscriptions (copy_id, source_key, lane, start_at, subscribed_at, terms_json, polls_per_hour, origin, status) VALUES ('a00', 'src_asked0000001', 'program', 's', 's', NULL, 4, 'ask', 'removed'),
    ('a00', 'src_paused000001', 'program', 's', 's', NULL, 4, 'onboarding', 'paused'), ('a00', 'src_other0000001', 'program', 's', 's', NULL, 4, 'onboarding', 'removed'),
    ('a99', '${gone}', 'program', 's', 's', NULL, 4, 'onboarding', 'removed')`);
  for (const r of on) seedAt(env, r.source_key, "2026-01-01T00:00:00.000Z");
  addRow(env, gone, { title: "before" });
  const position = (await quiet(() => ask(env, "a00"))).out.positions[gone];
  const was = subs(db);
  // A stale file takes it away. The dry run reads the feed, changes nothing and says how many.
  const stale = folder({ rows: [on[0], on[2], sub("src_paused000001", { lane: "program", polls_per_hour: 4 })] });
  const dry = go(stale, { db, args: ["--remove-missing"] });
  assert.match(dry.text, /--remove-missing: 1 not in the file would be removed/);
  assert.deepEqual([dry.commands.length, dry.commands[0].includes("--file"), subs(db)], [1, false, was]);
  go(stale, { db, args: ["--remove-missing", "--apply"] });
  addRow(env, gone, { title: "while away" });
  assert.ok(!(await quiet(() => ask(env, "a00"))).out.sources.some((s) => s.source_key === gone));
  // The right file again.
  const right = folder({ rows: [...on, sub("src_asked0000001", { lane: "program", polls_per_hour: 4 }), sub("src_paused000001", { lane: "program", polls_per_hour: 4 })] });
  const look = go(right, { db, args: ["--restore-removed"] });
  assert.match(look.text, /--restore-removed: 1 in the file are removed in the feed and would be active again/);
  assert.equal(subs(db).find((s) => s.source_key === gone).status, "removed");
  const back = go(right, { db, args: ["--restore-removed", "--apply"] });
  assert.match(back.text, /--restore-removed: 1 in the file were removed in the feed, 0 are now/);
  assert.match(back.text, /1 in the file were asked for by the copy itself: they are the list's now, and on/);
  const asked = (s) => (s.source_key === "src_asked0000001" ? { ...s, origin: "onboarding", status: "active" } : s);
  assert.deepEqual(subs(db), was.map(asked), "its dates are the old ones; a paused and an unlisted source stay as they were");
  assert.equal(db.rows("SELECT status FROM subscriptions WHERE copy_id = 'a99'")[0].status, "removed");
  assert.deepEqual((await quiet(() => ask(env, "a00", { [gone]: position }))).out.rows.map((r) => r.title), ["while away"]);
});

test("it stops, writing no SQL, on a folder or a file that is not this copy's", () => {
  const stops = (want, opts, dir = folder(opts), more = {}) => {
    const r = go(dir, more);
    assert.equal(r.code, 1, r.text);
    assert.match(r.text, want);
    assert.deepEqual(r.commands, []);
    assert.throws(() => readFileSync(join(dir, "out", "feed-admit.sql")));
  };
  stops(/copy\.json names another copy/, { copy: "a99" });
  stops(/row 2: copy_id is not the copy/, { rows: [TWO[0], sub("src_000000000001", { copy_id: "a99" })] });
  stops(/--copy=<id> is required/, {}, undefined, { copy: "a0" });
  stops(/unknown argument --aply/, {}, undefined, { args: ["--aply"] });
  stops(/holds no rows/, { rows: [] });
  stops(/row 1: unknown lane/, { rows: [sub("src_1", { lane: "hourly" })] });
  stops(/row 1: polls_per_hour/, { rows: [sub("src_1", { polls_per_hour: 2 })] });
  stops(/listed twice/, { rows: [sub("src_1"), sub("src_1")] });
  for (const key of ["managed_x", "ia_x", "site_x", "probe_x", "edgar_latest", "A'; --", ""]) stops(/source_key is not usable/, { rows: [sub(key)] });
  stops(/origin must be onboarding/, { rows: [sub("src_1", { origin: "ask" })] });
  stops(/must be UTC times/, { rows: [sub("src_1", { start_at: "June" })] });
  stops(/no usable FEED_TOKEN/, { secrets: { ADMIN_TOKEN: "x" } });
  stops(/secrets\.local\.json is not valid JSON$/, { files: { "secrets.local.json": `{"FEED_TOKEN": "${TOKENS.a00}` } });
  const repo = folder();
  mkdirSync(join(repo, ".git"));
  stops(/inside a git work tree/, {}, repo);
  for (const v of mainValues()) {
    const config = join(mkdtempSync(join(tmpdir(), "zenith-admit-cfg-")), "wrangler.toml");
    writeFileSync(config, `database_id = "${v}"\n`);
    stops(/holds the main Worker's name or a database id/, {}, undefined, { config, args: ["--apply"] });
  }
});

test("--apply stops on a placeholder database id, on a read that fails and on SQL that fails, and shows no output", () => {
  const bad = join(mkdtempSync(join(tmpdir(), "zenith-admit-cfg-")), "wrangler.toml");
  writeFileSync(bad, 'database_id = "00000000-0000-0000-0000-000000000000"\n');
  const p = go(folder(), { args: ["--apply"], config: bad });
  assert.deepEqual([p.code, p.commands], [1, []]);
  assert.match(p.text, /placeholder/);
  for (const flag of ["--remove-missing", "--restore-removed"]) assert.match(go(folder(), { args: [flag], config: bad }).text, /placeholder/);
  let n = 0;
  const unread = go(folder(), { args: ["--apply"], run: () => { n++; return { ok: false, stdout: "src_000000000001 failed" }; } });
  assert.deepEqual([unread.code, n], [1, 1]);
  assert.match(unread.text, /nothing was changed/);
  const fails = go(folder(), { args: ["--apply"], run: (a) => (a.includes("--file") ? { ok: false, stdout: "INSERT" } : { ok: true, stdout: '[{"results":[]}]' }) });
  assert.equal(fails.code, 1);
  assert.match(fails.text, /did not run cleanly/);
});
