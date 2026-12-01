// Check results on the item record and its page (CHECKS_PAGE; item-record.js readChecks, portal-item-checks.js).
// IP-1: off (unset, "off" or any value but "on"): /v1/item and /p/item answer the same bytes, no `checks` key and no
// statement on grade_checks or meta. IP-2: on, after the shadow: the item's own checks, newest first, at most 10 and
// `more`, this universe only, quotes clipped and escaped; the two shadow starts read once per 10 minutes. IP-3: a failed
// read gives `unavailable` and leaves the rest of the record identical. IP-4: never on a card. IP-5: the page block's
// text. IP-6: the 14-day guard reads the grade's own pipeline's starts: the auto lines and the fact verdicts each wait
// for their own 14 days. Synthetic rows only (TST, example.com, syn_* sources); every database enforces D1's limits.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { D1 } from "./helpers/d1.js";
import { loadWorkerModule, TOKENS, spyDb, sessionCookie, ORIGIN, UA } from "./helpers/portal.js";

const SRC = new URL("../worker/src/", import.meta.url);
const { worker, imp } = await loadWorkerModule();
const IR = await imp("item-record.js");
const P = await imp("portal-item-checks.js");
const portalMod = await imp("portal.js");
const { fmtEt } = await imp("et.js");
const { MUTED_SQL } = await imp("tuning.js");
const TICKERS = ["TST", "TS2"];
const DAY = 86_400_000;
const NOW = Date.now();
const ago = (ms) => new Date(NOW - ms).toISOString();
const when = (iso) => fmtEt(Date.parse(iso));

