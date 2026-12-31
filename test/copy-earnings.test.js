// What a private copy's scripts do for its earnings cards: the sixth token, what a build refuses to take from another copy,
// the list of companies whose results are watched, and the binding that no copy may hold. Made-up copies against the
// stand-in for Wrangler and the real admin route; nothing here reaches a network.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BINDINGS, OWNER_BINDINGS, compareLive, copyVars, jsonText, openCopy } from "../scripts/copy/common.mjs";
import { create } from "../scripts/copy/create.mjs";
import { deploy } from "../scripts/copy/deploy.mjs";
import { main as watchMain, putWatch, watchList } from "../scripts/copy/earnings-watch.mjs";
import { buildSources } from "../scripts/copy/gen-sources.mjs";
import { doors, isolationLive } from "../scripts/copy/isolation-live.mjs";
import { publish, savePack } from "../scripts/copy/publish.mjs";
import { TOKENS } from "../scripts/copy/secrets.mjs";
import { sourceKey } from "../scripts/copy/source-key.mjs";
import { bare, besideCopies, buildStep, cloud, ioFor, repo } from "./helpers/copy-cloud.js";
import { REPO, WORKERS, builtCopy, copyFolder, dropTemp, editJson, tempDir, writePool } from "./helpers/copies.js";

after(dropTemp);
const readJson = (...path) => JSON.parse(readFileSync(join(...path), "utf8"));

// A test copy that runs, with its first good set. -> { c, folder, open, watched, publish }
async function running(copy = "a00", { edit } = {}) {
  const c = cloud(), beside = besideCopies(c), folder = bare(copy, { edit }), open = () => openCopy({ copy, folder });
  const opened = open();
  await create(opened, ioFor(c), { repo, build: buildStep(opened) });
  savePack(open(), Date.parse("2026-12-01T00:00:00Z"));
  c.asked.length = 0;
  return { c, folder, open,
    watched: () => c.dbs.get(`zenith-${copy}-db`).db.rows("SELECT pipeline || ' ' || subject AS w, enabled FROM earnings_watch ORDER BY id").map((r) => `${r.w}${r.enabled ? "" : " off"}`),
    publish: (words = {}, over = {}) => { const io = ioFor(c, over); return publish(open(), io, { repo, build: buildStep(open()), newsMonitor: beside.newsMonitor, feedConfig: beside.feedConfig, now: () => Date.parse("2026-12-20T00:00:00Z"),
      ask: async () => ({ passed: 1, failed: 0, results: [] }), ...words }).then(() => io.lines); } };
}

// --- The sixth token ----------------------------------------------------------------------------------------------
test("a running copy with five tokens cannot be published; create.mjs again adds the sixth, keeps the five, and it can", async () => {
  const r = await running(), file = join(r.folder, "secrets.local.json");
  const { EARNINGS_TOKEN, ...five } = readJson(file);
  writeFileSync(file, jsonText(five));
  delete r.c.secrets.EARNINGS_TOKEN;
  await assert.rejects(r.publish(), /secret EARNINGS_TOKEN is missing/);
  const io = ioFor(r.c);
  await create(r.open(), io, { repo, build: buildStep(r.open()) });
  assert.ok(io.lines.includes("EARNINGS_TOKEN made, the others kept"));
  const now = readJson(file);
  assert.deepEqual([Object.keys(now), { ...now, EARNINGS_TOKEN: null }], [TOKENS, { ...five, EARNINGS_TOKEN: null }]);
  assert.ok(now.EARNINGS_TOKEN !== EARNINGS_TOKEN && r.c.secrets.EARNINGS_TOKEN === now.EARNINGS_TOKEN && !io.lines.join("\n").includes(now.EARNINGS_TOKEN));
  await r.publish();
});

test("the earnings token of another copy stops, like every other", async () => {
  const parent = tempDir(), c = cloud(), tokens = (n) => Object.fromEntries(TOKENS.map((t) => [t, `${n}-${t.toLowerCase()}`.padEnd(43, "0")]));
  writeFileSync(join(bare("a99", { parent }), "secrets.local.json"), jsonText(tokens("made-up-b")));
  const folder = bare("a00", { parent });
  writeFileSync(join(folder, "secrets.local.json"), jsonText({ ...tokens("made-up-a"), EARNINGS_TOKEN: tokens("made-up-b").EARNINGS_TOKEN }));
  await assert.rejects(create(openCopy({ copy: "a00", folder }), ioFor(c)), /holds a token of a99: every copy has its own six/);
});

