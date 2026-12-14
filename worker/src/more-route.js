// The more route (MORE_READS, doc-windows.js): POST /v1/more serves windows of a claimed item's stored
// document, or the document's window map, to the grader that holds the item's lease. Every window or map
// that leaves the Worker is recorded in more_reads first, by one guarded INSERT that also enforces the caps
// atomically (D1 runs each statement alone): served means recorded. A refusal is answered at once and
// recorded after the response. No route returns a document body except the window text, to a lease holder.
//
// Switch MORE_READS (trimmed, lower-cased; unset or unknown = off): on | coverage | aux. Off for the
// request's pipeline, every request answers exactly the bytes of an unknown path (404) with no statement.
// A malformed body is 400 with no statement. Everything else is HTTP 200 with a status, inside one
// MORE_TIMER race: on a timeout or an error the answer is { status: "refused", reason: "unavailable" } and
// never carries text.
//
// The replay pipeline ignores MORE_READS: it is served only to a replay claim of a grounding arm that lists
// `more` (ground-switch.js variantOf). With GROUND_REPLAY not on, the 404 bytes and no statement; a malformed
// body is 400; then, inside the race, the lease row by claim id and golden id (it names the replay and the
// pass, so the replay is found by its claim, never by the armed replay); no row, no arm or an arm without
// `more` (or a failure before the arm is known) gives the 404 bytes. Then the rules below with that row: the
// universe must match, the document is the golden item's usable stored document (golden-docs.js, id at most
// the arm's docs_max_id, the claimed excerpt's hash), there is no claim stamp (no run cap), and every row
// records the replay id and pass of the lease row.
//
// Body { pipeline, item_id, claim_id, run_id?, doc?, window? }; no window = the window map. The body's
// run_id is ignored: the run cap counts by the run id of the item's claim stamp (claim_inputs), so a caller
// cannot widen it; with no stamp only the item, claim and day caps apply. The caps are counted before the
// document is read, and again inside the INSERT. The day cap counts live pipelines and replay apart.
//
// Window text is untrusted data: it is returned as one JSON string and never logged; no key, number or
// command is read from it. A caught error is logged as a fixed tag and the error's name only.
import { json } from "./lib.js";
import { sha256Hex } from "./ledger.js";
import { ledgerUniverse } from "./grade-current.js";
import { moreOn, windowsOf, windowMap } from "./doc-windows.js";
import { serverOn, variantOf } from "./ground-switch.js";
import { REPLAY_DOC_SQL } from "./golden-docs.js";
export { moreViewOn } from "./item-record.js"; // MORE_VIEW: the one switch reader, for the more_reads tile

export const MORE_TIMER = { ms: 5_000 };
export const REFUSAL_TIMER = { ms: 5_000 };
// Caps a window or a map is served under: per item of a claim, per claim, per run (all pipelines) and per
// UTC day for the universe (live pipelines and replay counted apart).
export const CAPS = {
  window: { item: 3, claim: { coverage: 10, aux: 6, replay: 6 }, run: 30, day: 60 },
  map: { item: 2, claim: { coverage: 10, aux: 6, replay: 6 }, run: 30, day: 60 },
};
export const REFUSALS_MAX = 20; // refusal rows a claim; past it refusals are answered and not recorded
// not_in_claim rows a UTC day for the universe: that claim id matched no lease, so the per-claim bound alone
// would not bound them; past it they are answered and not recorded.
export const NOT_IN_CLAIM_DAY_MAX = 100;
export const BAD_BODY = "pipeline must be coverage, aux or replay; item_id an integer; claim_id a string";
const PIPELINES = ["coverage", "aux", "replay"];
const LIVE = ["coverage", "aux"];
const KINDS = ["page", "sec", "pdf", "fedreg", "feed"];

// The lease: the item's claim, its end and state, and the served excerpt (for the map's excerpt share).
export const LEASE_SQL = {
  coverage: "SELECT universe_id, claim_id, claimed_until, state, excerpt, excerpt_status FROM items WHERE id = ?1",
  aux: "SELECT universe_id, claim_id, claimed_until, state, excerpt, excerpt_status FROM aux_items WHERE id = ?1",
};
// The replay lease: the queue row of the golden item in the claim, with its replay, pass and golden excerpt:
// the test's own copy of the item (replay_items, evaluation redesign step 3) when it has one, else golden_items
// (a test armed before 0054). REPLAY_LEASE_SQL_PRE is the read before 0054 (no replay_items table).
export const REPLAY_LEASE_SQL = `SELECT q.replay_id, q.pass, q.claimed_until, q.state,
  CASE WHEN c.golden_id IS NULL THEN g.universe_id ELSE c.universe_id END AS universe_id,
  CASE WHEN c.golden_id IS NULL THEN g.excerpt ELSE c.excerpt END AS excerpt,
  CASE WHEN c.golden_id IS NULL THEN g.excerpt_status ELSE c.excerpt_status END AS excerpt_status
  FROM replay_queue q JOIN golden_items g ON g.id = q.golden_id LEFT JOIN replay_items c ON c.replay_id = q.replay_id AND c.golden_id = q.golden_id
  WHERE q.claim_id = ?1 AND q.golden_id = ?2 LIMIT 1`;