// --- Synthetic rows -------------------------------------------------------------------------------------
let nm = 91_000;
function item(db, o = {}) {
  const r = { ticker: "TST", universe: "u1", nm_rowid: ++nm, ...o };
  return Number(db.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified, ingested_at,
      state, attempts, universe_id) VALUES (?, 'syn_src_ip', ?, ?, 'Synthetic check item', ?, NULL, ?, 1, ?, 'pending', 1, ?)`)
    .run(r.nm_rowid, r.ticker, `https://example.com/syn/ip/${r.nm_rowid}`, ago(DAY), ago(DAY), ago(DAY), r.universe).lastInsertRowid);
}
function grade(db, itemId, o = {}) {
  const g = { universe: "u1", at: ago(2 * DAY), run: `syn_run_ip_${++nm}`, ...o };
  const id = Number(db.db.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, event_type, why, confidence, read_source,
      flags, thesis_drivers, graded_at, universe_id) VALUES (?, 'TST', ?, 'r-syn', 'syn-model', 72, 'digest', 'contract',
      'Synthetic why with orders of $1.4 million', 0.7, 1, '["reason:material"]', '[]', ?, ?)`).run(itemId, g.run, g.at, g.universe).lastInsertRowid);
  if (g.universe === "u1") db.db.prepare("UPDATE items SET state = 'graded', grade_id = ? WHERE id = ?").run(id, itemId);
  return id;
}
function auxItem(db, o = {}) {
  const r = { universe: "u1", nm_rowid: ++nm, ...o };
  return Number(db.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, published, category, nm_first_seen,
      ingested_at, state, attempts, coverage_subject, universe_id) VALUES (?, 'syn_aux_src_ip', 'synthwing', 'Synthwing', 'private', ?, 'Synthetic aux check item',
      ?, NULL, ?, ?, 'pending', 1, 0, ?)`).run(r.nm_rowid, `https://example.com/syn/ip-aux/${r.nm_rowid}`, ago(DAY), ago(DAY), ago(DAY), r.universe).lastInsertRowid);
}
function auxGrade(db, itemId) {
  const id = Number(db.db.prepare(`INSERT INTO aux_grades (item_id, run_id, entity, covered_ticker, score, band, event_type, why, reads_through, flags,
      confidence, read_source, dup_of, rubric_version, model, graded_at, universe_id) VALUES (?, 'syn_aux_run_ip', 'Synthwing', NULL, 64, 'borderline', 'contract',
      'Synthetic aux why, up 12%', '[]', '["reason:material"]', 0.6, 1, NULL, 'a-syn', 'syn-model', ?, 'u1')`).run(itemId, ago(2 * DAY)).lastInsertRowid);
  db.db.prepare("UPDATE aux_items SET state = 'graded', grade_id = ? WHERE id = ?").run(id, itemId);
  return id;
}
const MARKUP_QUOTE = "orders of $1.4 million <b>syn</b> & more";
const LONG_QUOTE = `Synthetic long quote ${"word ".repeat(60)}`;
const DETAIL = {
  v: 1,
  facts: [
    { n: 0, origin: "grader", kind: "usd", value: 1400000, quote: MARKUP_QUOTE, src: "excerpt", verdict: "verified", found_in: "excerpt", trust: "worker", at: [0, 10], seen: 1 },
    { n: 1, origin: "grader", kind: "pct", value: 12, quote: LONG_QUOTE, src: "excerpt", verdict: "not_found" },
    { n: 0, origin: "auto", kind: "usd", value: 1400000, verdict: "verified" },
    { n: 0, origin: "relation", kind: "party", value: "Synthco Partner", verdict: "verified_unseen" },
  ],
  figures: [{ as_written: "$1.4 million", kind: "usd", value: 1400000, covered_by: 0, auto: 1 }],
  entity: { verdict: "named", where: "shown" },
  rules: [{ id: "syn-rule-a", origin: "cited", known: 1 }, { id: "syn-rule-b", origin: "cited", known: 0 }],
};
// One grade_checks row (the 0042 columns), every value synthetic.
function check(db, o = {}) {
  const c = { universe: "u1", pipeline: "coverage", grade_id: 0, item_id: 0, at: ago(DAY), mode: "shadow", figures: 4, figures_ok: 3, figures_auto: 2,
    facts: 2, facts_ok: 1, facts_bad: 1, facts_grader: 0, entity: "named", rules: 2, rules_unknown: 1, flags: ["figure_unquoted:1", "quote_not_found:1"],
    detail: DETAIL, ...o };
  db.db.prepare(`INSERT INTO grade_checks (universe_id, pipeline, grade_id, item_id, subject, run_id, v, mode, at, score, raw, sent_facts, served_text,
      texts, text_chars, figures, figures_ok, figures_auto, figures_seen, facts, facts_ok, facts_bad, facts_grader, facts_offpage, facts_seen, facts_none,
      entity, mag_set, rules, rules_unknown, flags_json, detail_json)
    VALUES (?, ?, ?, ?, 'TST', 'syn_run_ip', 1, ?, ?, 72, 'matched', 1, 1, 1, 100, ?, ?, ?, 0, ?, ?, ?, ?, 0, 0, 0, ?, 0, ?, ?, ?, ?)`)
    .run(c.universe, c.pipeline, c.grade_id, c.item_id, c.mode, c.at, c.figures, c.figures_ok, c.figures_auto, c.facts, c.facts_ok, c.facts_bad, c.facts_grader,
      c.entity, c.rules, c.rules_unknown, JSON.stringify(c.flags), JSON.stringify(c.detail));
}
// The pipeline's auto-check start (a check row of some other item) and its fact shadow start (meta), each `days` old.
function starts(db, pipeline, { auto, facts } = {}) {
  if (auto !== undefined) check(db, { pipeline, grade_id: 900_000 + ++nm, item_id: 900_000 + nm, at: ago(auto * DAY) });
  if (facts !== undefined) db.db.prepare("INSERT INTO meta (key, value) VALUES (?, ?)").run(`grounding_shadow_since_${pipeline}`, ago(facts * DAY));
}

