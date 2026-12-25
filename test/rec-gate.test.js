// The gate of the Recommendations page (switch RECS_GATE): worker/src/rec-gate.js, the rule over stored facts, and the Open
// tab portal-recs.js draws with it. Each door just under and just over its line, each reason to set a name aside, two names on
// one card, every open row in exactly one place, SELECTs only and each bound to its universe, and with the switch off the page
// as it was. Made-up rows only (TST, TS2, example.com).
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as F from "./helpers/rec-fixtures.js";
import { pfetch, sessionCookie, spyDb, stripNonce, APP, ORIGIN } from "./helpers/portal.js";
import { zenithDb, TOKENS } from "./helpers/worker-env.js";

const { NOW, DAY, ago } = F;
const G = await import("../worker/src/rec-gate.js");
const R = await import("../worker/src/portal-recs.js");
const { default: worker } = await import("../worker/src/index.js");
const { default: COVERED } = await import("../worker/src/covered.json");
COVERED.tickers.push("TST", "TS2", "TS3"); // the page reads the build's list; the made-up names join it here only
COVERED.counterparty.tst_rel_madeupco = { role: "relationship", affects: ["TST"] };

// --- The rule --------------------------------------------------------------------------------------------------------
const facts = (over = {}) => ({ covered: new Set(["TST", "TS2"]), sourceKeys: ["tst_rel_madeupco"], followed: G.followedKeys(["Followed Works Inc.", "Synth Motors"]),
  agencies: new Set(["examplian space bureau"]), linked: new Map([["TST", ["buyerly"]]]), ...over });
const row = (over = {}) => ({ id: 1, kind: "entity", subject: "TST", name: "Synthco Widgets", triggers: [], proposal: {}, relation: "customer", known: null, about: null, created_at: ago(20 * DAY), ...over });
let n = 0;
const story = (over = {}) => ({ ref: `aux:${++n}`, id: n, own: true, covered: false, named: true, at: ago(DAY), grade: 0, typed: null, event: "product", ticker: null, touches: [], text: "", title: `Story ${n}`, url: null, ...over });
const cov = (over = {}) => story({ own: false, covered: true, ticker: "TST", ref: `coverage:${++n}`, ...over });
const door = (stories, over = {}) => G.doorOf(row(over), stories, facts())?.door ?? null;

test("gate: the switch is on only for on, in any case and with spaces", () => {
  for (const v of ["on", "ON", " on "]) assert.equal(G.gateOn({ RECS_GATE: v }), true, v);
  for (const v of [undefined, "", "off", "1", "yes"]) assert.equal(G.gateOn({ RECS_GATE: v }), false, String(v));
});

test("gate: an amount of money needs a currency sign, code or word", () => {
  for (const t of ["raises $11 million", "RMB 22 million round", "a deal of 33 million yuan", "€4.4B valuation", "EUR 55m", "NT$66 million", "7.7 billion dollars", "88 million won", "99 million US dollars",
    "CHF 11 million", "SEK 22 million", "33 million pounds", "4.4 trillion yen", "a 55 million-dollar order", "USD 1,000,000", "66 million €", "77 million kronor"]) assert.equal(G.hasMoney(t), true, t);
  for (const t of ["11 million boxes", "a 2,200 sq m plant", "3.3 million riders", "44 robots by 2031", "ready for Euro 7 rules", "the CAD 2026 plug-in", "Team 5 won the round", "a 66 pounds payload",
    "7 million pounds of thrust", "", null]) assert.equal(G.hasMoney(t), false, String(t));
});

test("gate, big news: 75 and an amount, of a story about the name itself", () => {
  assert.equal(door([story({ grade: 75, text: "raises $5 million" })]), "big");
  assert.equal(door([story({ grade: 74, text: "raises $5 million" })]), null);
  assert.equal(door([story({ grade: 99, text: "ships 5 million boxes" })]), null);
  assert.equal(door([story({ grade: 99, text: "raises $5 million", own: false })]), null, "a story about someone else");
});

test("gate, covered story: 80 opens, 79 does not; a story marked as not naming the covered company opens nothing", () => {
  assert.equal(door([cov({ grade: 80 })]), "covered");
  assert.equal(door([cov({ grade: 79 })]), null);
  assert.equal(door([cov({ grade: 95, named: false })]), null);
  assert.equal(door([cov({ grade: 95, named: false, event: "acquisition" })]), null, "nor does it show a purchase");
  assert.equal(door([cov({ grade: 70, named: false, at: ago(20 * DAY) }), cov({ grade: 70 })]), null, "nor does it count as one of two");
});

test("gate, two strong stories: days 0, 5 and 10 count, days 0 and 6 do not; one of them is covered; the last one opens the door", () => {
  const at = (d) => ago((20 - d) * DAY);
  const three = G.doorOf(row(), [cov({ grade: 70, at: at(0) }), story({ grade: 71, at: at(5) }), story({ grade: 70, at: at(10) })], facts());
  assert.deepEqual([three.door, three.two, three.at, three.story.ticker], ["covered", true, at(10), "TST"]);
  assert.equal(door([cov({ grade: 70, at: at(0) }), cov({ grade: 70, at: at(6) })]), null);
  assert.equal(door([cov({ grade: 70, at: at(0) }), cov({ grade: 70, at: at(7) })]), null, "a week is not over a week");
  assert.equal(door([cov({ grade: 70, at: at(0) }), cov({ grade: 69, at: at(10) })]), null);
  assert.equal(door([story({ grade: 74, at: at(0) }), story({ grade: 74, at: at(10) })]), null, "none covered");
});

