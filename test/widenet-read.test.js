// Phase 5 (wide net), before the switch: the read views give wide-net rows (records.js isWideNetSource:
// the catalog flags tag_affects and drain, never a key name) room of their own, never another source's.
//   WR-1  Company page: a drain's rows about other names never push the name's own aux rows past Q2's LIMIT
//         (Q2W); a wide-net row about the name shows, named by its grade, after every other row of its section
//   WR-2  Next up (Auxiliary): wide-net headlines never fill the notice scan; a graded wide-net notice is an
//         event of the company the grader named, an ungraded one is none
//   WR-3  Rare finds: wide-net rows have no rarity class and never fill the score scans
//   WR-4  The near-miss shelf: wide-net rows never fill its newest-first limit
//   WR-5  Duplicates: another source's row graded a duplicate of a wide-net copy shows as its own card
//         (target_wide) in both feeds and the item record; a wide-net duplicate of it still folds
//   WR-6  The brief: wide-net counterparty items come after every other one
// Synthetic rows only (example.com, syn_* sources, synthetic names); catalog keys and covered tickers are picked
// from the bundled catalog by property at run time.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { hookJsonImports, zenithDb, newsDb, TOKENS } from "./helpers/worker-env.js";

hookJsonImports();
const { default: worker } = await import("../worker/src/index.js");
const { companyData, channelsFor, COMPANY_SQL } = await import("../worker/src/company.js");
const N = await import("../worker/src/portal-nextup.js");
const { rareData, rarityClass } = await import("../worker/src/rarity.js");
const { nearMissRoute } = await import("../worker/src/near-miss.js");
const DF = await import("../worker/src/dup-fold.js");
const todayMod = await import("../worker/src/portal-today.js");
const { buildBrief } = await import("../worker/src/brief.js");
const { capBrief } = await import("../worker/src/brief-store.js");
const { MUTED_SQL } = await import("../worker/src/tuning.js");
const { isWideNetSource, isTagAffectsSource, isRecordSource, wideNetKeys, wideNetListSql } = await import("../worker/src/records.js");
const R = await import("../worker/src/rubric.generated.js");
const { default: COVERED } = await import("../worker/src/covered.json", { with: { type: "json" } });
const { default: AUX } = await import("../worker/src/aux-sources.json", { with: { type: "json" } });

const CP = COVERED.counterparty || {};
const keys = (o) => Object.keys(o || {}).sort();
const own = (o, k) => Object.prototype.hasOwnProperty.call(o || {}, k);
const WIDE = wideNetKeys();
const WIDE_LIST = wideNetListSql();
const TAGCOV = keys(CP).find((k) => CP[k].tag_affects === true && CP[k].role !== "rival");
const TAGRIV = keys(CP).find((k) => CP[k].tag_affects === true && CP[k].role === "rival");
const DRAIN = keys(AUX.sources).find((k) => AUX.sources[k].drain === true && !isTagAffectsSource(k) && !own(CP, k));
const PARTNER = keys(CP).find((k) => ["relationship", "customer"].includes(CP[k].role) && !isWideNetSource(k) && !CP[k].group_routed && !isRecordSource(k)
  && !k.startsWith("legistar_") && !own(COVERED.sources, k) && own(AUX.sources, k) && AUX.sources[k].coverage_subject);
const [T, T2] = COVERED.tickers.filter((t) => R.MATCH[t] && (CP[TAGCOV]?.affects || []).includes(t) && (CP[TAGRIV]?.affects || []).includes(t));

const NOW = Date.parse("2026-11-26T15:00:00.000Z");
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const at = (ms) => new Date(NOW - ms).toISOString();
async function frozen(fn) {
  mock.timers.enable({ apis: ["Date"], now: NOW });
  try { return await fn(); } finally { mock.timers.reset(); }
}