const record = (db, kind, id, o = {}) => IR.loadItemRecord(db, { kind, id, tickers: TICKERS, muted: MUTED_SQL, universe: "u1", ...o });
async function route(env, kind, id) {
  const r = await worker.fetch(new Request(`${ORIGIN}/v1/item?kind=${kind}&id=${id}`, { headers: { authorization: `Bearer ${TOKENS.APP_TOKEN}` } }), env, { waitUntil() {} });
  assert.equal(r.status, 200);
  return r.text();
}
async function page(env, kind, id) {
  const cookie = await sessionCookie(env, NOW);
  const req = new Request(`${ORIGIN}/p/item?kind=${kind}&id=${id}`, { headers: { cookie, "user-agent": UA.desktop } });
  const res = await portalMod.portal(req, env, new URL(req.url), { tickers: TICKERS, muted: MUTED_SQL, feedback: () => null, now: () => NOW });
  assert.equal(res.status, 200);
  return /<main>(.*)<\/main>/s.exec(await res.text())?.[1] ?? "";
}
const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const CHECK_READS = /\bFROM (grade_checks|meta)\b/;

// A coverage item with two graded checks, both shadow starts old.
function shown(db) {
  starts(db, "coverage", { auto: 15, facts: 15 });
  const id = item(db);
  const g1 = grade(db, id, { at: ago(3 * DAY) });
  const g2 = grade(db, id);
  check(db, { grade_id: g1, item_id: id, at: ago(3 * DAY) });
  check(db, { grade_id: g2, item_id: id, figures: 0, figures_ok: 0, figures_auto: 0, entity: "absent", rules: 0, rules_unknown: 0, flags: [], detail: { v: 1, facts: [], rules: [] } });
  return { id, g1, g2 };
}

// --- IP-1 -------------------------------------------------------------------------------------------------
test("IP-1: off: unset, off and any value but on give the same /v1/item and /p/item bytes, no checks key and no statement on grade_checks or meta", async () => {
  const db = new D1();
  const f = shown(db);
  const spy = spyDb(db);
  const base = await route({ DB: spy, ...TOKENS }, "coverage", f.id);
  assert.ok(!spy.seen.some((s) => CHECK_READS.test(s)), "no check statement");
  assert.deepEqual(Object.keys(JSON.parse(base)), ["kind", "item_id", "universe_id", "item", "now", "grades", "labels", "fullwhys", "history", "hidden_by",
    "twin", "truncated", "stamps", "documents", "cuts"], "the record's keys as before the part existed");
  const basePage = await page({ DB: db, ...TOKENS }, "coverage", f.id);
  assert.ok(!basePage.includes(P.CHECKS_TITLE) && !basePage.includes("Checks"), "no checks text on the page");
  for (const v of ["off", "OFF", " off ", "yes", "1", "true", "onn", ""]) {
    const s = spyDb(db);
    assert.equal(await route({ DB: s, ...TOKENS, CHECKS_PAGE: v }, "coverage", f.id), base, JSON.stringify(v));
    assert.equal(await page({ DB: s, ...TOKENS, CHECKS_PAGE: v }, "coverage", f.id), basePage, JSON.stringify(v));
    assert.ok(!s.seen.some((x) => CHECK_READS.test(x)), JSON.stringify(v));
  }
  for (const v of ["on", " On ", "ON"]) assert.equal(IR.checksPageOn({ CHECKS_PAGE: v }), true, v);
  for (const v of [undefined, null, "off", "yes", 1]) assert.equal(IR.checksPageOn({ CHECKS_PAGE: v }), false, String(v));
  assert.equal(IR.checksPageOn(undefined), false);
  // Without the option the loader reads nothing for the part.
  const s2 = spyDb(db);
  assert.ok(!("checks" in await record(s2, "coverage", f.id)));
  assert.ok(!s2.seen.some((x) => CHECK_READS.test(x)));
});

