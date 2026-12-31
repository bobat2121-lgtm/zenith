// The lines pass: one short line under a card's headline, with facts the headline does not have. The hourly grader
// writes it after the headline pass; this file claims, checks and stores it.
//   grader: POST /v1/lines/claim, POST /v1/lines
//   admin:  GET /v1/admin/lines (counts only)
//   pages:  current-lines.js addLines, one read for a set of cards
// Switch CARD_LINES (view-switches.js): off (the default) answers { mode: "off" } with no statement; write claims and
// stores, and nothing shows; on also shows. CARD_WATCH=on also shows the stored dated line.
//
// Table card_lines (migration 0064) only: no grade, score, band, headline, tag or why is written or read differently.
//   due      a card a feed shows with a score of SCORE_MIN or more, first seen in the last DAYS days, whose headline has
//            no line, no answer and no live claim. Newest day first, highest score first within a day. Never a duplicate,
//            a muted source's card or one of the other list's twins. Nothing is capped a day: undone stays due
//   live     no claim while live news waits. A run that cannot grade one kind of it any more names it in after_live
//            (grader/zenith.mjs)
//   sources  what an item is printed with, kept for the check: its stored document (line-text.js), else its excerpt, else
//            the same story's text from another row of that company; the size line of the company sheet (size-line.js);
//            its two dates. At most CLAIM_CHARS characters of text a claim
//   submit   line-check.js, no model. A line it refuses is refused once with a reason, then for good (state refused)
import COVERED from "./covered.json";
import { COVERED_NAMES } from "./rubric.generated.js";
import { json, nowIso, universeSql, auxBandShownSql, isSecItem, routeNamedOn, HELD_SQL, LEASE_MINUTES, MAX_ATTEMPTS } from "./lib.js";
import { coverageCurrentSql } from "./grade-current.js";
import { coverageClaimableSql, auxClaimableSql, STUB_READ_HOLD_MINUTES } from "./claimable.js";
import { HOLD_MINUTES } from "./bill-lines.js";
import { WARGOV_HOLD_MINUTES } from "./wargov.js";
import { auxTextShown } from "./text-class.js";
import { AUX_TEXT_HOLD_MINUTES } from "./aux-text.js";
import { etParts } from "./et.js";
import { cardLinesMode, cardWatchOn } from "./view-switches.js";
import { documentText, excerptText } from "./line-text.js";
import { sizeLine } from "./size-line.js";
import { checkLine, checkWatch, usesSize } from "./line-check.js";

export const LINES_MAX_CLAIM = 20;
export const SCORE_MIN = 40;
export const DAYS = 7;
export const CLAIM_CHARS = 60_000;
export const STORY_DAYS = 2;
const STORY_ROWS = 5; // of one story, the rows whose text is looked for
const MAX_TRIES = 2;
const FIXED = [[/^nothing more in the text[.!]*$/i, "nothing"], [/^no text on file[.!]*$/i, "no_text"]];

