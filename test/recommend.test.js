// Phase 4 recommendations: the cron stage and GET /v1/recs (worker/src/recommend.js).
// R2 the mirror, R3 a trigger per sighting, R4 traps, R5 reopen, R6 renames, R7 repeated rivals,
// R8 civic places, R9 register nominees, R10 universes, W-RE2-3 owner raises, recall_missed,
// W-RE2-7 off means 0 D1 calls, W-RE2-8 the stage position, W-RE2-10 no item, grade, label, candidate
// or subsidiary table changes, W-RE2-11 news-monitor-db SELECT only, W-RE2-12 the routes' 409 when off.
// Synthetic rows only (test/helpers/rec-fixtures.js).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as F from "./helpers/rec-fixtures.js";

const { NOW, DAY, HOUR, ago, iso, COVERED_SYN, recEnv, candidate, recs, meta, item, auxItem, auxGrade, recorded } = F;
const M = await import("../worker/src/recommend.js");
const { upsertSecSighting } = await import("../worker/src/rec-sec-seed.js");
const { raiseExamplesTick } = await import("../worker/src/raise-examples.js");
const { default: worker } = await import("../worker/src/index.js");
const { TOKENS } = await import("./helpers/worker-env.js");

const tick = (env, { at = NOW, reg = null, ...deps } = {}) => M.recommendTick(env, { now: at, deps: { covered: COVERED_SYN, reg, ...deps } });
const counts0 = () => ({ bad_names: 0, person_like_drops: 0, rename_same_key: 0, evidence_evicted: 0, mirror_conflicts: 0, reopened: 0, self_drops: 0 });
const byName = (env, name, u = "u1") => recs(env, u).find((r) => r.name === name);
async function call(env, method, path, body, role = "app") {
  const token = { admin: TOKENS.ADMIN_TOKEN, app: TOKENS.APP_TOKEN, grader: TOKENS.GRADER_TOKEN }[role];
  const init = { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" } };
  if (body !== undefined) init.body = JSON.stringify(body);
  const r = await worker.fetch(new Request(`https://zenith.test${path}`, init), env);
  return { status: r.status, body: await r.json() };
}
const decision = (action, at, extra = {}) => ({ at, by: "app", action, reason: null, note: null, tickers: [], ...extra });

// --- Strength and classification -----------------------------------------------------------------------
test("strength: top weight, more triggers and hosts, capped 79 without a record, aged 1 a day every 2 days, floor 30", () => {
  const t = (trigger, at) => ({ trigger, weight: M.TRIGGERS[trigger].weight, record: M.TRIGGERS[trigger].record, at });
  assert.equal(M.strengthOf([t("grader_counterparty")], [], ago(2 * DAY), NOW), 59);
  assert.equal(M.strengthOf([t("sec_201")], [], ago(300 * DAY), NOW), 30);
  assert.equal(M.strengthOf([t("sec_201")], [], ago(20 * DAY), NOW), 80);
  assert.equal(M.strengthOf([t("grader_acquired"), t("grader_counterparty")], ["a.example.com", "b.example.com", "c.example.com"], ago(0), NOW), 79, "capped at 79");
  assert.equal(M.strengthOf([t("sec_201"), t("ex21_new")], ["a.example.com"], ago(0), NOW), 95);
  assert.equal(M.strengthOf([], [], null, NOW), 0);
});

test("R3: each sighting's own trigger (the 8-K item, the exhibit, the form)", () => {
  const sec = (over) => ({ kind: "sec", accession: F.ACC(1), origin: "sec_filing", title: "TST: 8-K [Items 1.01, 9.01] filed 2026-03-01", ...over });
  assert.equal(M.classify(sec({ src: "ex2_1", form: "8-K", items: ["1.01"] })), "sec_2_1_signed", "a signed merger agreement");
  assert.equal(M.classify(sec({ src: "ex2_1", form: "8-K", items: ["2.01", "9.01"] })), "sec_201");
  assert.equal(M.classify(sec({ src: "item_201" })), "sec_201");
  assert.equal(M.classify(sec({ src: "item_101" })), "sec_101");
  assert.equal(M.classify(sec({ src: "ex10", form: "10-K" })), "sec_ex10_periodic", "an EX-10 in a 10-K");
  assert.equal(M.classify(sec({ src: "ex10", form: "8-K" })), "sec_101");
  assert.equal(M.classify(sec({ src: "ex21", form: "10-K" })), "ex21_new");
  // A live sighting carries no src: the title and the row's relation decide.
  assert.equal(M.classify({ kind: "coverage", item_id: 4, origin: "sec_filing", title: "Tstco Innovation, Inc.: 8-K [Items 2.01, 9.01] filed 2026-03-01" }, { relation: "acquired" }), "sec_201");
  assert.equal(M.classify({ kind: "coverage", item_id: 4, origin: "sec_filing", title: "Tstco Innovation, Inc.: 10-Q filed 2026-03-01" }, { relation: "partner" }), "sec_ex10_periodic");
  assert.equal(M.classify({ kind: "coverage", item_id: 5, origin: "grader_relation" }, { relation: "acquired" }), "grader_acquired");
  assert.equal(M.classify({ kind: "coverage", item_id: 5, origin: "grader_relation" }, { relation: "customer" }), "grader_counterparty");
  assert.equal(M.classify({ kind: "aux", item_id: 5, origin: "aux_entity" }, {}), "aux_entity");
  assert.equal(M.weakestOf(["grader_relation", "sec_filing"]), "sec_ex10_periodic");
});

test("R3: a grader partner sighting, then an EX-21 sighting of the same name: triggers [ex21_new, grader_counterparty]; the same key twice adds nothing", async () => {
  const env = recEnv();
  candidate(env);
  await upsertSecSighting(env.DB, { name: "Synthco Widgets LLC", relation: "subsidiary", subject: "TST", tickers: ["TST"], accession: F.ACC(2),
    url: `${F.SEC_DIR(F.ACC(2))}ex21.htm`, title: "TST: 10-K filed 2026-02-20", at: "2026-02-20T00:00:00.000Z", src: "ex21", form: "10-K", items: null }, { now: ago(DAY) });
  await tick(env);
  const r = byName(env, "Synthco Widgets");
  assert.deepEqual(r.triggers.map((t) => t.trigger), ["ex21_new", "grader_counterparty"]);
  assert.deepEqual(r.seen.sort(), ["coverage:1", `sec:${F.ACC(2)}`]);
  assert.equal(r.top_trigger, "ex21_new");
  // The same evidence again changes nothing.
  const counts = counts0();
  const p = M.prepareHit({ u: "u1", trigger: "grader_counterparty", name: "Synthco Widgets", subject: "TST", ref: "coverage:1", item_id: 1,
    url: "https://news.example.com/c/1", title: "Synthetic partner story", at: ago(2 * DAY) }, null, counts);
  const row = M.rowOf(env.DB.rows("SELECT * FROM recommendations WHERE id = ?", r.id)[0]);
  const before = JSON.stringify(row);
  M.mergeHit(row, p, iso(), counts);
  assert.equal(row._fresh, undefined, "no new seen key");
  assert.equal(JSON.stringify(row), before);
  // And the next pass writes nothing.
  assert.equal((await tick(env, { at: NOW + HOUR })).written, 0);
});

// --- R2: the mirror -------------------------------------------------------------------------------------------
test("R2: the mirror: pending, known with an entity and no edge, known with an edge, approved, rejected; a decision with no new sighting is mirrored; a second pass writes 0", async () => {
  const env = recEnv();
  const reg = await F.syncRegistry(env);
  const ev = (id, origin = "grader_relation") => [{ kind: "coverage", item_id: id, url: `https://news${id}.example.com/c/${id}`, title: "Synthetic story", at: ago(2 * DAY), origin }];
  const a = candidate(env);
  candidate(env, { dedupe_key: "tstbig robotics", name: "Tstbig Robotics", subject: "TSTX", tickers: ["TSTX"], status: "known", seen: ["coverage:2"], evidence: ev(2) });
  candidate(env, { dedupe_key: "tstbig robotics corp", name: "Tstbig Robotics Corp", subject: "TST", tickers: ["TST"], status: "known", seen: ["coverage:3"], evidence: ev(3) });
  candidate(env, { dedupe_key: "synthco approved", name: "Synthco Approved", status: "approved", seen: ["coverage:4"], evidence: ev(4),
    decisions: [decision("approve", ago(DAY))] });
  candidate(env, { dedupe_key: "synthco rejected", name: "Synthco Rejected", status: "rejected", seen: ["coverage:5"], evidence: ev(5),
    decisions: [decision("reject", ago(DAY), { reason: "too_small" })] });
  env.DB.db.prepare("INSERT INTO universes (id, label, created_at) VALUES ('u2', 'second', ?)").run(iso());
  env.DB.db.prepare(`INSERT INTO recommendations (universe_id, kind, target_key, subject, name, top_trigger, created_at, last_seen_at)
    VALUES ('u2', 'entity', 'synthco rejected', 'TST', 'Synthco Rejected', 'grader_counterparty', ?, ?)`).run(ago(DAY), ago(DAY));
  const u2Before = env.DB.rows("SELECT * FROM recommendations WHERE universe_id = 'u2'");
  const r1 = await tick(env, { reg });
  assert.equal(r1.ran, true);
  const pending = byName(env, "Synthco Widgets");
  assert.deepEqual([pending.kind, pending.status, pending.candidate_id, pending.candidate_status], ["entity", "open", a, "pending"]);
  assert.equal(pending.strength, 59, "a 2-day-old grader counterparty");
  assert.deepEqual(pending.proposal.edge, { kind: "partner", direction: "from_subject" });
  const edgeOpen = byName(env, "Tstbig Robotics");
  assert.deepEqual([edgeOpen.kind, edgeOpen.status, edgeOpen.proposal.entity.entity_key], ["edge", "open", "tstbig"], "the registry knows it, TSTX has no edge to it");
  const known = byName(env, "Tstbig Robotics Corp");
  assert.deepEqual([known.kind, known.status], ["edge", "known"], "TST already has an edge to it");
  const approved = byName(env, "Synthco Approved");
  assert.deepEqual([approved.status, approved.applied], ["approved", null]);
  assert.equal(approved.decisions.at(-1).by, "mirror");
  const rejected = byName(env, "Synthco Rejected");
  assert.deepEqual([rejected.status, rejected.decisions.at(-1).reason], ["rejected", "too_small"]);
  assert.deepEqual(env.DB.rows("SELECT * FROM recommendations WHERE universe_id = 'u2'"), u2Before, "another universe's row gets no candidate data");

  // A Tuning-page decision moves no last_seen_at: the next tick (not hourly) sees it by the signature.
  const d = await call(env, "POST", "/v1/expansion/decide", { id: a, action: "approve" });
  assert.equal(d.status, 200);
  const r2 = await tick(env, { reg, at: NOW + 10 * 60_000 });
  assert.equal(r2.hourly, false);
  assert.deepEqual([byName(env, "Synthco Widgets").status, byName(env, "Synthco Widgets").candidate_status], ["approved", "approved"]);
  // A full pass with nothing new writes no recommendation.
  const snap = env.DB.rows("SELECT * FROM recommendations ORDER BY id");
  const r3 = await tick(env, { reg, at: NOW + HOUR });
  assert.equal(r3.hourly, true);
  assert.equal(r3.written, 0);
  assert.deepEqual(env.DB.rows("SELECT * FROM recommendations ORDER BY id"), snap);
});

test("R2: an owner decision newer than the candidate's is kept and counted as a mirror conflict", () => {
  const counts = counts0();
  const row = { universe_id: "u1", status: "rejected", hosts: [], decisions: [{ at: ago(HOUR), by: "app", action: "reject", reason: "not_relevant" }], candidate_decided_at: null };
  M.applyCandidate(row, { id: 7, universe_id: "u1", status: "approved", decisions: JSON.stringify([decision("approve", ago(2 * HOUR))]) }, iso(), counts);
  assert.equal(row.status, "rejected");
  assert.equal(counts.mirror_conflicts, 1);
  const other = { universe_id: "u2", status: "open", hosts: [], decisions: [], candidate_id: null };
  M.applyCandidate(other, { id: 7, universe_id: "u1", status: "approved", decisions: "[]" }, iso(), counts);
  assert.equal(other.candidate_id, null, "never another universe's candidate");
});

// --- R4 traps --------------------------------------------------------------------------------------------------
test("R4: a trapped name stays an entity recommendation with not_entity; an id that resolves makes an edge", async () => {
  const env = recEnv();
  const reg = await F.syncRegistry(env);
  const counts = counts0();
  const trap = M.prepareHit({ u: "u1", trigger: "grader_counterparty", name: "Tstco Flight Sciences", subject: "TST", relation: "partner", ref: "coverage:9" }, reg, counts);
  assert.equal(trap.kind, "entity");
  assert.deepEqual(trap.proposal.not_entity, ["TST"]);
  assert.equal(trap.proposal.entity.entity_key, undefined, "never resolved onto the trapped entity");
  assert.equal(trap.proposal.ids, undefined, "no id onto the trapped entity");
  const byCik = M.prepareHit({ u: "u1", trigger: "sec_201", name: "Synthco Holdings", subject: "TST", relation: "acquired", ref: "sec:x",
    ids: [{ kind: "cik", value: "2020202" }] }, reg, counts);
  assert.deepEqual([byCik.kind, byCik.proposal.entity.entity_key, byCik.proposal.parent], ["edge", "TSTY", "TST"]);
  const amb = M.prepareHit({ u: "u1", trigger: "grader_counterparty", name: "Tstwing", subject: "TST", ref: "coverage:10" }, reg, counts);
  assert.deepEqual([amb.kind, amb.proposal.ambiguous], ["edge", ["tstwing"]], "a one-word name needs a choice");
  assert.equal(M.prepareHit({ u: "u1", trigger: "grader_counterparty", name: "Tstco Innovation, Inc.", subject: "TST", ref: "coverage:11" }, reg, counts), null, "the subject itself");
  assert.equal(counts.self_drops, 1);
  assert.equal(M.prepareHit({ u: "u1", trigger: "grader_counterparty", name: "https://example.com/x", subject: "TST", ref: "coverage:12" }, reg, counts), null);
  assert.equal(counts.bad_names, 1);
});

// --- R5 reopen -------------------------------------------------------------------------------------------------
test("R5: a reject reopens on a new record key or 3 new hosts, never on an old key, one host, or after wrong_entity; a snooze wakes at snooze_until", async () => {
  const counts = counts0();
  const hit = (trigger, ref, host) => M.prepareHit({ u: "u1", trigger, name: "Synthco Widgets", subject: "TST", ref, url: host ? `https://${host}/s/${ref}` : null, at: ago(HOUR) }, null, counts);
  const rejected = (reason) => {
    const row = { universe_id: "u1", kind: "entity", status: "rejected", seen: ["coverage:1", "sec:old"], evidence: [], triggers: [], hosts: ["a.example.com"],
      proposal: {}, decisions: [{ at: ago(DAY), by: "app", action: "reject", reason, hosts_n: 1 }], history: 0 };
    return row;
  };
  let row = rejected("not_relevant");
  M.mergeHit(row, hit("grader_counterparty", "coverage:2", "b.example.com"), iso(), counts);
  assert.equal(row.status, "rejected", "a grader sighting only adds evidence");
  assert.equal(row.evidence.length, 1);
  M.mergeHit(row, hit("sec_201", "sec:old"), iso(), counts);
  assert.equal(row.status, "rejected", "an old record key does not reopen");
  M.mergeHit(row, hit("sec_201", "sec:new"), iso(), counts);
  assert.equal(row.status, "open");
  assert.deepEqual([row.decisions.at(-1).action, row.decisions.at(-1).why], ["reopen", "record"]);
  row = rejected("not_relevant");
  for (const [k, h] of [["coverage:3", "c.example.com"], ["coverage:4", "d.example.com"], ["coverage:5", "d.example.com"]]) M.mergeHit(row, hit("grader_counterparty", k, h), iso(), counts);
  assert.equal(row.status, "rejected", "two new hosts");
  M.mergeHit(row, hit("grader_counterparty", "coverage:6", "e.example.com"), iso(), counts);
  assert.deepEqual([row.status, row.decisions.at(-1).why], ["open", "hosts"]);
  row = rejected("not_relevant");
  for (const k of [7, 8, 9]) M.mergeHit(row, hit("grader_counterparty", `coverage:${k}`, "f.example.com"), iso(), counts);
  assert.equal(row.status, "rejected", "copies on one host count once");
  row = rejected("wrong_entity");
  M.mergeHit(row, hit("sec_201", "sec:new2"), iso(), counts);
  for (const [k, h] of [[10, "g.example.com"], [11, "h.example.com"], [12, "i.example.com"]]) M.mergeHit(row, hit("grader_counterparty", `coverage:${k}`, h), iso(), counts);
  assert.equal(row.status, "rejected", "wrong_entity never reopens");
  // Snooze: the hourly wake-up.
  const env = recEnv();
  env.DB.db.prepare(`INSERT INTO recommendations (universe_id, kind, target_key, subject, name, top_trigger, status, snooze_until, created_at, last_seen_at)
    VALUES ('u1', 'entity', 'synthco a', 'TST', 'Synthco A', 'aux_entity', 'snoozed', ?, ?, ?), ('u1', 'entity', 'synthco b', 'TST', 'Synthco B', 'aux_entity', 'snoozed', ?, ?, ?)`)
    .run(ago(HOUR), ago(DAY), ago(DAY), iso(NOW + DAY), ago(DAY), ago(DAY));
  await tick(env);
  assert.deepEqual(recs(env).map((r) => [r.name, r.status]), [["Synthco A", "open"], ["Synthco B", "snoozed"]]);
  assert.equal(recs(env)[0].decisions.at(-1).action, "wake");
});

// --- R6 renames ------------------------------------------------------------------------------------------------
async function renameRun(names) {
  const env = recEnv();
  await tick(env); // the first run sets the items cursor
  let at = NOW;
  const out = [];
  for (const [k, n] of names.entries()) {
    item(env, { source_key: "edgar_tst", ticker: "TST", url: `${F.SEC_DIR(F.ACC(10 + k))}tst-8k.htm`, title: `${n}: 8-K filed 2026-03-0${k + 1}` });
    at += HOUR;
    out.push(await tick(env, { at }));
  }
  return { env, out };
}
test("R6: a filer rename makes one alias row; a state tag, an equal name and a same-key rename make none", async () => {
  const a = await renameRun(["Old Widget Corp", "New Widget Inc."]);
  const rows = recs(a.env);
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].kind, rows[0].target_key, rows[0].subject, rows[0].top_trigger], ["alias", "alias:old widget", "TST", "rename"]);
  assert.deepEqual(rows[0].proposal.ids, [{ kind: "alias", value: "OLD WIDGET CORP", qualifier: { from: "former_name", to: "2026-03-02" } }, { kind: "legal_name", value: "New Widget Inc." }]);
  assert.equal(rows[0].proposal.renamed_to, "New Widget Inc.");
  assert.equal(JSON.parse(F.meta(a.env, "rec_filer_names"))["1"], "NEW WIDGET INC");
  const b = await renameRun(["Widget Robotics Inc.", "Widget Robotics Inc. /DE/", "Widget Robotics Inc"]);
  assert.equal(recs(b.env).length, 0, "an EDGAR state tag and punctuation are not renames");
  const c = await renameRun(["Widget Holdings Inc.", "Widget Inc."]);
  assert.equal(recs(c.env).length, 0);
  assert.equal(c.out.at(-1).rename_same_key, 1);
});