// --- IP-2 -------------------------------------------------------------------------------------------------
test("IP-2: on, after the shadow: the item's own checks, newest first, at most 10 and more, this universe only; quotes clipped to 200 and escaped; plans; starts read once per 10 minutes", async () => {
  const db = new D1();
  const f = shown(db);
  // Another universe's check of the same item, and another item's check, are never listed.
  check(db, { universe: "u2", grade_id: 777_001, item_id: f.id });
  const other = item(db);
  check(db, { grade_id: grade(db, other), item_id: other });
  // A same-numbered aux check (another pipeline) is never listed on the coverage record.
  check(db, { pipeline: "aux", grade_id: 777_002, item_id: f.id });
  const rec = await record(db, "coverage", f.id, { checks: true });
  const k = rec.checks;
  assert.deepEqual([k.status, k.facts_shown, k.facts_from, k.more], ["ok", 1, null, false]);
  assert.deepEqual(k.rows.map((r) => r.grade_id), [f.g2, f.g1], "newest first, only this item's coverage checks of u1");
  const r1 = k.rows[1];
  assert.deepEqual(Object.keys(r1), ["grade_id", "pipeline", "v", "mode", "at", "score", "served_text", "figures", "figures_auto", "entity", "rules", "rules_cited",
    "rules_unknown", "raw", "sent_facts", "figures_ok", "facts", "facts_ok", "facts_bad", "facts_grader", "flags", "fact_checks"]);
  assert.deepEqual([r1.figures, r1.figures_ok, r1.figures_auto, r1.entity, r1.rules, r1.rules_cited, r1.rules_unknown], [4, 3, 2, "named", 2, 2, 1]);
  assert.deepEqual(r1.flags, ["figure_unquoted:1", "quote_not_found:1"]);
  assert.deepEqual(r1.fact_checks.map((x) => [x.origin, x.kind, x.verdict, x.found_in]),
    [["grader", "usd", "verified", "excerpt"], ["grader", "pct", "not_found", null], ["relation", "party", "verified_unseen", null]], "auto facts are the by-value count");
  assert.equal(r1.fact_checks[0].quote, MARKUP_QUOTE);
  assert.equal(r1.fact_checks[1].quote, [...LONG_QUOTE].slice(0, 200).join(""), "a quote is at most 200 characters");
  // The page escapes every quote.
  const env = { DB: db, ...TOKENS, CHECKS_PAGE: "on" };
  const m = await page(env, "coverage", f.id);
  assert.ok(m.includes(esc(MARKUP_QUOTE)) && !m.includes("<b>syn</b>"), "escaped");
  assert.ok(!m.includes(LONG_QUOTE.slice(0, 210)), "clipped");
  // The route answers the same part.
  assert.deepEqual(JSON.parse(await route(env, "coverage", f.id)).checks, JSON.parse(JSON.stringify(k)));
  // Eleven more checks: 10 rows and more.
  for (let n = 0; n < 11; n++) check(db, { grade_id: grade(db, f.id), item_id: f.id });
  const many = (await record(db, "coverage", f.id, { checks: true })).checks;
  assert.deepEqual([many.rows.length, many.more], [IR.CHECKS_MAX, true]);
  assert.ok(m.length && (await page(env, "coverage", f.id)).includes(P.CHECKS_MORE(10)));
  // Plans: the rows by grade_checks_item; the start first looks for one row of the pipeline on grade_checks_item and only
  // then walks grade_checks_at, so a pipeline with no check row yet reads one index entry, not the whole table; the meta
  // key by its primary key.
  const plan = (q) => db.db.prepare(`EXPLAIN QUERY PLAN ${q}`).all().map((r) => r.detail).join(" | ");
  assert.match(plan(IR.CHECKS_SQL), /grade_checks_item/);
  // Every plan row that reads grade_checks, in order and word for word: an index search for the EXISTS (a SCAN of
  // grade_checks_item, or any other access, fails), then the walk of grade_checks_at.
  const startRows = db.db.prepare(`EXPLAIN QUERY PLAN ${IR.CHECKS_START_SQL}`).all().map((r) => r.detail).filter((d) => /\bgrade_checks\b/.test(d));
  assert.deepEqual(startRows, ["SEARCH grade_checks EXISTS USING COVERING INDEX grade_checks_item (pipeline=?)",
    "SCAN grade_checks USING INDEX grade_checks_at"]);
  const bare = new D1();
  for (let n = 0; n < 3; n++) check(bare, { grade_id: 800_000 + n, item_id: 800_000 + n, at: ago((20 - n) * DAY) });
  assert.equal(bare.db.prepare(IR.CHECKS_START_SQL).get("aux"), undefined, "no aux row: no start");
  assert.equal(bare.db.prepare(IR.CHECKS_START_SQL).get("coverage").at, ago(20 * DAY), "the earliest coverage row");
  assert.doesNotMatch(plan(IR.CHECKS_SINCE_SQL), /\bSCAN\b/);
  // The starts are read once per 10 minutes for one database binding.
  const spy = spyDb(db);
  const reads = (s, sql) => s.seen.filter((x) => x === sql).length;
  mock.timers.enable({ apis: ["Date"], now: NOW });
  try {
    await record(spy, "coverage", f.id, { checks: true });
    await record(spy, "coverage", f.id, { checks: true });
    mock.timers.setTime(NOW + IR.CHECKS_MEMO_MS - 1);
    await record(spy, "coverage", f.id, { checks: true });
    assert.deepEqual([reads(spy, IR.CHECKS_START_SQL), reads(spy, IR.CHECKS_SINCE_SQL), reads(spy, IR.CHECKS_SQL)], [1, 1, 3]);
    mock.timers.setTime(NOW + IR.CHECKS_MEMO_MS);
    await record(spy, "coverage", f.id, { checks: true });
    assert.deepEqual([reads(spy, IR.CHECKS_START_SQL), reads(spy, IR.CHECKS_SINCE_SQL)], [2, 2], "read again after 10 minutes");
  } finally {
    mock.timers.reset();
  }
});

