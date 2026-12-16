// Phase 4 recommendations: the SEC look-back seed (worker/src/rec-sec-seed.js) and its drain in
// sec-parties.js (RECS=on only). R16, W-RE2-4 (the copied CIK pick), W-RE2-4b (the copied meta keys),
// W-RE2-5 (the lease), the drain's accession sightings and the item_id 0 EX-21 baseline.
// Synthetic only: ticker TST, CIK 0000000001, /Archives/edgar/data/1/ URLs, .test hosts.
import test from "node:test";
import assert from "node:assert/strict";
import * as F from "./helpers/rec-fixtures.js";

const { NOW, DAY, HOUR, iso, recEnv, recs, fetchStub, withFetch, COVERED_SYN, ACC, SEC_DIR } = F;
const S = await import("../worker/src/rec-sec-seed.js");
const SP = await import("../worker/src/sec-parties.js");
const RS = await import("../worker/src/recall-standing.js");
const M = await import("../worker/src/recommend.js");
const P = await import("../worker/src/rec-probes.js");
const { COVERED_NAMES } = await import("../worker/src/rubric.generated.js");

const SUBS = `https://data.sec.gov/submissions/CIK${F.CIK}.json`;
const dashed = (acc) => `${acc.slice(0, 10)}-${acc.slice(10, 12)}-${acc.slice(12)}`;
const INDEX = (acc) => `${SEC_DIR(acc)}${dashed(acc)}-index.htm`;
const day = (n) => iso(NOW - n * DAY).slice(0, 10);
const submissions = (filings, formerNames = []) => JSON.stringify({ cik: "1", name: "Synthco Innovation Inc.", formerNames, filings: { recent: {
  accessionNumber: filings.map((f) => dashed(f.acc)), filingDate: filings.map((f) => f.filed), form: filings.map((f) => f.form),
  items: filings.map((f) => f.items ?? ""), primaryDocument: filings.map((f) => f.primary ?? "doc.htm") } } });
const FILINGS = [
  { acc: ACC(1), form: "8-K", items: "2.01,9.01", filed: day(100), primary: "tst-8k.htm" },
  { acc: ACC(2), form: "8-K", items: "8.01", filed: day(10) },
  { acc: ACC(3), form: "8-K", items: "1.01", filed: day(400) },
  { acc: ACC(4), form: "10-K", items: "", filed: day(50), primary: "tst-10k.htm" },
  { acc: ACC(7), form: "10-K", items: "", filed: day(300) },
];
const indexPage = (rows) => `<html><body><table class="tableFile">
<tr><th>Seq</th><th>Description</th><th>Document</th><th>Type</th><th>Size</th></tr>
${rows.map(([type, file, desc = type], k) => `<tr><td>${k + 1}</td><td>${desc}</td><td><a href="${file}">${file.split("/").pop()}</a></td><td>${type}</td><td>100</td></tr>`).join("\n")}
</table></body></html>`;
const doc = (acc, f) => `/Archives/edgar/data/1/${acc}/${f}`;
const PAGES = {
  [SUBS]: { body: submissions(FILINGS, [{ name: "Old Synthco Corp", from: day(900), to: day(30) }, { name: "Ancient Synthco Corp", from: day(2000), to: day(500) },
    { name: "Synthco Innovation, Inc.", from: day(800), to: day(20) }]), type: "application/json" },
  [INDEX(ACC(1))]: indexPage([["8-K", doc(ACC(1), "tst-8k.htm")], ["EX-99.1", doc(ACC(1), "tst-ex99.htm")]]),
  [`${SEC_DIR(ACC(1))}tst-8k.htm`]: "<p>Item 2.01 Completion of Acquisition or Disposition of Assets.</p><p>On March 2, 2026, the Company completed the acquisition of all of the outstanding shares of Synthco Robotics, Inc., a Delaware corporation.</p><p>Item 9.01 Financial Statements and Exhibits.</p>",
  [`${SEC_DIR(ACC(1))}tst-ex99.htm`]: '<p>About Synthco Robotics</p><p>Synthco Robotics builds synthetic arms. <a href="https://www.synthcorobotics.test/">www.synthcorobotics.test</a></p>',
  [INDEX(ACC(4))]: indexPage([["10-K", doc(ACC(4), "tst-10k.htm")], ["EX-21.1", doc(ACC(4), "tst-ex21.htm")], ["EX-10.1", doc(ACC(4), "tst-ex10.htm"), "Supply agreement"]]),
  [`${SEC_DIR(ACC(4))}tst-ex21.htm`]: "<p>SUBSIDIARIES</p><p>Synthco Sub One LLC Delaware</p><p>Synthco Sub Two Ltd. Ireland</p>",
};
const env0 = (over = {}) => recEnv(over);
const seed = (env, body, opts = {}) => S.recSecSeedRoute(env, body, F.WHO, { now: NOW, covered: COVERED_SYN, ...opts }).then(async (r) => ({ status: r.status, body: await r.json() }));
function secItem(env, acc, over = {}) {
  return F.item(env, { source_key: "edgar_tst", ticker: "TST", url: `${SEC_DIR(acc)}tst-8k.htm`, title: "Synthco Innovation Inc.: 8-K [Items 2.01, 9.01] filed 2025-12-08", ...over });
}

