// The more route (POST /v1/more, worker/src/more-route.js; MORE_READS) and its read record (more_reads):
// record then serve, the lease, the caps (item, claim, run by the claim stamp's run id, day, live and replay
// apart), refusals, fail-open, the table's constraints, the statements' plans and the log lint. The
// grader-route bytes with the switch unset, off or unknown are MW-0 (test/more-route-bytes.test.js).
// Synthetic rows only: generated sentences, example.com URLs, syn_* sources and run ids.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { hookJsonImports, zenithDb, newsDb, TOKENS } from "./helpers/worker-env.js";

hookJsonImports();
const { default: worker } = await import("../worker/src/index.js");
const M = await import("../worker/src/more-route.js");
const W = await import("../worker/src/doc-windows.js");

const sha = (s) => createHash("sha256").update(s).digest("hex");
const MIN = 60_000;
const iso = (ms = 0) => new Date(Date.now() + ms).toISOString();

function prose(chars, seed = 1) {
  let s = "", k = seed;
  while (s.length < chars) { s += `Synthetic sentence ${k} reports orders of $${k}.5 million and a margin of ${k % 40}% for the period. `; k++; }
  return s.slice(0, chars);
}
const BODY = prose(20_000); // six windows
const EXCERPT = `${BODY.slice(0, 1_500)} … ${BODY.slice(9_000, 9_400)}`;

// --- Synthetic rows --------------------------------------------------------------------------------
const newEnv = (extra = {}) => ({ DB: zenithDb(), NEWS: newsDb(), ...TOKENS, MORE_READS: "on", ...extra });
let n = 0;
// A coverage or aux item leased to `claim` until `until`, with a claim stamp naming `run` (null: no stamp).
function leased(env, { pipeline = "coverage", claim = "syn-claim-m1", run = "syn_run_m1", until = iso(30 * MIN), state = "claimed", excerpt = EXCERPT } = {}) {
  const k = ++n;
  const id = pipeline === "coverage"
    ? Number(env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified, ingested_at,
        state, skip_reason, attempts, role, affects, excerpt, excerpt_status, claim_id, claimed_until) VALUES (?, 'syn_src_m', 'TST', ?, ?, ?, NULL, ?, 1, ?, ?, NULL, 1, NULL, NULL, ?, 'ok', ?, ?)`)
      .run(5000 + k, `https://example.com/syn/m/${k}`, `Synthetic more title ${k}`, iso(-HOUR()), iso(-HOUR()), iso(-HOUR()), state, excerpt, claim, until).lastInsertRowid)
    : Number(env.DB.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, published, category, nm_first_seen,
        ingested_at, state, attempts, coverage_subject, excerpt, excerpt_status, claim_id, claimed_until) VALUES (?, 'syn_src_ma', 'synthwing', 'Synthwing', 'private', ?, ?, ?, NULL, ?, ?,
        ?, 1, 0, ?, ?, ?, ?)`).run(6000 + k, `https://example.com/syn/ma/${k}`, `Synthetic aux more title ${k}`, iso(-HOUR()), iso(-HOUR()), iso(-HOUR()), state,
        excerpt, excerpt ? "ok" : null, claim, until).lastInsertRowid);
  if (run !== null) {
    env.DB.db.prepare(`INSERT INTO claim_inputs (universe_id, pipeline, kind, tier, item_id, claim_id, run_id, at, payload_sha, payload_chars, meta_json)
      VALUES ('u1', ?, 'claim', 'served', ?, ?, ?, ?, ?, 10, '{}')`).run(pipeline, id, claim, run, iso(-MIN), sha(`p ${claim} ${id}`));
  }
  return id;
}
function HOUR() { return 60 * MIN; }
function doc(env, itemId, { pipeline = "coverage", body = BODY, kind = "page", parts = "{}", universe = "u1" } = {}) {
  return Number(env.DB.db.prepare(`INSERT INTO doc_texts (universe_id, pipeline, item_id, source_kind, status, fetched_at, sha, full_chars, chars, bytes, truncated,
      excerpt_sha, parts_json, body) VALUES (?, ?, ?, ?, 'ok', ?, ?, ?, ?, ?, 0, NULL, ?, ?)`)
    .run(universe, pipeline, itemId, kind, iso(-2 * HOUR()), sha(body), body.length, body.length, Buffer.byteLength(body), parts, body).lastInsertRowid);
}
// Served rows written straight into the table, to bring a count to a cap.
function servedRows(env, count, { pipeline = "coverage", item = 999_999, claim = "syn-claim-other", run = null, mode = "window", at = iso(-MIN), universe = "u1" } = {}) {
  const st = env.DB.db.prepare(`INSERT INTO more_reads (universe_id, pipeline, item_id, claim_id, run_id, via, at, mode, outcome, reason, replay_id, pass, doc_id, win,
      start_at, end_at, chars, text_sha) VALUES (?, ?, ?, ?, ?, 'grader', ?, ?, 'served', NULL, ?, ?, 1, ?, ?, ?, ?, ?)`);
  for (let k = 0; k < count; k++) {
    const w = mode === "window";
    st.run(universe, pipeline, item, claim, run, at, mode, pipeline === "replay" ? "syn-replay-1" : null, pipeline === "replay" ? 1 : null,
      w ? 1 : null, w ? 0 : null, w ? 10 : null, w ? 10 : 0, w ? sha("x") : null);
  }
}
const rows = (env, where = "1 = 1", ...a) => env.DB.rows(`SELECT * FROM more_reads WHERE ${where} ORDER BY id`, ...a);