let seq = 0;
function cov(db, over = {}) {
  const n = ++seq;
  const it = { source_key: "syn_src", ticker: T, role: null, seen: at(3 * HOUR), state: "pending", title: `Synthetic card ${n}`, ...over };
  return Number(db.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified, ingested_at,
      state, attempts, role, affects) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 1, ?, ?, 0, ?, ?)`)
    .run(50_000 + n, it.source_key, it.ticker, `https://news.example.com/c/${n}`, it.title, it.seen, it.seen, it.seen, it.state, it.role, it.role ? it.ticker : null).lastInsertRowid);
}
function covGrade(db, itemId, { score = 72, dup_of = null, graded = at(HOUR) } = {}) {
  const t = db.rows("SELECT ticker FROM items WHERE id = ?", itemId)[0].ticker;
  const band = score == null ? "duplicate" : score >= 90 ? "lead" : score >= 70 ? "digest" : score >= 40 ? "borderline" : "reject";
  const id = Number(db.db.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, flags, confidence, read_source, dup_of, graded_at)
      VALUES (?, ?, 'syn_run', 'r-syn', 'syn-model', ?, ?, 'Synthetic why', '[]', 0.7, 1, ?, ?)`).run(itemId, t, score, band, dup_of, graded).lastInsertRowid);
  db.db.prepare("UPDATE items SET state = 'graded', grade_id = ? WHERE id = ?").run(id, itemId);
  return id;
}
function aux(db, over = {}) {
  const n = ++seq;
  const it = { source_key: "syn_src_aux", entity_key: "synent", entity_name: "Synent (private)", status: "private", seen: at(3 * HOUR), state: "pending",
    title: `Synthetic aux card ${n}`, coverage_subject: 0, affects: null, ...over };
  return Number(db.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, published, category, nm_first_seen,
      ingested_at, state, attempts, coverage_subject, affects, excerpt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, 0, ?, ?, ?)`)
    .run(it.rowid ?? 60_000 + n, it.source_key, it.entity_key, it.entity_name, it.status, `https://news.example.com/a/${n}`, it.title, it.seen, it.seen, it.seen,
      it.state, it.coverage_subject, it.affects, it.excerpt ?? null).lastInsertRowid);
}
function auxGrade(db, itemId, { score = 72, entity = "Synent", dup_of = null, graded = at(HOUR) } = {}) {
  const band = score == null ? "duplicate" : score >= 90 ? "lead" : score >= 70 ? "digest" : score >= 40 ? "borderline" : "reject";
  const id = Number(db.db.prepare(`INSERT INTO aux_grades (item_id, run_id, entity, covered_ticker, score, band, why, reads_through, flags, confidence, read_source,
      dup_of, graded_at) VALUES (?, 'syn_aux', ?, NULL, ?, ?, 'Synthetic aux why', '[]', '[]', 0.7, 1, ?, ?)`).run(itemId, entity, score, band, dup_of, graded).lastInsertRowid);
  db.db.prepare("UPDATE aux_items SET state = 'graded', grade_id = ? WHERE id = ?").run(id, itemId);
  return id;
}
const rowsOf = (data) => Object.values(data.sections).flatMap((s) => s.rows || []);

test("WR-0 the picks exist", () => {
  for (const k of [TAGCOV, TAGRIV, DRAIN, PARTNER, T, T2]) assert.ok(k, "pick");
  assert.notEqual(T, T2);
  assert.deepEqual(WIDE, [...new Set([TAGCOV, TAGRIV, DRAIN, ...WIDE])].sort());
});

