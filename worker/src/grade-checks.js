// Grade checks: after a grade submit has answered, check each stored grade against the text the Worker
// holds for its item, and record the result. A record only: no grade, score, flag, card, feed or response
// byte ever changes (the checks only flag), and every write is fail-open and bounded.
//
//   switch    GRADE_CHECKS: unset, "off" or unknown = off (no clone, no statement, no timer); "shadow" =
//             check every stored grade after the response.
//   envelope  recordEnvelope(): one ground_submits row for a submit whose body carries a grounding envelope
//             object (the grader CLI's held / released / noted counts). Not gated by GRADE_CHECKS, so turning
//             the checker off never loses an envelope; a submit without an envelope prepares no statement.
//   checks    per accepted grade, one grade_checks row: the grade's figures (why, headline, note_hook,
//             magnitudes) and whether a fact or the Worker's own text holds each; each grader fact's quote
//             searched in the Worker's texts (quote-match.js) and its value parsed (grade-figures.js); the
//             entity named (entity-check.js); the rule ids cited (rule-ids.js). A passage the grader supplied
//             goes to grader_texts and never verifies a quote. Facts never change a grade.
//   texts     loadTrustSets() (trust-texts.js) by the served stamp; plus the item's current title, excerpt
//             and aux page text, unseen, when they differ from every loaded text; plus the base_ front-matter
//             lines of the graded ticker's own sheet (trust "rule"). Each text is folded once a submit, in
//             chunks with an await and an elapsed-time check between them; past the budget the remaining
//             facts get "error", never "verified". Past the submit's 1,500,000-char text budget a grade's
//             documents are skipped (skipped.docs) and its served title and excerpt are still searched.
//   replay    replayChecks(): the same checks on the grades of a golden replay that runs as a grounding arm, one
//             replay_checks row per accepted grade, with every stored text from the injected replay loader.
//   backfill  gradeChecksAdmin() (POST /v1/admin/grade-checks, admin only): the auto checks over past grades,
//             rows with mode 'backfill'; dry unless dry_run is false; 409 while the switch is off.
//   logs      one console.warn a stage: a fixed tag and the error's name, never its message (a JSON parse
//             error quotes its input) and never any text.
import { matchRejected, sha256Hex } from "./ledger.js";
import { ledgerUniverse } from "./grade-current.js";
import { loadTrustSets, MAX_CHARS, GRADES_MAX, DOCS_SQL } from "./trust-texts.js";
import { excerptSegments, wholeSegment, lineSegments } from "./text-segments.js";
import { foldText, findQuote, prepareText, isLetter, isDigit } from "./quote-match.js";
import { gradeFigures, judgeFacts, coverFigures, textExpressions, figureFound, QUOTED, BAD } from "./grade-figures.js";
import { FACTS_MAX, QUOTE_MAX, SOURCE_TEXT_MIN, SOURCE_TEXT_MAX, SOURCE_URL_MAX, asksFacts, checkGrade } from "./grounding-shape.js";
import { checkRules } from "./rule-ids.js";
import { entityCheck, TERM_MIN } from "./entity-check.js";
import { scoped, checkMode } from "./ground-switch.js";
import { COMPANIES } from "./rubric.generated.js";
import { frontMatter } from "./calendar.js";
import { parseItemRef, nowIso } from "./lib.js";

export const CHECK_V = 1;
export const CHECK_TIMEOUT_MS = 20_000;
export const ENVELOPE_TIMEOUT_MS = 5_000;
export const FOLD_BUDGET_MS = 15_000; // folding and searching stop here, leaving the rest of the timer for the writes
export const DETAIL_MAX = 12_000;
export const FLAGS_MAX = 1_000;
export const RELATIONS_MAX = 20;
export const RELATION_NAME_MAX = 80; // the longest counterparty name the grade route keeps
const NAME_HITS_MAX = 200;
export const REFS_MAX = 50;
export const REF_MAX = 40;
export const REFS_JSON_MAX = 2_000;
const ID_CHUNK = 90;
const BATCH = 40;
const SHOWN_KINDS = new Set(["title", "excerpt", "window"]);
const SEEN_VERDICTS = new Set(["verified", "computed_text", "verified_base"]);
const GUIDE_RE = /^[0-9a-f]{12}$/;

const isPlainObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v)
  && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);
const norm = (v) => String(v ?? "").trim().toLowerCase();
export const checksOn = (env) => norm(env?.GRADE_CHECKS) === "shadow";

// One warner a run: at most one console.warn a stage in that run.
function warner() {
  const warned = new Set();
  return (stage, e) => {
    try {
      if (warned.has(stage)) return;
      warned.add(stage);
      console.warn("grade checks unavailable", stage, e?.name || "Error");
    } catch { /* never throws */ }
  };
}

// fn's promise raced against a timer; never rejects.
async function race(promise, ms, stage, warn) {
  let timer;
  try { await Promise.race([promise, new Promise((ok) => { timer = setTimeout(ok, ms); })]); }
  catch (e) { warn(stage, e); }
  finally { clearTimeout(timer); }
}

// The longest prefix of at most n UTF-16 units that does not split a surrogate pair.
function prefix(s, n) {
  if (s.length <= n) return s;
  const c = s.charCodeAt(n - 1);
  return s.slice(0, c >= 0xd800 && c <= 0xdbff ? n - 1 : n);
}
const idText = (v, max = 80) => (typeof v === "string" && v.length >= 1 && v.length <= max ? v : null);
const clampInt = (v, lo, hi, dflt) => (Number.isInteger(v) ? Math.min(hi, Math.max(lo, v)) : dflt);

// --- Envelope -------------------------------------------------------------------------------------
// ?3 run id and ?4 claim id: a string of 1-80 chars, else NULL; ?5 now; ?6 attempt clamped to 1..99, else 1;
// ?7..?10 counts clamped to 0..10000, else 0; ?11 the refs (NULL when both lists are empty); ?12 the guide hash
// when it is 12 lower-case hex, else NULL; ?13 the replay id (pipeline 'replay' only).
export const ENVELOPE_SQL = `INSERT INTO ground_submits (universe_id, pipeline, run_id, claim_id, at, attempt, sent, held, released, noted, refs_json, guide, replay_id)
VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)`;

// {"held":[...],"released":[...]}: the first 50 string refs of each list, each clipped to 40 chars; while the
// JSON is over 2,000 chars the last ref of the longer list goes. Null when both lists are empty.
export function refsJson(refs) {
  const list = (v) => (Array.isArray(v) ? v.filter((r) => typeof r === "string").slice(0, REFS_MAX).map((r) => prefix(r, REF_MAX)) : []);
  const held = list(refs?.held), released = list(refs?.released);
  let s = JSON.stringify({ held, released });
  while (s.length > REFS_JSON_MAX && (held.length || released.length)) {
    (held.length > released.length ? held : released.length ? released : held).pop();
    s = JSON.stringify({ held, released });
  }
  return held.length || released.length ? s : null;
}

