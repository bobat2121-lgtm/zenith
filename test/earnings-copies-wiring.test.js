// Two copies with earnings summaries on, wired wrongly: the other's databases, build or backup, one process for both, and a database
// that changes under a running Worker. The two `todo` tests are leaks that stay open, each with its reason: both need a person
// who goes past the scripts by hand.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { cpSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { dropTemp, editJson, loadBuilt, tempDir } from "./helpers/copies.js";
import { freshWorker, makePair, runCopy, signIn } from "./helpers/isolation.js";
import { pairCloud, redeployOn } from "./helpers/pair.js";
import { checkBuild, openCopy } from "../scripts/copy/common.mjs";
import { backup } from "../scripts/copy/backup.mjs";
import { restore } from "../scripts/copy/restore.mjs";
import { schemaOf, writeLoad } from "../scripts/copy/pair.mjs";
import { sealRow } from "./helpers/copy-dbs.js";
import { COPIES, DOORS, EARNINGS_ON, ETOK, OWN, PAGES, builds, card, changedTables, claim, moved, oneBuild, otherOf, seed, shots, snapshot, submit, w, wordsOf, work, workingPair } from "./helpers/earnings-copies.js";

after(dropTemp);
let built;
before(async () => { built = await builds(); });
const both = async (fn) => { for (const copy of COPIES) await fn(copy, otherOf(copy)); };

// What a badly wired Worker answers when its own analyst's routine, app, administrator and browser ask it.
async function askAll(c, cookie) {
  const out = [];
  const asked = async (path, opts) => { try { return await c.fetch(path, opts); } catch (e) { return { status: e?.name ?? "Error", text: "" }; } };
  for (const [what, path, opts] of DOORS(1)) for (const t of ["ADMIN_TOKEN", "APP_TOKEN", "EARNINGS_TOKEN"]) out.push({ what: `${what} (${t})`, ...(({ status, text }) => ({ status, text }))(await asked(path, { ...opts, token: c.env[t] })) });
  for (const path of PAGES(1)) out.push({ what: path, ...(({ status, text }) => ({ status, text }))(await asked(path, { cookie })) });
  return out;
}
const WIRINGS = {
  "the other's own database": ["core_db", (own, other) => ({ ...own, DB: other.DB })],
  "the other's news database": ["mirror_db", (own, other) => ({ ...own, NEWS: other.NEWS })],
  "both of the other's databases": ["core_db", (own, other) => ({ ...own, DB: other.DB, NEWS: other.NEWS })],
  "its two databases the wrong way round": ["core_db", (own) => ({ ...own, DB: own.NEWS, NEWS: own.DB })],
  "the other's databases and the other's name": ["build", (own, other) => ({ ...own, DB: other.DB, NEWS: other.NEWS, COPY_ID: other.COPY_ID })],
  "the other's build": ["build", (own) => own, true],
  "no name": ["config", (own) => ({ ...own, COPY_ID: "" })],
};
async function wired(p, copy, [, env, swapBuild], guarded = true) {
  const other = otherOf(copy), b = p.built[swapBuild ? other : copy], loaded = await loadBuilt(b.dir);
  return runCopy({ ...b, copy }, env(p[copy].env, p[other].env), { loaded, worker: await freshWorker(loaded.imp, { guarded }) });
}

for (const [what, w0] of Object.entries(WIRINGS)) {
  test(`a Worker with ${what}`, async () => {
    const p = await workingPair(built);
      await both(async (copy, other) => {
      const c = await wired(p, copy, w0), was = shots(p);
      for (const r of await askAll(c, p[copy].cookie)) { assert.equal(r.status, 503, r.what); assert.equal(r.text, `{"error":"copy_mismatch","reason":"${w0[0]}"}`); }
      for (const cron of ["* * * * *", "0 11,12 * * *"]) assert.deepEqual((await c.tick(cron)).sent, []);
      assert.deepEqual(moved(p, was), []);
    });
  });
}