// --- R7 repeated rivals ------------------------------------------------------------------------------------------
async function rivalRun(rows, { u2 = false } = {}) {
  const env = recEnv();
  if (u2) env.DB.db.prepare("INSERT INTO universes (id, label, created_at) VALUES ('u2', 'second', ?)").run(iso());
  for (const r of rows) {
    const id = auxItem(env, { url: `https://${r.host}/a/${Math.random().toString(36).slice(2)}`, nm_first_seen: ago(r.age ?? HOUR) });
    auxGrade(env, id, { entity: r.entity ?? "Synthco Rival Systems", score: r.score, reads: [{ ticker: "TST", direction: r.dir ?? "-" }], universe: r.u ?? "u1" });
  }
  await tick(env);
  return env;
}
test("R7: an unlisted entity named in media from 2 distinct hosts in 14 days, a grade 50+, makes one relationship row", async () => {
  let env = await rivalRun([{ host: "one.example.com", score: 55 }, { host: "two.example.com", score: 40 }]);
  const rows = recs(env);
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].name, rows[0].kind, rows[0].subject, rows[0].top_trigger, rows[0].proposal.edge.kind, rows[0].proposal.rival_hint],
    ["Synthco Rival Systems", "entity", "TST", "repeated_rival", "relationship", true], "rival is the owner's pick only");
  assert.deepEqual(rows[0].hosts.sort(), ["one.example.com", "two.example.com"]);
  env = await rivalRun([{ host: "one.example.com", score: 55 }, { host: "one.example.com", score: 60 }]);
  assert.equal(recs(env).length, 0, "one host");
  env = await rivalRun([{ host: "one.example.com", score: 55 }, { host: "two.example.com", score: 60, age: 20 * DAY }]);
  assert.equal(recs(env).length, 0, "20 days apart");
  env = await rivalRun([{ host: "one.example.com", score: 55, entity: "Industry media" }, { host: "two.example.com", score: 60, entity: "Industry media" }]);
  assert.equal(recs(env).length, 0, "a placeholder");
  env = await rivalRun([{ host: "one.example.com", score: 45 }, { host: "two.example.com", score: 40 }]);
  assert.equal(recs(env).length, 0, "no grade 50+");
  env = await rivalRun([{ host: "one.example.com", score: 55 }, { host: "two.example.com", score: 60 }], { u2: true });
  assert.equal(recs(env, "u2").length, 0, "a u1 grade makes no u2 row");
});

