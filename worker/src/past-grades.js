// Learning from all past grades (switch PAST_GRADES, on only when it says exactly "on"). For each claimed story at most three
// of the analyst's past grades that fit it, from every grade ever given, up and down, instead of the last 30 days' list.
//   attachPastGrades  index.js, both claim cases, before the ledger stamps the claim. It matches, writes one past_grade_serves
//                     row and only then puts the lines on the answer. A failure or the timer leaves the claim as it is, with
//                     { status: "failed" }: news never waits, and no line is in play without a record.
//   servedOf, lockRaw, againRow   index.js submitGrades and auxiliary.js submitAuxGrades, only for a run that has read past grades:
//                     a past grade never takes a story below 60 when the grader gave it 60 or more before it read them, and a
//                     grade stored at 40-59 with past grades in play is due for a second grading without them (again-grades.js).
//   pastGradesCheck   the daily tile raise_shown while the switch is on (ledger-checks.js).
// The lists of followed companies are passed in: this module reads no covered list itself.
//
// Which past grades fit: 1 the same company and kind of event, 2 the same source and kind, 3 the same company; within one tier
// the newest first, never two about one event, never the story's own card. A past card's kind is its event type; a story's is
// guessed from its title, its source and (Coverage) the first words of its text, learned from the newest graded cards.
import { nowIso, universeSql, bandFor, DIRECTION_POINTS } from "./lib.js";
import { inForceIds, labelRemoveOn } from "./label-live.js";
import { LEGACY_RANGE } from "./tune-math.js";
import { cleanText, raiseResidual } from "./raise-examples.js";

export const pastGradesOn = (env) => String(env?.PAST_GRADES ?? "").trim().toLowerCase() === "on";

export const KEEP_LINE = 60;           // the For You line the lock holds
export const AGAIN_FROM = 40;          // 40 to 59 is graded again
export const PER_STORY = 3;
export const POOL_LIMIT = 5_000;
export const LEARN_LIMIT = 2_000;
export const CLAIM_CHARS = 18_000;     // all lines of one claim; every story's first line is printed whatever it adds up to
export const TITLE_CHARS = 200, NOTE_CHARS = 400;
export const TIMER_MS = 2_000;         // the whole match and its record
export const LEARN_TIMER_MS = 1_200;   // of that, how long the match waits for the kinds
export const LEARN_CACHE_MS = 3_600_000;
const UNIVERSE = "u1";                 // the one universe until a second reader exists

const warned = new Set();
function warnOnce(tag, e) {
  if (warned.has(tag)) return;
  warned.add(tag);
  console.warn(`past grades: ${tag} unavailable`, e?.name || "Error"); // never the message: it can quote its input
}
export function resetPastGrades() { warned.clear(); models = new WeakMap(); } // tests only

// --- Kinds of event ---------------------------------------------------------------------------------
// The grader's event types, grouped so that a contract meets an order and an award. A type outside them has the kind "other",
// which is never guessed, so such a card is matched by its company only.
const KINDS = Object.freeze({
  contract: "contract order aggregate_orders award pre_award program_award program_selection contract_loss",
  money: "capital_raise atm_program debt financing buyback treasury nav ipo listing listing_compliance",
  deal: "acquisition divestiture buyout_step",
  rollout: "deployment driverless_launch production_target pilot",
  partnership: "mou_partnership partnership",
  product: "product",
  results: "results guidance",
  date: "earnings_date investor_day event",
  people: "exec_change hiring layoffs",
  insider: "insider_trade",
  rules: "regulatory legal program safety_incident recall",
  talk: "commentary promotional marketing recognition off_entity recap covered",
  filing: "filing_other",
  failure: "bankruptcy",
});
const KIND_OF = new Map(Object.entries(KINDS).flatMap(([k, types]) => types.split(" ").map((t) => [t, k])));
export const kindOf = (eventType) => KIND_OF.get(eventType) ?? "other";