test("gate, owned: the stored relation, a filing, or a later purchase by a covered company; never for a name that is about no covered company", () => {
  for (const relation of ["acquired", "subsidiary"]) assert.equal(door([cov({ grade: 10 })], { relation }), "owned", relation);
  for (const trigger of ["sec_201", "sec_2_1_signed"]) {
    const d = G.doorOf(row({ relation: null, triggers: [{ trigger, at: ago(3 * DAY), ref: "coverage:0" }] }), [], facts());
    assert.deepEqual([d.door, d.claim, d.at], ["owned", "filing", ago(3 * DAY)], trigger);
  }
  assert.equal(door([cov({ grade: 10, event: "acquisition" })], { relation: "partner" }), "owned", "a partner bought later keeps its first relation; the story shows it");
  assert.equal(door([cov({ grade: 10, event: "partnership" })], { relation: "partner" }), null);
  assert.equal(door([cov({ grade: 10 })], { relation: "acquired", subject: "Synth Holdings" }), null);
  assert.equal(door([cov({ grade: 10 })], { relation: "acquirer" }), null);
  const claim = (relation) => G.doorOf(row({ relation }), [cov({ grade: 10, event: "acquisition" })], facts()).claim;
  assert.deepEqual(["acquired", "subsidiary", "acquirer", "partner", "supplier", null].map(claim), ["bought", "part", "buyer", null, null, null], "only the stored relation says who bought whom");
});

test("gate, the owner's number replaces the grade both ways; a label without a number counts for nothing", () => {
  assert.equal(door([story({ grade: 20, typed: 70, own: false })]), "yours");
  assert.equal(door([story({ grade: 20, typed: 69, own: false })]), null);
  assert.equal(door([cov({ grade: 95, typed: 30 })]), null, "it closes a door too");
  assert.equal(door([story({ grade: 95, typed: 30, text: "$5 million" })]), null);
  assert.equal(door([cov({ grade: 60, typed: null, label: "high" })]), null);
});

test("gate, a rival's own win: 70, a contract, award, financing or listing, and two covered names; one is not enough", () => {
  const win = (over) => story({ grade: 70, event: "contract", touches: ["TST", "TS2"], ...over });
  for (const event of ["contract", "program_award", "financing", "ipo"]) assert.equal(door([win({ event })]), "rival", event);
  for (const event of ["acquisition", "product", "partnership", null]) assert.equal(door([win({ event })]), null, String(event));
  assert.equal(door([win({ touches: ["TST"] })]), null);
  assert.equal(door([win({ grade: 69 })]), null);
  assert.equal(door([win({ own: false })]), null);
});

test("gate, what is set aside: the first reason that fits", () => {
  const fold = (over) => G.foldOf(row(over), facts());
  assert.equal(fold({}), null);
  assert.equal(fold({ kind: "edge" }), "links");
  assert.equal(fold({ kind: "legistar", name: "Exampleville" }), "places");
  for (const kind of ["ids", "alias", "source_class"]) assert.equal(fold({ kind }), "noname", kind);
  for (const name of ["INC.", "Holdings, LLC"]) assert.equal(fold({ name }), "noname", name);
  assert.equal(fold({ known: '["sheet_term:TST"]' }), "followed", "a search term of a sheet");
  assert.equal(fold({ known: '["key_account:TST"]' }), null);
  assert.equal(fold({ name: "Madeupco Motors" }), "followed", "it has a source of its own");
  assert.equal(G.foldOf(row({ name: "Madeupco Motors" }), facts({ sourceKeys: [] })), null, "and comes back when it loses it");
  assert.equal(fold({ name: "Madeupco Motors", subject: "Synth Holdings" }), null, "that reason is for a covered company's names");
  for (const name of ["Followed Works", "SYNTH MOTORS DBA SOMETHING ELSE", "Something Else DBA Synth Motors", "Synth Motors Leasing North"]) assert.equal(fold({ name }), "followed", name);
  assert.equal(fold({ name: "Buyerly Group" }), "followed", "a listed customer of that covered company");
  assert.equal(fold({ name: "Buyerly Group", subject: "TS2" }), null, "of that company only");
  assert.equal(fold({ proposal: { entity: { entity_key: "synthco" } } }), "followed");
  assert.equal(fold({ proposal: { ambiguous: ["a", "b"] } }), "followed");
  for (const name of ["Department of Examples", "Exampleville Police", "Examplian Space Bureau"]) assert.equal(fold({ name }), "public", name);
  assert.equal(fold({ relation: "award" }), "public");
  for (const name of ["Example Capital", "Sample Funds Management LP", "Holder Representative Services"]) assert.equal(fold({ name }), "lenders", name);
});

const list = (rows, stories, over = {}) => G.gateList(rows, facts(over), (r) => stories[r.id] || [], NOW);
const cardsOf = (g) => g.cards.map((c) => c.map((e) => e.row.name));

test("gate, one deal, one card: a name that begins with the other, or a description that names it; two customers of one week stay two cards", () => {
  const s = () => [cov({ grade: 85 })];
  let g = list([row({ id: 1, name: "Synthco" }), row({ id: 2, name: "Synthco Labs" })], { 1: s(), 2: s() });
  assert.deepEqual(cardsOf(g), [["Synthco Labs", "Synthco"]]);
  g = list([row({ id: 1, name: "Synthhold Group", about: "Made-up owner of Boatworks Lake" }), row({ id: 2, name: "Boatworks Lake" })], { 1: s(), 2: s() });
  assert.deepEqual(cardsOf(g), [["Boatworks Lake", "Synthhold Group"]], "the name the other one speaks of names the card");
  g = list([row({ id: 1, name: "Kiteworks Test" }), row({ id: 2, name: "Boatworks Lake" })], { 1: s(), 2: s() });
  assert.equal(g.cards.length, 2);
  g = list([row({ id: 1, name: "Synthco" }), row({ id: 2, name: "Synthco Labs" })], { 1: s() });
  assert.deepEqual([cardsOf(g), g.groups.get("waiting").map((e) => e.row.name)], [[["Synthco"]], ["Synthco Labs"]], "a name that is not strong enough waits all the same");
});