// --- R8 civic places --------------------------------------------------------------------------------------------
test("R8: a place in titles from 2 distinct hosts makes a legistar row with 3 slugs; an existing client and a single sighting make none", async () => {
  const run = async ({ client = false, hosts = ["one.example.com", "two.example.com"] } = {}) => {
    const env = recEnv();
    if (client) env.NEWS.db.prepare("INSERT INTO source_state (key, fail_count) VALUES ('legistar_exampleville', 0)").run();
    for (const h of hosts) item(env, { url: `https://${h}/n/${Math.random().toString(36).slice(2)}`, title: "City of Exampleville council approves TST body cameras", nm_first_seen: ago(2 * DAY) });
    await tick(env);
    return env;
  };
  let env = await run();
  const rows = recs(env);
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].kind, rows[0].target_key, rows[0].name, rows[0].subject, rows[0].proposal.slugs],
    ["legistar", "legistar:exampleville", "Exampleville", "TST", ["exampleville", "cityofexampleville", "examplevillecounty"]]);
  assert.equal(rows[0].probe_state, "todo", "a Legistar probe applies");
  env = await run({ client: true });
  assert.equal(recs(env).length, 0, "an existing client");
  env = await run({ hosts: ["one.example.com"] });
  assert.equal(recs(env).length, 0, "seen once");
  // A fan-out client listed in news-monitor's register_state is existing too.
  env = recEnv();
  env.NEWS.db.prepare("INSERT INTO register_state (source_key, subject, field, value, updated_at) VALUES ('legistar_fanout', '_', 'state', ?, ?)")
    .run(JSON.stringify({ clients: { exampleville: { ok: "2026-03-01" } } }), iso());
  for (const h of ["one.example.com", "two.example.com"]) item(env, { url: `https://${h}/n/x`, title: "Exampleville City Council votes on TST", nm_first_seen: ago(DAY) });
  await tick(env);
  assert.equal(recs(env).length, 0);
});

