// Grounding switches, the claim banner and the grounding-arm record (worker/src/ground-switch.js and the
// replay_ground_arms / replay_ground_items tables).
//   WS-1: scoped() over every value; unknown values are off.
//   WS-2: with everything off withBanner() returns the answer itself, and the claim answer has no grounding key.
//   WS-3: GROUND_CHECK=coverage adds exactly one key, grounding, last, with check "hold" (GROUND_HOLD=off: "note");
//         the aux claim is unchanged.
//   WS-4: FACTS_ASK=coverage gives { v: 1, parts: ["facts"] }; parts keep the order cut, more, raises, facts, rules.
//   WS-5: the two claim cases' return lines are the only handler lines edited and name no ledger.
//   WS-6: replay_ground_arms refuses an UPDATE of any column but summary_json, a DELETE, and a second summary write.
//   WS-7: a control arm gives no banner.  WS-8: a frame arm gives { v: 1, parts: [] } whatever the answer carries.
// Synthetic rows only (example.com, syn_* sources and run ids, rp-syn-* replay ids).
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { hookJsonImports, zenithDb, newsDb, TOKENS } from "./helpers/worker-env.js";
import { COMPONENTS, scoped, serverOn, checkMode, inputParts, withBanner, armBanner, variantOf } from "../worker/src/ground-switch.js";

hookJsonImports();
const { default: worker } = await import("../worker/src/index.js");
const { default: COVERED } = await import("../worker/src/covered.json", { with: { type: "json" } });

const NOW = Date.parse("2026-03-18T16:00:00.000Z");
const HOUR = 3_600_000;
const ago = (ms) => new Date(NOW - ms).toISOString();
const T = COVERED.tickers.find((t) => /^[A-Z]{2,6}$/.test(t));

async function fixedClock(fn) {
  let n = 0;
  mock.timers.enable({ apis: ["Date"], now: NOW });
  const uuid = mock.method(globalThis.crypto, "randomUUID", () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`);
  try { return await fn(); } finally { uuid.mock.restore(); mock.timers.reset(); }
}
async function send(env, path, body) {
  const pending = [];
  const r = await worker.fetch(new Request(`https://zenith.example.com${path}`, { method: "POST",
    headers: { authorization: `Bearer ${TOKENS.GRADER_TOKEN}`, "content-type": "application/json" }, body: JSON.stringify(body) }),
  env, { waitUntil: (p) => { pending.push(p); } });
  const text = await r.text();
  await Promise.all(pending);
  return { status: r.status, text };
}
let seq = 0;
function seed(env) {
  for (let k = 0; k < 2; k++) {
    const n = ++seq;
    env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, nm_first_seen, nm_notified, ingested_at, state, attempts,
        excerpt, excerpt_status) VALUES (?, 'syn_src_ws', ?, ?, ?, ?, ?, 1, ?, 'pending', 0, 'Synthetic excerpt.', 'ok')`)
      .run(700 + n, T, `https://example.com/syn/ws/${n}`, `Synthetic switch item ${n}`, ago(4 * HOUR), ago(3 * HOUR), ago(3 * HOUR));
    env.DB.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, published, nm_first_seen,
        ingested_at, state, attempts, coverage_subject) VALUES (?, 'syn_src_ws_aux', 'synthwing', 'Synthwing', 'private', ?, ?, ?, ?, ?, 'pending', 0, 0)`)
      .run(900 + n, `https://example.com/syn/ws-aux/${n}`, `Synthetic switch aux item ${n}`, ago(4 * HOUR), ago(3 * HOUR), ago(3 * HOUR));
  }
}
// Both claim answers for one set of switch values, on a fresh database.
async function claims(extra = {}) {
  seq = 0;
  return fixedClock(async () => {
    const env = { DB: zenithDb(), NEWS: newsDb(), ...TOKENS, ...extra };
    seed(env);
    const cov = await send(env, "/v1/queue/claim", { limit: 10, run_id: "syn_run_ws", model: "syn-model" });
    const aux = await send(env, "/v1/aux/claim", { limit: 10, run_id: "syn_run_ws_aux", model: "syn-model" });
    return { cov, aux };
  });
}
// The answer with its last key `grounding` taken out: [the rest as text, the banner].
function split(text) {
  const body = JSON.parse(text);
  assert.equal(Object.keys(body).at(-1), "grounding", "grounding is the last key");
  const { grounding, ...rest } = body;
  return [JSON.stringify(rest), grounding];
}