test("gate, the order: owned, covered, yours, rival, big; best grade first in each; New for 7 days after the story that opened the door", () => {
  const rows = ["Big A", "Rival B", "Yours C", "Covered D", "Covered E", "Owned F"].map((name, i) => row({ id: i + 1, name, relation: i === 5 ? "acquired" : "customer" }));
  const g = list(rows, { 1: [story({ grade: 99, text: "$1 million", at: ago(8 * DAY) })], 2: [story({ grade: 72, event: "contract", touches: ["TST", "TS2"] })],
    3: [story({ grade: 1, typed: 90, own: false })], 4: [cov({ grade: 81 })], 5: [cov({ grade: 88, at: ago(6 * DAY) }), cov({ grade: 80, at: ago(9 * DAY) })], 6: [cov({ grade: 5 })] });
  assert.deepEqual(cardsOf(g).flat(), ["Owned F", "Covered E", "Covered D", "Yours C", "Rival B", "Big A"]);
  assert.deepEqual(g.cards.map(([e]) => e.fresh), [true, false, true, true, true, false], "Covered E's door opened 9 days ago, with its first story");
});

test("gate, the best story bears out the reason: a higher grade that opened no door is not shown in its place", () => {
  const strong = story({ grade: 95, text: "bought together with two others" }), win = story({ grade: 77, text: "wins an $11 million contract" });
  const g = list([row({ id: 1 })], { 1: [strong, win] });
  assert.equal(g.cards[0][0].best, win);
  assert.equal(G.bestStory([cov({ grade: 95, named: false }), cov({ grade: 40, title: "It" })]).title, "It", "one that names the company first");
});

// --- The page ----------------------------------------------------------------------------------------------------------
const env0 = (over = {}) => ({ DB: zenithDb(), ...TOKENS, APP_TOKEN: APP, RECS: "on", RECS_GATE: "on", ...over });
const run = (env, sql, ...a) => Number(env.DB.db.prepare(sql).run(...a).lastInsertRowid);
let seq = 0;
// A graded story: kind coverage (o.ticker, o.named) or aux (o.entity, o.affects).
function graded(env, kind, o = {}) {
  const k = ++seq, u = o.u ?? "u1", url = `https://news.example.com/g/${k}`, at = o.at ?? ago(DAY), title = o.title ?? `Synthetic story ${k}`;
  const aux = kind === "aux";
  const id = aux
    ? run(env, `INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, nm_first_seen, ingested_at, state, coverage_subject, affects, universe_id)
      VALUES (?, 'syn_media', 'syn_media', 'Industry media', 'media', ?, ?, ?, ?, 'graded', 0, ?, ?)`, k, url, title, at, at, o.affects ?? null, u)
    : run(env, `INSERT INTO items (nm_rowid, source_key, ticker, url, title, nm_first_seen, ingested_at, state, named, universe_id)
      VALUES (?, 'syn_press', ?, ?, ?, ?, ?, 'graded', ?, ?)`, k, o.ticker ?? "TST", url, title, at, at, o.named ?? null, u);
  const g = aux
    ? run(env, `INSERT INTO aux_grades (item_id, run_id, entity, score, band, event_type, why, reads_through, flags, confidence, read_source, graded_at, universe_id)
      VALUES (?, 'r', ?, ?, 'digest', ?, 'synthetic', ?, '[]', 0.8, 1, ?, ?)`, id, o.entity, o.score, o.event ?? "product", JSON.stringify(o.reads ?? []), at, u)
    : run(env, `INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, event_type, read_source, confidence, flags, graded_at, universe_id)
      VALUES (?, ?, 'r', 'v', 'm', ?, 'digest', 'synthetic', ?, 1, 0.8, '[]', ?, ?)`, id, o.ticker ?? "TST", o.score, o.event ?? "product", at, u);
  run(env, `UPDATE ${aux ? "aux_items" : "items"} SET grade_id = ? WHERE id = ?`, g, id);
  return `${kind}:${id}`;
}
function rec(env, name, seen = [], o = {}) {
  const c = o.candidate ? run(env, `INSERT INTO expansion_candidates (dedupe_key, name, origins, relation, subject, tickers, seen, evidence, known, about, status, decisions, created_at, last_seen_at, universe_id)
    VALUES (?, ?, '[]', ?, 'TST', '[]', '[]', '[]', ?, ?, 'pending', '[]', ?, ?, 'u1')`, `c ${name}`, name, o.candidate.relation ?? null, o.candidate.known ?? null, o.candidate.about ?? null, ago(DAY), ago(DAY)) : null;
  return run(env, `INSERT INTO recommendations (universe_id, kind, target_key, subject, name, top_trigger, triggers, strength, proposal, evidence, seen, status, probe_state, candidate_id, created_at, last_seen_at)
    VALUES (?, ?, ?, ?, ?, 'grader_counterparty', '[]', ?, ?, ?, ?, ?, 'none', ?, ?, ?)`, o.u ?? "u1", o.kind ?? "entity", `t ${++seq}`, o.subject ?? "TST", name, o.strength ?? 50,
  JSON.stringify(o.proposal ?? { edge: { kind: "customer" } }), JSON.stringify(o.evidence ?? []), JSON.stringify(seen), o.status ?? "open", c, ago(DAY), ago(DAY));
}
const typed = (env, kind, ref, ticker, score, label = "medium") => (kind === "aux"
  ? run(env, "INSERT INTO aux_feedback (item_id, label, created_at, owner_score, universe_id) VALUES (?, ?, ?, ?, 'u1')", Number(ref.split(":")[1]), label, ago(0), score)
  : run(env, "INSERT INTO feedback (item_id, ticker, label, created_at, owner_score, universe_id) VALUES (?, ?, ?, ?, ?, 'u1')", Number(ref.split(":")[1]), ticker, label, ago(0), score));