export const REPLAY_LEASE_SQL_PRE = "SELECT q.replay_id, q.pass, q.claimed_until, q.state, g.universe_id, g.excerpt, g.excerpt_status FROM replay_queue q JOIN golden_items g ON g.id = q.golden_id WHERE q.claim_id = ?1 AND q.golden_id = ?2 LIMIT 1";
// The run id of the item's claim stamp (unique claim_inputs_claim; its partial condition is kind = 'claim').
export const STAMP_RUN_SQL = "SELECT run_id FROM claim_inputs WHERE pipeline = ?1 AND claim_id = ?2 AND item_id = ?3 AND kind = 'claim' LIMIT 1";
// The item's stored document: the one the cut line named (?4), else the newest.
export const DOC_SQL = "SELECT id, source_kind, chars, full_chars, truncated, parts_json, body FROM doc_texts WHERE pipeline = ?1 AND item_id = ?2 AND universe_id = ?3 AND (?4 IS NULL OR id = ?4) ORDER BY id DESC LIMIT 1";
// Served rows of the mode ?4: for the item in the claim, the claim, the run (none when ?5 is NULL) and the
// UTC day from ?6 for the universe ?7, a replay request counting replay rows only and a live one live rows only.
export const COUNTS_SQL = `SELECT
  (SELECT COUNT(*) FROM more_reads WHERE claim_id = ?1 AND pipeline = ?2 AND item_id = ?3 AND mode = ?4 AND outcome = 'served') AS item,
  (SELECT COUNT(*) FROM more_reads WHERE claim_id = ?1 AND pipeline = ?2 AND mode = ?4 AND outcome = 'served') AS claim,
  (SELECT COUNT(*) FROM more_reads WHERE run_id = ?5 AND mode = ?4 AND outcome = 'served') AS run,
  (SELECT COUNT(*) FROM more_reads WHERE at >= ?6 AND universe_id = ?7 AND mode = ?4 AND outcome = 'served'
     AND (pipeline = 'replay') = (?2 = 'replay')) AS day`;
// Record, then serve: one row when every cap has room, else none (21 bound parameters).
export const SERVED_SQL = `INSERT INTO more_reads (universe_id, pipeline, item_id, claim_id, run_id, via, at, mode, outcome, reason,
                        replay_id, pass, doc_id, win, start_at, end_at, chars, text_sha)
SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'served', NULL, ?18, ?19, ?9, ?10, ?11, ?12, ?13, ?14
 WHERE (SELECT COUNT(*) FROM more_reads WHERE claim_id = ?4 AND pipeline = ?2 AND item_id = ?3 AND mode = ?8 AND outcome = 'served') < ?15
   AND (SELECT COUNT(*) FROM more_reads WHERE claim_id = ?4 AND pipeline = ?2 AND mode = ?8 AND outcome = 'served') < ?16
   AND (?5 IS NULL OR (SELECT COUNT(*) FROM more_reads WHERE run_id = ?5 AND mode = ?8 AND outcome = 'served') < ?17)
   AND (SELECT COUNT(*) FROM more_reads WHERE at >= ?20 AND universe_id = ?1 AND mode = ?8 AND outcome = 'served'
          AND (pipeline = 'replay') = (?2 = 'replay')) < ?21`;
// A refusal row, only while the claim holds fewer than ?14 refusal rows and, for not_in_claim, while the
// universe holds fewer than ?16 not_in_claim rows since the UTC day start ?15.
export const REFUSED_SQL = `INSERT INTO more_reads (universe_id, pipeline, item_id, claim_id, run_id, via, at, mode, outcome, reason, replay_id, pass, doc_id, win)
SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'refused', ?9, ?10, ?11, ?12, ?13
 WHERE (SELECT COUNT(*) FROM more_reads WHERE claim_id = ?4 AND pipeline = ?2 AND outcome = 'refused') < ?14
   AND (?9 != 'not_in_claim' OR (SELECT COUNT(*) FROM more_reads WHERE at >= ?15 AND universe_id = ?1 AND outcome = 'refused'
          AND reason = 'not_in_claim') < ?16)`;

