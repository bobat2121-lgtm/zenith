// Grade ledger (migration 0030): the backfill of the record for grades stored before the recording
// began (ledger.js). Two admin actions, run by hand through POST /v1/admin/ledger (ledger-admin.js):
//   backfill_inputs: every grade at or below the cut-over (max_grade_id: the newest grade id before
//     the recording was deployed, stored once per pipeline as meta ledger_cutover:<pipeline>) that has
//     no stamp gets one lower-trust input of the text as it stands now (claim_inputs kind 'probable')
//     and a stamp tied to it (grade_stamps tie 'probable', via 'backfill'). The tier says how far to
//     trust it: probable_title (no text now), probable_feed (text set at ingest), probable_unchanged
//     (text fetched before the grade), changed_after (text fetched after the grade: not what it saw).
//     A grade above the cut-over is never given a probable stamp: the daily check ties it instead.
//   backfill_events: the grade_events of history. Own-ticker superseded events (the pointer moves),
//     and for coverage each cross-ticker grade that is not current by the feed's rule
//     (LEDGER_CURRENT_SQL): superseded when a newer grade of its ticker exists, else retracted.
//     Items with a grade in the last 2 hours are left for the daily check (a run may be open).
// Both are dry runs unless the body says dry_run: false, idempotent (a repeat writes nothing; a page
// that stopped half way is finished by the next call), keyset-paged on the grade id, and answer
// counts only: no title, URL, ticker, text or id list. Writes are inserts into ledger tables and two
// meta keys; no grade, label or item row is touched.
import { sha256Hex, LEDGER_SQL } from "./ledger.js";
import { nowIso, chunk } from "./lib.js";

// "Is grade g the one item i shows?" for coverage: the item's pointer, or a cross-ticker grade that
// is the newest for its ticker from the pointer grade's run. 0 or 1, never NULL. The same rule as the
// feed (index.js SHOWN_GRADE); the daily checks import it from here.
export const LEDGER_CURRENT_SQL = "((g.id = i.grade_id OR (g.ticker != i.ticker AND g.id = (SELECT MAX(x.id) FROM grades x WHERE x.item_id = g.item_id AND x.ticker = g.ticker AND x.run_id IS (SELECT p.run_id FROM grades p WHERE p.id = i.grade_id)))) IS 1)";

const PIPELINES = ["coverage", "aux"];
const INPUTS_LIMIT = { def: 50, max: 100 };
const EVENTS_LIMIT = { def: 500, max: 1000 };
const OPEN_RUN_MS = 2 * 3_600_000; // an item graded this recently may be in an open run
const ROWS_PER_BATCH = 20; // two statements per grade: at most 40 per batch call
const TEXTS_PER_BATCH = 40;

// --- SQL --------------------------------------------------------------------------------------
// B1 one page of unstamped grades at or below the cut-over. ?1 after id, ?2 limit, ?3 max_grade_id.
const B1 = {
  coverage: `SELECT g.id AS grade_id, g.graded_at, g.universe_id, i.id AS item_id, i.ticker, i.title, i.excerpt, i.excerpt_status, i.excerpt_at, i.excerpt_cap
  FROM grades g JOIN items i ON i.id = g.item_id
 WHERE g.id > ?1 AND g.id <= ?3 AND NOT EXISTS (SELECT 1 FROM grade_stamps s WHERE s.pipeline = 'coverage' AND s.grade_id = g.id)
 ORDER BY g.id LIMIT ?2`,
  aux: `SELECT g.id AS grade_id, g.graded_at, g.universe_id, i.id AS item_id, i.entity_key, i.title, i.excerpt, i.excerpt_status
  FROM aux_grades g JOIN aux_items i ON i.id = g.item_id
 WHERE g.id > ?1 AND g.id <= ?3 AND NOT EXISTS (SELECT 1 FROM grade_stamps s WHERE s.pipeline = 'aux' AND s.grade_id = g.id)
 ORDER BY g.id LIMIT ?2`,
};

