// Trust texts and text segments (worker/src/trust-texts.js, worker/src/text-segments.js): the texts the
// quote checker may search for each stored grade, their classes, hashes, segments and seen ranges, and
// the admin metadata route. Synthetic rows only (example.com, syn_* sources and run ids).
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, existsSync } from "node:fs";
import { hookJsonImports, zenithDb, newsDb, TOKENS } from "./helpers/worker-env.js";

hookJsonImports();
const S = await import("../worker/src/text-segments.js");
const TT = await import("../worker/src/trust-texts.js");
const { default: worker, ALLOW } = await import("../worker/src/index.js");
const { loadTrustSets } = TT;

const sha = (s) => createHash("sha256").update(s).digest("hex");
const at = (h) => new Date(Date.UTC(2026, 5, 9, h)).toISOString();
const slices = (text, segs) => segs.map(([a, b]) => text.slice(a, b));

// --- Synthetic rows --------------------------------------------------------------------------------
let n = 0;
function item(env, over = {}) {
  const k = ++n;
  const it = { title: `Synthetic trust title ${k}`, url: `https://example.com/syn/t/${k}`, excerpt: null, excerpt_status: null, universe: "u1", ...over };
  return Number(env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified, ingested_at,
      state, skip_reason, attempts, role, affects, excerpt, excerpt_status, universe_id) VALUES (?, 'syn_src_t', 'TST', ?, ?, ?, NULL, ?, 1, ?, 'pending', NULL, 0, NULL, NULL, ?, ?, ?)`)
    .run(3000 + k, it.url, it.title, at(1), at(1), at(1), it.excerpt, it.excerpt_status, it.universe).lastInsertRowid);
}
function auxItem(env, over = {}) {
  const k = ++n;
  const it = { title: `Synthetic aux trust title ${k}`, excerpt: null, page: null, ...over };
  return Number(env.DB.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, published, category, nm_first_seen,
      ingested_at, state, attempts, coverage_subject, excerpt, excerpt_status, page_excerpt) VALUES (?, 'syn_src_ta', 'synthwing', 'Synthwing', 'private', ?, ?, ?, NULL, ?, ?,
      'pending', 0, 0, ?, ?, ?)`).run(4000 + k, `https://example.com/syn/ta/${k}`, it.title, at(1), at(1), at(1), it.excerpt, it.excerpt ? "ok" : null, it.page).lastInsertRowid);
}
function grade(env, itemId, gradedAt = at(10), why = "Synthetic grader why that is never loaded") {
  return Number(env.DB.db.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, flags, confidence, read_source, graded_at)
    VALUES (?, 'TST', ?, 'r-syn', 'syn-model', 75, 'digest', ?, '["reason:material"]', 0.8, 1, ?)`).run(itemId, `syn_run_g${++n}`, why, gradedAt).lastInsertRowid);
}
function auxGrade(env, itemId) {
  return Number(env.DB.db.prepare(`INSERT INTO aux_grades (item_id, run_id, entity, covered_ticker, score, band, why, reads_through, flags, confidence, read_source, graded_at)
    VALUES (?, 'syn_aux_t', 'Synthwing', NULL, 70, 'digest', 'Synthetic aux why', '[]', '["reason:material"]', 0.8, 1, ?)`).run(itemId, at(10)).lastInsertRowid);
}
function ledgerText(env, body, key = sha(body)) {
  env.DB.db.prepare("INSERT OR IGNORE INTO ledger_texts (sha, kind, chars, body, first_at) VALUES (?, 'input', ?, ?, ?)").run(key, body.length, body, at(1));
  return key;
}
// A served stamp: claim_inputs row of kind claim with the excerpt and autonomy block moved to ledger_texts.
function stamp(env, { pipeline = "coverage", itemId, claimId = "syn-claim-1", runId = "syn_run_t", title, url = "https://example.com/syn/s", excerpt = null,
  autonomy = null, status = "ok", cut = null, served = at(5) }) {
  const meta = { item_id: itemId, title, url, excerpt_status: status };
  let textSha = null;
  if (excerpt != null) { textSha = ledgerText(env, excerpt); meta.excerpt = { $text: textSha }; }
  if (autonomy != null) meta.autonomy_lines = { $text: ledgerText(env, autonomy) };
  if (cut) meta.cut = cut;
  return Number(env.DB.db.prepare(`INSERT INTO claim_inputs (universe_id, pipeline, kind, tier, item_id, claim_id, run_id, at, payload_sha, payload_chars, meta_json,
      text_sha, text_chars, excerpt_status) VALUES ('u1', ?, 'claim', 'served', ?, ?, ?, ?, ?, 10, ?, ?, ?, ?)`)
    .run(pipeline, itemId, claimId, runId, served, sha(`payload ${claimId} ${itemId}`), JSON.stringify(meta), textSha, excerpt?.length ?? 0, status).lastInsertRowid);
}
function gradeStamp(env, { pipeline = "coverage", gradeId, itemId, inputId = null, claimId = null, runId = null, tie = inputId == null ? "none" : "claim" }) {
  env.DB.db.prepare(`INSERT INTO grade_stamps (pipeline, grade_id, universe_id, item_id, input_id, tie, via, run_id, claim_id, at)
    VALUES (?, ?, 'u1', ?, ?, ?, ?, ?, ?, ?)`).run(pipeline, gradeId, itemId, inputId, tie, tie === "probable" ? "backfill" : "grader", runId, claimId, at(10));
}
// A probable stamp: the backfill's reconstruction of a grade's input, recorded after the grade.
function probable(env, { itemId, gradeId, tier, title, excerpt = null, autonomy = null, recorded = at(20) }) {
  const meta = { item_id: itemId, title, url: "https://example.com/syn/p", excerpt_status: "ok" };
  let textSha = null;
  if (excerpt != null) { textSha = ledgerText(env, excerpt); meta.excerpt = { $text: textSha }; }
  if (autonomy != null) meta.autonomy_lines = { $text: ledgerText(env, autonomy) };
  return Number(env.DB.db.prepare(`INSERT INTO claim_inputs (universe_id, pipeline, kind, tier, item_id, for_grade_id, at, payload_chars, meta_json, text_sha,
      text_chars, excerpt_status) VALUES ('u1', 'coverage', 'probable', ?, ?, ?, ?, 0, ?, ?, ?, 'ok')`)
    .run(tier, itemId, gradeId, recorded, JSON.stringify(meta), textSha, excerpt?.length ?? 0).lastInsertRowid);
}
function doc(env, { pipeline = "coverage", itemId, body, kind = "page", fetched = at(3), excerpt = null, parts = "{}", truncated = 0, key = sha(body) }) {
  const id = Number(env.DB.db.prepare(`INSERT INTO doc_texts (universe_id, pipeline, item_id, source_kind, status, fetched_at, sha, full_chars, chars, bytes, truncated,
      excerpt_sha, parts_json, body) VALUES ('u1', ?, ?, ?, 'ok', ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(pipeline, itemId, kind, fetched, key, body.length, body.length, Buffer.byteLength(body), truncated, excerpt ? sha(excerpt) : null, parts, body).lastInsertRowid);
  return id;
}
function cutRow(env, { pipeline = "coverage", itemId, docId, excerpt }) {
  env.DB.db.prepare(`INSERT INTO doc_cuts (universe_id, pipeline, item_id, doc_id, excerpt_sha, at, v, source_kind, budget, chars_in, chars_out, anchored, cut_any,
      rebuilt, detail_json) VALUES ('u1', ?, ?, ?, ?, ?, 1, 'page', 2500, 100, 50, 1, 1, 1, '{}')`).run(pipeline, itemId, docId, sha(excerpt), at(3));
}
const newEnv = () => ({ DB: zenithDb(), NEWS: newsDb(), ...TOKENS });
const g = (grade_id, item_id, over = {}) => ({ grade_id, item_id, graded_at: at(10), claim_id: "syn-claim-1", run_id: "syn_run_t", ...over });
const load = (env, grades, over = {}) => loadTrustSets(env.DB, { pipeline: "coverage", universe: "u1", grades, ...over });

