// The line under a card's headline on every page and answer that shows one (current-lines.js): off and write change no
// byte and run no read of card_lines; on shows a current line in place of the grade's why, and never both. Made-up rows
// only; the ticker is picked from covered.json at run time.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { hookJsonImports } from "./helpers/worker-env.js";
import { world, web, page, send } from "./helpers/ask.js";
import { sessionEnv, sessionCookie, spyDb, stripNonce, TOKENS } from "./helpers/portal.js";

hookJsonImports();
const { default: worker, feedHandlers } = await import("../worker/src/index.js");
const C = await import("../worker/src/current-lines.js");
const { askView } = await import("../worker/src/portal-ask.js"), { askPage } = await import("../worker/src/ask.js");
const COVERED = JSON.parse(readFileSync(new URL("../worker/src/covered.json", import.meta.url), "utf8"));
// A ticker with a source of its own (the company page lists a row by its source), and another.
const [OWN, T] = Object.entries(COVERED.sources).map(([k, v]) => [k, typeof v === "string" ? v : v?.ticker]).find(([k, t]) => /^[A-Z]{3,5}$/.test(t) && !k.startsWith("edgar_"));
const T2 = COVERED.tickers.find((t) => t !== T);
const NOW = Date.parse("2026-03-18T16:00:00.000Z"), HOUR = 3_600_000;
const at = (ms) => new Date(NOW - ms).toISOString();
const LINE = (n) => `Synthetic line ${n}: the buyer <b>can</b> cancel.`, WHY = (n) => `Synthetic why ${n}.`;
const shown = (text) => text.replace(/</g, "&lt;").replace(/>/g, "&gt;");

// One card of each kind, each with a stored line; `next`: a line written under an older headline; `none`: no line at all.
function seed(env) {
  const db = env.DB.db, ids = {};
  const put = (table, row) => Number(db.prepare(`INSERT INTO ${table} (${Object.keys(row).join(", ")}) VALUES (${Object.keys(row).map(() => "?").join(", ")})`).run(...Object.values(row)).lastInsertRowid);
  let n = 0;
  const add = (name, { aux = false, line = true, headline, score = 82, role = null, ticker = T, reads = "[]", flags = "[]", rung = null, watch = null } = {}) => {
    n++;
    const base = { nm_rowid: 900_000 + n, source_key: aux ? "syn_c" : role ? "syn_a" : OWN, url: `https://example.com/c/${n}`, title: `Synthetic story ${n}`, published: at(3 * HOUR), nm_first_seen: at(HOUR + n * 60_000),
      ingested_at: at(HOUR), state: "graded", headline: `Synthetic headline ${name}.`, headline_tag: "News" };
    const id = put(aux ? "aux_items" : "items", aux ? { ...base, entity_key: "synthco", entity_name: "Synthco", status: "private" } : { ...base, ticker, role, nm_notified: 1 });
    const grade = { item_id: id, run_id: "run-1", score, band: score >= 90 ? "lead" : score >= 70 ? "digest" : "borderline", why: WHY(name), flags, read_source: 1, graded_at: at(HOUR) };
    const gid = put(aux ? "aux_grades" : "grades", aux ? { ...grade, entity: "Synthco", reads_through: reads } : { ...grade, ticker, rubric_version: "r-test", model: "m", rung });
    db.prepare(`UPDATE ${aux ? "aux_items" : "items"} SET grade_id = ? WHERE id = ?`).run(gid, id);
    if (line) put("card_lines", { kind: aux ? "aux" : "coverage", item_id: id, ticker: aux ? "" : ticker, headline: headline ?? base.headline, state: "line", line: LINE(name), watch, source: "text", claim_id: "c", claimed_until: at(0), written_at: at(0) });
    ids[name] = id;
  };
  add("lead", { score: 93, watch: "hearing on April 2, 2026" });
  add("near", { score: 62 });
  add("next", { headline: "An older headline." });
  add("none", { line: false });
  add("rival", { role: "rival", flags: '["industry:1"]' });
  add("aux", { aux: true, reads: JSON.stringify([{ ticker: T, direction: "+" }]) });
  add("auxnear", { aux: true, score: 61, reads: JSON.stringify([{ ticker: T, direction: "-" }]) });
  add("auxnext", { aux: true, headline: "An older headline." });
  const row = (name, aux) => ({ item_id: ids[name], ticker: T, title: `Synthetic title ${name}`, url: "https://example.com/b", source_key: "syn_a", score: 82, band: "digest", why: WHY(name), graded_at: at(HOUR), ...(aux ? { pipeline: "aux", entity_name: "Synthco", direction: "+" } : {}) });
  put("brief_days", { universe_id: "u1", day: "2026-03-18", kind: "brief_am", status: "ok", attempts: 1, window_from: at(24 * HOUR), window_to: at(0), built_at: at(0), counts: "{}",
    contents: JSON.stringify({ from: at(24 * HOUR), leads_digests: [{ ticker: T, items: [row("lead"), row("none")] }], counterparty: [], waiting: { count: 0, items: [] }, catalysts: [], council_outcomes: [], health: {},
      competitors: { count: 1, by_ticker: [{ ticker: T, items: [row("aux", true)] }], below: [] }, industry: { count: 0, items: [], below: [row("auxnear", true)] } }) });
  return ids;
}
const PAGES = ["/p/coverage", "/p/coverage?mode=latest", "/p/aux", "/p/aux?mode=latest", "/p/today", "/p/search?q=synthetic", `/p/c/${T}`, "/p/competitors", "/p/industry", "/p/rare", "/p/brief", "/p/archive"];
const API = ["/v1/feed?min_score=60&limit=40", "/v1/feed?order=newest&fold=latest&wide=split&limit=40", "/v1/aux/feed?min_score=60&limit=40", "/v1/near-miss", "/v1/near-miss?kind=aux", "/v1/search?q=synthetic", `/v1/company?ticker=${T}`,
  "/v1/brief?since=2026-03-17T00:00:00Z", "/v1/brief?since=2026-03-17T00:00:00Z&sections=full"];

