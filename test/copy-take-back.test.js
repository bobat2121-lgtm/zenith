// scripts/copy/take-back.mjs: one misfiled item out of every copy that got it. Two copies that really run on one feed and one pool,
// asked on every page and route before and after. Made up; nothing reaches a network.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { dbNames, tagStart } from "../scripts/copy/common.mjs";
import { sourceKey } from "../scripts/copy/source-key.mjs";
import { main } from "../scripts/copy/take-back.mjs";
import { builtCopy, dropTemp, editJson, tempDir } from "./helpers/copies.js";
import { addRow, iso, tap } from "./helpers/feed.js";
import { COPIES, keyOf, look, makePair, pushesOf, settle, snapshot } from "./helpers/isolation.js";
import { arrive, items, mailEnv, rulesText, runTick } from "./helpers/mail.js";
import { pairCloud } from "./helpers/pair.js";

after(dropTemp);
const MIN = 60_000, ago = (ms) => iso(Date.now() - ms);
const listOf = (entity, name) => ({ name, entity, ticker: null, list: "aux", status: "public", lane: "aux_public", adapter: "mail", endpoint: `https://www.example.org/lists/${entity}`, config: {}, affects: [], role: null, terms: null, headline_only: true });
const LIST = { a00: listOf("alpha_widgets", "Alpha Widgets"), a99: listOf("bravo_tools", "Bravo Tools") };
const built = {}, parent = tempDir();
before(async () => {
  for (const copy of COPIES) {
    built[copy] = await builtCopy(copy, { parent, edit: (dir) => editJson(join(dir, "sources.json"), (s) => { s.rows.push(LIST[copy]); }) });
    writeFileSync(join(built[copy].folder, "deploys.jsonl"), `${JSON.stringify({ tag: `${tagStart(built[copy].manifest)}x` })}\n`);
  }
});

// Both copies with a phone each, and Wrangler over all their databases. run(...words) -> { code, lines, writes }
async function running() {
  const pair = await makePair(built, { env: Object.fromEntries(COPIES.map((c) => [c, { EARNINGS: "summarize" }])) }), clouds = Object.fromEntries(COPIES.map((c) => [c, pairCloud(pair[c])]));
  for (const c of COPIES) await settle(pair[c], pair);
  pair.run = async (...words) => {
    const lines = [], writes = [];
    const run = (args) => {
      const copy = COPIES.find((c) => Object.values(dbNames(c)).includes(args[2])), sql = args[args.indexOf("--command") + 1];
      assert.ok(copy || args[2] === "news-pool-db", `another database: ${args[2]}`);
      if (!/^SELECT/.test(sql)) writes.push(args[2]);
      if (copy) return clouds[copy].run(args);
      if (!/^SELECT/.test(sql)) pair.feed.POOL.exec(sql);
      return { status: 0, stdout: JSON.stringify([{ results: /^SELECT/.test(sql) ? pair.feed.POOL.rows(sql) : [] }]), stderr: "" };
    };
    const code = await main([`--folder=${built.a00.folder}`, ...words], { log: (l) => lines.push(l), run });
    return { code, lines, writes };
  };
  return pair;
}
// Every waiting row graded, each grade in its item's own word.
const word = (title) => /zz[a-z]+/.exec(title)?.[0] ?? "other";
async function grade(c, over = () => ({})) {
  const run_id = `r${Date.now()}${Math.random()}`, model = "made-up", common = (i) => ({ item_id: i.item_id, read_source: true, confidence: 0.8, flags: ["reason:material"], why: `Because ${word(i.title)}why.`, headline: `Said ${word(i.title)}head`, tag: "News", ...over(i) });
  const cov = await c.call("/v1/queue/claim", "GRADER", { run_id, model, limit: 50 });
  const a = await c.call("/v1/grades", "GRADER", { claim_id: cov.claim_id, run_id, model, grades: cov.items.map((i) => ({ ticker: i.ticker, score: 92, note_hook: `Hook ${word(i.title)}hook`, ...common(i) })) });
  c.dbs.DB.exec("UPDATE items SET excerpt_status = 'empty' WHERE state = 'skipped' AND skip_reason = 'not_named' AND excerpt_status IS NULL");
  const aux = await c.call("/v1/aux/claim", "GRADER", { run_id, model, limit: 50 });
  const b = aux.items.length ? await c.call("/v1/aux/grades", "GRADER", { claim_id: aux.claim_id, run_id, model, grades: aux.items.map((i) => ({ entity: "Example Kites", score: 90, band: "lead", reads_through: [], ...common(i) })) }) : { rejected: [] };
  assert.deepEqual([...a.rejected, ...b.rejected], []);
  return [...cov.items, ...aux.items].map((i) => i.title);
}
// Everything one can read, and what a lost item could still be asked with. -> for each word the places that have it
async function places(c, words, ids) {
  const out = await look(c), get = async (path, opts) => { const r = await c.fetch(path, opts); out.push({ path, text: r.text }); };
  const both = ["search?q=reports", "archive", "archive?pipeline=aux", ...ids.map(([kind, id]) => `item?kind=${kind}&id=${id}`)];
  for (const p of [...both, "feed?limit=200&mode=latest", "feed?limit=200&include_skipped=1", "feed?limit=200&state=skipped", "aux/feed?limit=200&include_skipped=1", "aux/feed?limit=200&state=skipped", "left-out?kind=aux", "labels?run_id=r9",
    "aux/labels?run_id=r9", "aux/recent?entity=example_kites", "recent?ticker=TST&run_id=r9", "company?ticker=TSX", "left-out?sort=triage", "left-out?sort=triage&kind=aux", "earnings?days=30"]) await get(`/v1/${p}`, { token: c.env.ADMIN_TOKEN });
  for (const p of [...both, "coverage?view=latest", "coverage?band=all", "aux?view=latest", "c/TSX", "earnings", `earnings?e=${c.event ?? 1}`]) await get(`/p/${p}`, { cookie: c.cookie });
  return words.map((w) => [...new Set(out.filter((o) => o.text.includes(w)).map((o) => o.path))]);
}
const rowOf = (c, table, w) => ({ ...c.dbs.DB.rows(`SELECT * FROM ${table} WHERE title LIKE '%${w}%'`)[0] });
const twoTicks = async (c) => { await c.tick(); await c.tick(); };