test("W-RE2-4b: the copied meta keys equal sec-parties.js's", () => {
  assert.equal(S.SEC_PAUSE_META, SP.PAUSE_META);
  assert.equal(P.SEC_PAUSE_META, SP.PAUSE_META, "the probes' copy too");
  assert.equal(S.SEC_SEED_META, SP.SEED_META);
});

test("the SEC sources of a catalog: edgar_ with a name's letters, or with a CIK as a private copy's keys have it", () => {
  const sources = { edgar_tst: "TST", edgar_1234: "TST", unusual: "TST", edgar_: "TST", edgar_tst_x: "TST", tst_news: "TST", src_edgar_1: "TST" };
  assert.deepEqual(S.secSourcesOf({ sources }).map(([k]) => k), ["edgar_1234", "edgar_tst", "unusual"]);
});

test("W-RE2-4: the copied CIK pick equals recall-standing.js coveredCiks on a synthetic database", async () => {
  const env = env0();
  const covered = { tickers: ["TST", "TS2", "TSTX"], sources: { edgar_tst: "TST", edgar_tsb: "TS2", edgar_tsx: "TSTX", edgar_none: "TSTX", tst_news: "TST" } };
  let n = 0;
  const add = (src, cik, count) => { for (let k = 0; k < count; k++, n++) F.item(env, { source_key: src, url: `https://www.sec.gov/Archives/edgar/data/${cik}/${ACC(n)}/x${n}.htm` }); };
  add("edgar_tst", 1, 4);
  add("edgar_tsb", 1, 2);
  for (let k = 0; k < 45; k++) F.item(env, { source_key: "edgar_tsx", url: `https://example.com/not-sec/${k}` });
  const mine = await S.coveredCiks(env.DB, covered);
  const theirs = await RS.coveredCiks(env.DB, covered);
  assert.deepEqual(mine, theirs);
  assert.deepEqual([...mine.ciks], [[1, "TS2"]]);
  assert.deepEqual(mine.noCik, ["edgar_none", "edgar_tsx"]);
});