const notFound = () => json({ error: "not found" }, 404);
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const idText = (v, max) => (typeof v === "string" && v.length >= 1 && v.length <= max ? v : null);
const posInt = (v) => (Number.isSafeInteger(v) && v > 0 ? v : null);
const num = (v) => { const n = Number(v); return v !== null && v !== "" && Number.isSafeInteger(n) ? n : null; };
const absent = (v) => v === undefined || v === null;

// The request, or null when the body is malformed.
function parse(body) {
  if (!isObj(body) || !PIPELINES.includes(body.pipeline)) return null;
  const item_id = posInt(body.item_id), claim_id = idText(body.claim_id, 80);
  if (item_id == null || claim_id == null) return null;
  if (!absent(body.run_id) && (typeof body.run_id !== "string" || body.run_id.length > 80)) return null;
  if (!absent(body.doc) && posInt(body.doc) == null) return null;
  return { pipeline: body.pipeline, item_id, claim_id, doc: absent(body.doc) ? null : body.doc,
    mode: absent(body.window) ? "map" : "window", window: body.window };
}

const capsOf = (q) => {
  const c = CAPS[q.mode];
  return { item: c.item, claim: c.claim[q.pipeline], run: c.run, day: c.day };
};
// The first cap a request has reached, or null.
function capHit(n, caps, runId) {
  if (n.item >= caps.item) return "item_cap";
  if (n.claim >= caps.claim) return "claim_cap";
  if (runId != null && n.run >= caps.run) return "run_cap";
  if (n.day >= caps.day) return "day_cap";
  return null;
}
const leftOf = (n, caps, runId) => ({ item: Math.max(0, caps.item - n.item), claim: Math.max(0, caps.claim - n.claim),
  run: runId == null ? null : Math.max(0, caps.run - n.run) });
const dayStart = (iso) => `${iso.slice(0, 10)}T00:00:00.000Z`;

async function counts(db, q, runId, at, universe) {
  const r = await db.prepare(COUNTS_SQL).bind(q.claim_id, q.pipeline, q.item_id, q.mode, runId, dayStart(at), universe).first();
  return { item: num(r?.item) ?? 0, claim: num(r?.claim) ?? 0, run: num(r?.run) ?? 0, day: num(r?.day) ?? 0 };
}

// The replay pipeline before its gate: the lease row, then the grounding arm; null = the 404 bytes.
async function replayGate(env, q) {
  let row;
  try { row = await env.DB.prepare(REPLAY_LEASE_SQL).bind(q.claim_id, q.item_id).first(); }
  catch (e) {
    if (!/no such table: replay_items/i.test(String(e?.message ?? ""))) throw e;
    row = await env.DB.prepare(REPLAY_LEASE_SQL_PRE).bind(q.claim_id, q.item_id).first();
  }
  if (!row) return null;
  const arm = await variantOf(env.DB, row.replay_id, env);
  if (!arm || !arm.components.includes("more")) return null;
  return { row, arm, replay_id: row.replay_id, pass: row.pass === 1 || row.pass === 2 ? row.pass : null };
}

