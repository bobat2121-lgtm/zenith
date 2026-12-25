// Made-up rows and calls for the tests of the last check (worker/src/act-raise.js): TST-like stories, made-up acts and
// places, example.com addresses. Tickers are taken from the bundled list at run time and never written down.
import { hookJsonImports, zenithDb, newsDb, TOKENS } from "./worker-env.js";

hookJsonImports();
export const { default: worker } = await import("../../worker/src/index.js");
const { default: COVERED } = await import("../../worker/src/covered.json", { with: { type: "json" } });
export const [T, T2, T3] = COVERED.tickers.filter((t) => /^[A-Z]{3,5}$/.test(t));
export const PROGRAM = Object.keys(COVERED.counterparty).find((k) => COVERED.counterparty[k].coverage_program === true);
export const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
export const ago = (ms) => new Date(Date.now() - ms).toISOString();
export const newEnv = (extra = {}) => ({ DB: zenithDb(), NEWS: newsDb(), ...TOKENS, ACT_RAISE: "on", ...extra });
export const q = (env, sql, ...a) => env.DB.db.prepare(sql).all(...a).map((r) => ({ ...r }));
export const one = (env, sql, ...a) => q(env, sql, ...a)[0];
export const run = (env, sql, ...a) => env.DB.db.prepare(sql).run(...a);
export const bandOf = (s) => (s == null ? "duplicate" : s >= 90 ? "lead" : s >= 70 ? "digest" : s >= 40 ? "borderline" : "reject");

// A story that passes the words, with the sentence the answers quote.
export const ACT_TEXT = "The Northland senate passed the TST Act on Monday, a law that bans imports of drones made abroad from March.";
export const QUOTE = "passed the TST Act on Monday, a law that bans imports of drones";

let n = 0;
const insert = (env, table, o) => Number(run(env, `INSERT INTO ${table} (${Object.keys(o).join(", ")}) VALUES (${Object.keys(o).map(() => "?").join(", ")})`, ...Object.values(o)).lastInsertRowid);
// o: columns of the row; score, flags, why, graded (ms ago), run, status_label: of its grade; score undefined and pending: true = not graded.
export function story(env, o = {}) {
  n += 1;
  const { score = 12, flags = ["reason:noise", "reported"], why = "A made-up first note.", graded = 10 * MIN, run: runId = `syn-first-${n}`, status_label = "confirmed", seen = 20 * MIN + (100 - n % 100) * 1000, pending = false, ...cols } = o;
  const id = insert(env, "items", { nm_rowid: 70_000 + n, source_key: "syn_wire", ticker: T, url: `https://example.com/syn/${n}`, title: `Made-up drone import story ${n}`, published: ago(seen), nm_first_seen: ago(seen), nm_notified: 1,
    ingested_at: ago(seen), state: pending ? "pending" : "graded", excerpt: ACT_TEXT, excerpt_status: "ok", ...cols });
  if (!pending) {
    const g = insert(env, "grades", { item_id: id, ticker: cols.ticker ?? T, run_id: runId, rubric_version: "r-syn-first", model: "syn", score, band: bandOf(score), rung: "7", event_type: "policy", status_label, thesis_drivers: "[]", why, confidence: 0.6,
      read_source: 1, flags: JSON.stringify(flags), graded_at: ago(graded) });
    run(env, "UPDATE items SET grade_id = ? WHERE id = ?", g, id);
  }
  return id;
}
export function auxStory(env, o = {}) {
  n += 1;
  const { score = 12, flags = ["reason:off_topic"], why = "A made-up first note.", graded = 10 * MIN, run: runId = `syn-first-${n}`, seen = 20 * MIN + (100 - n % 100) * 1000, pending = false, ...cols } = o;
  const id = insert(env, "aux_items", { nm_rowid: 80_000 + n, source_key: "syn_policy", entity_key: "synthco", entity_name: "Synthco", status: "unknown", url: `https://example.com/aux/${n}`, title: `Made-up drone import story ${n}`, published: ago(seen),
    nm_first_seen: ago(seen), ingested_at: ago(seen), state: pending ? "pending" : "graded", coverage_subject: 0, excerpt: ACT_TEXT, excerpt_status: "ok", ...cols });
  if (!pending) {
    const g = insert(env, "aux_grades", { item_id: id, run_id: runId, entity: "Synthco", score, band: bandOf(score), event_type: "policy", why, reads_through: "[]", flags: JSON.stringify(flags), confidence: 0.6, read_source: 1, rubric_version: "a-syn-first",
      model: "syn", graded_at: ago(graded) });
    run(env, "UPDATE aux_items SET grade_id = ? WHERE id = ?", g, id);
  }
  return id;
}
// Another company's grade of a Coverage story, given in the run of the card's own grade.
export const otherGrade = (env, id, ticker, score, why = "A made-up note for the other company.") => insert(env, "grades", { item_id: id, ticker, run_id: one(env, "SELECT g.run_id FROM items i JOIN grades g ON g.id = i.grade_id WHERE i.id = ?", id).run_id,
  rubric_version: "r-syn-first", model: "syn", score, band: bandOf(score), why, flags: '["reason:primary_source"]', graded_at: ago(10 * MIN) });
export const label = (env, id, aux = false) => insert(env, aux ? "aux_feedback" : "feedback", { item_id: id, label: "low", ...(aux ? {} : { ticker: T }), created_at: ago(MIN) });
export const cov = (env, id) => one(env, "SELECT g.*, i.state FROM items i JOIN grades g ON g.id = i.grade_id WHERE i.id = ?", id);
export const aux = (env, id) => one(env, "SELECT g.*, i.state FROM aux_items i JOIN aux_grades g ON g.id = i.grade_id WHERE i.id = ?", id);
export const check = (env, key) => one(env, "SELECT * FROM act_checks WHERE pipeline = ? AND item_id = ?", key[0] === "A" ? "aux" : "coverage", Number(key.slice(1)));

export async function send(env, path, body, role = "grader") {
  const waits = [], token = { admin: TOKENS.ADMIN_TOKEN, grader: TOKENS.GRADER_TOKEN, app: TOKENS.APP_TOKEN }[role];
  const r = await worker.fetch(new Request(`https://zenith.test${path}`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) }), env, { waitUntil: (p) => waits.push(p) });
  const text = await r.text();
  await Promise.all(waits);
  return { status: r.status, text, body: JSON.parse(text) };
}
export const claim = (env, run_id = "run-1") => send(env, "/v1/last/claim", { run_id, model: "syn" });
export const keysOf = (c) => c.body.items.map((i) => i.key);
export const yes = (key, o = {}) => ({ key, yes: true, act: "TST Act", place: "Northland", step: "one_chamber", whole_market: false, score: 74, quote: QUOTE, fact: "Northland's senate passed a ban on imported drones from March.", same_as: null, ...o });
export const no = (key) => ({ key, yes: false });
export const answer = (env, c, answers, o = {}) => send(env, "/v1/last/answers", { claim_id: c.body.claim_id, run_id: c.body.run_id, model: "syn", answers, ...o });

// Every statement text prepared on this database; hook(sql) runs before each one.
export function watch(env, hook) {
  const seen = [], t = env.DB;
  const DB = new Proxy(t, { get: (o, k) => (k === "prepare" ? (sql) => { seen.push(sql); hook?.(sql); return o.prepare(sql); } : typeof o[k] === "function" ? o[k].bind(o) : o[k]) });
  return { env: { ...env, DB }, seen };
}
export const C = (id) => `C${id}`;
export const A = (id) => `A${id}`;