test("the live check between two copies tries all six tokens at every door of the Worker's own table", async () => {
  const all = await doors(), side = (copy) => ({ copy, worker: WORKERS[copy], origin: `https://${WORKERS[copy]}.example.workers.dev`, tickers: ["TST"], keys: [], secrets: Object.fromEntries(TOKENS.map((t) => [t, `${copy} ${t}`])) });
  assert.ok(all.length > 80 && all.some(([m, p]) => `${m} ${p}` === "POST /v1/earnings/claim"));
  const seen = new Set();
  // Both answer as they should, but one takes the other's earnings token at one door.
  const fetch = async (url, { method = "GET", headers = {} } = {}) => {
    const u = new URL(url), copy = u.hostname.startsWith(WORKERS.a00) ? "a00" : "a99", token = headers.authorization?.slice(7) ?? "";
    if (u.pathname === "/health") return new Response("{}", { headers: { "x-zenith-copy": WORKERS[copy] } });
    if (token.startsWith(copy)) return Response.json({ tickers: ["TST"], items: [] });
    if (token) seen.add(`${copy} ${method} ${u.pathname} ${token}`);
    return new Response("{}", { status: copy === "a99" && u.pathname === "/v1/earnings/claim" && token === "a00 EARNINGS_TOKEN" ? 200 : 401 });
  };
  const { results } = await isolationLive({ first: side("a00"), second: side("a99"), fetch, sleep: async () => {} });
  assert.equal(seen.size, 2 * all.length * 6);
  const refuses = results.filter((r) => / refuses every token of /.test(r.name));
  assert.deepEqual(refuses.map((r) => [r.name, r.why]), [["a00 refuses every token of a99", null], ["a99 refuses every token of a00", "1 requests were answered"]]);
});

// --- What a build refuses to take from another copy ---------------------------------------------------------------
test("build: a database number or a sheet of another copy stops it, and only this copy's file is named", async () => {
  const parent = tempDir(), theirs = copyFolder("a99", { parent }), ids = readJson(theirs, "copy.json");
  const stop = async (edit, re) => { await assert.rejects(builtCopy("a00", { parent, edit }), (e) => { assert.match(e.message, re); assert.doesNotMatch(e.message, /a99|TSO/); return true; }); };
  // Either number, in either place.
  for (const [mine, other] of [["core_db_id", "core_db_id"], ["core_db_id", "mirror_db_id"], ["mirror_db_id", "core_db_id"], ["mirror_db_id", "mirror_db_id"]]) {
    await stop((d) => editJson(join(d, "copy.json"), (j) => { j[mine] = ids[other]; }), new RegExp(`copy\\.json: ${mine} is a database of another copy`));
  }
  // The other's sheet under this copy's own name for it.
  await stop((d) => cpSync(join(theirs, "rubric", "companies", "TSO.md"), join(d, "rubric", "companies", "TSX.md")), /rubric\/companies\/TSX\.md is byte for byte a sheet of another copy/);
  assert.equal((await builtCopy("a00", { parent })).manifest.copy, "a00", "both cover TST, each with a sheet of its own");
});

// --- The watch list -----------------------------------------------------------------------------------------------
const aux = (name, ticker, more = {}) => ({ name, entity: name.toLowerCase().replaceAll(" ", "_"), ticker, list: "aux", status: "public", lane: "aux_public", adapter: "rss", endpoint: `https://${name.split(" ")[1].toLowerCase()}.example/feed`, config: {},
  affects: ["TST"], role: "rival", terms: null, ...more });
const NAMES = [{ ticker: "TSR", tickers: ["TSR"], cik: "0000007001", exchange: "NYSE", name: "Example Rowing" }, { ticker: "TSVFF", tickers: ["TSVFF"], cik: "0000007002", exchange: "OTC", name: "Example Vaulting" },
  { ticker: "TSNOF", tickers: ["TSNOF"], cik: "0000007003", exchange: null, name: "Example Nordic" }, { ticker: "TSX", tickers: ["TSX"], cik: "0000007005", exchange: "Nasdaq", name: "Samplex Systems, Inc." }];
