// Earnings summaries: the admin route (worker/src/earnings-admin.js; GET and POST /v1/admin/earnings).
// Synthetic watch rows (TST, TS2, example.com hosts). The covered-list seed is checked on the bundled
// covered.json with generic assertions only (no ticker or host named here).
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { hookJsonImports, zenithDb, newsDb, TOKENS, request } from "./helpers/worker-env.js";
import { insertRow, rows, addItem } from "./helpers/earnings-fixtures.js";
import { NEVER_AUTO, THIRD_PARTY_HOSTS, irHostValid } from "../worker/src/earnings-net.js";
import { frontMatter } from "../worker/src/calendar.js";

hookJsonImports();
const { default: worker } = await import("../worker/src/index.js");
const A = await import("../worker/src/earnings-admin.js");
const R = await import("../worker/src/rubric.generated.js");
const { default: COVERED } = await import("../worker/src/covered.json", { with: { type: "json" } });

const newEnv = (extra = {}) => ({ DB: zenithDb(), NEWS: newsDb(), ...TOKENS, ...extra });
const get = (env, qs, role = "admin") => request(worker, env, "GET", `/v1/admin/earnings${qs}`, { role });
const post = (env, body, role = "admin") => request(worker, env, "POST", "/v1/admin/earnings", { role, body });
const watchRows = (env) => env.DB.rows("SELECT * FROM earnings_watch ORDER BY id");
const suffix = (h, list) => list.some((d) => h === d || h.endsWith(`.${d}`));
const tst = (over = {}) => ({ pipeline: "coverage", subject: "TST", display_name: "Testco Corp.", ticker: "TST", cik: "0000000001",
  source_keys: ["tst", "tst_releases"], aliases: ["Testco"], ir_hosts: ["testco.example.com"], transcript_source: "stockanalysis:tst", ...over });

test("EAD-1: both keys need the admin token (no token 401, app and grader 403, no statement)", async () => {
  for (const [method, role, status] of [["GET", null, 401], ["GET", "app", 403], ["GET", "grader", 403], ["POST", null, 401], ["POST", "app", 403], ["POST", "grader", 403]]) {
    const seen = [];
    const db = { prepare: (s) => { seen.push(s); throw new Error("no statement"); }, batch: () => { seen.push("batch"); throw new Error("no batch"); } };
    const headers = role ? { authorization: `Bearer ${TOKENS[`${role.toUpperCase()}_TOKEN`]}` } : {};
    const r = await worker.fetch(new Request("https://zenith.test/v1/admin/earnings?view=watch", { method, headers, body: method === "POST" ? "{}" : undefined }),
      { DB: db, ...TOKENS }, { waitUntil() {} });
    assert.equal(r.status, status, `${method} ${role}`);
    assert.deepEqual(seen, []);
  }
});

test("EAD-2: watch_upsert validates every row and writes nothing when any row is invalid", async () => {
  const env = newEnv();
  const bad = async (row, why) => {
    const r = await post(env, { action: "watch_upsert", rows: [tst(), row] });
    assert.equal(r.status, 400, why);
    assert.equal(r.body.errors.length, 1, why);
    assert.equal(r.body.errors[0].index, 1);
    assert.equal(watchRows(env).length, 0, `${why}: nothing written`);
  };
  await bad(tst({ subject: "TS2", source_keys: ["Bad-Key"] }), "bad source key");
  await bad(tst({ subject: "TS2", pipeline: "other" }), "bad pipeline");
  await bad(tst({ subject: "TS2", cik: "00000000A1" }), "cik with a letter");
  await bad(tst({ subject: "TS2", transcript_source: "elsewhere:tst" }), "bad transcript source");
  await bad(tst(), "duplicate pipeline and subject");
  for (const h of ["nasdaq.com", "www.globenewswire.com", "fool.com", "stockanalysis.com", "127.0.0.1", "Testco.example.com", "https://testco.example.com/ir"]) {
    await bad(tst({ subject: "TS2", ir_hosts: [h] }), `ir_hosts ${h}`);
  }
  await bad(tst({ subject: "TS2", ir_hosts: Array.from({ length: 9 }, (_, i) => `h${i}.testco.example.com`) }), "9 ir_hosts");
  const many = await post(env, { action: "watch_upsert", rows: Array.from({ length: 101 }, (_, i) => tst({ subject: `T${i}` })) });
  assert.equal(many.status, 400);
  assert.equal(watchRows(env).length, 0);

  // Valid rows: written; the same rows again are unchanged.
  const ok = await post(env, { action: "watch_upsert", rows: [tst(), tst({ subject: "TS2", ticker: "TS2", display_name: "Testco Two Inc.", ir_hosts: [], transcript_source: null })] });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.body, { upserted: 2, unchanged: 0, errors: [] });
  assert.deepEqual((await post(env, { action: "watch_upsert", rows: [tst()] })).body, { upserted: 0, unchanged: 1, errors: [] });
  // ir_hosts omitted keeps the stored list; [] clears it; a source change resets the transcript status.
  env.DB.db.prepare("UPDATE earnings_watch SET transcript_status = 'ok' WHERE subject = 'TST'").run();
  const { ir_hosts, ...noHosts } = tst({ display_name: "Testco Corporation" }); // eslint-disable-line no-unused-vars
  assert.equal((await post(env, { action: "watch_upsert", rows: [noHosts] })).body.upserted, 1);
  let row = watchRows(env).find((r) => r.subject === "TST");
  assert.equal(row.ir_hosts_json, '["testco.example.com"]');
  assert.equal(row.display_name, "Testco Corporation");
  assert.equal(row.transcript_status, "ok", "same source: status kept");
  await post(env, { action: "watch_upsert", rows: [tst({ ir_hosts: [], transcript_source: "stockanalysis:tst.a" })] });
  row = watchRows(env).find((r) => r.subject === "TST");
  assert.equal(row.ir_hosts_json, "[]");
  assert.equal(row.transcript_status, "unchecked");
  // The watch view shows the lists parsed.
  const view = await get(env, "?view=watch");
  assert.equal(view.status, 200);
  assert.deepEqual(view.body.map((w) => [w.subject, w.ir_hosts, w.source_keys]), [["TST", [], ["tst", "tst_releases"]], ["TS2", [], ["tst", "tst_releases"]]]);
});