const STOP = new Set("the a an of to in for and on with its by from at as is that this has inc corp company said will be are or it".split(" "));
const TEXT_WORDS = Object.freeze({ coverage: 40, aux: 0 });
const TEXT_READ = 1_200; // characters of a stored text that surely hold those words
// The features of one card: its source, the words of its title and their pairs, and the first words of its text.
export function toks(pipeline, title, source, text) {
  const t = String(title ?? "").toLowerCase().replace(/^\[[^\]]+\]\s*/, "");
  const w = (t.match(/[a-z][a-z0-9&-]+|\d+-[a-z](?![\p{L}\p{N}_])|\$|\u20ac/gu) || []).filter((x) => !STOP.has(x));
  const f = new Set([`s:${source}`]);
  w.forEach((x, i) => { f.add(`t:${x}`); if (i) f.add(`g:${w[i - 1]}_${x}`); });
  const n = TEXT_WORDS[pipeline];
  if (n) for (const x of (String(text ?? "").toLowerCase().match(/[a-z][a-z0-9&-]+/g) || []).slice(0, n)) if (!STOP.has(x)) f.add(`t:${x}`);
  return [...f].sort();
}
// rows: [[kind, features]]. How much likelier each feature is in one kind than in the rest.
export class Guess {
  constructor(rows) {
    this.N = rows.length;
    this.n = new Map();
    this.df = new Map();
    this.t = new Map();
    for (const [k, f] of rows) {
      this.n.set(k, (this.n.get(k) || 0) + 1);
      if (!this.df.has(k)) this.df.set(k, new Map());
      const df = this.df.get(k);
      for (const x of f) { df.set(x, (df.get(x) || 0) + 1); this.t.set(x, (this.t.get(x) || 0) + 1); }
    }
    this.kinds = [...this.n.keys()].sort();
  }
  guess(f, temper = 0.4, a = 0.5) {
    let best = null, top = -Infinity;
    const known = f.map((x) => [x, this.t.get(x) || 0]).filter(([, t]) => t >= 2);
    for (const k of this.kinds) {
      const n = this.n.get(k), df = this.df.get(k);
      let v = Math.log(n / this.N);
      for (const [x, t] of known) {
        const o = (a * t / this.N) * 4, d = df.get(x) || 0;
        v += temper * Math.log(((d + o) / (n + a * 4)) / ((t - d + o) / (this.N - n + a * 4)));
      }
      if (v > top) { top = v; best = k; }
    }
    return best;
  }
}

const TYPE_LIST = [...KIND_OF.keys()].map((t) => `'${t}'`).join(", ");
export const LEARN_SQL = Object.freeze({
  coverage: `SELECT g.event_type, i.title, i.source_key, substr(i.excerpt, 1, ${TEXT_READ}) AS text
  FROM grades g CROSS JOIN items i ON i.id = g.item_id AND i.grade_id = g.id
 WHERE g.band NOT IN ('duplicate','covered') AND g.event_type IN (${TYPE_LIST}) ORDER BY g.id DESC LIMIT ${LEARN_LIMIT}`,
  aux: `SELECT g.event_type, i.title, i.source_key, NULL AS text
  FROM aux_grades g CROSS JOIN aux_items i ON i.id = g.item_id AND i.grade_id = g.id
 WHERE g.band NOT IN ('duplicate','covered') AND g.event_type IN (${TYPE_LIST}) ORDER BY g.id DESC LIMIT ${LEARN_LIMIT}`,
});
// The guess of one pipeline, learned again once an hour per database and never stored. null: it cannot be learned.
let models = new WeakMap();
async function modelOf(db, pipeline, now) {
  let had = models.get(db);
  if (!had) models.set(db, had = {});
  const hit = had[pipeline];
  if (hit && now >= hit.at && now - hit.at < LEARN_CACHE_MS) return hit.model;
  try {
    const rows = (await db.prepare(LEARN_SQL[pipeline]).all())?.results || [];
    const model = rows.length ? new Guess(rows.map((r) => [kindOf(r.event_type), toks(pipeline, r.title, r.source_key, r.text)])) : null;
    if (model) had[pipeline] = { at: now, model };
    return model;
  } catch (e) { warnOnce("kinds", e); return null; }
}