async function get(env, path) {
  const headers = path.startsWith("/p/") ? { cookie: await sessionCookie(env, NOW) } : { authorization: `Bearer ${path.startsWith("/m") || path.startsWith("/v1/feed") ? TOKENS.APP_TOKEN : TOKENS.ADMIN_TOKEN}` };
  const r = await worker.fetch(new Request(`https://zenith.example.com${path}`, { headers }), env, { waitUntil() {} });
  assert.equal(r.status, 200, path);
  return stripNonce(await r.text(), r.headers);
}
const frozen = (name, fn) => test(name, async () => {
  mock.timers.enable({ apis: ["Date"], now: NOW });
  try { await fn(); } finally { mock.timers.reset(); }
});
const newEnv = (over = {}) => { const env = sessionEnv(over); return { env, ids: seed(env) }; };

frozen("off and write: every page and answer keeps its bytes, and no statement names card_lines", async () => {
  const { env, ids } = newEnv();
  const paths = [...PAGES, ...API, "/m?days=5", `/p/item?kind=coverage&id=${ids.lead}`, `/p/item?kind=aux&id=${ids.aux}`];
  const spy = spyDb(env.DB), was = {};
  // What a database without the table answers: the pages before the lines pass.
  const bare = newEnv().env;
  bare.DB.db.exec("DROP TABLE card_lines");
  for (const p of paths) was[p] = await get(bare, p);
  for (const over of [{}, { CARD_LINES: "off", CARD_WATCH: "on" }, { CARD_LINES: "write", CARD_WATCH: "on" }]) {
    for (const p of paths) assert.equal(await get({ ...env, ...over, DB: spy }, p), was[p], `${JSON.stringify(over)} ${p}`);
  }
  assert.ok(spy.seen.length > 50);
  assert.deepEqual(spy.seen.filter((s) => /card_lines/.test(s)), []);
  for (const p of paths) assert.doesNotMatch(was[p], /Synthetic line|card_line|card_watch/, p);
  assert.match(was["/p/coverage"], /Synthetic why lead\./);
});