// B2 the probable input of one grade. ?1 universe, ?2 tier, ?3 item id, ?4 subject, ?5 grade id, ?6 at, ?7 meta_json,
// ?8 text sha, ?9 text chars, ?10 excerpt status, ?11 text cap (coverage only)
const B2 = {
  coverage: `INSERT INTO claim_inputs (universe_id, pipeline, kind, tier, item_id, subject, for_grade_id, at, payload_chars, meta_json, text_sha, text_chars,
  excerpt_status, text_cap)
VALUES (?1, 'coverage', 'probable', ?2, ?3, ?4, ?5, ?6, 0, ?7, ?8, ?9, ?10, ?11) ON CONFLICT DO NOTHING`,
  aux: `INSERT INTO claim_inputs (universe_id, pipeline, kind, tier, item_id, subject, for_grade_id, at, payload_chars, meta_json, text_sha, text_chars,
  excerpt_status, text_cap)
VALUES (?1, 'aux', 'probable', ?2, ?3, ?4, ?5, ?6, 0, ?7, ?8, ?9, ?10, NULL) ON CONFLICT DO NOTHING`,
};

// B3 the stamp tied to that input. ?1 grade id, ?2 at. server_version stays NULL: the server did not vouch for it.
const B3 = {
  coverage: `INSERT INTO grade_stamps (pipeline, grade_id, universe_id, item_id, ticker, input_id, tie, via, run_id, asserted_version, model, at)
SELECT 'coverage', g.id, g.universe_id, g.item_id, g.ticker, c.id, 'probable', 'backfill', g.run_id, g.rubric_version, g.model, ?2
  FROM grades g JOIN claim_inputs c ON c.pipeline = 'coverage' AND c.kind = 'probable' AND c.for_grade_id = g.id
 WHERE g.id = ?1 ON CONFLICT (pipeline, grade_id) DO NOTHING`,
  aux: `INSERT INTO grade_stamps (pipeline, grade_id, universe_id, item_id, ticker, input_id, tie, via, run_id, asserted_version, model, at)
SELECT 'aux', g.id, g.universe_id, g.item_id, NULL, c.id, 'probable', 'backfill', g.run_id, g.rubric_version, g.model, ?2
  FROM aux_grades g JOIN claim_inputs c ON c.pipeline = 'aux' AND c.kind = 'probable' AND c.for_grade_id = g.id
 WHERE g.id = ?1 ON CONFLICT (pipeline, grade_id) DO NOTHING`,
};

const EVENT_COLS = "INSERT INTO grade_events (universe_id, pipeline, kind, item_id, ticker, grade_id, by_grade_id, run_id, source, at)";

// BE own-ticker superseded events in one id range (?1 < id <= ?2). The join to items keeps cross-ticker grades out.
const BE_FROM = {
  coverage: `FROM grades p JOIN items i ON i.id = p.item_id AND i.ticker = p.ticker
  JOIN grades n ON n.id = (SELECT MIN(x.id) FROM grades x WHERE x.item_id = p.item_id AND x.ticker = p.ticker AND x.id > p.id)
 WHERE p.id > ?1 AND p.id <= ?2`,
  aux: `FROM aux_grades p JOIN aux_items i ON i.id = p.item_id
  JOIN aux_grades n ON n.id = (SELECT MIN(x.id) FROM aux_grades x WHERE x.item_id = p.item_id AND x.id > p.id)
 WHERE p.id > ?1 AND p.id <= ?2`,
};
// ?3 at
const BE = {
  coverage: `${EVENT_COLS}
SELECT p.universe_id, 'coverage', 'superseded', p.item_id, p.ticker, p.id, n.id, n.run_id, 'backfill', ?3
  ${BE_FROM.coverage}
ON CONFLICT DO NOTHING`,
  aux: `${EVENT_COLS}
SELECT p.universe_id, 'aux', 'superseded', p.item_id, NULL, p.id, n.id, n.run_id, 'backfill', ?3
  ${BE_FROM.aux}
ON CONFLICT DO NOTHING`,
};
// What BE would write: the same rows less those that already have their event.
const BE_COUNT = {
  coverage: `SELECT COUNT(*) AS n ${BE_FROM.coverage}
   AND NOT EXISTS (SELECT 1 FROM grade_events e WHERE e.pipeline = 'coverage' AND e.grade_id = p.id AND e.kind = 'superseded')`,
  aux: `SELECT COUNT(*) AS n ${BE_FROM.aux}
   AND NOT EXISTS (SELECT 1 FROM grade_events e WHERE e.pipeline = 'aux' AND e.grade_id = p.id AND e.kind = 'superseded')`,
};