test("WR-1 Company page: 320 newer drain rows about another name leave the name's own aux row shown (Q2W); the name's own wide-net row shows, named by its grade, after every other row", async () => {
  const ch = await channelsFor(T);
  assert.deepEqual([...ch.wideKeys].sort(), WIDE.filter((k) => ch.auxKeys.includes(k)).sort());
  assert.ok(ch.wideKeys.includes(TAGRIV) && ch.wideKeys.includes(TAGCOV), "both tag drains are channels of the name");
  assert.ok(!ch.q2Keys.some((k) => isWideNetSource(k)), "Q2's list has no wide-net key");
  assert.ok(ch.rivals.includes(TAGRIV) && ch.key_accounts.includes(TAGCOV), "they stay in their channel groups (source health)");
  const KA = ch.key_accounts.find((k) => ch.q2Keys.includes(k) && AUX.sources[k]?.coverage_subject && !isRecordSource(k));
  assert.ok(KA, "a key-account search of the name");
  const db = zenithDb();
  const mine = aux(db, { source_key: KA, entity_key: AUX.sources[KA].entity, entity_name: "Synthetic partner", status: "program", coverage_subject: 1, affects: T,
    seen: at(10 * DAY), title: "Synthetic partner signs a quiet test order" });
  auxGrade(db, mine, { score: 75, entity: "Synthetic partner" });
  for (let k = 0; k < 320; k++) aux(db, { source_key: TAGRIV, entity_key: TAGRIV, entity_name: AUX.sources[TAGRIV].name, status: "program", coverage_subject: 1,
    affects: T2, seen: at((k + 1) * 10 * MIN), title: `[${T2}] Synthetic rival note ${k}` });
  const riv = aux(db, { source_key: TAGRIV, entity_key: TAGRIV, entity_name: AUX.sources[TAGRIV].name, status: "program", coverage_subject: 1, affects: `${T},${T2}`,
    seen: at(2 * DAY), title: `[${T}/${T2}] Synthetic rival wins a test contract` });
  auxGrade(db, riv, { score: 80, entity: "Rivalco Synthetic" });
  const wcov = aux(db, { source_key: TAGCOV, entity_key: TAGCOV, entity_name: AUX.sources[TAGCOV].name, status: "program", coverage_subject: 1, affects: T,
    seen: at(DAY), title: `[${T}] Synthetic outlet writes about a test order` });
  auxGrade(db, wcov, { score: 99, entity: "Synthetic outlet" });

  // Today's Q2 (every aux key, wide-net ones included, one LIMIT): the name's own row is past it.
  const from30 = at(30 * DAY);
  const today = db.db.prepare(COMPANY_SQL.Q2).all(JSON.stringify(ch.auxKeys), from30).map((r) => r.id);
  assert.equal(today.length, 300);
  assert.ok(!today.includes(mine), "today: the name's own row is cut");

  const data = await companyData({ DB: db }, T, { now: NOW, muted: [] });
  const all = rowsOf(data);
  const got = all.find((r) => r.kind === "aux" && r.id === mine);
  assert.ok(got, "the name's own aux row is shown");
  assert.equal(data.truncated.q2, false);
  assert.equal(data.truncated.q2w, false);
  assert.equal(data.sections.rivals.left_out.reasons["not a competitor row"], undefined, "the drain's rows about other names are never read");
  const r = data.sections.rivals.rows.find((x) => x.kind === "aux" && x.id === riv);
  assert.ok(r, "the name's wide-net rival row shows under rivals");
  assert.equal(r.entity_name, "Rivalco Synthetic", "named by its grade, not the drain");
  const sec = Object.entries(data.sections).find(([, s]) => (s.rows || []).some((x) => x.id === mine && x.kind === "aux"))[0];
  const ids = data.sections[sec].rows.map((x) => `${x.kind}:${x.id}`);
  if (ids.includes(`aux:${wcov}`)) assert.ok(ids.indexOf(`aux:${mine}`) < ids.indexOf(`aux:${wcov}`), "a wide-net row sorts after the name's own row, whatever its score");
  // Its own LIMIT: 300 wide-net rows about the name say so (truncated.q2w), and the name's own row still shows.
  for (let k = 0; k < 300; k++) aux(db, { source_key: TAGRIV, entity_key: TAGRIV, entity_name: AUX.sources[TAGRIV].name, status: "program", coverage_subject: 1,
    affects: T, seen: at((k + 1) * 5 * MIN), title: `[${T}] Synthetic rival note ${k}` });
  const full = await companyData({ DB: db }, T, { now: NOW, muted: [] });
  assert.equal(full.truncated.q2w, true);
  assert.equal(full.truncated.q2, false);
  assert.ok(rowsOf(full).some((x) => x.kind === "aux" && x.id === mine));
});

