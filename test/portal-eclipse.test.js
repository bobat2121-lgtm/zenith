// Eclipse (owner, 2026-12-02): the Grade panel's calibration signal and the shell's contract.
//  EC-1  The zone readout texts, exactly: Lead 90-100 "Highly impactful"; Digest 70-89 "Important information";
//        Borderline 40-69 "Relevant context"; Reject 10-39 "Accurate but immaterial"; Reject 1-9 "Wrong or broken item".
//  EC-2  A slider grade through the portal stores the label the system derives (score-bands.js labelFor:
//        90+ high, 70-89 medium, 30-69 low, 1-29 noise) with owner_score while OWNER_GRADES is on, and that label alone
//        while it is off; on, a grade in the label of Claude's score but 10+ points from it stores too_high / too_low
//        (grading direction, 2026-12-02; test/grade-direction.test.js has the rule's edges). GET /v1/labels and
//        /v1/aux/labels (the grader's reads) answer exactly as for the same grade sent to /v1/feedback and /v1/aux/feedback.
//  EC-3  No card on any feed page carries a label button or the old "Why it matters" box; the note box sits right
//        under the slider and is open by default (one line, growing to about 8 lines, then scrolling).
//  EC-4  The shell: dark only, the corona, the side nav and the phone tab bar, the date over the title, one nonce
//        script and style, no inline style or handler, prefers-reduced-motion respected, no Undo.
// Synthetic rows only (TST, example.com).
import test from "node:test";
import assert from "node:assert/strict";
import { loadWorkerModule, sessionEnv, sessionCookie, pfetch, TOKENS, ORIGIN } from "./helpers/portal.js";

const { worker, imp } = await loadWorkerModule();
const H = await imp("portal-html.js");
const { labelFor } = await imp("score-bands.js");
const { directionLabel } = await imp("owner-grades.js");
const { tickers } = (await import("../worker/src/covered.json", { with: { type: "json" } })).default;
const T = tickers.find((t) => /^[A-Z]{2,5}$/.test(t));

test("EC-1: the zone readout texts are exactly the owner's", () => {
  assert.deepEqual(H.ZONES.map((z) => [z.label, z.lo, z.hi, z.text]), [
    ["Lead", 90, 100, "Highly impactful"], ["Digest", 70, 89, "Important information"], ["Borderline", 40, 69, "Relevant context"],
    ["Reject", 10, 39, "Accurate but immaterial"], ["Reject", 1, 9, "Wrong or broken item"]]);
  // Each zone's line, at both of its ends.
  const LINES = [
    ["90-100 · Highly impactful", 90, 100],
    ["70-89 · Important information", 70, 89],
    ["40-69 · Relevant context", 40, 69],
    ["10-39 · Accurate but immaterial", 10, 39],
    ["1-9 · Wrong or broken item", 1, 9],
  ];
  for (const [line, lo, hi] of LINES) for (const v of [lo, hi]) assert.equal(H.zoneLine(H.zoneFor(v)), line, String(v));
  const card = String(H.itemCard({ id: 1, ticker: "TST", title: "t", score: 82, band: "digest" }, {}));
  assert.match(card, /<p class="mean">70-89 · Important information<\/p>/);
  assert.match(card, /<span class="zone">Digest<\/span><span class="delta">Same as Claude<\/span>/);
  assert.match(String(H.itemCard({ id: 1, ticker: "TST", title: "t", score: 82, owner_score: 75 }, {})), /<span class="delta">−7 vs Claude<\/span>/);
  assert.match(String(H.itemCard({ id: 1, ticker: "TST", title: "t", score: 60, owner_score: 85 }, {})), /<span class="you">You 85 \(\+25\)<\/span>/);
});

