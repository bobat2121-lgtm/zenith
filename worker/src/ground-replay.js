// The grounding replay: what a replay claim shows when its armed replay is a grounding arm, what is recorded after
// each replay claim and submit, and the admin report of one replay. GROUND_REPLAY unset, off or unknown: no
// statement and no byte change anywhere here.
//   claim    groundReplayClaim(env, out, ctx): for a non-empty replay claim with GROUND_REPLAY=on, the arm of its
//            replay (variantOf, one primary-key read); none = `out` untouched. With an arm, on a copy of the
//            answer: the golden cut line (goldenCut), then the owner raises (raiseReplay), then the banner from
//            the arm (armBanner) as the last key; a control arm gets no key. After the response, one
//            replay_ground_items row per claimed item (parts served, each listed cut, more or raises ok or unavailable,
//            cut status and document, raise ids). Bounded, fail-open, never throws: a failure serves `out`.
//   submit   groundReplayAfter(env, ctx, body, res): after a replay grades answer with status 200 and a claim id,
//            inside one ctx.waitUntil race: the replay id and universe by claim id (replay_queue, never the
//            armed replay, which may have finished), the arm, then the envelope row (recordEnvelope) and the
//            checks of the accepted grades (replayChecks with the replay text loader). The answer is unchanged.
//   report   GET /v1/admin/replay-ground?replay_id= (admin only): the arm, the verdict's numbers and labels, and
//            counts from replay_checks, ground_submits, replay_ground_items and more_reads of that replay;
//            pass-1 deltas against the arm's reference split by usable golden document and its origin. Counts,
//            codes and pair labels only, never a text.
// A caught error is logged as a fixed tag and the error's name only.
import { json, nowIso } from "./lib.js";
import { serverOn, variantOf, armBanner, COMPONENTS } from "./ground-switch.js";
import { goldenCut } from "./golden-docs.js";
import { raiseReplay } from "./raise-examples.js";
import { recordEnvelope, replayChecks, CHECK_V } from "./grade-checks.js";
import { loadTrustSetsReplay } from "./trust-texts.js";

export const CLAIM_TIMER_MS = 1_000;  // the arm read on the claim path
export const AFTER_TIMER_MS = 5_000;  // each post-response hook
export const LIST_MAX = 64;           // labels and values in one report list
const CUT_STATUS = ["ok", "doc_only", "none", "unavailable"];
const RAISE_IDS_MAX = 200;            // replay_ground_items.raise_ids
const ID_RE = /^[A-Za-z0-9_-]{1,80}$/;
const GUIDE_RE = /^[0-9a-f]{12}$/;

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const claimIdOf = (v) => (typeof v === "string" && v.length >= 1 && v.length <= 80 ? v : null);
const safeInt = (v) => (Number.isSafeInteger(v) ? v : null);
const num = (v) => (Number.isFinite(Number(v)) && v !== null ? Number(v) : 0);
const parse = (s) => { try { return JSON.parse(s); } catch { return null; } };
const warn = (tag, e) => { try { console.warn("grounding replay unavailable", tag, e?.name || "Error"); } catch { /* never throws */ } };