export function envelopeParams(pipeline, body, { universe, replay_id = null, at = nowIso() } = {}) {
  const g = body.grounding;
  const count = (v) => clampInt(v, 0, 10_000, 0);
  return [universe, pipeline, idText(body?.run_id), idText(body?.claim_id), at, clampInt(g.attempt, 1, 99, 1),
    count(g.sent), count(g.held), count(g.released), count(g.noted), refsJson(g.refs),
    typeof g.guide === "string" && GUIDE_RE.test(g.guide) ? g.guide : null,
    pipeline === "replay" ? idText(replay_id) : null];
}

// One ground_submits row when body.grounding is a plain object, nothing otherwise. Never throws.
export async function recordEnvelope(env, pipeline, body, { universe, replay_id = null } = {}) {
  const warn = warner();
  try {
    if (!isPlainObject(body) || !isPlainObject(body.grounding)) return;
    if (!["coverage", "aux", "replay"].includes(pipeline) || typeof universe !== "string" || !universe || !env?.DB) return;
    await env.DB.prepare(ENVELOPE_SQL).bind(...envelopeParams(pipeline, body, { universe, replay_id })).run();
  } catch (e) {
    warn("envelope", e);
  }
}

// --- The hook -------------------------------------------------------------------------------------
// After a coverage or aux grade submit: the envelope row, then (GRADE_CHECKS=shadow) the checks, each in its own
// ctx.waitUntil with its own timer. Reads a clone of the response; never throws; returns nothing.
export function gradeChecks(env, ctx, pipeline, reqBody, res, who) {
  const warn = warner();
  try {
    if (!ctx || typeof ctx.waitUntil !== "function" || !res || res.status !== 200) return;
    if (isPlainObject(reqBody) && isPlainObject(reqBody.grounding)) {
      ctx.waitUntil(race(recordEnvelope(env, pipeline, reqBody, { universe: ledgerUniverse(who) }), ENVELOPE_TIMEOUT_MS, "envelope", warn));
    }
    if (!checksOn(env)) return;
    const copy = res.clone();
    ctx.waitUntil(race((async () => checkSubmit(env, pipeline, reqBody, await copy.text()))(), CHECK_TIMEOUT_MS, "checks", warn));
  } catch (e) {
    warn("hook", e);
  }
}

// --- Reads ----------------------------------------------------------------------------------------
const marks = (n, from) => Array.from({ length: n }, (_, k) => `?${k + from}`).join(", ");
// G: the grades just stored, by idx_grades_item / aux_grades_item. Coverage: ?1 run id (IS: an admin submit has none).
export function gradesSql(pipeline, n) {
  return pipeline === "aux"
    ? `SELECT id, universe_id, item_id, entity, covered_ticker, score, band, why, flags, graded_at FROM aux_grades WHERE item_id IN (${marks(n, 2)}) AND run_id = ?1`
    : `SELECT id, universe_id, item_id, ticker, run_id, score, band, rung, why, note_hook, magnitude_usd, magnitude_pct, flags, graded_at FROM grades WHERE item_id IN (${marks(n, 2)}) AND run_id IS ?1`;
}
// I: the items' current text and headline.
export function itemsSql(pipeline, n) {
  return pipeline === "aux"
    ? `SELECT id, title, excerpt, excerpt_status, page_excerpt, url, entity_key, entity_name, headline, headline_at FROM aux_items WHERE id IN (${marks(n, 1)})`
    : `SELECT id, title, excerpt, excerpt_status, url, headline, headline_at FROM items WHERE id IN (${marks(n, 1)})`;
}

async function readChunks(db, ids, sqlOf, before = []) {
  const rows = [];
  for (let k = 0; k < ids.length; k += ID_CHUNK) {
    const part = ids.slice(k, k + ID_CHUNK);
    rows.push(...((await db.prepare(sqlOf(part.length)).bind(...before, ...part).all())?.results || []));
  }
  return rows;
}

const runIdOf = (pipeline, body) => (pipeline === "aux"
  ? String(body?.run_id || "").trim().slice(0, 80) || null
  : String(body?.run_id || "").slice(0, 80) || null);
const safeId = (n) => (Number.isSafeInteger(n) && n > 0 ? n : null);
const itemIdOf = (pipeline, v) => (pipeline === "aux"
  ? (typeof v === "number" ? safeId(v) : typeof v === "string" && /^\s*\d+\s*$/.test(v) ? safeId(Number(v)) : null)
  : safeId(parseItemRef(v)?.id ?? NaN));
const parseList = (s) => { try { const v = JSON.parse(s); return Array.isArray(v) ? v : []; } catch { return []; } };

// --- Texts ----------------------------------------------------------------------------------------
// The loader's document read with every body left out (a NULL body fails the loader's body check, so no
// document is kept; the rest of the row still gives the source kind the served excerpt's segments use).
export const DOCS_NO_BODY_SQL = DOCS_SQL.replace(", body FROM doc_texts ", ", NULL AS body FROM doc_texts ");
function withoutDocBodies(db) {
  const none = { bind: () => ({ all: async () => ({ results: [] }) }) };
  return { prepare: (sql) => (sql !== DOCS_SQL ? db.prepare(sql) : DOCS_NO_BODY_SQL !== DOCS_SQL ? db.prepare(DOCS_NO_BODY_SQL) : none) };
}
const baseMemo = new Map();
// The base_ front-matter lines of one ticker's sheet, as one text with a segment a line (trust "rule").
function baseText(ticker, sheets) {
  const bundled = sheets === COMPANIES;
  if (bundled && baseMemo.has(ticker)) return baseMemo.get(ticker);
  const lines = frontMatter(sheets?.[ticker] ?? "").split("\n").filter((l) => l.startsWith("base_") && l.includes(":"));
  const body = lines.join("\n");
  const out = body ? { body } : null;
  if (bundled) baseMemo.set(ticker, out);
  return out;
}

// The grade's own source passage, when it is well formed: { url, body }.
function graderSource(raw) {
  const s = Array.isArray(raw?.sources) ? raw.sources[0] : null;
  if (!isPlainObject(s) || typeof s.text !== "string" || s.text.length < SOURCE_TEXT_MIN || s.text.length > SOURCE_TEXT_MAX) return null;
  const url = typeof s.url === "string" && s.url.length <= SOURCE_URL_MAX && /^https?:\/\/\S+$/i.test(s.url) ? s.url : null;
  return { url, body: s.text };
}

// The loaded texts of one grade, plus the item's current texts (unseen, only when they differ from every
// loaded text) and the base_ lines of the graded ticker's own sheet: { loaded, now, rule }.
async function extraTexts(pipeline, row, item, set, sheets) {
  const loaded = Array.isArray(set.texts) ? set.texts.filter((t) => t && typeof t.body === "string") : [];
  const shas = new Set(loaded.map((t) => t.sha));
  const now = [];
  if (item) {
    const fields = pipeline === "aux" ? ["excerpt", "title", "page_excerpt"] : ["excerpt", "title"];
    for (const field of fields) {
      const v = item[field];
      if (typeof v !== "string" || !v) continue;
      const sha = await sha256Hex(v);
      if (shas.has(sha)) continue;
      shas.add(sha);
      const segments = field === "title" ? wholeSegment(v) : excerptSegments(v, { status: item.excerpt_status ?? null, url: item.url ?? null });
      now.push({ trust: "worker", kind: "excerpt_now", ref: { item_id: item.id, field }, sha, chars: v.length, at: null, seen: 0, body: v, segments });
    }
  }
  const rule = [];
  if (pipeline === "coverage" && typeof row.ticker === "string") {
    const b = baseText(row.ticker, sheets);
    if (b) rule.push({ trust: "rule", kind: "sheet", sha: await sha256Hex(b.body), body: b.body, segments: lineSegments(b.body), seen: 1 });
  }
  return { loaded, now, rule };
}