test("WR-1b Company page: a wide-net row sorts after every other row of its section; with none, today's order", async () => {
  const db = zenithDb();
  // Coverage rows of the name: a partner's row and a wide-net copy about it, both key accounts.
  const p = cov(db, { source_key: PARTNER, role: CP[PARTNER].role, seen: at(3 * DAY), title: "Synthetic partner order lands" });
  covGrade(db, p, { score: 71 });
  const w = cov(db, { source_key: TAGCOV, role: CP[TAGCOV].role, seen: at(DAY), title: `[${T}] Synthetic outlet on the order` });
  covGrade(db, w, { score: 96 });
  const data = await companyData({ DB: db }, T, { now: NOW, muted: [] });
  const ka = data.sections.key_accounts.rows.map((x) => x.id);
  assert.deepEqual(ka.filter((id) => [p, w].includes(id)), [p, w], "the partner's row first, though the wide-net row scored higher");
});

test("WR-2 Next up (Auxiliary): 210 newer wide-net headlines never push out an existing notice; a graded wide-net notice names the grader's company; an ungraded one is no event", async () => {
  const db = zenithDb();
  const notice = aux(db, { seen: at(5 * DAY), title: "Synent to host investor day on December 15, 2026" });
  for (let k = 0; k < 210; k++) aux(db, { source_key: k % 2 ? TAGRIV : DRAIN, entity_key: k % 2 ? TAGRIV : DRAIN, entity_name: AUX.sources[k % 2 ? TAGRIV : DRAIN].name,
    status: "program", seen: at((k + 1) * 10 * MIN), title: `Examplecorp ${k} to report third quarter results on December 10, 2026` });
  const g = aux(db, { source_key: TAGRIV, entity_key: TAGRIV, entity_name: AUX.sources[TAGRIV].name, status: "program", seen: at(HOUR),
    title: `[${T}] Rivalco Synthetic to report third quarter results on December 11, 2026` });
  auxGrade(db, g, { score: 64, entity: "Rivalco Synthetic" });
  // Today's read (no wide list: AUX_NOTICES_SQL, as before): the notice is past the LIMIT.
  assert.equal(N.auxNoticesSql(undefined), N.AUX_NOTICES_SQL);
  assert.ok(!db.db.prepare(N.AUX_NOTICES_SQL).all(at(45 * DAY)).some((r) => r.item_id === notice), "today: the notice is cut");
  const today = await N.loadNextUp({ env: { DB: db }, now: NOW, tickers: [T] }, "aux");
  assert.ok(!today.events.some((e) => e.key === "synent"), "today: not listed");
  assert.ok(today.events.some((e) => /^Wide net/.test(e.name)), "today: a generic drain event");
  // index.js passes the wide-net list (vctx.wide, records.js wideNetListSql).
  const nu = await N.loadNextUp({ env: { DB: db }, now: NOW, tickers: [T], wide: WIDE_LIST }, "aux");
  const synent = nu.events.find((e) => e.key === "synent");
  assert.ok(synent && synent.date === "2026-12-15", "the existing notice is listed");
  const wide = nu.events.filter((e) => e.source_key && WIDE.includes(e.source_key));
  assert.deepEqual(wide.map((e) => [e.name, e.date, e.title.startsWith("[")]), [["Rivalco Synthetic", "2026-12-11", false]], "only the graded wide-net notice, by its company");
  assert.ok(!nu.events.some((e) => /^Wide net/.test(e.name)), "no generic drain event");
  assert.match(N.auxWideNoticesSql(WIDE_LIST), /LIMIT \d+$/);
  assert.equal(N.auxWideNoticesSql(undefined), null);
});