async function more(env, body, { role = "grader", token } = {}) {
  const pending = [];
  const bearer = token ?? { grader: TOKENS.GRADER_TOKEN, admin: TOKENS.ADMIN_TOKEN, app: TOKENS.APP_TOKEN }[role];
  const r = await worker.fetch(new Request("https://zenith.test/v1/more", { method: "POST",
    headers: { ...(bearer ? { authorization: `Bearer ${bearer}` } : {}), "content-type": "application/json" }, body: JSON.stringify(body) }), env,
  { waitUntil: (p) => { pending.push(p); } });
  const text = await r.text();
  await Promise.all(pending);
  return { status: r.status, text, body: JSON.parse(text) };
}
const req = (item_id, over = {}) => ({ pipeline: "coverage", item_id, claim_id: "syn-claim-m1", run_id: "syn_run_m1", ...over });
async function quiet(fn) {
  const w = mock.method(console, "warn", () => {});
  try { return await fn(); } finally { w.mock.restore(); }
}

// --- Serving ---------------------------------------------------------------------------------------
test("MW-1: a served window is recorded first; its text is the document slice, its hash and length recorded", async () => {
  const env = newEnv();
  const it = leased(env);
  const d = doc(env, it);
  const order = [];
  const db = env.DB;
  const spied = { ...env, DB: new Proxy(db, { get(t, k) {
    if (k === "prepare") return (q) => { order.push(/^INSERT INTO more_reads/.test(q) ? "insert" : "read"); return t.prepare(q); };
    const v = t[k]; return typeof v === "function" ? v.bind(t) : v;
  } }) };
  const stringify = JSON.stringify;
  const jsonSpy = mock.method(JSON, "stringify", (...a) => { if (a[0]?.status === "served") order.push("answer"); return stringify(...a); });
  let r;
  try { r = await more(spied, req(it, { window: 2 })); } finally { jsonSpy.mock.restore(); }
  assert.equal(r.status, 200);
  assert.ok(order.indexOf("insert") !== -1 && order.indexOf("insert") < order.indexOf("answer"), order.join(","));
  const ws = W.windowsOf(BODY, "{}", "page");
  const w = ws[1];
  const b = r.body;
  assert.deepEqual(Object.keys(b), ["status", "pipeline", "item_id", "doc", "kind", "stored", "truncated", "windows", "window", "part", "start", "end",
    "figures", "in_excerpt_pct", "chars", "sha12", "text", "left", "lease_left_min"]);
  assert.equal(b.status, "served");
  assert.equal(b.text, BODY.slice(w.start, w.end));
  assert.deepEqual([b.doc, b.kind, b.stored, b.truncated, b.windows, b.window, b.part, b.start, b.end, b.chars],
    [d, "page", BODY.length, 0, ws.length, 2, "text", w.start, w.end, w.end - w.start]);
  assert.equal(b.sha12, sha(b.text).slice(0, 12));
  assert.deepEqual(b.left, { item: 2, claim: 9, run: 29 });
  assert.ok(b.lease_left_min >= 29 && b.lease_left_min <= 30);
  const [row] = rows(env);
  assert.deepEqual([row.outcome, row.reason, row.mode, row.pipeline, row.item_id, row.claim_id, row.run_id, row.via, row.doc_id, row.win, row.start_at,
    row.end_at, row.chars, row.text_sha, row.replay_id, row.pass, row.universe_id],
  ["served", null, "window", "coverage", it, "syn-claim-m1", "syn_run_m1", "grader", d, 2, w.start, w.end, w.end - w.start, sha(b.text), null, null, "u1"]);
});