// BX (coverage only): every cross-ticker grade in the range that is NOT current by the feed's rule gets one event:
// 'superseded' when a newer grade of the same item and ticker exists, else 'retracted'. since = now minus 2 hours.
const bxFrom = (since) => `FROM grades g JOIN items i ON i.id = g.item_id
  LEFT JOIN grades nx ON nx.id = (SELECT MIN(y.id) FROM grades y WHERE y.item_id = g.item_id AND y.ticker = g.ticker AND y.id > g.id)
 WHERE g.id > ?1 AND g.id <= ?2 AND g.ticker != i.ticker
   AND NOT ${LEDGER_CURRENT_SQL}
   AND NOT EXISTS (SELECT 1 FROM grades o WHERE o.item_id = g.item_id AND o.graded_at >= ${since})
   AND NOT EXISTS (SELECT 1 FROM grade_events e WHERE e.pipeline = 'coverage' AND e.grade_id = g.id)`;
const BX_KIND = "CASE WHEN nx.id IS NOT NULL THEN 'superseded' ELSE 'retracted' END";
// ?3 at, ?4 since
const BX = `${EVENT_COLS}
SELECT g.universe_id, 'coverage', ${BX_KIND},
       g.item_id, g.ticker, g.id, COALESCE(nx.id, i.grade_id),
       (SELECT run_id FROM grades WHERE id = COALESCE(nx.id, i.grade_id)), 'backfill', ?3
  ${bxFrom("?4")}
ON CONFLICT DO NOTHING`;
// What BX would write, by kind. ?3 since
const BX_COUNT = `SELECT ${BX_KIND} AS kind, COUNT(*) AS n
  ${bxFrom("?3")}
 GROUP BY 1`;

const MAX_ID = { coverage: "SELECT COALESCE(MAX(id), 0) AS n FROM grades", aux: "SELECT COALESCE(MAX(id), 0) AS n FROM aux_grades" };
const META_GET = "SELECT value FROM meta WHERE key = ?1";
const META_ONCE = "INSERT INTO meta (key, value) VALUES (?1, ?2) ON CONFLICT (key) DO NOTHING";
const META_SET = "INSERT INTO meta (key, value) VALUES (?1, ?2) ON CONFLICT (key) DO UPDATE SET value = excluded.value";

// Exported for the plan and statement tests.
export const BACKFILL_SQL = { B1, B2, B3, BE, BE_COUNT, BX, BX_COUNT, MAX_ID };

// --- Helpers ----------------------------------------------------------------------------------
const isInt = (v, lo, hi = Number.MAX_SAFE_INTEGER) => Number.isSafeInteger(v) && v >= lo && v <= hi;
const optInt = (v, def, lo, hi) => (v === undefined || v === null ? def : isInt(v, lo, hi) ? v : NaN);
const cutoverKey = (pipeline) => `ledger_cutover:${pipeline}`;
const changesOf = (r) => (Number.isFinite(r?.meta?.changes) ? r.meta.changes : 1);

