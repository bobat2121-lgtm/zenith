// Backup and restore of a private copy (scripts/copy/pair.mjs, backup.mjs, restore.mjs) on running made-up copies: a real
// build, the real feed and databases under D1's limits, and Wrangler in memory. What goes out comes back row for row, the
// next article arrives once, a mixed pair is refused, and a restore that stops half way takes no news in.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openCopy } from "../scripts/copy/common.mjs";
import { deploy } from "../scripts/copy/deploy.mjs";
import { backup, main as backupMain } from "../scripts/copy/backup.mjs";
import { LEASE_TRIES, main as restoreMain, restore } from "../scripts/copy/restore.mjs";
import { putWatch } from "../scripts/copy/earnings-watch.mjs";
import { LEASES, STATEMENT_MAX, contentHash, fileName, loadDump, loadStatements, openPair, parentsFirst, schemaOf, writeLoad } from "../scripts/copy/pair.mjs";
import { dropTemp, editJson, opsIn, tempDir } from "./helpers/copies.js";
import { addRow } from "./helpers/feed.js";
import { buildStep } from "./helpers/copy-cloud.js";
import { act, addNews, buildPair, gradeAll, keyOf, makePair, settle, tokensOf } from "./helpers/isolation.js";
import { dumpSql, pairCloud, redeployOn } from "./helpers/pair.js";

after(dropTemp);
let built;
before(async () => { built = await buildPair(); });

// Text that a careless writer breaks: quotes, line breaks, comment marks, characters of four bytes, and more than D1 takes
// in one statement.
const HARD = "It's a \"made-up\" text; -- no comment\nsecond line /* é 漢 😀 */ %s ?1 {x}";
const LONG = `${"'漢😀 ".repeat(30_000)}mklongend`;
const DAY = 24 * 3_600_000;
let clock = Date.now(); // a minute further each time, so that no two backups have one name
const later = () => (clock += 60_000);

// Two running copies with a day's work in them, each in a folder of its own. cloudOf(copy) is its Wrangler.
async function working({ long = false } = {}) {
  const parent = opsIn(tempDir()), own = {};
  for (const copy of ["a00", "a99"]) { cpSync(built[copy].folder, join(parent, copy), { recursive: true }); own[copy] = { ...built[copy], folder: join(parent, copy), opened: openCopy({ copy, folder: join(parent, copy) }) }; }
  const p = await makePair(built);
  for (const copy of ["a00", "a99"]) await settle(p[copy], p);
  addNews(p);
  for (const copy of ["a00", "a99"]) { await p[copy].tick(); await gradeAll(p[copy]); }
  await act(p.a00, p);
  if (long) {
    const db = p.a00.dbs.DB.db;
    db.prepare("INSERT INTO audit_log (at, actor, via, action, target_kind, before_json) VALUES ('t', 't', 't', 't', 't', ?)").run(JSON.stringify({ text: LONG }));
    db.prepare("UPDATE items SET excerpt = ?, title = ? WHERE id = 1").run(LONG, HARD);
    p.a00.dbs.NEWS.db.prepare("INSERT INTO items (pool_id, source_key, url, title, first_seen, body) VALUES (900001, 'src_made_up', 'https://example.com/long', ?, '2026-01-01T00:00:00.000Z', ?)").run(HARD, LONG);
  }
  // A quiet grader: its last run is long over.
  for (const copy of ["a00", "a99"]) p[copy].dbs.DB.exec("UPDATE runs SET last_seen_at = '2025-12-31T00:00:00.000Z'");
  return { p, own };
}
const imageOf = (dbs) => [dbs.DB, dbs.NEWS].map((db) => ({ rows: contentHash(db.db, { skip: ["meta", "mirror_meta"] }), schema: schemaOf(db.db), numbers: db.rows("SELECT name, seq FROM sqlite_sequence ORDER BY name").map((r) => ({ ...r })) }));
const metaOf = (dbs) => Object.fromEntries(dbs.DB.rows("SELECT key, value FROM meta ORDER BY key").map((r) => [r.key, r.value]));
const stateOf = (folder) => existsSync(join(folder, "backups", "restoring.json"));
const back = (o, io, pair, last = redeployOn({ steps: [] })) => restore(o.opened, io, { pair, now: later, ...last });