// Folds each text once a submit (by sha), one chunk at a time, with an await and a time check between chunks.
// Returns false when the budget ran out.
async function prepareAll(texts, cache, deadline) {
  for (const t of texts) {
    if (Date.now() > deadline) return false;
    const hit = t.sha ? cache.get(t.sha) : null;
    if (hit && hit.done) { t.folded = hit.folded; continue; }
    if (hit) t.folded = hit.folded;
    let done = prepareText(t, { chunk: true });
    while (!done) {
      await null;
      if (Date.now() > deadline) break;
      done = prepareText(t, { chunk: true });
    }
    if (t.sha) cache.set(t.sha, { folded: t.folded, done });
    if (!done) return false;
  }
  return true;
}

// --- Relation names ---------------------------------------------------------------------------------
const isWord = (cp) => isLetter(cp) || isDigit(cp);
function cpBefore(s, i) {
  if (i <= 0) return -1;
  const lo = s.charCodeAt(i - 1);
  if (lo >= 0xdc00 && lo <= 0xdfff && i >= 2) {
    const hi = s.charCodeAt(i - 2);
    if (hi >= 0xd800 && hi <= 0xdbff) return s.codePointAt(i - 2);
  }
  return lo;
}

// A relation name as a folded literal, or null when it is too short or longer than the route keeps.
function nameKey(name) {
  if (typeof name !== "string" || name.length > RELATION_NAME_MAX || [...name.trim()].length < TERM_MIN) return null;
  const f = foldText(name);
  if (!f || !f.C) return null;
  return { C: f.C, first: isWord(f.C.codePointAt(0)), last: isWord(cpBefore(f.C, f.C.length)) };
}

function shownAt(t, start, end) {
  if (t.seen === 1) return true;
  return Array.isArray(t.seen_ranges) && t.seen_ranges.some((r) => Array.isArray(r) && r[0] <= start && end <= r[1]);
}

// Where a name occurs word-bounded in one prepared text (its folded chunks, so no text is folded again):
// "seen" when a hit lies in text the grader was shown, "unseen" when hits lie only elsewhere, else null.
// A literal indexOf, never a pattern built from the name.
function nameIn(key, t) {
  let any = false;
  for (const ch of t.folded?.chunks || []) {
    const C = ch.C;
    let hits = 0;
    for (let pos = C.indexOf(key.C); pos !== -1 && hits < NAME_HITS_MAX; pos = C.indexOf(key.C, pos + 1)) {
      const end = pos + key.C.length;
      if (pos < ch.lo || end > ch.hi) continue; // near an inner chunk edge: the neighbour chunk holds it
      if (key.first && isWord(cpBefore(C, pos))) continue;
      if (key.last && isWord(end < C.length ? C.codePointAt(end) : -1)) continue;
      hits++;
      if (shownAt(t, ch.map[pos], ch.ends[end - 1])) return "seen";
      any = true;
    }
  }
  return any ? "unseen" : null;
}

// A relation's counterparty in the Worker texts: verified (in text the grader was shown), verified_unseen
// (only elsewhere) or not_found.
function relationVerdict(name, worker) {
  const key = nameKey(name);
  if (!key) return "not_found";
  let unseen = false;
  for (const t of worker) {
    const w = nameIn(key, t);
    if (w === "seen") return "verified";
    if (w) unseen = true;
  }
  return unseen ? "verified_unseen" : "not_found";
}

// --- One grade --------------------------------------------------------------------------------------
// Per-fact shape: each grader fact checked alone by the one shape checker (earlier facts stand in as valid).
function shapeBad(facts) {
  const bad = new Set();
  const stand = { kind: "usd", value: 1, quote: "a stand-in quote", src: "excerpt" };
  facts.forEach((f, k) => {
    const probe = facts.slice(0, k).map(() => stand);
    probe.push(f);
    const { errors } = checkGrade({ facts: probe }, null);
    if (errors.length) bad.add(k);
  });
  return bad;
}

function factSeen(v) {
  return SEEN_VERDICTS.has(v.verdict) || (v.verdict === "derived" && !v.rests_on_unseen);
}

function figureValue(f) {
  if (f.kind === "date") return [f.y ?? null, f.m ?? null, f.d ?? null];
  return f.range ? [f.lo, f.hi] : f.value;
}

// Clips detail to DETAIL_MAX: drop parsed, then figures, then quotes past 80 chars, then { v, clipped: 1 }.
export function clipDetail(detail) {
  let s = JSON.stringify(detail);
  if (s.length <= DETAIL_MAX) return s;
  const d = { ...detail, facts: (detail.facts || []).map((f) => { const { parsed, ...rest } = f; return rest; }) };
  s = JSON.stringify(d);
  if (s.length <= DETAIL_MAX) return s;
  delete d.figures;
  s = JSON.stringify(d);
  if (s.length <= DETAIL_MAX) return s;
  d.facts = d.facts.map((f) => (typeof f.quote === "string" && f.quote.length > 80 ? { ...f, quote: prefix(f.quote, 80) } : f));
  s = JSON.stringify(d);
  if (s.length <= DETAIL_MAX) return s;
  return JSON.stringify({ v: detail.v, clipped: 1 });
}

function flagsJson(flags) {
  const out = [];
  for (const f of flags) {
    if (JSON.stringify([...out, f]).length > FLAGS_MAX) break;
    out.push(f);
  }
  return JSON.stringify(out);
}