const more = (d) => {
  editJson(join(d, "sources.json"), (l) => { l.rows.push(aux("Example Rowing", "TSR"), aux("Example Vaulting", "TSVFF"), aux("Example Nordic", "TSNOF"), aux("Example Hurdles", "TSHF", { transcript_listing: "tsx/TSH" }),
    aux("Example Sprint", "TSS"), aux("Example Rowing", null, { adapter: "edgar", endpoint: "", config: { cik: 7001 } })); });
  writeFileSync(join(d, "names.json"), jsonText({ names: NAMES, unclear: [] }));
};
const of = (list, subject) => list.rows.find((r) => r.subject === subject);

test("the watch list: covered companies from their sheets, every other public company once, each with its transcripts' place or on the printed list", () => {
  const folder = copyFolder("a00", { edit: more }), list = watchList(openCopy({ copy: "a00", folder })), { rows } = readJson(folder, "sources.json");
  const keys = (entity) => rows.filter((r) => r.entity === entity).map(sourceKey).sort();
  assert.deepEqual(list.rows.map((r) => `${r.pipeline} ${r.subject}`), ["coverage TST", "coverage TSX", "aux digit_robotics", "aux example_hurdles", "aux example_nordic", "aux example_port", "aux example_rowing", "aux example_sprint", "aux example_vaulting"]);
  assert.deepEqual(of(list, "TST"), { pipeline: "coverage", subject: "TST", display_name: "Testco Holdings, Inc.", ticker: "TST", cik: "0000001234", source_keys: keys("testco"), aliases: ["Testco"], ir_hosts: ["example.net", "ir.example.com"], transcript_source: "stockanalysis:tst" });
  assert.deepEqual([of(list, "TSX").cik, of(list, "TSX").ir_hosts, of(list, "TSX").aliases], ["0000007005", ["samplex.example.org"], ["Samplex"]], "the number from names.json");
  assert.deepEqual(of(list, "example_rowing"), { pipeline: "aux", subject: "example_rowing", display_name: "Example Rowing", ticker: "TSR", cik: "0000007001", source_keys: keys("example_rowing"), aliases: [], ir_hosts: ["rowing.example"], transcript_source: "stockanalysis:tsr" });
  assert.equal(of(list, "example_hurdles").transcript_source, "stockanalysis:tsx/TSH");
  assert.deepEqual(list.without, [{ name: "Digit Robotics (0000.T)", why: "no US ticker" }, { name: "Example Nordic (TSNOF)", why: "no US exchange" }, { name: "Example Port Authority", why: "no ticker" }, { name: "Example Vaulting (TSVFF)", why: "traded over the counter in the US" }]);
  for (const s of ["digit_robotics", "example_nordic", "example_port", "example_vaulting"]) assert.equal(of(list, s).transcript_source, null, s);
  assert.deepEqual(list.unsure, ["Testco Holdings, Inc. (TST)", "Example Sprint (TSS)"]);
});

test("the watch list: a covered company is never also auxiliary, the sheet's words win, a wire is no website of a company's own", () => {
  const folder = copyFolder("a00", { edit: (d) => {
    editJson(join(d, "sources.json"), (l) => { l.rows.push(aux("Example Double", null, { adapter: "edgar", endpoint: "", config: { cik: "77" } }));
      Object.assign(l.rows.find((r) => r.entity === "samplex"), { adapter: "rss", endpoint: "https://www.prnewswire.com/rss/samplex.xml" });
      l.rows.push(aux("Example Rowing", "TSR", { endpoint: "https://news.google.com/rss/search?q=rowing" })); });
    const sheet = join(d, "rubric", "companies", "TSX.md");
    writeFileSync(sheet, readFileSync(sheet, "utf8").replace('name: "Samplex Systems, Inc."', 'name: "Samplex Group plc"\ncik: "0000000077"'));
  } });
  const list = watchList(openCopy({ copy: "a00", folder }));
  assert.ok(!of(list, "example_double"), "the SEC number of a covered company's sheet");
  assert.deepEqual([of(list, "TSX").display_name, of(list, "TSX").cik, of(list, "TSX").ir_hosts, of(list, "example_rowing").ir_hosts], ["Samplex Group plc", "0000000077", [], []]);
});