test("WS-1: scoped() takes off, coverage, aux and on, trimmed and in any case; anything else (a replay value included) is off", () => {
  const table = [["on", true, true], [" ON ", true, true], ["coverage", true, false], ["Coverage ", true, false], ["aux", false, true],
    ["AUX", false, true], ["off", false, false], ["", false, false], [undefined, false, false], [null, false, false], ["replay", false, false],
    ["yes", false, false], ["1", false, false], ["true", false, false], ["coverage,aux", false, false], ["garbage", false, false]];
  for (const [v, cov, aux] of table) {
    assert.equal(scoped(v, "coverage"), cov, `${JSON.stringify(v)} coverage`);
    assert.equal(scoped(v, "aux"), aux, `${JSON.stringify(v)} aux`);
  }
  assert.equal(serverOn({ GROUND_REPLAY: " On " }, "GROUND_REPLAY"), true);
  for (const v of [undefined, "", "off", "coverage", "aux", "replay", "1"]) assert.equal(serverOn({ GROUND_REPLAY: v }, "GROUND_REPLAY"), false, String(v));
  assert.equal(serverOn(undefined, "GROUND_REPLAY"), false);
  assert.equal(checkMode({}, "coverage"), null);
  assert.equal(checkMode({ GROUND_CHECK: "on" }, "aux"), "hold");
  assert.equal(checkMode({ GROUND_CHECK: "on", GROUND_HOLD: " OFF " }, "aux"), "note");
  assert.equal(checkMode({ GROUND_CHECK: "on", GROUND_HOLD: "garbage" }, "aux"), "hold", "GROUND_HOLD unknown = on");
  assert.equal(checkMode({ GROUND_CHECK: "coverage" }, "aux"), null);
  assert.deepEqual([...COMPONENTS], ["cut", "more", "raises", "facts", "rules", "check", "frame"]);
  assert.ok(Object.isFrozen(COMPONENTS));
});

test("WS-2: with every switch off withBanner() returns the answer itself, and the claim answers carry no grounding key", async () => {
  const out = { claim_id: "syn", items: [{ item_id: 1 }, { item_id: 2 }] };
  for (const env of [{}, undefined, { FACTS_ASK: "off", RULES_ASK: " OFF ", GROUND_CHECK: "garbage", GROUND_HOLD: "off", GROUND_REPLAY: "on" },
    { GROUND_FLAGS: "on", GROUND_SHOW: "on", FACTS_BLOCK: "on", REPLAY_CHECKS: "on" }]) {
    for (const p of ["coverage", "aux"]) assert.equal(withBanner(env, p, out), out, `${JSON.stringify(env)} ${p}: the same object`);
  }
  // Empty or missing items: the answer itself, whatever is on.
  const all = { FACTS_ASK: "on", RULES_ASK: "on", GROUND_CHECK: "on" };
  for (const o of [{ items: [] }, { error: "x" }, null, undefined, { items: "none" }]) assert.equal(withBanner(all, "coverage", o), o, JSON.stringify(o));
  const { cov, aux } = await claims();
  for (const r of [cov, aux]) {
    assert.equal(r.status, 200);
    const body = JSON.parse(r.text);
    assert.ok(body.items.length >= 2, "items served");
    assert.ok(!("grounding" in body), "no grounding key");
  }
});