test("EAD-3b: seedIrHosts keeps the release keys' own hosts and excludes backup feeds, counterparties, third parties and shared hosts", () => {
  const covered = {
    tickers: ["TST", "TS2"],
    sources: { tst: "TST", tst_releases: "TST", tst_nasdaq: "TST", tst_press: "TST", tst_blog: "TST", tst_events: "TST", tst_decks: "TST",
      tst_partner: "TST", tst_nochannel: "TST", edgar_tst: "TST", ts2: "TS2" },
    channels: { tst: "testco.example.com", tst_releases: "ir.testco.example.com", tst_nasdaq: "nasdaq.com", tst_press: "nasdaq.com", tst_blog: "medium.com",
      tst_events: "mziq.com", tst_decks: "platform.example.com", tst_partner: "partner.example.com", ts2: "platform.example.com" },
    counterparty: { tst_partner: { role: "relationship", affects: ["TST"] } },
    records: ["edgar_tst"],
  };
  const t = A.seedIrHosts(covered, "TST");
  assert.deepEqual(t.hosts, ["ir.testco.example.com", "testco.example.com"]);
  assert.deepEqual(t.excluded, [
    { key: "tst_nasdaq", host: "nasdaq.com", why: "backup_feed" },
    { key: "tst_press", host: "nasdaq.com", why: "third_party" },
    { key: "tst_blog", host: "medium.com", why: "not_release_key" },
    { key: "tst_events", host: "mziq.com", why: "not_release_key" },
    { key: "tst_decks", host: "platform.example.com", why: "not_release_key" },
    { key: "tst_partner", host: "partner.example.com", why: "counterparty" },
  ]);
  const t2 = A.seedIrHosts(covered, "TS2");
  assert.deepEqual(t2.hosts, []);
  assert.deepEqual(t2.excluded, [{ key: "ts2", host: "platform.example.com", why: "shared_host" }]);
  // More than 8 own hosts: the rest are over_8.
  const wide = { sources: Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`tst${i}`, "TST"])),
    channels: Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`tst${i}`, `h${i}.testco.example.com`])) };
  const w = A.seedIrHosts(wide, "TST");
  assert.equal(w.hosts.length, 8);
  assert.deepEqual(w.excluded.map((x) => x.why), ["over_8", "over_8"]);
});

