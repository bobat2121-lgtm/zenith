// scripts/cards-sync.mjs: fills entity_map and the earnings-watch rows from a card export. Made-up exports only
// (companies ZZTA, ZZTB, ...; SEC numbers 00099999xx; hosts under .example). No network: the script's fetch is a
// stub that hands each request to the Worker in this process, wrangler is a stub that runs the SQL on the same
// test database, and the global fetch throws if anything calls it.
//  CS-1  The format: a good export passes; a bad shape, another version, another app, broken rules or a changed
//        file are refused before anything is read.
//  CS-2  Private files: an export, undo folder or undo file inside a git repo is refused; --check is offline.
//  CS-3  Dry run: counts, nothing written, source keys and aliases untouched, the token never printed.
//  CS-4  Apply: entity_map stints and watch rows exactly as planned, every other watch field byte for byte as before,
//        an undo file first; a second run changes nothing.
//  CS-5  Revert: dry run, then puts back every row nothing changed since; a row changed since is left alone.
//  CS-6  Rows it cannot match exactly are left alone: no holder, an SEC number that differs, a key entity_map ties
//        to another company; an old id that now redirects is kept; a closed card stint closes Zenith's.
//  CS-7  An older export than one applied is refused; a missing table is named; more than 100 rows go in parts.
//  CS-8  The API address, an API error and the token.
//  CS-9  Rows the export no longer lists: an older start day and a merged company's old id close with their company's
//        stint when the key moves on; --prune removes rows this script wrote, and a revert puts them back.
//  CS-10 A watch row someone changes during the run is left alone (and kept out of the undo file); the same on revert.
//  CS-11 Card hosts Zenith refuses are counted on every matched row, also one that does not change.
//  CS-12 --apply refuses more than 2,000 entity_map rows unless --max-rows says more; the dry run prints the writes.
//  CS-13 A card host another company uses (the same host, a parent or a subdomain) is never added; --verbose names the new hosts.
//  CS-14 A stint that starts later, or a row whose ticker is not one of the company's tickers today, is left alone.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { hookJsonImports, zenithDb, newsDb, TOKENS, request } from "./helpers/worker-env.js";
import * as S from "../scripts/cards-sync.mjs";

hookJsonImports();
const { default: worker } = await import("../worker/src/index.js");
const REPO = resolve(fileURLToPath(new URL("..", import.meta.url)));
const NOW = Date.parse("2026-12-08T12:00:00Z");
const API = "https://zenith.test";
globalThis.fetch = () => { throw new Error("network used in a test"); };

// --- A made-up world ---------------------------------------------------------------------------------
const ID = { A: "ent_000000000000000a", B: "ent_000000000000000b", C: "ent_000000000000000c", D: "ent_000000000000000d",
  E: "ent_000000000000000e", OLD: "ent_00000000000000zz", OTHER: "ent_0000000000000zzz" };
const card = (over = {}) => ({ fye_month: 12, fye_day: 31, fye_rule: null, filer_form: "8-K", filer_status: "large_accelerated", ir_hosts: [], updated_at: null, ...over });
// The tickers of a company that trades as `sym` today.
const tk = (sym) => ({ primary_ticker: { symbol: sym, exchange: "XNAS" }, tickers: [{ symbol: sym, exchange: "XNAS", is_primary: true, valid_from: null, valid_to: null }] });
const ent = (id, keys, over = {}) => ({ id, kind: "company", name: `Made-up ${id.slice(-1)}`, status: "public", active: true,
  app_keys: keys.map((k) => (typeof k === "string" ? { key: k, valid_from: null, valid_to: null } : k)),
  primary_ticker: null, tickers: [], cik: null, card: card(), ...over });
const hash = (d) => createHash("sha256").update(canon({ format: d.format, app: d.app, as_of: d.as_of, entities: d.entities, redirects: d.redirects })).digest("hex");
// An independent canonical form: sorted keys, no spaces.
function canon(v) {
  if (Array.isArray(v)) return `[${v.map(canon).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(",")}}`;
  return JSON.stringify(v);
}
function makeExport({ entities, redirects = [], as_of = "2026-12-08", rehash = true } = {}) {
  const d = { format: "ont-cards/1", app: "zenith", as_of, exported_at: `${as_of}T06:00:00Z`, catalog_hash: "c".repeat(64), export_hash: "0".repeat(64),
    counts: { entities: entities.length, redirects: redirects.length }, entities, redirects };
  if (rehash) d.export_hash = hash(d);
  return d;
}
const HOSTS8 = Array.from({ length: 8 }, (_, i) => `h${i}.zzte.example`);
const world = () => makeExport({
  entities: [
    ent(ID.A, ["ZZTA", { key: "ZZTQ", valid_from: "2025-01-02", valid_to: "2026-06-01" }], { cik: "0009999901", primary_ticker: { symbol: "ZZTA", exchange: "XNAS" },
      tickers: [{ symbol: "ZZTA", exchange: "XNAS", is_primary: true, valid_from: null, valid_to: null }],
      card: card({ ir_hosts: ["ir.zzta.example", "zzta.q4web.com", "zzta.example"] }) }),
    ent(ID.B, ["ZZTB"], { cik: "0009999902", ...tk("ZZTB") }),
    ent(ID.C, [{ key: "ZZTC", valid_from: null, valid_to: "2026-03-01" }], { active: false, status: "delisted" }),
    ent(ID.D, ["syn_zz_aux"], { kind: "program", card: card({ ir_hosts: ["ir.synzz.example"], filer_form: null, fye_month: null, fye_day: null, filer_status: null }) }),
    ent(ID.E, ["ZZTE"], { cik: "0009999905", ...tk("ZZTE"), card: card({ ir_hosts: HOSTS8 }) }),
  ],
  redirects: [{ from: ID.OLD, to: ID.B }],
});
const watchRow = (over = {}) => ({ pipeline: "coverage", subject: "ZZTA", display_name: "Zzta Robotics Inc.", ticker: "ZZTA", cik: null,
  source_keys: ["zzta", "zzta_releases"], aliases: ["Zzta Robotics", "Zzta"], ir_hosts: ["zzta.example"], transcript_source: "stockanalysis:zzta", ...over });
const WATCH = [
  watchRow(),
  watchRow({ subject: "ZZTB", display_name: "Zztb Motion", ticker: "ZZTB", cik: "0000000002", source_keys: ["zztb"], aliases: [], ir_hosts: [], transcript_source: null }),
  watchRow({ subject: "ZZTC", display_name: "Zztc Gone", ticker: "ZZTC", source_keys: ["zztc"], aliases: [], ir_hosts: [], transcript_source: null }),
  watchRow({ subject: "ZZTD", display_name: "Zztd Unlisted", ticker: "ZZTD", source_keys: ["zztd"], aliases: ["Zztd"], ir_hosts: [], transcript_source: null }),
  watchRow({ pipeline: "aux", subject: "syn_zz_aux", display_name: "Synthetic Program", ticker: null, source_keys: ["syn_zz_aux_feed"], aliases: ["Syn ZZ"], ir_hosts: [], transcript_source: null }),
  watchRow({ subject: "ZZTE", display_name: "Zzte Drones", ticker: "ZZTE", source_keys: ["zzte"], aliases: [], ir_hosts: ["zzte.example", "h0.zzte.example"], transcript_source: "stockanalysis:zzte" }),
];

