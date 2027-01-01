// Left out, ranked: GET /v1/left-out?sort=triage (roles app and admin). index.js sends only sort=triage here;
// without it tuning.js leftOut answers as before. Every skipped row of one pipeline that has a triage score
// (triage.js, skip_triage), highest score first: no date window, every skip reason (archive_seed and
// undated_burst included). The score admits nothing; Grade it (POST /v1/left-out/grade) is unchanged.
//   kind    coverage (default) | aux
//   reason  one skip_reason (optional)
//   min     the lowest score shown, 0-100 (optional)
//   after   "<score>:<id>", the previous page's next (optional)
//   limit   1-200 (default 50)
// Answer { kind, sort: "triage", reason, days: null, version, counts, unscored, items, next }: counts per
// skip reason over every skipped row (no window), unscored the skipped rows (of the reason, when given) with
// no score of the current version, each item Left out's own fields (blocked and gradeable as leftOut) plus
// triage { score, hits }, next the after of the following page (null on the last). Without the table:
// 200 { available: false, items: [] }.
import { json, notTakenBack } from "./lib.js";
import { leftKind, mutedWait, mutedSources, TWIN_FROM } from "./tuning.js";
import { triageVersion } from "./triage.js";
import { universeFor } from "./ledger.js";

const clampInt = (v, lo, hi, dflt) => Math.max(lo, Math.min(hi, Math.trunc(Number(v)) || dflt));
const parseHits = (s) => { try { const h = JSON.parse(s); return Array.isArray(h) ? h : []; } catch { return []; } };

export async function leftOutRanked(env, url) {
  const q = url.searchParams;
  const kind = q.get("kind") || "coverage";
  const k = leftKind(kind);
  if (!k) return json({ error: "kind must be coverage or aux" }, 400);
  const reason = q.get("reason") || "";
  if (reason && !/^[a-z_]{1,40}$/.test(reason)) return json({ error: "reason must be a skip_reason such as muted_source or stale_on_arrival" }, 400);
  const minRaw = q.get("min");
  const min = minRaw == null || minRaw === "" ? null : clampInt(minRaw, 0, 100, 0);
  const afterRaw = q.get("after") || "";
  const after = /^\d{1,3}:\d{1,15}$/.exec(afterRaw) ? afterRaw.split(":").map(Number) : null;
  if (afterRaw && !after) return json({ error: "after must be <score>:<id>, the next of the previous page" }, 400);
  const limit = clampInt(q.get("limit"), 1, 200, 50);
  const universe = universeFor();
  const version = triageVersion();
  const binds = [universe, kind];
  const where = [];
  if (reason) { binds.push(reason); where.push(`i.skip_reason = ?${binds.length}`); }
  if (min != null) { binds.push(min); where.push(`s.score >= ?${binds.length}`); }
  if (after) {
    binds.push(after[0], after[1]);
    where.push(`(s.score < ?${binds.length - 1} OR (s.score = ?${binds.length - 1} AND s.item_id < ?${binds.length}))`);
  }
  binds.push(limit);
  let items, counts, unscored;
  try {
    items = (await env.DB.prepare(
      `SELECT i.id, '${kind}' AS kind, ${k.name}, i.source_key, i.title, i.url, i.nm_first_seen AS first_seen, i.skip_reason, i.story_of AS copy_of,
              (SELECT t.id ${TWIN_FROM[k.other]("i.nm_rowid")} LIMIT 1) AS twin_id,
              (SELECT t.state ${TWIN_FROM[k.other]("i.nm_rowid")} LIMIT 1) AS twin_state,
              s.score AS triage_score, s.hits AS triage_hits
         FROM skip_triage s JOIN ${k.table} i ON i.id = s.item_id
        WHERE s.universe_id = ?1 AND s.pipeline = ?2 AND i.state = 'skipped' AND ${notTakenBack("i")} AND ${k.where}${where.map((w) => ` AND ${w}`).join("")}
        ORDER BY s.score DESC, s.item_id DESC LIMIT ?${binds.length}`,
    ).bind(...binds).all()).results || [];
    counts = Object.fromEntries(((await env.DB.prepare(
      `SELECT COALESCE(i.skip_reason, 'unknown') AS r, COUNT(*) AS n FROM ${k.table} i WHERE i.state = 'skipped' AND ${notTakenBack("i")} AND ${k.where} GROUP BY 1 ORDER BY n DESC, r`,
    ).all()).results || []).map((r) => [r.r, r.n]));
    unscored = Number((await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM ${k.table} i WHERE i.state = 'skipped' AND ${notTakenBack("i")} AND ${k.where}${reason ? " AND i.skip_reason = ?4" : ""}
          AND NOT EXISTS (SELECT 1 FROM skip_triage s WHERE s.universe_id = ?1 AND s.pipeline = ?2 AND s.item_id = i.id AND s.version = ?3)`,
    ).bind(universe, kind, version, ...(reason ? [reason] : [])).first())?.n) || 0;
  } catch (e) {
    if (/no such table/i.test(String(e?.message ?? e))) return json({ available: false, items: [] });
    throw e;
  }
  const muted = await mutedSources(env.DB);
  const page = { coverage: "Coverage", aux: "Auxiliary" }[k.other];
  for (const it of items) {
    const { twin_id: twinId, twin_state: twinState, triage_score: score, triage_hits: hits } = it;
    for (const key of ["twin_id", "twin_state", "triage_score", "triage_hits"]) delete it[key];
    it.blocked = mutedWait(it, muted) ? `${it.source_key} is still muted: set it back to normal first`
      : twinId != null ? `already on the ${page} page (${k.other} item ${twinId}, ${twinState}): one item is never on both pages` : null;
    it.gradeable = it.blocked === null;
    it.triage = { score: Number(score), hits: parseHits(hits) };
  }
  const last = items.length === limit ? items.at(-1) : null;
  return json({ kind, sort: "triage", reason: reason || null, days: null, version, counts, unscored, items,
    next: last ? `${last.triage.score}:${last.id}` : null });
}