test("EAD-3: watch_seed_covered on synthetic sheets: subject = ticker, the sheet's name and 10-digit cik; no sheet: the ticker and null", async () => {
  const env = newEnv();
  const covered = { tickers: ["TST", "TS2", "TST.W"], sources: { tst: "TST", edgar_tst: "TST", ts2: "TS2" }, channels: { tst: "testco.example.com" }, counterparty: {},
    records: ["edgar_tst"] };
  const companies = { TST: "```yaml\n---\nticker: TST\nname: \"Testco Corp.\"   # the legal name\ncik: '0000000001' # primary\ncik_legacy: \"0000000009\"\n---\n```\n# Testco\n" };
  const dry = await (await A.earningsAdmin(env, { action: "watch_seed_covered", dry_run: true }, { covered, companies })).json();
  assert.equal(dry.would_insert, 3);
  assert.equal(watchRows(env).length, 0);
  const real = await (await A.earningsAdmin(env, { action: "watch_seed_covered" }, { covered, companies })).json();
  assert.equal(real.inserted, 3);
  const [a, b, c] = watchRows(env);
  assert.deepEqual([a.subject, a.ticker, a.display_name, a.cik, a.source_keys_json, a.ir_hosts_json, a.transcript_source],
    ["TST", "TST", "Testco Corp.", "0000000001", '["tst","edgar_tst"]', '["testco.example.com"]', "stockanalysis:tst"]);
  assert.deepEqual([b.subject, b.display_name, b.cik, b.ir_hosts_json], ["TS2", "TS2", null, "[]"]);
  assert.equal(c.transcript_source, null, "not a 1-5 letter ticker: no transcript source");
  // Existing rows are left unchanged.
  env.DB.db.prepare("UPDATE earnings_watch SET display_name = 'Edited' WHERE subject = 'TST'").run();
  const again = await (await A.earningsAdmin(env, { action: "watch_seed_covered" }, { covered, companies })).json();
  assert.deepEqual([again.inserted, again.existing], [0, 3]);
  assert.equal(watchRows(env)[0].display_name, "Edited");
});

