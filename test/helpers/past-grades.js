// Made-up rows and calls for the tests of past grades (worker/src/past-grades.js, again-grades.js): tickers of the bundled list,
// companies "Synthco", example.com addresses.
import { hookJsonImports, zenithDb, newsDb, TOKENS } from "./worker-env.js";

hookJsonImports();
const { default: worker } = await import("../../worker/src/index.js");
export { worker };
export const { default: COVERED } = await import("../../worker/src/covered.json", { with: { type: "json" } });
export const [T, T2, T3] = COVERED.tickers.filter((t) => /^[A-Z]{3,5}$/.test(t));
export const PG = await import("../../worker/src/past-grades.js");
export const DAY = 86_400_000;
export const ago = (ms) => new Date(Date.now() - ms).toISOString();
export const newEnv = (extra = {}) => { PG.resetPastGrades(); return { DB: zenithDb(), NEWS: newsDb(), ...TOKENS, PAST_GRADES: "on", ...extra }; };
export const q = (env, sql, ...a) => env.DB.db.prepare(sql).all(...a).map((r) => ({ ...r }));

// Every statement text prepared on this database; hooks.prepare may throw or return a stand-in.
export function watch(env, hook) {
  const seen = [], t = env.DB;
  const DB = new Proxy(t, { get: (o, k) => (k === "prepare" ? (sql) => { seen.push(sql); return hook?.(sql, o) ?? o.prepare(sql); } : typeof o[k] === "function" ? o[k].bind(o) : o[k]) });
  return { env: { ...env, DB }, seen };
}
export async function send(env, method, path, body, role = "grader") {
  const waits = [];
  const r = await worker.fetch(new Request(`https://zenith.test${path}`, { method, headers: { authorization: `Bearer ${{ admin: TOKENS.ADMIN_TOKEN, grader: TOKENS.GRADER_TOKEN, app: TOKENS.APP_TOKEN }[role]}`,
    "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), env, { waitUntil: (p) => waits.push(p) });
  const text = await r.text();
  await Promise.all(waits);
  return { status: r.status, text, body: JSON.parse(text) };
}

let n = 0;
const bandOf = (s) => (s == null ? "duplicate" : s >= 90 ? "lead" : s >= 70 ? "digest" : s >= 40 ? "borderline" : "reject");
export function item(env, o = {}) {
  n += 1;
  const it = { ticker: T, source_key: "syn_wire", title: `Made-up item number${n} word${n}a word${n}b word${n}c`, state: "pending", seen: ago(3 * DAY), excerpt: null, status: null, role: null, affects: null, named: null, story_key: null, story_of: null, rowid: 500_000 + n, ...o };
  return Number(env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, nm_first_seen, nm_notified, ingested_at, state, attempts, role, affects, named, excerpt, excerpt_status, story_key, story_of)
    VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?)`).run(it.rowid, it.source_key, it.ticker, `https://example.com/made/${n}`, it.title, it.seen, it.seen, it.seen, it.state, it.role, it.affects, it.named, it.excerpt, it.excerpt ? "ok" : null, it.story_key, it.story_of).lastInsertRowid);
}
export function grade(env, id, score, o = {}) {
  const own = q(env, "SELECT ticker FROM items WHERE id = ?", id)[0].ticker, g = { ticker: own, run: `syn-old-${n += 1}`, event_type: "contract", flags: "[]", at: ago(2 * DAY), ...o };
  const gid = Number(env.DB.db.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, event_type, why, flags, graded_at) VALUES (?, ?, ?, 'r-syn', 'syn', ?, ?, ?, 'Made-up why', ?, ?)`)
    .run(id, g.ticker, g.run, score, bandOf(score), g.event_type, g.flags, g.at).lastInsertRowid);
  if (g.ticker === own) env.DB.db.prepare("UPDATE items SET grade_id = ?, state = 'graded' WHERE id = ?").run(gid, id);
  return gid;
}
export function auxItem(env, o = {}) {
  n += 1;
  const it = { entity_key: "synthco", entity_name: "Synthco", status: "unknown", source_key: "syn_synthco", title: `Made-up aux number${n} word${n}a word${n}b word${n}c`, state: "pending", seen: ago(3 * DAY), excerpt: null, ...o };
  return Number(env.DB.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, published, nm_first_seen, ingested_at, state, attempts, coverage_subject, excerpt, excerpt_status)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?)`).run(800_000 + n, it.source_key, it.entity_key, it.entity_name, it.status, `https://example.com/aux/${n}`, it.title, it.seen, it.seen, it.seen, it.state, it.excerpt, it.excerpt ? "ok" : null).lastInsertRowid);
}
export function auxGrade(env, id, score, o = {}) {
  const g = { run: `syn-old-${n += 1}`, event_type: "contract", flags: "[]", at: ago(2 * DAY), ...o };
  const gid = Number(env.DB.db.prepare(`INSERT INTO aux_grades (item_id, run_id, entity, score, band, event_type, why, flags, rubric_version, model, graded_at) VALUES (?, ?, 'Synthco', ?, ?, ?, 'Made-up why', ?, 'a-syn', 'syn', ?)`)
    .run(id, g.run, score, bandOf(score), g.event_type, g.flags, g.at).lastInsertRowid);
  env.DB.db.prepare("UPDATE aux_items SET grade_id = ?, state = 'graded' WHERE id = ?").run(gid, id);
  return gid;
}
// The analyst's grade on a card: { label, number, note, reason, at, ticker, grade } and, for a whole card, score, item and event_type.
export function label(env, id, o = {}) {
  const l = { label: "medium", number: null, note: null, reason: null, at: ago(DAY), ticker: null, grade: null, ...o };
  return Number(env.DB.db.prepare("INSERT INTO feedback (item_id, label, owner_score, ticker, grade_id, note, reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .run(id, l.label, l.number, l.ticker ?? q(env, "SELECT ticker FROM items WHERE id = ?", id)[0].ticker, l.grade, l.note, l.reason, l.at).lastInsertRowid);
}
export function auxLabel(env, id, o = {}) {
  const l = { label: "medium", number: null, note: null, reason: null, at: ago(DAY), grade: null, ...o };
  return Number(env.DB.db.prepare("INSERT INTO aux_feedback (item_id, label, owner_score, grade_id, note, reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(id, l.label, l.number, l.grade, l.note, l.reason, l.at).lastInsertRowid);
}
// One past card: graded `score`, then given `number` by the analyst.
export function past(env, score, number, o = {}) {
  const id = item(env, o.item), g = grade(env, id, score, o.grade);
  label(env, id, { number, grade: g, label: number >= 80 ? "high" : number >= 60 ? "medium" : number >= 30 ? "low" : "noise", ...o.label });
  return id;
}
export function auxPast(env, score, number, o = {}) {
  const id = auxItem(env, o.item), g = auxGrade(env, id, score, o.grade);
  auxLabel(env, id, { number, grade: g, label: number >= 80 ? "high" : number >= 60 ? "medium" : number >= 30 ? "low" : "noise", ...o.label });
  return id;
}
export const claim = (env, pipeline = "coverage", o = {}) => send(env, "POST", pipeline === "aux" ? "/v1/aux/claim" : "/v1/queue/claim", { limit: 20, run_id: "run-first", past_grades: 1, ...o });
const TEXT = { why: "A made-up reason.", read_source: true, confidence: 0.8, headline: "A made-up headline", tag: "News" };
export const cov = (item_id, score, o = {}) => ({ item_id, score, band: bandOf(score), event_type: "contract", flags: ["reason:material"], ...TEXT, ...o });
export const aux = (item_id, score, o = {}) => ({ item_id, score, band: bandOf(score), entity: "Synthco", event_type: "contract", flags: ["reason:material"], reads_through: [], ...TEXT, ...o });
export const submit = (env, c, grades, pipeline = "coverage", o = {}) => send(env, "POST", pipeline === "aux" ? "/v1/aux/grades" : "/v1/grades", { claim_id: c.body.claim_id, run_id: c.body.run_id, rubric_version: c.body.rubric_version, model: "syn-model", grades, past_grades: 1, ...o });