// The same story graded for a second covered name, in the same pass.
const also = (env, ref, ticker, score, event) => run(env, `INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, event_type, read_source, confidence, flags, graded_at, universe_id)
  VALUES (?, ?, 'r', 'v', 'm', ?, 'digest', 'synthetic', ?, 1, 0.8, '[]', ?, 'u1')`, Number(ref.split(":")[1]), ticker, score, event, ago(DAY));
const entity = (env, key, name) => run(env, "INSERT INTO entities (key, kind, name, status, origin, created_at, updated_at) VALUES (?, 'company', ?, 'private', 'admin', ?, ?)", key, name, ago(DAY), ago(DAY));
const get = async (env, path = "/p/recs") => pfetch(worker, env, path, { cookie: await sessionCookie(env) });
const draw = async (env, over = {}) => String((await R.recsView({ auth: { ok: true }, recsOn: true, env, url: new URL(`${ORIGIN}/p/recs`), now: NOW, nonce: "n", ...over })).body);
const split = (t) => { const [top, off = ""] = t.split('<div class="rec-off">'); return { top, off }; };
const idsIn = (t) => [...t.matchAll(/ id="r(\d+)"/g)].map((m) => Number(m[1]));
const blockOf = (t, id) => { const at = t.indexOf(` id="r${id}"`); assert.ok(at > 0, `row ${id}`); return t.slice(at, t.indexOf("</form>", at)); };

test("page: the strong names stand on top with the reason, the best story and Save, Not for me and Later; the rest waits closed", async () => {
  const env = env0();
  const a = rec(env, "Synthco Card Widgets", [graded(env, "coverage", { score: 85, title: "TST signs &amp; ships a synthetic deal" })], { candidate: { relation: "customer", about: "Maker of made-up widgets" } });
  const b = rec(env, "Synthco Waiting Widgets", [graded(env, "coverage", { score: 60 })]);
  const { top, off } = split(await draw(env));
  assert.deepEqual([idsIn(top), idsIn(off)], [[a], [b]]);
  const card = blockOf(top, a);
  for (const s of ["Synthco Card Widgets", '<span class="badge">New</span>', "Maker of made-up widgets", "Named in a TST story", "TST signs &amp; ships a synthetic deal", 'href="https://news.example.com/g/',
    "Graded 85 · Company newsroom · Mar 17, 2026", '<button type="submit" value="approve">Save</button>', '<button type="submit" value="reject">Not for me</button>',
    '<button type="submit" value="snooze">Later (30 days)</button>', "<summary>Change</summary>", '<option value="not_relevant" selected>Not relevant</option>']) assert.ok(card.includes(s), s);
  assert.match(top, /1 name is strong enough to show\./);
  assert.match(off, /^<details><summary>Not shown yet \(1\)<\/summary>/, "closed until tapped");
  assert.match(off, /<details><summary>Not enough yet \(1\)<\/summary>/);
  for (const s of ["Seen with TST", "Graded 60", ">Save</button>", ">Not for me</button>", ">Later (30 days)</button>"]) assert.ok(blockOf(off, b).includes(s), s);
  assert.doesNotMatch(top + off, /<option value="rival" selected>|>Approve<|name="edge_kind"/, "TST is no registry entry here, so no link is offered");
  entity(env, "TST", "Synthetic Test Co");
  const linked = split(await draw(env)).top;
  for (const s of ["Link to TST<select", '<option value="customer" selected>Customer</option>']) assert.ok(linked.includes(s), s);
});