const PARA_A = "Synthetic first paragraph says the team will ship units to customers in several regions next quarter.";
const PARA_B = "Synthetic third paragraph says the board approved a supply agreement with partners under the program.";
const BODY = `${PARA_A}\nSynthetic second paragraph the excerpt left out, about a pilot phase at one plant site.\n${PARA_B}`;
const EXCERPT = `${PARA_A} \u2026 ${PARA_B}`;

// --- Segments --------------------------------------------------------------------------------------
test("TT-1: excerptSegments leaves out gap markers, the exhibit label, Federal Register labels and pdf list numbers", () => {
  const t1 = "First part of the text \u2026 second part\nEX-99.1: exhibit text";
  assert.deepEqual(slices(t1, S.excerptSegments(t1)), ["First part of the text", "second part", "exhibit text"]);
  // A source ellipsis between spaces also splits (fails closed); one with no spaces does not.
  const t2 = "words before \u2026 words after and \u2026tight";
  assert.deepEqual(slices(t2, S.excerptSegments(t2)), ["words before", "words after and \u2026tight"]);
  const fr = "Proposed rule: Synthetic standards\nAgency: Synthetic Office; Second Synthetic Bureau\nDates: Comments by a date\nSynthetic abstract line.";
  const want = ["Proposed rule", "Synthetic standards", "Synthetic Office", "Second Synthetic Bureau", "Comments by a date", "Synthetic abstract line."];
  assert.deepEqual(slices(fr, S.excerptSegments(fr, { kind: "fedreg" })), want);
  assert.deepEqual(slices(fr, S.excerptSegments(fr, { url: "https://www.federalregister.gov/d/2099-00001" })), want);
  assert.deepEqual(slices(fr, S.excerptSegments(fr, { url: "https://example.com/federalregister.gov" })), [fr], "only the host counts");
  const pdf = "1) First list line\n12) Second line\n1234) not a list number\nplain 3) inside";
  assert.deepEqual(slices(pdf, S.excerptSegments(pdf, { status: "pdf" })), ["First list line\n", "Second line\n1234) not a list number\nplain 3) inside"]);
  assert.deepEqual(slices(pdf, S.excerptSegments(pdf, { status: "ok" })), [pdf]);
  assert.deepEqual(S.excerptSegments(""), []);
  assert.deepEqual(S.excerptSegments(null), []);
  assert.deepEqual(slices(" \u2026 x \u2026 ", S.excerptSegments(" \u2026 x \u2026 ")), ["x"]);
});

test("TT-2: docSegments splits at part ranges, every blank-line join and form feeds", () => {
  const filing = "Synthetic filing text.", exhibit = "Synthetic exhibit text.";
  const sec = `${filing}\n\n${exhibit}`;
  const parts = JSON.stringify({ filing: [0, filing.length], exhibit: [filing.length + 2, sec.length] });
  assert.deepEqual(slices(sec, S.docSegments(sec, { source_kind: "sec", parts_json: parts })), [filing, exhibit]);
  assert.deepEqual(slices(sec, S.docSegments(sec, { source_kind: "sec", parts_json: "{}" })), [filing, exhibit], "the join splits without parts too");
  assert.deepEqual(slices(sec, S.docSegments(sec, { source_kind: "sec", parts_json: "not json" })), [filing, exhibit]);
  const cut = `${filing}\n\nSynthetic exhibit`;
  assert.deepEqual(slices(cut, S.docSegments(cut, { source_kind: "sec", parts_json: { filing: [0, 9], exhibit: [filing.length + 2, cut.length] } })),
    ["Synthetic", "Synthetic exhibit"], "text outside the part ranges is left out");
  const head = "Notice: Synthetic notice\nAgency: Synthetic Office\nSynthetic abstract.";
  const fr = `${head}\n\nSynthetic supplementary text.`;
  const frParts = JSON.stringify({ head: [0, head.length], supplementary: [head.length + 2, fr.length] });
  assert.deepEqual(slices(fr, S.docSegments(fr, { source_kind: "fedreg", parts_json: frParts })),
    ["Notice", "Synthetic notice", "Synthetic Office", "Synthetic abstract.", "Synthetic supplementary text."]);
  assert.deepEqual(slices(head, S.docSegments(head, { source_kind: "fedreg", parts_json: "{}" })), ["Notice", "Synthetic notice", "Synthetic Office", "Synthetic abstract."]);
  const pdf = "Page one text\fPage two text\f\fPage four";
  assert.deepEqual(slices(pdf, S.docSegments(pdf, { source_kind: "pdf", parts_json: '{"pages":4}' })), ["Page one text", "Page two text", "Page four"]);
  const page = "A page\n\nwith a blank line \u2026 and an ellipsis";
  assert.deepEqual(S.docSegments(page, { source_kind: "page" }), [[0, page.length]]);
  assert.deepEqual(S.docSegments(page, { source_kind: "feed" }), [[0, page.length]]);
  assert.deepEqual(slices("a\nb\r\nc\u2028d", S.lineSegments("a\nb\r\nc\u2028d")), ["a", "b", "c", "d"]);
  assert.deepEqual(S.wholeSegment("one title"), [[0, 9]]);
});

