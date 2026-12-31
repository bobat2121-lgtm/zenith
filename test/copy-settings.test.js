// The settings of a private copy: the list names every setting the Worker's code reads, the built config holds exactly
// the list's values, and a wrong copy.json stops. Made-up copies only.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { REPO, checkSwitches, copyVars, fence, fillConfig, mainValues, openCopy, parseArgs, scanSettings, scrub, workerSources, settingsOf } from "../scripts/copy/common.mjs";
import { copyFolder, dropTemp, editJson, tempDir } from "./helpers/copies.js";

after(dropTemp);
const SRC = join(REPO, "worker", "src");
const LIST = JSON.parse(readFileSync(join(REPO, "worker", "copy-switches.json"), "utf8"));
const TEMPLATE = readFileSync(join(REPO, "worker", "wrangler.copy.template.toml"), "utf8");
const MAIN_TOML = readFileSync(join(REPO, "worker", "wrangler.toml"), "utf8");
const config = (switches = {}) => ({ copy: "a00", worker: "zn-0a0b0c0d0e0f", origin: null, core_db_id: "00000000-0000-4000-8000-000000000001", mirror_db_id: "00000000-0000-4000-8000-000000000002", tick_offset_min: 3, switches });

test("settings: every setting the Worker's code reads is in the list, and every computed read is a known one", () => {
  const files = workerSources(SRC);
  const { names, problems } = scanSettings(files);
  assert.deepEqual(problems, []);
  assert.ok(names.length >= 93, `${names.length} settings found`);
  for (const n of ["DISCORD_BRIEF_WEBHOOK", "GROUND_REPLAY", "INTAKE_DEFAULTS", "GATE_FAST_CAP", "SEC_GAP_MS", "COPY_ID", "APP_TOKEN"]) assert.ok(names.includes(n), n);
  const known = new Set(LIST.map((s) => s.name));
  assert.deepEqual(names.filter((n) => !known.has(n)), [], "add each new setting to worker/copy-switches.json, with what a copy gets");
  checkSwitches(files, LIST);
  assert.deepEqual(LIST.map((s) => s.name).filter((n) => !names.includes(n)), [], "the list names a setting that nothing reads");
});

test("settings: the scan sees an unlisted setting in each form, and a read it cannot follow", () => {
  const stop = (files, re) => assert.throws(() => checkSwitches(files, LIST), re);
  for (const code of ["const a = env.NEW_SWITCH;", "if (env?.NEW_SWITCH) {}", 'serverOn(env, "NEW_SWITCH")']) stop({ "x.js": code }, /NEW_SWITCH, which worker\/copy-switches\.json does not list/);
  const gates = workerSources(SRC)["intake-gates.js"];
  stop({ "intake-gates.js": `${gates}\nconst z = base.NEW_SWITCH;` }, /NEW_SWITCH/);
  stop({ "intake-gates.js": `${gates}\nconst z = base[q];` }, /2 lines read a setting by a computed name/);
  stop({ "x.js": "const a = env[name];" }, /computed name/);
  stop({ "x.js": "const e = env;" }, /another name/);
  stop({ "x.js": "const { PUSH_ENABLED } = env;" }, /another name/);
  checkSwitches({ "x.js": "// env.NEW_SWITCH in a comment\nconst a = env.RECS; const b = env.DB; const c = env.READER_DESK;" }, LIST);
});

test("settings: the list is sorted, complete and gives no copy a Discord address, a live value or the main SEC pace", () => {
  assert.deepEqual(LIST.map((s) => s.name), LIST.map((s) => s.name).sort());
  for (const s of LIST) {
    assert.deepEqual(Object.keys(s), ["name", "kind", "owner_default", "copy_value"]);
    assert.ok(["var", "secret"].includes(s.kind), s.name);
    if (s.kind === "secret") { assert.equal(s.owner_default, null, s.name); assert.ok([null, "made", "owner"].includes(s.copy_value), s.name); }
    if (s.name.startsWith("DISCORD_")) assert.equal(s.copy_value, null);
  }
  assert.deepEqual(LIST.filter((s) => s.copy_value === "made").map((s) => s.name), ["ADMIN_TOKEN", "APP_TOKEN", "EARNINGS_TOKEN", "FEED_TOKEN", "GRADER_TOKEN", "OPS_TOKEN", "VAPID_PRIVATE_KEY", "VAPID_PUBLIC_KEY", "VAPID_SUBJECT"]);
  assert.deepEqual(LIST.filter((s) => s.copy_value === "owner").map((s) => s.name), ["CONTACT_EMAIL"]);
});