// The tier of one grade's probable input, from the item row as it stands now and the grade's time.
export function probableTier(pipeline, row) {
  const text = row?.excerpt == null ? "" : String(row.excerpt);
  if (text === "") return "probable_title";
  if (pipeline === "aux" || row.excerpt_at == null) return "probable_feed";
  return String(row.excerpt_at) <= String(row.graded_at) ? "probable_unchanged" : "changed_after";
}
const TIER_KEY = { probable_title: "title", probable_unchanged: "unchanged", probable_feed: "feed", changed_after: "changed_after" };

function pageArgs(body, limits) {
  const pipeline = body?.pipeline;
  if (!PIPELINES.includes(pipeline)) return { error: "pipeline must be coverage or aux" };
  const after = optInt(body?.after_id, 0, 0);
  if (Number.isNaN(after)) return { error: "after_id must be an integer of 0 or more" };
  const limit = optInt(body?.limit, limits.def, 1, limits.max);
  if (Number.isNaN(limit)) return { error: `limit must be an integer from 1 to ${limits.max}` };
  return { pipeline, after, limit, dry: body?.dry_run !== false };
}

// --- backfill_inputs --------------------------------------------------------------------------
// body: { pipeline, max_grade_id (required), after_id = 0, limit = 50 (1-100), dry_run = true }
export async function backfillInputs(env, body) {
  const a = pageArgs(body, INPUTS_LIMIT);
  if (a.error) return a;
  const cut = body?.max_grade_id;
  if (!isInt(cut, 0)) return { error: "max_grade_id (an integer of 0 or more) is required" };
  const { pipeline, after, limit, dry } = a;
  const db = env.DB;
  const at = nowIso();

  // The cut-over is fixed by the first real call and every later call must name the same number.
  const known = await db.prepare(META_GET).bind(cutoverKey(pipeline)).first();
  if (known && String(known.value) !== String(cut)) return { error: `cut-over is already ${known.value}` };
  if (!known && !dry) {
    await db.prepare(META_ONCE).bind(cutoverKey(pipeline), String(cut)).run();
    const now = await db.prepare(META_GET).bind(cutoverKey(pipeline)).first();
    if (String(now?.value) !== String(cut)) return { error: `cut-over is already ${now?.value}` };
  }

  const rows = (await db.prepare(B1[pipeline]).bind(after, limit, cut).all()).results || [];
  const plan = [];
  const texts = new Map();
  for (const r of rows) {
    const tier = probableTier(pipeline, r);
    const text = r.excerpt == null ? "" : String(r.excerpt);
    const sha = text === "" ? null : await sha256Hex(text);
    if (sha && !texts.has(sha)) texts.set(sha, text);
    const subject = pipeline === "aux" ? r.entity_key ?? null : r.ticker ?? null;
    const meta = pipeline === "aux"
      ? { item_id: r.item_id, entity_key: subject, title: r.title ?? null, excerpt: sha ? { $text: sha } : null, excerpt_status: r.excerpt_status ?? null }
      : { item_id: r.item_id, ticker: subject, title: r.title ?? null, excerpt: sha ? { $text: sha } : null, excerpt_status: r.excerpt_status ?? null };
    plan.push({ r, tier, sha, chars: text.length, subject, meta: JSON.stringify(meta) });
  }

  // Texts not stored yet (the same count in a dry run and a real one).
  const have = new Set();
  for (const part of chunk([...texts.keys()], 90)) {
    const found = (await db.prepare(`SELECT sha FROM ledger_texts WHERE sha IN (${part.map((_, k) => `?${k + 1}`).join(", ")})`).bind(...part).all()).results || [];
    for (const f of found) have.add(f.sha);
  }
  const fresh = [...texts].filter(([sha]) => !have.has(sha));

  const tally = { title: 0, unchanged: 0, feed: 0, changed_after: 0 };
  let stamped = 0;
  if (dry) {
    for (const p of plan) { tally[TIER_KEY[p.tier]] += 1; stamped += 1; }
  } else {
    // Texts first, each batch on its own; then each grade's input and stamp, side by side in one batch.
    // A page is several batch calls and the ones before a failure stay written: a failure then answers an
    // error that still counts what landed (failed: 1, so index.js audits it) and names the same page again.
    let textsNew = 0;
    try {
      for (const part of chunk(fresh, TEXTS_PER_BATCH)) {
        await db.batch(part.map(([sha, text]) => db.prepare(LEDGER_SQL.S2_TEXT).bind(sha, "input", text.length, text, at)));
        textsNew += part.length;
      }
      for (const part of chunk(plan, ROWS_PER_BATCH)) {
        const stmts = [];
        for (const p of part) {
          const { r } = p;
          stmts.push(pipeline === "aux"
            ? db.prepare(B2.aux).bind(r.universe_id, p.tier, r.item_id, p.subject == null ? null : String(p.subject), r.grade_id, at, p.meta, p.sha, p.chars,
              r.excerpt_status ?? null)
            : db.prepare(B2.coverage).bind(r.universe_id, p.tier, r.item_id, p.subject == null ? null : String(p.subject), r.grade_id, at, p.meta, p.sha, p.chars,
              r.excerpt_status ?? null, r.excerpt_cap ?? null));
          stmts.push(db.prepare(B3[pipeline]).bind(r.grade_id, at));
        }
        const res = await db.batch(stmts);
        part.forEach((p, k) => {
          if (changesOf(res?.[2 * k + 1]) > 0) { tally[TIER_KEY[p.tier]] += 1; stamped += 1; }
        });
      }
    } catch (e) {
      return { error: `ledger backfill_inputs failed: ${String(e?.message ?? e).slice(0, 200)}`, action: "backfill_inputs", pipeline, dry_run: false,
        max_grade_id: cut, scanned: rows.length, stamped, ...tally, texts_new: textsNew, failed: 1, next_after_id: after, done: false };
    }
  }
  return {
    action: "backfill_inputs", pipeline, dry_run: dry, max_grade_id: cut, scanned: rows.length, stamped, ...tally, texts_new: fresh.length,
    next_after_id: rows.length ? rows[rows.length - 1].grade_id : after, done: rows.length < limit,
  };
}