// The answer and, for a refusal, the row to record: { answer, refusal: { reason, run_id, doc_id, win, replay_id, pass } | null },
// or { notFound: true } for a replay request that fails its gate.
async function serve(env, q, { now, universe, via, warn, gate }) {
  const db = env.DB;
  const at = new Date(now).toISOString();
  let replay = null;
  if (q.pipeline === "replay") {
    replay = await replayGate(env, q);
    if (!replay) return { notFound: true };
    Object.assign(gate, { passed: true, replay_id: replay.replay_id, pass: replay.pass });
  }
  const refused = (reason, { run_id = null, doc_id = null, win = null, ...extra } = {}) => ({
    answer: { status: "refused", reason, pipeline: q.pipeline, item_id: q.item_id, ...extra },
    refusal: { reason, run_id, doc_id, win, replay_id: replay?.replay_id ?? null, pass: replay?.pass ?? null },
  });
  const winNo = Number.isSafeInteger(q.window) && q.window >= 1 && q.window <= 64 ? q.window : null;

  // 1. The lease (replay: the gate's row, found by this claim id).
  const lease = replay ? { ...replay.row, claim_id: q.claim_id } : await db.prepare(LEASE_SQL[q.pipeline]).bind(q.item_id).first();
  if (!lease || lease.claim_id !== q.claim_id || lease.universe_id !== universe) return refused("not_in_claim", { win: winNo });
  if (lease.state !== "claimed" || typeof lease.claimed_until !== "string" || !(lease.claimed_until > at)) return refused("lease_ended", { win: winNo });
  let runId = null;
  if (!replay) {
    try {
      const s = await db.prepare(STAMP_RUN_SQL).bind(q.pipeline, q.claim_id, q.item_id).first();
      runId = idText(s?.run_id, 80);
    } catch (e) { warn(e); } // no stamp: the run cap does not apply
  }

  // 2. The caps, before the document is read.
  const caps = capsOf(q);
  const before = await counts(db, q, runId, at, universe);
  const hit = capHit(before, caps, runId);
  if (hit) return refused(hit, { run_id: runId, win: winNo, left: leftOf(before, caps, runId) });

  // 3. The document (replay: the golden item's usable stored document, never one past the arm's docs_max_id).
  let d = null;
  if (!replay) d = await db.prepare(DOC_SQL).bind(q.pipeline, q.item_id, universe, q.doc).first();
  else if (typeof lease.excerpt === "string" && lease.excerpt) {
    d = await db.prepare(REPLAY_DOC_SQL).bind(q.item_id, universe, await sha256Hex(lease.excerpt), replay.arm.docs_max_id, q.doc).first();
  }
  if (!d || typeof d.body !== "string" || num(d.id) == null) return refused("no_document", { run_id: runId, win: winNo });
  const kind = KINDS.includes(d.source_kind) ? d.source_kind : null;
  const ws = windowsOf(d.body, d.parts_json, kind);
  const head = { pipeline: q.pipeline, item_id: q.item_id, doc: num(d.id), kind, stored: num(d.chars), truncated: num(d.truncated) === 1 ? 1 : 0, windows: ws.length };
  let w = null, text = null, sha = null, info = null, map = null;
  if (q.mode === "window") {
    w = Number.isSafeInteger(q.window) ? ws.find((x) => x.n === q.window) : null;
    if (!w) return refused("bad_window", { run_id: runId, doc_id: head.doc, win: winNo, windows: ws.length });
    text = d.body.slice(w.start, w.end);
    sha = await sha256Hex(text);
    info = windowMap(d.body, d.parts_json, kind, lease.excerpt, lease.excerpt_status, { only: w.n });
  } else {
    map = windowMap(d.body, d.parts_json, kind, lease.excerpt, lease.excerpt_status);
  }

  // 4. Record, then serve.
  let changes;
  try {
    const r = await db.prepare(SERVED_SQL).bind(universe, q.pipeline, q.item_id, q.claim_id, runId, via, at, q.mode, head.doc,
      w ? w.n : null, w ? w.start : null, w ? w.end : null, w ? text.length : 0, sha, caps.item, caps.claim, caps.run,
      replay?.replay_id ?? null, replay?.pass ?? null, dayStart(at), caps.day).run();
    changes = num(r?.meta?.changes);
  } catch (e) {
    warn(e);
    return refused("record_failed", { run_id: runId, doc_id: head.doc, win: winNo });
  }
  if (changes !== 1) {
    const n = await counts(db, q, runId, at, universe);
    return refused(capHit(n, caps, runId) || "unavailable", { run_id: runId, doc_id: head.doc, win: winNo, left: leftOf(n, caps, runId) });
  }

  // 5. What is left (the window is recorded and goes out even if this read fails).
  let left = null;
  try { left = leftOf(await counts(db, q, runId, at, universe), caps, runId); } catch (e) { warn(e); }
  const lease_left_min = Math.max(0, Math.floor((Date.parse(lease.claimed_until) - now) / 60_000)) || 0;
  if (q.mode === "map") return { answer: { status: "map", ...head, map, left, lease_left_min }, refusal: null };
  const { pages, figures, in_excerpt_pct } = info;
  return {
    answer: { status: "served", ...head, window: w.n, part: w.part, start: w.start, end: w.end, ...(pages ? { pages } : {}), figures, in_excerpt_pct,
      chars: text.length, sha12: sha.slice(0, 12), text, left, lease_left_min },
    refusal: null,
  };
}