test("WR-3 Rare finds: wide-net rows have no class and never fill the score scans; existing finds stay", async () => {
  for (const k of WIDE) assert.equal(rarityClass({ source_key: k, url: "https://news.example.com/x" }), null, k);
  assert.equal(rarityClass({ source_key: PARTNER, url: "https://news.example.com/x" }), "original");
  const db = zenithDb();
  const p = cov(db, { source_key: PARTNER, role: CP[PARTNER].role, seen: at(2 * DAY) });
  covGrade(db, p, { score: 65 });
  for (let k = 0; k < 210; k++) covGrade(db, cov(db, { source_key: TAGCOV, role: CP[TAGCOV].role, seen: at(DAY) }), { score: 95 });
  const a = aux(db, { source_key: PARTNER, entity_key: AUX.sources[PARTNER].entity, coverage_subject: 1, affects: T, seen: at(2 * DAY) });
  auxGrade(db, a, { score: 66 });
  for (let k = 0; k < 210; k++) auxGrade(db, aux(db, { source_key: k % 2 ? TAGRIV : DRAIN, coverage_subject: k % 2, affects: k % 2 ? T : null, seen: at(DAY) }), { score: 95 });
  const out = await rareData({ DB: db }, { since: at(14 * DAY), floor: 60, now: NOW });
  assert.deepEqual(out.coverage.map((r) => r.item_id), [p]);
  assert.deepEqual(out.aux.map((r) => r.item_id), [a]);
});

test("WR-4 near-miss shelf: newer wide-net 40-69 grades never fill the newest-first limit", () => frozen(async () => {
  const db = zenithDb();
  const p = cov(db, { source_key: "syn_src", seen: at(3 * DAY) });
  covGrade(db, p, { score: 55 });
  for (let k = 0; k < 20; k++) covGrade(db, cov(db, { source_key: TAGCOV, role: CP[TAGCOV].role, seen: at(DAY + k * MIN) }), { score: 50 });
  const a = aux(db, { seen: at(3 * DAY) });
  auxGrade(db, a, { score: 52 });
  for (let k = 0; k < 20; k++) auxGrade(db, aux(db, { source_key: DRAIN, seen: at(DAY + k * MIN) }), { score: 50 });
  for (const [kind, id] of [["coverage", p], ["aux", a]]) {
    const url = new URL(`https://zenith.test/v1/near-miss?kind=${kind}`);
    const body = await (await nearMissRoute({ DB: db }, url, { tickers: COVERED.tickers, muted: MUTED_SQL, wide: WIDE_LIST })).json();
    assert.deepEqual(body.items.map((r) => r.item_id), [id], kind);
    assert.equal(body.more, false, kind);
    // Without the list (today's text) the wide-net rows fill the shelf; index.js passes it.
    const today = await (await nearMissRoute({ DB: db }, url, { tickers: COVERED.tickers, muted: MUTED_SQL })).json();
    assert.ok(!today.items.some((r) => r.item_id === id), `${kind}: today`);
    const viaRoute = await getJson({ DB: db, ...TOKENS }, `/v1/near-miss?kind=${kind}`);
    assert.deepEqual(viaRoute.items.map((r) => r.item_id), [id], `${kind}: the route passes the list`);
  }
}));

async function getJson(env, path) {
  const r = await worker.fetch(new Request(`https://zenith.example.com${path}`, { headers: { authorization: `Bearer ${TOKENS.APP_TOKEN}` } }), env, { waitUntil: () => {} });
  const text = await r.text();
  assert.equal(r.status, 200, `${path}: ${text.slice(0, 300)}`);
  return JSON.parse(text);
}