test("MW-1: the window map lists every window with its figures and excerpt share; one map row, no text", async () => {
  const env = newEnv();
  const it = leased(env);
  const d = doc(env, it);
  const r = await more(env, req(it));
  assert.equal(r.body.status, "map");
  assert.deepEqual(Object.keys(r.body), ["status", "pipeline", "item_id", "doc", "kind", "stored", "truncated", "windows", "map", "left", "lease_left_min"]);
  assert.deepEqual(r.body.map, W.windowMap(BODY, "{}", "page", EXCERPT, "ok"));
  assert.ok(r.body.map[0].in_excerpt_pct > 0 && r.body.map[0].figures > 0);
  assert.deepEqual(r.body.left, { item: 1, claim: 9, run: 29 });
  assert.ok(!r.text.includes("Synthetic sentence"), "no document text in a map");
  const [row] = rows(env);
  assert.deepEqual([row.mode, row.outcome, row.doc_id, row.win, row.start_at, row.end_at, row.chars, row.text_sha], ["map", "served", d, null, null, null, 0, null]);
  // An aux item: its stored page text, with no excerpt served.
  const a = leased(env, { pipeline: "aux", claim: "syn-claim-ma", run: "syn_run_ma", excerpt: null });
  doc(env, a, { pipeline: "aux", body: prose(5_000, 50) });
  const ra = await more(env, { pipeline: "aux", item_id: a, claim_id: "syn-claim-ma", window: 2 });
  assert.equal(ra.body.status, "served");
  assert.equal(ra.body.in_excerpt_pct, 0);
  assert.deepEqual(ra.body.left, { item: 2, claim: 5, run: 29 });
  // A pdf window carries its pages.
  const p = leased(env, { claim: "syn-claim-mp", run: null });
  doc(env, p, { body: [prose(3_000, 1), prose(3_000, 9)].join("\f"), kind: "pdf" });
  const rp = await more(env, req(p, { claim_id: "syn-claim-mp", window: 1 }));
  assert.deepEqual(rp.body.pages, [1, 2]);
  assert.deepEqual(rp.body.left, { item: 2, claim: 9, run: null }, "no stamp: no run cap");
});

test("MW-1: an end-to-end claim: the cut says more is 1, and the claimed item's window is served under the claim's own run", async () => {
  const env = newEnv({ CLAIM_CUT: "on" });
  const k = ++n;
  const it = Number(env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified, ingested_at,
      state, skip_reason, attempts, role, affects, excerpt, excerpt_status) VALUES (?, 'syn_src_m', 'TST', ?, 'Synthetic end to end title', ?, NULL, ?, 1, ?, 'pending', NULL, 0, NULL, NULL, ?, 'ok')`)
    .run(5000 + k, `https://example.com/syn/m/${k}`, iso(-HOUR()), iso(-HOUR()), iso(-HOUR()), EXCERPT).lastInsertRowid);
  doc(env, it);
  const pending = [];
  const cr = await worker.fetch(new Request("https://zenith.test/v1/queue/claim", { method: "POST",
    headers: { authorization: `Bearer ${TOKENS.GRADER_TOKEN}`, "content-type": "application/json" }, body: JSON.stringify({ limit: 5, run_id: "syn_run_e2e" }) }), env,
  { waitUntil: (p) => { pending.push(p); } });
  const claim = await cr.json();
  await Promise.all(pending);
  const item = claim.items.find((x) => x.item_id === it);
  assert.equal(item.cut.more, 1);
  const r = await more(env, { pipeline: "coverage", item_id: it, claim_id: claim.claim_id, run_id: "syn_run_fresh_widening", doc: item.cut.doc, window: 1 });
  assert.equal(r.body.status, "served");
  assert.equal(rows(env)[0].run_id, "syn_run_e2e", "the stamp's run id, not the body's");
});

// --- Caps ------------------------------------------------------------------------------------------
test("MW-2: item, claim and run caps for windows and maps; the body's run id does not widen the run cap", async () => {
  const env = newEnv();
  const items = [0, 1, 2, 3].map(() => leased(env));
  items.forEach((it) => doc(env, it));
  const reasonIn = async (e, it, over) => { const r = await more(e, req(it, over)); return r.body.status === "refused" ? r.body.reason : r.body.status; };
  const reason = (it, over) => reasonIn(env, it, over);
  // Item: the 4th window of an item; the 3rd map.
  assert.deepEqual([await reason(items[0], { window: 1 }), await reason(items[0], { window: 2 }), await reason(items[0], { window: 3 }), await reason(items[0], { window: 4 })],
    ["served", "served", "served", "item_cap"]);
  assert.deepEqual([await reason(items[0]), await reason(items[0]), await reason(items[0])], ["map", "map", "item_cap"]);
  // Claim: the 11th window of a coverage claim.
  for (const [it, w] of [[items[1], 1], [items[1], 2], [items[1], 3], [items[2], 1], [items[2], 2], [items[2], 3]]) assert.equal(await reason(it, { window: w }), "served");
  assert.equal(await reason(items[3], { window: 1 }), "served");
  const refused = await more(env, req(items[3], { window: 2 }));
  assert.deepEqual([refused.body.reason, refused.body.left], ["claim_cap", { item: 2, claim: 0, run: 20 }]);
  // Run: 30 windows of the run counted across claims and pipelines, by the stamp's run id.
  const env2 = newEnv();
  const it2 = leased(env2, { claim: "syn-claim-r", run: "syn_run_r" });
  doc(env2, it2);
  servedRows(env2, 29, { run: "syn_run_r", pipeline: "aux" });
  assert.equal((await more(env2, req(it2, { claim_id: "syn-claim-r", run_id: "syn_run_r", window: 1 }))).body.status, "served");
  assert.equal((await more(env2, req(it2, { claim_id: "syn-claim-r", run_id: "syn_run_fresh", window: 2 }))).body.reason, "run_cap");
  assert.equal((await more(env2, req(it2, { claim_id: "syn-claim-r", run_id: undefined, window: 2 }))).body.reason, "run_cap");
  servedRows(env2, 30, { run: "syn_run_r", mode: "map" });
  assert.equal((await more(env2, req(it2, { claim_id: "syn-claim-r" }))).body.reason, "run_cap", "the 31st map of a run");
  // Maps of a claim: the 11th map of a coverage claim.
  const env3 = newEnv();
  const six = [0, 1, 2, 3, 4, 5].map(() => leased(env3, { run: null }));
  six.forEach((it) => doc(env3, it));
  const maps = [];
  for (const it of six) maps.push(await reasonIn(env3, it), await reasonIn(env3, it));
  assert.deepEqual(maps.slice(0, 10), Array(10).fill("map"));
  assert.equal(maps[10], "claim_cap");
});