test("WS-3: GROUND_CHECK=coverage adds one key, grounding, last, check hold (note with GROUND_HOLD=off); the aux claim is unchanged", async () => {
  const off = await claims();
  for (const [extra, check] of [[{ GROUND_CHECK: "coverage" }, "hold"], [{ GROUND_CHECK: " Coverage ", GROUND_HOLD: "on" }, "hold"],
    [{ GROUND_CHECK: "coverage", GROUND_HOLD: "OFF" }, "note"]]) {
    const on = await claims(extra);
    const [rest, b] = split(on.cov.text);
    assert.equal(rest, off.cov.text, `${JSON.stringify(extra)}: the recorded answer plus one key`);
    assert.deepEqual(b, { v: 1, parts: [], check });
    assert.equal(on.aux.text, off.aux.text, `${JSON.stringify(extra)}: aux unchanged`);
  }
  const both = await claims({ GROUND_CHECK: "on" });
  assert.deepEqual(split(both.aux.text)[1], { v: 1, parts: [], check: "hold" }, "on scopes aux too");
});

test("WS-4: FACTS_ASK=coverage gives { v: 1, parts: [\"facts\"] } with no guide, caps or min_score key; parts keep their order", async () => {
  const off = await claims();
  const on = await claims({ FACTS_ASK: "coverage" });
  const [rest, b] = split(on.cov.text);
  assert.equal(rest, off.cov.text);
  assert.deepEqual(b, { v: 1, parts: ["facts"] });
  assert.equal(on.aux.text, off.aux.text);
  const rules = await claims({ RULES_ASK: "aux", FACTS_ASK: "aux", GROUND_CHECK: "aux" });
  assert.deepEqual(split(rules.aux.text)[1], { v: 1, parts: ["facts", "rules"], check: "hold" });
  assert.equal(rules.cov.text, off.cov.text);
  // Input parts come from the answer itself.
  const out = { items: [{ item_id: 1, cut: { more: 1 } }, { item_id: 2 }], owner_raises: { items: [] } };
  const got = withBanner({ FACTS_ASK: "coverage" }, "coverage", out);
  assert.notEqual(got, out, "a copy");
  assert.ok(!("grounding" in out), "the answer passed in is not changed");
  assert.deepEqual(got.grounding, { v: 1, parts: ["cut", "more", "raises", "facts"] });
  assert.deepEqual(Object.keys(got), ["items", "owner_raises", "grounding"]);
  assert.deepEqual(withBanner({ FACTS_ASK: "on", RULES_ASK: "on", GROUND_CHECK: "on", GROUND_HOLD: "off" }, "aux", out).grounding,
    { v: 1, parts: ["cut", "more", "raises", "facts", "rules"], check: "note" });
  // With every switch off the input parts alone still make a banner (they are what the answer carries).
  assert.deepEqual(withBanner({}, "coverage", { items: [{ cut: { more: 0 } }] }).grounding, { v: 1, parts: ["cut"] });
  assert.deepEqual(inputParts({ items: [{ cut: null }, { cut: "x" }, null], owner_raises: null }), []);
  assert.deepEqual(inputParts({ items: [{ cut: { more: 1 } }] }), ["cut", "more"]);
  assert.deepEqual(inputParts({ items: [], owner_raises: {} }), ["raises"]);
});