// A test database with the watch rows (written through the real watch_upsert), one row disabled.
async function setup({ watch = WATCH, map = [] } = {}) {
  const env = { DB: zenithDb(), NEWS: newsDb(), ...TOKENS };
  for (let i = 0; i < watch.length; i += 100) {
    const r = await request(worker, env, "POST", "/v1/admin/earnings", { body: { action: "watch_upsert", rows: watch.slice(i, i + 100) } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
  }
  env.DB.db.prepare("UPDATE earnings_watch SET enabled = 0, transcript_status = 'ok' WHERE subject = 'ZZTE'").run();
  for (const m of map) {
    env.DB.db.prepare(`INSERT INTO entity_map (local_key, ont_id, valid_from, valid_to, origin, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'x', 'x')`)
      .run(m.local_key, m.ont_id, m.valid_from ?? null, m.valid_to ?? null, m.origin ?? "cards:2026-12-01:aaaaaaaaaaaa");
  }
  return env;
}
// A private folder outside every repo, with the export and a secrets file.
function folder(doc) {
  const dir = mkdtempSync(join(tmpdir(), "zenith-cards-sync-"));
  const file = join(dir, "cards-zenith-2026-12-08-000000000000.json");
  if (doc !== undefined) writeFileSync(file, typeof doc === "string" ? doc : JSON.stringify(doc, null, 1));
  const secrets = join(dir, "secrets.json");
  writeFileSync(secrets, JSON.stringify({ ADMIN_TOKEN: TOKENS.ADMIN_TOKEN }));
  return { dir, file, secrets };
}
// The io the script gets: the stub fetch and wrangler over env, and every line it prints.
function harness(env, { fetch } = {}) {
  const out = { logs: [], errs: [], calls: [], sql: [] };
  out.io = {
    env: {}, now: () => NOW, log: (s) => out.logs.push(s), err: (s) => out.errs.push(s),
    fetch: fetch || (async (url, init) => {
      const u = new URL(url);
      out.calls.push({ method: init.method, path: u.pathname + u.search, body: init.body ? JSON.parse(init.body) : undefined });
      return worker.fetch(new Request(url, init), env, { waitUntil() {} });
    }),
    wrangler: (sql) => {
      out.sql.push(sql);
      if (!env) throw new Error("no database in this test");
      if (/^\s*SELECT\b/i.test(sql)) return env.DB.db.prepare(sql).all().map((r) => ({ ...r }));
      env.DB.db.exec(sql);
      return [];
    },
  };
  out.text = () => [...out.logs, ...out.errs].join("\n");
  out.writes = () => out.sql.filter((s) => !/^\s*SELECT\b/i.test(s));
  out.posts = () => out.calls.filter((c) => c.method === "POST");
  return out;
}
const run = (h, args, f) => S.main([...args, "--api", API, "--secrets", f.secrets], h.io);
const RAW = "SELECT pipeline, subject, display_name, ticker, cik, source_keys_json, aliases_json, ir_hosts_json, transcript_source, transcript_status, enabled FROM earnings_watch ORDER BY id";
const raw = (env) => env.DB.db.prepare(RAW).all().map((r) => ({ ...r }));
const mapRows = (env) => env.DB.db.prepare("SELECT local_key, ont_id, valid_from, valid_to, origin FROM entity_map ORDER BY local_key, ont_id, valid_from").all().map((r) => ({ ...r }));
const undoFiles = (dir) => readdirSync(dir).filter((f) => f.startsWith("cards-undo-"));

// --- CS-1 --------------------------------------------------------------------------------------------
test("CS-1: a good export passes the format check; the export hash is the canonical one", () => {
  const d = world();
  assert.deepEqual(S.checkExport(d), []);
  assert.equal(S.exportHash(d), d.export_hash);
  assert.equal(S.canonical({ b: [2, { d: 1, c: null }], a: "x" }), '{"a":"x","b":[2,{"c":null,"d":1}]}');
});

test("CS-1b: another version, another app, a bad shape or a broken rule is refused, naming the place, never a value", () => {
  const refuse = (mutate, re, rehash = true) => {
    const d = world();
    mutate(d);
    if (rehash) d.export_hash = hash(d);
    const errs = S.checkExport(d);
    assert.ok(errs.length >= 1, `refused: ${re}`);
    assert.match(errs.join("\n"), re);
    assert.doesNotMatch(errs.join("\n"), /Made-up|ZZT|0009999|example/, "no value is printed");
  };
  refuse((d) => { d.format = "ont-cards/2"; }, /unknown export version/);
  refuse((d) => { delete d.format; }, /format: missing/);
  refuse((d) => { d.app = "other-app"; }, /^app: must be zenith/);
  refuse((d) => { d.extra = 1; }, /export: unknown field extra/);
  refuse((d) => { delete d.redirects; }, /export: missing redirects/);
  refuse((d) => { d.as_of = "2026-02-30"; }, /as_of/);
  refuse((d) => { d.exported_at = "2026-12-08 06:00"; }, /exported_at/);
  refuse((d) => { d.entities[0].id = "ent_000000000000000A"; }, /entities\[0\]\.id/);
  refuse((d) => { d.entities[0].id = "ent_00000000000000i1"; }, /entities\[0\]\.id/);
  refuse((d) => { d.entities[0].surprise = true; }, /entities\[0\]: unknown field surprise/);
  refuse((d) => { d.entities[0].cik = "999999901"; }, /entities\[0\]\.cik/);
  refuse((d) => { d.entities[0].card.ir_hosts = ["IR.zzta.example"]; }, /ir_hosts\[0\]/);
  refuse((d) => { d.entities[0].card.ir_hosts = ["a.example", "a.example"]; }, /listed twice/);
  refuse((d) => { d.entities[0].card.ir_hosts = [...HOSTS8, "x.example"]; }, /at most 8/);
  refuse((d) => { d.entities[0].card.filer_form = "10-K"; }, /filer_form/);
  refuse((d) => { d.entities[0].card.fye_month = 13; }, /fye_month/);
  refuse((d) => { d.entities[0].tickers[0].symbol = "zzta"; }, /tickers\[0\]\.symbol/);
  refuse((d) => { d.entities[0].app_keys = []; }, /app_keys: must be a list of at least one/);
  refuse((d) => { d.entities[0].app_keys[1].valid_to = "2025-01-02"; }, /the end must be after the start/);
  refuse((d) => { d.entities[1].app_keys.push({ key: "ZZTA", valid_from: "2026-01-02", valid_to: null }); }, /held open by two companies/);
  refuse((d) => { d.entities[2].app_keys[0].valid_to = null; }, /inactive company holds a key open/);
  refuse((d) => { d.entities[0].app_keys.push({ key: "ZZTA", valid_from: "2026-01-02", valid_to: null }); }, /a key is held open twice by one company/);
  refuse((d) => { d.entities[0].app_keys.push({ key: "ZZTA", valid_from: null, valid_to: "2026-01-01" }); }, /the same key and start twice/);
  refuse((d) => { d.counts.entities = 4; }, /counts\.entities/);
  refuse((d) => { d.entities.reverse(); }, /sorted by id/);
  refuse((d) => { d.redirects.push({ from: ID.OLD, to: ID.A }); d.counts.redirects = 2; }, /listed twice/);
  refuse((d) => { d.redirects = [{ from: ID.A, to: ID.B }]; }, /also a company/);
  refuse((d) => { d.redirects = [{ from: ID.OLD, to: ID.OTHER }]; }, /not a company in the list/);
  refuse((d) => { d.entities[0].name = "Changed after export"; }, /export_hash: does not match/, false);
});

// --- CS-2 --------------------------------------------------------------------------------------------
test("CS-2: an export inside a git repo (this one, or any folder with .git) is refused before anything is read", async () => {
  const h = harness(null);
  assert.equal(await S.main([join(REPO, "package.json"), "--api", API], h.io), 2);
  assert.match(h.text(), /inside a git repo/);
  const f = folder(world());
  const repo = join(f.dir, "some-repo");
  mkdirSync(join(repo, ".git"), { recursive: true });
  mkdirSync(join(repo, "deep"), { recursive: true });
  const inside = join(repo, "deep", "cards.json");
  writeFileSync(inside, JSON.stringify(world()));
  assert.equal(await run(h, [inside], f), 2);
  assert.equal(await run(h, [inside, "--check"], f), 2);
  assert.deepEqual(h.calls, []);
  assert.deepEqual(h.sql, []);
  assert.equal(S.gitRootOf(REPO), REPO);
  assert.equal(S.gitRootOf(f.file), null);
});

test("CS-2b: --check reads only the file: counts, no token, no fetch, no wrangler", async () => {
  const f = folder(world());
  const h = harness(null, { fetch: () => { throw new Error("fetch in --check"); } });
  assert.equal(await S.main([f.file, "--check"], h.io), 0);
  assert.match(h.text(), /as of 2026-12-08: 5 companies, 1 redirects, 6 key stints \(4 open\), 3 with an SEC number, 3 with hosts\. Format and hash: OK\./);
  assert.match(h.text(), /CHECK ONLY: nothing else was read, and nothing was written/);
  assert.deepEqual(h.sql, []);
  const bad = folder(makeExport({ entities: world().entities, redirects: world().redirects, rehash: false }));
  assert.equal(await S.main([bad.file, "--check"], harness(null).io), 2);
  const notJson = folder("{ not json");
  const h2 = harness(null);
  assert.equal(await S.main([notJson.file, "--check"], h2.io), 2);
  assert.match(h2.text(), /not JSON/);
  const v2 = folder({ ...world(), format: "ont-cards/2" });
  const h3 = harness(null);
  assert.equal(await S.main([v2.file], h3.io), 2);
  assert.match(h3.text(), /unknown export version/);
});

// --- CS-3 --------------------------------------------------------------------------------------------
test("CS-3: the dry run prints what would change, writes nothing, and checks source keys and aliases", async () => {
  const env = await setup();
  const before = raw(env);
  const f = folder(world());
  const h = harness(env);
  assert.equal(await run(h, [f.file], f), 0, h.text());
  const t = h.text();
  assert.match(t, /entity_map: 6 rows to add, 0 to close \(0 of them [^)]*\), 0 unchanged\./);
  assert.match(t, /Earnings-watch rows \(u1\): 6 read; 3 would change \(2 get an SEC number, 3 get new hosts\); 0 unchanged\./);
  assert.match(t, /Left alone: 2 with no exact company match, 0 whose key passes to a company only on a later day, 0 whose ticker is not one of the company's tickers today, 1 whose SEC number differs from the card, 0 whose key Zenith ties to another company, 0 Zenith would refuse/);
  assert.match(t, /Card hosts dropped \(every matched row\): 1 that Zenith's host rules refuse, 0 that another company also uses \(the same host, a parent or a subdomain\), 1 over the 8-host limit\./);
  assert.match(t, /run with --verbose to see each row's new hosts before --apply/);
  assert.match(t, /Writes on --apply: 6 entity_map rows in 1 statements and 3 watch rows; about 21 database rows written .*Limit: 2000 entity_map rows\./);
  assert.match(t, /Source keys and aliases: untouched on 3 of 3 rows that would change/);
  assert.match(t, /DRY RUN: nothing was written/);
  assert.doesNotMatch(t, /ZZTD|ZZTB|syn_zz_aux|ir\.zzta\.example/, "keys and hosts are named only with --verbose");
  assert.deepEqual(h.writes(), []);
  assert.deepEqual(h.posts(), []);
  assert.deepEqual(raw(env), before);
  assert.deepEqual(mapRows(env), []);
  assert.deepEqual(undoFiles(f.dir), []);
  assert.ok(!t.includes(TOKENS.ADMIN_TOKEN));
  const v = harness(env);
  assert.equal(await run(v, [f.file, "--verbose"], f), 0);
  assert.match(v.text(), /2 with no exact company match \[coverage:ZZTC, coverage:ZZTD\], .* 1 whose SEC number differs from the card \[coverage:ZZTB\]/);
  assert.match(v.text(), /coverage:ZZTA: gets an SEC number; hosts to add: ir\.zzta\.example\./);
  assert.match(v.text(), /aux:syn_zz_aux: SEC number as it is; hosts to add: ir\.synzz\.example\./);
});

// --- CS-4 --------------------------------------------------------------------------------------------
test("CS-4: apply writes the undo file first, then entity_map and the watch rows exactly as planned; every other field is as before", async () => {
  const env = await setup();
  const before = raw(env);
  const f = folder(world());
  const h = harness(env);
  const inner = h.io.wrangler;
  const innerFetch = h.io.fetch;
  let undoAtFirstWrite = null, undoAtFirstPost = null;
  h.io.wrangler = (sql) => { if (undoAtFirstWrite === null && !/^\s*SELECT\b/i.test(sql)) undoAtFirstWrite = undoFiles(f.dir).length; return inner(sql); };
  h.io.fetch = (url, init) => { if (undoAtFirstPost === null && init.method === "POST") undoAtFirstPost = undoFiles(f.dir).length; return innerFetch(url, init); };
  assert.equal(await run(h, [f.file, "--apply"], f), 0, h.text());
  assert.equal(undoAtFirstWrite, 1, "the undo file exists before the first entity_map write");
  assert.equal(undoAtFirstPost, 1, "the undo file exists before the first watch upsert");
  assert.deepEqual(h.calls.map((c) => c.method), ["GET", "GET", "POST", "GET"], "read, read again just before the upsert, upsert, check");
  const origin = `cards:2026-12-08:${world().export_hash.slice(0, 12)}`;
  assert.deepEqual(mapRows(env), [
    { local_key: "ZZTA", ont_id: ID.A, valid_from: null, valid_to: null, origin },
    { local_key: "ZZTB", ont_id: ID.B, valid_from: null, valid_to: null, origin },
    { local_key: "ZZTC", ont_id: ID.C, valid_from: null, valid_to: "2026-03-01", origin },
    { local_key: "ZZTE", ont_id: ID.E, valid_from: null, valid_to: null, origin },
    { local_key: "ZZTQ", ont_id: ID.A, valid_from: "2025-01-02", valid_to: "2026-06-01", origin },
    { local_key: "syn_zz_aux", ont_id: ID.D, valid_from: null, valid_to: null, origin },
  ]);
  const after = raw(env);
  const bySubject = (rows) => Object.fromEntries(rows.map((r) => [r.subject, r]));
  const a = bySubject(after), b = bySubject(before);
  assert.equal(a.ZZTA.cik, "0009999901");
  assert.equal(a.ZZTA.ir_hosts_json, '["zzta.example","ir.zzta.example"]', "Zenith's host first, the card's new one after, the refused one dropped");
  assert.equal(a.syn_zz_aux.ir_hosts_json, '["ir.synzz.example"]');
  assert.equal(a.syn_zz_aux.cik, null, "a null card SEC number never fills or blanks");
  assert.equal(a.ZZTE.cik, "0009999905");
  assert.deepEqual(JSON.parse(a.ZZTE.ir_hosts_json), ["zzte.example", "h0.zzte.example", ...HOSTS8.slice(1, 7)], "at most 8");
  assert.deepEqual(a.ZZTB, b.ZZTB, "an SEC number that differs: left alone");
  assert.deepEqual(a.ZZTC, b.ZZTC, "a closed key: left alone");
  assert.deepEqual(a.ZZTD, b.ZZTD, "no holder: left alone");
  for (const s of Object.keys(b)) {
    for (const col of ["pipeline", "display_name", "ticker", "source_keys_json", "aliases_json", "transcript_source", "transcript_status", "enabled"]) {
      assert.equal(a[s][col], b[s][col], `${s}.${col} byte for byte`);
    }
  }
  assert.equal(a.ZZTE.enabled, 0, "a disabled row stays disabled");
  // The posts were whole rows of the watch fields, one call.
  assert.equal(h.posts().length, 1);
  assert.deepEqual(h.posts()[0].body.rows.map((r) => r.subject), ["ZZTA", "syn_zz_aux", "ZZTE"]);
  for (const r of h.posts()[0].body.rows) assert.deepEqual(Object.keys(r).sort(), ["aliases", "cik", "display_name", "enabled", "ir_hosts", "pipeline", "source_keys", "subject", "ticker", "transcript_source"]);
  // The undo file is beside the export, written once, with the before-values.
  const files = undoFiles(f.dir);
  assert.equal(files.length, 1);
  const undo = JSON.parse(readFileSync(join(f.dir, files[0]), "utf8"));
  assert.equal(undo.format, "zenith-cards-undo/1");
  assert.equal(undo.entity_map.inserted.length, 6);
  assert.deepEqual(undo.watch.map((x) => [x.before.subject, x.before.cik, x.before.ir_hosts.length]), [["ZZTA", null, 1], ["syn_zz_aux", null, 0], ["ZZTE", null, 2]]);
  assert.match(h.text(), /APPLIED: entity_map 6 of 6 rows as planned; watch rows 3 of 3 as planned \(3 upserted, 0 unchanged\); source keys and aliases untouched on 3 of 3\./);
  assert.ok(!h.text().includes(TOKENS.ADMIN_TOKEN));
  // A second run changes nothing and writes no second undo file.
  const h2 = harness(env);
  assert.equal(await run(h2, [f.file, "--apply"], f), 0, h2.text());
  assert.match(h2.text(), /entity_map: 0 rows to add, 0 to close \(0 [^)]*\), 6 unchanged\./);
  assert.match(h2.text(), /0 would change \(0 get an SEC number, 0 get new hosts\); 3 unchanged\./);
  assert.match(h2.text(), /Nothing to change\./);
  assert.deepEqual(h2.writes(), []);
  assert.deepEqual(h2.posts(), []);
  assert.equal(undoFiles(f.dir).length, 1);
});

test("CS-4b: an undo folder inside a git repo is refused and nothing is written", async () => {
  const env = await setup();
  const f = folder(world());
  const repo = join(f.dir, "r");
  mkdirSync(join(repo, ".git"), { recursive: true });
  const h = harness(env);
  assert.equal(await run(h, [f.file, "--apply", "--undo-dir", join(repo, "undo")], f), 2);
  assert.match(h.text(), /undo folder is inside a git repo/);
  assert.deepEqual(h.writes(), []);
  assert.deepEqual(h.posts(), []);
  assert.ok(!existsSync(join(repo, "undo")));
});

// --- CS-5 --------------------------------------------------------------------------------------------
test("CS-5: revert puts back every row nothing changed since, and leaves a row changed since alone", async () => {
  const env = await setup();
  const before = raw(env);
  const f = folder(world());
  assert.equal(await run(harness(env), [f.file, "--apply"], f), 0);
  const undo = join(f.dir, undoFiles(f.dir)[0]);
  // The owner changes one row by hand after the run.
  const edit = await request(worker, env, "POST", "/v1/admin/earnings", { body: { action: "watch_upsert", rows: [watchRow({ aliases: ["Zzta Robotics", "Zzta", "ZR"], cik: "0009999901", ir_hosts: ["zzta.example", "ir.zzta.example"] })] } });
  assert.equal(edit.status, 200);
  const dry = harness(env);
  assert.equal(await S.main(["--revert", undo, "--api", API, "--secrets", f.secrets, "--verbose"], dry.io), 0, dry.text());
  assert.match(dry.text(), /entity_map: 6 rows to remove, 0 to open again, 0 to put back \(removed by --prune\), 0 already as before, 0 changed since/);
  assert.match(dry.text(), /Earnings-watch rows: 2 to restore, 0 already as before, 1 changed since \(left alone\) \[coverage:ZZTA\], 0 missing/);
  assert.match(dry.text(), /DRY RUN/);
  assert.deepEqual(dry.writes(), []);
  assert.deepEqual(dry.posts(), []);
  const h = harness(env);
  assert.equal(await S.main(["--revert", undo, "--apply", "--api", API, "--secrets", f.secrets], h.io), 0, h.text());
  assert.match(h.text(), /REVERTED: 6 entity_map rows and 2 watch rows put back; 0 still to put back\./);
  assert.deepEqual(mapRows(env), []);
  const now = raw(env);
  const zzta = now.find((r) => r.subject === "ZZTA");
  assert.equal(zzta.aliases_json, '["Zzta Robotics","Zzta","ZR"]', "the owner's edit stays");
  assert.deepEqual(now.filter((r) => r.subject !== "ZZTA"), before.filter((r) => r.subject !== "ZZTA"), "every other row exactly as before the run");
  // A second revert finds nothing to put back.
  const h2 = harness(env);
  assert.equal(await S.main(["--revert", undo, "--apply", "--api", API, "--secrets", f.secrets], h2.io), 0);
  assert.match(h2.text(), /Nothing to put back\./);
  // A file that is not an undo file is refused.
  const h3 = harness(env);
  assert.equal(await S.main(["--revert", f.file, "--api", API, "--secrets", f.secrets], h3.io), 2);
  assert.match(h3.text(), /not an undo file/);
});

// --- CS-6 --------------------------------------------------------------------------------------------
test("CS-6: a key entity_map ties to another company is left alone; an old id that now redirects is kept; a card stint closed closes Zenith's", async () => {
  const env = await setup({ map: [
    { local_key: "ZZTE", ont_id: ID.OTHER },                                        // Zenith ties ZZTE to a company the export does not know
    { local_key: "ZZTB", ont_id: ID.OLD },                                          // ZZTB's old id, now redirected to B
    { local_key: "ZZTQ", ont_id: ID.A, valid_from: "2025-01-02" },                  // open in Zenith, closed on the card
  ] });
  const f = folder(world());
  const h = harness(env);
  assert.equal(await run(h, [f.file, "--apply", "--verbose"], f), 0, h.text());
  const t = h.text();
  assert.match(t, /entity_map: 4 rows to add, 1 to close \(0 [^)]*\), 0 unchanged\./);
  assert.match(t, /1 keys Zenith ties to another company today \[ZZTE\]/);
  assert.match(t, /1 rows of an old id that now redirects \(kept; the old id still resolves\)/);
  assert.match(t, /1 whose key Zenith ties to another company \[coverage:ZZTE\]/);
  const rows = mapRows(env);
  assert.deepEqual(rows.filter((r) => r.local_key === "ZZTE"), [{ local_key: "ZZTE", ont_id: ID.OTHER, valid_from: null, valid_to: null, origin: "cards:2026-12-01:aaaaaaaaaaaa" }]);
  assert.deepEqual(rows.filter((r) => r.local_key === "ZZTB").map((r) => r.ont_id), [ID.B, ID.OLD], "the old id is kept; the survivor is added");
  assert.deepEqual(rows.filter((r) => r.local_key === "ZZTQ").map((r) => r.valid_to), ["2026-06-01"]);
  assert.equal(raw(env).find((r) => r.subject === "ZZTE").cik, null, "the watch row of a key tied to another company is untouched");
  // Revert reopens the closed stint and keeps the rows it did not write.
  const undo = join(f.dir, undoFiles(f.dir)[0]);
  assert.equal(await S.main(["--revert", undo, "--apply", "--api", API, "--secrets", f.secrets], harness(env).io), 0);
  assert.deepEqual(mapRows(env).map((r) => [r.local_key, r.ont_id, r.valid_to]), [["ZZTB", ID.OLD, null], ["ZZTE", ID.OTHER, null], ["ZZTQ", ID.A, null]]);
});

test("CS-6b: the plan itself: a stint Zenith closed on another day is left alone; a row the export no longer lists is left alone", () => {
  const d = world();
  const plan = S.planSync(d, {
    mapRows: [
      { local_key: "ZZTQ", ont_id: ID.A, valid_from: "2025-01-02", valid_to: "2026-05-01", origin: "cards:2026-12-01:aaaaaaaaaaaa" },
      { local_key: "ZZTZ", ont_id: ID.A, valid_from: null, valid_to: null, origin: "cards:2026-12-01:aaaaaaaaaaaa" },
    ],
    watchRows: [],
  });
  assert.deepEqual(plan.map.datesDiffer, [`ZZTQ ${ID.A} from 2025-01-02`]);
  assert.equal(plan.map.notListed, 1);
  assert.equal(plan.map.insert.length, 5);
  assert.equal(plan.older, false);
});

// --- CS-7 --------------------------------------------------------------------------------------------
test("CS-7: an export older than one already applied is refused on --apply (the dry run says so)", async () => {
  const env = await setup({ map: [{ local_key: "ZZTA", ont_id: ID.A, origin: "cards:2026-12-09:bbbbbbbbbbbb" }] });
  const f = folder(world());
  const h = harness(env);
  assert.equal(await run(h, [f.file], f), 0);
  assert.match(h.text(), /older than one already applied \(as of 2026-12-09\); --apply refuses it/);
  const h2 = harness(env);
  assert.equal(await run(h2, [f.file, "--apply"], f), 2);
  assert.match(h2.text(), /refused: this export is older/);
  assert.deepEqual(h2.writes(), []);
  assert.deepEqual(h2.posts(), []);
  assert.deepEqual(undoFiles(f.dir), []);
});

test("CS-7b: before migration 0048 the dry run names the missing table and --apply refuses", async () => {
  const env = await setup();
  env.DB.db.exec("DROP TABLE entity_map");
  const f = folder(world());
  const h = harness(env);
  assert.equal(await run(h, [f.file], f), 0);
  assert.match(h.text(), /the table is missing on this database\. Apply migration 0048 first/);
  assert.match(h.text(), /entity_map: 6 rows to add/);
  const h2 = harness(env);
  assert.equal(await run(h2, [f.file, "--apply"], f), 2);
  assert.match(h2.text(), /refused: entity_map is missing/);
  assert.deepEqual(h2.writes(), []);
  assert.deepEqual(h2.posts(), []);
});

test("CS-7c: 130 rows go as two upsert calls (100, 30) and seven entity_map inserts of at most 20 rows", async () => {
  const keys = Array.from({ length: 130 }, (_, i) => `ZZT${String(i).padStart(3, "0")}`);
  const entities = keys.map((k, i) => ent(`ent_${String(i).padStart(16, "0")}`, [k], { cik: `00099999${String(i).padStart(2, "0").slice(-2)}`, ...tk(k) }));
  const env = await setup({ watch: keys.map((k) => watchRow({ subject: k, ticker: k, display_name: `${k} Made-up`, source_keys: [k.toLowerCase()], aliases: [], ir_hosts: [], transcript_source: null })) });
  const f = folder(makeExport({ entities }));
  const h = harness(env);
  assert.equal(await run(h, [f.file, "--apply"], f), 0, h.text());
  assert.deepEqual(h.posts().map((c) => c.body.rows.length), [100, 30]);
  assert.deepEqual(h.writes().map((s) => (s.match(/\('ZZT/g) || []).length), [20, 20, 20, 20, 20, 20, 10]);
  assert.equal(env.DB.db.prepare("SELECT COUNT(*) AS n FROM entity_map").get().n, 130);
  assert.equal(env.DB.db.prepare("SELECT COUNT(*) AS n FROM earnings_watch WHERE cik IS NOT NULL").get().n, 130);
});

test("CS-7d: every entity_map statement fits one Windows command line, even with 64-character keys and stints", () => {
  const at = "2026-12-08T12:00:00Z", origin = "cards:2026-12-08:0123456789ab";
  const rows = Array.from({ length: 45 }, (_, i) => ({ local_key: `${"Z".repeat(61)}${String(i).padStart(3, "0")}`, ont_id: `ent_${String(i).padStart(16, "0")}`,
    valid_from: "2026-01-02", valid_to: "2026-12-08", origin }));
  const sqls = [...S.insertSql(rows, at), ...rows.map((r) => S.closeSql(r, at)), ...rows.map((r) => S.reopenSql(r, at)), ...S.removeSql(rows)];
  assert.equal(S.insertSql(rows, at).length, 3);
  assert.equal(S.removeSql(rows).length, 3);
  for (const s of sqls) assert.ok(s.length <= S.MAX_SQL && s.length < 8191 - 1000, `${s.length} characters`);
  // Each one runs on the test database.
  const db = zenithDb();
  for (const s of S.insertSql(rows, at)) db.exec(s);
  assert.equal(db.rows("SELECT COUNT(*) AS n FROM entity_map")[0].n, 45);
  for (const s of S.removeSql(rows.slice(0, 17))) db.exec(s);
  assert.equal(db.rows("SELECT COUNT(*) AS n FROM entity_map")[0].n, 28);
  for (const s of S.removeSql(rows.slice(17, 20).map((r) => ({ ...r, origin: "cards:2026-12-09:0123456789ab" })))) db.exec(s);
  assert.equal(db.rows("SELECT COUNT(*) AS n FROM entity_map")[0].n, 28, "a row of another run is never removed");
  // A value that fails its shape never reaches SQL.
  assert.throws(() => S.insertSql([{ ...rows[1], local_key: "ZZ'TA" }], at), /shape check/);
  assert.throws(() => S.closeSql({ ...rows[1], ont_id: "ent_x' OR 1=1 --" }, at), /shape check/);
});

// --- CS-8 --------------------------------------------------------------------------------------------
test("CS-8: the API must be https (or http to this machine); an API error stops before any write; the token is never printed", async () => {
  assert.ok(S.apiBase("https://zenith.example/").base);
  assert.ok(S.apiBase("http://127.0.0.1:8787").base);
  assert.match(S.apiBase("http://zenith.example").error, /must be https/);
  assert.match(S.apiBase("").error, /ZENITH_API/);
  const f = folder(world());
  const h = harness(null);
  assert.equal(await S.main([f.file, "--api", "http://zenith.example", "--secrets", f.secrets], h.io), 2);
  const noTok = harness(null);
  assert.equal(await S.main([f.file, "--api", API, "--secrets", join(f.dir, "none.json")], noTok.io), 2);
  assert.match(noTok.text(), /cannot read ADMIN_TOKEN/);
  const leak = harness(null, { fetch: async () => new Response(JSON.stringify({ error: `bad token ${TOKENS.ADMIN_TOKEN}` }), { status: 500 }) });
  assert.equal(await run(leak, [f.file, "--apply"], f), 2);
  assert.match(leak.text(), /HTTP 500/);
  assert.match(leak.text(), /\[redacted\]/);
  assert.ok(!leak.text().includes(TOKENS.ADMIN_TOKEN));
  assert.deepEqual(leak.sql, []);
  assert.deepEqual(undoFiles(f.dir), []);
  const down = harness(null, { fetch: async () => { throw new Error("connect ECONNREFUSED"); } });
  assert.equal(await run(down, [f.file], f), 2);
  assert.match(down.text(), /unreachable/);
});

test("CS-8b: usage errors", async () => {
  for (const args of [[], ["a.json", "b.json"], ["a.json", "--revert", "u.json"], ["a.json", "--check", "--apply"], ["a.json", "--bogus"], ["a.json", "--api"],
    ["a.json", "--max-rows", "0"], ["a.json", "--max-rows", "lots"], ["--revert", "u.json", "--prune"], ["--revert", "u.json", "--max-rows", "5"]]) {
    const h = harness(null);
    assert.equal(await S.main(args, h.io), 2, args.join(" "));
    assert.match(h.text(), /Usage:/);
  }
});

// --- CS-9 --------------------------------------------------------------------------------------------
// Three exports in turn. Run 1: ZZTA is A's from the start; ZZTB is OLD's. Run 2: the catalogue fixed A's start
// day to 2025-01-02, and OLD was merged into B. Run 3: ZZTA moved to D on 12-05, ZZTB to E on 12-06.
const ZW = [watchRow({ ir_hosts: [] }), watchRow({ subject: "ZZTB", display_name: "Zztb Motion", ticker: "ZZTB", source_keys: ["zztb"], aliases: [], ir_hosts: [], transcript_source: null })];
const run1 = () => makeExport({ as_of: "2026-12-01", entities: [ent(ID.A, ["ZZTA"], { cik: "0009999901", ...tk("ZZTA") }), ent(ID.OLD, ["ZZTB"], tk("ZZTB"))] });
const run2 = () => makeExport({ as_of: "2026-12-02", redirects: [{ from: ID.OLD, to: ID.B }], entities: [
  ent(ID.A, [{ key: "ZZTA", valid_from: "2025-01-02", valid_to: null }], { cik: "0009999901", ...tk("ZZTA") }),
  ent(ID.B, ["ZZTB"], { cik: "0009999902", ...tk("ZZTB") })] });
const run3 = () => makeExport({ as_of: "2026-12-08", redirects: [{ from: ID.OLD, to: ID.B }], entities: [
  ent(ID.A, [{ key: "ZZTA", valid_from: "2025-01-02", valid_to: "2026-12-05" }], { cik: "0009999901", primary_ticker: null,
    tickers: [{ symbol: "ZZTA", exchange: "XNAS", is_primary: true, valid_from: null, valid_to: "2026-12-05" }] }),
  ent(ID.B, [{ key: "ZZTB", valid_from: null, valid_to: "2026-12-06" }], { cik: "0009999902" }),
  ent(ID.D, [{ key: "ZZTA", valid_from: "2026-12-05", valid_to: null }], { cik: "0009999904", ...tk("ZZTA") }),
  ent(ID.E, [{ key: "ZZTB", valid_from: "2026-12-06", valid_to: null }], { cik: "0009999905", ...tk("ZZTB") })] });
const stints = (env) => mapRows(env).map((r) => [r.local_key, r.ont_id, r.valid_from, r.valid_to]);
const AFTER_RUN2 = [["ZZTA", ID.A, null, null], ["ZZTA", ID.A, "2025-01-02", null], ["ZZTB", ID.B, null, null], ["ZZTB", ID.OLD, null, null]];

test("CS-9: an older start day and a merged company's old id: when the key moves on, both rows close with their company's stint", async () => {
  const env = await setup({ watch: ZW });
  const f1 = folder(run1()), f2 = folder(run2()), f3 = folder(run3());
  assert.equal(await run(harness(env), [f1.file, "--apply"], f1), 0);
  const h2 = harness(env);
  assert.equal(await run(h2, [f2.file, "--apply"], f2), 0, h2.text());
  assert.match(h2.text(), /entity_map: 2 rows to add, 0 to close/);
  assert.match(h2.text(), /0 keys Zenith ties to another company today, 0 rows whose end day differs, 1 rows the export no longer lists, 1 rows of an old id that now redirects/);
  assert.deepEqual(stints(env), AFTER_RUN2, "the older rows stay open next to the export's stints");
  // Run 3: before the fix both keys became conflicts (nothing written, ever). Now every row of A and B closes.
  const h3 = harness(env);
  assert.equal(await run(h3, [f3.file, "--apply", "--verbose"], f3), 0, h3.text());
  assert.match(h3.text(), /entity_map: 2 rows to add, 4 to close \(2 of them an older row of a company whose stint the card closed\)/);
  assert.match(h3.text(), /0 keys Zenith ties to another company today,/);
  assert.match(h3.text(), /2 whose SEC number differs from the card \[coverage:ZZTA, coverage:ZZTB\]/, "the watch rows wait for the owner");
  assert.deepEqual(stints(env), [
    ["ZZTA", ID.A, null, "2026-12-05"], ["ZZTA", ID.A, "2025-01-02", "2026-12-05"], ["ZZTA", ID.D, "2026-12-05", null],
    ["ZZTB", ID.B, null, "2026-12-06"], ["ZZTB", ID.E, "2026-12-06", null], ["ZZTB", ID.OLD, null, "2026-12-06"],
  ]);
  const undo = JSON.parse(readFileSync(join(f3.dir, undoFiles(f3.dir)[0]), "utf8"));
  assert.equal(undo.entity_map.closed.length, 4, "every close is in the undo file");
  // A second run changes nothing; a revert puts run 2's state back.
  const again = harness(env);
  assert.equal(await run(again, [f3.file], f3), 0);
  assert.match(again.text(), /entity_map: 0 rows to add, 0 to close \(0 [^)]*\), 4 unchanged\./);
  assert.equal(await S.main(["--revert", join(f3.dir, undoFiles(f3.dir)[0]), "--apply", "--api", API, "--secrets", f3.secrets], harness(env).io), 0);
  assert.deepEqual(stints(env), AFTER_RUN2);
});

test("CS-9b: --prune removes rows this script wrote that the export no longer lists, never another row; a revert puts them back", async () => {
  const env = await setup({ watch: ZW });
  const f1 = folder(run1()), f2 = folder(run2());
  assert.equal(await run(harness(env), [f1.file, "--apply"], f1), 0);
  assert.equal(await run(harness(env), [f2.file, "--apply"], f2), 0);
  env.DB.db.prepare("INSERT INTO entity_map (local_key, ont_id, valid_from, valid_to, origin, created_at, updated_at) VALUES ('ZZTZ', ?, NULL, NULL, 'owner:2026-12-01', 'x', 'x')").run(ID.A);
  const before = mapRows(env);
  const fp = folder(run2()); // the same export in its own folder (the clock is fixed, so the undo file names would clash)
  const dry = harness(env);
  assert.equal(await run(dry, [fp.file], fp), 0);
  assert.match(dry.text(), /2 of the rows the export no longer lists were written by this script: --prune removes them/);
  const h = harness(env);
  assert.equal(await run(h, [fp.file, "--apply", "--prune"], fp), 0, h.text());
  assert.match(h.text(), /entity_map: 0 rows to add, 0 to close \(0 [^)]*\), 2 to remove \(--prune\), 2 unchanged\./);
  assert.match(h.text(), /APPLIED: entity_map 2 of 2 rows as planned/);
  assert.deepEqual(stints(env), [["ZZTA", ID.A, "2025-01-02", null], ["ZZTB", ID.B, null, null], ["ZZTZ", ID.A, null, null]], "the row another hand wrote stays");
  const undoPath = join(fp.dir, undoFiles(fp.dir)[0]);
  const undo = JSON.parse(readFileSync(undoPath, "utf8"));
  assert.deepEqual(undo.entity_map.removed.map((r) => [r.local_key, r.ont_id]), [["ZZTA", ID.A], ["ZZTB", ID.OLD]]);
  const r = harness(env);
  assert.equal(await S.main(["--revert", undoPath, "--apply", "--api", API, "--secrets", fp.secrets], r.io), 0, r.text());
  assert.match(r.text(), /0 rows to remove, 0 to open again, 2 to put back \(removed by --prune\)/);
  assert.deepEqual(mapRows(env), before, "back as before, origins too");
  // In the plan: --prune also clears a key that a row this script wrote ties to another company.
  const tied = { local_key: "ZZTE", ont_id: ID.OTHER, valid_from: null, valid_to: null, origin: "cards:2026-12-01:aaaaaaaaaaaa" };
  assert.deepEqual(S.planSync(world(), { mapRows: [tied], watchRows: [] }).map.conflictKeys, ["ZZTE"]);
  const pruned = S.planSync(world(), { mapRows: [tied], watchRows: [], prune: true }).map;
  assert.deepEqual([pruned.conflictKeys, pruned.remove.length, pruned.insert.length], [[], 1, 6]);
  assert.deepEqual(S.planSync(world(), { mapRows: [{ ...tied, origin: "owner:2026-12-01" }], watchRows: [], prune: true }).map.conflictKeys, ["ZZTE"], "never another hand's row");
});

// --- CS-10 -------------------------------------------------------------------------------------------
// A fetch that runs `during` once, just before the n-th watch read, as if the owner acted in between.
function racing(env, h, n, during) {
  const inner = h.io.fetch;
  let reads = 0;
  h.io.fetch = async (url, init) => {
    if (init.method === "GET" && ++reads === n) await during();
    return inner(url, init);
  };
}
const adminPost = async (env, body) => assert.equal((await request(worker, env, "POST", "/v1/admin/earnings", { body })).status, 200);

test("CS-10: a watch row someone changes during the run is left alone and kept out of the undo file; the same on revert", async () => {
  const env = await setup();
  const f = folder(world());
  const h = harness(env);
  racing(env, h, 2, () => adminPost(env, { action: "watch_disable", pipeline: "coverage", subject: "ZZTA" }));
  assert.equal(await run(h, [f.file, "--apply", "--verbose"], f), 0, h.text());
  assert.match(h.text(), /Watch rows changed since the first read: 1, left alone \[coverage:ZZTA\]\./);
  assert.match(h.text(), /watch rows 2 of 2 as planned \(2 upserted, 0 unchanged\), 1 changed by someone else during the run and left alone/);
  const zzta = raw(env).find((r) => r.subject === "ZZTA");
  assert.deepEqual([zzta.enabled, zzta.cik, zzta.ir_hosts_json], [0, null, '["zzta.example"]'], "the owner's disable stands; nothing of the run reached the row");
  assert.deepEqual(h.posts()[0].body.rows.map((r) => r.subject), ["syn_zz_aux", "ZZTE"]);
  const undoPath = join(f.dir, undoFiles(f.dir)[0]);
  assert.deepEqual(JSON.parse(readFileSync(undoPath, "utf8")).watch.map((x) => x.before.subject), ["syn_zz_aux", "ZZTE"]);
  // Revert: the owner edits a row between the revert's first read and its upsert; that row keeps the edit.
  const r = harness(env);
  racing(env, r, 2, () => adminPost(env, { action: "watch_upsert", rows: [watchRow({ pipeline: "aux", subject: "syn_zz_aux", display_name: "Synthetic Program", ticker: null,
    source_keys: ["syn_zz_aux_feed"], aliases: ["Syn ZZ", "SZZ"], ir_hosts: ["ir.synzz.example"], transcript_source: null })] }));
  assert.equal(await S.main(["--revert", undoPath, "--apply", "--api", API, "--secrets", f.secrets], r.io), 0, r.text());
  assert.match(r.text(), /Watch rows changed since the first read: 1, left alone\./);
  assert.match(r.text(), /REVERTED: 6 entity_map rows and 1 watch rows put back; 0 still to put back\./);
  const aux = raw(env).find((x) => x.subject === "syn_zz_aux");
  assert.deepEqual([aux.aliases_json, aux.ir_hosts_json], ['["Syn ZZ","SZZ"]', '["ir.synzz.example"]']);
  assert.equal(raw(env).find((x) => x.subject === "ZZTE").cik, null, "the other row is put back");
});

// --- CS-11 -------------------------------------------------------------------------------------------
const view = (rows) => rows.map((w) => ({ universe_id: "u1", enabled: 1, ...w }));

test("CS-11: card hosts Zenith refuses are counted on every matched row, also one that does not change or is left alone", () => {
  const d = world();
  d.entities[1].cik = "0000000002"; // ZZTB: the card's SEC number is Zenith's, so the row does not change
  d.entities[1].card.ir_hosts = ["zztb.q4web.com"];
  const w = S.planSync(d, { mapRows: [], watchRows: view(WATCH), today: "2026-12-08" }).watch;
  assert.equal(w.unchanged, 1);
  assert.equal(w.hostsRefused, 2, "ZZTA's third-party host and ZZTB's");
  d.entities[1].cik = "0009999902"; // now its SEC number differs: left alone, its refused host still counted
  const w2 = S.planSync(d, { mapRows: [], watchRows: view(WATCH), today: "2026-12-08" }).watch;
  assert.deepEqual([w2.cikDiffers, w2.hostsRefused], [["coverage:ZZTB"], 2]);
});

// --- CS-12 -------------------------------------------------------------------------------------------
test("CS-12: --apply refuses more than 2,000 entity_map rows unless --max-rows says more; the dry run prints the writes", async () => {
  const entities = Array.from({ length: 2001 }, (_, i) => ent(`ent_${String(i).padStart(16, "0")}`, [`ZZQ${String(i).padStart(4, "0")}`]));
  const env = await setup({ watch: [] });
  const f = folder(makeExport({ entities }));
  const dry = harness(env);
  assert.equal(await run(dry, [f.file], f), 0);
  assert.match(dry.text(), /Writes on --apply: 2001 entity_map rows in 101 statements and 0 watch rows; about 6003 database rows written .*Limit: 2000 entity_map rows; --apply refuses this run/);
  const h = harness(env);
  assert.equal(await run(h, [f.file, "--apply"], f), 2);
  assert.match(h.text(), /refused: 2001 entity_map rows to write, more than the limit of 2000\. Nothing was written\./);
  assert.deepEqual(h.writes(), []);
  assert.deepEqual(undoFiles(f.dir), []);
  const ok = harness(env);
  assert.equal(await run(ok, [f.file, "--apply", "--max-rows", "2001"], f), 0, ok.text());
  assert.equal(ok.writes().length, 101);
  assert.equal(env.DB.db.prepare("SELECT COUNT(*) AS n FROM entity_map").get().n, 2001);
});

// --- CS-13 -------------------------------------------------------------------------------------------
test("CS-13: a card host another company uses (the same host, a parent or a subdomain) is never added; --verbose names the new hosts", async () => {
  const d = makeExport({ entities: [
    ent(ID.A, ["ZZTA"], { cik: "0009999901", ...tk("ZZTA"), card: card({ ir_hosts: ["ir.zzta.example", "both.example"] }) }),
    ent(ID.B, ["ZZTB"], { cik: "0009999902", ...tk("ZZTB"), card: card({ ir_hosts: ["zzta.example", "ir.zzta.example", "eu.ir.zzta.example", "both.example", "news.zztd.example", "zztb.example"] }) }),
  ] });
  const rows = [
    watchRow({ ir_hosts: ["ir.zzta.example"] }),
    watchRow({ subject: "ZZTB", display_name: "Zztb Motion", ticker: "ZZTB", source_keys: ["zztb"], aliases: [], ir_hosts: [], transcript_source: null }),
    watchRow({ subject: "ZZTD", display_name: "Zztd Unlisted", ticker: "ZZTD", source_keys: ["zztd"], aliases: [], ir_hosts: ["zztd.example"], transcript_source: null }),
  ];
  const w = S.planSync(d, { mapRows: [], watchRows: view(rows), today: "2026-12-08" }).watch;
  // ZZTB: zzta.example (a parent of ZZTA's host), ir.zzta.example (ZZTA's host), eu.ir.zzta.example (under it), both.example
  // (on A's card), news.zztd.example (under the host of a row with no match). ZZTA: both.example (on B's card).
  assert.equal(w.hostsShared, 6);
  assert.deepEqual(w.changes.map((c) => [c.label, c.added]), [["coverage:ZZTA", []], ["coverage:ZZTB", ["zztb.example"]]]);
  const env = await setup({ watch: rows });
  const f = folder(d);
  const h = harness(env);
  assert.equal(await run(h, [f.file, "--apply", "--verbose"], f), 0, h.text());
  assert.match(h.text(), /coverage:ZZTB: gets an SEC number; hosts to add: zztb\.example\./);
  assert.match(h.text(), /coverage:ZZTA: gets an SEC number; no new hosts\./);
  assert.match(h.text(), /6 that another company also uses/);
  const now = Object.fromEntries(raw(env).map((r) => [r.subject, r.ir_hosts_json]));
  assert.deepEqual(now, { ZZTA: '["ir.zzta.example"]', ZZTB: '["zztb.example"]', ZZTD: '["zztd.example"]' });
});

// --- CS-14 -------------------------------------------------------------------------------------------
test("CS-14: a stint that starts later, or a row whose ticker is not one of the company's tickers today, is left alone", () => {
  const rows = view([watchRow({ subject: "ZZTC", ticker: "ZZTC", display_name: "Zztc Made-up", source_keys: ["zztc"], aliases: [], ir_hosts: [], transcript_source: null })]);
  // X holds ZZTC until 12-20; Y holds it from 12-20. On 12-08 the row is still X's, so Y's facts must not land on it.
  const moving = (as_of, from) => makeExport({ as_of, entities: [
    ent(ID.A, [{ key: "ZZTC", valid_from: null, valid_to: from }], { cik: "0009999901", primary_ticker: null,
      tickers: [{ symbol: "ZZTC", exchange: "XNAS", is_primary: true, valid_from: null, valid_to: from }] }),
    ent(ID.B, [{ key: "ZZTC", valid_from: from, valid_to: null }], { cik: "0009999902", ...tk("ZZTC"), card: card({ ir_hosts: ["zztc-new.example"] }) }),
  ] });
  assert.deepEqual(S.checkExport(moving("2026-12-08", "2026-12-20")), []);
  const p = S.planSync(moving("2026-12-08", "2026-12-20"), { mapRows: [], watchRows: rows, today: "2026-12-08" });
  assert.deepEqual([p.watch.notYet, p.watch.changes.length], [["coverage:ZZTC"], 0]);
  assert.equal(p.map.insert.length, 2, "entity_map still records both stints, with their days");
  // The later of as_of and today does not count: an export as of 12-10 read on 12-08.
  assert.deepEqual(S.planSync(moving("2026-12-10", "2026-12-09"), { mapRows: [], watchRows: rows, today: "2026-12-08" }).watch.notYet, ["coverage:ZZTC"]);
  // From its start day on, the row is Y's.
  assert.deepEqual(S.planSync(moving("2026-12-08", "2026-12-08"), { mapRows: [], watchRows: rows, today: "2026-12-08" }).watch.changes.map((c) => c.after.cik), ["0009999902"]);
  // Ticker guard: the key matches, but the company trades as another symbol today (or its old symbol ended).
  const renamed = (tickers) => makeExport({ entities: [ent(ID.A, ["ZZTC"], { cik: "0009999901", primary_ticker: null, tickers })] });
  const t = (symbol, valid_from, valid_to) => ({ symbol, exchange: "XNAS", is_primary: true, valid_from, valid_to });
  const plan = (tickers) => S.planSync(renamed(tickers), { mapRows: [], watchRows: rows, today: "2026-12-08" }).watch;
  assert.deepEqual(plan([t("ZZTX", null, null)]).tickerDiffers, ["coverage:ZZTC"]);
  assert.deepEqual(plan([t("ZZTC", null, "2026-12-01"), t("ZZTX", "2026-12-01", null)]).tickerDiffers, ["coverage:ZZTC"]);
  assert.deepEqual(plan([t("ZZTC", "2026-12-09", null)]).tickerDiffers, ["coverage:ZZTC"], "a ticker that starts later does not count");
  assert.equal(plan([t("ZZTX", null, "2026-12-01"), t("ZZTC", "2026-12-01", null)]).changes.length, 1);
  // A row with no ticker (an auxiliary program) matches by its key alone.
  const aux = view([watchRow({ pipeline: "aux", subject: "ZZTC", ticker: null, display_name: "Made-up program", source_keys: ["zztc_feed"], aliases: [], ir_hosts: [], transcript_source: null })]);
  assert.equal(S.planSync(renamed([]), { mapRows: [], watchRows: aux, today: "2026-12-08" }).watch.changes.length, 1);
});