test("MW-2: the day cap: the 61st window and the 61st map of a UTC day for the universe, counted apart; live and replay apart", async () => {
  const env = newEnv();
  const it = leased(env, { run: null });
  doc(env, it);
  servedRows(env, 60);
  assert.equal((await more(env, req(it, { window: 1 }))).body.reason, "day_cap", "60 windows served today: the 61st is refused");
  assert.equal((await more(env, req(it))).body.status, "map", "the first map is served: maps count apart");
  servedRows(env, 59, { mode: "map" });
  assert.equal((await more(env, req(it))).body.reason, "day_cap", "the 61st map of the day");
  // Yesterday's rows and another universe's do not count.
  const env2 = newEnv();
  const it2 = leased(env2, { run: null });
  doc(env2, it2);
  servedRows(env2, 60, { at: new Date(Date.parse(iso().slice(0, 10)) - 1).toISOString() });
  servedRows(env2, 60, { universe: "u2" });
  // 60 replay windows served today do not refuse a coverage window.
  servedRows(env2, 60, { pipeline: "replay" });
  assert.equal((await more(env2, req(it2, { window: 1 }))).body.status, "served");
  // 60 coverage and aux windows served today do not refuse a replay window; the 61st replay window is refused.
  const env3 = newEnv();
  servedRows(env3, 40); servedRows(env3, 20, { pipeline: "aux" });
  const day = `${iso().slice(0, 10)}T00:00:00.000Z`;
  const replayInsert = (claim) => env3.DB.prepare(M.SERVED_SQL).bind("u1", "replay", 77, claim, null, "grader", iso(), "window", 1, 1, 0, 10, 10, sha("y"),
    M.CAPS.window.item, M.CAPS.window.claim.replay, M.CAPS.window.run, "syn-replay-1", 1, day, M.CAPS.window.day).run();
  assert.equal((await replayInsert("syn-claim-rp0")).meta.changes, 1);
  servedRows(env3, 59, { pipeline: "replay" });
  assert.equal((await replayInsert("syn-claim-rp1")).meta.changes, 0, "61st replay window of the day");
  assert.match(M.SERVED_SQL, /\(pipeline = 'replay'\) = \(\?2 = 'replay'\)/);
  // A replay claim's 7th window is over its claim cap of 6.
  const env4 = newEnv();
  const ins = (item) => env4.DB.prepare(M.SERVED_SQL).bind("u1", "replay", item, "syn-claim-rq", null, "grader", iso(), "window", 1, 1, 0, 10, 10, sha("y"),
    M.CAPS.window.item, M.CAPS.window.claim.replay, M.CAPS.window.run, "syn-replay-1", 2, day, M.CAPS.window.day).run();
  const got = [];
  for (const item of [1, 1, 1, 2, 2, 2, 3]) got.push((await ins(item)).meta.changes);
  assert.deepEqual(got, [1, 1, 1, 1, 1, 1, 0]);
  assert.deepEqual(env4.DB.rows("SELECT DISTINCT replay_id, pass FROM more_reads").map((r) => ({ ...r })), [{ replay_id: "syn-replay-1", pass: 2 }]);
});

test("MW-2: two concurrent requests at the item cap serve one", async () => {
  const env = newEnv();
  const it = leased(env);
  doc(env, it);
  await more(env, req(it, { window: 1 }));
  await more(env, req(it, { window: 2 }));
  const [a, b] = await Promise.all([more(env, req(it, { window: 3 })), more(env, req(it, { window: 4 }))]);
  assert.deepEqual([a.body.status, b.body.status].sort(), ["refused", "served"]);
  assert.equal([a, b].find((x) => x.body.status === "refused").body.reason, "item_cap");
  assert.equal(rows(env, "outcome = 'served'").length, 3);
});

// A database whose prepare calls are seen first by `hook` (the statement's text).
function hooked(env, hook) {
  const db = env.DB;
  return { ...env, DB: new Proxy(db, { get(t, k) {
    if (k === "prepare") return (q) => { hook(q); return t.prepare(q); };
    const v = t[k]; return typeof v === "function" ? v.bind(t) : v;
  } }) };
}