const NOT_MUTED = "i.source_key NOT IN (SELECT source_key FROM source_prefs WHERE action = 'mute')";
// kind -> its cards. The feeds' own hides (index.js feed, auxiliary.js auxFeed); a coverage item graded for a second
// covered name is a card of its own under that name (grade-current.js).
const KINDS = {
  coverage: { items: "items", grades: "grades", card: "g.ticker", who: "g.ticker AS ticker", page: "NULL AS page_excerpt, NULL AS page_status",
    shown: `${coverageCurrentSql("g", "i")} AND g.ticker IN ${universeSql(COVERED.tickers)} AND g.band != 'duplicate'` },
  aux: { items: "aux_items", grades: "aux_grades", card: "''", who: "COALESCE(g.entity, i.entity_name) AS entity", page: "i.page_excerpt, i.page_status",
    shown: `g.id = i.grade_id AND ${auxBandShownSql("i", "g.band")}` },
};
// ?1 first seen since, ?2 now. A row for another headline, or a claim that lapsed, is due again. "+" keeps coverage on
// idx_items_seen; aux_items has one index on both columns.
const dueFrom = (kind) => {
  const k = KINDS[kind];
  return `FROM ${k.items} i CROSS JOIN ${k.grades} g ON g.item_id = i.id
    LEFT JOIN card_lines l ON l.kind = '${kind}' AND l.item_id = i.id AND l.ticker = ${k.card}
   WHERE i.nm_first_seen >= ?1 AND ${kind === "aux" ? "" : "+"}i.state = 'graded' AND i.headline IS NOT NULL AND NOT ${HELD_SQL("i.")} AND ${NOT_MUTED}
     AND g.score >= ${SCORE_MIN} AND ${k.shown}
     AND (l.item_id IS NULL OR l.headline != i.headline OR (l.state = 'claimed' AND l.claimed_until < ?2))`;
};
export const dueSql = (kind) => `SELECT '${kind}' AS kind, i.id AS item_id, ${KINDS[kind].card} AS card, ${KINDS[kind].who}, i.title, i.headline, i.headline_tag AS tag, i.published,
    i.nm_first_seen AS first_seen, i.excerpt, i.excerpt_status, ${KINDS[kind].page}, g.score, g.why
  ${dueFrom(kind)}
   ORDER BY substr(i.nm_first_seen, 1, 10) DESC, g.score DESC, i.nm_first_seen DESC, i.id DESC LIMIT ?3`;
export const dueCountSql = (kind) => `SELECT COUNT(*) AS n ${dueFrom(kind)}`;

// The newest stored document of each item: ?1 pipeline, ?2 the item ids as JSON.
export const DOCS_SQL = `SELECT d.item_id, d.source_kind, d.truncated, d.parts_json, d.body FROM json_each(?2) j CROSS JOIN doc_texts d
  ON d.id = (SELECT MAX(x.id) FROM doc_texts x WHERE x.pipeline = ?1 AND x.item_id = j.value)`;

// The rows of the same story as each item of ?1, exact links only (dup-fold.js S1 and S2, and the copies an ingest held):
// a row the grader called a duplicate of it, a copy held behind it, or one with its story key (a title key: the same
// title), first seen within STORY_DAYS of it. Coverage reads the ticker's rows of those days; aux, whose copies may
// carry another source's entity, every row of those days.
export function storySql(kind) {
  const k = KINDS[kind], aux = kind === "aux";
  const day = (n) => `strftime('%Y-%m-%dT%H:%M:%fZ', x.nm_first_seen, '${n} days')`;
  const dup = aux ? "yg.dup_of = x.id" : "yg.dup_of = CAST(x.id AS TEXT)";
  return `SELECT x.id AS of_id, y.id AS item_id, y.title, y.url, y.source_key, y.excerpt, y.excerpt_status, ${aux ? "y.page_excerpt, y.page_status" : "NULL AS page_excerpt, NULL AS page_status"}
  FROM json_each(?1) j CROSS JOIN ${k.items} x ON x.id = j.value
    CROSS JOIN ${k.items} y ON ${aux ? "" : "y.ticker = x.ticker AND "}y.nm_first_seen BETWEEN ${day(`-${STORY_DAYS}`)} AND ${day(`+${STORY_DAYS}`)}
    LEFT JOIN ${k.grades} yg ON yg.id = y.grade_id
 WHERE y.id != x.id${aux ? " AND lower(COALESCE(yg.entity, y.entity_name)) = lower(COALESCE((SELECT xg.entity FROM aux_grades xg WHERE xg.id = x.grade_id), x.entity_name))" : ""}
   AND ((yg.band = 'duplicate' AND yg.score IS NULL AND ${dup}) OR y.story_of = x.id
    OR (y.story_key = x.story_key${aux ? " AND y.entity_key = x.entity_key" : ""}
        AND (x.story_key NOT GLOB 't:*' OR lower(trim(y.title)) = lower(trim(x.title)))))
 ORDER BY x.id, y.nm_first_seen, y.id LIMIT 400`;
}