// The checks of one grade: { params (the 31 of CHECK_SQL), cols, verdicts, figures, entity, cut }. off: the texts were
// not folded (budget spent or a fold failed), so no text is searched and every grader fact is "error". cut: the fold
// budget ran out inside the checks, so relation names or the entity were not searched.
// ctx.own (replay: "golden") names the trust class that stands for the Worker's own text; ctx.ask (replay: the
// arm's components) replaces the switch reading; ctx.extra adds keys to the detail.
function checkOne(ctx, g) {
  const { pipeline, env, opts, state, backfill = false, own = "worker" } = ctx;
  const { row, raw, item, texts, status, off } = g;
  const matched = raw != null;
  const worker = texts.filter((t) => t.trust === own);
  // The entity and name checks search trust "worker" only: the own class is handed to them as such.
  const asWorker = own === "worker" ? texts : texts.map((t) => (t.trust === own ? { ...t, trust: "worker" } : t));
  // Served text: the title or excerpt the grader was shown. Without it a quote found nowhere is no_text.
  const servedText = worker.some((t) => (t.kind === "title" || t.kind === "excerpt") && t.seen === 1) ? 1 : 0;
  const noText = !servedText;
  const ask = ctx.ask ?? { facts: scoped(env?.FACTS_ASK, pipeline) ? 1 : 0, rules: scoped(env?.RULES_ASK, pipeline) ? 1 : 0, check: checkMode(env, pipeline) };
  const flags = [];

  // Grader facts.
  const sentFacts = matched && Array.isArray(raw.facts) ? raw.facts : [];
  const facts = sentFacts.slice(0, FACTS_MAX);
  let verdicts;
  if (off) verdicts = facts.map(() => ({ verdict: "error" }));
  else {
    verdicts = judgeFacts(facts, { texts, findQuote, foldText, noText });
    const bad = shapeBad(facts);
    verdicts = verdicts.map((v, k) => (bad.has(k) ? { verdict: "bad_shape" } : v));
  }
  const offpage = facts.map((f) => !(isPlainObject(f) && f.src === "page"));
  const nOk = verdicts.filter((v) => QUOTED.includes(v.verdict)).length;
  const nBad = verdicts.filter((v) => BAD.includes(v.verdict)).length;
  const nGrader = verdicts.filter((v) => v.verdict === "grader_only").length;
  const nOffpage = offpage.filter(Boolean).length;
  const nSeen = verdicts.filter((v, k) => offpage[k] && factSeen(v)).length;
  const nNone = verdicts.filter((v, k) => offpage[k] && v.verdict === "not_found").length;
  const shapeOver = matched && raw.facts != null && (!Array.isArray(raw.facts) || raw.facts.length > FACTS_MAX) ? 1 : 0;
  // A malformed source passage (not stored in grader_texts) counts as one bad shape.
  const sourceBad = matched && raw.sources != null && checkGrade({ sources: raw.sources }, null).errors.length ? 1 : 0;

  // Figures of the grade.
  const headline = matched && typeof raw.headline === "string" ? raw.headline
    : item && item.headline_at === row.graded_at ? item.headline : null;
  const gradeText = { why: row.why, headline, note_hook: pipeline === "coverage" ? row.note_hook : null,
    magnitude_usd: pipeline === "coverage" ? row.magnitude_usd : null, magnitude_pct: pipeline === "coverage" ? row.magnitude_pct : null };
  const { figures, over } = gradeFigures(gradeText);
  const cover = coverFigures(figures, facts, verdicts).covered;
  const stated = coverFigures(figures, facts).covered;
  const seenCover = coverFigures(figures, facts, verdicts.map((v) => (factSeen(v) ? v : { verdict: "error" }))).covered;
  // The auto check: each figure's value in a Worker text (expressions parsed once a text a submit).
  const auto = figures.map(() => ({ any: false, seen: false }));
  if (!off) {
    for (const t of worker) {
      let exprs = state.exprs.get(t.sha);
      if (!exprs) { exprs = textExpressions(t.body); state.exprs.set(t.sha, exprs); }
      figures.forEach((fig, k) => {
        if (auto[k].any && (auto[k].seen || t.seen !== 1)) return;
        if (exprs.some((e) => figureFound(fig, e))) { auto[k].any = true; if (t.seen === 1) auto[k].seen = true; }
      });
    }
  }
  const nFigOk = cover.filter((c) => c >= 0).length;
  const nAuto = auto.filter((a) => a.any).length;
  const nFigSeen = figures.filter((_, k) => seenCover[k] >= 0 || auto[k].seen).length;
  const magSet = pipeline === "coverage" && (Number.isFinite(row.magnitude_usd) || Number.isFinite(row.magnitude_pct)) ? 1 : 0;

  // Relations: each name searched in the Worker texts (auto party facts).
  const relations = matched && Array.isArray(raw.relations) ? raw.relations.filter((r) => isPlainObject(r) && typeof r.name === "string").slice(0, RELATIONS_MAX) : [];
  // Past the fold budget the names and the entity are not searched: "error", never "verified".
  let late = !off && Date.now() > ctx.deadline;
  const relationFacts = relations.map((r, k) => {
    if (!late && !off && Date.now() > ctx.deadline) late = true;
    const verdict = off || late ? "error" : relationVerdict(r.name, worker);
    return { n: k, origin: "relation", kind: "party", value: prefix(r.name, 80), verdict };
  });

  // Entity.
  const gradeFlags = parseList(row.flags);
  const reason = gradeFlags.find((f) => typeof f === "string" && f.startsWith("reason:")) ?? null;
  let entity = { verdict: "error", where: null };
  if (!off && !late && Date.now() > ctx.deadline) late = true;
  if (!off && !late) {
    entity = pipeline === "aux"
      ? entityCheck({ texts: asWorker, reason, aux: { entity: row.entity, entity_name: item?.entity_name ?? null, covered_ticker: row.covered_ticker }, sources: opts.sources })
      : entityCheck({ ticker: row.ticker, texts: asWorker, reason, sources: opts.sources });
  }

  // Rules.
  const rules = checkRules(matched ? raw.rules : null, { flags: gradeFlags, rung: row.rung }, { pipeline });
  const unknown = rules.ids.filter((r) => !r.known).length;
  const cited = rules.ids.filter((r) => r.origin === "cited").length;
  const scored = Number.isInteger(row.score) && norm(row.band) !== "duplicate";

  // Flags: codes only, counts after a colon.
  const count = (code, n) => { if (n > 0) flags.push(`${code}:${n}`); };
  count("figure_unquoted", figures.length - nFigOk);
  count("figure_unverified", figures.filter((_, k) => stated[k] >= 0 && cover[k] < 0).length);
  count("quote_not_found", verdicts.filter((v) => v.verdict === "not_found").length);
  count("value_mismatch", verdicts.filter((v) => v.verdict === "value_mismatch").length);
  count("quote_grader_only", nGrader);
  // A backfill checks past grades, which were never asked for facts or rule ids.
  if (!backfill && ask.facts && !facts.length && asksFacts({ score: row.score, band: row.band }, figures)) flags.push("facts_missing");
  count("bad_shape", verdicts.filter((v) => v.verdict === "bad_shape").length + shapeOver + sourceBad);
  if (entity.verdict === "absent") flags.push("entity_absent");
  if (entity.verdict === "trap_only") flags.push("trap_only");
  count("rule_unknown", unknown);
  if (!backfill && ask.rules && scored && !cited) flags.push("rules_missing");
  if (noText) flags.push("no_source_text");

  // Detail.
  const detail = {
    v: CHECK_V,
    versions: { rubric: rules.version ?? null },
    status,
    texts: texts.map((t) => ({ found_in: t.kind, trust: t.trust, sha12: typeof t.sha === "string" ? t.sha.slice(0, 12) : null, chars: t.body.length, seen: t.seen ? 1 : 0,
      ...(backfill && typeof t.tier === "string" ? { tier: t.tier } : {}) })),
    facts: [
      ...facts.map((f, k) => {
        const v = verdicts[k];
        const o = { n: k, origin: "grader", kind: isPlainObject(f) && typeof f.kind === "string" ? prefix(f.kind, 20) : null, verdict: v.verdict };
        if (isPlainObject(f)) {
          if (typeof f.value === "number" || typeof f.value === "string") o.value = typeof f.value === "string" ? prefix(f.value, 80) : f.value;
          if (typeof f.cur === "string") o.cur = prefix(f.cur, 3);
          if (typeof f.quote === "string") o.quote = prefix(f.quote, QUOTE_MAX);
          if (typeof f.src === "string") o.src = prefix(f.src, 20);
        }
        if (v.text_index != null) {
          o.found_in = texts[v.text_index]?.kind ?? null;
          o.trust = v.trust ?? null;
          o.at = [v.start, v.end];
          o.seen = v.seen ? 1 : 0;
        }
        return o;
      }),
      ...figures.flatMap((fig, k) => (auto[k].any ? [{ n: k, origin: "auto", kind: fig.kind, value: figureValue(fig), verdict: auto[k].seen ? "verified" : "verified_unseen" }] : [])),
      ...relationFacts,
    ],
    figures: figures.map((fig, k) => ({ as_written: fig.text, kind: fig.kind, value: figureValue(fig), ...(cover[k] >= 0 ? { covered_by: cover[k] } : {}), auto: auto[k].any ? 1 : 0 })),
    entity,
    rules: rules.ids,
    ask,
    ...(ctx.extra || {}),
  };
  if (over) detail.figures_over = over;
  const skipped = {};
  if (status === "over_budget") skipped.docs = 1;
  if (off || late) skipped.cap = 1;
  if (Object.keys(skipped).length) detail.skipped = skipped;

  const subject = pipeline === "aux" ? (typeof row.entity === "string" ? prefix(row.entity, 120) : null) : row.ticker ?? null;
  const cols = { score: Number.isInteger(row.score) ? row.score : null, sent_facts: sentFacts.length ? 1 : 0,
    figures: figures.length, figures_ok: nFigOk, figures_auto: nAuto, figures_seen: nFigSeen,
    facts: facts.length, facts_ok: nOk, facts_bad: nBad, facts_grader: nGrader, facts_offpage: nOffpage, facts_seen: nSeen, facts_none: nNone,
    entity: entity.verdict, mag_set: magSet, rules: rules.ids.length, rules_unknown: unknown, flags_json: flagsJson(flags), detail_json: clipDetail(detail) };
  const params = [row.universe_id, pipeline, row.id, row.item_id, subject, row.run_id ?? state.runId ?? null, CHECK_V, state.at,
    cols.score, backfill ? "none" : matched ? "matched" : "ambiguous", cols.sent_facts, servedText,
    texts.length, texts.reduce((a, t) => a + t.body.length, 0), figures.length, nFigOk, nAuto, nFigSeen,
    facts.length, nOk, nBad, nGrader, nOffpage, nSeen, nNone, entity.verdict, magSet, rules.ids.length, unknown,
    cols.flags_json, cols.detail_json];
  return { params, cols, verdicts, figures, entity: entity.verdict, cut: late,
    counts: { figures: figures.length, figures_auto: nAuto, figures_seen: nFigSeen, served_text: servedText } };
}