test("MW-2: a request already at a cap is refused before the document is read", async () => {
  const env = newEnv();
  const it = leased(env);
  doc(env, it);
  for (const w of [1, 2, 3]) assert.equal((await more(env, req(it, { window: w }))).body.status, "served");
  const seen = [];
  const spied = hooked(env, (q) => seen.push(q));
  assert.equal((await more(spied, req(it, { window: 4 }))).body.reason, "item_cap");
  assert.ok(seen.includes(M.COUNTS_SQL), "the caps are counted");
  assert.ok(!seen.includes(M.DOC_SQL), "the document is never read at a cap");
  assert.ok(!seen.includes(M.SERVED_SQL));
});

test("MW-2: the run cap holds inside the insert when the run fills between the count and the insert", async () => {
  const env = newEnv();
  const it = leased(env, { claim: "syn-claim-rr", run: "syn_run_rr" });
  doc(env, it);
  let filled = false;
  const racing = hooked(env, (q) => {
    if (q === M.SERVED_SQL && !filled) { filled = true; servedRows(env, 30, { run: "syn_run_rr", pipeline: "aux" }); }
  });
  const r = await more(racing, req(it, { claim_id: "syn-claim-rr", window: 1 }));
  assert.ok(filled, "the insert ran after the pre-count passed");
  assert.deepEqual([r.body.status, r.body.reason, "text" in r.body], ["refused", "run_cap", false]);
  assert.equal(rows(env, "claim_id = 'syn-claim-rr' AND outcome = 'served'").length, 0);
});

// --- Lease and document ----------------------------------------------------------------------------
test("MW-3: another claim, an ended lease and a graded item are refused; the admin token is held to the same rule", async () => {
  const env = newEnv();
  const it = leased(env);
  doc(env, it);
  assert.equal((await more(env, req(it, { claim_id: "syn-claim-other", window: 1 }))).body.reason, "not_in_claim");
  assert.equal((await more(env, req(it + 1000, { window: 1 }))).body.reason, "not_in_claim");
  const ended = leased(env, { until: iso(-MIN) });
  doc(env, ended);
  assert.equal((await more(env, req(ended, { window: 1 }))).body.reason, "lease_ended");
  const graded = leased(env, { state: "graded" });
  doc(env, graded);
  assert.equal((await more(env, req(graded, { window: 1 }))).body.reason, "lease_ended");
  env.DB.db.prepare("UPDATE items SET claim_id = NULL, claimed_until = NULL WHERE id = ?").run(graded);
  assert.equal((await more(env, req(graded, { window: 1 }))).body.reason, "not_in_claim", "a graded item's claim is gone");
  const other = leased(env, { claim: "syn-claim-u2" });
  env.DB.db.prepare("UPDATE items SET universe_id = 'u2' WHERE id = ?").run(other);
  assert.equal((await more(env, req(other, { claim_id: "syn-claim-u2", window: 1 }))).body.reason, "not_in_claim", "another universe");
  // Admin: refused for another claim, served for the holder's claim, recorded as admin.
  assert.equal((await more(env, req(it, { claim_id: "syn-claim-other", window: 1 }), { role: "admin" })).body.reason, "not_in_claim");
  assert.equal((await more(env, req(it, { window: 1 }), { role: "admin" })).body.status, "served");
  assert.equal(rows(env, "outcome = 'served'")[0].via, "admin");
});

test("MW-4: no document, bad windows, another item's document; DOC_STORE=off still serves stored documents", async () => {
  const env = newEnv({ DOC_STORE: "off" });
  const none = leased(env);
  assert.equal((await more(env, req(none, { window: 1 }))).body.reason, "no_document");
  const it = leased(env);
  const d = doc(env, it);
  const ws = W.windowsOf(BODY, "{}", "page").length;
  for (const w of [0, ws + 1, 65, 1.5, "1", true]) {
    const r = await more(env, req(it, { window: w }));
    assert.deepEqual([r.body.status, r.body.reason, r.body.windows], ["refused", "bad_window", ws], JSON.stringify(w));
  }
  const other = leased(env);
  const od = doc(env, other, { body: prose(6_000, 70) });
  assert.equal((await more(env, req(it, { doc: od, window: 1 }))).body.reason, "no_document", "another item's document");
  assert.equal((await more(env, req(it, { doc: d, window: ws }))).body.status, "served");
  assert.equal((await more(env, req(it, { window: 1 }))).body.status, "served", "DOC_STORE=off");
  // The cut line's document is served over a newer one.
  const it3 = leased(env);
  const older = doc(env, it3, { body: prose(5_000, 300) });
  doc(env, it3, { body: prose(9_000, 400) });
  assert.equal((await more(env, req(it3, { doc: older }))).body.doc, older);
  assert.notEqual((await more(env, req(it3))).body.doc, older, "no doc: the newest");
  // Refusal rows carry the window number only when it is 1-64.
  assert.deepEqual(rows(env, "reason = 'bad_window'").map((r) => r.win), [null, ws + 1, null, null, null, null]);
});