frozen("on: a card with a current line shows it in place of why, escaped, and every other card keeps its why", async () => {
  const { env } = newEnv({ CARD_LINES: "on" });
  const expect = {
    "/p/coverage": ["lead", "near", "rival"], "/p/coverage?mode=latest": ["lead", "near", "rival"], "/p/aux": ["aux", "auxnear"], "/p/aux?mode=latest": ["aux", "auxnear"], "/p/today": ["lead", "near", "rival"],
    "/p/search?q=synthetic": ["lead", "near", "rival", "aux", "auxnear"], [`/p/c/${T}`]: ["lead"], "/p/competitors": ["aux", "auxnear"], "/p/industry": ["rival"], "/p/brief": ["lead", "aux", "auxnear"], "/m?days=5": ["lead", "near", "rival"],
  };
  for (const [p, names] of Object.entries(expect)) {
    const t = await get(env, p);
    for (const n of names) {
      assert.ok(t.includes(`<p class="why">${shown(LINE(n))}</p>`), `${p}: the line of ${n}`);
      assert.ok(!t.includes(`<p class="why">${WHY(n)}</p>`), `${p}: never both for ${n}`);
    }
    // The line goes on from the graded headline, so that is the title above it, on every page.
    for (const n of names) assert.match(t.slice(0, t.indexOf(shown(LINE(n)))).split("<h3").pop(), new RegExp(`Synthetic headline ${n}\\.`), `${p}: the headline of ${n}`);
    for (const n of ["next", "none", "auxnext"]) assert.ok(!t.includes(`Synthetic line ${n}`), `${p}: ${n} has no current line`);
    assert.doesNotMatch(t, /hearing on April 2/, `${p}: the next step has its own switch`);
  }
  const cov = await get(env, "/p/coverage");
  for (const n of ["next", "none"]) assert.ok(cov.includes(`<p class="why">${WHY(n)}</p>`), `${n} keeps why`);
  assert.ok((await get(env, "/p/aux")).includes(`<p class="why">${WHY("auxnext")}</p>`));
  // A card without a line keeps the title the page draws today.
  const today = await get(env, "/p/today");
  for (const n of ["next", "none"]) assert.ok(!today.includes(`Synthetic headline ${n}.`) && today.includes(WHY(n)), n);
});

frozen("the item page and the archive stay the grade's record: why, with the switch on too", async () => {
  const { env, ids } = newEnv();
  for (const p of [`/p/item?kind=coverage&id=${ids.lead}`, `/p/item?kind=aux&id=${ids.aux}`, "/p/archive"]) assert.equal(await get({ ...env, CARD_LINES: "on", CARD_WATCH: "on" }, p), await get(env, p), p);
});

frozen("on: the API rows carry card_line beside an unchanged why, and card_watch only with CARD_WATCH=on", async () => {
  const { env } = newEnv();
  const strip = (v) => JSON.parse(JSON.stringify(v), (k, x) => (["card_line", "card_watch", "card_headline"].includes(k) ? undefined : x));
  const rowsOf = (v) => (v && typeof v === "object" ? [...(v.card_line ? [v] : []), ...Object.values(v).flatMap(rowsOf)] : []);
  for (const p of API) {
    const off = JSON.parse(await get(env, p)), on = JSON.parse(await get({ ...env, CARD_LINES: "on" }, p)), both = JSON.parse(await get({ ...env, CARD_LINES: "on", CARD_WATCH: "on" }, p));
    assert.deepEqual(strip(on), off, `${p}: only card_line is new`);
    assert.deepEqual(strip(both), off, p);
    const rows = rowsOf(on);
    assert.ok(rows.length, `${p} has a line`);
    for (const r of rows) { assert.equal(r.why.replace("why", "line").replace(".", ""), r.card_line.split(":")[0], `${p}: the line of its own card`); assert.ok(!("card_watch" in r)); }
    const watch = rowsOf(both).filter((r) => r.card_watch);
    assert.deepEqual([...new Set(watch.map((r) => r.card_watch))], rows.some((r) => r.why === WHY("lead")) ? ["hearing on April 2, 2026"] : [], p);
  }
});