test("the watch list: a company's own newsroom counts on either covered lane, its own platform page too; a release site, a shared host and a closed one never", () => {
  const cov = (name, ticker, endpoint, more = {}) => ({ name, entity: name.toLowerCase().replaceAll(" ", "_"), ticker, list: "covered", status: "public", lane: "covered_wire", adapter: "rss", endpoint, config: {}, affects: [], role: null, terms: null, ...more });
  const hosts = (rows, never_open) => {
    const folder = copyFolder("a00", { edit: (d) => { editJson(join(d, "sources.json"), (l) => { l.rows = l.rows.filter((r) => r.entity !== "samplex").concat(rows); }); if (never_open) editJson(join(d, "copy.json"), (j) => { j.never_open = never_open; }); } });
    return of(watchList(openCopy({ copy: "a00", folder })), "TSX").ir_hosts;
  };
  const tsx = (endpoint, more) => cov("Samplex Systems, Inc.", "TSX", endpoint, { entity: "samplex", ...more });
  assert.deepEqual(hosts([tsx("https://news.samplex-company.com/feed")]), ["samplex-company.com"]);
  assert.deepEqual(hosts([tsx("https://samplex.gcs-web.com/rss.xml")]), ["samplex.gcs-web.com"]);
  assert.deepEqual(hosts([tsx("https://www.stocktitan.net/rss/samplex.xml")]), []);
  assert.deepEqual(hosts([tsx("https://news.example.net/samplex")]), [], "another covered company is read from there");
  assert.deepEqual(hosts([tsx("https://news.samplex-company.com/feed", { headline_only: true })]), []);
  assert.deepEqual(hosts([tsx("https://news.samplex-company.com/feed")], ["samplex-company.com"]), []);
});

test("release-only cards for a whole copy: transcripts none in copy.json, and nothing else is taken there", () => {
  const folder = copyFolder("a00", { edit: more });
  editJson(join(folder, "copy.json"), (j) => { j.transcripts = "none"; });
  const list = watchList(openCopy({ copy: "a00", folder }));
  assert.ok(list.rows.length === 9 && list.rows.every((r) => r.transcript_source === null) && !list.without.length && !list.unsure.length);
  editJson(join(folder, "copy.json"), (j) => { j.transcripts = "all"; });
  assert.throws(() => openCopy({ copy: "a00", folder }), /transcripts must be "none" or left out/);
});

test("transcript_listing: one form, a public company only, and one listing a company", () => {
  const { rows } = readJson(copyFolder("a00"), "sources.json"), all = (change) => { const l = structuredClone(rows); change(l); return () => buildSources({ copy: "a00", rows: l }); };
  for (const bad of ["TSX/TST", "tsx/tst", "TST", "https://example.com/tsx/TST", "tsx/TST/x", ""]) assert.throws(all((l) => { l[1].transcript_listing = bad; }), /transcript_listing must be <exchange>\/<TICKER>/, bad);
  assert.throws(all((l) => { l[4].transcript_listing = "tsx/TST"; }), /is for a public company only/);
  assert.throws(all((l) => { l[0].transcript_listing = "tsx/TST"; l[1].transcript_listing = "lon/TST"; }), /gives testco the listing lon\/TST, and row 1 gives tsx\/TST/);
  const built = all((l) => { l[0].transcript_listing = l[1].transcript_listing = "tsx/TST"; l[2].transcript_listing = null; })();
  assert.deepEqual(built, buildSources({ copy: "a00", rows }), "the pool, the feed and the catalog do not learn of it");
});