test("a full round: what was saved comes back row for row, with its numbering, seals and indexes; nothing of a row or a token is said", async () => {
  for (const transaction of [false, true]) {
    const { p, own } = await working({ long: true }), o = own.a00, c = p.a00, cloud = pairCloud({ ...c, built: o }, { transaction });
    const io = cloud.io(), was = imageOf(c.dbs), meta = metaOf(c.dbs);
    const name = backup(o.opened, io, { now: later() });
    assert.deepEqual(cloud.steps.filter((s) => !s.startsWith("sql")), ["export core", "time-travel core", "export mirror", "time-travel mirror"], "the core first");
    const dir = join(o.folder, "backups", name), info = JSON.parse(readFileSync(join(dir, "pair.json"), "utf8"));
    assert.deepEqual(readdirSync(dir).sort(), [fileName("core", info.pair), fileName("mirror", info.pair), "pair.json"].sort());
    assert.deepEqual([info.copy, info.core.bookmark, info.mirror.bookmark, info.core.rows.copy_identity], ["a00", "00000000-core-bookmark", "00000000-mirror-bookmark", 1]);
    assert.deepEqual(imageOf(c.dbs), was, "a backup changes nothing");

    // More work, a wrong grade wave, a new article: then back.
    addRow(p.feed, keyOf(built.a00, "testco", "edgar"), { title: "Testco Holdings opens a third plant" });
    await c.tick(); await gradeAll(c, 11);
    c.dbs.DB.exec("UPDATE runs SET last_seen_at = '2025-12-31T00:00:00.000Z'");
    const worse = imageOf(c.dbs);
    assert.notDeepEqual(worse, was);
    cloud.steps.length = 0;
    assert.equal(await back(o, io, name, redeployOn(cloud, c.dbs)), 0);
    assert.deepEqual(imageOf(c.dbs), was);
    assert.deepEqual(cloud.steps.filter((s) => /^(load|export|deploy$)/.test(s)), ["export core", "export mirror", "load mirror", "load core", "deploy"]);
    assert.deepEqual(cloud.heldAtDeploy, [...LEASES].sort(), "news is held until the new version runs");
    const now = metaOf(c.dbs);
    for (const k of LEASES) assert.ok(!(k in now), k);
    assert.ok("push_seen_at" in meta && !("push_seen_at" in now));
    delete meta.push_seen_at;
    assert.deepEqual(now, Object.fromEntries(Object.entries(meta).filter(([k]) => !k.startsWith("ops_"))));
    assert.throws(() => c.dbs.DB.exec("DELETE FROM grades"), /./, "the seals hold again");
    assert.ok(!stateOf(o.folder));
    // The state just before the restore is a pair of its own.
    const before = /backups\/(\S+)\. Run smoke/.exec(io.lines.join("\n"))[1];
    await back(o, cloud.io(), before);
    assert.deepEqual(imageOf(c.dbs), worse);
    const said = io.lines.join("\n");
    for (const word of ["mklong", "made-up", "Testco", "mka00", ...Object.values(tokensOf("a00"))]) assert.ok(!said.includes(word), word.slice(0, 8));
    assert.ok(!readdirSync(dir).some((f) => f.startsWith("load-")), "no load file is left behind");
  }
});