test("EAD-3: watch_seed_covered on the bundled covered list: detection keys kept, fetchable hosts only the companies' own, no fetch", async () => {
  const env = newEnv();
  const fetchSpy = mock.method(globalThis, "fetch", async () => { throw new Error("no fetch expected"); });
  try {
    const dry = await post(env, { action: "watch_seed_covered", dry_run: true });
    assert.equal(dry.status, 200);
    assert.equal(dry.body.would_insert, COVERED.tickers.length);
    assert.equal(watchRows(env).length, 0, "a dry run writes nothing");
    const real = await post(env, { action: "watch_seed_covered" });
    assert.equal(real.body.inserted, COVERED.tickers.length);
    assert.deepEqual(real.body.ir_hosts, dry.body.ir_hosts);
    assert.equal(fetchSpy.mock.callCount(), 0);
  } finally { fetchSpy.mock.restore(); }
  const all = watchRows(env);
  assert.equal(all.length, COVERED.tickers.length);
  const hostOfKey = (k) => String(COVERED.channels?.[k] || "").toLowerCase();
  for (const w of all) {
    const keys = JSON.parse(w.source_keys_json), hosts = JSON.parse(w.ir_hosts_json);
    assert.equal(w.subject, w.ticker);
    for (const k of Object.keys(COVERED.sources).filter((k) => COVERED.sources[k] === w.ticker)) assert.ok(keys.includes(k), "every key of the ticker is a detection key");
    assert.ok(keys.some((k) => k.endsWith("_nasdaq")) === Object.keys(COVERED.sources).some((k) => COVERED.sources[k] === w.ticker && k.endsWith("_nasdaq")));
    assert.ok(hosts.length <= 8);
    for (const h of hosts) {
      assert.ok(irHostValid(h));
      assert.ok(!suffix(h, ["nasdaq.com"]) && !suffix(h, THIRD_PARTY_HOSTS) && !suffix(h, NEVER_AUTO));
      assert.ok(!Object.keys(COVERED.sources).some((k) => COVERED.sources[k] !== w.ticker && hostOfKey(k) === h), "never another ticker's channel host");
    }
    // The sheet's identity.
    const fm = frontMatter(R.COMPANIES[w.ticker]);
    const name = /^name:\s*(.+?)\s*(?:#.*)?$/m.exec(fm)?.[1].replace(/^(["'])(.*)\1$/, "$2");
    assert.equal(w.display_name, (name || w.ticker).slice(0, 120));
    const cik = /^cik:\s*(.+?)\s*(?:#.*)?$/m.exec(fm)?.[1].replace(/^(["'])(.*)\1$/, "$2");
    assert.equal(w.cik, /^\d{10}$/.test(cik || "") ? cik : null);
  }
});

test("EAD-4: host_resume clears a pause; rescan is bounded and never moves a cursor forward", async () => {
  const env = newEnv();
  insertRow(env.DB, "earnings_hosts", rows.host({ paused_until: "9999-12-31T00:00:00Z", pause_reason: "terms_changed" }));
  assert.equal((await post(env, { action: "host_resume", host: "stockanalysis.com" })).status, 200);
  assert.deepEqual({ ...env.DB.rows("SELECT paused_until, pause_reason FROM earnings_hosts")[0] }, { paused_until: null, pause_reason: null });
  assert.equal((await post(env, { action: "host_resume", host: "other.example.com" })).status, 404);
  assert.equal((await post(env, { action: "host_resume" })).status, 400);
  const hosts = await get(env, "?view=hosts");
  assert.equal(hosts.body[0].robots_len, rows.host().robots_text.length);
  assert.ok(!("robots_text" in hosts.body[0]));

  for (const hours of [0, 169, 1.5, "24", null]) assert.equal((await post(env, { action: "rescan", pipeline: "coverage", hours })).status, 400, String(hours));
  assert.equal((await post(env, { action: "rescan", pipeline: "other", hours: 24 })).status, 400);
  const now = Date.now();
  addItem(env.DB, { source_key: "syn_x", ingested_at: new Date(now - 30 * 3_600_000).toISOString() });
  const recent = addItem(env.DB, { source_key: "syn_x", ingested_at: new Date(now - 2 * 3_600_000).toISOString() });
  addItem(env.DB, { source_key: "syn_x", ingested_at: new Date(now - 3_600_000).toISOString() });
  insertRow(env.DB, "earnings_state", { key: "cursor_cov", value: "3" });
  const r = await post(env, { action: "rescan", pipeline: "coverage", hours: 24 });
  assert.deepEqual(r.body, { cursor: recent - 1 });
  assert.equal(env.DB.rows("SELECT value FROM earnings_state WHERE key = 'cursor_cov'")[0].value, String(recent - 1));
  env.DB.db.prepare("UPDATE earnings_state SET value = '0' WHERE key = 'cursor_cov'").run();
  assert.deepEqual((await post(env, { action: "rescan", pipeline: "coverage", hours: 24 })).body, { cursor: 0 }, "never forward");
  assert.deepEqual((await post(env, { action: "rescan", pipeline: "aux", hours: 168 })).body, { cursor: 0 });
});

test("EAD-5: the route works with EARNINGS off; tick needs detect or summarize; a dry tick writes and fetches nothing", async () => {
  const env = newEnv();
  const empty = await get(env, "?view=watch");
  assert.equal(empty.status, 200);
  assert.deepEqual(empty.body, []);
  for (const v of ["candidates", "events", "hosts"]) assert.deepEqual((await get(env, `?view=${v}`)).body, [], v);
  assert.equal((await get(env, "?view=texts")).status, 400);
  assert.equal((await post(env, { action: "nope" })).status, 400);
  assert.equal((await post(env, { action: "watch_upsert", rows: [tst()] })).status, 200);
  assert.deepEqual((await post(env, { action: "watch_disable", pipeline: "coverage", subject: "TST" })).body, { ok: true });
  assert.equal(watchRows(env)[0].enabled, 0);
  assert.deepEqual((await post(env, { action: "watch_enable", pipeline: "coverage", subject: "TST" })).body, { ok: true });
  assert.equal((await post(env, { action: "watch_enable", pipeline: "coverage", subject: "NOPE" })).status, 404);
  env.DB.db.prepare("UPDATE earnings_watch SET transcript_status = 'not_found'").run();
  assert.deepEqual((await post(env, { action: "watch_probe" })).body, { reset: 1 });
  assert.equal(watchRows(env)[0].transcript_status, "unchecked");
  assert.equal((await post(env, { action: "watch_probe", pipeline: "coverage" })).status, 400);
  const off = await post(env, { action: "tick" });
  assert.equal(off.status, 409);
  assert.deepEqual(off.body, { error: "earnings is off" });

  // Detect: a dry tick reads but writes nothing and fetches nothing.
  const on = { ...env, EARNINGS: "detect" };
  addItem(on.DB, { source_key: "tst_releases", title: "Testco Reports Third Quarter Fiscal 2026 Results", url: "https://testco.example.com/news/q3" });
  insertRow(on.DB, "earnings_state", { key: "cursor_cov", value: "0" });
  const counts = () => ["earnings_state", "earnings_candidates", "earnings_events", "earnings_texts"].map((t) => on.DB.rows(`SELECT COUNT(*) n FROM ${t}`)[0].n);
  const before = counts();
  const fetchSpy = mock.method(globalThis, "fetch", async () => { throw new Error("no fetch expected"); });
  try {
    const dry = await post(on, { action: "tick", dry_run: true });
    assert.equal(dry.status, 200);
    assert.equal(dry.body.dry, true);
    assert.equal(dry.body.detect.releases, 1);
    assert.deepEqual(counts(), before);
    assert.equal(fetchSpy.mock.callCount(), 0);
  } finally { fetchSpy.mock.restore(); }
  // The events view counts texts, summaries and fires, never a body.
  const ev = await get(on, "?view=events&limit=5");
  assert.deepEqual(ev.body, []);
});
