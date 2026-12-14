// Synthetic fixture rows for the label removal tests (LABEL_REMOVE): coverage and aux cards with 0, 1 and 3 labels,
// a cross-ticker card labelled under both tickers, raises, owner grades and near-miss cards. example.com and syn_*
// only. CT / CT2: the first two plain tickers of the bundled covered.json (the routes read it), written as TST / TS2
// by the tests before hashing.
import { readFileSync } from "node:fs";
import { sessionEnv } from "./portal.js";

const COVERED = JSON.parse(readFileSync(new URL("../../worker/src/covered.json", import.meta.url), "utf8"));
export const [CT, CT2] = COVERED.tickers.filter((t) => /^[A-Z]{3,5}$/.test(t));
export const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
export const NOW = Date.parse("2026-03-18T16:00:00.000Z");
export const ago = (ms) => new Date(NOW - ms).toISOString();

let serial = 0;
export function item(env, over = {}) {
  const n = ++serial;
  const it = { ticker: CT, source_key: "syn_a", published: ago(3 * HOUR), nm_first_seen: ago(HOUR + n * MIN), title: `Synthetic removal card ${n}`, ...over };
  return Number(env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified, ingested_at, state,
      skip_reason, attempts) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 1, ?, 'pending', NULL, 0)`)
    .run(800_000 + n, it.source_key, it.ticker, `https://example.com/lr/${n}`, it.title, it.published, it.nm_first_seen, it.nm_first_seen)
    .lastInsertRowid);
}
export const bandOf = (score) => (score >= 90 ? "lead" : score >= 70 ? "digest" : score >= 40 ? "borderline" : "reject");
export function grade(env, itemId, score, ticker = null) {
  const own = env.DB.db.prepare("SELECT ticker FROM items WHERE id = ?").get(itemId).ticker;
  const t = ticker ?? own;
  const id = Number(env.DB.db.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, flags, confidence, read_source, graded_at)
    VALUES (?, ?, 'run-1', 'r-test', 'm', ?, ?, 'synthetic why', '["reason:material"]', 0.8, 1, ?)`).run(itemId, t, score, bandOf(score), ago(HOUR)).lastInsertRowid);
  if (t === own) env.DB.db.prepare("UPDATE items SET state = 'graded', grade_id = ? WHERE id = ?").run(id, itemId);
  return id;
}
export function label(env, itemId, lbl, at, { ticker = null, owner = null, note = null, reason = null } = {}) {
  const t = ticker ?? env.DB.db.prepare("SELECT ticker FROM items WHERE id = ?").get(itemId).ticker;
  const g = env.DB.db.prepare("SELECT id FROM grades WHERE item_id = ? AND ticker = ? ORDER BY id DESC LIMIT 1").get(itemId, t);
  return Number(env.DB.db.prepare("INSERT INTO feedback (item_id, label, note, ticker, grade_id, reason, created_at, owner_score) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .run(itemId, lbl, note, t, g?.id ?? null, reason, at, owner).lastInsertRowid);
}
export function aux(env, over = {}) {
  const n = ++serial;
  const it = { source_key: "syn_c", entity_key: "synthco", entity_name: "Synthco", nm_first_seen: ago(HOUR + n * MIN), ...over };
  return Number(env.DB.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, published, category, nm_first_seen,
      ingested_at, state, skip_reason, attempts, coverage_subject) VALUES (?, ?, ?, ?, 'private', ?, ?, ?, NULL, ?, ?, 'pending', NULL, 0, 0)`)
    .run(850_000 + n, it.source_key, it.entity_key, it.entity_name, `https://example.com/lra/${n}`, `Synthetic removal aux card ${n}`, ago(3 * HOUR),
      it.nm_first_seen, it.nm_first_seen).lastInsertRowid);
}
export function auxGrade(env, itemId, score) {
  const id = Number(env.DB.db.prepare(`INSERT INTO aux_grades (item_id, run_id, entity, covered_ticker, score, band, why, reads_through, flags, confidence, read_source, graded_at)
    VALUES (?, 'aux-1', 'Synthco', NULL, ?, ?, 'synthetic aux why', '[]', '["reason:material"]', 0.8, 1, ?)`).run(itemId, score, bandOf(score), ago(HOUR)).lastInsertRowid);
  env.DB.db.prepare("UPDATE aux_items SET state = 'graded', grade_id = ? WHERE id = ?").run(id, itemId);
  return id;
}
export function auxLabel(env, itemId, lbl, at, { owner = null, note = null, reason = null } = {}) {
  const gid = env.DB.db.prepare("SELECT grade_id FROM aux_items WHERE id = ?").get(itemId).grade_id;
  return Number(env.DB.db.prepare("INSERT INTO aux_feedback (item_id, grade_id, label, note, reason, created_at, owner_score) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run(itemId, gid, lbl, note, reason, at, owner).lastInsertRowid);
}

// Cards with 0, 1 and 3 labels, a cross-ticker card labelled under both tickers, raises, owner grades, unlabelled
// near-miss cards, and the aux twins.
export function seed(extra = {}, A = CT, B = CT2) {
  serial = 0;
  const env = sessionEnv(extra);
  const c = {}, a = {}, f = {};
  const add = (k, over, score) => { c[k] = item(env, { ticker: A, ...over }); if (score !== undefined) grade(env, c[k], score); return c[k]; };
  add("none", {}, 82);
  add("one", {}, 66); f.one = label(env, c.one, "medium", ago(50 * MIN));
  add("three", {}, 75);
  f.threeLow = label(env, c.three, "low", ago(3 * HOUR));
  f.threeMed = label(env, c.three, "medium", ago(2 * HOUR), { note: "Synthetic earlier note", reason: "missed_detail" });
  f.threeHigh = label(env, c.three, "high", ago(HOUR), { owner: 92, note: "Synthetic later note" });
  add("cross", {}, 72); grade(env, c.cross, 68, B);
  f.crossA = label(env, c.cross, "high", ago(40 * MIN));
  f.crossB = label(env, c.cross, "noise", ago(35 * MIN), { ticker: B });
  add("raise", {}, 55); f.raise = label(env, c.raise, "too_low", ago(2 * DAY));
  add("owner", {}, 60); f.owner = label(env, c.owner, "medium", ago(30 * MIN), { owner: 85 });
  add("tooHigh", {}, 78); f.tooHighA = label(env, c.tooHigh, "too_high", ago(4 * HOUR)); f.tooHighB = label(env, c.tooHigh, "low", ago(3 * HOUR));
  add("lifted", {}, 66);
  add("near", { nm_first_seen: ago(3 * DAY) }, 64);
  add("near2", { nm_first_seen: ago(4 * DAY) }, 52); f.near2 = label(env, c.near2, "high", ago(2 * DAY));
  add("b", { ticker: B, source_key: "syn_b" }, 71);
  add("waiting", {});
  const addA = (k, over, score) => { a[k] = aux(env, over); if (score !== undefined) auxGrade(env, a[k], score); return a[k]; };
  addA("none", {}, 72);
  addA("one", {}, 64); f.aOne = auxLabel(env, a.one, "medium", ago(45 * MIN));
  addA("three", {}, 70);
  f.aThreeNoise = auxLabel(env, a.three, "noise", ago(3 * HOUR));
  f.aThreeLow = auxLabel(env, a.three, "low", ago(2 * HOUR), { note: "Synthetic aux earlier note" });
  f.aThreeHigh = auxLabel(env, a.three, "high", ago(HOUR), { owner: 91 });
  addA("raise", {}, 58); f.aRaise = auxLabel(env, a.raise, "too_low", ago(2 * DAY));
  addA("owner", {}, 61); f.aOwner = auxLabel(env, a.owner, "medium", ago(25 * MIN), { owner: 80 });
  addA("lifted", {}, 66);
  addA("near", { nm_first_seen: ago(3 * DAY) }, 63);
  return { env, c, a, f };
}