test("WS-5: only the two claim cases' return lines and one import line are this module's in index.js, and they name no ledger", () => {
  const index = readFileSync(new URL("../worker/src/index.js", import.meta.url), "utf8");
  const lines = index.split("\n");
  const uses = lines.filter((l) => /ground-switch|withBanner/.test(l));
  assert.deepEqual(uses.map((l) => l.trim()), [
    'import { withBanner } from "./ground-switch.js"; // Grounding switches: the claim banner, only when a part is in force',
    'return json(withBanner(env, "coverage", out)); // grounding banner: only when a part is in force',
    'return json(withBanner(env, "aux", out)); // grounding banner: only when a part is in force',
  ]);
  for (const l of uses) assert.doesNotMatch(l, /ledger/i);
  const imp = lines.findIndex((l) => l.includes('from "./ground-switch.js"'));
  assert.equal(lines[imp - 1], 'import { companyRoute } from "./company.js";', "the import sits right after the company import");
  for (const [route, handler] of [["POST /v1/queue/claim", "claim"], ["POST /v1/aux/claim", "auxClaim"]]) {
    const at = lines.findIndex((l) => l.includes(`case "${route}": {`));
    assert.match(lines[at + 2], new RegExp(`const out = await ${handler}\\(env, body\\);`), route);
    assert.match(lines[at + 3], /if \(pastGradesOn\(env\) && body\?\.past_grades === 1\) await attachPastGrades\(env, "(coverage|aux)", out, /, `${route}: the past grades' line`);
    assert.match(lines[at + 4], /else await attachRaises\(env, "(coverage|aux)", out\);/, `${route}: the owner raises' line`);
    assert.match(lines[at + 5], /ledgerClaim\(env, ctx, "(coverage|aux)", body, out, who\);/, `${route}: the line between is unchanged`);
    assert.match(lines[at + 6], /return json\(withBanner\(env, "(coverage|aux)", out\)\);/, route);
  }
  const mod = readFileSync(new URL("../worker/src/ground-switch.js", import.meta.url), "utf8");
  assert.doesNotMatch(mod, /^import /m, "no imports");
  assert.doesNotMatch(mod, /ledger|console\./i);
});

// --- The arm record ------------------------------------------------------------------------------
const AT = "2026-03-18T15:00:00.000Z";
function arm(d1, over = {}) {
  const r = { replay_id: "rp-syn-1", universe_id: "syn_universe", components: "[]", hold: 0, control: 1, reference_id: null, series_of: null,
    as_of: AT, docs_max_id: 0, sigma: null, docs: 0, armed_at: AT, ...over };
  const keys = Object.keys(r);
  return d1.db.prepare(`INSERT INTO replay_ground_arms (${keys.join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`).run(...keys.map((k) => r[k]));
}
const item = (d1, over = {}) => {
  const r = { universe_id: "syn_universe", replay_id: "rp-syn-1", claim_id: "syn-claim-1", golden_id: 1, pass: 1, at: AT, parts_json: "[]",
    status_json: "{}", cut_status: null, cut_doc: null, raise_ids: null, ...over };
  const keys = Object.keys(r);
  return d1.db.prepare(`INSERT INTO replay_ground_items (${keys.join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`).run(...keys.map((k) => r[k]));
};

test("WS-6: replay_ground_arms refuses an UPDATE of any column but summary_json, any DELETE, and a second summary write", () => {
  const d1 = zenithDb();
  arm(d1);
  arm(d1, { replay_id: "rp-syn-2", components: '["cut","more","facts","check"]', hold: 1, control: 0, reference_id: "rp-syn-1",
    series_of: null, docs_max_id: 3, sigma: 4.5, docs: 2 });
  // A control arm that names a reference: turning it into a treated arm passes both row CHECKs, so only the trigger refuses it.
  arm(d1, { replay_id: "rp-syn-c", control: 1, components: "[]", reference_id: "rp-syn-1" });
  // Every new value below passes the row CHECKs, so each refusal must be the trigger's own message.
  const changes = [["rp-syn-2", "replay_id", "'rp-syn-9'"], ["rp-syn-2", "universe_id", "'syn_other'"], ["rp-syn-2", "components", "'[\"facts\"]'"],
    ["rp-syn-2", "hold", "1 - hold"], ["rp-syn-c", "control", "0"], ["rp-syn-2", "reference_id", "'rp-syn-8'"], ["rp-syn-2", "series_of", "'rp-syn-7'"],
    ["rp-syn-2", "as_of", "'2026-03-19T00:00:00.000Z'"], ["rp-syn-2", "docs_max_id", "docs_max_id + 1"], ["rp-syn-2", "sigma", "5.5"],
    ["rp-syn-2", "docs", "docs + 1"], ["rp-syn-2", "armed_at", "'2026-03-19T00:00:00.000Z'"]];
  for (const [id, col, expr] of changes) {
    assert.throws(() => d1.db.prepare(`UPDATE replay_ground_arms SET ${col} = ${expr} WHERE replay_id = '${id}'`).run(),
      /only summary_json may be written/, col);
  }
  assert.deepEqual(d1.rows("SELECT control, components, reference_id FROM replay_ground_arms WHERE replay_id = 'rp-syn-c'").map((r) => ({ ...r })),
    [{ control: 1, components: "[]", reference_id: "rp-syn-1" }], "the control arm stays a control arm");
  assert.throws(() => d1.db.prepare("DELETE FROM replay_ground_arms WHERE replay_id = 'rp-syn-2'").run(), /append-only/);
  const write = d1.db.prepare("UPDATE replay_ground_arms SET summary_json = ?2 WHERE replay_id = ?1 AND summary_json IS NULL");
  assert.equal(Number(write.run("rp-syn-2", '{"n":2}').changes), 1, "the first summary write");
  assert.equal(Number(write.run("rp-syn-2", '{"n":3}').changes), 0, "a second write changes nothing");
  assert.throws(() => d1.db.prepare("UPDATE replay_ground_arms SET summary_json = '{\"n\":4}' WHERE replay_id = 'rp-syn-2'").run(),
    /only summary_json may be written/, "a summary is written once");
  assert.equal(d1.rows("SELECT summary_json FROM replay_ground_arms WHERE replay_id = 'rp-syn-2'")[0].summary_json, '{"n":2}');
  // Row rules: a treated arm names its reference; a control arm lists no component; JSON and sizes are checked.
  assert.throws(() => arm(d1, { replay_id: "rp-syn-3", control: 0, components: '["facts"]' }), /CHECK constraint/);
  assert.throws(() => arm(d1, { replay_id: "rp-syn-4", control: 1, components: '["facts"]' }), /CHECK constraint/);
  assert.throws(() => arm(d1, { replay_id: "rp-syn-5", components: "not json" }), /CHECK constraint/);
  assert.throws(() => arm(d1, { replay_id: "rp-syn-6", hold: 2 }), /CHECK constraint/);
  assert.throws(() => arm(d1, { replay_id: "rp-syn-6", docs_max_id: -1 }), /CHECK constraint/);
  assert.throws(() => arm(d1, { replay_id: "rp-syn-6", summary_json: `{"x":"${"a".repeat(8000)}"}` }), /CHECK constraint/);
  // replay_ground_items: append-only, bounded.
  item(d1, { parts_json: '["cut","facts"]', status_json: '{"cut":"ok"}', cut_status: "ok", cut_doc: 4, raise_ids: "[1,2]" });
  assert.throws(() => d1.db.prepare("UPDATE replay_ground_items SET pass = 2").run(), /append-only/);
  assert.throws(() => d1.db.prepare("DELETE FROM replay_ground_items").run(), /append-only/);
  assert.throws(() => item(d1, { cut_status: "maybe" }), /CHECK constraint/);
  assert.throws(() => item(d1, { claim_id: "" }), /CHECK constraint/);
  assert.throws(() => item(d1, { parts_json: `["${"a".repeat(200)}"]` }), /CHECK constraint/);
  assert.equal(d1.rows("SELECT COUNT(*) AS n FROM replay_ground_items")[0].n, 1);
});

test("WS-7: a control arm gives no banner, so the replay claim gains no grounding key", () => {
  const out = { replay_id: "rp-syn-1", items: [{ item_id: 1, cut: { more: 1 } }], owner_raises: {} };
  assert.equal(armBanner({ control: true, components: [] }, out), null);
  assert.equal(armBanner({ control: true, components: [], hold: true }, { items: [] }), null);
  assert.equal(armBanner(null, out), null);
});

test("WS-8: a frame arm gives { v: 1, parts: [] } whatever the answer carries; other arms list what they show", () => {
  for (const out of [{ items: [] }, { items: [{ cut: { more: 1 } }], owner_raises: {} }, null]) {
    assert.deepEqual(armBanner({ control: false, components: ["frame"] }, out), { v: 1, parts: [] });
  }
  const out = { items: [{ cut: { more: 1 } }], owner_raises: {} };
  assert.deepEqual(armBanner({ control: false, components: ["cut", "more", "raises", "facts", "rules", "check"], hold: true }, out),
    { v: 1, parts: ["cut", "more", "raises", "facts", "rules"], check: "hold" });
  assert.deepEqual(armBanner({ control: false, components: ["check"], hold: false }, { items: [{}] }), { v: 1, parts: [], check: "note" });
  assert.deepEqual(armBanner({ control: false, components: ["rules", "facts"], hold: true }, { items: [{}] }), { v: 1, parts: ["facts", "rules"] });
  assert.equal(armBanner({ control: false, components: ["cut"], hold: true }, { items: [{}] }), null, "nothing the answer carries: no key");
});

test("variantOf: one primary-key read only while GROUND_REPLAY is on; null on no row, a missing table, invalid JSON or any error", async () => {
  const d1 = zenithDb();
  arm(d1);
  arm(d1, { replay_id: "rp-syn-2", components: '["cut","more","check"]', hold: 1, control: 0, reference_id: "rp-syn-1", series_of: "rp-syn-1",
    as_of: "2026-03-17T00:00:00.000Z", docs_max_id: 7 });
  const seen = [];
  const db = { prepare(sql) { seen.push(sql); return d1.prepare(sql); } };
  for (const env of [{}, { GROUND_REPLAY: "off" }, { GROUND_REPLAY: "garbage" }, undefined]) {
    assert.equal(await variantOf(db, "rp-syn-2", env), null, JSON.stringify(env));
  }
  assert.equal(seen.length, 0, "no statement while GROUND_REPLAY is not on");
  const on = { GROUND_REPLAY: " on " };
  assert.deepEqual(await variantOf(db, "rp-syn-2", on), { armed_at: AT, as_of: "2026-03-17T00:00:00.000Z", docs_max_id: 7,
    components: ["cut", "more", "check"], hold: true, control: false });
  assert.deepEqual(await variantOf(db, "rp-syn-1", on), { armed_at: AT, as_of: AT, docs_max_id: 0, components: [], hold: false, control: true });
  assert.equal(seen.length, 2, "one read each");
  assert.match(seen[0], /FROM replay_ground_arms WHERE replay_id = \?1$/);
  assert.equal(await variantOf(db, "rp-syn-none", on), null, "no row");
  for (const id of [undefined, null, "", 7, "x".repeat(201)]) assert.equal(await variantOf(db, id, on), null, String(id));
  // A stored list that does not read back: unknown component, duplicate, not an array.
  for (const [k, components] of [["a", '["cut","nope"]'], ["b", '["facts","facts"]'], ["c", '{"cut":1}'], ["d", '"cut"']]) {
    arm(d1, { replay_id: `rp-syn-bad-${k}`, components, control: 0, hold: 0, reference_id: "rp-syn-1" });
    assert.equal(await variantOf(db, `rp-syn-bad-${k}`, on), null, components);
  }
  const bare = { DB: null };
  assert.equal(await variantOf({ prepare() { throw new Error("D1_ERROR: no such table: replay_ground_arms"); } }, "rp-syn-2", on), null, "missing table");
  assert.equal(await variantOf({ prepare() { return { bind() { return { first: async () => { throw new Error("boom"); } }; } }; } }, "rp-syn-2", on), null);
  assert.equal(await variantOf(bare.DB, "rp-syn-2", on), null, "no database");
  // A database built without the arm table.
  const { FakeD1 } = await import("./helpers/worker-env.js");
  assert.equal(await variantOf(new FakeD1(), "rp-syn-2", on), null, "the table is absent");
});