// --- R9 register nominees -----------------------------------------------------------------------------------------
test("R9: nominations become entity rows (organisations only); TxDMV operators the registry does not know are looked up by register name; news-monitor-db sees SELECTs only", async () => {
  const env = recEnv();
  const reg = await F.syncRegistry(env);
  const nm = env.NEWS.db;
  const add = (key, rec, ticker, label, reason, basis = "nominate", matched = 0) => nm.prepare(`INSERT INTO item_matches (source_key, record_id, ticker, matched, basis, reason, label, first_seen)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(key, rec, ticker, matched, basis, reason, label, iso());
  add("fmcsa_inspections", "nominate:customer:tst:example shipper llc", "TST", "Example Shipper LLC", "customer");
  add("fmcsa_inspections", "rec-1", "TST", "Example Shipper LLC", "matched", "item", 1);
  add("fmcsa_inspections", "nominate:customer:tst:jane example", "TST", "Jane Example", "customer");
  add("fmcsa_inspections", "nominate:customer:tst:url", "TST", "https://example.com/x Logistics", "customer");
  add("fmcsa_census", "nominate:rival:-:4000001", null, "Example Carrier", "rival");
  const sp = (subject, ticker) => nm.prepare(`INSERT INTO series_points (series, subject, period, value, source_key, ticker, observed_at, updated_at)
    VALUES ('txdmv_av_vehicles', ?, '2026-02', 1, 'txdmv_av_authorizations', ?, ?, ?)`).run(subject, ticker, iso(), iso());
  for (const s of ["_companies", "_total", "UNNAMED", "EXAMPLE AV #2", "Tstatlas Freight LLC"]) sp(s, s === "Tstatlas Freight LLC" ? "TST" : null);
  const looked = [];
  const spy = { ...reg, resolveRegisterName: (r, n) => { looked.push([r, n]); return reg.resolveRegisterName(r, n); } };
  const raw = env.NEWS;
  const news = recorded(raw);
  env.NEWS = news;
  const r = await tick(env, { reg: spy });
  env.NEWS = raw;
  assert.deepEqual(looked, [["txdmv", "EXAMPLE AV"], ["txdmv", "Tstatlas Freight LLC"]], "pseudo-subjects and suffixes dropped");
  const rows = recs(env);
  const shipper = rows.find((x) => x.name === "Example Shipper LLC");
  assert.deepEqual([shipper.kind, shipper.subject, shipper.top_trigger, shipper.proposal.edge.kind], ["entity", "TST", "register_nominee", "customer"]);
  const carrier = rows.find((x) => x.name === "Example Carrier");
  assert.deepEqual([carrier.proposal.ids, carrier.proposal.edge.kind], [[{ kind: "usdot", value: "4000001" }], "relationship"]);
  const av = rows.find((x) => x.name === "EXAMPLE AV");
  assert.deepEqual([av.kind, av.proposal.ids, av.proposal.watch_from], ["entity", [{ kind: "register_name", value: "EXAMPLE AV", scope: "txdmv" }], ["TST"]]);
  assert.equal(rows.length, 3);
  assert.equal(r.person_like_drops, 1);
  assert.equal(r.bad_names, 1);
  // W-RE2-11
  assert.ok(news.log.length >= 5);
  for (const [sql] of news.log) assert.match(String(sql), /^\s*SELECT\b/, String(sql));
  assert.equal(news.counted.batch, 0);
});

// --- R10 universes -----------------------------------------------------------------------------------------------
test("R10: fact triggers go to every universe covering the ticker, grade triggers only to the grade's; every recommendations read and update binds universe_id", async () => {
  const env = recEnv();
  env.DB.db.prepare("INSERT INTO universes (id, label, created_at) VALUES ('u2', 'second', ?)").run(iso());
  env.NEWS.db.prepare(`INSERT INTO item_matches (source_key, record_id, ticker, matched, basis, reason, label, first_seen)
    VALUES ('govinfo_committee_reports', 'nominate:watch:tst:example agency', 'TST', 0, 'nominate', 'watch', 'Example Agency', ?)`).run(iso());
  for (const h of ["one.example.com", "two.example.com"]) {
    const id = auxItem(env, { url: `https://${h}/a/x`, nm_first_seen: ago(HOUR) });
    auxGrade(env, id, { entity: "Synthco Rival Systems", score: 60, reads: [{ ticker: "TST", direction: "-" }] });
  }
  await tick(env, { universesOf: () => ["u1", "u2"] });
  assert.deepEqual(recs(env, "u1").map((r) => r.name).sort(), ["Example Agency", "Synthco Rival Systems"]);
  assert.deepEqual(recs(env, "u2").map((r) => r.name), ["Example Agency"], "no grade-derived row in u2");
  // The route's universe comes from the caller, never the query.
  const g = await call(env, "GET", "/v1/recs?universe_id=u2&status=open");
  assert.equal(g.status, 200);
  assert.deepEqual(g.body.recommendations.map((r) => r.name).sort(), ["Example Agency", "Synthco Rival Systems"]);
  assert.equal(g.body.counts.open, 2);
  // Static scan: every SELECT or UPDATE on recommendations in recommend.js binds universe_id.
  const src = readFileSync(new URL("../worker/src/recommend.js", import.meta.url), "utf8");
  const stmts = [...src.matchAll(/`([^`]*\b(?:FROM|UPDATE) recommendations\b[^`]*)`/g), ...src.matchAll(/"([^"]*\b(?:FROM|UPDATE) recommendations\b[^"]*)"/g)].map((m) => m[1]);
  assert.ok(stmts.length >= 6, String(stmts.length));
  for (const s of stmts) assert.match(s, /universe_id = \?/, s);
});