test("after a restore the copy runs: an article that came since the backup, and the next one, each arrive once; an alerted one alerts nobody again", async () => {
  const { p, own } = await working(), o = own.a00, c = p.a00, cloud = pairCloud({ ...c, built: o });
  const name = backup(o.opened, cloud.io(), { now: later() });
  const key = keyOf(built.a00, "testco", "edgar");
  const add = (title) => addRow(p.feed, key, { title, url: `https://example.com/${encodeURIComponent(title)}` });
  add("Testco Holdings opens a third plant");
  await c.tick(); await gradeAll(c); await c.tick();
  const highest = () => c.dbs.NEWS.rows("SELECT MAX(id) AS n FROM items")[0].n, top = highest();
  c.dbs.DB.exec("UPDATE runs SET last_seen_at = '2025-12-31T00:00:00.000Z'");
  await back(o, cloud.io(), name);
  assert.ok(highest() < top);
  add("Testco Holdings opens a fourth plant");
  c.heard.sent.length = 0;
  await c.tick(); await c.tick();
  for (const title of ["Testco Holdings opens its second plant", "Testco Holdings opens a third plant", "Testco Holdings opens a fourth plant"]) {
    assert.equal(c.dbs.DB.rows("SELECT COUNT(*) AS n FROM items WHERE title = ?", title)[0].n, 1, title);
    assert.equal(c.dbs.NEWS.rows("SELECT COUNT(*) AS n FROM items WHERE title = ?", title)[0].n, 1, title);
  }
  assert.equal(c.dbs.DB.rows("SELECT COUNT(*) AS n FROM items i WHERE i.nm_rowid > 0 AND NOT EXISTS (SELECT 1 FROM grades g WHERE g.item_id = i.id) AND title LIKE '%second plant'")[0].n, 0, "its grade came back with it");
  const told = [];
  for (const { url, body } of c.heard.sent) if (url === p.phones.a00.endpoint) told.push((await p.phones.a00.read(body)).title);
  assert.ok(told.length <= 1, JSON.stringify(told));
});

test("while EARNINGS is on, a restore puts the list of watched companies in again; off, it asks nothing", async () => {
  const { own, p } = await working(), o = own.a00, c = p.a00, cloud = pairCloud({ ...c, built: o }), { worker } = o.opened.config;
  const set = async (mode) => {
    editJson(join(o.folder, "copy.json"), (j) => { j.switches.EARNINGS = mode; j.origin = `https://${worker}.example.workers.dev`; });
    o.opened = openCopy({ copy: "a00", folder: o.folder });
    await buildStep(o.opened)();
  };
  const watched = () => c.dbs.DB.rows("SELECT subject FROM earnings_watch WHERE enabled = 1 ORDER BY id").map((r) => r.subject);
  const asked = [], fetch = async (url, init) => {
    asked.push(url);
    const { pathname, search } = new URL(url);
    if (pathname === "/health") return new Response("{}", { headers: { "x-zenith-copy": worker } });
    const r = await c.fetch(pathname + search, { method: init.method, token: c.env.ADMIN_TOKEN, ...(init.body ? { body: JSON.parse(init.body) } : {}) });
    return new Response(typeof r.text === "string" ? r.text : JSON.stringify(r.json), { status: r.status });
  };
  const io = () => Object.assign(cloud.io(), { fetch });
  writeFileSync(join(o.folder, "secrets.local.json"), JSON.stringify(tokensOf("a00")));
  const name = backup(o.opened, io(), { now: later() }); // from before the list
  await set("detect");
  await putWatch(o.opened, io());
  const all = watched();
  assert.ok(all.length > 1);
  await back(o, io(), name);
  assert.deepEqual(watched(), all);
  for (const k of LEASES) assert.ok(!(k in metaOf(c.dbs)), k);
  await set("off");
  asked.length = 0;
  await back(o, io(), name);
  assert.deepEqual([watched(), asked], [[], []]);

  // A list that is not taken does not undo the restore, and the words say what is left to do.
  await set("detect");
  const down = Object.assign(cloud.io(), { fetch: async () => new Response("", { status: 503 }) });
  await assert.rejects(back(o, down, name), /does not answer as its Worker \(503\)/);
  assert.ok(down.lines.some((l) => /earnings-watch\.mjs --apply/.test(l)));
  assert.ok(!stateOf(o.folder));
});