test("a graded item on each list: named on many pages before, on none after, in both copies; everything else stays", async () => {
  const p = await running(), at = { first_seen: ago(5 * MIN) };
  const kites = keyOf(built.a00, "example_kites"), sec = keyOf(built.a00, "testco", "edgar");
  const cov = addRow(p.feed, sec, { ...at, title: "Bravo Tools zzcov reports sales", url: "https://example.com/bravo?a='1'" }), aux = addRow(p.feed, kites, { ...at, title: "Bravo Tools zzaux reports sales" });
  addRow(p.feed, sec, { ...at, title: "Testco zzstay reports a plant" });
  addRow(p.feed, kites, { ...at, title: "Example Kites zzkite reports a pilot" });
  for (const copy of COPIES) {
    const c = p[copy], db = c.dbs.DB;
    await twoTicks(c);
    await grade(c);
    const [i, a] = [rowOf(c, "items", "zzcov"), rowOf(c, "aux_items", "zzaux")];
    await c.call("/v1/feedback", "APP", { item_id: i.id, label: "too_high", note: "A note zzcovnote" });
    await c.call("/v1/aux/feedback", "APP", { item_id: a.id, label: "too_high", note: "A note zzauxnote" });
    // Graded for another company too, as program news is.
    db.exec(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, score, band, rung, event_type, why, confidence, read_source, flags, graded_at) SELECT item_id, 'TSX', run_id, rubric_version, score, band, rung, event_type, why, confidence, read_source, flags, graded_at FROM grades WHERE id = ${i.grade_id}`);
    // Its place in a stored brief, twice in one list and between others; an alert that waits; a results event of its own, with a card.
    const row = (r) => ({ item_id: r.id, url: r.url, title: r.title }), other = { item_id: i.id, url: "https://example.com/else", title: "Else" };
    db.db.prepare("INSERT INTO brief_days (universe_id, day, kind, status, attempts, window_from, window_to, built_at, counts, contents) VALUES ('u1', '2026-01-02', 'brief_am', 'ok', 1, 'x', 'x', 'x', '{}', ?)").run(JSON.stringify({
      leads_digests: [{ ticker: "TST", items: [row(i), other, row(i)] }], counterparty: [other, row(i)], waiting: { count: 0, items: [] }, competitors: { by_ticker: [], below: [{ ...row(i), item_id: i.id + 900, title: "Same address" }] }, industry: { items: [row(a)], below: [] } }));
    db.exec(`UPDATE push_alerts SET status = 'pending', next_at = '2999-01-01T00:00:00.000Z' WHERE item_id = ${i.id} AND category = 'coverage_latest';
      INSERT INTO earnings_watch (pipeline, subject, display_name, ticker, source_keys_json, created_at, updated_at) VALUES ('coverage', 'TST', 'Testco', 'TST', '[]', 'x', 'x')`);
    const [w] = db.rows("SELECT MAX(id) AS id FROM earnings_watch"), now = ago(MIN);
    db.exec(`INSERT INTO earnings_events (watch_id, pipeline, subject, period_key, period_label, state, release_item_id, release_kind, release_at, call_at, created_at, updated_at) VALUES (${w.id}, 'coverage', 'TST', '2026Q1', 'zzcov quarter', 'released', ${i.id}, 'coverage', '${now}', '${now}', '${now}', '${now}');
      INSERT INTO earnings_event_items (event_id, pipeline, item_id, role, src, at) SELECT MAX(id), 'coverage', ${i.id}, 'release', 'sec', '${now}' FROM earnings_events;
      INSERT INTO earnings_candidates (watch_id, pipeline, item_id, role, src, title, url, first_seen, ingested_at, status, next_at, created_at, updated_at) VALUES (${w.id}, 'coverage', ${i.id}, 'notice', 'sec', 'zzcov', 'https://example.com/', '${now}', '${now}', 'pending', '2999', '${now}', '${now}')`);
    const card = { universe_id: "u1", event_id: db.rows("SELECT MAX(id) AS id FROM earnings_events")[0].id, version: 1, stage: "first_take", format: "coverage", claim_id: "c".repeat(36), submitted_at: now, verifier_version: "1", summary_sha: "a".repeat(64), words: 9,
      card_json: JSON.stringify({ headline: "Sold more", bullets: [{ title: "Sales zzcov", text: "Sold more." }] }), ...Object.fromEntries(["facts", "verdicts", "withheld", "detail", "flags", "links", "text_ids", "submitted"].map((k) => [`${k}_json`, "[]"])), figures_total: 0, figures_withheld: 0, quotes_total: 0, quotes_withheld: 0 };
    db.db.prepare(`INSERT INTO earnings_summaries (${Object.keys(card).join(", ")}) VALUES (${Object.keys(card).map(() => "?").join(", ")})`).run(...Object.values(card));
    c.event = card.event_id;
    c.ids = [["coverage", i.id], ["aux", a.id]];
    const [x, y] = await places(c, ["zzcov", "zzaux"], c.ids);
    for (const path of ["/v1/feed", "/v1/labels", "/v1/archive", "/v1/search?q=reports", "/p/archive", "/p/search?q=reports", "/v1/earnings?days=30", "/p/earnings", `/p/earnings?e=${c.event}`, "/p/brief", ...(copy === "a00" ? ["/p/c/TSX"] : []), `/p/item?kind=coverage&id=${i.id}`]) assert.ok(x.includes(path), `${path}: ${x}`);
    for (const path of ["/v1/aux/feed", "/v1/aux/labels", "/v1/archive?pipeline=aux", "/v1/search?q=reports", "/p/archive?pipeline=aux", `/p/item?kind=aux&id=${a.id}`]) assert.ok(y.includes(path), `${path}: ${y}`);
  }

  // Without --apply it says where it is and changes nothing.
  const was = COPIES.map((c) => snapshot(p[c].dbs)), pool = JSON.stringify(items({ POOL: p.feed.POOL }));
  const dry = await p.run("--url=https://example.com/bravo?a='1'"), id = (c, n) => p[c].ids[n][1];
  assert.deepEqual([dry.code, dry.writes], [0, []]);
  for (const c of COPIES) assert.ok(dry.lines.includes(`${c}: on Coverage, item ${id(c, 0)}, graded, graded, in the brief of 2026-01-02`), dry.lines.join("\n"));
  assert.match(dry.lines[0], /^pool item \d+, source edgar_1234, published .*: Bravo Tools zzcov reports sales$/);
  assert.equal(dry.lines.at(-1), "nothing was changed (--apply)");
  assert.deepEqual([COPIES.map((c) => snapshot(p[c].dbs)), JSON.stringify(items({ POOL: p.feed.POOL }))], [was, pool]);

  for (const poolId of [cov, aux]) assert.equal((await p.run(`--pool-id=${poolId}`, "--apply")).code, 0);
  for (const copy of COPIES) {
    const c = p[copy], db = c.dbs.DB;
    await twoTicks(c);
    const [x, y, reason, ...rest] = await places(c, ["zzcov", "zzaux", "taken_back", "zzstay", "zzkite"], c.ids);
    assert.deepEqual([x, y, reason], [[], [], []], copy);
    assert.ok(rest.every((on) => on.length > 5), "the others stay");
    assert.deepEqual([(await grade(c)).filter((t) => /zzcov|zzaux/.test(t)), db.rows("SELECT id FROM push_alerts WHERE status IN ('pending', 'partial') AND item_id = ?", c.ids[0][1])], [[], []]);
    const brief = JSON.parse(db.rows("SELECT contents FROM brief_days WHERE day = '2026-01-02'")[0].contents);
    assert.deepEqual([brief.leads_digests[0].items.map((r) => r.title), brief.counterparty.map((r) => r.title), brief.industry.items, brief.competitors.below.length], [["Else"], ["Else"], [], 1], "the other pipeline's row with this address stays");
    assert.deepEqual({ ...db.rows("SELECT state, close_reason, release_at FROM earnings_events")[0] }, { state: "closed", close_reason: "taken_back", release_at: null });
  }
  const again = await p.run(`--pool-id=${cov}`);
  assert.deepEqual([again.code, again.lines.filter((l) => /^a/.test(l))], [0, COPIES.map((c) => `${c}: gone from Coverage, item ${id(c, 0)}, graded`)]);
  assert.match(again.lines[0], /taken back before/);
});

test("before it was graded: the grader never gets it, a claim it is in is refused, a copy of its story comes out, and nobody gets it later", async () => {
  const p = await running(), key = keyOf(built.a00, "testco", "edgar"), wire = keyOf(built.a00, "testco", "rss"), c = p.a00, db = c.dbs.DB;
  const id = addRow(p.feed, key, { first_seen: ago(5 * MIN), title: "Bravo Tools zzwait reports sales" });
  const twins = [1, 2].map((n) => addRow(p.feed, wire, { first_seen: ago(4 * MIN), title: `Bravo Tools zztwin${"ab"[n - 1]} reports sales` }));
  await twoTicks(c); // a99 has not asked yet
  const wrong = rowOf(c, "items", "zzwait");
  db.exec(`UPDATE items SET state = 'skipped', skip_reason = 'story_dup', story_of = ${wrong.id}, claim_id = NULL WHERE title LIKE '%zztwin%'`);
  const claim = await c.call("/v1/queue/claim", "GRADER", { run_id: "r1", model: "made-up", limit: 50 });
  assert.ok(claim.items.some((i) => i.item_id === wrong.id));
  const r = await p.run(`--pool-id=${id}`, "--apply");
  assert.deepEqual([r.code, r.lines.includes("a99: never got it"), twins.length], [0, true, 2], r.lines.join("\n"));
  const g = await c.call("/v1/grades", "GRADER", { claim_id: claim.claim_id, run_id: "r1", model: "made-up", grades: [{ item_id: wrong.id, ticker: "TST", score: 90, read_source: true, confidence: 0.8, flags: ["reason:material"], why: "Late.", headline: "Late", tag: "News" }] });
  assert.deepEqual([g.accepted, g.rejected.length, rowOf(c, "items", "zzwait").skip_reason], [0, 1, "taken_back"]);
  const [a, b] = [rowOf(c, "items", "zztwina"), rowOf(c, "items", "zztwinb")];
  assert.deepEqual([a.state, a.skip_reason, b.skip_reason, b.story_of], ["pending", null, "story_dup", a.id]);
  const titles = await grade(c);
  assert.deepEqual([titles.filter((t) => t.includes("zzwait")), titles.filter((t) => t.includes("zztwina")).length], [[], 1]);
  await twoTicks(p.a99);
  assert.deepEqual([rowOf(p.a99, "items", "zzwait"), p.a99.dbs.NEWS.rows("SELECT id FROM items WHERE pool_id = ?", id), rowOf(p.a99, "items", "zztwina").state], [{}, [], "pending"]);
});

test("a rule put right after a misfiled mail, then take-back: gone from the wrong copy, and there in the right one", async () => {
  const p = await running(), mail = mailEnv({ POOL: tap(p.feed.POOL) }), now = Date.now(), key = { a00: sourceKey(LIST.a00), a99: sourceKey(LIST.a99) };
  const rule = (copy) => { mail.MAIL_RULES = rulesText({ routes: [{ source_key: key[copy] }] }); };
  rule("a00");
  const m = await arrive(mail, { head: { Subject: "Bravo Tools zzmail reports sales", Date: new Date(now - 20 * MIN).toUTCString() }, body: "Bravo Tools sold more. https://www.example.org/bravo" }, { now: now - 15 * MIN });
  assert.equal(m.state, "filed");
  for (const c of COPIES) await twoTicks(p[c]);
  await grade(p.a00);
  const ids = [["aux", rowOf(p.a00, "aux_items", "zzmail").id]];
  assert.ok((await places(p.a00, ["zzmail"], ids))[0].length > 5);
  // The rule is put right, and the mail judged again.
  rule("a99");
  mail.DB.exec(`UPDATE mails SET next_at = '${iso(now - 12 * MIN)}'`);
  await runTick(mail, now - 11 * MIN);
  const [wrong, right] = items(mail).filter((r) => r.title.includes("zzmail"));
  assert.deepEqual([wrong.source_key, right.source_key, right.url], [key.a00, key.a99, wrong.url]);
  const both = await p.run(`--url=${wrong.url}`, "--apply").catch((e) => e);
  assert.match(both.message, /under several sources: name the wrong one with --pool-id/);
  assert.equal((await p.run(`--pool-id=${wrong.id}`, "--apply")).code, 0);
  for (const c of COPIES) await twoTicks(p[c]);
  assert.deepEqual([...await places(p.a00, ["zzmail"], ids), rowOf(p.a00, "aux_items", "zzmail").skip_reason], [[], "taken_back"]);
  assert.equal(rowOf(p.a99, "aux_items", "zzmail").state, "pending");
  assert.ok((await grade(p.a99)).some((t) => t.includes("zzmail")));
  assert.ok((await places(p.a99, ["zzmail"], [["aux", rowOf(p.a99, "aux_items", "zzmail").id]]))[0].length > 5);
  assert.deepEqual((await pushesOf(p, p.a99)).filter((x) => x.to !== "a99"), []);
  // The mail filed under the wrong key once more: the row in the pool is known, and stays where it is.
  rule("a00");
  mail.DB.exec(`UPDATE mails SET next_at = '${iso(now - 9 * MIN)}'`);
  await runTick(mail, now - 8 * MIN);
  await twoTicks(p.a00);
  assert.deepEqual([items(mail).filter((r) => r.title.includes("zzmail")).length, ...await places(p.a00, ["zzmail"], ids)], [2, []]);
});

test("what it cannot finish or should not start is said", async () => {
  const p = await running(), id = addRow(p.feed, keyOf(built.a00, "testco", "edgar"), { first_seen: ago(5 * MIN), title: "Bravo Tools zzlate reports sales" }), c = p.a00;
  for (const [words, re] of [[[], /one of the two/], [["--pool-id=1", "--url=https://example.com/"], /one of the two/], [["--pool-id=x"], /must be a number/], [["--url=example.com"], /whole address/], [["--pool-id=999999"], /no such item/], [["--copy=a00", "--what=1"], /unknown argument/]])
    await assert.rejects(p.run(...words), re);
  await twoTicks(c);
  // In the copy's mirror, and not on its lists yet.
  c.dbs.DB.exec("UPDATE meta SET value = '0' WHERE key = 'aux_nm_cursor'");
  const early = await p.run(`--pool-id=${id}`, "--apply");
  assert.deepEqual([early.code, early.lines.at(-1)], [1, "a00 has it and has not sorted it yet: run this again in five minutes"]);
  await twoTicks(c);
  assert.equal((await p.run(`--pool-id=${id}`, "--apply")).code, 0);
  // A version from before.
  writeFileSync(join(built.a00.folder, "deploys.jsonl"), '{"tag":"older"}\n');
  const old = await p.run(`--pool-id=${id}`);
  assert.equal(old.code, 1);
  assert.match(old.lines.at(-2), /^a00 runs a version that does not know a taken-back item/);
});