function seed(env) {
  const at = new Date(Date.now() - 3_600_000).toISOString();
  const cov = Number(env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, nm_first_seen, nm_notified, ingested_at, state, attempts)
    VALUES (991001, 'syn_ec', ?, 'https://example.com/ec/1', 'Synthetic Eclipse card', ?, 1, ?, 'pending', 0)`).run(T, at, at).lastInsertRowid);
  const g = Number(env.DB.db.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, flags, confidence, read_source, graded_at)
    VALUES (?, ?, 'run-1', 'r', 'm', 82, 'digest', 'w', '["reason:material"]', 0.8, 1, ?)`).run(cov, T, at).lastInsertRowid);
  env.DB.db.prepare("UPDATE items SET state = 'graded', grade_id = ? WHERE id = ?").run(g, cov);
  const aux = Number(env.DB.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, nm_first_seen, ingested_at, state, attempts, coverage_subject)
    VALUES (992001, 'syn_ec', 'syn_ec', 'Syn Eclipse', 'private', 'https://example.com/ec/a', 'Synthetic Eclipse aux card', ?, ?, 'pending', 0, 0)`).run(at, at).lastInsertRowid);
  const ag = Number(env.DB.db.prepare(`INSERT INTO aux_grades (item_id, run_id, entity, score, band, why, flags, graded_at) VALUES (?, 'aux-1', 'Syn Eclipse', 66, 'borderline', 'w', '["reason:material"]', ?)`)
    .run(aux, at).lastInsertRowid);
  env.DB.db.prepare("UPDATE aux_items SET state = 'graded', grade_id = ? WHERE id = ?").run(ag, aux);
  return { cov, aux };
}

// The panel's JSON body: the grade, the label the route derives from it and the note (portal-shell.js SCRIPT).
const panelBody = (kind, id, v, note) => ({ item_id: id, owner_score: v, label: labelFor(v), ...(kind === "coverage" ? { ticker: T } : {}), ...(note ? { note } : {}) });
const strip = (j) => { const o = { ...j }; delete o.feedback_id; delete o.created_at; return o; };
async function labelsOf(env, path) {
  const r = await worker.fetch(new Request(`${ORIGIN}${path}`, { headers: { authorization: `Bearer ${TOKENS.GRADER_TOKEN}` } }), env);
  assert.equal(r.status, 200, path);
  return (await r.json()).labels.map(strip);
}

test("EC-2: a slider grade stores the derived label (and owner_score while OWNER_GRADES is on); the grader's label reads match the /v1 route's", async () => {
  for (const owner of ["on", undefined]) {
    for (const v of [1, 9, 10, 29, 30, 39, 40, 59, 69, 70, 82, 89, 90, 100]) {
      for (const kind of ["coverage", "aux"]) {
        const a = sessionEnv(owner ? { OWNER_GRADES: owner } : {});
        const b = sessionEnv(owner ? { OWNER_GRADES: owner } : {});
        const ia = seed(a), ib = seed(b);
        const id = kind === "coverage" ? ia.cov : ia.aux;
        const p = await pfetch(worker, a, kind === "coverage" ? "/p/api/feedback" : "/p/api/aux-feedback",
          { method: "POST", cookie: await sessionCookie(a), origin: ORIGIN, json: panelBody(kind, id, v, "syn note") });
        assert.equal(p.status, 200, `${kind} ${v} ${owner}: ${p.text}`);
        const table = kind === "coverage" ? "feedback" : "aux_feedback";
        const row = a.DB.db.prepare(`SELECT label, owner_score, note FROM ${table} ORDER BY id DESC LIMIT 1`).get();
        // Claude's scores here: coverage 82, aux 66 (seed).
        const want = owner ? directionLabel(v, kind === "coverage" ? 82 : 66) ?? labelFor(v) : labelFor(v);
        assert.deepEqual({ ...row }, { label: want, owner_score: owner ? v : null, note: "syn note" }, `${kind} ${v} owner=${owner}`);
        // The same grade sent to the /v1 route as the app: the grader's label reads answer the same.
        const v1 = owner ? { item_id: kind === "coverage" ? ib.cov : ib.aux, owner_score: v, note: "syn note", ...(kind === "coverage" ? { ticker: T } : {}) }
          : { item_id: kind === "coverage" ? ib.cov : ib.aux, label: labelFor(v), note: "syn note", ...(kind === "coverage" ? { ticker: T } : {}) };
        const r = await worker.fetch(new Request(`${ORIGIN}${kind === "coverage" ? "/v1/feedback" : "/v1/aux/feedback"}`, { method: "POST",
          headers: { authorization: `Bearer ${TOKENS.APP_TOKEN}`, "content-type": "application/json" }, body: JSON.stringify(v1) }), b);
        assert.equal(r.status, 200);
        const path = kind === "coverage" ? "/v1/labels" : "/v1/aux/labels";
        assert.deepEqual(await labelsOf(a, path), await labelsOf(b, path), `${kind} ${v}: the grader reads the same label`);
      }
    }
  }
  // The panel sends the grade and its own label only; the direction is the route's (it reads Claude's score itself).
  const src = String((await imp("portal-shell.js")).page({ title: "t", body: "", nonce: "n" }));
  assert.match(src, /var body = \{ item_id: Number\(form\.dataset\.item\), owner_score: v, label: labelFor\(v\) \};/);
  assert.equal(src.match(/too_high|too_low/g).length, 3, "read from the route's answer for the status line only");
});

test("EC-3: feed pages carry no label button and no old note box; the note sits under the slider, open by default", async () => {
  const env = sessionEnv({ OWNER_GRADES: "on" });
  seed(env);
  const cookie = await sessionCookie(env);
  for (const path of ["/p/coverage", "/p/coverage?mode=latest", "/p/aux", "/p/aux?mode=latest", "/p/today?range=7d", "/p/search?q=Synthetic"]) {
    const r = await pfetch(worker, env, path, { cookie });
    assert.equal(r.status, 200, path);
    assert.doesNotMatch(r.text, /name="label" value="(high|medium|low|noise|too_high|too_low)"|>Too high<|>Too low<|Why it matters/, path);
    const cards = [...r.text.matchAll(/<article class="card( aux)?" id="[ai]\d+">[\s\S]*?<\/article>/g)].map((m) => m[0]);
    assert.ok(cards.length >= 1, `${path} has cards`);
    for (const c of cards) {
      const sl = c.indexOf('<div class="sl">'), note = c.indexOf('<div class="note"><textarea name="note" rows="1"'), act = c.indexOf('<div class="act">');
      assert.ok(sl > 0 && note > sl && act > note, `${path}: slider, then the note, then the steppers and Grade N`);
      assert.match(c, /<button type="submit" class="go">Grade \d+<\/button>/);
    }
  }
  const style = (await pfetch(worker, env, "/p/coverage", { cookie })).text;
  assert.match(style, /\.note textarea\{display:block;width:100%;min-height:42px;height:42px;max-height:180px;overflow-y:hidden;resize:none;line-height:20px;/, "one line, up to about 8 lines");
  assert.match(style, /Math\.min\(ta\.scrollHeight \+ 2, 180\)/, "it grows as the owner types, then scrolls");
});

test("EC-4: the shell: dark only, corona, side nav and phone tab bar, the date over the title, reduced motion, no Undo", async () => {
  const env = sessionEnv();
  const r = await pfetch(worker, env, "/p/coverage", { cookie: await sessionCookie(env) });
  const t = r.text;
  assert.match(t, /<meta name="color-scheme" content="dark">/);
  assert.match(t, /<div class="corona" aria-hidden="true"><div class="disc"><\/div><\/div>/);
  assert.match(t, /<nav class="side" aria-label="Sections"><a class="brand" href="\/p\/coverage">/);
  assert.match(t, /<nav class="tabs" aria-label="Sections">/);
  assert.match(t, /<header class="phead"><div><div class="eyebrow">[A-Z][a-z]+day \d{1,2} [A-Z][a-z]+<\/div><h1>Coverage<\/h1><\/div><nav class="modes" aria-label="Sort">/);
  assert.match(t, /@media \(prefers-reduced-motion:reduce\)\{\*,\*::before,\*::after\{animation:none!important;transition:none!important/);
  assert.match(t, /@media \(max-width:899px\)/, "the phone layout");
  assert.doesNotMatch(t, /\sstyle="|\son[a-z]+="/i, "no inline style or handler");
  assert.doesNotMatch(t, /fonts\.googleapis|fonts\.gstatic|https:\/\/[^"]*\.woff/, "no third-party font host");
  assert.doesNotMatch(t, /\bUndo\b/);
  assert.equal((t.match(/<script\b/g) || []).length, 1);
});