test("WR-5 duplicates: another source's row graded a duplicate of a wide-net copy shows as its own card (target_wide), in both feeds and the item record; a wide-net duplicate still folds", () => frozen(async () => {
  const env = { DB: zenithDb(), NEWS: newsDb(), ...TOKENS };
  const db = env.DB;
  const w = cov(db, { source_key: TAGCOV, role: CP[TAGCOV].role, seen: at(5 * HOUR) });
  covGrade(db, w, { score: 78 });
  const p = cov(db, { source_key: "syn_src", seen: at(4 * HOUR) });
  covGrade(db, p, { score: null, dup_of: String(w) });
  const w2 = cov(db, { source_key: TAGCOV, role: CP[TAGCOV].role, seen: at(3 * HOUR) });
  covGrade(db, w2, { score: null, dup_of: String(w) });
  const o = cov(db, { source_key: "syn_src", seen: at(6 * HOUR) });
  covGrade(db, o, { score: 74 });
  const wd = cov(db, { source_key: TAGCOV, role: CP[TAGCOV].role, seen: at(2 * HOUR) });
  covGrade(db, wd, { score: null, dup_of: String(o) });
  const feed = await getJson(env, "/v1/feed?order=newest&limit=200");
  const by = new Map(feed.items.map((r) => [r.item_id, r]));
  assert.equal(by.get(p)?.dup_check, "target_wide", "the other source's duplicate shows on its own");
  assert.ok(!by.has(w2), "a wide-net duplicate of a wide-net copy folds");
  assert.ok(by.get(w).dups.items.some((x) => x.item_id === w2));
  assert.ok(!by.has(wd), "a wide-net duplicate of another source's card folds");
  assert.ok(by.get(o).dups.items.some((x) => x.item_id === wd));
  const offFeed = await getJson({ ...env, DUP_FOLD: "off" }, "/v1/feed?order=newest&limit=200");
  assert.ok(!offFeed.items.some((r) => r.item_id === p), "with the fold off the duplicate band stays hidden (as today)");
  const rec = await getJson(env, `/v1/item?kind=coverage&id=${p}`);
  assert.equal(rec.grades[0].dup_check, "target_wide");
  assert.ok(!rec.hidden_by.includes("duplicate"));
  assert.equal(DF.DUP_CHECK_TEXT.target_wide, "its original is a wide-net copy");
  assert.match(todayMod.dupsSql([T], MUTED_SQL, WIDE_LIST), /THEN 'target_wide'/, "portal Today reads the same guard");
  assert.doesNotMatch(todayMod.dupsSql([T], MUTED_SQL), /target_wide/, "without the list, today's text");
  // Auxiliary.
  const aw = aux(db, { source_key: TAGRIV, entity_key: TAGRIV, status: "program", coverage_subject: 1, affects: T, seen: at(5 * HOUR) });
  auxGrade(db, aw, { score: 77, entity: "Rivalco Synthetic" });
  const ap = aux(db, { seen: at(4 * HOUR) });
  auxGrade(db, ap, { score: null, dup_of: aw });
  const ad = aux(db, { source_key: DRAIN, entity_key: DRAIN, status: "program", seen: at(3 * HOUR) });
  auxGrade(db, ad, { score: null, dup_of: aw });
  const af = new Map((await getJson(env, "/v1/aux/feed?order=newest&limit=200")).items.map((r) => [r.item_id, r]));
  assert.equal(af.get(ap)?.dup_check, "target_wide");
  assert.ok(!af.has(ad), "a drain duplicate of a wide-net copy folds");
  assert.equal((await getJson(env, `/v1/item?kind=aux&id=${ap}`)).grades[0].dup_check, "target_wide");
  // No wide-net list: the guard text is today's.
  const base = { pipeline: "coverage", g: "g", d: "i", tickers: [T], muted: MUTED_SQL };
  assert.equal(DF.dupGuardSql({ ...base, wide: null }), DF.dupGuardSql(base));
  assert.doesNotMatch(DF.dupGuardSql(base), /target_wide/);
}));

test("WR-6 the brief: wide-net counterparty items come after every other one, so the cap never cuts a partner's item for one", () => frozen(async () => {
  const env = { DB: zenithDb(), NEWS: newsDb(), ...TOKENS };
  const db = env.DB;
  const wides = [];
  for (let k = 0; k < 16; k++) { const id = cov(db, { source_key: TAGCOV, role: CP[TAGCOV].role, seen: at(5 * HOUR) }); covGrade(db, id, { score: 95 }); wides.push(id); }
  const p = cov(db, { source_key: PARTNER, role: CP[PARTNER].role, seen: at(5 * HOUR) });
  covGrade(db, p, { score: 72 });
  const b = await buildBrief(env, COVERED, { from: at(DAY), to: at(0), now: NOW });
  assert.equal(b.counterparty[0].item_id, p, "the partner's item first");
  assert.deepEqual(b.counterparty.slice(1).map((r) => r.score), new Array(16).fill(95));
  assert.ok(capBrief(b).contents.counterparty.some((r) => r.item_id === p), "kept under the stored cap");
}));