// --- W-RE2-3 owner raises ------------------------------------------------------------------------------------------
test("W-RE2-3: an owner raise captured by raise-examples on an aux item whose named entity is unknown makes an owner_grade row; the entity's own channel makes none", async () => {
  const env = recEnv({ RAISE_EXAMPLES: "record" });
  const a = auxItem(env, { source_key: "syn_media", entity_key: "syn_media", title: "Synthco Arms wins a synthetic order" });
  const ga = auxGrade(env, a, { entity: "Synthco Arms", score: 60 });
  const b = auxItem(env, { source_key: "synthco_own", entity_key: "synthco_own", entity_name: "Synthco Own", status: "private", title: "Synthco Own news" });
  const gb = auxGrade(env, b, { entity: "Synthco Own", score: 50 });
  for (const [id, g] of [[a, ga], [b, gb]]) {
    env.DB.db.prepare("INSERT INTO aux_feedback (item_id, grade_id, label, note, created_at) VALUES (?, ?, 'high', NULL, ?)").run(id, g, ago(HOUR));
  }
  await raiseExamplesTick(env, { now: NOW });
  const kept = env.DB.rows("SELECT subject, subject_name, source_key FROM raise_examples ORDER BY id");
  assert.deepEqual(kept.map((r) => r.subject), ["syn_media", "synthco_own"], "the aux subject is the item's entity key");
  await tick(env);
  const rows = recs(env);
  assert.deepEqual(rows.map((r) => [r.name, r.top_trigger, r.subject]), [["Synthco Arms", "owner_grade", ""]]);
  assert.equal(F.meta(env, "rec_cursor_owner"), String(env.DB.rows("SELECT MAX(id) AS id FROM raise_examples")[0].id));
});

test("recall_missed: missed 8-Ks of the recall check are queued for the SEC reader, once, and never one already done", async () => {
  const env = recEnv();
  const add = (acc, status, form = "8-K") => env.DB.db.prepare(`INSERT INTO recall_filings (universe_id, accession, cik, ticker, form, family, filed, status, week, checked_at)
    VALUES ('u1', ?, 1, 'TST', ?, 'current', '2026-03-02', ?, '2026-03-02', ?)`).run(acc, form, status, iso());
  add(F.ACC(1), "missed");
  add(F.ACC(2), "collected_only");
  add(F.ACC(3), "stored");
  add(F.ACC(4), "missed", "10-Q");
  add(F.ACC(5), "missed");
  env.DB.db.prepare("INSERT INTO sec_seed_done (accession, cik, outcome, at) VALUES (?, '1', 'read', ?)").run(F.ACC(5), iso());
  const r = await tick(env);
  assert.equal(r.queued, 2);
  const q = JSON.parse(F.meta(env, "rec_sec_seed"));
  assert.deepEqual(q.map((e) => [e.accession, e.from, e.items]), [[F.ACC(1), "recall", null], [F.ACC(2), "recall", null]]);
  const again = await tick(env, { at: NOW + HOUR });
  assert.equal(again.queued, 0);
  assert.equal(JSON.parse(F.meta(env, "rec_sec_seed")).length, 2);
});

// --- W-RE2-7, W-RE2-8, W-RE2-10, W-RE2-12 ---------------------------------------------------------------------------
async function cron(env, at = Date.UTC(2026, 0, 4, 15, 0)) {
  const lines = [], sql = [];
  const raw = env.DB;
  env.DB = { db: raw.db, rows: (...a) => raw.rows(...a), exec: (s) => raw.exec(s), prepare: (s) => { sql.push(s); return raw.prepare(s); }, batch: (s) => raw.batch(s) };
  const { log, warn, error } = console;
  const realFetch = globalThis.fetch;
  console.log = (label) => lines.push(String(label));
  console.warn = (label) => lines.push(`warn ${label}`);
  console.error = (label) => lines.push(`error ${label}`);
  globalThis.fetch = async () => new Response("offline", { status: 404 });
  try {
    const waits = [];
    await worker.scheduled({ cron: "*/5 * * * *", scheduledTime: at }, env, { waitUntil: (p) => waits.push(p) });
    await Promise.all(waits);
  } finally {
    Object.assign(console, { log, warn, error });
    globalThis.fetch = realFetch;
    env.DB = raw;
  }
  return { lines, sql };
}

test("W-RE2-7: RECS unset, off or not exactly on: 0 D1 calls and no log line", async () => {
  for (const v of [undefined, "off", "On", "on ", "1", "true"]) {
    const env = recEnv({ RECS: v, CONTACT_EMAIL: undefined });
    candidate(env);
    const raw = env.DB;
    env.DB = recorded(raw);
    assert.deepEqual(await M.recommendTick(env, { now: NOW }), { ran: false });
    assert.deepEqual(env.DB.counted, { prepare: 0, batch: 0 }, String(v));
    env.DB = raw;
    const { lines, sql } = await cron(env);
    assert.ok(!lines.some((l) => /recommend/.test(l)), String(v));
    assert.ok(!sql.some((s) => /recommendations|feed_probes|sec_seed_done|\brec_/.test(s)), String(v));
  }
});

test("W-RE2-8: the stage runs after entity tags and before the intake stages, and logs one line with RECS=on", async () => {
  const env = recEnv({ ENTITY_TAGS: "on", CONTACT_EMAIL: undefined });
  await F.syncRegistry(env);
  item(env, { title: "Tstco Innovation, Inc. reports", url: "https://news.example.com/r/1" });
  candidate(env);
  const { lines } = await cron(env);
  const order = lines.filter((l) => !l.startsWith("warn") && !l.startsWith("error"));
  assert.deepEqual(order.slice(-3), ["sec parties", "entity tags", "recommend"]);
  assert.ok(recs(env).length >= 1);
});

