// scripts/copy/take-back.mjs: one misfiled item out of every copy that got it. Two copies that really run on one feed and one pool,
// asked on every page and route before and after. Made up; nothing reaches a network.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { dbNames, tagStart } from "../scripts/copy/common.mjs";
import { sourceKey } from "../scripts/copy/source-key.mjs";
import { main as lists } from "../scripts/copy/mail-lists.mjs";
import { main } from "../scripts/copy/take-back.mjs";
import { builtCopy, dropTemp, editJson, tempDir } from "./helpers/copies.js";
import { addRow, iso, tap } from "./helpers/feed.js";
import { COPIES, keyOf, look, makePair, pushesOf, settle, snapshot } from "./helpers/isolation.js";
import { PASS, arrive, items, mailDb, mailEnv, mails, runTick, setRule, wranglerOver } from "./helpers/mail.js";
import { pairCloud } from "./helpers/pair.js";

after(dropTemp);
const MIN = 60_000, ago = (ms) => iso(Date.now() - ms);
const listOf = (entity, name) => ({ name, entity, ticker: null, list: "aux", status: "public", lane: "aux_public", adapter: "mail", endpoint: `https://www.example.org/lists/${entity}`, config: {}, affects: [], role: null, terms: null, headline_only: true });
const LIST = { a00: listOf("alpha_widgets", "Alpha Widgets"), a99: listOf("bravo_tools", "Bravo Tools") };
// Each copy's companies with an e-mail list of their own, as the register of the last test has them. Both cover TST.
const site = (ticker) => `${ticker.toLowerCase()}.example.org`, page = (ticker) => `https://vendor.example.net/alerts?c=${ticker}`;
const own = (ticker, entity, name) => ({ name, entity, ticker, list: "covered", status: "public", lane: "covered_release", adapter: "mail", endpoint: page(ticker), config: {}, affects: [], role: null, terms: null, closed_site: site(ticker) });
const TST = own("TST", "testco", "Testco Holdings, Inc."), OWN = { a00: [TST, own("TSX", "samplex", "Samplex Systems, Inc.")], a99: [TST, own("TSO", "orchard_robotics", "Orchard Robotics Corp.")] };
const built = {}, parent = tempDir();
before(async () => {
  for (const copy of COPIES) {
    built[copy] = await builtCopy(copy, { parent, edit: (dir) => { editJson(join(dir, "sources.json"), (s) => { s.rows.push(LIST[copy], ...OWN[copy]); }); editJson(join(dir, "copy.json"), (c) => { c.never_open = OWN[copy].map((r) => site(r.ticker)); }); } });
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
    "aux/labels?run_id=r9", "aux/recent?entity=example_kites", "recent?ticker=TST&run_id=r9", "company?ticker=TSX", "left-out?sort=triage", "left-out?sort=triage&kind=aux", "earnings?days=30", "expansion/candidates?status=rejected"]) await get(`/v1/${p}`, { token: c.env.ADMIN_TOKEN });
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
    // A company that only the wrong items name, and one that an item which stays names too.
    const names = { zzcov: ["Delta Foundry", "Echo Mills"], zzaux: ["Delta Foundry", "Golf Kilns"], zzstay: ["Echo Mills"] };
    await grade(c, (x) => ({ relations: (names[word(x.title)] ?? []).map((name) => ({ type: "supplier", name, evidence: x.item_id, about: `Casts parts ${word(x.title)}about` })) }));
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
    for (const path of ["/v1/feed", "/v1/labels", "/v1/archive", "/v1/search?q=reports", "/p/archive", "/p/search?q=reports", "/v1/earnings?days=30", "/p/earnings", `/p/earnings?e=${c.event}`, "/p/brief", "/v1/expansion/candidates", ...(copy === "a00" ? ["/p/c/TSX"] : []), `/p/item?kind=coverage&id=${i.id}`]) assert.ok(x.includes(path), `${path}: ${x}`);
    for (const path of ["/v1/aux/feed", "/v1/aux/labels", "/v1/archive?pipeline=aux", "/v1/search?q=reports", "/v1/expansion/candidates", "/p/archive?pipeline=aux", `/p/item?kind=aux&id=${a.id}`]) assert.ok(y.includes(path), `${path}: ${y}`);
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
    assert.deepEqual(db.rows("SELECT name, json_array_length(seen) AS n, json_array_length(evidence) AS e, about FROM expansion_candidates ORDER BY name").map((r) => ({ ...r })), [{ name: "Echo Mills", n: 1, e: 1, about: null }]);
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
  const rule = (copy) => setRule(mail, { routes: [{ source_key: key[copy] }] });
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

test("from the register to both copies: entries that let other companies' mails in, put right, judged again, taken back", async () => {
  const p = await running(), now = Date.now(), mail = { DB: mailDb(), POOL: tap(p.feed.POOL) }, register = join(parent, "register.json"), key = Object.fromEntries([...OWN.a00, ...OWN.a99].map((r) => [r.ticker, sourceKey(r)]));
  const tell = (...words) => {
    const lines = [], run = wranglerOver({ "zenith-mail-db": mail.DB, "zenith-feed-db": p.feed.DB, "news-pool-db": p.feed.POOL });
    assert.equal(lists([`--register=${register}`, `--folder=${built.a00.folder}`, "--apply", ...words], { log: (l) => lines.push(l), run, now: () => now - 20 * MIN }), 0);
    assert.doesNotMatch(lines.join("\n"), /missing/);
  };
  const say = (...entries) => { writeFileSync(register, JSON.stringify({ entries })); tell(); };
  const company = (id, names, copies) => ({ id, kind: "company", names, signup_page: "https://vendor.example.net/", page: page(id), address: `k7${id.toLowerCase()}@mail.example.com`, website: site(id), link_hosts: [site(id)], fallback_url: `https://${site(id)}/news`,
    check: { domains: ["vendor.example.net"], sender: "alerts@vendor.example.net" }, copies });
  const desk = (match) => ({ id: "tst-desk", kind: "list", name: "Example Desk", signup_page: "https://www.example.org/lists", address: "k7desk@mail.example.com", from: ["lists.example.org"], link_hosts: [], fallback_url: "https://www.example.org/lists", copies: [],
    routes: [{ match, page: LIST.a00.endpoint, copies: ["a00"] }, { page: LIST.a99.endpoint, copies: ["a99"] }] });
  // Samplex's entry lets every Samplex in, and the desk's first route takes too much. Testco's rule has a name of Orchard: the script writes no such
  // rule, so it is one from before Orchard was covered.
  const tsx = company("TSX", ["Samplex Systems"], ["a00"]), tst = company("TST", ["Testco Holdings"], ["a00", "a99"]), tso = company("TSO", ["Orchard Robotics"], ["a99"]);
  const first = [{ ...tsx, names: ["Samplex Systems", "Samplex"] }, { ...tso, check: undefined }, desk("planned")], wide = { ...tst, names: ["Testco Holdings", "Orchard"] };
  assert.throws(() => say(...first, wide), /"Orchard Robotics Corp\." \(a99\) begins with "Orchard" of TST/);
  say(...first, tst);
  mail.DB.exec(`UPDATE rules SET rule = json_insert(rule, '$.names[#]', 'Orchard') WHERE address = '${tst.address}'`);
  const release = (Subject, to, minutes) => arrive(mail, { auth: PASS.replaceAll("lists.example.org", "vendor.example.net"), head: { From: "News <alerts@vendor.example.net>", "List-Id": null, Subject, Date: new Date(now - 20 * MIN).toUTCString() }, body: `${Subject}. More soon.` }, { to: to.address, now: now - minutes * MIN });
  const barn = "Orchard Robotics opens zzbarn and reports sales";
  const came = [await release("Samplex Tools opens zzmill and reports sales", tsx, 15), await release(barn, tst, 15), await release("Testco Holdings opens zzport and reports sales", tst, 15),
    await arrive(mail, { head: { Subject: "Unplanned stop zzstop reports", Date: new Date(now - 20 * MIN).toUTCString() } }, { to: "k7desk@mail.example.com", now: now - 15 * MIN })];
  assert.deepEqual(came.map((m) => [m.state, m.source_key]), [["filed", key.TSX], ["filed", key.TST], ["filed", key.TST], ["filed", sourceKey(LIST.a00)]]);
  const WORDS = ["zzmill", "zzbarn", "zzstop", "zzport"], on = async (c, ids = []) => (await places(c, WORDS, ids)).map((x) => x.length > 0);
  for (const c of COPIES) { await twoTicks(p[c]); await grade(p[c]); }
  assert.deepEqual([await on(p.a00), await on(p.a99)], [[true, true, true, true], [false, true, false, true]], "the wrong ones are there");

  // Orchard gets its check: not before Testco's entry is right. What was filed is judged again when it is told to, and Orchard's own copy comes in.
  const wrong = ["zzmill", "zzbarn", "zzstop"].map((w) => items(mail).find((r) => r.title.includes(w)));
  assert.throws(() => say(tsx, wide, tso, desk("^planned")), /"Orchard Robotics" of TSO .* begins with "Orchard" of TST/);
  say(tsx, tst, tso, desk("^planned"));
  await runTick(mail, now - 12 * MIN);
  assert.deepEqual(mails(mail).map((m) => m.state), Array(4).fill("filed"), "a filed mail is not judged again by itself");
  for (const w of wrong) tell(`--again=${w.url}`);
  await runTick(mail, now - 11 * MIN);
  assert.deepEqual(mails(mail).map((m) => [m.state, m.reason, m.source_key]), [["kept", "company_name", null], ["kept", "company_name", null], ["filed", null, key.TST], ["filed", null, sourceKey(LIST.a99)]]);
  assert.deepEqual(await release(barn, tso, 10).then((m) => [m.state, m.source_key]), ["filed", key.TSO]);
  for (const c of COPIES) await twoTicks(p[c]);
  assert.deepEqual(p.a99.dbs.DB.rows("SELECT ticker, state FROM items WHERE title LIKE '%zzbarn%' ORDER BY id").map((r) => ({ ...r })), [{ ticker: "TST", state: "graded" }, { ticker: "TSO", state: "pending" }], "a copy of both companies has the wrong one and the right one");

  for (const w of wrong) assert.equal((await p.run(`--pool-id=${w.id}`, "--apply")).code, 0);
  for (const c of COPIES) await twoTicks(p[c]);
  const ids = (c, t, w) => c.dbs.DB.rows(`SELECT id FROM ${t === "aux" ? "aux_items" : "items"} WHERE title LIKE '%${w}%'`).map((r) => [t, r.id]);
  const all = [...ids(p.a00, "coverage", "zzmill"), ...ids(p.a00, "coverage", "zzbarn"), ...ids(p.a00, "aux", "zzstop")];
  assert.equal(all.length, 3);
  assert.deepEqual(await on(p.a00, all), [false, false, false, true], "gone from the copy that should have none of them");
  assert.deepEqual((await grade(p.a99)).filter((t) => /zz/.test(t)).sort(), [barn, "Unplanned stop zzstop reports"], "and the right ones are graded where they belong");
  assert.deepEqual(p.a99.dbs.DB.rows("SELECT ticker, state, skip_reason FROM items WHERE title LIKE '%zzbarn%' ORDER BY id").map((r) => ({ ...r })), [{ ticker: "TST", state: "skipped", skip_reason: "taken_back" }, { ticker: "TSO", state: "graded", skip_reason: null }]);
  assert.deepEqual(await on(p.a99), [false, true, true, true]);
  for (const w of wrong) assert.deepEqual((await p.run(`--pool-id=${w.id}`)).lines.filter((l) => /^a\d\d: (?!gone from|never got it)/.test(l)), []);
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