test("a mixed or changed pair is refused before anything runs, and no row is repeated in the refusal", async () => {
  const { p, own } = await working(), o = own.a00, cloud = pairCloud({ ...p.a00, built: o }), other = pairCloud({ ...p.a99, built: own.a99 });
  const save = async (opened, cl) => backup(opened, cl.io(), { now: later() });
  const one = await save(o.opened, cloud);
  addRow(p.feed, keyOf(built.a00, "testco", "edgar"), { title: "Testco Holdings opens a third plant" });
  await p.a00.tick();
  const two = await save(o.opened, cloud), theirs = await save(own.a99.opened, other);
  const at = (name, oo = o) => join(oo.folder, "backups", name), info = (dir) => JSON.parse(readFileSync(join(dir, "pair.json"), "utf8"));
  const dirOf = { one: at(one), two: at(two), theirs: at(theirs, own.a99) };
  let n = 0;
  const refused = async (re, change, from = "one") => {
    const name = `20250101T0000${String(n++).padStart(2, "0")}Z`, dir = at(name);
    cpSync(dirOf[from], dir, { recursive: true });
    change(dir, info(dir));
    cloud.steps.length = 0;
    await assert.rejects(back(o, cloud.io(), name), (e) => re.test(e.message) && !/Testco|made-up|example\.com/.test(e.message) || assert.fail(e.message), String(re));
    assert.deepEqual(cloud.steps, [], "nothing ran");
    rmSync(dir, { recursive: true });
  };
  const put = (dir, kind, text, i = info(dir)) => { // a file changed together with its hash
    writeFileSync(join(dir, fileName(kind, i.pair)), text);
    editJson(join(dir, "pair.json"), (j) => { j[kind].sha256 = sha(text); });
  };
  const { createHash } = await import("node:crypto"), sha = (t) => createHash("sha256").update(t).digest("hex");
  const fileOf = (dir, kind) => readFileSync(join(dir, fileName(kind, info(dir).pair)), "utf8");

  await refused(/names two pairs/, (dir) => editJson(join(dir, "pair.json"), (j) => { j.mirror = info(dirOf.two).mirror; }));
  await refused(/mirror file is not the one that was saved/, (dir, i) => copyFileSync(join(dirOf.two, fileName("mirror", info(dirOf.two).pair)), join(dir, fileName("mirror", i.pair))));
  await refused(/mirror file of pair \w+ is missing/, (dir, i) => rmSync(join(dir, fileName("mirror", i.pair))));
  await refused(/core file is not the one that was saved/, (dir) => writeFileSync(join(dir, fileName("core", info(dir).pair)), `${fileOf(dir, "core")} `));
  await refused(/backup of a99, not of a00/, () => {}, "theirs");
  await refused(/core file is a99's, not a00's/, (dir) => editJson(join(dir, "pair.json"), (j) => { j.copy = "a00"; }), "theirs");
  // Two good files of two times, with their hashes and counts made to fit: the rows themselves say it.
  await refused(/core is newer than its mirror: (nm_cursor|aux_nm_cursor) is \d+, and the mirror ends at \d+/, (dir) => {
    put(dir, "mirror", fileOf(dirOf.one, "mirror"));
    editJson(join(dir, "pair.json"), (j) => { const m = info(dirOf.one).mirror; j.mirror = { ...m, pair: j.pair }; });
  }, "two");
  await refused(/holds a mirror database/, (dir) => { put(dir, "core", fileOf(dir, "mirror")); editJson(join(dir, "pair.json"), (j) => { j.core = { ...j.mirror, pair: j.pair }; }); });
  await refused(/mirror file holds a core database/, (dir) => { put(dir, "mirror", fileOf(dir, "core")); editJson(join(dir, "pair.json"), (j) => { j.mirror = { ...j.core, pair: j.pair }; }); });
  // Rows that were changed by hand.
  const edit = (dir, kind, sql) => {
    const db = loadDump(fileOf(dir, kind), kind);
    for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'").all()) db.exec(`DROP TRIGGER "${name}"`);
    db.exec(sql);
    const text = dumpSql({ rows: (s) => db.prepare(s).all() });
    put(dir, kind, text);
    editJson(join(dir, "pair.json"), (j) => { for (const t of Object.keys(j[kind].rows)) j[kind].rows[t] = Number(db.prepare(`SELECT COUNT(*) AS n FROM "${t}"`).get().n); });
  };
  await refused(/not of one pair: 1 rows of items are another article/, (dir) => edit(dir, "core", "UPDATE items SET url = 'https://example.com/other' WHERE id = (SELECT MIN(id) FROM items WHERE nm_rowid > 0)"));
  await refused(/rows of (aux_)?items are not in it/, (dir) => edit(dir, "mirror", "DELETE FROM items WHERE id = 1"));
  await refused(/numbering of grades is behind its rows/, (dir) => edit(dir, "core", "UPDATE sqlite_sequence SET seq = 0 WHERE name = 'grades'"));
  await refused(/rows that point at no row/, (dir) => edit(dir, "core", "DELETE FROM items WHERE id IN (SELECT item_id FROM grades)"));
  await refused(/carries no seal/, (dir) => edit(dir, "mirror", "DELETE FROM copy_identity"));
  await refused(/does not hold the rows or migrations/, (dir) => editJson(join(dir, "pair.json"), (j) => { j.core.rows.grades++; }));
  await refused(/core file does not load: /, (dir) => put(dir, "core", `${fileOf(dir, "core")}INSERT INTO Testco;`));
  await refused(/no pair\.json/, (dir) => rmSync(join(dir, "pair.json")));
  await refused(/migrations that the build does not know, first 9999_x\.sql/, (dir) => {
    edit(dir, "core", "INSERT INTO d1_migrations (name) VALUES ('9999_x.sql')");
    editJson(join(dir, "pair.json"), (j) => { j.core.migrations.push("9999_x.sql"); });
  });
  for (const pair of [undefined, "..", `../../a99/backups/${theirs}`, "20240101T000000Z"]) await assert.rejects(back(o, cloud.io(), pair), /--pair=/);
  assert.equal(await back(o, cloud.io(), two), 0, "and the pair as it was saved goes in");
});