test("TT-9: the display classes are the contract's, and the CLI's copies (when it holds them) have the same sources", () => {
  assert.equal(S.DISPLAY_BREAK.source, "\\r\\n|[\\n\\r\\v\\f\\u0085\\u2028\\u2029]");
  assert.equal(S.DISPLAY_DROP.source, "\\p{Cf}");
  assert.equal(S.DISPLAY_DROP.flags, "gu");
  assert.equal(S.DISPLAY_SPACE.source, "[\\u0000-\\u0008\\u000e-\\u001f\\u007f-\\u009f\\t]");
  assert.equal(S.DISPLAY_SPACE.flags, "g");
  for (const ch of ["\n", "\r", "\v", "\f", "\u0085", "\u2028", "\u2029"]) assert.ok(S.DISPLAY_BREAK.test(`a${ch}b`), JSON.stringify(ch));
  assert.ok(!S.DISPLAY_BREAK.test("a\tb"));
  // A copy must use the escaped form above: a raw U+2028 or U+2029 inside a regex literal is a syntax error.
  const cli = new URL("../grader/zenith.mjs", import.meta.url);
  const src = existsSync(cli) ? readFileSync(cli, "utf8") : "";
  for (const name of ["DISPLAY_BREAK", "DISPLAY_DROP", "DISPLAY_SPACE"]) {
    const at0 = src.indexOf(`const ${name} = /`);
    if (at0 === -1) continue;
    const line = src.slice(at0, src.indexOf("\n", at0));
    assert.ok(line.includes(`/${S[name].source}/${S[name].flags}`), name);
  }
});

test("TT-10: excerptCover gives the document intervals a two-paragraph excerpt shows; a short segment adds none", () => {
  const cover = S.excerptCover(BODY, EXCERPT, { status: "ok" });
  assert.deepEqual(cover, [[0, PARA_A.length], [BODY.indexOf(PARA_B), BODY.length]]);
  assert.deepEqual(S.excerptCover(BODY, `Synthetic first \u2026 ${PARA_B}`, { status: "ok" }), [[BODY.indexOf(PARA_B), BODY.length]], "under 40 chars: no interval");
  // A segment not found whole is looked up line by line.
  const twoLines = `${PARA_A}\nan extra line the document does not hold at all, long enough`;
  assert.deepEqual(S.excerptCover(BODY, twoLines), [[0, PARA_A.length]]);
  assert.deepEqual(S.excerptCover(BODY, "nothing of this is in the document, though long enough"), []);
  assert.deepEqual(S.excerptCover("", EXCERPT), []);
});

test("TT-10: the loader's document entry carries the excerpt cover as seen_ranges with no more_reads table", async () => {
  const env = newEnv();
  env.DB.exec("DROP TABLE IF EXISTS more_reads");
  assert.equal(env.DB.rows("SELECT name FROM sqlite_master WHERE name = 'more_reads'").length, 0);
  const it = item(env);
  const gid = grade(env, it);
  stamp(env, { itemId: it, title: "Synthetic served title", excerpt: EXCERPT });
  doc(env, { itemId: it, body: BODY });
  const d = (await load(env, [g(gid, it)])).get(gid).texts.find((t) => t.kind === "doc");
  assert.deepEqual(d.seen_ranges, [[0, PARA_A.length], [BODY.indexOf(PARA_B), BODY.length]]);
  // A quote inside a covered interval is in text the grader was shown; one outside is not.
  const inside = (q) => { const i = d.body.indexOf(q); return d.seen_ranges.some(([a, b]) => i >= a && i + q.length <= b) ? 1 : 0; };
  assert.equal(inside("ship units to customers"), 1);
  assert.equal(inside("pilot phase at one plant"), 0);
});

// --- Loader ----------------------------------------------------------------------------------------
test("TT-3: served title, excerpt and autonomy block; documents by date or link; newest 2 an item", async () => {
  const env = newEnv();
  const it = item(env, { title: "Synthetic current title", excerpt: "Synthetic current excerpt, changed after the claim." });
  const gid = grade(env, it, at(10));
  const autonomy = "AUTONOMY LINES\nline one of the block\nline two of the block";
  const input = stamp(env, { itemId: it, title: "Synthetic served title", excerpt: EXCERPT, autonomy });
  const old = doc(env, { itemId: it, body: "Synthetic oldest document body.", fetched: at(2) });
  const mid = doc(env, { itemId: it, body: BODY, fetched: at(3) });
  const linked = doc(env, { itemId: it, body: `${BODY}\nA later fetch of the same page.`, fetched: at(12), excerpt: EXCERPT });
  cutRow(env, { itemId: it, docId: linked, excerpt: EXCERPT });
  doc(env, { itemId: it, body: "Synthetic document fetched after the grade, not linked.", fetched: at(11) });
  const set = (await load(env, [g(gid, it)])).get(gid);
  assert.equal(set.status, "ok");
  assert.deepEqual(set.texts.map((t) => [t.trust, t.kind, t.seen]), [
    ["worker", "title", 1], ["worker", "excerpt", 1], ["worker", "doc", 0], ["worker", "doc", 0], ["computed", "autonomy", 1]]);
  const [title, ex, d1, d2, auto] = set.texts;
  assert.equal(title.body, "Synthetic served title");
  assert.deepEqual(title.ref, { input_id: input });
  assert.equal(ex.body, EXCERPT);
  assert.deepEqual(slices(EXCERPT, ex.segments), [PARA_A, PARA_B]);
  assert.deepEqual([d1.ref.doc_id, d2.ref.doc_id], [linked, mid], "the linked later fetch and the newest earlier one; the oldest is the third");
  assert.ok(!set.texts.some((t) => t.ref.doc_id === old));
  assert.deepEqual(slices(auto.body, auto.segments), ["AUTONOMY LINES", "line one of the block", "line two of the block"]);
  assert.ok(!set.texts.some((t) => t.body.includes("changed after the claim")), "a stamped grade gets no current text from the loader");
  // The link through the stamp's cut object counts as well.
  const env2 = newEnv();
  const it2 = item(env2);
  const gid2 = grade(env2, it2, at(10));
  const later = doc(env2, { itemId: it2, body: BODY, fetched: at(12) });
  stamp(env2, { itemId: it2, title: "Synthetic served title", excerpt: EXCERPT, cut: { status: "ok", doc: later } });
  assert.deepEqual((await load(env2, [g(gid2, it2)])).get(gid2).texts.filter((t) => t.kind === "doc").map((t) => t.ref.doc_id), [later]);
});