test("control: with the guard taken out, the same look finds the other copy's sheet, card and texts", async () => {
  const found = {};
  for (const what of ["the other's own database", "the other's build"]) {
    const p = await workingPair(built), c = await wired(p, "a00", WIRINGS[what], false);
    const all = await askAll(c, p.a00.cookie);
    found[what] = [...new Set(all.flatMap((r) => wordsOf("a99", r.text)))];
  }
  assert.ok(found["the other's own database"].includes(w("a99", "card")));
  assert.ok(found["the other's build"].includes(w("a99", "sheet")), JSON.stringify(found));
});

// --- Builds -------------------------------------------------------------------------------------------------------------
const folderOf = (b) => { const dir = join(tempDir(), b.copy); cpSync(b.folder, dir, { recursive: true }); return dir; };
test("a build folder with the other copy's sheets, name or whole build put in it: the deploy check", () => {
  const swaps = {
    "its sheets file": (dir, o) => cpSync(join(o.dir, "worker/src/rubric.generated.js"), join(dir, "out/build/worker/src/rubric.generated.js")),
    "its name file": (dir, o) => cpSync(join(o.dir, "worker/src/copy-id.generated.js"), join(dir, "out/build/worker/src/copy-id.generated.js")),
    "its whole build": (dir, o) => cpSync(o.dir, join(dir, "out/build"), { recursive: true }),
    "its whole build and list": (dir, o) => { cpSync(o.dir, join(dir, "out/build"), { recursive: true }); cpSync(join(o.folder, "out/manifest.json"), join(dir, "out/manifest.json")); },
    "its settings after the build": (dir, o) => editJson(join(dir, "copy.json"), (j) => { j.core_db_id = o.opened.config.core_db_id; }),
  };
  for (const copy of COPIES) for (const [what, swap] of Object.entries(swaps)) {
    const dir = folderOf(built[copy]);
    assert.ok(checkBuild(openCopy({ copy, folder: dir })));
    swap(dir, built[otherOf(copy)]);
    assert.throws(() => checkBuild(openCopy({ copy, folder: dir })), /not what was built|build, not|changed after the build/, `${copy} with ${what}`);
  }
});

test("the same swapped sheets file, put live by hand, past the deploy check", { todo: "the Worker checks the name of its build, not its sheets: only the deploy check does" }, async () => {
  const p = await workingPair(built), dir = folderOf(built.a00);
  cpSync(join(built.a99.dir, "worker/src/rubric.generated.js"), join(dir, "out/build/worker/src/rubric.generated.js"));
  const loaded = await loadBuilt(join(dir, "out/build"));
  const c = await runCopy(built.a00, p.a00.env, { loaded, worker: await freshWorker(loaded.imp) });
  await p.a00.fetch("/v1/earnings/action", { token: p.a00.env.APP_TOKEN, body: { action: "regenerate", event_id: 1 } });
  const r = await claim(c, ETOK("a00"), { event_id: 1 });
  const got = wordsOf("a99", r.text);
  assert.deepEqual(got, []);
});

test("a stale build: an older build of the same copy, on today's databases", async () => {
  const old = {};
  for (const copy of COPIES) old[copy] = await oneBuild(copy, { sheetWord: "oldsheet", commit: "d".repeat(40) });
  const p = await workingPair(built);
  await both(async (copy, other) => {
    const loaded = await loadBuilt(old[copy].dir), c = await runCopy(old[copy], p[copy].env, { loaded, worker: await freshWorker(loaded.imp) });
    const was = snapshot(p[other].dbs), r = await claim(c, ETOK(copy), { event_id: 2 });
    assert.equal(r.status, 200);
    assert.ok(r.text.includes(w(copy, "oldsheet")), "its own older sheet");
    const all = await askAll(c, p[copy].cookie);
    assert.deepEqual([...wordsOf(other, r.text), ...all.flatMap((x) => wordsOf(other, x.text))], []);
    assert.deepEqual(changedTables(was, snapshot(p[other].dbs)), []);
  });
});