test("a load that fails: news stays held, whichever of the two it was; a tick takes nothing in; the same command finishes it, or the older state goes back", async () => {
  for (const [broken, goBack] of [["load core", false], ["load mirror", false], ["load core", true]]) {
    const { p, own } = await working(), o = own.a00, c = p.a00, cloud = pairCloud({ ...c, built: o });
    const was = imageOf(c.dbs), name = backup(o.opened, cloud.io(), { now: later() });
    addRow(p.feed, keyOf(built.a00, "testco", "edgar"), { title: "Testco Holdings opens a third plant" });
    await c.tick();
    const newer = imageOf(c.dbs);
    addRow(p.feed, keyOf(built.a00, "testco", "edgar"), { title: "Testco Holdings opens a fourth plant" });
    cloud.on[broken] = () => ({ status: 1, stdout: "Testco row text", stderr: "made-up failure: SQLITE_ERROR" });
    await assert.rejects(back(o, cloud.io(), name), (e) => /failed \(SQLITE_ERROR\)\. The copy stands still/.test(e.message) && !e.message.includes("Testco"));
    assert.ok(stateOf(o.folder));
    const still = () => c.dbs.DB.rows("SELECT COUNT(*) AS n FROM items")[0].n + c.dbs.NEWS.rows("SELECT COUNT(*) AS n FROM items")[0].n, n = still();
    await c.tick(); await c.tick();
    assert.equal(still(), n, "a tick between the two loads takes nothing in");
    // A restore of any other pair is refused until this one is done.
    delete cloud.on[broken];
    const state = JSON.parse(readFileSync(join(o.folder, "backups", "restoring.json"), "utf8"));
    cpSync(join(o.folder, "backups", name), join(o.folder, "backups", "20250101T000000Z"), { recursive: true });
    await assert.rejects(back(o, cloud.io(), "20250101T000000Z"), /has not finished/);
    cloud.steps.length = 0;
    await back(o, cloud.io(), goBack ? state.before : name);
    assert.ok(!cloud.steps.some((s) => s.startsWith("export")), "no second backup, of a half-loaded copy");
    assert.deepEqual(imageOf(c.dbs), goBack ? newer : was);
    await c.tick();
    for (const t of ["third", "fourth"]) assert.equal(c.dbs.DB.rows(`SELECT COUNT(*) AS n FROM items WHERE title = 'Testco Holdings opens a ${t} plant'`)[0].n, 1, t);
  }
});