test("page: every open row is there exactly once, in its group, and the counts add up; no paging and no kind filter", async () => {
  const env = env0(), all = [];
  for (let i = 0; i < 40; i++) all.push(rec(env, `Synthwait ${i} Widgets`));
  for (const [name, o] of [["Synthlink One", { kind: "edge" }], ["Exampleville", { kind: "legistar" }], ["INC.", {}], ["Department of Examples", {}], ["Example Capital", {}],
    ["Synthsearched", { candidate: { known: '["sheet_term:TST"]' } }], ["Madeupco Motors", {}], ["Missed sources", { kind: "source_class", subject: "" }]]) all.push(rec(env, name, [], o));
  all.push(rec(env, "Synthbought Works", [], { candidate: { relation: "acquired" } }));
  rec(env, "Synthclosed Works", [], { status: "rejected" });
  rec(env, "Synthother Works", [], { u: (run(env, "INSERT OR IGNORE INTO universes (id, label, created_at) VALUES ('u2', 'x', ?)", ago(0)), "u2") });
  const r = await get(env);
  assert.equal(r.status, 200);
  const { top, off } = split(r.text);
  assert.deepEqual([...idsIn(top), ...idsIn(off)].sort((x, y) => x - y), all);
  assert.match(r.text, />Open \(49\)</);
  assert.match(off, /Not shown yet \(48\)/);
  assert.deepEqual([...off.matchAll(/<summary>([^<(]+) \((\d+)\)<\/summary>/g)].slice(1).map((m) => [m[1], Number(m[2])]), [["Not enough yet", 40], ["Public buyers and agencies", 1],
    ["Links between names you already follow", 1], ["Already followed or searched", 2], ["Cities and counties", 1], ["Lenders, funds and legal agents", 1], ["Not a company name", 2]]);
  assert.equal((r.text.match(/value="approve"/g) || []).length, 49, "each with its buttons");
  assert.doesNotMatch(r.text, /aria-label="Kind"|more=/);
  assert.deepEqual(idsIn((await get(env, "/p/recs?kind=edge&more=30")).text).length, 49, "an old address shows the same whole page");
});

test("page: a new story, a later purchase and the owner's number move a name by themselves; a removed number takes it back", async () => {
  const env = env0();
  const low = graded(env, "aux", { score: 40, entity: "Someone Else" }), high = graded(env, "coverage", { score: 90 });
  const a = rec(env, "Synthnew Widgets"), b = rec(env, "Synthpartner Widgets", [], { candidate: { relation: "partner" } }), c = rec(env, "Synthgraded Widgets", [low]), d = rec(env, "Synthlowered Widgets", [high]);
  const top = async () => idsIn(split(await draw(env)).top).sort((x, y) => x - y);
  assert.deepEqual(await top(), [d]);
  graded(env, "aux", { score: 78, entity: "Synthnew Widgets, Inc.", event: "financing", title: "Synthnew raises $12 million" });
  run(env, "UPDATE recommendations SET seen = ? WHERE id = ?", JSON.stringify([graded(env, "coverage", { score: 30, event: "acquisition" })]), b);
  const mark = typed(env, "aux", low, null, 71);
  typed(env, "coverage", high, "TST", 30);
  assert.deepEqual(await top(), [a, b, c]);
  assert.match(await draw(env), /In a story you graded 71/);
  run(env, "INSERT INTO label_removals (pipeline, feedback_id, item_id, label, universe_id, removed_at) VALUES ('aux', ?, ?, 'medium', 'u1', ?)", mark, Number(low.split(":")[1]), ago(0));
  assert.deepEqual(await top(), [a, b], "a removed number no longer counts");
  assert.deepEqual(idsIn(split(await draw({ ...env, LABEL_REMOVE: "off" })).top).length, 3, "as everywhere else, it counts while LABEL_REMOVE is off");
});

test("page: the reason names the company of the story that opened the door, not the stored relation's; two names on a card keep their own buttons", async () => {
  const env = env0();
  const seen = [graded(env, "coverage", { score: 74, ticker: "TS2", at: ago(16 * DAY), title: "The TS2 story" }), graded(env, "aux", { score: 81, entity: "Synthfriend Works", at: ago(2 * DAY), title: "The other story" })];
  const a = rec(env, "Synthtwice Widgets", seen, { subject: "Synthfriend Works" }), two = blockOf(split(await draw(env)).top, a);
  assert.match(two, /Named in a TS2 story, one of 2 strong stories over more than a week</);
  assert.ok(two.indexOf("The other story") > 0 && two.indexOf("The other story") < two.indexOf("The TS2 story"), "the best one, then the one the reason names");
  const deal = graded(env, "coverage", { score: 88 });
  const b = rec(env, "Synthhold Group", [deal], { candidate: { about: "Made-up owner of Boatworks Lake" } }), c = rec(env, "Boatworks Lake", [deal]);
  const { top } = split(await draw(env)), card = top.split("<article").find((x) => x.includes("Boatworks Lake</h3>") || x.includes("Boatworks Lake <span"));
  assert.deepEqual(idsIn(card), [c, b]);
  assert.deepEqual([...card.matchAll(/data-id="(\d+)"/g)].map((m) => Number(m[1])), [c, b]);
  assert.equal(card.split("Named in a TST story").length, 2, "the same reason and story once");
  assert.equal(card.split("Graded 88").length, 2);
});

test("page: a rival's win counts its covered names from the tags or from the minus signs, whichever holds more", async () => {
  const env = env0(), win = { score: 71, event: "contract" };
  graded(env, "aux", { ...win, entity: "Synthrival One", affects: "TST,TS2,NOTOURS" });
  graded(env, "aux", { ...win, event: "program_award", entity: "Synthrival Two", affects: "TST", reads: [{ ticker: "TST", direction: "-" }, { ticker: "TS2", direction: "-" }, { ticker: "TS3", direction: "-" }] });
  graded(env, "aux", { ...win, entity: "Synthrival Three", affects: "TST,NOTOURS", reads: [{ ticker: "TS2", direction: "+" }] });
  const [one, two, three] = ["One", "Two", "Three"].map((x) => rec(env, `Synthrival ${x}`));
  const { top, off } = split(await draw(env));
  assert.match(blockOf(top, one), /Its own contract, in the same field as TST and TS2</);
  assert.match(blockOf(top, two), /Its own program win, in the same field as TST, TS2 and TS3</);
  assert.ok(idsIn(off).includes(three));
});

test("page: a purchase is claimed only as far as the stored relation or a filing says so, and never the wrong way round", async () => {
  const env = env0(), deal = () => graded(env, "coverage", { score: 60, event: "acquisition" });
  const line = async (id) => /<p class="rec-w">([^<]*)</.exec(blockOf(split(await draw(env)).top, id))?.[1];
  for (const [relation, words] of [["acquired", "TST bought it or is buying it"], ["subsidiary", "Part of TST"], ["acquirer", "It bought TST or is buying it"], ["partner", "Named in a TST deal story"],
    ["supplier", "Named in a TST deal story"], [undefined, "Named in a TST deal story"]]) {
    assert.equal(await line(rec(env, `Synthdeal ${relation} Works`, [deal()], { candidate: { relation } })), words, String(relation));
  }
  const filed = rec(env, "Synthfiled Works");
  run(env, "UPDATE recommendations SET triggers = ? WHERE id = ?", JSON.stringify([{ trigger: "sec_201", at: ago(DAY), ref: "sec:1" }]), filed);
  assert.equal(await line(filed), "TST bought it or is buying it, by an SEC filing");
  const both = deal();
  also(env, both, "TS2", 79, "partnership");
  assert.equal(await line(rec(env, "Synthboth Works", [both], { candidate: { relation: "acquired" } })), "TST bought it or is buying it", "the buyer is the stored one, not the name graded highest");
});

test("page: a story graded for two covered names counts for each, with that name's own grade, event and owner's number", async () => {
  const env = env0(), top = async (id) => idsIn(split(await draw(env)).top).includes(id);
  const bought = graded(env, "coverage", { score: 60, event: "acquisition" }), a = rec(env, "Synthlater Works", [bought], { candidate: { relation: "partner" } });
  also(env, bought, "TS2", 78, "competitor");
  assert.equal(await top(a), true, "TST's purchase counts though TS2 is graded higher");
  const strong = graded(env, "coverage", { score: 91 }), b = rec(env, "Synthmarked Works", [strong]);
  also(env, strong, "TS2", 77, "product");
  typed(env, "coverage", strong, "TS2", 12);
  assert.equal(await top(b), true, "a low number for TS2 leaves TST's grade alone");
  typed(env, "coverage", strong, "TST", 13);
  assert.equal(await top(b), false);
  typed(env, "coverage", strong, "TS3", 73);
  assert.match(blockOf(split(await draw(env)).top, b), /In a story you graded 73/, "a number for a name the story has no grade for counts too");
});

test("page: an own source that left the list and has been silent for 90 days no longer makes a name followed; a row with no story says where it is from", async () => {
  const env = env0();
  for (const [i, days] of [[1, 89], [2, 91]]) run(env, `INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, nm_first_seen, ingested_at, state, coverage_subject)
    VALUES (?, ?, ?, ?, 'private', ?, 'x', ?, ?, 'pending', 0)`, 910000 + i, `syn_gone_${i}`, `synthgone${i}`, `Synthgone ${i} Works`, `https://own.example.com/${i}`, ago(days * DAY), ago(days * DAY));
  const [a, b] = [1, 2].map((i) => rec(env, `Synthgone ${i} Works`, [graded(env, "coverage", { score: 90 })]));
  const { top, off } = split(await draw(env));
  assert.deepEqual([idsIn(top), idsIn(off)], [[b], [a]]);
  const from = (ref) => { const id = rec(env, `Synthfrom ${ref} Works`, [], { evidence: [{ ref, title: null, url: null }] });
    run(env, "UPDATE recommendations SET triggers = ? WHERE id = ?", JSON.stringify([{ trigger: "register_nominee", ref }]), id); return id; };
  const [tx, us, other] = ["nm:txdmv_av_vehicles:SYNTH", "nm:fmcsa_census:SYNTH", "nm:other:SYNTH"].map(from), bare = rec(env, "Synthbare Works"), link = rec(env, "Synthlink One", [], { kind: "edge", subject: "" });
  const page = split(await draw(env)).off;
  for (const [id, words] of [[tx, "From the Texas vehicle register; no story yet"], [us, "From the U.S. truck safety register; no story yet"], [other, "From a government register; no story yet"],
    [bare, "No story is stored for it"], [link, "Already in Zenith; which name it is linked with is not recorded"]]) assert.ok(blockOf(page, id).includes(words), words);
});

test("page: a name with a source of its own, or in the registry, is followed; another analyst's rows and stories are never read", async () => {
  const env = env0(), at = ago(DAY);
  run(env, `INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, nm_first_seen, ingested_at, state, coverage_subject)
    VALUES (900001, 'managed_synthown', 'synthown', 'Synthown Labs', 'private', 'https://own.example.com/1', 'x', ?, ?, 'pending', 0)`, at, at);
  run(env, "INSERT INTO entities (key, kind, name, status, origin, created_at, updated_at) VALUES ('synthreg', 'company', 'Synthreg Works', 'private', 'admin', ?, ?)", at, at);
  const own = rec(env, "Synthown Labs"), reg = rec(env, "Synthreg Works Inc."), other = rec(env, "Synthforeign Widgets", [graded(env, "coverage", { score: 95, u: "u2" })]);
  const { top, off } = split(await draw(env));
  assert.deepEqual(idsIn(top), []);
  assert.match(top, /No name is strong enough right now\./);
  const followed = off.slice(off.indexOf("Already followed"));
  assert.deepEqual(idsIn(followed), [own, reg]);
  assert.doesNotMatch(blockOf(off, other), /Graded 95/);
  for (const [name, sql] of Object.entries(R.GATE_SQL)) {
    const s = typeof sql === "function" ? sql(true) : sql;
    assert.match(s, /^SELECT /, name);
    if (name === "entities") assert.doesNotMatch(s, /\?/, "shared facts, no universe");
    else assert.match(s, name === "ids" ? /lens IN \('shared', \?1\)/ : /universe_id = \?1/, name);
  }
  for (const t of ["items i", "aux_items i"]) assert.ok([R.GATE_SQL.coverage(true), R.GATE_SQL.aux(true)].some((s) => s.includes(`JOIN ${t} ON i.id = w.value AND i.universe_id = ?1`)), t);
});

test("page: it only reads: with the gate on the view runs SELECTs alone and changes no table", async () => {
  const env = env0(), seen = [];
  rec(env, "Synthco Card Widgets", [graded(env, "coverage", { score: 85 })]);
  const spy = spyDb(env.DB), before = env.DB.rows("SELECT total_changes() AS n")[0].n;
  await draw({ ...env, DB: spy });
  seen.push(...spy.seen.filter((s) => s !== "batch"));
  assert.equal(seen.length, 9);
  for (const s of seen) assert.match(s, /^\s*SELECT /);
  assert.equal(env.DB.rows("SELECT total_changes() AS n")[0].n, before);
});

test("page: every field is escaped, a link that is no web address is text, and a row without a graded story shows its evidence", async () => {
  const env = env0(), x = '"><img src=x onerror=alert(1)>';
  rec(env, x, [], { subject: x, proposal: { edge: { kind: x }, ambiguous: [x] }, evidence: [{ url: "javascript:alert(1)", title: x, at: x }], candidate: { about: x, known: x } });
  const ok = rec(env, "Synthfiled Widgets", ["sec:1", "coverage:999", "bad"], { evidence: [{ url: "https://filings.example.com/1", title: "A made-up filing", at: ago(2 * DAY) }] });
  const t = await draw(env);
  assert.doesNotMatch(t, /<img|href="javascript/);
  assert.match(blockOf(t, ok), /<a href="https:\/\/filings\.example\.com\/1"[^>]*>A made-up filing<\/a><\/p>\n<p class="meta">filings\.example\.com · Mar 16, 2026</);
});

// The page's own script, run on a stand-in for one row's form. tap(action) presses a button; answer(status, body) ends the oldest
// request on its way.
const scriptOf = (t) => /<script nonce="[^"]+">(\s*\(function[\s\S]*?)<\/script>/.exec(t)[1];
function pressable(code) {
  const classes = new Set(["rec"]), line = { textContent: "" }, sent = [], waiting = [];
  let submit = null;
  const form = { id: "", dataset: { id: "7" }, querySelector: (s) => (s === ".status" ? line : s === "[name=reason]" ? { value: "not_relevant" } : null),
    classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c) } };
  class Xhr { open() {} setRequestHeader() {} send(body) { sent.push(JSON.parse(body)); waiting.push(this); } }
  new Function("document", "XMLHttpRequest", code)({ addEventListener: (type, f) => { if (type === "submit") submit = f; }, querySelectorAll: () => [] }, Xhr);
  return { sent, said: () => line.textContent, tap: (value) => submit({ target: form, submitter: { value }, preventDefault() {} }),
    answer: (status, body) => { const x = waiting.shift(); x.status = status; x.responseText = JSON.stringify(body); x.onload(); } };
}