const all = async (env, sql, ...args) => (await env.DB.prepare(sql).bind(...args).all()).results || [];
const since = (now) => nowIso(now - DAYS * 86_400_000);

// Whether a live claim would hand out an item now: the claims' own predicates (claimable.js), as replay.js asks.
// skip: the reasons this run is done with (after_live).
async function liveNews(env, now, skip) {
  const before = (minutes) => nowIso(now - minutes * 60_000);
  if (!skip.includes("live_coverage") && await env.DB.prepare(`SELECT 1 AS x FROM items WHERE ${coverageClaimableSql("?1", "?2")} LIMIT 1`).bind(nowIso(now), before(HOLD_MINUTES)).first()) return "live_coverage";
  if (skip.includes("live_aux")) return null;
  const show = auxTextShown(env), named = routeNamedOn(env);
  const aux = await env.DB.prepare(`SELECT 1 AS x FROM aux_items i WHERE ${auxClaimableSql({ nowP: "?1", wargovP: "?2", attemptsP: "?3", show, holdP: "?4", named, stubP: show ? "?5" : "?4" })} LIMIT 1`)
    .bind(nowIso(now), before(WARGOV_HOLD_MINUTES), MAX_ATTEMPTS, ...(show ? [before(AUX_TEXT_HOLD_MINUTES)] : []), ...(named ? [before(STUB_READ_HOLD_MINUTES)] : [])).first();
  return aux ? "live_aux" : null;
}

// --- Texts ------------------------------------------------------------------------------------------------------------
async function documents(env, kind, ids) {
  if (!ids.length) return new Map();
  return new Map((await all(env, DOCS_SQL, kind, JSON.stringify([...new Set(ids)]))).map((d) => [d.item_id, d]));
}
// A row's own text: { body, cut } or null. A feed's summary is only a stand-in (teaserOf).
function ownText(row, doc) {
  const read = (doc && documentText(doc, row.title)) || (row.page_status === "ok" && excerptText(row.page_excerpt))
    || (["ok", "pdf", "feed", "pasted_only"].includes(row.excerpt_status) && excerptText(row.excerpt));
  return read ? { body: read.text, cut: read.cut } : null;
}
const teaserOf = (row) => { const t = ["feed_summary", "headline_only"].includes(row.excerpt_status) ? excerptText(row.excerpt) : null; return t && { from: "summary", body: t.text, cut: true }; };

// The text each due row is printed with, by its place in rows: { from: text | story | summary, item_id?, title?, body, cut }.
async function textsOf(env, kind, rows) {
  const out = new Map();
  const docs = await documents(env, kind, rows.map((r) => r.item_id));
  for (const r of rows) { const t = ownText(r, docs.get(r.item_id)); if (t) out.set(r, { from: "text", ...t }); }
  const bare = rows.filter((r) => !out.has(r));
  if (!bare.length) return out;
  const stories = new Map();
  for (const s of await all(env, storySql(kind), JSON.stringify([...new Set(bare.map((r) => r.item_id))]))) stories.set(s.of_id, [...(stories.get(s.of_id) || []), s]);
  // Filings first, then the order they were seen in.
  const picked = new Map([...stories].map(([id, list]) => [id, [...list.filter(isSecItem), ...list.filter((s) => !isSecItem(s))].slice(0, STORY_ROWS)]));
  const storyDocs = await documents(env, kind, [...picked.values()].flat().map((s) => s.item_id));
  for (const r of bare) {
    for (const s of picked.get(r.item_id) || []) {
      const t = ownText(s, storyDocs.get(s.item_id));
      if (t) { out.set(r, { from: "story", item_id: s.item_id, title: s.title, ...t }); break; }
    }
    if (!out.has(r)) { const t = teaserOf(r); if (t) out.set(r, t); }
  }
  return out;
}

// The day of a stored time as the pages show it (America/New_York); a bare date, or midnight UTC, is that date.
function dayOf(v) {
  const s = String(v ?? ""), ms = Date.parse(s);
  if (!Number.isFinite(ms)) return null;
  return /^\d{4}-\d{2}-\d{2}(?:T00:00:00(?:\.0+)?Z?)?$/.test(s) ? s.slice(0, 10) : etParts(ms).date;
}