// --- backfill_events --------------------------------------------------------------------------
// body: { pipeline, after_id = 0, limit = 500 (1-1000), dry_run = true }. One id range: after_id < id <= after_id + limit.
export async function backfillEvents(env, body) {
  const a = pageArgs(body, EVENTS_LIMIT);
  if (a.error) return a;
  const { pipeline, after, limit, dry } = a;
  const db = env.DB;
  const at = nowIso();
  const since = nowIso(Date.now() - OPEN_RUN_MS);
  const hi = after + limit;
  const max = Number((await db.prepare(MAX_ID[pipeline]).first())?.n) || 0;

  const own = Number((await db.prepare(BE_COUNT[pipeline]).bind(after, hi).first())?.n) || 0;
  const cross = { superseded: 0, retracted: 0 };
  if (pipeline === "coverage") {
    for (const r of (await db.prepare(BX_COUNT).bind(after, hi, since).all()).results || []) cross[r.kind] = Number(r.n) || 0;
  }
  const done = hi >= max;
  if (!dry) {
    const stmts = [db.prepare(BE[pipeline]).bind(after, hi, at)];
    if (pipeline === "coverage") stmts.push(db.prepare(BX).bind(after, hi, at, since));
    if (done) stmts.push(db.prepare(META_SET).bind(`ledger_events_backfilled:${pipeline}`, at));
    await db.batch(stmts);
  }
  const top = Math.max(after, Math.min(hi, max));
  return { action: "backfill_events", pipeline, dry_run: dry, scanned_to: top, superseded: own + cross.superseded, retracted: cross.retracted,
    next_after_id: top, done };
}