// --- The run ----------------------------------------------------------------------------------------
// INSERT for one grade's checks (32 columns, 31 bound parameters; mode 'shadow').
export const CHECK_SQL = `INSERT INTO grade_checks (universe_id, pipeline, grade_id, item_id, subject, run_id, v, mode, at, score, raw, sent_facts, served_text,
  texts, text_chars, figures, figures_ok, figures_auto, figures_seen, facts, facts_ok, facts_bad, facts_grader,
  facts_offpage, facts_seen, facts_none, entity, mag_set, rules, rules_unknown, flags_json, detail_json)
VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'shadow', ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22,
        ?23, ?24, ?25, ?26, ?27, ?28, ?29, ?30, ?31)
ON CONFLICT (pipeline, grade_id, v) DO NOTHING`;
export const GRADER_TEXT_SQL = `INSERT INTO grader_texts (universe_id, pipeline, grade_id, item_id, class, url, sha, chars, body, at)
VALUES (?1, ?2, ?3, ?4, 'grader', ?5, ?6, ?7, ?8, ?9) ON CONFLICT (pipeline, grade_id) DO NOTHING`;

async function writeAll(db, stmts, warn) {
  for (let k = 0; k < stmts.length; k += BATCH) {
    const part = stmts.slice(k, k + BATCH);
    try { await db.batch(part); }
    catch (e) {
      warn("write", e);
      for (const s of part) { try { await s.run(); } catch (e2) { warn("write one", e2); } }
    }
  }
}