test("page: a second tap sends nothing while the first is on its way or saved; after a refusal the row can be pressed again", async () => {
  const env = env0();
  rec(env, "Synthco Card Widgets", [graded(env, "coverage", { score: 85 })]);
  const p = pressable(scriptOf(await draw(env)));
  p.tap("snooze"); p.tap("snooze"); p.tap("approve");
  assert.deepEqual(p.sent, [{ id: 7, action: "snooze" }]);
  p.answer(200, { ok: true });
  p.tap("snooze");
  assert.deepEqual([p.sent.length, p.said()], [1, "Away for 30 days, under Snoozed."]);
  const q = pressable(scriptOf(await draw(env)));
  q.tap("reject"); q.answer(500, {});
  assert.equal(q.said(), "Not saved: something went wrong in Zenith (500). Try again later.");
  q.tap("reject"); q.answer(200, { ok: true });
  assert.deepEqual([q.sent.length, q.said()], [2, "Moved to Rejected."]);
});

test("page: a refusal is told in plain words", async () => {
  const env = env0();
  rec(env, "Synthco Card Widgets");
  const code = scriptOf(await draw(env));
  for (const [status, error, words] of [[403, "forbidden", "you are signed out. Sign in again, then try once more."], [409, "recommendation 7 is snoozed: snooze applies to open only", "this one was already decided. Reload the page."],
    [409, "recommendation 7 changed while deciding: reload", "this one was already decided. Reload the page."], [409, "recommendation 7: no ok Legistar probe yet", "no meeting feed was found for this place."],
    [400, "registry: id display_name: equals a live name of another entity (syn); give same_as or also_entity", "Zenith already has another entry under this name."],
    [409, "recommendation 7: no usable entity name", "Zenith cannot record this name."], [409, "registry not ready", "something went wrong in Zenith (409). Try again later."]]) {
    const p = pressable(code);
    p.tap("approve"); p.answer(status, { error });
    assert.equal(p.said(), `Not saved: ${words}`, error);
  }
});