test("settings: the values of a copy, and copy.json's own choices over them", () => {
  assert.deepEqual(copyVars(config(), LIST), { ACT_RAISE: "off", ASK: "on", ASK_EXAMPLES: "on", ASK_EXTEND: "soon", ASK_TEXT: "on", AUX_TEXT_PRESS: "1", AUX_TEXT_SHOW: "1", COPY_ID: "a00", EARNINGS: "off", EARNINGS_CARD: "seven_four", EARNINGS_MS: "50000", EARNINGS_RETRY_MIN: "60", ENTITY_TAGS: "off", FEED_PULL: "on", GRADER_FIRE: "off", GRADER_SILENT: "off", LOGIN_LIMIT: "on", LOOK: "on", MINUTE_TICK: "on",
    OWNER_NUMBER: "reach", PAST_GRADES: "off", RECS: "off", ROUTE_NAMED: "on", SEC_GAP_MS: "5000", SEGMENT_FILTER: "off", TICK_OFFSET_MIN: "3", WORKER_NAME: "zn-0a0b0c0d0e0f" });
  const own = copyVars(config({ OWNER_GRADES: "on", SEC_GAP_MS: "2000" }), LIST);
  assert.equal(own.OWNER_GRADES, "on");
  assert.equal(own.SEC_GAP_MS, "2000");
  for (const [switches, re] of [
    [{ NO_SUCH: "on" }, /not a setting the Worker reads/], [{ DISCORD_BRIEF_WEBHOOK: "x" }, /never be set/], [{ DISCORD_NEW: "x" }, /never be set/], [{ APP_TOKEN: "x" }, /is a secret/],
    [{ COPY_ID: "a99" }, /own fields/], [{ TICK_OFFSET_MIN: "0" }, /own fields/], [{ WORKER_NAME: "zn-1a1b1c1d1e1f" }, /own fields/], [{ RECS: true }, /must be text/], [{ SEC_GAP_MS: "100" }, /150 to 60000/],
  ]) assert.throws(() => copyVars(config(switches), LIST), re, JSON.stringify(switches));
});