// The checks of one submit's stored grades. resText: the submit response's body text. opts (tests): sources
// ({ sheets, covered, match }), budgetMs, loadTexts. Returns { written } (statements sent); never throws.
export async function checkSubmit(env, pipeline, reqBody, resText, opts = {}) {
  const t0 = Date.now();
  const deadline = t0 + (Number.isFinite(opts.budgetMs) ? opts.budgetMs : FOLD_BUDGET_MS);
  const out = { written: 0, grades: [] };
  const warn = warner();
  try {
    if (pipeline !== "coverage" && pipeline !== "aux") return out;
    const db = env?.DB;
    if (!db) return out;
    let body;
    try { body = JSON.parse(resText); } catch (e) { warn("response", e); return out; }
    if (!isPlainObject(body)) return out;
    const grades = Array.isArray(reqBody?.grades) ? reqBody.grades : [];
    const runId = runIdOf(pipeline, reqBody);
    const claimId = idText(reqBody?.claim_id);
    const pairs = matchRejected(grades, body.results)
      .map((p) => ({ ...p, item_id: itemIdOf(pipeline, p.entry?.item_id ?? null), ticker: typeof p.entry?.ticker === "string" ? p.entry.ticker : null }))
      .filter((p) => p.item_id != null && (pipeline === "aux" || p.ticker));
    if (!pairs.length) return out;
    if (pipeline === "aux" && !runId) return out;
    const ids = [...new Set(pairs.map((p) => p.item_id))];

    // G: the stored grades (coverage: the latest of item, ticker and run).
    let rows;
    try { rows = await readChunks(db, ids, (n) => gradesSql(pipeline, n), [runId]); }
    catch (e) { warn("grades", e); return out; }
    const byKey = new Map();
    for (const r of rows) {
      const key = pipeline === "aux" ? `${r.item_id}` : `${r.item_id}|${r.ticker}`;
      if (!byKey.has(key) || byKey.get(key).id < r.id) byKey.set(key, r);
    }
    // I: current item text and headline (a failure leaves them out, the checks still run).
    const items = new Map();
    try { for (const r of await readChunks(db, ids, (n) => itemsSql(pipeline, n))) items.set(r.id, r); }
    catch (e) { warn("items", e); }

    const work = [];
    const seenGrade = new Set();
    for (const p of pairs) {
      const row = byKey.get(pipeline === "aux" ? `${p.item_id}` : `${p.item_id}|${p.ticker}`);
      if (!row || seenGrade.has(row.id)) continue;
      seenGrade.add(row.id);
      work.push({ row, raw: p.raw ?? null, item: items.get(row.item_id) ?? null });
    }

    // Texts, by the served stamp, grouped by the grades' universe.
    const load = typeof opts.loadTexts === "function" ? opts.loadTexts : loadTrustSets;
    const sets = new Map();
    const byUniverse = new Map();
    for (const w of work) {
      if (!byUniverse.has(w.row.universe_id)) byUniverse.set(w.row.universe_id, []);
      byUniverse.get(w.row.universe_id).push(w);
    }
    const loadSets = (dbx, universe, ws) => load(dbx, { pipeline, universe, grades: ws.map((w) => ({ grade_id: w.row.id, item_id: w.row.item_id,
      graded_at: w.row.graded_at, claim_id: claimId, run_id: runId })), maxChars: MAX_CHARS });
    for (const [universe, ws] of byUniverse) {
      try {
        const m = await loadSets(db, universe, ws);
        for (const w of ws) sets.set(w.row.id, m?.get(w.row.id) ?? { status: "unavailable", texts: [] });
      } catch (e) {
        warn("texts", e);
        for (const w of ws) sets.set(w.row.id, { status: "unavailable", texts: [] });
      }
      // Past the text budget the loader answers over_budget with no text at all. Those grades are loaded again
      // with no document body read, so their served title and excerpt are still searched; documents stay skipped.
      const past = ws.filter((w) => sets.get(w.row.id)?.status === "over_budget");
      if (!past.length) continue;
      try {
        const m = await loadSets(withoutDocBodies(db), universe, past);
        for (const w of past) {
          const again = m?.get(w.row.id);
          if (again && Array.isArray(again.texts)) sets.set(w.row.id, { status: "over_budget", texts: again.texts.filter((t) => t?.kind !== "doc") });
        }
      } catch (e) {
        warn("texts", e);
      }
    }

    const state = { at: nowIso(), runId, overBudget: false, exprs: new Map() };
    const foldCache = new Map();
    const ctx = { pipeline, env, opts, state, deadline };
    const stmts = [];
    const sheets = opts.sources?.sheets ?? COMPANIES;
    for (const w of work) {
      try {
        const set = sets.get(w.row.id) || { status: "unavailable", texts: [] };
        const { loaded, now, rule } = await extraTexts(pipeline, w.row, w.item, set, sheets);
        const item = w.item;
        const src = w.raw ? graderSource(w.raw) : null;
        const grader = [];
        if (src) {
          const sha = await sha256Hex(src.body);
          grader.push({ trust: "grader", kind: "grader", sha, body: src.body, segments: wholeSegment(src.body), seen: 0 });
          stmts.push(db.prepare(GRADER_TEXT_SQL).bind(w.row.universe_id, pipeline, w.row.id, w.row.item_id, src.url, sha, src.body.length, src.body, state.at));
        }
        // Trust order: worker (loaded, then current), rule, computed; the grader's own text last.
        const texts = [...loaded.filter((t) => t.trust === "worker"), ...now, ...rule, ...loaded.filter((t) => t.trust !== "worker"), ...grader];
        // Past the budget (or when folding fails) the facts get "error" and no text is searched again.
        let folded = false;
        if (!state.overBudget) {
          try { folded = await prepareAll(texts, foldCache, deadline); } catch (e) { warn("fold", e); }
          if (!folded && Date.now() > deadline) state.overBudget = true;
        }
        const r = checkOne(ctx, { row: w.row, raw: w.raw, item, texts, status: set.status ?? "unavailable", off: !folded });
        stmts.push(db.prepare(CHECK_SQL).bind(...r.params));
        out.grades.push({ grade_id: w.row.id, verdicts: r.verdicts.map((v) => v.verdict), entity: r.entity });
      } catch (e) {
        warn("check", e);
      }
    }
    await writeAll(db, stmts, warn);
    out.written = stmts.length;
    return out;
  } catch (e) {
    warn("run", e);
    return out;
  }
}

// --- Replay checks ----------------------------------------------------------------------------------
// The same checks on the grades of a golden replay that runs as a grounding arm (control arms included), one
// replay_checks row per accepted grade. Called after the replay submit has answered, by the replay after-hook,
// with the replay id it found by claim id (never "the armed replay": after the last submit there may be none),
// the replay's universe, the arm, the request body, a copy of the response and the replay text loader.
// Every stored text comes from loadTexts (trust "golden": the golden title and excerpt, the usable golden
// document and the replay windows); no golden_items row and no items row is read here (a golden id is not an
// item id). Checked against the bundled live rubric (detail.rubric "live"): its base_ lines (trust "rule") and
// rule ids. The grader's own passage is searched as in the live checks but not stored. The grader ask is the
// arm's components, never the live switches. With no arm it prepares no statement.
// Returns { written, grades }; never throws.
export const REPLAY_FOLD_BUDGET_MS = 3_000; // inside the after-hook's 5,000 ms timer, leaving room for the writes
export const REPLAY_STORED_SQL = "SELECT pass, score, band, rung, why, flags, graded_at FROM replay_grades WHERE replay_id = ?1 AND golden_id = ?2 AND ticker = ?3 ORDER BY pass DESC LIMIT 1";
// INSERT for one replay grade's checks (26 columns, 26 bound parameters).
export const REPLAY_CHECK_SQL = `INSERT INTO replay_checks (universe_id, replay_id, golden_id, ticker, pass, v, at, score, sent_facts,
  figures, figures_ok, figures_auto, figures_seen, facts, facts_ok, facts_bad, facts_grader,
  facts_offpage, facts_seen, facts_none, entity, mag_set, rules, rules_unknown, flags_json, detail_json)
VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25, ?26)
ON CONFLICT (replay_id, golden_id, ticker, pass, v) DO NOTHING`;

// The arm's grader ask: facts and rules 0|1 from its components, check "hold" / "note" / null.
function armAsk(arm) {
  const c = Array.isArray(arm?.components) ? arm.components : [];
  return { facts: c.includes("facts") ? 1 : 0, rules: c.includes("rules") ? 1 : 0, check: c.includes("check") ? (arm.hold ? "hold" : "note") : null };
}
const finiteOrNull = (v) => (Number.isFinite(v) ? v : null);