// --- One process, shared memory -----------------------------------------------------------------------------------------
test("two copies in one process, asked at the same moment", async () => {
  const p = await workingPair(built);
  const jobs = [];
  for (let i = 0; i < 40; i++) for (const copy of COPIES) {
    const c = p[copy], direct = (path, init) => c.worker.fetch(new Request(`${c.origin}${path}`, init), c.env, { waitUntil() {} }).then(async (r) => ({ copy, status: r.status, text: await r.text() }));
    const auth = (t) => ({ headers: { authorization: `Bearer ${t}` } });
    jobs.push(direct("/v1/earnings", auth(c.env.APP_TOKEN)), direct("/v1/earnings?view=event&e=1", auth(c.env.APP_TOKEN)), direct("/p/earnings?e=1", { headers: { cookie: c.cookie } }),
      direct("/v1/earnings/claim", { method: "POST", body: '{"event_id":2}', ...auth(ETOK(copy)) }));
  }
  const all = await Promise.all(jobs);
  assert.deepEqual(all.filter((r) => wordsOf(otherOf(r.copy), r.text).length), []);
  assert.ok(COPIES.every((x) => all.filter((r) => r.copy === x && wordsOf(x, r.text).length).length > 100));
  assert.deepEqual(COPIES.map((x) => all.filter((r) => r.copy === x && r.text.includes("claim_id")).length), [1, 1], "one claim each");
});

test("one program, loaded once and unguarded, serving both copies' databases in turn: what it remembers", async () => {
  const p = await workingPair(built), { imp } = await loadBuilt(built.a00.dir), index = (await imp("index.js")).default;
  const at = async (copy, path, opts) => (await runCopy({ ...built.a00, copy }, p[copy].env, { loaded: { imp, worker: index }, worker: index })).fetch(path, opts);
  const db = (copy, text) => wordsOf(copy, text).filter((x) => !/sheet|rule/.test(x)); // the sheets are in the program, not remembered
  for (let i = 0; i < 6; i++) for (const copy of ["a00", "a99", "a99", "a00"]) {
    const e = p[copy].env;
    for (const [path, opts] of [["/v1/earnings", { token: e.APP_TOKEN }], ["/v1/earnings?view=event&e=1", { token: e.APP_TOKEN }], ["/v1/earnings?view=tile", { token: e.APP_TOKEN }], ["/v1/calendar", { token: e.APP_TOKEN }],
      ["/v1/earnings/claim", { token: ETOK(copy), body: { event_id: 1 } }], ...PAGES(1).map((x) => [x, { cookie: p[copy].cookie }])]) {
      const r = await at(copy, path, opts);
      assert.deepEqual(db(otherOf(copy), r.text), [], `${copy} ${path}`);
    }
  }
});

// The names of the sources that a copy added itself are kept for 60 seconds, but only for the database they were read from.
test("the same program: the sources one copy added are not remembered for the other", async () => {
  const p = await makePair(built, { env: EARNINGS_ON }), { imp } = await loadBuilt(built.a00.dir), index = (await imp("index.js")).default, lists = await imp("source-lists.js"), key = (copy) => `src_${copy === "a00" ? "0" : "9"}00000000000`;
  for (const copy of COPIES) p[copy].env.DB.db.prepare("INSERT INTO added_sources (source_key, name, host, adapter, lane, entity, status_label, state, added_at) VALUES (?, ?, ?, 'rss', 'aux_public', ?, 'media', 'live', ?)")
    .run(key(copy), `Made-up site ${w(copy, "source")}`, `${copy}.example.com`, `site_${copy}`, new Date().toISOString());
  for (const copy of COPIES) p[copy].cookie = await signIn(p[copy]);
  for (const copy of ["a00", "a99", "a00"]) {
    const c = await runCopy({ ...built.a00, copy }, p[copy].env, { loaded: { imp, worker: index }, worker: index });
    assert.equal((await c.fetch("/p/today", { cookie: p[copy].cookie })).status, 200);
    assert.deepEqual([lists.isAdded(key(copy)), lists.isAdded(key(otherOf(copy)))], [true, false], copy);
  }
});