// The value of `promise`, or null when the timer wins or it rejects. Never rejects.
async function raced(promise, ms, tag) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((ok) => { timer = setTimeout(() => ok(null), ms); })]);
  } catch (e) {
    warn(tag, e);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// --- The claim -------------------------------------------------------------------------------------
// One row per claimed queue row of this item; universe and pass come from the queue and replay rows.
// ?1 replay id, ?2 golden id, ?3 claim id, ?4 at, ?5 parts, ?6 statuses, ?7 cut status, ?8 cut document, ?9 raise ids.
export const ITEM_SQL = `INSERT INTO replay_ground_items (universe_id, replay_id, claim_id, golden_id, pass, at, parts_json, status_json, cut_status, cut_doc, raise_ids)
SELECT r.universe_id, q.replay_id, q.claim_id, q.golden_id, q.pass, ?4, ?5, ?6, ?7, ?8, ?9
  FROM replay_queue q JOIN replays r ON r.id = q.replay_id WHERE q.replay_id = ?1 AND q.golden_id = ?2 AND q.claim_id = ?3`;

function raiseIds(item) {
  const ids = Array.isArray(item?.owner_raises?.ids) ? item.owner_raises.ids.filter((x) => Number.isSafeInteger(x)) : [];
  while (ids.length && JSON.stringify(ids).length > RAISE_IDS_MAX) ids.pop();
  return ids.length ? JSON.stringify(ids) : null;
}

// The bound values of each distinct claimed item: what it was served under this arm.
export function itemRecords(served, arm, banner) {
  const parts = JSON.stringify(banner && Array.isArray(banner.parts) ? banner.parts : []);
  const raisesOk = isObj(served?.owner_raises);
  const seen = new Set();
  const out = [];
  for (const it of Array.isArray(served?.items) ? served.items : []) {
    const golden = safeInt(it?.item_id);
    if (golden === null || golden < 1 || seen.has(golden)) continue;
    seen.add(golden);
    const cut = isObj(it.cut) ? it.cut : null;
    // Keyed only by the listed components that decorate the answer; "{}" when the arm lists none of them.
    const status = {};
    for (const c of arm.components) {
      if (c === "cut" || c === "more") status[c] = cut && cut.status !== "unavailable" ? "ok" : "unavailable";
      else if (c === "raises") status[c] = raisesOk ? "ok" : "unavailable";
    }
    out.push({ golden, parts, status: JSON.stringify(status), cut_status: cut && CUT_STATUS.includes(cut.status) ? cut.status : null,
      cut_doc: cut ? safeInt(cut.doc) : null, raise_ids: raiseIds(it) });
  }
  return out;
}

async function writeItems(env, served, arm, banner) {
  const claimId = claimIdOf(served.claim_id);
  if (!claimId || typeof served.replay_id !== "string") return;
  const rows = itemRecords(served, arm, banner);
  if (!rows.length) return;
  const db = env.DB;
  const at = nowIso();
  await db.batch(rows.map((r) => db.prepare(ITEM_SQL).bind(served.replay_id, r.golden, claimId, at, r.parts, r.status, r.cut_status, r.cut_doc, r.raise_ids)));
}

// The replay claim answer, decorated for a grounding arm. Returns `out` itself unless GROUND_REPLAY=on, the claim
// has items and its replay is a grounding arm. Never throws.
export async function groundReplayClaim(env, out, ctx, { ms = CLAIM_TIMER_MS } = {}) {
  try {
    if (!serverOn(env, "GROUND_REPLAY")) return out;
    if (!isObj(out) || !Array.isArray(out.items) || !out.items.length || !env?.DB) return out;
    const arm = await raced(variantOf(env.DB, out.replay_id, env), ms, "arm");
    if (!arm) return out;
    const copy = { ...out, items: out.items.map((it) => (isObj(it) ? { ...it } : it)) };
    await goldenCut(env, copy, arm);
    await raiseReplay(env, copy, arm);
    const banner = armBanner(arm, copy);
    const served = banner ? { ...copy, grounding: banner } : copy;
    try {
      if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(raced(writeItems(env, served, arm, banner), AFTER_TIMER_MS, "items"));
    } catch (e) {
      warn("items", e);
    }
    return served;
  } catch (e) {
    warn("claim", e);
    return out;
  }
}

// --- The submit ------------------------------------------------------------------------------------
// The replay of a claim and its universe: claim ids are UUIDs, unique across replays. replay_queue by its claim_id
// index (replay_queue_claim, migration 0056; a scan before it); replays by primary key.
export const LOOKUP_SQL = "SELECT q.replay_id, r.universe_id FROM replay_queue q JOIN replays r ON r.id = q.replay_id WHERE q.claim_id = ?1 LIMIT 1";

// After a replay grades answer. Returns nothing; never throws. `deps` replaces the envelope and check writers (tests).
export function groundReplayAfter(env, ctx, body, res, { ms = AFTER_TIMER_MS, deps = {} } = {}) {
  try {
    if (!serverOn(env, "GROUND_REPLAY")) return;
    if (!res || res.status !== 200 || !env?.DB || !ctx || typeof ctx.waitUntil !== "function") return;
    const claimId = claimIdOf(body?.claim_id);
    if (!claimId) return;
    const copy = res.clone();
    const envelope = deps.recordEnvelope || recordEnvelope;
    const checks = deps.replayChecks || replayChecks;
    ctx.waitUntil(raced((async () => {
      const db = env.DB;
      const row = await db.prepare(LOOKUP_SQL).bind(claimId).first();
      if (!row || typeof row.replay_id !== "string" || typeof row.universe_id !== "string") return;
      const replay_id = row.replay_id, universe = row.universe_id;
      const arm = await variantOf(db, replay_id, env);
      if (!arm) return;
      await envelope(env, "replay", body, { replay_id, universe });
      await checks(env, { replay_id, universe, arm, body, res: copy, loadTexts: loadTrustSetsReplay });
    })(), ms, "after"));
  } catch (e) {
    warn("after", e);
  }
}

// --- The report ------------------------------------------------------------------------------------
export const REPORT_SQL = Object.freeze({
  replay: "SELECT id, kind, scope, status, rubric_version, iteration, reference_id, armed_at, finished_at, n_items, n_graded, summary, universe_id FROM replays WHERE id = ?1",
  arm: "SELECT components, hold, control, reference_id, series_of, as_of, docs_max_id, sigma, docs, armed_at, summary_json FROM replay_ground_arms WHERE replay_id = ?1",
  checks: `SELECT COUNT(*) AS grades, SUM(sent_facts) AS sent_facts, SUM(facts) AS facts, SUM(facts_ok) AS facts_ok, SUM(facts_bad) AS facts_bad,
  SUM(facts_grader) AS facts_grader, SUM(facts_offpage) AS facts_offpage, SUM(facts_seen) AS facts_seen, SUM(facts_none) AS facts_none,
  SUM(figures) AS figures, SUM(figures_ok) AS figures_ok, SUM(figures_auto) AS figures_auto, SUM(figures_seen) AS figures_seen, SUM(mag_set) AS mag_set,
  SUM(CASE WHEN rules > 0 THEN 1 ELSE 0 END) AS rules_grades, SUM(rules) AS rules, SUM(rules_unknown) AS rules_unknown,
  SUM(CASE WHEN json_array_length(flags_json) > 0 THEN 1 ELSE 0 END) AS flagged
  FROM replay_checks WHERE replay_id = ?1 AND v = ?2`,
  entity: "SELECT entity, COUNT(*) AS n FROM replay_checks WHERE replay_id = ?1 AND v = ?2 GROUP BY entity",
  flags: "SELECT j.value AS flag, COUNT(*) AS n FROM replay_checks c, json_each(c.flags_json) j WHERE c.replay_id = ?1 AND c.v = ?2 GROUP BY j.value LIMIT 200",
  submits: `SELECT COUNT(*) AS submits, COUNT(DISTINCT claim_id) AS claims, SUM(sent) AS sent, SUM(held) AS held, SUM(released) AS released, SUM(noted) AS noted
  FROM ground_submits WHERE at >= ?2 AND replay_id = ?1`,
  guides: "SELECT DISTINCT guide FROM ground_submits WHERE at >= ?2 AND replay_id = ?1 AND guide IS NOT NULL ORDER BY guide LIMIT 64",
  // Banner-served claims: parts listed, or ?2 = 1 when the arm serves a banner with no parts (check or frame).
  items: `SELECT COUNT(*) AS items, COUNT(DISTINCT claim_id) AS claims,
  COUNT(DISTINCT CASE WHEN json_array_length(parts_json) > 0 OR ?2 = 1 THEN claim_id END) AS banner_claims,
  COUNT(DISTINCT CASE WHEN EXISTS (SELECT 1 FROM json_each(status_json) s WHERE s.value = 'unavailable') THEN golden_id END) AS unavailable_items,
  SUM(CASE WHEN raise_ids IS NOT NULL THEN 1 ELSE 0 END) AS raise_items
  FROM replay_ground_items WHERE replay_id = ?1`,
  cuts: "SELECT cut_status, COUNT(*) AS n FROM replay_ground_items WHERE replay_id = ?1 GROUP BY cut_status",
  raises: "SELECT COUNT(DISTINCT j.value) AS n FROM replay_ground_items i, json_each(i.raise_ids) j WHERE i.replay_id = ?1 AND i.raise_ids IS NOT NULL",
  // Banner-served claims whose graded rows have no envelope row (?3 = 1 when the arm serves a banner with no parts).
  no_envelope: `SELECT COUNT(DISTINCT q.claim_id) AS n FROM replay_queue q WHERE q.replay_id = ?1 AND q.state = 'graded' AND q.claim_id IS NOT NULL
  AND EXISTS (SELECT 1 FROM replay_ground_items i WHERE i.replay_id = q.replay_id AND i.golden_id = q.golden_id AND i.claim_id = q.claim_id
              AND (json_array_length(i.parts_json) > 0 OR ?3 = 1))
  AND NOT EXISTS (SELECT 1 FROM ground_submits s WHERE s.at >= ?2 AND s.replay_id = q.replay_id AND s.claim_id = q.claim_id)`,
  more: `SELECT mode, outcome, COUNT(*) AS n, SUM(chars) AS chars FROM more_reads WHERE at >= ?2 AND pipeline = 'replay' AND replay_id = ?1
  GROUP BY mode, outcome`,
  more_items: `SELECT DISTINCT item_id FROM more_reads WHERE at >= ?2 AND pipeline = 'replay' AND replay_id = ?1 AND mode = 'window' AND outcome = 'served'
  LIMIT 200`,
  pass1: "SELECT golden_id, ticker, score FROM replay_grades WHERE replay_id = ?1 AND pass = 1",
  // The replay's own copy of each item (replay_items, step 3); golden_items for an id the copy lacks (golden_pre: before 0056).
  golden: `SELECT golden_id AS id, code, ticker, excerpt FROM replay_items WHERE replay_id = ?2 AND golden_id IN (SELECT value FROM json_each(?1))
  UNION ALL SELECT id, code, ticker, excerpt FROM golden_items WHERE id IN (SELECT value FROM json_each(?1))
    AND NOT EXISTS (SELECT 1 FROM replay_items c WHERE c.replay_id = ?2 AND c.golden_id = golden_items.id)`,
  golden_pre: "SELECT id, code, ticker, excerpt FROM golden_items WHERE id IN (SELECT value FROM json_each(?1))",
  docs: `SELECT id, golden_id, origin, excerpt_sha FROM golden_docs WHERE golden_id IN (SELECT value FROM json_each(?1)) AND universe_id = ?2
  AND rebuilt = 1 AND id <= ?3 ORDER BY id DESC LIMIT 200`,
});

async function sha256(text) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
const labelsOf = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === "string").slice(0, LIST_MAX) : []);
const round1 = (x) => Math.round(x * 10) / 10;
function stats(deltas) {
  if (!deltas.length) return { n: 0, mean: null, median: null, down: 0, up: 0 };
  const s = [...deltas].sort((a, b) => a - b);
  const m = s.length >> 1;
  return { n: s.length, mean: round1(s.reduce((a, b) => a + b, 0) / s.length), median: round1(s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2),
    down: s.filter((d) => d < 0).length, up: s.filter((d) => d > 0).length };
}