// --- Fail-open -------------------------------------------------------------------------------------
test("MW-5: an insert that throws refuses record_failed with no text; refusal rows come after the response; a throwing refusal write changes no byte", async () => {
  const env = newEnv();
  const it = leased(env);
  doc(env, it);
  const failing = { ...env, DB: new Proxy(env.DB, { get(t, k) {
    if (k === "prepare") return (q) => { if (/^INSERT INTO more_reads/.test(q)) throw new Error("syn insert failure"); return t.prepare(q); };
    const v = t[k]; return typeof v === "function" ? v.bind(t) : v;
  } }) };
  const r = await quiet(() => more(failing, req(it, { window: 1 })));
  assert.deepEqual(r.body, { status: "refused", reason: "record_failed", pipeline: "coverage", item_id: it });
  assert.ok(!("text" in r.body));
  assert.equal(rows(env).length, 0);
  // The refusal row is written after the answer is built, and a failing write leaves the answer as it was.
  const order = [];
  const watched = { ...env, DB: new Proxy(env.DB, { get(t, k) {
    if (k === "prepare") return (q) => { if (/'refused'/.test(q)) order.push("refusal"); return t.prepare(q); };
    const v = t[k]; return typeof v === "function" ? v.bind(t) : v;
  } }) };
  const stringify = JSON.stringify;
  const jsonSpy = mock.method(JSON, "stringify", (...a) => { if (a[0]?.status === "refused") order.push("answer"); return stringify(...a); });
  const waits = [];
  let res;
  try {
    res = await M.moreRoute(watched, req(it, { claim_id: "syn-claim-x", window: 1 }), { who: null, role: "grader", ctx: { waitUntil: (p) => waits.push(p) } });
    await Promise.all(waits);
  } finally { jsonSpy.mock.restore(); }
  assert.equal(waits.length, 1, "the refusal row is written through waitUntil");
  assert.deepEqual(order, ["answer", "refusal"]);
  assert.equal(rows(env, "claim_id = 'syn-claim-x'").length, 1);
  const text = await res.text();
  const throwing = { ...env, DB: new Proxy(env.DB, { get(t, k) {
    if (k === "prepare") return (q) => { if (/'refused'/.test(q)) throw new Error("syn refusal failure"); return t.prepare(q); };
    const v = t[k]; return typeof v === "function" ? v.bind(t) : v;
  } }) };
  const r2 = await quiet(() => more(throwing, req(it, { claim_id: "syn-claim-x", window: 1 })));
  assert.equal(r2.text, text);
  assert.equal(r2.status, 200);
});

test("MW-5: a database that never answers is released at 5,000 ms: HTTP 200 refused unavailable with no text", async () => {
  const hang = { prepare: () => ({ bind: () => ({ first: () => new Promise(() => {}), all: () => new Promise(() => {}), run: () => new Promise(() => {}) }) }) };
  const env = { DB: hang, ...TOKENS, MORE_READS: "on" };
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const p = M.moreRoute(env, req(42, { window: 1 }), { who: null, role: "grader", ctx: { waitUntil() {} } });
    let done = false;
    p.then(() => { done = true; });
    await Promise.resolve();
    mock.timers.tick(4_999);
    await new Promise((r) => setImmediate(r));
    assert.equal(done, false, "still waiting before 5,000 ms");
    mock.timers.tick(1);
    const res = await p;
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { status: "refused", reason: "unavailable", pipeline: "coverage", item_id: 42 });
  } finally { mock.timers.reset(); }
  // A read that throws is unavailable too.
  const broken = { prepare: () => { throw new TypeError("syn"); } };
  const res = await quiet(() => M.moreRoute({ DB: broken, MORE_READS: "on" }, req(42), { role: "grader" }));
  assert.deepEqual(await res.json(), { status: "refused", reason: "unavailable", pipeline: "coverage", item_id: 42 });
});