test("a running Worker whose database binding is changed to the other copy's while it stays warm", async () => {
  const p = await workingPair(built), loaded = await loadBuilt(built.a00.dir), worker = await freshWorker(loaded.imp);
  const right = await runCopy(built.a00, p.a00.env, { loaded, worker });
  assert.equal((await right.fetch("/health")).status, 200);                    // the guard looks once and remembers "ok"
  const c = await runCopy(built.a00, { ...p.a00.env, DB: p.a99.env.DB, NEWS: p.a99.env.NEWS }, { loaded, worker }); // same program, new bindings
  const was = snapshot(p.a99.dbs), all = await askAll(c, p.a00.cookie);
  const got = [...new Set(all.flatMap((r) => wordsOf("a99", r.text)))], wrote = changedTables(was, snapshot(p.a99.dbs));
  assert.deepEqual([got, wrote], [[], []]);
  assert.ok(all.every((r) => r.status === 503));
  assert.equal((await right.fetch("/v1/earnings", { token: p.a00.env.APP_TOKEN })).status, 200, "the right databases still answer");
  let reads = 0;                                                                // and a right copy asks for its seal once, not every time
  const DB = new Proxy(p.a00.env.DB, { get: (t, k) => (k === "prepare" ? (sql) => { if (/copy_identity/.test(sql)) reads++; return t.prepare(sql); } : typeof t[k] === "function" ? t[k].bind(t) : t[k]) });
  const again = await loadBuilt(built.a00.dir), one = await runCopy(built.a00, { ...p.a00.env, DB }, { loaded: again, worker: await freshWorker(again.imp) });
  for (let i = 0; i < 5; i++) await one.fetch("/v1/earnings", { token: p.a00.env.APP_TOKEN });
  assert.equal(reads, 1);
});

// --- Backups --------------------------------------------------------------------------------------------------------------
const saved = async (p, from) => {
  const parent = tempDir(), made = {};
  for (const x of COPIES) {
    cpSync(built[x].folder, join(parent, x), { recursive: true });
    const b = { ...built[x], folder: join(parent, x), opened: openCopy({ copy: x, folder: join(parent, x) }) };
    made[x] = { b, cloud: pairCloud({ ...p[x], built: b }) };
    p[x].dbs.DB.exec("UPDATE runs SET last_seen_at = '2025-12-31T00:00:00.000Z'");
  }
  const name = backup(made[from].b.opened, made[from].cloud.io(), { now: Date.now() - 60_000 });
  return { made, name, parent };
};
const loadByHand = (p, copy, from, dir) => {
  for (const [kind, k] of [["core", "DB"], ["mirror", "NEWS"]]) {
    const mine = p[copy].dbs[k], file = join(dir, `${kind}-hand.sql`);
    writeLoad(file, p[from].dbs[k].db, { there: schemaOf(mine.db) });
    mine.exec(readFileSync(file, "utf8"));
  }
};

test("a backup of the other copy, with its summaries in it, given to the restore script", async () => {
  await both(async (copy, other) => {
    const p = await workingPair(built), { made, name, parent } = await saved(p, other), dir = join(parent, copy, "backups", name);
    assert.ok(readFileSync(join(parent, other, "backups", name, JSON.parse(readFileSync(join(parent, other, "backups", name, "pair.json"), "utf8")).core.file ?? `core-${JSON.parse(readFileSync(join(parent, other, "backups", name, "pair.json"), "utf8")).pair}.sql`), "utf8").includes(w(other, "card")), "the backup does hold the summaries");
    cpSync(join(parent, other, "backups"), join(parent, copy, "backups"), { recursive: true });
    const was = shots(p);
    await assert.rejects(restore(made[copy].b.opened, made[copy].cloud.io(), { pair: name }), new RegExp(`a backup of ${other}, not of ${copy}`));
    editJson(join(dir, "pair.json"), (j) => { j.copy = copy; });
    await assert.rejects(restore(made[copy].b.opened, made[copy].cloud.io(), { pair: name }), new RegExp(`the core file is ${other}'s, not ${copy}'s`));
    assert.deepEqual(moved(p, was), []);
  });
});