test("page: Save works for a name seen with someone the registry does not hold: the name is recorded, the link is left out and noted", async () => {
  const env = env0();
  run(env, "INSERT INTO meta (key, value) VALUES ('registry_version', 'syn')");
  const id = rec(env, "Synthsaved Widgets", [graded(env, "coverage", { score: 85 })], { subject: "Synthunknown" });
  const save = async (x) => pfetch(worker, env, "/p/api/recs/decide", { method: "POST", cookie: await sessionCookie(env), origin: ORIGIN, json: { action: "approve", id: x } });
  const r = await save(id);
  assert.equal(r.status, 200, r.text);
  const saved = JSON.parse(env.DB.rows("SELECT applied FROM recommendations WHERE id = ?", id)[0].applied);
  assert.deepEqual(saved.skipped, [{ kind: "edge", value: "Synthunknown customer", why: "no registry entry" }]);
  assert.deepEqual(env.DB.rows("SELECT key FROM entities").map((e) => e.key), ["synthsaved_widgets"]);
  assert.equal(env.DB.rows("SELECT COUNT(*) AS n FROM entity_edges")[0].n, 0);
  entity(env, "TST", "Synthetic Test Co");
  assert.equal((await save(rec(env, "Synthlinked Widgets"))).status, 200);
  assert.deepEqual(env.DB.rows("SELECT from_key, kind, to_key FROM entity_edges").map((e) => ({ ...e })), [{ from_key: "TST", kind: "customer", to_key: "synthlinked_widgets" }], "a held one keeps its link");
});