test("TT-3: the served stamp is found by claim id first, then the newest of the run, then through grade_stamps", async () => {
  const env = newEnv();
  const it = item(env);
  const [ga, gb, gc] = [grade(env, it), grade(env, it), grade(env, it)];
  stamp(env, { itemId: it, claimId: "syn-claim-a", title: "Synthetic title A", excerpt: "Synthetic excerpt served by claim A." });
  const inB = stamp(env, { itemId: it, claimId: "syn-claim-b", title: "Synthetic title B", excerpt: "Synthetic excerpt served by claim B." });
  const inC = stamp(env, { itemId: it, claimId: "syn-claim-c", runId: "syn_run_other", title: "Synthetic title C", excerpt: "Synthetic excerpt served by claim C." });
  gradeStamp(env, { gradeId: gc, itemId: it, inputId: inC, claimId: "syn-claim-c", runId: "syn_run_other" });
  const sets = await load(env, [g(ga, it, { claim_id: "syn-claim-a" }), g(gb, it, { claim_id: null }), g(gc, it, { claim_id: null, run_id: null })]);
  const excerptOf = (id) => sets.get(id).texts.find((t) => t.kind === "excerpt").body;
  assert.equal(excerptOf(ga), "Synthetic excerpt served by claim A.", "by claim id, though claim B is newer");
  assert.equal(excerptOf(gb), "Synthetic excerpt served by claim B.", "the newest stamp of the run");
  assert.equal(sets.get(gb).texts[0].ref.input_id, inB);
  assert.equal(excerptOf(gc), "Synthetic excerpt served by claim C.", "through grade_stamps");
  for (const id of [ga, gb, gc]) assert.deepEqual(sets.get(id).texts.map((t) => [t.kind, t.seen, t.tier]), [["title", 1, "served"], ["excerpt", 1, "served"]]);
});

test("TT-3: a probable stamp keeps its tier, and none of its texts or document ranges count as seen", async () => {
  const env = newEnv();
  const it = item(env);
  const [g1, g2] = [grade(env, it, at(10)), grade(env, it, at(10))];
  const autonomy = "AUTONOMY LINES\nsynthetic line";
  const p1 = probable(env, { itemId: it, gradeId: g1, tier: "changed_after", title: "Synthetic probable title", excerpt: EXCERPT, autonomy });
  const p2 = probable(env, { itemId: it, gradeId: g2, tier: "probable_unchanged", title: "Synthetic probable title", excerpt: EXCERPT });
  gradeStamp(env, { gradeId: g1, itemId: it, inputId: p1, tie: "probable" });
  gradeStamp(env, { gradeId: g2, itemId: it, inputId: p2, tie: "probable" });
  doc(env, { itemId: it, body: BODY });
  const sets = await load(env, [g(g1, it, { claim_id: null, run_id: null }), g(g2, it, { claim_id: null, run_id: null })]);
  const s1 = sets.get(g1);
  assert.equal(s1.status, "ok");
  assert.deepEqual(s1.texts.map((t) => [t.trust, t.kind, t.seen, t.tier ?? "-", t.at]), [["worker", "title", 0, "changed_after", at(20)],
    ["worker", "excerpt", 0, "changed_after", at(20)], ["worker", "doc", 0, "-", at(3)], ["computed", "autonomy", 0, "changed_after", at(20)]]);
  assert.equal(s1.texts[1].body, EXCERPT);
  assert.deepEqual(s1.texts[2].seen_ranges, [], "a probable excerpt shows no document range");
  assert.deepEqual(sets.get(g2).texts.map((t) => [t.kind, t.seen, t.tier ?? "-"]), [["title", 0, "probable_unchanged"], ["excerpt", 0, "probable_unchanged"], ["doc", 0, "-"]]);
  assert.deepEqual(sets.get(g2).texts[2].seen_ranges, []);
});

test("TT-3: a document fetched after the grade and linked only to a probable stamp's excerpt is not loaded", async () => {
  const env = newEnv();
  const it = item(env);
  const gid = grade(env, it, at(10));
  const p = probable(env, { itemId: it, gradeId: gid, tier: "changed_after", title: "Synthetic probable title", excerpt: EXCERPT });
  gradeStamp(env, { gradeId: gid, itemId: it, inputId: p, tie: "probable" });
  const before = doc(env, { itemId: it, body: BODY, fetched: at(3) });
  const after = doc(env, { itemId: it, body: `${BODY}
A later fetch of the same page.`, fetched: at(19), excerpt: EXCERPT });
  cutRow(env, { itemId: it, docId: after, excerpt: EXCERPT });
  const set = (await load(env, [g(gid, it, { claim_id: null, run_id: null })])).get(gid);
  assert.equal(set.status, "ok");
  assert.deepEqual(set.texts.filter((x) => x.kind === "doc").map((x) => x.ref.doc_id), [before], "only the document fetched before the grade");
});

test("TT-3: when a document read hits its row cap, each item is read on its own and keeps its newest 2", async () => {
  const env = newEnv();
  const gs = [];
  for (let k = 0; k < 20; k++) {
    const id = item(env);
    for (let d = 0; d < 4; d++) doc(env, { itemId: id, body: `Synthetic document ${d} of item ${id}.`, fetched: at(2 + d) });
    gs.push(g(grade(env, id), id, { claim_id: null, run_id: null }));
  }
  const sets = await load(env, gs);
  for (const x of gs) {
    assert.deepEqual(sets.get(x.grade_id).texts.filter((t) => t.kind === "doc").map((t) => t.body),
      [`Synthetic document 3 of item ${x.item_id}.`, `Synthetic document 2 of item ${x.item_id}.`], `item ${x.item_id}`);
  }
});

test("TT-3: documents stop at 120,000 characters an item; the rest of a document is not loaded", async () => {
  const big = (c) => c.repeat(70_000);
  const rows = { doc: [{ id: 9, item_id: 5, source_kind: "page", fetched_at: at(3), sha: "0".repeat(64), excerpt_sha: null, chars: 70_000, truncated: 1, parts_json: "{}", body: big("b") },
    { id: 8, item_id: 5, source_kind: "page", fetched_at: at(2), sha: "0".repeat(64), excerpt_sha: null, chars: 70_000, truncated: 1, parts_json: "{}", body: big("a") }] };
  const db = { prepare: (sql) => ({ bind: () => ({ all: async () => ({ results: sql === TT.DOCS_SQL ? rows.doc
    : sql === TT.STAMP_GRADE_SQL ? [] : sql === TT.CURRENT_SQL.coverage ? [{ id: 5, url: null, excerpt: null, excerpt_status: null, title: "Synthetic title" }] : [] }) }) }) };
  const set = (await loadTrustSets(db, { pipeline: "coverage", universe: "u1", grades: [g(1, 5, { claim_id: null, run_id: null })] })).get(1);
  const docs = set.texts.filter((t) => t.kind === "doc");
  assert.deepEqual(docs.map((d) => [d.ref.doc_id, d.chars, d.clipped ?? 0]), [[9, 70_000, 0], [8, 50_000, 1]]);
  assert.deepEqual(docs[1].segments, [[0, 50_000]]);
  assert.equal(docs.reduce((a, d) => a + d.chars, 0), 120_000);
  // The cut never splits a surrogate pair: one that would straddle it is left out whole.
  rows.doc[1] = { ...rows.doc[1], body: `${"a".repeat(49_999)}\u{1F600}${"a".repeat(19_999)}` };
  const split = (await loadTrustSets(db, { pipeline: "coverage", universe: "u1", grades: [g(1, 5, { claim_id: null, run_id: null })] })).get(1);
  const d2 = split.texts.filter((t) => t.kind === "doc")[1];
  assert.equal(d2.chars, 49_999);
  assert.ok(!/[\ud800-\udbff]$/.test(d2.body));
});