test("W-RE2-10: a tick with RECS=on leaves the item, grade, label, delivery, incident, candidate and subsidiary tables deep-equal", async () => {
  const env = recEnv();
  const reg = await F.syncRegistry(env);
  candidate(env);
  const i1 = item(env, { title: "City of Exampleville council approves TST body cameras", url: "https://one.example.com/x", nm_first_seen: ago(DAY) });
  item(env, { title: "City of Exampleville council approves TST body cameras", url: "https://two.example.com/x", nm_first_seen: ago(DAY) });
  env.DB.db.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, flags, confidence, read_source, graded_at)
    VALUES (?, 'TST', 'run-1', 'r-test', 'm', 70, 'digest', 'why', '[]', 0.8, 1, ?)`).run(i1, iso());
  for (const h of ["one.example.com", "two.example.com"]) {
    const id = auxItem(env, { url: `https://${h}/a/y` });
    const g = auxGrade(env, id, { entity: "Synthco Rival Systems", score: 60, reads: [{ ticker: "TST", direction: "+" }] });
    env.DB.db.prepare("INSERT INTO aux_feedback (item_id, grade_id, label, created_at) VALUES (?, ?, 'high', ?)").run(id, g, iso());
  }
  env.DB.db.prepare("INSERT INTO sec_subsidiaries (cik, ticker, names, item_id, filed, updated_at) VALUES ('1', 'TST', '[]', 1, '2026-01-01', ?)").run(iso());
  const TABLES = ["items", "aux_items", "grades", "aux_grades", "feedback", "aux_feedback", "raise_examples", "deliveries", "incidents", "expansion_candidates", "sec_subsidiaries"];
  const snap = () => Object.fromEntries(TABLES.map((t) => [t, env.DB.rows(`SELECT * FROM ${t} ORDER BY rowid`)]));
  const before = snap();
  const r = await tick(env, { reg });
  assert.equal(r.ran, true);
  assert.ok(recs(env).length >= 3);
  assert.deepEqual(snap(), before);
});

test("W-RE2-12: each RE2 route answers 409 'recommendations are off' with 0 D1 calls when RECS is unset or off; with RECS=on it reaches its handler", async () => {
  const routes = [["GET", "/v1/recs", undefined, "app"], ["POST", "/v1/admin/recs/sec-seed", { dry_run: "x" }, "admin"], ["POST", "/v1/admin/recs/probe", { kind: "nope" }, "admin"]];
  for (const v of [undefined, "off"]) {
    for (const [m, p, b, role] of routes) {
      const env = recEnv({ RECS: v });
      const raw = env.DB;
      env.DB = recorded(raw);
      const r = await call(env, m, p, b, role);
      assert.equal(r.status, 409, `${p} ${v}`);
      assert.deepEqual(r.body, { error: "recommendations are off" });
      assert.deepEqual(env.DB.counted, { prepare: 0, batch: 0 }, `${p} ${v}`);
    }
  }
  const env = recEnv();
  assert.equal((await call(env, "GET", "/v1/recs")).status, 200);
  assert.equal((await call(env, "POST", "/v1/admin/recs/sec-seed", { dry_run: "x" }, "admin")).status, 400);
  assert.equal((await call(env, "POST", "/v1/admin/recs/probe", { kind: "nope" }, "admin")).status, 400);
  for (const [m, p, b] of routes) assert.equal((await call(env, m, p, b, "grader")).status, 403, `${p} grader`);
  assert.equal((await call(env, "POST", "/v1/admin/recs/probe", { kind: "nope" }, "app")).status, 403, "admin only");
});

test("GET /v1/recs: whitelisted status and kind, strongest first, counts by status; an unknown status is refused before any query", async () => {
  const env = recEnv();
  const add = (name, strength, status = "open", kind = "entity") => env.DB.db.prepare(`INSERT INTO recommendations (universe_id, kind, target_key, subject, name, top_trigger,
    strength, status, created_at, last_seen_at) VALUES ('u1', ?, ?, 'TST', ?, 'aux_entity', ?, ?, ?, ?)`).run(kind, name.toLowerCase(), name, strength, status, iso(), iso());
  add("Synthco A", 40); add("Synthco B", 80); add("Synthco C", 60, "rejected"); add("Exampleville", 45, "open", "legistar");
  let r = await call(env, "GET", "/v1/recs");
  assert.deepEqual(r.body.recommendations.map((x) => x.name), ["Synthco B", "Exampleville", "Synthco A"]);
  assert.deepEqual(r.body.counts, { open: 3, approved: 0, rejected: 1, snoozed: 0, known: 0 });
  r = await call(env, "GET", "/v1/recs?kind=legistar");
  assert.deepEqual(r.body.recommendations.map((x) => x.name), ["Exampleville"]);
  r = await call(env, "GET", "/v1/recs?status=rejected&limit=1");
  assert.deepEqual(r.body.recommendations.map((x) => x.name), ["Synthco C"]);
  const raw = env.DB;
  env.DB = recorded(raw);
  for (const q of ["status=nope", "kind=nope", "limit=0", "limit=x"]) assert.equal((await call(env, "GET", `/v1/recs?${q}`)).status, 400, q);
  assert.deepEqual(env.DB.counted, { prepare: 0, batch: 0 });
});

// --- Detection keeps its place when apply does not finish -----------------------------------------------------------
async function ownerRaiseEnv() {
  const env = recEnv({ RAISE_EXAMPLES: "record" });
  const a = auxItem(env, { source_key: "syn_media", entity_key: "syn_media", title: "Synthco Arms wins a synthetic order" });
  const g = auxGrade(env, a, { entity: "Synthco Arms", score: 60 });
  env.DB.db.prepare("INSERT INTO aux_feedback (item_id, grade_id, label, note, created_at) VALUES (?, ?, 'high', NULL, ?)").run(a, g, ago(HOUR));
  await raiseExamplesTick(env, { now: NOW });
  return env;
}
test("an apply cut by the detection deadline, or failing, commits no cursor or mark: the owner raise is written on the next pass, and the cut tick is logged", async () => {
  // The registry read during owner_grade outlasts the 8 s detection deadline.
  let env = await ownerRaiseEnv();
  const realNow = Date.now;
  let r;
  try {
    r = await tick(env, { reg: () => { const t = realNow(); Date.now = () => t + M.REC_MS + 1_000; return null; } });
  } finally { Date.now = realNow; }
  assert.equal(r.parts.owner_grade, 1);
  assert.equal(r.parts.apply, "deadline");
  assert.equal(r.ran, true, "a cut tick is logged");
  assert.equal(recs(env).length, 0);
  for (const k of ["rec_cursor_owner", "rec_hourly_at", "rec_daily_at", "rec_mirror_sig", "rec_cursor_items"]) assert.equal(meta(env, k), null, k);
  await tick(env, { at: NOW + HOUR });
  assert.deepEqual(recs(env).map((x) => [x.name, x.top_trigger]), [["Synthco Arms", "owner_grade"]]);
  // The recommendations batch fails once.
  env = await ownerRaiseEnv();
  const raw = env.DB;
  let thrown = 0;
  env.DB = { db: raw.db, rows: (...a) => raw.rows(...a), exec: (s) => raw.exec(s), prepare: (s) => raw.prepare(s),
    batch: (stmts) => {
      if (!thrown && stmts.some((s) => /INSERT INTO recommendations/.test(String(s.sql ?? "")))) { thrown++; throw new Error("D1 overloaded"); }
      return raw.batch(stmts);
    } };
  r = await tick(env);
  env.DB = raw;
  assert.deepEqual(r.errors, ["apply: D1 overloaded"]);
  assert.equal(meta(env, "rec_cursor_owner"), null);
  await tick(env, { at: NOW + HOUR });
  assert.deepEqual(recs(env).map((x) => [x.name, x.top_trigger]), [["Synthco Arms", "owner_grade"]]);
});