// The verdict's numbers, codes and labels (replays.summary).
function judgeOf(summaryText) {
  const s = parse(summaryText);
  if (!isObj(s)) return null;
  const reasons = labelsOf(s.reasons);
  const ro = isObj(s.report_only) ? s.report_only : null;
  const reportOnly = ro ? Object.fromEntries(Object.entries(ro).filter(([k]) => ID_RE.test(k))
    .map(([k, v]) => [k, typeof v === "string" ? v : labelsOf(v)])) : null;
  const deltas = (v) => (Array.isArray(v) ? v.map((x) => Number(x?.delta)).filter(Number.isFinite) : []);
  const la = isObj(s.live_agreement) ? s.live_agreement : {};
  const live = deltas(la.live), confirm = deltas(la.confirm);
  const mean = (a) => (a.length ? round1(a.reduce((x, y) => x + y, 0) / a.length) : null);
  return { verdict: typeof s.verdict === "string" ? s.verdict : null, reasons, review: labelsOf(s.review), report_only: reportOnly,
    r3b: reasons.filter((r) => r.startsWith("R3b")).concat(typeof ro?.R3b === "string" ? [ro.R3b] : []),
    r7: { live: live.length, live_mean: mean(live), confirm: confirm.length, confirm_mean: mean(confirm), warn: typeof s.warn === "string" ? s.warn : null },
    misses: labelsOf(s.misses), regressions: labelsOf(s.regressions) };
}