test("TT-3: an aux grade loads its served excerpt, and with no stamp its current excerpt and page text", async () => {
  const env = newEnv();
  const a = auxItem(env, { title: "Synthetic aux current title", excerpt: "Synthetic aux current excerpt.", page: "Synthetic aux stored page text." });
  const ga = auxGrade(env, a);
  const b = auxItem(env);
  const gb = auxGrade(env, b);
  stamp(env, { pipeline: "aux", itemId: b, claimId: "syn-aux-claim", runId: "syn_aux_t", title: "Synthetic aux served title", excerpt: "Synthetic aux served excerpt." });
  const sets = await loadTrustSets(env.DB, { pipeline: "aux", universe: "u1", grades: [
    { grade_id: ga, item_id: a, graded_at: at(10), claim_id: null, run_id: null }, { grade_id: gb, item_id: b, graded_at: at(10), claim_id: "syn-aux-claim", run_id: "syn_aux_t" }] });
  assert.deepEqual(sets.get(ga).texts.map((t) => [t.kind, t.seen, t.body]), [["title", 0, "Synthetic aux current title"],
    ["excerpt_now", 0, "Synthetic aux current excerpt."], ["excerpt_now", 0, "Synthetic aux stored page text."]]);
  assert.deepEqual(sets.get(gb).texts.map((t) => [t.kind, t.body]), [["title", "Synthetic aux served title"], ["excerpt", "Synthetic aux served excerpt."]]);
});

test("TT-4: fail closed: no stamp, a wrong-hash text or document, failing statements, maxChars and the 121st grade", async () => {
  // No stamp: the current excerpt and title, never marked seen.
  const env = newEnv();
  const it = item(env, { title: "Synthetic current title", excerpt: "Synthetic current excerpt \u2026 second part." });
  const gid = grade(env, it);
  const none = (await load(env, [g(gid, it, { claim_id: null, run_id: null })])).get(gid);
  assert.equal(none.status, "ok");
  assert.deepEqual(none.texts.map((t) => [t.trust, t.kind, t.seen]), [["worker", "title", 0], ["worker", "excerpt_now", 0]]);
  assert.deepEqual(none.texts[1].ref, { item_id: it });
  // A ledger text whose body does not hash to its key is dropped: partial.
  const env2 = newEnv();
  const it2 = item(env2);
  const g2 = grade(env2, it2);
  const fake = sha("the text the stamp names");
  ledgerText(env2, "a different body under that key", fake);
  env2.DB.db.prepare(`INSERT INTO claim_inputs (universe_id, pipeline, kind, tier, item_id, claim_id, run_id, at, payload_sha, payload_chars, meta_json, text_sha, text_chars)
    VALUES ('u1', 'coverage', 'claim', 'served', ?, 'syn-claim-1', 'syn_run_t', ?, ?, 10, ?, ?, 20)`)
    .run(it2, at(5), sha("p"), JSON.stringify({ title: "Synthetic served title", excerpt: { $text: fake } }), fake);
  const bad = (await load(env2, [g(g2, it2)])).get(g2);
  assert.equal(bad.status, "partial");
  assert.deepEqual(bad.texts.map((t) => t.kind), ["title"]);
  // A complete document whose body does not hash to its sha is dropped: partial; a truncated one is kept.
  const env3 = newEnv();
  const it3 = item(env3);
  const g3 = grade(env3, it3);
  stamp(env3, { itemId: it3, title: "Synthetic served title" });
  doc(env3, { itemId: it3, body: "Synthetic document with a wrong hash.", key: sha("another text") });
  doc(env3, { itemId: it3, body: "Synthetic truncated document start", key: sha("the whole text"), truncated: 1, fetched: at(2) });
  const d3 = (await load(env3, [g(g3, it3)])).get(g3);
  assert.equal(d3.status, "partial");
  assert.deepEqual(d3.texts.map((t) => [t.kind, t.body]), [["title", "Synthetic served title"], ["doc", "Synthetic truncated document start"]]);
  // Every statement throwing: unavailable, no texts.
  const throwing = { prepare() { throw new Error("syn failure"); } };
  const warn = console.warn; const lines = []; console.warn = (...a) => lines.push(a);
  try {
    const u = (await loadTrustSets(throwing, { pipeline: "coverage", universe: "u1", grades: [g(1, 2), g(3, 4, { claim_id: null, run_id: null })] }));
    assert.deepEqual([...u.values()].map((x) => [x.status, x.texts.length]), [["unavailable", 0], ["unavailable", 0]]);
    const failing = { prepare: () => ({ bind: () => ({ all: async () => { throw new TypeError("syn"); } }) }) };
    const u2 = await loadTrustSets(failing, { pipeline: "coverage", universe: "u1", grades: [g(1, 2, { claim_id: null, run_id: null })] });
    assert.deepEqual(u2.get(1), { grade_id: 1, status: "unavailable", texts: [] });
  } finally { console.warn = warn; }
  assert.ok(lines.length >= 1 && lines.every((l) => l.length === 2 && l[0] === "trust texts unavailable" && /^[A-Za-z]+$/.test(l[1])), "a fixed tag and the error's name");
  // Past maxChars the remaining grades are over_budget, with no texts.
  const env4 = newEnv();
  // A later grade that would still fit is over_budget too.
  const ids = [0, 1, 2].map(() => item(env4, { title: "T".repeat(30), excerpt: "E".repeat(70) }));
  ids.push(item(env4, { title: "T".repeat(10) }));
  const gs = ids.map((id) => g(grade(env4, id), id, { claim_id: null, run_id: null }));
  const capped = await load(env4, gs, { maxChars: 250 });
  assert.deepEqual(gs.map((x) => capped.get(x.grade_id).status), ["ok", "ok", "over_budget", "over_budget"]);
  assert.deepEqual(capped.get(gs[2].grade_id).texts, []);
  assert.deepEqual(capped.get(gs[3].grade_id).texts, []);
  // A failing link read (statement 3) makes a stamped grade partial; its texts still load.
  const env6 = newEnv();
  const it6 = item(env6);
  const g6 = grade(env6, it6);
  stamp(env6, { itemId: it6, title: "Synthetic served title", excerpt: EXCERPT });
  const noLinks = { prepare: (sql) => { if (sql === TT.LINKS_SQL) throw new Error("syn"); return env6.DB.prepare(sql); } };
  const warn6 = console.warn; console.warn = () => {};
  let partial;
  try { partial = (await loadTrustSets(noLinks, { pipeline: "coverage", universe: "u1", grades: [g(g6, it6)] })).get(g6); } finally { console.warn = warn6; }
  assert.equal(partial.status, "partial");
  assert.deepEqual(partial.texts.map((t) => t.kind), ["title", "excerpt"]);
  // A grade_stamps row that names another item is not this grade's stamp: the current texts are used.
  const env7 = newEnv();
  const a7 = item(env7, { title: "Synthetic title of item A", excerpt: "Synthetic current excerpt of item A." });
  const b7 = item(env7);
  const g7 = grade(env7, a7);
  const inB7 = stamp(env7, { itemId: b7, claimId: "syn-claim-b7", title: "Synthetic title of item B", excerpt: "Synthetic excerpt of item B." });
  gradeStamp(env7, { gradeId: g7, itemId: b7, inputId: inB7 });
  assert.deepEqual((await load(env7, [g(g7, a7, { claim_id: null, run_id: null })])).get(g7).texts.map((t) => [t.kind, t.seen, t.body]),
    [["title", 0, "Synthetic title of item A"], ["excerpt_now", 0, "Synthetic current excerpt of item A."]]);
  // 121 grades: the first 120 load as usual, the 121st is over_budget with no texts.
  const env5 = newEnv();
  const many = [];
  for (let k = 0; k < 121; k++) { const id = item(env5, { excerpt: `Synthetic excerpt number ${k}.` }); many.push(g(grade(env5, id), id, { claim_id: null, run_id: null })); }
  const big = await load(env5, many);
  assert.equal(big.size, 121);
  assert.ok(many.slice(0, 120).every((x) => big.get(x.grade_id).status === "ok" && big.get(x.grade_id).texts.length === 2));
  assert.deepEqual(big.get(many[120].grade_id), { grade_id: many[120].grade_id, status: "over_budget", texts: [] });
  // Every returned text carries the SHA-256 of its body.
  for (const set of [...big.values(), none, bad, d3]) for (const t of set.texts) assert.equal(t.sha, sha(t.body));
});