// --- The pool ---------------------------------------------------------------------------------------
// Every grade of the analyst in force, the newest first, with the score he saw (seen) and the card's grade now.
export const poolSql = (pipeline, live) => (pipeline === "aux"
  ? `SELECT f.id AS feedback_id, f.item_id, i.entity_key AS who, COALESCE(cg.entity, g.entity, i.entity_name) AS name, f.label, f.owner_score, f.reason, f.note,
       f.created_at, i.source_key, i.status, i.title, i.story_key, i.story_of, i.nm_first_seen AS first_seen,
       g.score AS seen, cg.score AS now_score, cg.band AS now_band, COALESCE(cg.event_type, g.event_type) AS event_type, cg.dup_of
  FROM aux_feedback f JOIN aux_items i ON i.id = f.item_id
  LEFT JOIN aux_grades g ON g.id = f.grade_id
  LEFT JOIN aux_grades cg ON cg.id = i.grade_id
 WHERE f.id IN (${inForceIds(live, "aux")}) ORDER BY f.id DESC LIMIT ${POOL_LIMIT}`
  : `SELECT f.id AS feedback_id, f.item_id, COALESCE(f.ticker, i.ticker) AS who, COALESCE(f.ticker, i.ticker) AS name, f.label, f.owner_score, f.reason, f.note,
       f.created_at, i.source_key, NULL AS status, i.title, i.story_key, i.story_of, i.nm_first_seen AS first_seen,
       g.score AS seen, cg.score AS now_score, cg.band AS now_band, COALESCE(cg.event_type, g.event_type) AS event_type, cg.dup_of
  FROM feedback f JOIN items i ON i.id = f.item_id
  LEFT JOIN grades g ON g.id = f.grade_id
  LEFT JOIN grades cg ON cg.id = CASE WHEN f.ticker IS NULL OR f.ticker = i.ticker THEN i.grade_id
                                      ELSE (SELECT MAX(x.id) FROM grades x WHERE x.item_id = i.id AND x.ticker = f.ticker) END
 WHERE f.id IN (${inForceIds(live, "coverage")}) ORDER BY f.id DESC LIMIT ${POOL_LIMIT}`);

const LABEL_TEXT = { too_high: "TOO HIGH", too_low: "TOO LOW" };
function rangeOf(label, seen) {
  if (Object.hasOwn(LEGACY_RANGE, label)) return LEGACY_RANGE[label];
  if (label === "too_high") return [0, Math.max(0, seen - 1)];
  if (label === "too_low") return [Math.min(100, seen + 1), 100];
  return null;
}
// The gap of one past grade, when it teaches something; else null. Measured from the score the analyst saw, so it stays when the
// card is graded again. A raise always counts, however small.
export function lessonGapOf(r) {
  const from = r.seen ?? r.now_score;
  if (from == null) return null;
  const raise = raiseResidual(r.label, from, r.owner_score);
  if (r.owner_score != null) {
    const gap = Math.round(Number(r.owner_score) - Number(from));
    return Math.abs(gap) >= DIRECTION_POINTS || raise > 0 ? gap : null;
  }
  const range = rangeOf(r.label, Number(from));
  if (!range) return null;
  const gap = from < range[0] ? range[0] - from : from > range[1] ? range[1] - from : 0;
  return gap || (raise > 0 ? raise : null);
}

const DAY_MS = 86_400_000;
const EVENT_STOP = new Set("the and for with from filed inc new that its has are corp via bing news announces company".split(" "));
const eventWords = (title) => new Set((String(title ?? "").toLowerCase().match(/[a-z0-9]{3,}/g) || []).filter((x) => !EVENT_STOP.has(x)));
const dayOf = (at) => Math.floor(Date.parse(`${String(at ?? "").slice(0, 10)}T00:00:00Z`) / DAY_MS);
// Whether two past cards are about one event: one card, one story, a copy mark, or one company with the same words in ten days.
export function sameEvent(a, b) {
  if (a.item_id === b.item_id) return true;
  if (a.story_key && a.story_key === b.story_key) return true;
  if (b.item_id === a.story_of || a.item_id === b.story_of || (a.story_of && a.story_of === b.story_of)) return true;
  if (String(a.dup_of ?? "") === String(b.item_id) || String(b.dup_of ?? "") === String(a.item_id)) return true;
  if (a.who !== b.who || !(Math.abs(dayOf(a.first_seen) - dayOf(b.first_seen)) <= 10)) return false;
  const x = eventWords(a.title), y = eventWords(b.title);
  let both = 0;
  for (const w of x) if (y.has(w)) both += 1;
  return both >= 3 && both / Math.min(x.size, y.size) >= 0.6;
}