test("the list goes into the running copy: who left is switched off, the rest is on, and the last seven days are read again", async () => {
  const r = await running(), io = ioFor(r.c), db = r.c.dbs.get("zenith-a00-db").db;
  const first = ["coverage TST", "coverage TSX", "aux digit_robotics", "aux example_port"];
  // One company alone, for a first look; then all of them.
  await watchMain(["--copy=a00", `--folder=${r.folder}`, "--only=TST", "--apply"], { ...io, apply: undefined });
  assert.deepEqual(r.watched(), [first[0], ...first.slice(1).map((w) => `${w} off`)]);
  assert.ok(io.lines.includes("a00: results are watched for 2 covered and 2 other companies, and only TST is switched on"));
  await assert.rejects(putWatch(r.open(), io, { only: "TSO" }), /--only=TSO is no covered company of a00/);
  await putWatch(r.open(), io);
  assert.deepEqual(r.watched(), first);
  assert.deepEqual(r.c.asked.slice(-2), ["coverage", "aux"].map((pipeline) => ({ action: "rescan", pipeline, hours: 168 })));
  assert.ok(db.rows("SELECT key FROM earnings_state WHERE key LIKE 'cursor%'").length === 2);

  editJson(join(r.folder, "sources.json"), (l) => { l.rows = l.rows.filter((x) => x.entity !== "example_port").concat(aux("Example Rowing", "TSR")); });
  const next = ioFor(r.c);
  await putWatch(r.open(), next);
  assert.deepEqual(r.watched(), [...first.slice(0, 3), "aux example_port off", "aux example_rowing"]);
  assert.match(next.lines.at(-1), /^a00: 1 of them new or changed, 1 switched off \(Example Port Authority\)\. The last 7 days are read again$/);
  assert.ok(next.lines.includes("releases only: Digit Robotics (0000.T): no US ticker, and no transcript_listing in sources.json"));
});

test("more than a hundred companies go in parts, and a row that is refused is named", async () => {
  const r = await running(), io = ioFor(r.c);
  editJson(join(r.folder, "sources.json"), (l) => { for (let i = 0; i < 120; i++) l.rows.push(aux("Example Many", `T${i}`, { name: `Example Many ${i}`, entity: `many_${i}`, endpoint: `https://many${i}.example/feed` })); });
  await putWatch(r.open(), io);
  assert.deepEqual([r.c.asked.filter((a) => a.action === "watch_upsert").map((a) => a.rows.length), r.watched().length], [[100, 24], 124]);
  editJson(join(r.folder, "rubric", "key-accounts.json"), (k) => { k.company_names.TSX = ["x".repeat(121)]; });
  await assert.rejects(putWatch(r.open(), io), /the watch list was not taken \(400\): coverage TSX: aliases must be strings/);
});