test("page: the buttons send what they sent before; a saved row says where it went; the other tabs and their Approve stay", async () => {
  const env = env0(), id = rec(env, "Synthco Card Widgets", [graded(env, "coverage", { score: 85 })]);
  const t = (await get(env)).text;
  for (const s of ["Saved. It is under Approved now.", "Moved to Rejected.", "Away for 30 days, under Snoozed.", '"/p/api/recs/decide"', "Not saved: "]) assert.ok(t.includes(s), s);
  assert.doesNotThrow(() => new Function(scriptOf(t)));
  const r = await pfetch(worker, env, "/p/api/recs/decide", { method: "POST", cookie: await sessionCookie(env), origin: ORIGIN, json: { action: "snooze", id } });
  assert.equal(r.status, 200, r.text);
  const away = (await get(env, "/p/recs?status=snoozed&kind=entity")).text;
  for (const s of [">Approve</button>", 'aria-label="Kind"', '<a href="/p/recs">Open (0)</a>', ">Snoozed (1)</a>"]) assert.ok(away.includes(s), s);
});

test("page: the older look marks the lines that open and the newer one, which marks them itself, does not; both keep the page's own nonce", async () => {
  const env = env0();
  rec(env, "Synthco Card Widgets", [graded(env, "coverage", { score: 85 })]);
  const style = (t) => /<style nonce="n">([^<]*)<\/style>/.exec(t)[1], older = style(await draw(env)), newer = style(await draw(env, { look: true }));
  assert.ok(older.includes("summary::after") && !newer.includes("summary::after"));
  assert.ok([older, newer].every((s) => s.includes("min-height:44px")), "a full tap height");
  assert.ok([older, newer].every((s) => /details\[open\]>summary\{position:sticky/.test(s)), "an open group keeps its title in sight");
  assert.equal((await get({ ...env, LOOK: "on" })).status, 200);
});

test("Phone alerts has one quiet link to Recommendations at its foot in both looks, while RECS is on; without it the page is as before", async () => {
  const push = { PUSH_ENABLED: "1", VAPID_PUBLIC_KEY: Buffer.alloc(65, 4).toString("base64url"), LOOK: "on" }, LINK = /<p class="al-recs"><a href="\/p\/recs">Recommendations<\/a><\/p>\n<\/section>/;
  for (const LOOK of ["on", "off"]) {
    const on = await get(env0({ ...push, LOOK }), "/p/alerts"), off = await get(env0({ ...push, LOOK, RECS: "off" }), "/p/alerts");
    assert.equal(on.status, 200);
    assert.match(on.text, LINK);
    assert.ok(on.text.indexOf("al-note\">") < on.text.indexOf("al-recs\">"), "after the last note");
    assert.doesNotMatch(off.text, /al-recs|href="\/p\/recs"/);
  }
});

test("RECS_GATE off, unset or anything else: the page is the one before the gate, byte for byte, on every tab", async () => {
  const sha = (s) => createHash("sha256").update(s).digest("base64url");
  const env = { DB: zenithDb() }, one = (name, status, o = {}) => run(env, `INSERT INTO recommendations (universe_id, kind, target_key, subject, name, top_trigger, triggers, strength, proposal, evidence, seen, status, probe_state, created_at, last_seen_at)
    VALUES ('u1', ?, ?, 'TST', ?, 'sec_201', '[{"trigger":"sec_201"}]', ?, '{"edge":{"kind":"customer"}}', '[{"url":"https://news.example.com/a","title":"Synthetic","at":"2026-03-01T00:00:00.000Z"}]', '[]', ?, 'none', ?, ?)`,
  o.kind ?? "entity", name, name, o.strength ?? 50, status, ago(DAY), ago(DAY));
  for (let i = 0; i < 32; i++) one(`Synthco Page ${i}`, "open", { strength: 90 - i });
  for (const s of ["approved", "rejected", "snoozed", "known"]) one(`Synthco ${s}`, s);
  one("Exampleville", "open", { kind: "legistar" });
  const got = {};
  for (const q of ["", "?more=30", "?kind=legistar", "?status=approved", "?status=rejected", "?status=snoozed", "?status=known&kind=entity", "?status=history"]) {
    const url = new URL(`${ORIGIN}/p/recs${q}`), pages = await Promise.all([undefined, "off", "", "yes"].map((RECS_GATE) => draw({ ...env, RECS_GATE }, { url })));
    assert.equal(new Set(pages).size, 1, q);
    got[q] = sha(pages[0]);
  }
  assert.deepEqual(got, BEFORE);
});
// The same pages drawn by portal-recs.js as it was before the gate.
const BEFORE = {
  "": "QJk9VZkMua7AI_0inwv-vqUZemu8MAN5sPPHrtvoqH4",
  "?kind=legistar": "CZ_xwb2QFEuB9POrR0rfi9V4Md_6DCelR_rqj3AsVXo",
  "?more=30": "-areebLZLI1Z3-S-ZD3tB7WFxZ0Jc2gkMhBEXT5bxlQ",
  "?status=approved": "PrmCr3mJ8cLxf17zmNgnfYG4wr2CC5C4kxaZH7YuNYk",
  "?status=history": "ELiIZ48jFeJ_PyBPTkDeQDAp1Q6HlTUg3taSlIuztlQ",
  "?status=known&kind=entity": "hNW15sVpvZvRMtIZTmWzHjSq5c2gJu6zw79ZKmhLyhw",
  "?status=rejected": "FBw0BDxf8y4Ecv3gf0BVE6naS-ukDXgfchtk6Enkzw0",
  "?status=snoozed": "ZnJNduJRAJCrmoPQLYnJPOKkz5DJ2SAeVtr-5tq20Xg",
};