frozen("CARD_WATCH=on: the dated line is its own bold line under the card's, and shows nowhere without a line", async () => {
  const { env } = newEnv({ CARD_LINES: "on", CARD_WATCH: "on" });
  for (const p of ["/p/coverage", "/p/today", "/p/search?q=synthetic", `/p/c/${T}`, "/p/brief", "/m?days=5"]) {
    const t = await get(env, p);
    assert.ok(t.includes(`<p class="why">${shown(LINE("lead"))}</p><p class="why"><b>hearing on April 2, 2026</b></p>`), p);
    assert.equal(t.split("hearing on April 2, 2026").length - 1, t.split(shown(LINE("lead"))).length - 1, `${p}: once a card`);
    assert.doesNotMatch(t, /Watch:/, `${p}: no label before it`);
  }
});

frozen("in the newer look (LOOK=on) too: off and write keep every byte; on draws the line in the place of why and the bold dated line under it", async () => {
  const { env } = newEnv({ LOOK: "on" }), bare = newEnv({ LOOK: "on" }).env;
  bare.DB.db.exec("DROP TABLE card_lines");
  // The look sets figures in bold and may shorten a line by its space; the words are the same.
  const words = (t) => t.replace(/<b class="fig">|<\/b>/g, ""), DATED = '<p class="wt">hearing on April 2, 2026</p>';
  for (const p of PAGES) {
    const was = await get(bare, p);
    for (const over of [{}, { CARD_LINES: "write", CARD_WATCH: "on" }]) assert.equal(await get({ ...env, ...over }, p), was, `${JSON.stringify(over)} ${p}`);
    assert.doesNotMatch(was, /Synthetic line|class="wt"/, p);
  }
  for (const p of ["/p/coverage", "/p/today", "/p/search?q=synthetic", `/p/c/${T}`, "/p/brief"]) {
    const one = words(await get({ ...env, CARD_LINES: "on" }, p)), both = words(await get({ ...env, CARD_LINES: "on", CARD_WATCH: "on" }, p)), lead = `<p class="why">${shown(LINE("lead"))}</p>`;
    assert.ok(one.includes(lead) && !one.includes(`<p class="why">${WHY("lead")}</p>`), `${p}: the line, never both`);
    assert.doesNotMatch(one, /class="wt"/, `${p}: the dated line has its own switch`);
    assert.ok(both.includes(DATED), `${p}: the dated line`);
    assert.equal(both.split(DATED).length, both.split(lead).length, `${p}: once a card`);
    const card = both.slice(both.indexOf(lead)); // under the line, over the foot of the same card
    assert.ok(card.indexOf(DATED) > 0 && card.indexOf(DATED) < card.indexOf('class="foot"'), p);
    assert.match(both.slice(0, both.indexOf(lead)).split("<h3").pop(), /Synthetic headline lead\./, `${p}: under its headline`);
  }
  assert.ok(words(await get({ ...env, CARD_LINES: "on" }, "/p/coverage")).includes(`<p class="why">${WHY("none")}</p>`), "a card without a line keeps why");
});

frozen("a phone alert's read of the feed asks for no line", async () => {
  const { env, ids } = newEnv({ CARD_LINES: "on" });
  const spy = spyDb(env.DB);
  const feeds = feedHandlers({ ...env, DB: spy });
  for (const [k, id] of [["coverage", ids.lead], ["aux", ids.aux]]) assert.equal((await (await feeds[k]("min_score=60", { onlyIds: [id] })).json()).items.length, 1);
  assert.deepEqual(spy.seen.filter((s) => /card_lines/.test(s)), []);
});