// --- Claim ------------------------------------------------------------------------------------------------------------
// POST /v1/lines/claim { limit 1-20 (20), after_live: [reasons this run grades no more news for] }
// -> { mode, claim_id, lease_minutes, items: [{ kind, item_id, ticker | entity, headline, tag, score, first_seen,
//      published, why, size, text: { from, item_id?, title?, body, cut } | null }], trimmed, remaining }
// or { mode, items: [], reason: live_coverage | live_aux }.
export async function claimLines(env, body, { now = Date.now() } = {}) {
  const mode = cardLinesMode(env);
  if (mode === "off") return { mode, items: [] };
  const live = await liveNews(env, now, Array.isArray(body?.after_live) ? body.after_live : []);
  if (live) return { mode, items: [], reason: live };
  const limit = Math.max(1, Math.min(LINES_MAX_CLAIM, Math.trunc(Number(body?.limit)) || LINES_MAX_CLAIM));
  const nowS = nowIso(now), claimId = crypto.randomUUID(), until = nowIso(now + LEASE_MINUTES * 60_000);
  const lists = [await all(env, dueSql("coverage"), since(now), nowS, limit), await all(env, dueSql("aux"), since(now), nowS, limit)];
  const day = (r) => r.first_seen.slice(0, 10);
  const due = lists.flat().sort((a, b) => (day(a) !== day(b) ? (day(a) < day(b) ? 1 : -1) : b.score - a.score || (a.first_seen < b.first_seen ? 1 : a.first_seen > b.first_seen ? -1 : 0))).slice(0, limit);
  const texts = new Map();
  for (const kind of Object.keys(KINDS)) for (const [r, t] of await textsOf(env, kind, due.filter((r) => r.kind === kind))) texts.set(r, t);
  const items = [], stmts = [];
  let chars = 0, trimmed = 0;
  for (const r of due) {
    const text = texts.get(r) ?? null, n = text?.body.length ?? 0;
    if (items.length && chars + n > CLAIM_CHARS) { trimmed = due.length - items.length; break; }
    chars += n;
    const size = r.kind === "coverage" ? sizeLine(r.ticker) : null;
    const item = { kind: r.kind, item_id: r.item_id, ...(r.kind === "aux" ? { entity: r.entity } : { ticker: r.ticker }), headline: r.headline, tag: r.tag, score: r.score,
      first_seen: dayOf(r.first_seen), published: dayOf(r.published), why: r.why, size, text };
    items.push(item);
    const printed = { text: text?.body ?? null, from: text?.from ?? null, cut: text ? text.cut : true, size, dates: [item.first_seen, item.published].filter(Boolean),
      names: r.kind === "aux" ? [r.entity].filter(Boolean) : [r.ticker, ...(COVERED_NAMES?.[r.ticker] || [])] };
    stmts.push(env.DB.prepare(`INSERT INTO card_lines (kind, item_id, ticker, headline, state, claim_id, claimed_until, printed_json) VALUES (?1, ?2, ?3, ?4, 'claimed', ?5, ?6, ?7)
      ON CONFLICT (kind, item_id, ticker) DO UPDATE SET headline = excluded.headline, state = 'claimed', line = NULL, watch = NULL, source = NULL, tries = 0,
        claim_id = excluded.claim_id, claimed_until = excluded.claimed_until, printed_json = excluded.printed_json, written_at = NULL
      WHERE card_lines.headline != excluded.headline OR (card_lines.state = 'claimed' AND card_lines.claimed_until < ?8)`)
      .bind(r.kind, r.item_id, r.card, r.headline, claimId, until, JSON.stringify(printed), nowS));
  }
  const took = stmts.length ? await env.DB.batch(stmts) : [];
  let remaining = 0;
  for (const kind of Object.keys(KINDS)) remaining += (await env.DB.prepare(dueCountSql(kind)).bind(since(now), nowS).first())?.n || 0;
  return { mode, claim_id: claimId, lease_minutes: LEASE_MINUTES, items: items.filter((_, i) => took[i]?.meta?.changes), trimmed, remaining };
}