export async function replayChecks(env, { replay_id, universe, arm, body, res, loadTexts } = {}, opts = {}) {
  const t0 = Date.now();
  const deadline = t0 + (Number.isFinite(opts.budgetMs) ? opts.budgetMs : REPLAY_FOLD_BUDGET_MS);
  const out = { written: 0, grades: [] };
  const warn = warner();
  try {
    if (!isPlainObject(arm) || !env?.DB) return out;
    if (typeof replay_id !== "string" || !replay_id || replay_id.length > 200) return out;
    if (typeof universe !== "string" || !universe || !isPlainObject(body) || !res) return out;
    if (Number.isInteger(res.status) && res.status !== 200) return out;
    const db = env.DB;
    let answer;
    try { answer = typeof res.text === "function" ? JSON.parse(await res.text()) : res; } catch (e) { warn("replay response", e); return out; }
    if (!isPlainObject(answer)) return out;

    // Pair the accepted grades with the raws; one per golden id and ticker.
    const pairs = [];
    const seenKey = new Set();
    for (const p of matchRejected(Array.isArray(body.grades) ? body.grades : [], answer.results)) {
      const golden_id = safeId(parseItemRef(p.entry?.item_id ?? null)?.id ?? NaN);
      const ticker = typeof p.entry?.ticker === "string" && p.entry.ticker ? p.entry.ticker : null;
      if (golden_id == null || !ticker || seenKey.has(`${golden_id}|${ticker}`)) continue;
      seenKey.add(`${golden_id}|${ticker}`);
      pairs.push({ golden_id, ticker, raw: p.raw ?? null });
    }
    if (!pairs.length) return out;

    // The stored rows, by the primary-key prefix (the latest pass).
    const work = [];
    for (let k = 0; k < pairs.length; k += BATCH) {
      const part = pairs.slice(k, k + BATCH);
      let got;
      try { got = await db.batch(part.map((p) => db.prepare(REPLAY_STORED_SQL).bind(replay_id, p.golden_id, p.ticker))); }
      catch (e) { warn("replay grades", e); return out; }
      part.forEach((p, n) => { const row = got?.[n]?.results?.[0]; if (row && Number.isInteger(row.pass)) work.push({ ...p, stored: row }); });
    }
    if (!work.length) return out;

    // Texts: every one from the injected loader, keyed by golden id, ticker and pass.
    const claimId = idText(body.claim_id);
    const sets = new Map();
    const keyOf = (w) => `${w.golden_id}|${w.ticker}|${w.stored.pass}`;
    for (let k = 0; k < work.length; k += GRADES_MAX) {
      const part = work.slice(k, k + GRADES_MAX);
      try {
        if (typeof loadTexts !== "function") throw new TypeError("no loader");
        const m = await loadTexts(db, { replay_id, universe, docs_max_id: arm.docs_max_id,
          grades: part.map((w) => ({ key: keyOf(w), golden_id: w.golden_id, graded_at: w.stored.graded_at, claim_id: claimId })), maxChars: MAX_CHARS });
        for (const w of part) sets.set(keyOf(w), (m instanceof Map ? m.get(keyOf(w)) : null) ?? { status: "none", texts: [] });
      } catch (e) {
        warn("replay texts", e);
        for (const w of part) sets.set(keyOf(w), { status: "unavailable", texts: [] });
      }
    }

    const state = { at: nowIso(), runId: null, overBudget: false, exprs: new Map() };
    const ctx = { pipeline: "coverage", env, opts, state, deadline, own: "golden", ask: armAsk(arm), extra: { rubric: "live" } };
    const foldCache = new Map();
    const sheets = opts.sources?.sheets ?? COMPANIES;
    const stmts = [];
    for (const w of work) {
      try {
        const set = sets.get(keyOf(w)) || { status: "none", texts: [] };
        // replay_grades stores no note_hook or magnitude: they come from the matched raw (none when ambiguous).
        const raw = w.raw;
        const row = { id: null, universe_id: universe, item_id: w.golden_id, ticker: w.ticker, run_id: null, score: w.stored.score, band: w.stored.band,
          rung: w.stored.rung ?? null, why: w.stored.why, flags: w.stored.flags, graded_at: w.stored.graded_at,
          note_hook: raw && typeof raw.note_hook === "string" ? raw.note_hook : null,
          magnitude_usd: raw ? finiteOrNull(raw.magnitude_usd) : null, magnitude_pct: raw ? finiteOrNull(raw.magnitude_pct) : null };
        const loaded = (Array.isArray(set.texts) ? set.texts : []).filter((t) => t && typeof t.body === "string");
        const { rule } = await extraTexts("coverage", row, null, { texts: [] }, sheets);
        // The grader's own passage is searched only to tell grader_only apart; a replay grade has no grade id, so it is not stored.
        const src = raw ? graderSource(raw) : null;
        const grader = src ? [{ trust: "grader", kind: "grader", sha: await sha256Hex(src.body), body: src.body, segments: wholeSegment(src.body), seen: 0 }] : [];
        const texts = [...loaded.filter((t) => t.trust === "golden"), ...rule, ...loaded.filter((t) => t.trust !== "golden" && t.trust !== "grader"), ...grader];
        let folded = false;
        if (!state.overBudget) {
          try { folded = await prepareAll(texts, foldCache, deadline); } catch (e) { warn("replay fold", e); }
          if (!folded && Date.now() > deadline) state.overBudget = true;
        }
        const r = checkOne(ctx, { row, raw, item: null, texts, status: set.status ?? "none", off: !folded });
        const c = r.cols;
        stmts.push(db.prepare(REPLAY_CHECK_SQL).bind(universe, replay_id, w.golden_id, w.ticker, w.stored.pass, CHECK_V, state.at, c.score, c.sent_facts,
          c.figures, c.figures_ok, c.figures_auto, c.figures_seen, c.facts, c.facts_ok, c.facts_bad, c.facts_grader,
          c.facts_offpage, c.facts_seen, c.facts_none, c.entity, c.mag_set, c.rules, c.rules_unknown, c.flags_json, c.detail_json));
        out.grades.push({ golden_id: w.golden_id, ticker: w.ticker, pass: w.stored.pass, verdicts: r.verdicts.map((v) => v.verdict), entity: r.entity });
      } catch (e) {
        warn("replay check", e);
      }
    }
    await writeAll(db, stmts, warn);
    out.written = stmts.length;
    return out;
  } catch (e) {
    warn("replay run", e);
    return out;
  }
}

// --- Admin backfill ---------------------------------------------------------------------------------
// POST /v1/admin/grade-checks { action: "backfill", pipeline: "coverage"|"aux", from_id, limit, dry_run }: the auto
// checks (figures by value, entity, implied rule ids) over past grades with id > from_id, in id order, written
// with mode 'backfill', raw 'none' and sent_facts 0. Texts come through the grade's stamp (grade_stamps, probable
// stamps included, each text with its tier in detail.texts). Dry unless dry_run is false; a rerun writes nothing
// new (ON CONFLICT DO NOTHING). 409 while GRADE_CHECKS is off. Returns { status, body }; the caller audits a real
// run. A grade whose texts would pass the call's text or time budget, or could not be read, is left for the next
// call (last_id stops before it), unless it is the first of the call, which is counted and gets no row then. The
// same holds for a grade whose checks themselves run past the time budget: it gets no row (an entity or relation
// left unsearched would stay "error" for good), and verdicts.left_late counts it when the call stops before it. A grade
// stored less than BACKFILL_SETTLE_MS ago may still have its shadow check pending (and a row is never rewritten),
// so the call stops before it, first or not.
export const BACKFILL_LIMIT_MAX = 200;
export const BACKFILL_LIMIT_DEFAULT = 50;
export const BACKFILL_BAD = "action must be backfill; pipeline coverage or aux; from_id an integer >= 0; limit an integer 1-200; dry_run a boolean";
export const BACKFILL_SQL = CHECK_SQL.replace("'shadow'", "'backfill'");
// Past grades in id order, by the primary key. ?1 from_id, ?2 limit.
export const PAST_SQL = {
  coverage: "SELECT id, universe_id, item_id, ticker, run_id, score, band, rung, why, note_hook, magnitude_usd, magnitude_pct, flags, graded_at FROM grades WHERE id > ?1 ORDER BY id LIMIT ?2",
  aux: "SELECT id, universe_id, item_id, entity, covered_ticker, run_id, score, band, why, flags, graded_at FROM aux_grades WHERE id > ?1 ORDER BY id LIMIT ?2",
};
const GROUP_MAX = 120; // loadTrustSets serves at most 120 grades a call
export const BACKFILL_SETTLE_MS = CHECK_TIMEOUT_MS + 40_000; // past the shadow check's own timer, with a margin