test("R16: a dry run lists the 1.01/2.01 8-Ks within days and the newest 10-K, writes nothing; the real run queues them all in rec_sec_seed with the zenith item where there is one", async () => {
  const env = env0();
  const present = secItem(env, ACC(1));
  F.setMetaRow(env, "sec_parties_seed", "[18]");
  const stub = fetchStub(PAGES);
  const raw = env.DB;
  env.DB = F.recorded(raw);
  const dry = await withFetch(stub, () => seed(env, { dry_run: true, days: 365 }));
  env.DB = raw;
  assert.equal(dry.status, 200);
  assert.deepEqual(stub.calls.map((c) => c.url), [SUBS], "the submissions JSON only");
  assert.match(stub.calls[0].headers.accept, /application\/json/);
  assert.deepEqual(dry.body.accessions.map((a) => [a.accession, a.form, a.in_zenith]), [[ACC(1), "8-K", true], [ACC(4), "10-K", false]]);
  assert.deepEqual([dry.body.ciks, dry.body.filings_8k, dry.body.tenk, dry.body.in_zenith, dry.body.queued], [1, 1, 1, 1, 2]);
  assert.deepEqual(dry.body.renames, [{ ticker: "TST", old: "Old Synthco Corp", new: "Synthco Innovation Inc.", to: day(30) }], "an old name and an equal name are left out");
  assert.ok(!env.DB.inner && !F.meta(env, "rec_sec_seed"), "a dry run writes nothing");
  assert.equal(F.meta(env, "sec_refresh_until"), null, "the lease is given back");
  const real = await withFetch(fetchStub(PAGES), () => seed(env, { dry_run: false, days: 365 }));
  assert.equal(real.status, 200);
  const q = JSON.parse(F.meta(env, "rec_sec_seed"));
  assert.deepEqual(q.map((e) => [e.accession, e.form, e.items, e.item_id ?? null, e.from]), [[ACC(1), "8-K", ["2.01", "9.01"], present, "seed"], [ACC(4), "10-K", null, null, "seed"]]);
  assert.equal(F.meta(env, "sec_parties_seed"), "[18]", "the live pass's seed key is never written");
  assert.deepEqual(JSON.parse(F.meta(env, "rec_seed_renames")).map((r) => [r.cik, r.old]), [["1", "Old Synthco Corp"]]);
  assert.equal(JSON.parse(F.meta(env, "rec_filer_names"))["1"], "SYNTHCO INNOVATION INC");
  assert.ok(F.meta(env, "rec_touched_at"));
  const audit = env.DB.rows("SELECT action, target_kind, after_json FROM audit_log");
  assert.deepEqual(audit.map((a) => a.action), ["rec_seed"]);
  assert.deepEqual(JSON.parse(audit[0].after_json), { days: 365, ciks: 1, filings_8k: 1, tenk: 1, queued: 2, more: 0, renames: 1, stopped: null });
  // The renames reach the recommender as alias rows (the seed's look-back: history).
  await M.recommendTick(env, { now: NOW, deps: { covered: COVERED_SYN, reg: null } });
  const alias = recs(env).find((r) => r.kind === "alias");
  assert.deepEqual([alias.target_key, alias.subject, alias.history], ["alias:old synthco", "TST", 1]);
  assert.equal(F.meta(env, "rec_seed_renames"), null);
});

test("R16: the drain (RECS=on) reads 2 queued filings a tick: the 8-K's parties as accession sightings, the 10-K's index and EX-21 only, stored with item_id 0", async () => {
  const env = env0();
  F.setMetaRow(env, SP.CURSOR_META, "0");
  F.setMetaRow(env, "rec_sec_seed", JSON.stringify([
    { cik: "1", ticker: "TST", accession: ACC(1), form: "8-K", items: ["2.01", "9.01"], filed: day(100), primary: "tst-8k.htm", from: "seed" },
    { cik: "1", ticker: "TST", accession: ACC(4), form: "10-K", items: null, filed: day(50), primary: "tst-10k.htm", from: "seed" }]));
  const stub = fetchStub(PAGES);
  const out = await withFetch(stub, () => SP.secParties(env, { now: NOW }));
  assert.deepEqual(stub.calls.map((c) => c.url), [INDEX(ACC(1)), `${SEC_DIR(ACC(1))}tst-8k.htm`, `${SEC_DIR(ACC(1))}tst-ex99.htm`, INDEX(ACC(4)), `${SEC_DIR(ACC(4))}tst-ex21.htm`],
    "the 10-K reads its index and EX-21, no contract");
  assert.equal(out.filings, 2);
  assert.deepEqual(out.seed, { read: 2, skipped: 0, failed: 0, done_before: 0, candidates: 1 });
  const cand = env.DB.rows("SELECT name, relation, subject, seen, evidence, status FROM expansion_candidates")[0];
  assert.deepEqual([cand.name, cand.relation, cand.subject, cand.status, JSON.parse(cand.seen)], ["Synthco Robotics", "acquired", "TST", "pending", [`sec:${ACC(1)}`]]);
  const ev = JSON.parse(cand.evidence)[0];
  assert.deepEqual([ev.kind, ev.accession, ev.src, ev.relation, ev.form, ev.seed, ev.site], ["sec", ACC(1), "item_201", "acquired", "8-K", true, "https://www.synthcorobotics.test/"]);
  const sub = env.DB.rows("SELECT cik, ticker, item_id, accession, filed FROM sec_subsidiaries")[0];
  assert.deepEqual({ ...sub }, { cik: "1", ticker: "TST", item_id: 0, accession: ACC(4), filed: day(50) });
  assert.deepEqual(env.DB.rows("SELECT accession, outcome FROM sec_seed_done ORDER BY accession").map((r) => [r.accession, r.outcome]), [[ACC(1), "read"], [ACC(4), "read"]]);
  assert.equal(F.meta(env, "rec_sec_seed"), null, "the queue is empty");
  assert.equal(F.meta(env, "sec_refresh_until"), null, "the lease is released");
  // The recommender turns the accession sighting into a recommendation (history: the look-back seed).
  await M.recommendTick(env, { now: NOW, deps: { covered: COVERED_SYN, reg: null } });
  const r = recs(env).find((x) => x.name === "Synthco Robotics");
  assert.deepEqual([r.top_trigger, r.history, r.strength], ["sec_201", 1, 40], "a 100-day-old Item 2.01 is aged down, ordered, never hidden");
  assert.equal(r.probe_state, "todo", "the EX-99.1 site gives a domain to probe");
});