test("a deploy that fails at the end keeps the news held, and the same command finishes; a build that cannot be deployed stops before anything", async () => {
  const { p, own } = await working(), o = own.a00, c = p.a00, cloud = pairCloud({ ...c, built: o });
  const name = backup(o.opened, cloud.io(), { now: later() }), leases = () => c.dbs.DB.rows("SELECT key FROM meta WHERE key LIKE 'tick_lease:%'").length;
  cloud.steps.length = 0;
  await assert.rejects(restore(o.opened, cloud.io(), { pair: name, now: later }), /is not on origin\/main/);
  assert.deepEqual(cloud.steps, []);
  await assert.rejects(back(o, cloud.io(), name, { onMain: () => {}, redeploy: async () => { throw new Error("made-up refusal"); } }), /made-up refusal/);
  assert.deepEqual([leases(), stateOf(o.folder)], [LEASES.length, true]);
  await back(o, cloud.io(), name);
  assert.deepEqual([leases(), stateOf(o.folder)], [0, false]);
});

test("ticks that run during the whole restore take nothing in, and a core whose load stopped in the middle of its file holds still too", async () => {
  const { p, own } = await working(), o = own.a00, c = p.a00, cloud = pairCloud({ ...c, built: o });
  const name = backup(o.opened, cloud.io(), { now: later() });
  addRow(p.feed, keyOf(built.a00, "testco", "edgar"), { title: "Testco Holdings opens a third plant" });
  // Every point of the core's file where a tick could fall, sampled: the leases are there as soon as meta is.
  const src = openPair(join(o.folder, "backups", name), "a00");
  const list = [...loadStatements(src.core, { there: schemaOf(c.dbs.DB.db), leases: Object.fromEntries(LEASES.map((k) => [k, "2999-01-01T00:00:00.000Z"])) })];
  const first = list.findIndex((s) => s.includes('INSERT INTO "meta"'));
  assert.ok(list.slice(0, first).every((s) => /^(PRAGMA|DROP (TRIGGER|INDEX|VIEW) )/.test(s)), "no table goes before the leases are in");
  const before = c.dbs.NEWS.rows("SELECT COUNT(*) AS n FROM items")[0].n;
  c.dbs.DB.exec(`INSERT INTO meta (key, value) VALUES ${LEASES.map((k) => `('${k}', '2999-01-01T00:00:00.000Z')`).join(", ")}`); // step 3
  for (let i = 0; i < list.length; i++) {
    c.dbs.DB.exec(list[i]);
    if (i % Math.ceil(list.length / 12) !== 0 && ![first - 2, first - 1, first, first + 3].includes(i)) continue;
    await c.tick("* * * * *", Date.now());
    assert.equal(c.dbs.NEWS.rows("SELECT COUNT(*) AS n FROM items")[0].n, before, `after statement ${i}`);
    const items = c.dbs.DB.rows("SELECT 1 AS n FROM sqlite_master WHERE name = 'items'").length ? c.dbs.DB.rows("SELECT COUNT(*) AS n FROM items WHERE title LIKE '%third plant'")[0].n : 0;
    assert.equal(items, 0);
  }
  src.core.close(); src.mirror.close();
});