export function backfillArgs(body) {
  const b = isPlainObject(body) ? body : {};
  const fromId = b.from_id === undefined ? 0 : b.from_id;
  const limit = b.limit === undefined ? BACKFILL_LIMIT_DEFAULT : b.limit;
  const dryRun = b.dry_run === undefined ? true : b.dry_run;
  if (b.action !== "backfill" || (b.pipeline !== "coverage" && b.pipeline !== "aux")
    || !Number.isSafeInteger(fromId) || fromId < 0
    || !Number.isInteger(limit) || limit < 1 || limit > BACKFILL_LIMIT_MAX
    || typeof dryRun !== "boolean") return null;
  return { pipeline: b.pipeline, fromId, limit, dryRun };
}

const bump = (o, k) => { o[k] = (o[k] || 0) + 1; };

export async function gradeChecksAdmin(env, body, opts = {}) {
  if (!checksOn(env)) return { status: 409, body: { error: "GRADE_CHECKS is off" } };
  const args = backfillArgs(body);
  if (!args) return { status: 400, body: { error: BACKFILL_BAD } };
  const { pipeline, fromId, limit, dryRun } = args;
  const db = env?.DB;
  const warn = warner();
  let rows;
  try { rows = (await db.prepare(PAST_SQL[pipeline]).bind(fromId, limit).all())?.results || []; }
  catch (e) { warn("backfill grades", e); return { status: 503, body: { error: "grade checks unavailable" } }; }

  const settled = Date.now() - BACKFILL_SETTLE_MS;
  const deadline = Date.now() + (Number.isFinite(opts.budgetMs) ? opts.budgetMs : FOLD_BUDGET_MS);
  const verdicts = { figures: 0, figures_auto: 0, figures_seen: 0, no_source_text: 0, not_checked: 0, left_late: 0, entity: {}, texts: {} };
  const out = { action: "backfill", dry_run: dryRun, pipeline, scanned: 0, written: 0, last_id: fromId, verdicts };
  const items = new Map();
  try { for (const r of await readChunks(db, [...new Set(rows.map((r) => r.item_id))], (n) => itemsSql(pipeline, n))) items.set(r.id, r); }
  catch (e) { warn("backfill items", e); }

  // Groups of consecutive grades of one universe, at most GROUP_MAX each, so id order is kept.
  const groups = [];
  for (const r of rows) {
    const g = groups.at(-1);
    if (g && g.universe === r.universe_id && g.rows.length < GROUP_MAX) g.rows.push(r);
    else groups.push({ universe: r.universe_id, rows: [r] });
  }
  const load = typeof opts.loadTexts === "function" ? opts.loadTexts : loadTrustSets;
  const sheets = opts.sources?.sheets ?? COMPANIES;
  const state = { at: nowIso(), runId: null, overBudget: false, exprs: new Map() };
  const ctx = { pipeline, env, opts, state, deadline, backfill: true };
  const foldCache = new Map();
  const stmts = [];
  let stop = false;
  for (const group of groups) {
    if (stop) break;
    let sets;
    try {
      sets = await load(db, { pipeline, universe: group.universe, grades: group.rows.map((r) => ({ grade_id: r.id, item_id: r.item_id,
        graded_at: r.graded_at, claim_id: null, run_id: null })), maxChars: MAX_CHARS });
    } catch (e) { warn("backfill texts", e); sets = null; }
    for (const row of group.rows) {
      // Stored too recently: its shadow check may still be writing. Left for a later call.
      if (Date.parse(row.graded_at) > settled) { stop = true; break; }
      const first = out.scanned === 0;
      const set = sets?.get(row.id) ?? { status: "unavailable", texts: [] };
      // Past the loader's text budget, or texts not read: left for the next call.
      if ((set.status === "over_budget" || set.status === "unavailable") && !first) { stop = true; break; }
      try {
        const item = items.get(row.item_id) ?? null;
        const { loaded, now, rule } = await extraTexts(pipeline, row, item, set, sheets);
        const texts = [...loaded.filter((t) => t.trust === "worker"), ...now, ...rule, ...loaded.filter((t) => t.trust !== "worker")];
        let folded = false;
        try { folded = await prepareAll(texts, foldCache, deadline); } catch (e) { warn("backfill fold", e); }
        // Past the time budget: left for the next call.
        if (!folded && Date.now() > deadline && !first) { stop = true; break; }
        // The first grade of the call has no readable texts, or alone passes the budget: no row (a row is never
        // rewritten, so a later run over the same ids can still check it), and the call moves on.
        if (set.status === "unavailable" || !folded) {
          verdicts.not_checked++;
          bump(verdicts.texts, set.status ?? "unavailable");
          out.scanned++;
          out.last_id = row.id;
          continue;
        }
        const r = checkOne(ctx, { row, raw: null, item, texts, status: set.status, off: false });
        // The checks ran past the time budget: no row (a row is never rewritten). Left for the next call, unless it
        // is the first of the call, which is counted like a first grade past the fold budget.
        if (r.cut) {
          if (!first) { verdicts.left_late++; stop = true; break; }
          verdicts.not_checked++;
          bump(verdicts.texts, set.status ?? "unavailable");
          out.scanned++;
          out.last_id = row.id;
          continue;
        }
        if (!dryRun) stmts.push(db.prepare(BACKFILL_SQL).bind(...r.params));
        verdicts.figures += r.counts.figures;
        verdicts.figures_auto += r.counts.figures_auto;
        verdicts.figures_seen += r.counts.figures_seen;
        if (!r.counts.served_text) verdicts.no_source_text++;
        bump(verdicts.entity, r.entity);
        bump(verdicts.texts, set.status ?? "unavailable");
      } catch (e) {
        warn("backfill check", e);
      }
      out.scanned++;
      out.last_id = row.id;
    }
  }
  if (!dryRun) out.written = await writeCounted(db, stmts, warn);
  return { status: 200, body: out };
}

// Sends the statements in batches of BATCH and returns the rows inserted (a batch that fails is sent one by one).
async function writeCounted(db, stmts, warn) {
  let n = 0;
  const changes = (r) => (Number.isInteger(r?.meta?.changes) ? r.meta.changes : 0);
  for (let k = 0; k < stmts.length; k += BATCH) {
    const part = stmts.slice(k, k + BATCH);
    try { for (const r of (await db.batch(part)) || []) n += changes(r); }
    catch (e) {
      warn("backfill write", e);
      for (const s of part) { try { n += changes(await s.run()); } catch (e2) { warn("backfill write one", e2); } }
    }
  }
  return n;
}