function armOf(row) {
  if (!row) return null;
  const components = parse(row.components);
  const summary = parse(row.summary_json);
  return { components: Array.isArray(components) ? components.filter((c) => COMPONENTS.includes(c)) : [], hold: row.hold === 1, control: row.control === 1,
    reference_id: typeof row.reference_id === "string" ? row.reference_id : null, series_of: typeof row.series_of === "string" ? row.series_of : null,
    as_of: row.as_of, docs_max_id: safeInt(row.docs_max_id), sigma: Number.isFinite(row.sigma) ? row.sigma : null, docs: safeInt(row.docs),
    armed_at: row.armed_at, summary: isObj(summary) ? summary : null };
}

// Pass-1 deltas (variant minus reference) split by usable golden document and its origin, and the pairs read
// with `more` whose variant score is lower.
async function deltasOf(db, replay, arm, moreIds) {
  if (!arm?.reference_id || arm.docs_max_id === null) return null;
  const [mine, ref] = await Promise.all([db.prepare(REPORT_SQL.pass1).bind(replay.id).all(), db.prepare(REPORT_SQL.pass1).bind(arm.reference_id).all()]);
  const refScore = new Map((ref?.results || []).filter((r) => Number.isInteger(r.score)).map((r) => [`${r.golden_id}|${r.ticker}`, r.score]));
  const pairs = (mine?.results || []).filter((r) => Number.isInteger(r.score) && refScore.has(`${r.golden_id}|${r.ticker}`))
    .map((r) => ({ golden_id: r.golden_id, ticker: r.ticker, delta: r.score - refScore.get(`${r.golden_id}|${r.ticker}`) }));
  const ids = [...new Set(pairs.map((p) => p.golden_id))];
  const golden = new Map(), usable = new Map();
  if (ids.length) {
    let rows;
    try { rows = (await db.prepare(REPORT_SQL.golden).bind(JSON.stringify(ids), replay.id).all())?.results || []; }
    catch (e) { if (!/no such table: replay_items/i.test(String(e?.message ?? ""))) throw e; rows = (await db.prepare(REPORT_SQL.golden_pre).bind(JSON.stringify(ids)).all())?.results || []; }
    for (const g of rows) golden.set(g.id, g);
    const shas = new Map();
    for (const [id, g] of golden) if (typeof g.excerpt === "string" && g.excerpt) shas.set(id, await sha256(g.excerpt));
    for (const d of (await db.prepare(REPORT_SQL.docs).bind(JSON.stringify(ids), replay.universe_id, arm.docs_max_id).all())?.results || []) {
      if (!usable.has(d.golden_id) && shas.get(d.golden_id) === d.excerpt_sha) usable.set(d.golden_id, d.origin);
    }
  }
  const label = (p) => { const g = golden.get(p.golden_id); const code = typeof g?.code === "string" ? g.code : String(p.golden_id); return p.ticker === g?.ticker ? code : `${code}#${p.ticker}`; };
  const pick = (f) => stats(pairs.filter(f).map((p) => p.delta));
  return {
    all: pick(() => true),
    with_doc: pick((p) => usable.has(p.golden_id)),
    without_doc: pick((p) => !usable.has(p.golden_id)),
    by_origin: { store: pick((p) => usable.get(p.golden_id) === "store"), read: pick((p) => usable.get(p.golden_id) === "read") },
    more_lower: pairs.filter((p) => p.delta < 0 && moreIds.has(p.golden_id)).map((p) => ({ label: label(p), delta: p.delta }))
      .sort((a, b) => a.delta - b.delta || (a.label < b.label ? -1 : 1)).slice(0, LIST_MAX),
  };
}