test("MW-6: off is 404, malformed is 400, everything else 200; no answer holds a title, heading or URL; nothing logs text", async () => {
  const env = newEnv();
  const it = leased(env);
  doc(env, it);
  const lines = [];
  const w = mock.method(console, "warn", (...a) => lines.push(a));
  const l = mock.method(console, "log", (...a) => lines.push(a));
  const e = mock.method(console, "error", (...a) => lines.push(a));
  try {
    const nope = await worker.fetch(new Request("https://zenith.test/v1/nope", { method: "POST", headers: { authorization: `Bearer ${TOKENS.GRADER_TOKEN}` }, body: "{}" }), env, { waitUntil() {} });
    const nopeText = await nope.text();
    for (const [extra, body] of [[{ MORE_READS: "aux" }, req(it, { window: 1 })], [{ MORE_READS: "off" }, req(it)], [{ MORE_READS: "on" }, { ...req(it), pipeline: "replay" }],
      [{ MORE_READS: undefined }, {}], [{ MORE_READS: "off" }, { pipeline: "bogus" }]]) {
      const r = await more({ ...env, ...extra }, body);
      assert.deepEqual([r.status, r.text], [404, nopeText], JSON.stringify(extra));
    }
    assert.equal(rows(env).length, 0, "off: nothing recorded");
    for (const body of [{}, { pipeline: "bogus", item_id: it, claim_id: "c" }, req(it, { item_id: "1" }), req(it, { item_id: 0 }), req(it, { claim_id: "" }),
      req(it, { claim_id: "x".repeat(81) }), req(it, { run_id: 5 }), req(it, { doc: "3" }), req(it, { doc: -1 })]) {
      const r = await more(env, body);
      assert.deepEqual([r.status, r.body], [400, { error: M.BAD_BODY }], JSON.stringify(body));
    }
    const bodies = [];
    for (const body of [req(it, { window: 1 }), req(it), req(it, { window: 99 }), req(it, { claim_id: "syn-other" })]) {
      const r = await more(env, body);
      assert.equal(r.status, 200);
      bodies.push(r.text);
    }
    for (const t of bodies) {
      assert.ok(!t.includes("Synthetic more title") && !t.includes("example.com"), "no title or URL");
    }
  } finally { w.mock.restore(); l.mock.restore(); e.mock.restore(); }
  for (const a of lines) assert.ok(!JSON.stringify(a).includes("Synthetic sentence"), "no document text logged");
  // The grader route keys: 401 without a token, 403 for the app token.
  assert.equal((await more(env, req(it), { token: "" })).status, 401);
  assert.equal((await more(env, req(it), { role: "app" })).status, 403);
});