test("R16: a failing accession is tried 3 ticks, then marked failed and skipped; the next one is read; a later seed run skips what is done", async () => {
  const env = env0();
  F.setMetaRow(env, SP.CURSOR_META, "0");
  F.setMetaRow(env, "rec_sec_seed", JSON.stringify([
    { cik: "1", ticker: "TST", accession: ACC(5), form: "8-K", items: ["1.01"], filed: day(5), primary: null, from: "recall" },
    { cik: "1", ticker: "TST", accession: ACC(1), form: "8-K", items: ["2.01", "9.01"], filed: day(100), primary: "tst-8k.htm", from: "seed" }]));
  const stub = fetchStub({ ...PAGES, [INDEX(ACC(5))]: { status: 503, body: "busy" } });
  for (let k = 0; k < 3; k++) {
    const r = await withFetch(stub, () => SP.secParties(env, { now: NOW + k * 5 * 60_000 }));
    assert.equal(r.stopped, "http_503");
  }
  assert.deepEqual(env.DB.rows("SELECT accession, outcome FROM sec_seed_done").map((r) => [r.accession, r.outcome]), [[ACC(5), "failed"]]);
  assert.equal(F.meta(env, "rec_sec_seed_tries"), null);
  const next = await withFetch(stub, () => SP.secParties(env, { now: NOW + 20 * 60_000 }));
  assert.equal(next.seed.read, 1);
  assert.equal(F.meta(env, "rec_sec_seed"), null);
  // A seed run now skips the accessions done.
  secItem(env, ACC(8));
  const again = await withFetch(fetchStub(PAGES), () => seed(env, { dry_run: false, days: 365 }));
  assert.equal(again.body.done_before, 1);
  assert.deepEqual(JSON.parse(F.meta(env, "rec_sec_seed")).map((e) => e.accession), [ACC(4)]);
});

test("R16: with no item list and no Item 1.01 or 2.01 heading the accession is skipped after the index and document", async () => {
  const env = env0();
  F.setMetaRow(env, SP.CURSOR_META, "0");
  F.setMetaRow(env, "rec_sec_seed", JSON.stringify([{ cik: "1", ticker: "TST", accession: ACC(6), form: "8-K", items: null, filed: day(3), primary: null, from: "recall" }]));
  const stub = fetchStub({ [INDEX(ACC(6))]: indexPage([["8-K", doc(ACC(6), "tst-8k.htm")], ["EX-10.1", doc(ACC(6), "tst-ex10.htm")]]),
    [`${SEC_DIR(ACC(6))}tst-8k.htm`]: "<p>Item 8.01 Other Events.</p><p>Synthetic text.</p>" });
  const r = await withFetch(stub, () => SP.secParties(env, { now: NOW }));
  assert.deepEqual(stub.calls.map((c) => c.url), [INDEX(ACC(6)), `${SEC_DIR(ACC(6))}tst-8k.htm`]);
  assert.equal(r.seed.skipped, 1);
  assert.deepEqual(env.DB.rows("SELECT outcome FROM sec_seed_done").map((x) => x.outcome), ["skipped"]);
});