// --- IP-3 -------------------------------------------------------------------------------------------------
function throwing(db, re) {
  return { prepare(sql) { if (re.test(sql)) throw new Error("synthetic failure"); return db.prepare(sql); }, batch: (s) => db.batch(s), db: db.db };
}
test("IP-3: a failed check read gives unavailable with no rows; the rest of the record is identical and the page says so", async () => {
  const db = new D1();
  const f = shown(db);
  const off = await record(db, "coverage", f.id);
  for (const re of [/FROM grade_checks k\b/, /ORDER BY at LIMIT 1/, /FROM meta\b/]) {
    const rec = await record(throwing(db, re), "coverage", f.id, { checks: true });
    assert.deepEqual(rec.checks, { status: "unavailable", rows: [], more: false }, String(re));
    const { checks, ...rest } = rec;
    assert.deepEqual(rest, off, String(re));
    assert.deepEqual(Object.keys(rec), [...Object.keys(off).slice(0, Object.keys(off).indexOf("documents") + 1), "checks", "cuts"], "the key right after documents");
  }
  const m = await page({ DB: throwing(db, /FROM grade_checks k\b/), ...TOKENS, CHECKS_PAGE: "on" }, "coverage", f.id);
  assert.ok(m.includes(`<p class="meta">${P.CHECKS_UNAVAILABLE}</p>`));
  // A failed start read is not kept: the next read with a working database shows the rows.
  const db2 = new D1();
  const g = shown(db2);
  assert.equal((await record(throwing(db2, /FROM meta\b/), "coverage", g.id, { checks: true })).checks.status, "unavailable");
  assert.equal((await record(db2, "coverage", g.id, { checks: true })).checks.status, "ok");
  // A missing table gives unavailable too.
  const bare = new D1();
  const b = shown(bare);
  bare.db.exec("DROP TABLE grade_checks");
  assert.deepEqual((await record(bare, "coverage", b.id, { checks: true })).checks, { status: "unavailable", rows: [], more: false });
});