// --- The table ---------------------------------------------------------------------------------------
test("MW-7: more_reads refuses UPDATE and DELETE; its CHECKs refuse a served window without offsets or hash, a wrong length, a bad reason", () => {
  const env = newEnv();
  servedRows(env, 1);
  const run = (sql) => () => env.DB.db.exec(sql);
  assert.throws(run("UPDATE more_reads SET chars = 5"), /more_reads is append-only/);
  assert.throws(run("DELETE FROM more_reads"), /more_reads is append-only/);
  const ins = (cols) => () => env.DB.db.prepare(`INSERT INTO more_reads (universe_id, pipeline, item_id, claim_id, via, at, mode, outcome, reason, doc_id, win, start_at, end_at, chars, text_sha)
    VALUES ('u1', 'coverage', 1, 'c', 'grader', 'now', ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(...cols);
  const H = sha("z");
  ins(["window", "served", null, 1, 1, 0, 10, 10, H])();
  assert.throws(ins(["window", "served", null, 1, null, 0, 10, 10, H]), /CHECK/, "no window number");
  assert.throws(ins(["window", "served", null, 1, 1, null, 10, 10, H]), /CHECK/, "no offsets");
  assert.throws(ins(["window", "served", null, 1, 1, 0, 10, 10, null]), /CHECK/, "no hash");
  assert.throws(ins(["window", "served", null, 1, 1, 0, 10, 9, H]), /CHECK/, "chars is not end - start");
  assert.throws(ins(["window", "served", null, null, 1, 0, 10, 10, H]), /CHECK/, "no document");
  assert.throws(ins(["window", "served", "item_cap", 1, 1, 0, 10, 10, H]), /CHECK/, "served with a reason");
  assert.throws(ins(["window", "refused", null, null, null, null, null, 0, null]), /CHECK/, "refused without a reason");
  assert.throws(ins(["window", "refused", "bogus", null, null, null, null, 0, null]), /CHECK/, "unknown reason");
  assert.throws(ins(["window", "refused", "day_cap", null, 65, null, null, 0, null]), /CHECK/, "window 65");
  assert.throws(ins(["window", "served", null, 1, 1, 0, 4001, 4001, H]), /CHECK/, "over 4,000");
  ins(["window", "refused", "day_cap", null, null, null, null, 0, null])();
  ins(["map", "served", null, 1, null, null, null, 0, null])();
});

test("MW-8: the 21st refusal of one claim is answered and writes no row; the first 20 each write one", async () => {
  const env = newEnv();
  const it = leased(env);
  doc(env, it);
  for (let k = 1; k <= 21; k++) {
    const r = await more(env, req(it, { claim_id: "syn-claim-forged", window: 1 }));
    assert.deepEqual([r.status, r.body.status, r.body.reason], [200, "refused", "not_in_claim"]);
    assert.equal(rows(env, "claim_id = 'syn-claim-forged'").length, Math.min(k, 20));
  }
  assert.ok(rows(env).every((r) => r.outcome === "refused" && r.doc_id === null && r.chars === 0 && r.text_sha === null && r.win === 1));
  // Another claim's refusals are counted apart, and a served window is still recorded past the 20.
  assert.equal((await more(env, req(it, { window: 1 }))).body.status, "served");
  assert.equal((await more(env, req(it, { claim_id: "syn-claim-forged-2", window: 1 }))).body.reason, "not_in_claim");
  assert.equal(rows(env, "claim_id = 'syn-claim-forged-2'").length, 1);
});

test("MW-8: not_in_claim refusals under many claim ids are bounded a UTC day for the universe; other refusals are not counted against it", async () => {
  const env = newEnv();
  const it = leased(env);
  doc(env, it);
  const max = M.NOT_IN_CLAIM_DAY_MAX;
  for (let k = 0; k <= max + 5; k++) {
    const r = await more(env, req(it + 1 + (k % 7), { claim_id: `syn-claim-made-${k}`, window: 1 }));
    assert.deepEqual([r.status, r.body.status, r.body.reason], [200, "refused", "not_in_claim"]);
  }
  assert.equal(rows(env, "reason = 'not_in_claim'").length, max);
  // A refusal under the item's own claim is still recorded, and a window is still served.
  for (const w of [1, 2, 3]) assert.equal((await more(env, req(it, { window: w }))).body.status, "served");
  assert.equal((await more(env, req(it, { window: 4 }))).body.reason, "item_cap");
  assert.equal(rows(env, "reason = 'item_cap'").length, 1);
  // Yesterday's and another universe's rows do not count.
  const env2 = newEnv();
  const it2 = leased(env2);
  doc(env2, it2);
  const st = env2.DB.db.prepare(`INSERT INTO more_reads (universe_id, pipeline, item_id, claim_id, via, at, mode, outcome, reason)
    VALUES (?, 'coverage', 1, ?, 'grader', ?, 'map', 'refused', 'not_in_claim')`);
  for (let k = 0; k < max; k++) {
    st.run("u1", `syn-claim-old-${k}`, new Date(Date.parse(iso().slice(0, 10)) - 1).toISOString());
    st.run("u2", `syn-claim-u2-${k}`, iso(-MIN));
  }
  await more(env2, req(it2, { claim_id: "syn-claim-new", window: 1 }));
  assert.equal(rows(env2, "claim_id = 'syn-claim-new'").length, 1);
});

// --- Plans, limits and the log lint ----------------------------------------------------------------
test("MW-P1: the cap counts plan on more_reads_claim, more_reads_run and more_reads_at; the document on its unique index; 21 parameters within D1 limits", () => {
  const env = newEnv();
  const plan = (sql) => env.DB.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all().map((r) => r.detail);
  const counts = plan(M.COUNTS_SQL);
  for (const ix of ["more_reads_claim (claim_id=? AND pipeline=? AND item_id=?)", "more_reads_claim (claim_id=? AND pipeline=?)", "more_reads_run (run_id=?)", "more_reads_at (at>?)"]) {
    assert.ok(counts.some((l) => l.includes(ix)), `${ix}\n${counts.join("\n")}`);
  }
  const served = plan(M.SERVED_SQL);
  for (const ix of ["more_reads_claim", "more_reads_run", "more_reads_at"]) assert.ok(served.some((l) => l.includes(ix)), `${ix}\n${served.join("\n")}`);
  assert.ok(plan(M.REFUSED_SQL).some((l) => l.includes("more_reads_claim (claim_id=? AND pipeline=?)")));
  assert.ok(plan(M.REFUSED_SQL).some((l) => l.includes("more_reads_at (at>?)")));
  assert.ok(plan(M.DOC_SQL).some((l) => l.includes("sqlite_autoindex_doc_texts_1 (pipeline=? AND item_id=?)")));
  assert.ok(plan(M.STAMP_RUN_SQL).some((l) => l.includes("claim_inputs_claim")));
  for (const k of ["coverage", "aux"]) assert.ok(plan(M.LEASE_SQL[k]).some((l) => l.includes("INTEGER PRIMARY KEY")));
  for (const sql of [M.COUNTS_SQL, M.SERVED_SQL, M.REFUSED_SQL, M.DOC_SQL, M.STAMP_RUN_SQL, ...Object.values(M.LEASE_SQL)]) {
    for (const l of plan(sql)) assert.ok(!/^SCAN (?!CONSTANT ROW)/.test(l), `${l}\n${sql}`);
    assert.ok(!/\b(LIKE|GLOB)\b/i.test(sql));
  }
  const maxParam = (sql) => Math.max(0, ...[...sql.matchAll(/\?(\d+)/g)].map((m) => Number(m[1])));
  assert.equal(maxParam(M.SERVED_SQL), 21);
  assert.equal(maxParam(M.REFUSED_SQL), 16);
  assert.equal(maxParam(M.COUNTS_SQL), 7);
});

test("MW-L: no console call in more-route.js passes e.message or the error itself", () => {
  const src = readFileSync(new URL("../worker/src/more-route.js", import.meta.url), "utf8");
  const calls = [...src.matchAll(/console\.\w+\(([^;]*)\);/g)].map((m) => m[1]);
  assert.ok(calls.length >= 1);
  for (const args of calls) {
    assert.ok(!/\.message\b/.test(args), args);
    assert.ok(!args.split(",").some((a) => /^\s*(e|err|error)\s*\)?\s*$/.test(a)), args);
  }
  assert.ok(!/console\.(log|error)\b/.test(src), "warn only");
});