test("settings: the filled config names this copy alone and keeps the main one's crons and compatibility date", () => {
  const toml = fillConfig(TEMPLATE, config(), copyVars(config(), LIST));
  const line = (text, re) => re.exec(text)?.[1];
  for (const re of [/^crons = (.*)$/m, /^compatibility_date = (.*)$/m, /^main = (.*)$/m]) assert.equal(line(toml, re), line(MAIN_TOML, re), String(re));
  for (const s of ['name = "zn-0a0b0c0d0e0f"', 'WORKER_NAME = "zn-0a0b0c0d0e0f"', 'database_name = "zenith-a00-db"', 'database_name = "zenith-a00-news"', 'migrations_dir = "mirror-migrations"',
    'service = "zenith-feed"', 'entrypoint = "FeedEntry"', 'props = { copy = "a00" }', 'COPY_ID = "a00"', 'TICK_OFFSET_MIN = "3"', "preview_urls = false", 'main = "src/main.js"']) assert.ok(toml.includes(`\n${s}\n`), s);
  assert.ok(!/\{\{[A-Z]/.test(toml));
  const main = mainValues();
  fence(toml, "the config");
  for (const n of main.names) assert.ok(!toml.includes(`"${n}"`), `the config names ${n}`);
  assert.throws(() => fillConfig(TEMPLATE, { ...config(), mirror_db_id: null }, {}), /no database ids yet/);
  assert.throws(() => fillConfig(TEMPLATE, { ...config(), worker: null }, {}), /no Worker name yet/);
  // Another entry would run the copy without its guard, whatever the main config says.
  for (const main of ['main = "src/index.js"', "", 'main = "src/main.js"\nmain = "src/index.js"', "main = 'src/index.js'"]) assert.throws(() => fillConfig(TEMPLATE.replace('main = "src/main.js"', main), config(), {}), /without its guard/, main);
  assert.throws(() => fillConfig("name = \"{{OTHER}}\"", config(), {}), /unknown place/);
  for (const id of main.ids) assert.throws(() => fence(`x ${id.toUpperCase()} y`, "this"), /^Error: this holds a database id of the main Zenith$/);
});

test("the folder: both arguments are required, copy.json must agree, and no folder inside a repo is taken", () => {
  const folder = copyFolder("a00");
  assert.equal(openCopy({ copy: "a00", folder }).config.tick_offset_min, 1);
  assert.throws(() => openCopy({ folder }), /--copy/);
  assert.throws(() => openCopy({ copy: "a00" }), /--folder/);
  assert.throws(() => openCopy({ copy: "b1", folder }), /--copy/);
  assert.throws(() => openCopy({ copy: "a99", folder }), /copy\.json says a00/);
  assert.throws(() => openCopy({ copy: "a00", folder: join(REPO, "test", "fixtures", "copies", "a00") }), /inside a git work tree/);
  const repo = tempDir(); mkdirSync(join(repo, "in", "a00"), { recursive: true }); writeFileSync(join(repo, ".git"), "gitdir: elsewhere\n"); // a linked work tree has a .git file
  assert.throws(() => openCopy({ copy: "a00", folder: join(repo, "in", "a00") }), /inside a git work tree/);
  assert.throws(() => openCopy({ copy: "a00", folder: join(folder, "none") }), /names no folder/);
  for (const [change, re] of [
    [(c) => { c.tick_offset_min = 0; }, /1 to 4/], [(c) => { c.tick_offset_min = 5; }, /1 to 4/], [(c) => { c.core_db_id = "zenith-a00-db"; }, /not a database id/], [(c) => { c.extra = 1; }, /unknown field/],
    ...["zenith-a00", "zn-0A0B0C0D0E0F", "zn-0a0b0c0d0e0", "zn-0a0b0c0d0e0f-a00", ""].map((w) => [(c) => { c.worker = w; }, /worker must be zn-/]),
    [(c) => { c.mirror_db_id = c.core_db_id; }, /the same/], [(c) => { c.core_db_id = mainValues().ids[0]; }, /main Zenith/], [(c) => { c.origin = "https://a.example.com/x"; }, /without a path/],
    ...[["example.com", /must be a list/], [["https://example.com"], /plain hosts/], [["www.example.com"], /plain hosts/], [["Example.com"], /plain hosts/], [["example.com/a"], /plain hosts/], [["10.0.0.1"], /plain hosts/],
      [["com"], /plain hosts/], [["co.uk"], /is an ending/], [["www2.sec.gov"], /sec\.gov/], [["a.example.com", "a.example.com"], /twice/]].map(([v, re]) => [(c) => { c.never_open = v; }, re]),
  ]) {
    const dir = copyFolder("a00", { edit: (d) => editJson(join(d, "copy.json"), change) });
    assert.throws(() => openCopy({ copy: "a00", folder: dir }), re);
  }
  // never_open belongs to the set; without one the set's settings, and so its hash, are what they were.
  const { config } = openCopy({ copy: "a00", folder });
  assert.ok(!("never_open" in settingsOf(config)) && !("never_open" in settingsOf({ ...config, never_open: [] })));
  assert.deepEqual(settingsOf({ ...config, never_open: ["b.example.com", "a.example.com"] }).never_open, ["a.example.com", "b.example.com"]);
});

test("arguments: an unknown one stops, and nothing long enough to be a token is repeated", () => {
  assert.deepEqual(parseArgs(["--copy=a00", "--folder=C:\\x y", "--apply"], { flags: ["apply"] }), { copy: "a00", folder: "C:\\x y", apply: true });
  for (const a of ["--aply", "a00", "--apply=1", "--copy", "--start=x"]) assert.throws(() => parseArgs([a], { flags: ["apply"] }), /unknown argument/);
  assert.equal(scrub(`token ${"x".repeat(43)} end`), "token [removed] end");
});