test("the list: nothing is sent without --apply, and no token to an address that is not the copy's Worker", async () => {
  const r = await running(), io = ioFor(r.c, { apply: false, fetch: () => assert.fail("asked") });
  await putWatch(r.open(), io);
  assert.equal(io.lines.at(-1), "nothing was sent (--apply)");
  assert.ok(io.lines.includes("  on   coverage TST  Testco Holdings, Inc.  CIK 0000001234  stockanalysis:tst  example.net, ir.example.com"));
  const sent = [], stranger = ioFor(r.c, { fetch: async (url, init) => { sent.push(init?.headers?.authorization ?? null); return new Response("{}", { headers: { "x-zenith-copy": WORKERS.a99 } }); } });
  await assert.rejects(putWatch(r.open(), stranger), /does not answer as its Worker \(200\): no token was sent/);
  assert.deepEqual(sent, [null]);
  editJson(join(r.folder, "copy.json"), (j) => { j.origin = "https://example.com"; });
  await assert.rejects(putWatch(r.open(), stranger), /origin is not a00's address/);
  assert.equal(sent.length, 1);
});

test("a publish brings the watch list along while EARNINGS is on, and asks nothing while it is off", async () => {
  const r = await running(), rows = (fn) => editJson(join(r.folder, "sources.json"), (l) => { l.rows = fn(l.rows); });
  rows((l) => l.concat(aux("Example Rowing", "TSR")));
  await r.publish({ add: ["example_rowing"] });
  assert.deepEqual([r.c.asked, r.watched()], [[], []]);
  editJson(join(r.folder, "copy.json"), (j) => { j.switches.EARNINGS = "detect"; });
  await r.publish();
  assert.equal(r.watched().length, 5);
  const n = r.c.asked.length;
  await r.publish();
  assert.equal(r.c.asked.length, n, "nothing changed");
  rows((l) => l.filter((x) => x.entity !== "example_rowing").map((x) => (x.entity === "digit_robotics" ? { ...x, transcript_listing: "tyo/0000" } : x)));
  // A list that was not taken is still a change for the next run.
  await assert.rejects(r.publish({ drop: ["example_rowing"] }, { fetch: async (url, init) => (/admin/.test(url) ? new Response("{}", { status: 500 }) : r.c.fetch(url, init)) }), /the watch list was not taken \(500\)/);
  const lines = await r.publish({ drop: ["example_rowing"] });
  assert.ok(lines.includes("changed  source of Digit Robotics: SEC filings: transcript_listing none -> tyo/0000"), lines.join("\n"));
  assert.deepEqual(r.watched(), ["coverage TST", "coverage TSX", "aux digit_robotics", "aux example_port", "aux example_rowing off"]);
  editJson(join(r.folder, "copy.json"), (j) => { j.transcripts = "none"; });
  assert.ok((await r.publish()).includes("changed  setting transcripts: from their sources -> no source"));
  assert.equal(r.c.dbs.get("zenith-a00-db").db.rows("SELECT * FROM earnings_watch WHERE enabled = 1 AND transcript_source IS NOT NULL").length, 0);
});

test("after --only a publish that changes nothing leaves the other companies off, and the words of the script and the README say so", async () => {
  const r = await running();
  editJson(join(r.folder, "copy.json"), (j) => { j.switches.EARNINGS = "detect"; });
  await r.publish();
  await putWatch(r.open(), ioFor(r.c), { only: "TST" });
  await r.publish();
  assert.deepEqual(r.watched(), ["coverage TST", "coverage TSX off", "aux digit_robotics off", "aux example_port off"]);
  const [header] = readFileSync(join(REPO, "scripts", "copy", "earnings-watch.mjs"), "utf8").replace(/\r?\n\/\/ */g, " ").split("import ");
  const row = readFileSync(join(REPO, "README.md"), "utf8").split(/\r?\n/).find((l) => l.startsWith("| `earnings-watch.mjs"));
  for (const text of [header, row]) assert.match(text, /[Rr]un it again without (it|--only) for all of them.*a publish (does that|switches them on) only when it changes something/);
});

// --- The desk's binding -------------------------------------------------------------------------------------------
test("the main config names no other Worker, so it can be deployed before the feed is there, and a copy's config has the feed alone", () => {
  const services = (f) => readFileSync(join(REPO, "worker", f), "utf8").split(/\r?\n(?=\[)/).filter((t) => t.startsWith("[[services]]")).map((t) => Object.fromEntries([...t.matchAll(/^(\w+) = "(.*)"$/gm)].map((m) => [m[1], m[2]])));
  assert.deepEqual(services("wrangler.toml"), []);
  assert.deepEqual(services("wrangler.copy.template.toml"), [{ binding: "FEED", service: "zenith-feed", entrypoint: "FeedEntry" }]);
});

test("READER_DESK is the main Zenith's alone: no build binds it, and a live copy that holds it is refused", async () => {
  assert.ok(OWNER_BINDINGS.includes("READER_DESK") && !BINDINGS.includes("READER_DESK"));
  const list = readJson(REPO, "worker", "copy-switches.json");
  for (const copy of ["a00", "a99"]) assert.doesNotMatch(readFileSync(join((await builtCopy(copy)).dir, "worker", "wrangler.toml"), "utf8"), /READER_DESK|ReaderDesk/);
  const r = await running(), { copy, config } = r.open(), live = r.c.versions.at(-1);
  live.extra = [{ type: "service", name: "READER_DESK", service: "zenith-feed", entrypoint: "ReaderDesk" }];
  const wrangler = (args) => r.c.run(args, { cwd: r.folder });
  assert.deepEqual(compareLive(wrangler, live.id, { copy, config, vars: copyVars(config, list), list }).problems, ["binding READER_DESK (service) does not belong in a copy"]);
  const io = ioFor({ ...r.c, run: (args, o) => { const a = r.c.run(args, o); if (args[0] === "deploy") r.c.versions.at(-1).extra = live.extra; return a; } });
  await assert.rejects(deploy(r.open(), io, { repo }), /binding READER_DESK \(service\) does not belong in a copy/);
});