// --- IP-4 -------------------------------------------------------------------------------------------------
test("IP-4: never on a card: the part sits in the Record section only, no other view reads it, and the page module imports portal-html.js only", async () => {
  const db = new D1();
  const f = shown(db);
  const m = await page({ DB: db, ...TOKENS, CHECKS_PAGE: "on" }, "coverage", f.id);
  const record = m.indexOf("<h2>Record</h2>");
  assert.ok(record > 0 && m.indexOf(P.CHECKS_TITLE) > record, "after the Record heading");
  const before = m.slice(0, record);
  for (const s of [P.CHECKS_TITLE, "found in the text by value", esc(MARKUP_QUOTE), P.ENTITY_TEXT.named]) assert.ok(!before.includes(s), s);
  // The card and the grade cards are the same as with the switch off.
  const offPage = await page({ DB: db, ...TOKENS }, "coverage", f.id);
  assert.equal(before, offPage.slice(0, offPage.indexOf("<h2>Record</h2>")));
  const files = readdirSync(SRC).filter((x) => x.endsWith(".js"));
  const importers = files.filter((x) => /from\s+"\.\/portal-item-checks\.js"/.test(readFileSync(new URL(x, SRC), "utf8")));
  assert.deepEqual(importers, ["portal-item.js"]);
  const own = readFileSync(new URL("portal-item-checks.js", SRC), "utf8");
  assert.deepEqual([...own.matchAll(/^\s*import\s[^;]*?from\s+"([^"]+)"/gm)].map((x) => x[1]), ["./portal-html.js"]);
  const readers = files.filter((x) => /\bchecksPageOn\b|\bCHECKS_PAGE\b/.test(readFileSync(new URL(x, SRC), "utf8"))).sort();
  assert.deepEqual(readers, ["item-record.js", "portal-item-checks.js", "portal-item.js"]);
  assert.doesNotMatch(readFileSync(new URL("portal-item.js", SRC), "utf8").replace(/function recordPart[\s\S]*?\n}\n/, ""), /checksPart\(/,
    "checksPart is called only in recordPart");
});

// --- IP-5 -------------------------------------------------------------------------------------------------
test("IP-5: the page block: its title, one line per check, a details block with each fact, the more line", async () => {
  const db = new D1();
  const f = shown(db);
  const m = await page({ DB: db, ...TOKENS, CHECKS_PAGE: "on" }, "coverage", f.id);
  const lines = [
    `<p class="meta">${P.CHECKS_TITLE}</p>`,
    `<p class="meta">Grade ${f.g2} · no figures · entity not named · rules 0 cited, 0 unknown</p>`,
    `<p class="meta">Grade ${f.g1} · Figures 3 of 4 quoted (2 found in the text by value) · entity named · rules 2 cited, 1 unknown · flags figure_unquoted:1, quote_not_found:1</p>`,
    `<details><summary>Facts of grade ${f.g1} (3)</summary><p class="meta">usd · 1400000 · verified · found in the excerpt</p><p>“${esc(MARKUP_QUOTE)}”</p>`,
    `<p class="meta">party (relation) · Synthco Partner · verified_unseen</p></details>`,
  ];
  let at = 0;
  for (const l of lines) {
    const k = m.indexOf(l, at);
    assert.ok(k >= at, l);
    at = k + l.length;
  }
  assert.ok(m.includes(`<p class="meta">pct · 12 · not_found</p><p>“${esc([...LONG_QUOTE].slice(0, 200).join(""))}”</p>`));
  assert.ok(!m.includes(P.FACTS_NOT_STARTED) && !m.includes("Fact verdicts and quotes show here"), "the facts are shown");
  // Shapes the portal module renders from the record alone.
  assert.deepEqual(P.checksPart({}), []);
  assert.deepEqual(P.checksPart({ checks: null }), []);
  assert.equal(String(P.checksPart({ checks: { status: "ok", facts_shown: 1, rows: [], more: false } }).join("")),
    `<p class="meta">${P.CHECKS_TITLE}</p><p class="meta">${esc(P.CHECKS_NONE)}</p>`);
  assert.equal(String(P.checksPart({ checks: { status: "shadow", shown_from: null } }).join("")), `<p class="meta">${P.CHECKS_NOT_STARTED}</p>`);
});

// --- IP-6 -------------------------------------------------------------------------------------------------
test("IP-6: the guard reads the grade's own pipeline: coverage 15 days shows, aux 3 days is shadow; auto lines can show before the fact verdicts and quotes", async () => {
  const db = new D1();
  starts(db, "coverage", { auto: 15, facts: 15 });
  starts(db, "aux", { auto: 3, facts: 2 }); // two different ages: shown_from follows the auto start, not the fact start
  const id = item(db);
  const g = grade(db, id);
  check(db, { grade_id: g, item_id: id });
  const ax = auxItem(db);
  const ag = auxGrade(db, ax);
  check(db, { pipeline: "aux", grade_id: ag, item_id: ax, entity: "routed_only" });
  const env = { DB: db, ...TOKENS, CHECKS_PAGE: "on" };
  const cov = JSON.parse(await route(env, "coverage", id)).checks;
  assert.deepEqual([cov.status, cov.facts_shown, cov.rows.map((r) => r.grade_id)], ["ok", 1, [g]]);
  const auxRec = JSON.parse(await route(env, "aux", ax));
  const auxStart = db.db.prepare("SELECT MIN(at) AS at FROM grade_checks WHERE pipeline = 'aux'").get().at;
  const from = new Date(Date.parse(auxStart) + 14 * DAY).toISOString();
  assert.deepEqual(auxRec.checks, { status: "shadow", shown_from: from }, "no rows during the aux shadow");
  const am = await page(env, "aux", ax);
  assert.ok(am.includes(`<p class="meta">${P.CHECKS_SHADOW(when(from))}</p>`), "Checks are recorded and show here from <date>.");
  assert.equal(P.CHECKS_SHADOW("X"), "Checks are recorded and show here from X.");
  assert.ok(!am.includes(P.CHECKS_TITLE) && !am.includes(P.ENTITY_TEXT.routed_only));
  // Coverage auto checks 15 days old, its fact shadow 3 days: the auto lines show, the fact verdicts and quotes do not.
  const db2 = new D1();
  starts(db2, "coverage", { auto: 15, facts: 3 });
  const id2 = item(db2);
  const g2 = grade(db2, id2);
  check(db2, { grade_id: g2, item_id: id2 });
  const env2 = { DB: db2, ...TOKENS, CHECKS_PAGE: "on" };
  const c2 = JSON.parse(await route(env2, "coverage", id2)).checks;
  const since = db2.db.prepare("SELECT value FROM meta WHERE key = 'grounding_shadow_since_coverage'").get().value;
  const factsFrom = new Date(Date.parse(since) + 14 * DAY).toISOString();
  assert.deepEqual([c2.status, c2.facts_shown, c2.facts_from], ["ok", 0, factsFrom]);
  assert.deepEqual(c2.rows, [{ grade_id: g2, pipeline: "coverage", v: 1, mode: "shadow", at: c2.rows[0].at, score: 72, served_text: 1, figures: 4, figures_auto: 2,
    entity: "named", rules: 2, rules_cited: 2, rules_unknown: 1 }], "no fact count, verdict, quote or flag");
  const m2 = await page(env2, "coverage", id2);
  assert.ok(m2.includes(`<p class="meta">Grade ${g2} · Figures 4 (2 found in the text by value) · entity named · rules 2 cited, 1 unknown</p>`));
  assert.ok(m2.includes(`<p class="meta">${P.FACTS_LATER(when(factsFrom))}</p>`));
  for (const s of [esc(MARKUP_QUOTE), "quoted", "verified", "<details><summary>Facts", "figure_unquoted"]) assert.ok(!m2.slice(m2.indexOf(P.CHECKS_TITLE)).includes(s), s);
  // No fact shadow start yet: the auto lines, and the facts wait for it.
  const db3 = new D1();
  starts(db3, "coverage", { auto: 15 });
  const id3 = item(db3);
  check(db3, { grade_id: grade(db3, id3), item_id: id3 });
  const c3 = (await record(db3, "coverage", id3, { checks: true })).checks;
  assert.deepEqual([c3.status, c3.facts_shown, c3.facts_from, Object.hasOwn(c3.rows[0], "fact_checks")], ["ok", 0, null, false]);
  assert.ok((await page({ DB: db3, ...TOKENS, CHECKS_PAGE: "on" }, "coverage", id3)).includes(`<p class="meta">${P.FACTS_NOT_STARTED}</p>`));
  // A pipeline with no check row at all: shadow, with no date yet.
  const db4 = new D1();
  starts(db4, "coverage", { auto: 15, facts: 15 });
  const ax4 = auxItem(db4);
  auxGrade(db4, ax4);
  assert.deepEqual((await record(db4, "aux", ax4, { checks: true })).checks, { status: "shadow", shown_from: null });
  assert.ok((await page({ DB: db4, ...TOKENS, CHECKS_PAGE: "on" }, "aux", ax4)).includes(`<p class="meta">${P.CHECKS_NOT_STARTED}</p>`));
  // Aux auto checks 15 days old but its own fact shadow 3 days (or not started): the coverage fact shadow being over never
  // shows aux verdicts, quotes or flags.
  for (const auxFacts of [3, undefined]) {
    const db6 = new D1();
    starts(db6, "coverage", { auto: 15, facts: 15 });
    starts(db6, "aux", { auto: 15, facts: auxFacts });
    const ax6 = auxItem(db6);
    const ag6 = auxGrade(db6, ax6);
    check(db6, { pipeline: "aux", grade_id: ag6, item_id: ax6 });
    const env6 = { DB: db6, ...TOKENS, CHECKS_PAGE: "on" };
    const a6 = JSON.parse(await route(env6, "aux", ax6)).checks;
    const since6 = auxFacts === undefined ? null : db6.db.prepare("SELECT value FROM meta WHERE key = 'grounding_shadow_since_aux'").get().value;
    const from6 = since6 === null ? null : new Date(Date.parse(since6) + 14 * DAY).toISOString();
    assert.deepEqual([a6.status, a6.facts_shown, a6.facts_from, a6.rows.map((r) => r.grade_id)], ["ok", 0, from6, [ag6]], String(auxFacts));
    for (const k of ["fact_checks", "flags", "facts", "facts_ok", "facts_bad", "figures_ok", "raw"]) assert.ok(!Object.hasOwn(a6.rows[0], k), `${k} ${auxFacts}`);
    const m6 = await page(env6, "aux", ax6);
    assert.ok(m6.includes(`<p class="meta">${from6 === null ? P.FACTS_NOT_STARTED : P.FACTS_LATER(when(from6))}</p>`), String(auxFacts));
    for (const s of [esc(MARKUP_QUOTE), "verified", "<details><summary>Facts", "figure_unquoted"]) assert.ok(!m6.slice(m6.indexOf(P.CHECKS_TITLE)).includes(s), s);
  }
  // Just under 14 days is still shadow; the facts' own 14 days likewise.
  const db5 = new D1();
  check(db5, { grade_id: 1, item_id: 1, at: new Date(NOW - 14 * DAY + 60_000).toISOString() });
  const id5 = item(db5);
  assert.equal((await record(db5, "coverage", id5, { checks: true })).checks.status, "shadow");
});