// One part of the report: its value, or null when its read fails.
async function part(tag, fn) {
  try { return await fn(); } catch (e) { warn(`report ${tag}`, e); return null; }
}

// GET /v1/admin/replay-ground?replay_id=: 400 for a missing or malformed id, 404 for an unknown replay.
export async function replayGroundRoute(env, url) {
  const id = url.searchParams.get("replay_id");
  if (typeof id !== "string" || !ID_RE.test(id)) return json({ error: "replay_id must be a replay id ([A-Za-z0-9_-], 1-80)" }, 400);
  const db = env.DB;
  const replay = await db.prepare(REPORT_SQL.replay).bind(id).first();
  if (!replay) return json({ error: "no such replay" }, 404);
  const since = String(replay.armed_at);
  const arm = await part("arm", async () => armOf(await db.prepare(REPORT_SQL.arm).bind(id).first()));
  const all = async (sql, ...args) => (await db.prepare(sql).bind(...args).all())?.results || [];
  const first = (sql, ...args) => db.prepare(sql).bind(...args).first();
  const checks = await part("checks", async () => {
    const c = await first(REPORT_SQL.checks, id, CHECK_V);
    const entity = Object.fromEntries((await all(REPORT_SQL.entity, id, CHECK_V)).map((r) => [String(r.entity), num(r.n)]));
    const flags = {};
    for (const r of await all(REPORT_SQL.flags, id, CHECK_V)) {
      const code = String(r.flag).split(":")[0];
      if (ID_RE.test(code)) flags[code] = (flags[code] || 0) + num(r.n);
    }
    const ok = num(c?.facts_ok), seen = num(c?.facts_seen), total = num(c?.facts);
    return { v: CHECK_V, grades: num(c?.grades), sent_facts: num(c?.sent_facts),
      facts: { total, verified: ok, unverified: total - ok, bad: num(c?.facts_bad), grader: num(c?.facts_grader),
        web: total - num(c?.facts_offpage), offpage: num(c?.facts_offpage), seen, none: num(c?.facts_none), unseen: ok - seen },
      figures: { total: num(c?.figures), quoted: num(c?.figures_ok), auto: num(c?.figures_auto), seen: num(c?.figures_seen), mag_set: num(c?.mag_set) },
      rules: { grades: num(c?.rules_grades), ids: num(c?.rules), unknown: num(c?.rules_unknown) }, flagged: num(c?.flagged), flags, entity };
  });
  const banner0 = arm && (arm.components.includes("check") || arm.components.includes("frame")) ? 1 : 0;
  const submits = await part("submits", async () => {
    const s = await first(REPORT_SQL.submits, id, since);
    const guides = (await all(REPORT_SQL.guides, id, since)).map((r) => r.guide).filter((g) => typeof g === "string" && GUIDE_RE.test(g));
    const missing = await first(REPORT_SQL.no_envelope, id, since, banner0);
    return { submits: num(s?.submits), claims: num(s?.claims), sent: num(s?.sent), held: num(s?.held), released: num(s?.released), noted: num(s?.noted),
      guides, no_envelope_claims: num(missing?.n) };
  });
  const items = await part("items", async () => {
    const i = await first(REPORT_SQL.items, id, banner0);
    const cuts = Object.fromEntries((await all(REPORT_SQL.cuts, id)).map((r) => [r.cut_status === null ? "unlisted" : String(r.cut_status), num(r.n)]));
    const raises = await first(REPORT_SQL.raises, id);
    return { items: num(i?.items), claims: num(i?.claims), banner_claims: num(i?.banner_claims), unavailable_items: num(i?.unavailable_items),
      cut: cuts, raise_items: num(i?.raise_items), raises_shown: num(raises?.n) };
  });
  let moreIds = new Set();
  const more = await part("more", async () => {
    const m = { windows: 0, maps: 0, refused: 0, chars: 0 };
    for (const r of await all(REPORT_SQL.more, id, since)) {
      if (r.outcome !== "served") m.refused += num(r.n);
      else if (r.mode === "window") { m.windows += num(r.n); m.chars += num(r.chars); } else m.maps += num(r.n);
    }
    moreIds = new Set((await all(REPORT_SQL.more_items, id, since)).map((r) => r.item_id));
    return m;
  });
  const deltas = await part("deltas", () => deltasOf(db, replay, arm, moreIds));
  return json({
    replay: { id: replay.id, kind: replay.kind, scope: replay.scope, status: replay.status, rubric_version: replay.rubric_version, iteration: replay.iteration,
      reference_id: replay.reference_id ?? null, armed_at: replay.armed_at, finished_at: replay.finished_at ?? null, n_items: replay.n_items, n_graded: replay.n_graded },
    arm, judge: judgeOf(replay.summary), checks, submits, items, more, deltas,
  });
}