test("TT-4: malformed calls answer without throwing", async () => {
  const env = newEnv();
  assert.equal((await loadTrustSets(env.DB, { pipeline: "replay", universe: "u1", grades: [g(1, 1)] })).get(1).status, "unavailable");
  assert.equal((await loadTrustSets(env.DB, { pipeline: "coverage", universe: "", grades: [g(1, 1)] })).get(1).status, "unavailable");
  assert.equal((await load(env, [g("x", 1)])).get("x").status, "unavailable");
  assert.equal((await load(env, [g(1, 1, { graded_at: null })])).get(1).status, "unavailable");
  assert.equal((await load(env, null)).size, 0);
  assert.equal((await loadTrustSets(env.DB)).size, 0);
  const it = item(env, { title: "" });
  const gid = grade(env, it);
  assert.deepEqual((await load(env, [g(gid, it, { claim_id: null, run_id: null })])).get(gid), { grade_id: gid, status: "none", texts: [] });
});

test("TT-5: no grader text is loaded, and only the autonomy block is computed", async () => {
  const env = newEnv();
  const it = item(env);
  const gid = grade(env, it, at(10), "Synthetic grader why with a distinctive phrase");
  stamp(env, { itemId: it, title: "Synthetic served title", excerpt: EXCERPT, autonomy: "AUTONOMY LINES\nsynthetic line" });
  doc(env, { itemId: it, body: BODY });
  env.DB.db.prepare("INSERT INTO feedback (item_id, label, ticker, grade_id, note, created_at) VALUES (?, 'high', 'TST', ?, 'Synthetic analyst note phrase', ?)").run(it, gid, at(11));
  const set = (await load(env, [g(gid, it)])).get(gid);
  assert.ok(set.texts.every((t) => t.trust === "worker" || t.trust === "computed"));
  assert.deepEqual(set.texts.filter((t) => t.trust === "computed").map((t) => t.kind), ["autonomy"]);
  assert.ok(set.texts.every((t) => !t.body.includes("distinctive phrase") && !t.body.includes("analyst note phrase")));
});

// --- Admin route -----------------------------------------------------------------------------------
async function get(env, path, role) {
  const headers = role ? { authorization: `Bearer ${TOKENS[`${role.toUpperCase()}_TOKEN`]}` } : {};
  const r = await worker.fetch(new Request(`https://zenith.test${path}`, { headers }), env, { waitUntil() {} });
  return { status: r.status, text: await r.text() };
}
const keysOf = (v, out = new Set()) => {
  if (Array.isArray(v)) v.forEach((x) => keysOf(x, out));
  else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) { out.add(k); keysOf(x, out); }
  return out;
};

test("TT-6: the admin route answers classes, counts and short hashes only, for admin only", async () => {
  assert.deepEqual(ALLOW["GET /v1/admin/trust"], ["admin"]);
  const env = newEnv();
  const it = item(env);
  const gid = grade(env, it);
  stamp(env, { itemId: it, title: "Synthetic served title", excerpt: EXCERPT, autonomy: "AUTONOMY LINES\nsynthetic line" });
  gradeStamp(env, { gradeId: gid, itemId: it, inputId: 1, claimId: "syn-claim-1", runId: "syn_run_t" });
  doc(env, { itemId: it, body: BODY });
  const path = `/v1/admin/trust?kind=coverage&grade_id=${gid}`;
  assert.equal((await get(env, path, null)).status, 401);
  assert.equal((await get(env, path, "app")).status, 403);
  assert.equal((await get(env, path, "grader")).status, 403);
  const ok = await get(env, path, "admin");
  assert.equal(ok.status, 200);
  const body = JSON.parse(ok.text);
  assert.deepEqual(Object.keys(body), ["kind", "grade_id", "status", "texts"]);
  assert.equal(body.status, "ok");
  assert.deepEqual(body.texts.map((t) => [t.trust, t.kind, t.seen, t.segments]), [["worker", "title", 1, 1], ["worker", "excerpt", 1, 2], ["worker", "doc", 0, 1], ["computed", "autonomy", 1, 2]]);
  assert.ok(body.texts.every((t) => /^[0-9a-f]{12}$/.test(t.sha12) && Number.isInteger(t.chars)));
  const keys = keysOf(body);
  for (const k of ["body", "text", "excerpt", "title", "seen_ranges", "sha"]) assert.ok(!keys.has(k), k);
  for (const s of ["Synthetic served title", "ship units", "AUTONOMY", "pilot phase"]) assert.ok(!ok.text.includes(s), s);
  for (const q of ["kind=nope&grade_id=1", "kind=coverage", "kind=coverage&grade_id=-1", "kind=aux&grade_id=1.5", "kind=coverage&grade_id=1234567890123"]) {
    assert.equal((await get(env, `/v1/admin/trust?${q}`, "admin")).status, 400, q);
  }
  assert.equal((await get(env, "/v1/admin/trust?kind=coverage&grade_id=99999", "admin")).status, 404);
  assert.equal((await get(env, `/v1/admin/trust?kind=aux&grade_id=${gid}`, "admin")).status, 404, "another pipeline's grade");
  const other = item(env, { universe: "u2" });
  const og = grade(env, other);
  assert.equal((await get(env, `/v1/admin/trust?kind=coverage&grade_id=${og}`, "admin")).status, 404, "another universe");
  // A failing database answers 500 with a fixed error and logs a tag and the error's name only.
  const lines = []; const err = console.error; console.error = (...a) => lines.push(a);
  try {
    const r = await get({ ...env, DB: { prepare() { throw new RangeError("syn"); } } }, path, "admin");
    assert.equal(r.status, 500);
    assert.deepEqual(JSON.parse(r.text), { error: "trust texts unavailable" });
  } finally { console.error = err; }
  assert.deepEqual(lines, [["trust route failed", "RangeError"]]);
});