test("W-RE2-5: a held lease gives 409 with no request; a numeric now gives an ISO lease; the run never releases another holder's lease, and releases its own after a thrown error", async () => {
  let env = env0();
  F.setMetaRow(env, "sec_refresh_until", iso(NOW + 60_000));
  let stub = fetchStub(PAGES);
  let r = await withFetch(stub, () => seed(env, { dry_run: true }));
  assert.deepEqual([r.status, r.body.error], [409, "SEC lease held: retry"]);
  assert.equal(stub.calls.length, 0);
  // The SEC parties pause: 409, no request.
  env = env0();
  F.setMetaRow(env, "sec_parties_pause_until", iso(NOW + HOUR));
  r = await withFetch(stub, () => seed(env, { dry_run: true }));
  assert.deepEqual([r.status, r.body.error], [409, "SEC paused"]);
  assert.equal(stub.calls.length, 0);
  // Numeric now: the lease written is an ISO time; another holder taking over is never released.
  env = env0();
  secItem(env, ACC(1));
  let seenLease = null;
  stub = fetchStub({ ...PAGES, [SUBS]: (u) => {
    seenLease = F.meta(env, "sec_refresh_until");
    F.setMetaRow(env, "sec_refresh_until", "2099-01-01T00:00:00.000Z");
    return new Response(PAGES[SUBS].body, { status: 200, headers: { "content-type": "application/json" } });
  } });
  r = await withFetch(stub, () => seed(env, { dry_run: true }));
  assert.equal(r.status, 200);
  assert.equal(seenLease, new Date(NOW + 120_000).toISOString());
  assert.equal(F.meta(env, "sec_refresh_until"), "2099-01-01T00:00:00.000Z", "another holder's lease stays");
  assert.equal(S.cik10(1), F.CIK);
  // A thrown error: the lease is still released.
  env = env0();
  secItem(env, ACC(1));
  const real = env.DB.batch.bind(env.DB);
  env.DB.batch = async (stmts) => { if (stmts.some((s) => /rec_sec_seed/.test(JSON.stringify(s.args ?? [])))) throw new Error("D1_ERROR: synthetic failure"); return real(stmts); };
  await assert.rejects(withFetch(fetchStub(PAGES), () => seed(env, { dry_run: false })), /synthetic failure/);
  assert.equal(F.meta(env, "sec_refresh_until"), null);
});

test("the seed route validates its body", async () => {
  const env = env0();
  for (const b of [{ dry_run: "yes" }, { days: 0 }, { days: 401 }, { days: 1.5 }]) assert.equal((await seed(env, b)).status, 400, JSON.stringify(b));
  assert.equal((await seed(env0({ CONTACT_EMAIL: undefined }), {})).status, 409);
});