// --- Submit -----------------------------------------------------------------------------------------------------------
// Which of the printed sources a line stands on (card_lines.source).
function sourceOf(line, printed) {
  const text = printed.text ? (printed.from === "story" ? "story" : "text") : null;
  const sized = Boolean(printed.size) && usesSize(line, printed);
  return text ? `${text}${sized ? "_sheet" : ""}` : sized ? "sheet" : "dates";
}
const lineKey = (c) => `${c.kind}|${c.item_id}|${c.ticker}`;
const squash = (v) => String(v ?? "").replace(/[ \t]+/g, " ").trim();

// POST /v1/lines { claim_id, lines: [{ kind, item_id, ticker (coverage), line, watch? }] }
// -> { mode, accepted, rejected: [{ kind, item_id, ticker?, error, final }], results: [{ kind, item_id, ticker?, state, watch_left_out? }] }.
// final: the answer is settled and a resubmit changes nothing. A line sent again unchanged gets the same answer again.
export async function submitLines(env, body, { now = Date.now() } = {}) {
  const mode = cardLinesMode(env);
  if (mode === "off") return json({ mode, accepted: 0, rejected: [], results: [] });
  if (!body || !Array.isArray(body.lines)) return json({ error: "body.lines must be an array" }, 400);
  if (body.lines.length > LINES_MAX_CLAIM * 2) return json({ error: "too many lines in one request" }, 400);
  const claimId = typeof body.claim_id === "string" ? body.claim_id : "";
  if (!claimId) return json({ error: "claim_id is required" }, 400);
  const rows = await all(env, "SELECT kind, item_id, ticker, headline, state, line, tries, printed_json FROM card_lines WHERE claim_id = ?1", claimId);
  const nowS = nowIso(now), rejected = [], results = [], writes = [];
  const seen = new Set();
  for (const raw of body.lines) {
    const kind = raw?.kind ?? null, id = Number(raw?.item_id);
    let at = { kind, item_id: raw?.item_id ?? null, ...(raw?.ticker ? { ticker: raw.ticker } : {}) };
    const no = (error, final = false) => rejected.push({ ...at, error, final });
    if (!raw || typeof raw !== "object" || typeof raw.line !== "string" || !raw.line.trim()) { no("each entry must be an object { kind, item_id, ticker, line }"); continue; }
    const mine = rows.filter((r) => r.kind === kind && r.item_id === id);
    const row = mine.find((r) => r.ticker === String(raw.ticker ?? "").toUpperCase()) ?? (mine.length === 1 && !(raw.ticker && kind === "coverage") ? mine[0] : null);
    if (!row) { no(`not in lines claim ${claimId}; send kind, item_id and ticker as the claim printed them`); continue; }
    at = { kind: row.kind, item_id: row.item_id, ...(row.ticker ? { ticker: row.ticker } : {}) };
    if (seen.has(lineKey(row))) { no("listed twice; send one line per item"); continue; }
    seen.add(lineKey(row));
    const line = squash(raw.line), fixed = FIXED.find(([re]) => re.test(line));
    const done = (state) => results.push({ ...at, state });
    if (row.state !== "claimed") {
      if (row.state === "line" ? row.line === line : fixed && ["nothing", "no_text"].includes(row.state)) done(row.state);
      else no(row.state === "refused" ? "already refused twice: the card keeps today's line" : "this item already has its answer", true);
      continue;
    }
    const printed = { ...JSON.parse(row.printed_json), headline: row.headline };
    const watch = fixed ? null : squash(squash(raw.watch).replace(/^watch\s*[:\u2013\u2014-]/i, "")) || null;
    // A refused line sent again with its dated line unchanged (a run that lost the answer) is refused again and costs nothing.
    if (printed.refused?.line === line && (printed.refused.watch ?? null) === watch) { no(`${printed.refused.why}. Rewrite it once`); continue; }
    const badWatch = watch ? checkWatch({ watch, printed }) : null;
    const bad = fixed ? null : checkLine({ line, printed, names: printed.names, cut: printed.cut, watch: badWatch ? null : watch });
    // The writer took the date out of the line for the dated line, so a refused dated line gets the one rewrite too. The
    // line itself is kept: the second time it is stored without a dated line, also when what came instead is refused.
    const final = row.tries + 1 >= MAX_TRIES, before = printed.refused;
    const lost = () => no("left this claim before the write; nothing was changed", true);
    if (bad && final && before?.good) {
      const left = `${bad}. The line sent before it is kept, without a dated line`;
      writes.push({ row, state: "line", tries: row.tries + 1, line: before.line, source: sourceOf(before.line, printed), out: () => results.push({ ...at, state: "line", watch_left_out: left }), lost });
      continue;
    }
    if (bad || (badWatch && !final)) {
      const why = !bad ? `the line is good, but not its dated line: ${badWatch}. Put the dated line right, or send none and keep the date in the line` : badWatch ? `${bad}; and its dated line: ${badWatch}` : bad;
      writes.push({ row, state: final ? "refused" : "claimed", tries: row.tries + 1, printed: JSON.stringify({ ...JSON.parse(row.printed_json), refused: { line, watch, why, ...(bad ? {} : { good: true }) } }), out: () => no(final ? `${why}. Refused twice: the card keeps today's line` : `${why}. Rewrite it once`, final) });
      continue;
    }
    // The state is what was on file, whichever of the two answers came.
    const state = !fixed ? "line" : printed.text ? "nothing" : "no_text";
    writes.push({ row, state, tries: row.tries, line: fixed ? null : line, watch: badWatch ? null : watch, source: fixed ? null : sourceOf(line, printed),
      out: () => results.push({ ...at, state, ...(badWatch ? { watch_left_out: badWatch } : {}) }), lost });
  }
  const stmts = writes.map(({ row, state, tries, line, watch, source, printed }) => env.DB.prepare(`UPDATE card_lines SET state = ?1, tries = ?2, line = ?3, watch = ?4, source = ?5, written_at = ?6,
      printed_json = CASE WHEN ?1 = 'claimed' THEN ?11 END
     WHERE kind = ?7 AND item_id = ?8 AND ticker = ?9 AND claim_id = ?10 AND state = 'claimed'`)
    .bind(state, tries, line ?? null, watch ?? null, source ?? null, state === "claimed" ? null : nowS, row.kind, row.item_id, row.ticker, claimId, printed ?? null));
  // All or nothing: a failure part-way through stores nothing, so a retry is safe.
  const out = stmts.length ? await env.DB.batch(stmts) : [];
  writes.forEach((w, i) => (out[i]?.meta?.changes || !w.lost ? w.out() : w.lost()));
  return json({ mode, accepted: results.length, rejected, results });
}

// --- Counts -------------------------------------------------------------------------------------------------
// GET /v1/admin/lines: counts only.
export async function linesCounts(env, { now = Date.now() } = {}) {
  const mode = cardLinesMode(env);
  if (mode === "off") return { mode };
  let due = 0;
  for (const kind of Object.keys(KINDS)) due += (await env.DB.prepare(dueCountSql(kind)).bind(since(now), nowIso(now)).first())?.n || 0;
  const by = new Map((await all(env, STATES_SQL)).map((r) => [r.state, r]));
  const n = (state) => by.get(state)?.n || 0;
  const last = [...by.values()].map((r) => r.last).filter(Boolean).sort().pop() ?? null;
  return { mode, watch: cardWatchOn(env), due, claimed: n("claimed"), accepted: n("line"), nothing_more: n("nothing"), no_text: n("no_text"), refused: n("refused"), last_write: last };
}
export const STATES_SQL = "SELECT state, COUNT(*) AS n, MAX(written_at) AS last FROM card_lines GROUP BY state";