// --- Reads only, plans, lint -----------------------------------------------------------------------
test("TT-7: the loader writes nothing, and its statements plan on indexes", async () => {
  const env = newEnv();
  const it = item(env, { excerpt: "Synthetic current excerpt." });
  const gid = grade(env, it);
  const it2 = item(env);
  const g2 = grade(env, it2);
  stamp(env, { itemId: it2, title: "Synthetic served title", excerpt: EXCERPT, autonomy: "AUTONOMY LINES\nx" });
  doc(env, { itemId: it2, body: BODY });
  const seen = [];
  const spy = { prepare: (sql) => { seen.push(sql); return env.DB.prepare(sql); } };
  await loadTrustSets(spy, { pipeline: "coverage", universe: "u1", grades: [g(gid, it, { claim_id: null, run_id: null }), g(g2, it2)] });
  assert.ok(seen.length >= 5);
  assert.ok(seen.every((sql) => /^\s*SELECT\b/.test(sql)), "SELECT only");
  const plan = (sql) => env.DB.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all().map((r) => r.detail);
  const want = {
    STAMP_CLAIM_SQL: ["SEARCH c USING INTEGER PRIMARY KEY", "USING COVERING INDEX claim_inputs_claim"],
    STAMP_GRADE_SQL: ["USING INDEX sqlite_autoindex_grade_stamps_1", "SEARCH c USING INTEGER PRIMARY KEY"],
    TEXTS_SQL: ["USING INDEX sqlite_autoindex_ledger_texts_1"],
    LINKS_SQL: ["USING INDEX doc_cuts_excerpt"],
    DOCS_SQL: ["USING INDEX sqlite_autoindex_doc_texts_1"],
  };
  for (const [k, parts] of Object.entries(want)) {
    const lines = plan(TT[k]);
    for (const p of parts) assert.ok(lines.some((l) => l.includes(p)), `${k}: ${p}\n${lines.join("\n")}`);
    assert.ok(!lines.some((l) => /^SCAN (?!j\b|json_each\b)/.test(l)), `${k}: no table scan\n${lines.join("\n")}`);
  }
  for (const k of ["coverage", "aux"]) assert.ok(!plan(TT.CURRENT_SQL[k]).some((l) => /^SCAN (?!json_each\b)/.test(l)), k);
  // D1 limits: few bound parameters, no LIKE or GLOB.
  for (const sql of [TT.STAMP_CLAIM_SQL, TT.STAMP_GRADE_SQL, TT.TEXTS_SQL, TT.LINKS_SQL, TT.DOCS_SQL, ...Object.values(TT.CURRENT_SQL)]) {
    assert.ok(!/\b(LIKE|GLOB)\b/i.test(sql));
    assert.ok(Math.max(0, ...[...sql.matchAll(/\?(\d+)/g)].map((m) => Number(m[1]))) <= 4);
  }
});

test("TT-L: no console call in trust-texts.js passes e.message or the error itself", () => {
  const src = readFileSync(new URL("../worker/src/trust-texts.js", import.meta.url), "utf8");
  const calls = [...src.matchAll(/console\.\w+\(([^;]*)\);/g)].map((m) => m[1]);
  assert.ok(calls.length >= 2);
  for (const args of calls) {
    assert.ok(!/\.message\b/.test(args), args);
    assert.ok(!args.split(",").some((a) => /^\s*(e|err|error)\s*\)?\s*$/.test(a)), args);
  }
  const seg = readFileSync(new URL("../worker/src/text-segments.js", import.meta.url), "utf8");
  assert.ok(!/console\./.test(seg) && !/^\s*import\b/m.test(seg), "text-segments.js logs nothing and imports nothing");
});

// --- Windows the more route served (more_reads) ----------------------------------------------------------
function servedWindow(env, { itemId, docId, claimId = "syn-claim-1", start, end, body, at: when = at(8), pipeline = "coverage", key }) {
  return Number(env.DB.db.prepare(`INSERT INTO more_reads (universe_id, pipeline, item_id, claim_id, run_id, via, at, mode, outcome, reason, doc_id, win, start_at, end_at, chars, text_sha)
    VALUES ('u1', ?, ?, ?, 'syn_run_t', 'grader', ?, 'window', 'served', NULL, ?, 1, ?, ?, ?, ?)`)
    .run(pipeline, itemId, claimId, when, docId, start, end, end - start, key ?? sha(body.slice(start, end))).lastInsertRowid);
}
const LONG = `${PARA_A}\n${"Synthetic filler line about the plan and its sites.\n".repeat(60)}${PARA_B}`;