// One refusal row, after the response, fail-open, inside its own timer.
async function recordRefusal(env, q, r, { now, universe, via, warn }) {
  let timer;
  try {
    await null; // after the answer is built
    const at = new Date(now).toISOString();
    const write = env.DB.prepare(REFUSED_SQL).bind(universe, q.pipeline, q.item_id, q.claim_id, r.run_id, via, at, q.mode,
      r.reason, r.replay_id ?? null, r.pass ?? null, r.doc_id, r.win, REFUSALS_MAX, dayStart(at), NOT_IN_CLAIM_DAY_MAX).run().catch((e) => warn(e));
    const timeout = new Promise((resolve) => { timer = setTimeout(resolve, REFUSAL_TIMER.ms); });
    await Promise.race([write, timeout]);
  } catch (e) {
    warn(e);
  } finally {
    clearTimeout(timer);
  }
}

// POST /v1/more. Roles grader and admin: the admin token follows the same lease rule.
export async function moreRoute(env, body, { who, role, ctx } = {}) {
  const pipeline = isObj(body) ? body.pipeline : undefined;
  if (PIPELINES.includes(pipeline)) {
    if (pipeline === "replay" ? !serverOn(env, "GROUND_REPLAY") : !moreOn(env, pipeline)) return notFound();
  } else if (!LIVE.some((p) => moreOn(env, p))) {
    return notFound();
  }
  const q = parse(body);
  if (!q) return json({ error: BAD_BODY }, 400);

  let warned = false;
  const warn = (e) => { // one line a request: a fixed tag and the error's name, never its message or any text
    if (warned) return;
    warned = true;
    console.warn("more reads unavailable", e?.name || "Error");
  };
  // A replay request is invisible (the 404 bytes) until its gate passes: a failure or a timeout before then is the 404.
  const gate = { passed: q.pipeline !== "replay" };
  const opts = { now: Date.now(), universe: ledgerUniverse(who), via: role === "admin" ? "admin" : "grader", warn, gate };
  const unavailable = { answer: { status: "refused", reason: "unavailable", pipeline: q.pipeline, item_id: q.item_id },
    refusal: { reason: "unavailable", run_id: null, doc_id: null, win: null } };
  const failed = () => (gate.passed
    ? { ...unavailable, refusal: { ...unavailable.refusal, replay_id: gate.replay_id ?? null, pass: gate.pass ?? null } } : { notFound: true });
  let timer, out;
  try {
    const work = serve(env, q, opts).catch((e) => { warn(e); return failed(); });
    const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve(failed()), MORE_TIMER.ms); });
    out = await Promise.race([work, timeout]); // a result that comes after the timer is never sent
  } catch (e) {
    warn(e);
    out = failed();
  } finally {
    clearTimeout(timer);
  }
  if (out.notFound) return notFound();
  if (out.refusal) {
    const p = recordRefusal(env, q, out.refusal, opts);
    if (typeof ctx?.waitUntil === "function") ctx.waitUntil(p);
  }
  return json(out.answer);
}

// The daily tile "What the grader read with more" (more_reads, ledger-checks.js), over one UTC day's rows for the
// universe (more_reads_at): value = windows served; detail = characters served in windows, refusals, run-cap and
// day-cap refusals, runs. warn when a run cap or the day cap refused a request (a cap binds: the owner may raise it),
// else ok; never red. With MORE_VIEW off (c.moreView not true) no statement runs and the tile is ok 0 with
// detail.off. ?1 the day's start, ?2 the next day's start, ?3 universe.
export const MORE_READS_TILE_SQL = `SELECT COUNT(*) AS n, SUM(outcome = 'served' AND mode = 'window') AS windows,
       SUM(CASE WHEN outcome = 'served' AND mode = 'window' THEN chars ELSE 0 END) AS chars, SUM(outcome = 'refused') AS refused,
       SUM(reason = 'run_cap') AS run_cap, SUM(reason = 'day_cap') AS day_cap, COUNT(DISTINCT run_id) AS runs
  FROM more_reads WHERE at >= ?1 AND at < ?2 AND universe_id = ?3`;
const DAY_MS = 86_400_000;
export async function moreReadsCheck(c) {
  if (c?.moreView !== true) return { status: "ok", value: 0, expect: null, detail: { off: true } };
  const lo = `${c.day}T00:00:00.000Z`;
  const hi = new Date(Date.parse(lo) + DAY_MS).toISOString();
  const r = (await c.db.prepare(MORE_READS_TILE_SQL).bind(lo, hi, c.universe).first()) || {};
  const n = (k) => num(r[k]) ?? 0;
  const detail = { chars: n("chars"), refused: n("refused"), run_cap: n("run_cap"), day_cap: n("day_cap"), runs: n("runs") };
  return { status: detail.run_cap > 0 || detail.day_cap > 0 ? "warn" : "ok", value: n("windows"), expect: null, detail };
}