// The past grades of one story, at most PER_STORY. story: { item_id, companies: [first the story's own], source_key, kind }.
export function matchOne(story, lessons) {
  const fits = [];
  for (const x of lessons) {
    if (x.item_id === story.item_id) continue;
    const co = story.companies.indexOf(x.who);
    const kind = story.kind != null && story.kind === x.kind;
    const tier = co >= 0 && kind ? 1 : kind && x.source_key === story.source_key ? 2 : co >= 0 ? 3 : 0;
    if (tier) fits.push({ tier, co: tier === 2 ? 0 : co, x });
  }
  fits.sort((a, b) => a.tier - b.tier || a.co - b.co || (a.x.created_at < b.x.created_at ? 1 : a.x.created_at > b.x.created_at ? -1 : b.x.feedback_id - a.x.feedback_id));
  const take = [];
  for (const { x } of fits) {
    if (take.length >= PER_STORY) break;
    if (!take.some((y) => sameEvent(x, y))) take.push(x);
  }
  return take;
}

const cut = (v, n) => {
  const s = cleanText(v, Infinity); // cut here and not there: a text that ends at a space would lose its mark
  return s && Array.from(s).length > n ? `${Array.from(s).slice(0, n - 1).join("").trimEnd()}\u2026` : s;
};
const signed = (n) => (n > 0 ? `+${n}` : String(n));
// One past grade on one line. Every text in it is cleaned, so it holds no line break and no "||" of its own.
export function lineOf(x) {
  const moved = x.seen != null && x.seen !== x.now_score;
  const range = x.owner_score == null ? rangeOf(x.label, Number(x.seen ?? x.now_score)) : null;
  const saw = Object.hasOwn(LABEL_TEXT, x.label) ? ` of ${x.seen ?? x.now_score}` : "";
  const analyst = range ? `${LABEL_TEXT[x.label] || String(x.label).toUpperCase()}${saw} (${range.join("-")})` : `${x.owner_score}/100`;
  const gap = moved ? ` gap=${signed(x.gap)} from ${x.seen},` : range ? "" : ` gap=${signed(x.gap)}`;
  const reason = /^[a-z_]{1,40}$/.test(x.reason ?? "") ? ` reason=${x.reason}` : "";
  const note = cut(x.note, NOTE_CHARS);
  return `- [${cut(x.name, 80) ?? "-"}] item_id=${x.item_id} analyst=${analyst}${gap}${reason} grade now=${x.now_score ?? "-"} (${cut(x.now_band, 20) ?? "-"}) :: ${cut(x.title, TITLE_CHARS) ?? "-"}${note ? `  || analyst note: ${note}` : ""}`;
}

// The plan of one claim: { items: [{ lines, ids, more }], counts }. dropped: (past card) => whether its company was dropped.
export async function planPastGrades(env, pipeline, items, { dropped, now = Date.now(), learnMs = LEARN_TIMER_MS } = {}) {
  const db = env.DB;
  let timer;
  const kinds = Promise.race([modelOf(db, pipeline, now), new Promise((ok) => { timer = setTimeout(() => ok(null), learnMs); })]);
  let rows, model;
  try {
    [rows, model] = await Promise.all([db.prepare(poolSql(pipeline, labelRemoveOn(env))).all().then((r) => r?.results || []), kinds]);
  } finally { clearTimeout(timer); }
  const lessons = [];
  let inForce = 0, gone = 0;
  for (const r of rows) {
    const gap = lessonGapOf(r);
    if (gap == null) continue;
    inForce += 1;
    if (dropped(r)) { gone += 1; continue; }
    lessons.push({ ...r, gap, kind: kindOf(r.event_type) });
  }
  const plan = items.map((it) => {
    // A feed of a program or of the press is not a company, and neither is a wide-net feed: Coverage goes by its ticker.
    const companies = pipeline === "aux" ? (it.status === "program" || it.status === "media" ? [] : [it.entity_key])
      : [...new Set([it.ticker, ...String(it.named ?? "").split(",").map((t) => t.trim())])];
    const kind = lessons.length && model ? model.guess(toks(pipeline, it.title, it.source_key, it.excerpt)) : null;
    const take = lessons.length ? matchOne({ item_id: it.item_id, companies: companies.filter(Boolean), source_key: it.source_key, kind }, lessons) : [];
    return { take, texts: take.map(lineOf), n: 0 };
  });
  // Filled in rounds: every story's first line, then the second lines, then the third.
  let used = 0, fitted = 0, shown = 0;
  for (let k = 0; k < PER_STORY; k += 1) {
    for (const p of plan) {
      const text = p.texts[k];
      if (text == null) continue;
      fitted += 1;
      if (p.n < k || (k > 0 && used + text.length + 1 > CLAIM_CHARS)) continue;
      p.n = k + 1;
      used += text.length + 1;
      shown += 1;
    }
  }
  return {
    items: plan.map((p) => ({ lines: p.texts.slice(0, p.n), ids: p.take.slice(0, p.n).map((x) => [x.item_id, x.gap]), more: p.take.length - p.n })),
    counts: { in_force: inForce, dropped: gone, fitted, shown, cut: fitted - shown, pool_full: rows.length >= POOL_LIMIT ? 1 : 0, no_kind: model ? 0 : 1 },
  };
}