test("it waits for a running tick, and stops on a copy that cannot be held, a grader at work or a lease that never comes back", async () => {
  const { p, own } = await working(), o = own.a00, c = p.a00, cloud = pairCloud({ ...c, built: o });
  const name = backup(o.opened, cloud.io(), { now: later() }), loads = () => cloud.steps.filter((s) => s.startsWith("load")).length;
  const busy = new Date(Date.now() + DAY).toISOString();
  c.dbs.DB.exec(`INSERT INTO meta (key, value) VALUES ('tick_lease:aux', '${busy}')`);
  await assert.rejects(back(o, cloud.io(), name), /did not give its lease back: nothing was changed/);
  assert.deepEqual([loads(), stateOf(o.folder), cloud.slept], [0, false, LEASE_TRIES - 1]);
  assert.deepEqual(c.dbs.DB.rows("SELECT key, value FROM meta WHERE key LIKE 'tick_lease:%'").map((r) => ({ ...r })), [{ key: "tick_lease:aux", value: busy }], "only the other's lease is left");
  // Given back while it waits.
  let tries = 0;
  await back(o, cloud.io({ sleep: async () => { if (++tries === 2) c.dbs.DB.exec("DELETE FROM meta WHERE key = 'tick_lease:aux'"); } }), name);
  assert.deepEqual([tries, loads()], [2, 2]);
  c.dbs.DB.exec(`UPDATE runs SET last_seen_at = '${new Date(clock).toISOString()}'`);
  await assert.rejects(back(o, cloud.io(), name), /a grader run was seen/);
  c.dbs.DB.exec("UPDATE runs SET last_seen_at = '2025-12-31T00:00:00.000Z'");
  for (const MINUTE_TICK of ["off", undefined]) {
    const off = pairCloud({ ...c, built: o }, { vars: { MINUTE_TICK } });
    await assert.rejects(back(o, off.io(), name), /MINUTE_TICK is off/);
    assert.ok(!off.steps.some((s) => /^(load|export)/.test(s)));
  }
});

test("without --apply both scripts print their commands and change nothing", async () => {
  const { p, own } = await working(), o = own.a00, cloud = pairCloud({ ...p.a00, built: o });
  const name = backup(o.opened, cloud.io(), { now: later() }), files = () => readdirSync(o.folder, { recursive: true }).sort().join("\n"), was = files();
  const never = { run: () => { throw new Error("ran"); }, sleep: async () => {} };
  // The build's commit, on the main branch of a repo made for it, so that the deploy at the end prints its commands too.
  const repo = tempDir(), git = (...a) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { encoding: "utf8" }).trim();
  git("init", "-q"); git("commit", "-q", "--allow-empty", "-m", "one"); git("update-ref", "refs/remotes/origin/main", "HEAD");
  editJson(join(o.folder, "out", "manifest.json"), (m) => { m.commit = git("rev-parse", "HEAD"); });
  editJson(join(o.folder, "copy.json"), (c) => { c.origin = p.a00.origin; });
  const dry = (argv, io) => restore(openCopy({ copy: "a00", folder: o.folder }), { ...io, apply: false }, { pair: argv.at(-1).slice("--pair=".length), onMain: () => {}, redeploy: (opened, x) => deploy(opened, x, { repo }) });
  for (const [main, args, words] of [[backupMain, [], ["d1 export zenith-a00-db --remote", "d1 export zenith-a00-news --remote"]], [dry, [`--pair=${name}`], ["tick_lease:feed", "wrangler deploy --tag", "d1 execute zenith-a00-news --remote --yes --file", "d1 execute zenith-a00-db --remote --yes --file"]]]) {
    const lines = [];
    assert.equal(await main(["--copy=a00", `--folder=${o.folder}`, ...args], { ...never, log: (l) => lines.push(l) }), 0);
    for (const w of words) assert.ok(lines.some((l) => l.includes(w)), w);
    assert.equal(files(), was);
  }
  await assert.rejects(restoreMain(["--copy=a00", `--folder=${o.folder}`, `--pair=${name}`], { ...never, log() {} }), /is not on origin\/main/);
  assert.throws(() => backupMain(["--copy=a99", `--folder=${o.folder}`], { ...never, log() {} }), /copy\.json says a00/);
});