test("TT-3: windows served under the grade's claim load as seen slices of the document, for the grade's own item only", async () => {
  const env = newEnv();
  const a = item(env), b = item(env);
  const ga = grade(env, a), gb = grade(env, b);
  stamp(env, { itemId: a, title: "Synthetic served title A", excerpt: EXCERPT });
  stamp(env, { itemId: b, title: "Synthetic served title B", excerpt: EXCERPT });
  const da = doc(env, { itemId: a, body: LONG });
  const db = doc(env, { itemId: b, body: BODY });
  const mid = LONG.indexOf("Synthetic filler");
  const wa = servedWindow(env, { itemId: a, docId: da, start: mid, end: mid + 300, body: LONG });
  servedWindow(env, { itemId: b, docId: db, start: 0, end: 50, body: BODY });
  servedWindow(env, { itemId: a, docId: da, start: 0, end: 40, body: LONG, at: at(11) }); // after the grade
  servedWindow(env, { itemId: a, docId: db, start: 0, end: 50, body: BODY }); // a row of item A naming item B's document
  servedWindow(env, { itemId: a, docId: da, start: 0, end: 40, body: LONG, claimId: "syn-claim-other" }); // another claim
  const sets = await load(env, [g(ga, a), g(gb, b)]);
  const A = sets.get(ga), B = sets.get(gb);
  const winA = A.texts.filter((t) => t.kind === "window");
  assert.equal(winA.length, 1, "only the window of A's own item and document, before the grade");
  assert.deepEqual([winA[0].trust, winA[0].seen, winA[0].ref, winA[0].doc_id, winA[0].range, winA[0].body], ["worker", 1, { more_id: wa }, da, [mid, mid + 300], LONG.slice(mid, mid + 300)]);
  assert.equal(winA[0].sha, sha(winA[0].body));
  assert.deepEqual(slices(winA[0].body, winA[0].segments), [LONG.slice(mid, mid + 300)]);
  const docA = A.texts.find((t) => t.kind === "doc");
  assert.ok(docA.seen_ranges.some(([x, y]) => x <= mid && y >= mid + 300), "the window is a seen range of its document");
  assert.equal(A.status, "partial", "the row naming another item's document is dropped");
  assert.deepEqual(B.texts.filter((t) => t.kind === "window").map((t) => t.body), [BODY.slice(0, 50)]);
  assert.equal(B.status, "ok");
  // A window's segments are the document's, clipped: a pdf page break inside the window splits it.
  const env2 = newEnv();
  const c = item(env2);
  const gc = grade(env2, c);
  stamp(env2, { itemId: c, title: "Synthetic served title C" });
  const pdf = `${PARA_A}\f${PARA_B}`;
  const dc = doc(env2, { itemId: c, body: pdf, kind: "pdf" });
  servedWindow(env2, { itemId: c, docId: dc, start: 10, end: pdf.length - 10, body: pdf });
  const wc = (await load(env2, [g(gc, c)])).get(gc).texts.find((t) => t.kind === "window");
  assert.deepEqual(slices(wc.body, wc.segments), [PARA_A.slice(10), PARA_B.slice(0, -10)]);
});

test("TT-4: a window whose recomputed hash differs is dropped (partial); a missing more_reads table gives no windows (partial)", async () => {
  const env = newEnv();
  const it = item(env);
  const gid = grade(env, it);
  stamp(env, { itemId: it, title: "Synthetic served title", excerpt: EXCERPT });
  const d = doc(env, { itemId: it, body: LONG });
  servedWindow(env, { itemId: it, docId: d, start: 0, end: 120, body: LONG, key: sha("another text") });
  const bad = (await load(env, [g(gid, it)])).get(gid);
  assert.equal(bad.status, "partial");
  assert.ok(!bad.texts.some((t) => t.kind === "window"));
  const env2 = newEnv();
  env2.DB.exec("DROP TABLE more_reads");
  const it2 = item(env2);
  const g2 = grade(env2, it2);
  stamp(env2, { itemId: it2, title: "Synthetic served title", excerpt: EXCERPT });
  const warn = console.warn; const lines = []; console.warn = (...x) => lines.push(x);
  let gone, none;
  try {
    gone = (await load(env2, [g(g2, it2)])).get(g2);
    none = (await load(env2, [g(g2, it2, { claim_id: null, run_id: null })])).get(g2);
  } finally { console.warn = warn; }
  assert.equal(gone.status, "partial");
  assert.deepEqual(gone.texts.map((t) => t.kind), ["title", "excerpt"]);
  assert.deepEqual(lines[0], ["trust texts unavailable", "Error"]);
  assert.equal(none.status, "ok", "a grade with no claim id looks up no windows");
});

test("TT-7: the windows statement plans on more_reads_claim, within D1 limits", () => {
  const env = newEnv();
  const lines = env.DB.db.prepare(`EXPLAIN QUERY PLAN ${TT.WINDOWS_SQL}`).all().map((r) => r.detail);
  assert.ok(lines.some((l) => l.includes("USING INDEX more_reads_claim")), lines.join("\n"));
  assert.ok(!lines.some((l) => /^SCAN (?!json_each\b)/.test(l)), lines.join("\n"));
  assert.ok(!/\b(LIKE|GLOB)\b/i.test(TT.WINDOWS_SQL));
});

test("TT-3: a grade with no claim id whose served stamp is found by its run id loads the windows of the stamp's claim", async () => {
  const env = newEnv();
  const a = item(env);
  const ga = grade(env, a);
  stamp(env, { itemId: a, title: "Synthetic served title A", excerpt: EXCERPT });
  const da = doc(env, { itemId: a, body: LONG });
  servedWindow(env, { itemId: a, docId: da, start: 0, end: 80, body: LONG });
  const byClaim = (await load(env, [g(ga, a)])).get(ga);
  const byRun = (await load(env, [g(ga, a, { claim_id: null })])).get(ga);
  assert.deepEqual(byClaim.texts.filter((t) => t.kind === "window").map((t) => t.body), [LONG.slice(0, 80)]);
  assert.deepEqual(byRun.texts.filter((t) => t.kind === "window").map((t) => t.body), [LONG.slice(0, 80)]);
  assert.equal(byRun.status, "ok");
});

test("TT-4: more than 400 window rows across the claims of one call all load; a claim that alone fills the read is partial", async () => {
  const env = newEnv();
  const a = item(env);
  const d = doc(env, { itemId: a, body: LONG });
  const ids = [];
  for (let k = 0; k < 41; k++) {
    const gid = grade(env, a);
    ids.push(gid);
    for (let w = 0; w < 10; w++) servedWindow(env, { itemId: a, docId: d, start: w, end: w + 40, body: LONG, claimId: `syn-claim-w${k}` });
  }
  const sets = await load(env, ids.map((gid, k) => g(gid, a, { claim_id: `syn-claim-w${k}`, run_id: null })));
  const counts = ids.map((gid) => sets.get(gid).texts.filter((t) => t.kind === "window").length);
  assert.deepEqual(counts, Array(41).fill(10));
  assert.ok(ids.every((gid) => sets.get(gid).status === "ok"));
  const env2 = newEnv();
  const b = item(env2);
  const gb = grade(env2, b);
  const db2 = doc(env2, { itemId: b, body: LONG });
  for (let w = 0; w < 401; w++) servedWindow(env2, { itemId: b, docId: db2, start: 0, end: 40, body: LONG });
  const one = (await load(env2, [g(gb, b, { run_id: null })])).get(gb);
  assert.equal(one.status, "partial", "a claim whose windows fill the read is reported, never guessed complete");
});