export const SERVE_SQL = `INSERT INTO past_grade_serves (claim_id, universe_id, pipeline, run_id, served_json, in_force, dropped, fitted, shown, cut, pool_full, no_kind, at)
VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)`;

// Puts the past grades on a claim's answer: each story's `past_grades` { lines, more } and the claim's own counts. Never throws.
export async function attachPastGrades(env, pipeline, out, { dropped, now = Date.now(), timerMs = TIMER_MS, learnMs } = {}) {
  const items = Array.isArray(out?.items) ? out.items : [];
  if (!items.length) return;
  let late = false, timer;
  const work = (async () => {
    const plan = await planPastGrades(env, pipeline, items, { dropped, now, learnMs });
    if (late) return null;
    const c = plan.counts;
    const served = Object.fromEntries(items.map((it, k) => [it.item_id, plan.items[k].ids]).filter(([, ids]) => ids.length));
    await env.DB.prepare(SERVE_SQL).bind(out.claim_id, UNIVERSE, pipeline, out.run_id ?? null, JSON.stringify(served), c.in_force, c.dropped, c.fitted, c.shown,
      c.cut, c.pool_full, c.no_kind, nowIso()).run();
    return plan;
  })();
  try {
    const plan = await Promise.race([work, new Promise((ok) => { timer = setTimeout(() => { late = true; ok(null); }, timerMs); })]);
    if (!plan) throw Object.assign(new Error("late"), { name: "Timeout" });
    items.forEach((it, k) => { const p = plan.items[k]; if (p.lines.length) it.past_grades = { lines: p.lines, ...(p.more ? { more: p.more } : {}) }; });
    out.past_grades = { status: "ok", stories: plan.items.filter((p) => p.lines.length).length, ...plan.counts };
  } catch (e) {
    warnOnce("claim", e);
    out.past_grades = { status: "failed" };
  } finally {
    clearTimeout(timer);
    work.catch(() => {});
  }
}

// A label route asked with &past_grades=1 while the switch is on: the claims carry the past grades, so the list is empty.
// The examples and rules of the Add news tab stay as they are.
export const emptyLabels = (env, url, body) => (pastGradesOn(env) && url.searchParams.get("past_grades") === "1"
  ? { ...body, ...("total" in body ? { total: 0 } : {}), labels: [] } : body);

// --- The lock ---------------------------------------------------------------------------------------
// What this run was given, for a submit of a run that has read past grades: a Map of story id (of this page) to its past grades. null
// for every other submit, without a statement, and when nothing is on record: then no past grade was in play.
// All of the run's claims count, on both pages: a later batch that got none is graded by a session that has read the earlier ones,
// and a run may add a "#TICKER" grade to a story of an earlier batch.
export const SERVED_SQL = "SELECT pipeline, served_json FROM past_grade_serves WHERE claim_id = ?1 OR run_id = ?2";
export async function servedOf(env, pipeline, body) {
  if (body?.past_grades !== 1) return null;
  let rows;
  try { rows = (await env.DB.prepare(SERVED_SQL).bind(String(body.claim_id ?? ""), String(body.run_id ?? "").trim().slice(0, 80)).all()).results || []; }
  catch (e) {
    if (!/no such table/i.test(String(e?.message ?? ""))) throw e; // like every other read of a submit: nothing is stored, and the file is sent again
    return null;
  }
  if (!rows.length) return null;
  const by = new Map();
  for (const r of rows) {
    if (r.pipeline !== pipeline) continue; // the two pages count their stories apart
    let served = null;
    try { served = JSON.parse(r.served_json); } catch { /* no line can be named */ }
    for (const [id, ids] of Object.entries(served || {})) by.set(Number(id), Array.isArray(ids) ? ids : []);
  }
  return by;
}