test("the load file: no statement over the limit, a long text whole, every kind of value as it was, and parents before children", () => {
  const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE child (id INTEGER PRIMARY KEY AUTOINCREMENT, p INTEGER REFERENCES parent(id));
    CREATE TABLE parent (id INTEGER PRIMARY KEY, r REAL, b BLOB, t TEXT, j TEXT CHECK (json_valid(j)), k TEXT NOT NULL UNIQUE);
    CREATE TABLE "odd name" (a TEXT, b, PRIMARY KEY (a)) WITHOUT ROWID;
    CREATE INDEX by_t ON parent (t); CREATE TRIGGER no_update BEFORE UPDATE ON parent BEGIN SELECT RAISE(ABORT, 'sealed; never'); END;`);
  const put = db.prepare("INSERT INTO parent VALUES (?, ?, ?, ?, ?, ?)");
  put.run(1, 2, new Uint8Array([0, 1, 255]), HARD, "{}", "a");
  put.run(2, 1e300, null, "a\0b", JSON.stringify([LONG]), LONG);
  put.run(3n ** 39n, -0.5, new Uint8Array(0), "\\n and\n", JSON.stringify([LONG, LONG]), "'".repeat(70_000));
  put.run(4, Infinity, null, "", "1", "😀".repeat(40_001));
  db.exec("INSERT INTO child (p) VALUES (1), (2); DELETE FROM child WHERE id = 2; INSERT INTO \"odd name\" VALUES ('x', 1.5), ('y', 9007199254740993), ('z', NULL)");
  const list = [...loadStatements(db, { there: [] })];
  assert.ok(Math.max(...list.map((s) => Buffer.byteLength(s))) <= STATEMENT_MAX);
  const file = join(tempDir(), "load.sql");
  writeLoad(file, db, { there: schemaOf(db) });
  const again = loadDump(readFileSync(file, "utf8"), "the load file");
  assert.equal(contentHash(again), contentHash(db));
  assert.equal(again.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'child'").get().seq, 2, "a number once used is not used again");
  assert.deepEqual(parentsFirst(schemaOf(db).filter((o) => o.type === "table")), ["odd name", "parent", "child"]);
  // A core's meta keeps its place and the leases; one that is missing or has another shape is made anew, leases first.
  const core = new DatabaseSync(":memory:"), held = Object.fromEntries(LEASES.map((k) => [k, "2999-01-01T00:00:00.000Z"]));
  const META = "CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)";
  core.exec(`${META}; INSERT INTO meta VALUES ('nm_cursor', '7'), ('push_seen_at', 'x'), ('tick_lease:aux', 'old'), ('ops_beat:tick', 'old')`);
  for (const was of [META, "CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL, more TEXT)", "CREATE TABLE unrelated (id INTEGER)"]) {
    const live = new DatabaseSync(":memory:");
    live.exec(was);
    if (was !== META) assert.ok([...loadStatements(core, { there: schemaOf(live), leases: held })].some((s) => /^DROP TABLE IF EXISTS "meta"/.test(s)));
    writeLoad(file, core, { there: schemaOf(live), leases: held });
    live.exec(readFileSync(file, "utf8"));
    assert.deepEqual(Object.fromEntries(live.prepare("SELECT key, value FROM meta").all().map((r) => [r.key, r.value])), { ...held, nm_cursor: "7" });
    assert.equal(live.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table'").get().n, 1);
  }
  // The hash sees one changed value of any kind.
  again.exec("DROP TRIGGER no_update; UPDATE parent SET r = 3 WHERE id = 1");
  assert.notEqual(contentHash(again), contentHash(db));
});