frozen("addLines: a card under another ticker, a refused line, a row that is no card and a failed read change nothing", async () => {
  const { env, ids } = newEnv({ CARD_LINES: "on" });
  const rows = [{ item_id: ids.lead, ticker: T, grade_ticker: T2 }, { id: ids.lead, ticker: T }, { item_id: null }, null, { item_id: ids.near, ticker: T }];
  env.DB.db.prepare("UPDATE card_lines SET state = 'refused', line = NULL, source = NULL WHERE item_id = ? AND kind = 'coverage'").run(ids.near);
  assert.equal(await C.addLines(env, rows, "coverage"), rows);
  assert.deepEqual(rows, [{ item_id: ids.lead, ticker: T, grade_ticker: T2 }, { id: ids.lead, ticker: T, card_line: LINE("lead"), card_headline: "Synthetic headline lead." }, { item_id: null }, null, { item_id: ids.near, ticker: T }]);
  // A headline that goes away or changes takes its line with it.
  for (const h of [null, "A new headline."]) {
    env.DB.db.prepare("UPDATE items SET headline = ? WHERE id = ?").run(h, ids.lead);
    assert.deepEqual(await C.addLines(env, [{ id: ids.lead, ticker: T }], "coverage"), [{ id: ids.lead, ticker: T }]);
  }
  const warn = mock.method(console, "warn", () => {});
  try {
    env.DB.db.exec("DROP TABLE card_lines");
    assert.ok((await get(env, "/p/coverage")).includes(WHY("lead")), "without the table every card keeps its why");
    assert.ok(warn.mock.callCount() > 0);
  } finally { warn.mock.restore(); }
});

test("the Ask page's card shows its line too", async () => {
  const w = world(), link = "https://paper.example.com/made-up-port";
  const { request: { id } } = await send(w.env, { kind: "miss", send_id: "form-line", input: link, why: "Ports" }, { net: web({ [link]: page({ og: "A made-up port orders forty cranes", body: `<p>${"The made-up port ordered synthetic cranes for next year. ".repeat(8)}</p>` }) }) });
  const [r] = w.rows("SELECT id, pipeline, item_id FROM ask_requests WHERE id = ?", id);
  const db = w.env.DB.db, aux = r.pipeline === "aux", table = aux ? "aux_items" : "items", [it] = w.rows(`SELECT * FROM ${table} WHERE id = ?`, r.item_id);
  const gid = aux ? db.prepare("INSERT INTO aux_grades (item_id, run_id, entity, score, band, why, reads_through, flags, read_source, graded_at) VALUES (?, 'r', ?, 75, 'digest', ?, '[]', '[]', 1, ?)").run(it.id, it.entity_name, WHY("ask"), at(0)).lastInsertRowid
    : db.prepare("INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, flags, read_source, graded_at) VALUES (?, ?, 'r', 'r', 'm', 75, 'digest', ?, '[]', 1, ?)").run(it.id, it.ticker, WHY("ask"), at(0)).lastInsertRowid;
  db.prepare(`UPDATE ${table} SET state = 'graded', grade_id = ?, headline = 'A headline.' WHERE id = ?`).run(gid, it.id);
  db.prepare("INSERT INTO card_lines (kind, item_id, ticker, headline, state, line, source, claim_id, claimed_until, written_at) VALUES (?, ?, ?, 'A headline.', 'line', ?, 'text', 'c', ?, ?)").run(r.pipeline, it.id, aux ? "" : it.ticker, LINE("ask"), at(0), at(0));
  const draw = async (over) => { const env = { ...w.env, ...over }; return String((await askView({ env, auth: { ok: true }, now: NOW, url: new URL(`https://zenith.example.com/p/ask?r=${r.id}`), tickers: [], ask: { page: (o) => askPage(env, o) } })).body); };
  assert.ok((await draw({ CARD_LINES: "write" })).includes(`<p class="why">${WHY("ask")}</p>`));
  const on = await draw({ CARD_LINES: "on" });
  assert.ok(on.includes(`<p class="why">${shown(LINE("ask"))}</p>`) && !on.includes(`<p class="why">${WHY("ask")}</p>`));
});

test("the read finds each card by primary key", () => {
  const got = sessionEnv().DB.db.prepare(`EXPLAIN QUERY PLAN ${C.CURRENT_SQL}`).all("[]").map((r) => r.detail);
  assert.ok(got.some((l) => /^SEARCH l USING INDEX sqlite_autoindex_card_lines_1 \(kind=\? AND item_id=\? AND ticker=\?\)/.test(l)), got.join("\n"));
  for (const l of got) assert.doesNotMatch(l, /^SCAN (?!j\b)/, l);
});