// A whole number from 0 to 100, as a number or in digits; else null.
export function wholeScore(v) {
  const n = typeof v === "number" ? v : typeof v === "string" && /^\s*\d{1,3}\s*$/.test(v) ? Number(v) : NaN;
  return Number.isInteger(n) && n >= 0 && n <= 100 ? n : null;
}
// A sent score as the checks read it (lib.js normalizeGrade), so the lock and the checks never see two numbers.
const sentScore = (v) => { const n = v === null || v === undefined || v === "" ? NaN : Number(v); return Number.isInteger(n) && n >= 0 && n <= 100 ? n : null; };
// The lock on one grade as the grader sent it. raw is never changed. served: servedOf's answer. itemId: the story.
//   { raw: what the checks get, from: the score the lock raised or null, before, sent, missing, lessons, used }
export function lockRaw(raw, served, itemId) {
  const before = wholeScore(raw?.before_lessons), sent = sentScore(raw?.score);
  const lessons = served.get(itemId) ?? [];
  const ids = new Set([...served.values()].flat().map((x) => x[0]));
  const used = [...new Set((Array.isArray(raw?.lessons_used) ? raw.lessons_used : []).map(Number))].filter((id) => ids.has(id));
  const locks = before != null && before >= KEEP_LINE && sent != null && sent < KEEP_LINE;
  return { raw: locks ? { ...raw, score: KEEP_LINE, band: bandFor(KEEP_LINE) } : raw, from: locks ? sent : null,
    before, sent, missing: before == null && sent != null, lessons, used };
}
// The checks on one grade with the lock on: check(raw) gives { ok, grade } or { ok: false, error }. When they refuse the locked
// entry the grader's own is checked, so the lock never causes a refusal.
export function checkLocked(lock, raw, check) {
  let res = check(lock ? lock.raw : raw);
  if (lock?.from == null) return res;
  if (!res.ok) { lock.fell = true; res = check(raw); }
  return res;
}
// The flag of a grade the lock raised, unless a cap brought it under the line all the same. After every other rule.
export function flagLock(lock, g) {
  if (lock?.from == null || lock.fell || g.score == null || g.score < KEEP_LINE) return;
  g.flags = JSON.stringify([...new Set([...JSON.parse(g.flags), `lesson_lock_from_${lock.from}`])]);
}
export const MISSING_NUMBER = "before_lessons is missing or not a whole number from 0 to 100; the grade is stored without it";

// Whether a stored grade is due for a second grading without past grades.
export function isDue(lock, stored) {
  if (stored == null || stored >= KEEP_LINE) return false;
  // Without the number, or with a lock the checks refused, nothing shows that a past grade did not take the story below 60.
  if ((lock.before == null && lock.lessons.length) || lock.fell) return true;
  return stored >= AGAIN_FROM && (lock.lessons.length > 0 || (lock.before != null && lock.before !== lock.sent));
}

const AGAIN_INSERT = (source) => `INSERT INTO again_grades (universe_id, pipeline, item_id, ticker, first_grade_id, stands_grade_id, first_run_id, first_claim_id,
  before_lessons, score_sent, first_score, locked, lessons_json, used_json, state, made_at, tries)
SELECT '${UNIVERSE}', ?1, ?2, ?3, n.id, n.id, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, 0
  FROM (${source}) n WHERE n.id IS NOT NULL
ON CONFLICT DO NOTHING`;
export const AGAIN_SQL = Object.freeze({
  coverage: AGAIN_INSERT("SELECT MAX(id) AS id FROM grades WHERE item_id = ?2 AND ticker = ?3 AND run_id IS ?4"),
  aux: AGAIN_INSERT("SELECT MAX(id) AS id FROM aux_grades WHERE item_id = ?2 AND run_id IS ?4"),
});
// The statement that records one grade given with past grades in play, for the batch that stores the grade (after its insert); null
// when no past grade was in play for it.
export function againRow(env, pipeline, lock, { itemId, ticker = null, runId, claimId, stored, now }) {
  if (!lock.lessons.length && lock.from == null && (lock.before == null || lock.sent == null || lock.before === lock.sent)) return null;
  return env.DB.prepare(AGAIN_SQL[pipeline]).bind(pipeline, itemId, ticker, runId, claimId, lock.before, lock.sent, stored ?? null, lock.from == null || lock.fell ? 0 : 1,
    JSON.stringify(lock.lessons), JSON.stringify(lock.used), isDue(lock, stored) ? "due" : "none", now);
}