test("a first pass whose apply is cut keeps the rename baseline: filings ingested before the next pass are still scanned for renames", async () => {
  const env = await ownerRaiseEnv();
  const base = item(env, { title: "Synthetic item before the baseline" });
  const raw = env.DB;
  let thrown = 0;
  env.DB = { db: raw.db, rows: (...a) => raw.rows(...a), exec: (s) => raw.exec(s), prepare: (s) => raw.prepare(s),
    batch: (stmts) => {
      if (!thrown && stmts.some((s) => /INSERT INTO recommendations/.test(String(s.sql ?? "")))) { thrown++; throw new Error("D1 overloaded"); }
      return raw.batch(stmts);
    } };
  const r = await tick(env);
  env.DB = raw;
  assert.deepEqual(r.errors, ["apply: D1 overloaded"]);
  assert.equal(meta(env, "rec_cursor_owner"), null, "the cursors that stand for hits are kept back");
  assert.equal(meta(env, "rec_cursor_items"), String(base), "the first rename baseline stands for no hit and is kept");
  item(env, { source_key: "edgar_tst", ticker: "TST", url: `${F.SEC_DIR(F.ACC(30))}tst-8k.htm`, title: "Old Widget Corp: 8-K filed 2026-03-01" });
  await tick(env, { at: NOW + HOUR });
  item(env, { source_key: "edgar_tst", ticker: "TST", url: `${F.SEC_DIR(F.ACC(31))}tst-8k.htm`, title: "New Widget Inc.: 8-K filed 2026-03-02" });
  await tick(env, { at: NOW + 2 * HOUR });
  assert.ok(recs(env).some((x) => x.target_key === "alias:old widget" && x.top_trigger === "rename"), JSON.stringify(recs(env).map((x) => x.target_key)));
});

test("recall_missed appends to the queue as stored at write time, and the seed's renames are cleared only as read: a seed run writing during the tick loses nothing", async () => {
  const env = recEnv();
  env.DB.db.prepare(`INSERT INTO recall_filings (universe_id, accession, cik, ticker, form, family, filed, status, week, checked_at)
    VALUES ('u1', ?, 1, 'TST', '8-K', 'current', '2026-03-02', 'missed', '2026-03-02', ?)`).run(F.ACC(1), iso());
  const first = [{ cik: "1", ticker: "TST", old: "Old Synthco Corp", new: "Synthco Innovation Inc.", to: "2026-02-01" }];
  const later = [...first, { cik: "1", ticker: "TST", old: "Older Synthco Corp", new: "Synthco Innovation Inc.", to: "2026-02-02" }];
  F.setMetaRow(env, "rec_seed_renames", JSON.stringify(first));
  const seeded = { cik: "1", ticker: "TST", accession: F.ACC(9), form: "8-K", items: ["2.01"], filed: "2026-03-01", primary: null, from: "seed" };
  const raw = env.DB;
  let hooked = 0;
  env.DB = { db: raw.db, rows: (...a) => raw.rows(...a), exec: (s) => raw.exec(s), prepare: (s) => raw.prepare(s),
    batch: (stmts) => {
      if (!hooked && stmts.some((s) => (s.args || []).includes("rec_sec_seed"))) {
        // A seed run finishes its queue write between the stage's reads and its meta batch.
        hooked++;
        F.setMetaRow(env, "rec_sec_seed", JSON.stringify([seeded]));
        F.setMetaRow(env, "rec_seed_renames", JSON.stringify(later));
      }
      return raw.batch(stmts);
    } };
  const r = await tick(env);
  env.DB = raw;
  assert.equal(hooked, 1);
  assert.equal(r.queued, 1);
  assert.deepEqual(JSON.parse(meta(env, "rec_sec_seed")).map((e) => [e.accession, e.from]), [[F.ACC(9), "seed"], [F.ACC(1), "recall"]]);
  assert.equal(meta(env, "rec_seed_renames"), JSON.stringify(later), "the newer list is kept for the next pass");
  assert.ok(recs(env).some((x) => x.target_key === "alias:old synthco"));
  // The merge keeps stored entries first, adds only new accessions, and replaces a value that is not a list.
  F.setMetaRow(env, "rec_sec_seed", JSON.stringify([seeded]));
  await raw.prepare(M.SQL.queueAppend).bind("rec_sec_seed", JSON.stringify([{ ...seeded, from: "recall" }, { ...seeded, accession: F.ACC(8) }])).run();
  assert.deepEqual(JSON.parse(meta(env, "rec_sec_seed")).map((e) => [e.accession, e.from]), [[F.ACC(9), "seed"], [F.ACC(8), "seed"]]);
  F.setMetaRow(env, "rec_sec_seed", "not json");
  await raw.prepare(M.SQL.queueAppend).bind("rec_sec_seed", JSON.stringify([seeded])).run();
  assert.deepEqual(JSON.parse(meta(env, "rec_sec_seed")).map((e) => e.accession), [F.ACC(9)]);
});

test("R9: a nomination with no ticker keeps its entity key as written, so a lower-case registry key resolves", async () => {
  const env = recEnv();
  const reg = await F.syncRegistry(env);
  const counts = counts0();
  const [h] = M.nominationHits("govinfo_committee_reports", [{ record_id: "nominate:mention:tstbig:example works", ticker: null, label: "Example Works Group", reason: "mention" }], counts, "u1");
  assert.equal(h.subject, "tstbig");
  assert.ok(reg.entity(h.subject), "the subject is a registry entity");
  const [t] = M.nominationHits("govinfo_committee_reports", [{ record_id: "nominate:mention:tstbig:example works", ticker: "tst", label: "Example Works Group", reason: "mention" }], counts, "u1");
  assert.equal(t.subject, "TST", "a ticker is upper case");
});