test("the same backup loaded by hand, past the script", async () => {
  await both(async (copy, other) => {
    const p = await workingPair(built);
    loadByHand(p, copy, other, tempDir());
    assert.ok(JSON.stringify(snapshot(p[copy].dbs)).includes(w(other, "card")), "its rows are in there");
    const loaded = await loadBuilt(built[copy].dir), c = await runCopy(built[copy], p[copy].env, { loaded, worker: await freshWorker(loaded.imp) }), was = shots(p);
    for (const r of await askAll(c, p[copy].cookie)) assert.equal(r.status, 503, r.what);
    assert.deepEqual((await c.tick()).sent, []);
    assert.deepEqual(moved(p, was), []);
    assert.throws(() => p[copy].dbs.DB.exec(`UPDATE copy_identity SET copy_id = '${copy}'`), /sealed/);
    assert.throws(() => sealRow(p[copy].dbs.DB, copy, "core"), /sealed|UNIQUE/);
  });
});

test("only the other copy's earnings tables loaded by hand, the seal left as it was", { todo: "one seal stands for a whole database, and an earnings row names no copy" }, async () => {
  const p = await workingPair(built), mine = p.a00.dbs.DB, theirs = p.a99.dbs.DB;
  const tables = theirs.rows("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'earnings_%'").map((t) => t.name);
  for (const t of theirs.rows("SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name LIKE 'earnings_%'")) mine.exec(`DROP TRIGGER ${t.name}`);
  for (const t of tables) {
    mine.exec(`DELETE FROM ${t}`);
    for (const r of theirs.rows(`SELECT * FROM ${t}`)) mine.db.prepare(`INSERT INTO ${t} (${Object.keys(r).join(", ")}) VALUES (${Object.keys(r).map(() => "?").join(", ")})`).run(...Object.values(r));
  }
  const loaded = await loadBuilt(built.a00.dir), c = await runCopy(built.a00, p.a00.env, { loaded, worker: await freshWorker(loaded.imp) });
  const got = [...new Set((await askAll(c, p.a00.cookie)).flatMap((r) => wordsOf("a99", r.text)))];
  assert.deepEqual(got, []);
});

test("a copy put back on its own backup: its summaries return, the other is untouched", async () => {
  const p = await workingPair(built), { made, name } = await saved(p, "a00"), other = snapshot(p.a99.dbs);
  const before = p.a00.dbs.DB.rows("SELECT * FROM earnings_summaries").length;
  const later = await claim(p.a00, ETOK("a00"), { event_id: 2 });
  assert.equal(later.status, 200);
  await restore(made.a00.b.opened, made.a00.cloud.io(), { pair: name, ...redeployOn(made.a00.cloud) });
  const loaded = await loadBuilt(built.a00.dir), c = await runCopy(built.a00, p.a00.env, { loaded, worker: await freshWorker(loaded.imp) });
  assert.equal(p.a00.dbs.DB.rows("SELECT * FROM earnings_summaries").length, before);
  assert.ok((await c.fetch("/v1/earnings", { token: c.env.APP_TOKEN })).text.includes(w("a00", "card")));
  assert.equal((await submit(c, ETOK("a00"), later.json.claim_id, card("a00", 2))).status, 409, "a claim made after the backup is no longer known");
  assert.deepEqual(changedTables(other, snapshot(p.a99.dbs)), []);
  assert.deepEqual(wordsOf("a99", JSON.stringify(snapshot(p.a00.dbs))), []);
});