// Whether the story of an again_grades row (alias a) can be graded now: graded, not waiting for a normal regrade, not skipped, and
// (Coverage) of a company on the list. A row whose story cannot is left as it is: the story may come back at the same score.
export const readySql = (tickers, a) => `CASE ${a}.pipeline WHEN 'aux' THEN (SELECT i.state FROM aux_items i WHERE i.id = ${a}.item_id)
    ELSE (SELECT i.state FROM items i WHERE i.id = ${a}.item_id AND ${a}.ticker IN ${universeSql(tickers)}) END IS 'graded'`;

// --- The daily tile ----------------------------------------------------------------------------------
export const WAIT_WARN_MS = DAY_MS;
export const TILE_SQL = Object.freeze({
  // ?1 day start, ?2 next day, ?3 universe. A claim of the second grading (again-...) carries no past grade.
  claims: `SELECT COUNT(DISTINCT c.claim_id) AS n, COUNT(DISTINCT CASE WHEN s.claim_id IS NULL THEN c.claim_id END) AS missing
  FROM run_facts f CROSS JOIN claim_inputs c ON c.run_id = f.run_id AND c.pipeline = f.pipeline AND c.kind = 'claim'
  LEFT JOIN past_grade_serves s ON s.claim_id = c.claim_id
 WHERE f.first_at >= ?1 AND f.first_at < ?2 AND +f.universe_id = ?3 AND substr(c.claim_id, 1, 6) <> 'again-'`,
  serves: "SELECT COUNT(*) AS n, TOTAL(shown) AS shown, TOTAL(cut) AS cut, TOTAL(shown + cut <> fitted) AS off FROM past_grade_serves WHERE at >= ?1 AND at < ?2",
  done: "SELECT COUNT(*) AS n, TOTAL(winner = 'second') AS higher FROM again_grades WHERE done_at >= ?1 AND done_at < ?2 AND +state = 'done'",
  // A row whose story cannot be graded now waits for the story, not for a run.
  waiting: (tickers) => `SELECT COUNT(*) AS n, MIN(a.made_at) AS oldest FROM again_grades a WHERE a.state IN ('due','claimed') AND ${readySql(tickers, "a")}`,
});
// raise_shown while the switch is on: every claim of the day with stories has its record, the lines shown and cut add up, and the
// second gradings are done within a day. value: what does not add up; expect: the day's claims. Never red.
export async function pastGradesCheck(c) {
  const lo = `${c.day}T00:00:00.000Z`, hi = new Date(Date.parse(lo) + DAY_MS).toISOString();
  const one = (sql, ...a) => c.db.prepare(sql).bind(...a).first();
  const claims = await one(TILE_SQL.claims, lo, hi, c.universe ?? UNIVERSE), serves = await one(TILE_SQL.serves, lo, hi);
  const done = await one(TILE_SQL.done, lo, hi), waiting = await c.db.prepare(TILE_SQL.waiting(c.deps?.tickers)).first();
  const age = waiting?.oldest ? Math.max(0, c.now - Date.parse(waiting.oldest)) : 0;
  const n = (v) => Number(v) || 0;
  const bad = n(claims?.missing) + n(serves?.off);
  return { status: bad > 0 || age > WAIT_WARN_MS ? "warn" : "ok", value: bad, expect: n(claims?.n),
    detail: { past_grades: 1, claims: n(claims?.n), no_record: n(claims?.missing), shown: n(serves?.shown), cut: n(serves?.cut), again_done: n(done?.n),
      again_higher: n(done?.higher), again_waiting: n(waiting?.n), again_oldest_hours: Math.floor(age / 3_600_000) } };
}