test("recall_miss: once a UTC week the recall check's worst miss class becomes one source_class row (weight 30, no registry write, nothing to probe)", async () => {
  const env = recEnv();
  let n = 0;
  const ev = (kind, status, universe = "u1") => env.DB.db.prepare(`INSERT INTO recall_events (id, ticker, event, kind, status, source, checked_at, loaded_at, universe_id)
    VALUES (?, 'TST', 'Synthetic event', ?, ?, 'syn', ?, ?, ?)`).run(`TST-${++n}`, kind, status, iso(), iso(), universe);
  ev("regulator", "missed"); ev("regulator", "missed"); ev("news", "missed"); ev("trade_press", "late"); ev("trade_press", "late"); ev("trade_press", "late");
  ev("local_government", "missed", "u2"); ev("local_government", "missed", "u2"); ev("local_government", "missed", "u2");
  const r = await tick(env);
  assert.equal(r.parts.recall_miss, 1);
  let rows = recs(env);
  assert.equal(rows.length, 1);
  const row = rows[0];
  assert.deepEqual([row.kind, row.target_key, row.subject, row.top_trigger, row.strength, row.status, row.probe_state],
    ["source_class", "source_class:regulator", "", "recall_miss", 30, "open", "none"]);
  assert.equal(row.proposal.class, "regulator");
  assert.equal(row.proposal.entity, undefined, "no registry resolution");
  assert.deepEqual(row.seen, [`recall_miss:${M.weekOf(NOW)}`]);
  assert.equal(meta(env, "rec_weekly_at"), "2026-03-16");
  // The next day of the same week reads nothing; the next week adds one evidence key.
  const next = await tick(env, { at: NOW + DAY });
  assert.equal(next.parts.recall_miss, undefined);
  assert.equal(recs(env)[0].seen.length, 1);
  await tick(env, { at: NOW + 6 * DAY });
  rows = recs(env);
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].seen, ["recall_miss:2026-03-16", "recall_miss:2026-03-23"]);
  assert.equal(M.weekOf(Date.UTC(2026, 2, 22, 23, 59)), "2026-03-16", "a Sunday belongs to the week of the Monday before");
});

test("count-only signals: the daily pass counts acquisition grades with no relation entry and product or deployment grades 60+ (items, 30 days, own universe); GET /v1/recs shows them and no row is made", async () => {
  const env = recEnv();
  const grade = (itemId, event, score, at = ago(DAY), universe = "u1") => env.DB.db.prepare(`INSERT INTO grades (item_id, ticker, rubric_version, score, band, event_type, why,
    graded_at, universe_id) VALUES (?, 'TST', 'syn', ?, 'digest', ?, 'synthetic', ?, ?)`).run(itemId, score, event, at, universe);
  const a = item(env), b = item(env), c = item(env), d = item(env), e = item(env), f = item(env);
  grade(a, "acquisition", 70); grade(a, "acquisition", 75);
  grade(b, "acquisition", 70);
  candidate(env, { seen: [`coverage:${b}`], evidence: [] });
  grade(c, "product", 65); grade(d, "deployment", 40); grade(e, "product", 80, ago(40 * DAY)); grade(f, "acquisition", 70, ago(DAY), "u2");
  let r = await call(env, "GET", "/v1/recs");
  assert.equal(r.body.signals, null, "null before a daily pass");
  await tick(env);
  const s = JSON.parse(meta(env, "rec_signals:u1"));
  assert.deepEqual(s, { at: iso(), days: 30, acquisition_no_relation: 1, product_60: 1 });
  assert.ok(recs(env).every((x) => x.candidate_id != null), "signals never become a recommendation");
  r = await call(env, "GET", "/v1/recs");
  assert.deepEqual(r.body.signals, s);
  // Each count reads only the window through the graded_at index.
  const plan = env.DB.db.prepare(`EXPLAIN QUERY PLAN ${M.SQL.signals}`).all("u1", iso()).map((x) => x.detail);
  assert.equal(plan.filter((d) => /SEARCH g USING INDEX idx_grades_graded_at/.test(d)).length, 2, plan.join(" | "));
  assert.ok(!plan.some((d) => /SCAN g\b/.test(d)), plan.join(" | "));
});

test("N4: the due-probe query is served by the partial rec_probe index, with no sort", () => {
  const env = recEnv();
  const plan = env.DB.db.prepare(`EXPLAIN QUERY PLAN ${M.SQL.due}`).all("u1", iso()).map((r) => r.detail).join(" | ");
  assert.match(plan, /USING INDEX rec_probe\b/, plan);
  assert.doesNotMatch(plan, /TEMP B-TREE/, plan);
  assert.match(M.SQL.due, /universe_id = \?1/, "the universe is still bound");
});

// --- decideCandidate's optional expected status -------------------------------------------------------------
test("decideCandidate: an expected status guards the update, so a candidate approved meanwhile is not rejected; without it the SQL is as before", async () => {
  const D = await import("../worker/src/expansion-decide.js");
  const recording = (db) => {
    const log = [];
    return { log, prepare: (sql) => { const st = db.prepare(sql); return { bind: (...a) => { log.push([sql, a.slice(1)]); return st.bind(...a); } }; } };
  };
  const status = (env, id) => env.DB.rows("SELECT status FROM expansion_candidates WHERE id = ?", id)[0].status;
  // The race: a reader saw pending, then a Tuning-page approve landed before the reject runs.
  let env = recEnv();
  let id = candidate(env);
  await D.decideCandidate(env.DB, { id, action: "approve" }, "app");
  assert.equal(status(env, id), "approved");
  let r = await D.decideCandidate(env.DB, { id, action: "reject", reason: "not_relevant", expect: "pending" }, "app");
  assert.equal(r.ok, false);
  assert.match(r.error, /changed meanwhile/);
  assert.equal(status(env, id), "approved", "the approval stands");
  // The approve lands between decideCandidate's own read and its update: the update's guard holds.
  env = recEnv();
  id = candidate(env);
  const db = env.DB;
  let flipped = false;
  const racy = { prepare: (sql) => {
    const st = db.prepare(sql);
    return { bind: (...a) => { const b = st.bind(...a); return { first: async () => { const row = await b.first(); if (!flipped) { flipped = true; db.db.prepare("UPDATE expansion_candidates SET status = 'approved' WHERE id = ?").run(id); } return row; }, run: () => b.run() }; } };
  } };
  r = await D.decideCandidate(racy, { id, action: "reject", reason: "not_relevant", expect: "pending" }, "app");
  assert.equal(r.ok, false);
  assert.match(r.error, /changed meanwhile/);
  assert.equal(status(env, id), "approved");
  // A matching expected status decides as usual.
  env = recEnv();
  id = candidate(env);
  r = await D.decideCandidate(env.DB, { id, action: "reject", reason: "not_relevant", expect: "pending" }, "app");
  assert.deepEqual([r.ok, r.status, r.was], [true, "rejected", "pending"]);
  // No expected status: the same statements and binds as before (the expansion route's path).
  env = recEnv();
  id = candidate(env);
  const rec = recording(env.DB);
  r = await D.decideCandidate(rec, { id, action: "reject", reason: "not_relevant" }, "app");
  assert.equal(r.ok, true);
  assert.deepEqual(rec.log.map(([sql]) => sql), ["SELECT id, status, tickers, decisions FROM expansion_candidates WHERE id = ?",
    "UPDATE expansion_candidates SET status = ?, decisions = json_insert(decisions, '$[#]', json(?)) WHERE id = ? AND status = ?"]);
  assert.deepEqual(rec.log[1][1].slice(1), [id, "pending"]);
});