test("upsertSecSighting: the seen key, the evidence fields, one row per name, never a status change", async () => {
  const env = env0();
  const s = { name: "Synthco Robotics, Inc.", party: "Synthco Robotics, Inc.", relation: "acquired", subject: "TST", tickers: ["TST"], accession: ACC(1),
    url: `${SEC_DIR(ACC(1))}tst-8k.htm`, title: "TST: 8-K [Items 2.01] filed 2026-03-02", at: "2026-03-02T00:00:00.000Z", src: "item_201", form: "8-K", items: ["2.01"], seed: true };
  assert.deepEqual(await S.upsertSecSighting(env.DB, s, { now: iso() }), { ok: true, upserted: 1 });
  await S.upsertSecSighting(env.DB, { ...s, src: "ex2_1" }, { now: iso() });
  await S.upsertSecSighting(env.DB, { ...s, accession: ACC(2), item_id: 77, relation: "partner" }, { now: iso() });
  const rows = env.DB.rows("SELECT name, relation, seen, evidence, status, origins FROM expansion_candidates");
  assert.equal(rows.length, 1);
  assert.deepEqual(JSON.parse(rows[0].seen), [`sec:${ACC(1)}`, "coverage:77"]);
  const ev = JSON.parse(rows[0].evidence);
  assert.deepEqual(ev.map((e) => [e.kind, e.accession, e.item_id ?? null, e.src]), [["coverage", ACC(2), 77, "item_201"], ["sec", ACC(1), null, "ex2_1"]], "the same accession is replaced");
  assert.deepEqual([rows[0].relation, rows[0].status, JSON.parse(rows[0].origins)], ["acquired", "pending", ["sec_filing"]]);
  env.DB.db.prepare("UPDATE expansion_candidates SET status = 'rejected'").run();
  await S.upsertSecSighting(env.DB, { ...s, accession: ACC(3) }, { now: iso() });
  assert.equal(env.DB.rows("SELECT status FROM expansion_candidates")[0].status, "rejected");
  assert.equal((await S.upsertSecSighting(env.DB, { ...s, name: "https://example.com" })).ok, false);
  assert.equal((await S.upsertSecSighting(env.DB, { ...s, accession: "123" })).ok, false);
});

test("upsertSecSighting: a covered name (or alias) is filed known with its covered note, as the live pass files it; on a later sighting the note is merged", async () => {
  const env = env0();
  const [ticker, names] = Object.entries(COVERED_NAMES).find(([, n]) => Array.isArray(n) && n.length);
  const s = { name: names[0], relation: "acquired", subject: "TST", tickers: ["TST"], accession: ACC(1), url: `${SEC_DIR(ACC(1))}tst-ex2.htm`,
    title: "TST: 8-K [Items 1.01] filed 2026-03-02", at: "2026-03-02T00:00:00.000Z", src: "ex2_1", form: "8-K", items: ["1.01"] };
  await S.upsertSecSighting(env.DB, s, { now: iso() });
  let row = env.DB.rows("SELECT status, known FROM expansion_candidates")[0];
  assert.deepEqual([row.status, JSON.parse(row.known)], ["known", [`covered:${ticker}`]]);
  // An alias that is a covered name, on a row already pending: the note is added, the status kept.
  await S.upsertSecSighting(env.DB, { ...s, name: "Synthco Robotics, Inc.", accession: ACC(2) }, { now: iso() });
  await S.upsertSecSighting(env.DB, { ...s, name: "Synthco Robotics, Inc.", aliases: [names[0]], accession: ACC(3) }, { now: iso() });
  row = env.DB.rows("SELECT status, known FROM expansion_candidates WHERE name = 'Synthco Robotics, Inc.'")[0];
  assert.deepEqual([row.status, JSON.parse(row.known)], ["pending", [`covered:${ticker}`]]);
});

test("R16: the seed queue holds SEED_QUEUE_MAX: what does not fit is reported as more (response and audit), never as queued", async () => {
  const env = env0();
  secItem(env, ACC(1));
  const filler = Array.from({ length: S.SEED_QUEUE_MAX - 1 }, (_, k) => ({ cik: "1", ticker: "TST", accession: `9${String(k).padStart(17, "0")}`, form: "8-K",
    items: ["1.01"], filed: "2026-01-01", primary: null, from: "seed" }));
  F.setMetaRow(env, "rec_sec_seed", JSON.stringify(filler));
  const r = await withFetch(fetchStub(PAGES), () => seed(env, { dry_run: false, days: 365 }));
  assert.equal(r.status, 200);
  assert.deepEqual([r.body.queued, r.body.more, r.body.in_zenith], [1, 1, 1]);
  const q = JSON.parse(F.meta(env, "rec_sec_seed"));
  assert.equal(q.length, S.SEED_QUEUE_MAX);
  assert.deepEqual([q.at(-1).accession, q.at(-1).item_id != null], [ACC(1), true]);
  const audit = JSON.parse(env.DB.rows("SELECT after_json FROM audit_log WHERE action = 'rec_seed'")[0].after_json);
  assert.deepEqual([audit.queued, audit.more], [1, 1]);
});
