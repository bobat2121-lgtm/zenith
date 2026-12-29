// Portal (phase 3 PR-PA3): the Today view, /p/today.
// Sections, top to bottom: the range and update time; one status line (grader
// health from the newest runs, the coverage queue as /v1/ops counts it); Leads,
// Digest, Borderline and Waiting for a grade (up to 150 cards with label forms,
// grouped by the band /v1/feed shows: an undated stored lead shows as Digest);
// rejects as a count, or up to 50 cards with ?rejects=1; the covered names with
// no card at 60 or more in the range; sheet catalysts for the next 7 days; links
// to the other views.
// Reads: three statements per open (T1 cards, T2 queue, T3 runs). Rejects come in
// T1, sorted last, and are counted and cut in memory, so there is no second card
// statement. The quiet list and the calendar are computed in memory (0 rows).
// The mute fragment arrives as vctx.muted (index.js passes tuning.js MUTED_SQL),
// so this module never imports tuning.js (the portal import rule, S18).
// Grade ledger GL-E1 (portal-today-ledger.js), LEDGER_TODAY unset: off. "links": a record link under each
// card and an Archive link (no statement); "1": also the "not shown" line (one more).
// DUP_FOLD (dup-fold.js; on unless "off"): one more statement (T6) after the others: the duplicates of the
// page's cards fold under each card in a <details class="dups"> block, and a duplicate first seen in the range
// whose original cannot carry it shows in "Duplicates shown on their own", after Borderline. T1 is unchanged; a
// T6 failure gives the page without the fold.
// Owner grades (owner-grades.js), OWNER_GRADES=on only: T1 and T4 add the latest label's owner_score, and a card the
// owner graded 30 or more moves to the section of max(its lifted score, its label's rank, the grade), never lower.
// Segment filter (portal-segment.js; SEGMENT_FILTER honoured unless "off"): ?segment=physical_ai or ai_apps narrows
// the covered tickers before every statement, so the 150-card cap, the quiet list, the queue line and the calendar
// are that segment's own; chips under the range switch segments. All (no parameter) is the page as it was, with
// the chips added only when SEGMENT_FILTER is "on".
import { html, parseRange, rangeControl, tickerHref, decoded } from "./portal-html.js";
import { cardFor } from "./portal-look-cards.js";
import { denied } from "./portal-stub.js";
import { HELD_SQL, universeSql, movedOffSql } from "./lib.js";
import { etParts, fmtEt, fmtDay, fmtAge } from "./et.js";
import { briefCatalysts } from "./calendar.js";
import { CALENDAR } from "./calendar.generated.js";
import { expectedEvery, graderStatus, openGap } from "./grader-health.js";
// Grade ledger lane C: a raised card moves to its placed section (one more statement, T4; RAISE_OWN_CARD=off: none).
import { raiseOn, raiseWarnOnce } from "./raise.js";
// The near-miss strip ("Just below your line", GL-C3) was removed (owner, 2026-12-02): no statement, no section.
import { raisedSql, placeToday } from "./portal-raise.js";
import { andLive, labelRemoveOn } from "./label-live.js"; // LABEL_REMOVE: removed labels skipped; the Remove label control
import { ledgerMode, recordLink, archiveItem, loadNotShown, notShownLine, shownFromWindow } from "./portal-today-ledger.js";
// Grade ledger GL-C5, RAISE_LIFT=on only: a lifted card moves to its placed section with a badge (two label reads, cached).
import { liftOn, loadLift } from "./lift.js";
// DUP_FOLD: duplicates under their original (dup-fold.js).
import { dupFoldOn } from "./view-switches.js";
import { addLines } from "./current-lines.js"; // CARD_LINES=on: one read, the lines of the cards shown
import { dupGuardSql, shownDupSql, groupFolds, foldOf, readRows, DUP_CHECK_TEXT } from "./dup-fold.js";
import { viewSegment, segmentChips, segmentParam } from "./portal-segment.js";
import { ALL, SEGMENT_LABEL, segmentShownGradeSql } from "./segments.js";
// Earnings summaries (EARNINGS=summarize only): the band of recent results first in the body, the view's last read.
import { todayEarnings } from "./portal-earnings.js";

export const TODAY_MAX_DAYS = 14;
export const T1_LIMIT = 400;      // one statement, rejects included (sorted last)
export const CARD_CAP = 150;      // non-reject cards shown
export const REJECT_CAP = 50;     // reject cards shown with ?rejects=1
export const QUIET_MIN = 60;      // a name is quiet with no card at this score or more
export const COMING_DAYS = 7;
const COMING_CAP = 40;
const RUNS_WINDOW = 11;           // the cadence window ops() uses
const MIN_MS = 60_000;
const PATH = "/p/today";

// The band /v1/feed shows (index.js feed): an undated stored lead is a Digest.
const SHOWN_BAND = "CASE WHEN g.band = 'lead' AND i.published IS NULL THEN 'digest' ELSE g.band END";

// shown: the SQL id of the grade each item shows (All: its primary grade; a segment view: segments.js
// segmentShownGradeSql, so an item graded for names in both segments is a card in both).
// live (LABEL_REMOVE on, the default): both label subqueries skip a removed label row, so the owner grade always
// belongs to the label shown.
export function cardsSql(tickers, muted, { owner = false, shown = "i.grade_id", live = true } = {}) {
  const L = andLive(live, "f", "coverage");
  const mute = typeof muted === "string" && muted ? `AND i.source_key NOT IN ${muted}` : "";
  // OWNER_GRADES=on only: the latest label's owner grade, the same subquery as the label's.
  const ownerCol = owner ? `,
       (SELECT f.owner_score FROM feedback f WHERE f.item_id = i.id AND f.ticker = COALESCE(g.ticker, i.ticker)${L} ORDER BY f.id DESC LIMIT 1) AS owner_score` : "";
  return `SELECT i.id, i.ticker, i.title, i.url, i.source_key, i.role, i.state, i.nm_first_seen, i.published,
       g.ticker AS grade_ticker, g.score, ${SHOWN_BAND} AS band, g.why, g.note_hook, g.event_type, g.read_source,
       (SELECT f.label FROM feedback f WHERE f.item_id = i.id AND f.ticker = COALESCE(g.ticker, i.ticker)${L} ORDER BY f.id DESC LIMIT 1) AS label${ownerCol}
  FROM items i LEFT JOIN grades g ON g.id = ${shown}
 WHERE i.nm_first_seen >= ?1 AND i.nm_first_seen < ?2 AND i.state != 'skipped' AND NOT ${HELD_SQL("i.")}
   AND (g.band IS NULL OR g.band != 'duplicate') AND COALESCE(g.ticker, i.ticker) IN ${universeSql(tickers)}
   ${mute}
 ORDER BY CASE ${SHOWN_BAND} WHEN 'lead' THEN 0 WHEN 'digest' THEN 1 WHEN 'borderline' THEN 2 WHEN 'reject' THEN 4 ELSE 3 END,
          g.score DESC, i.id DESC
 LIMIT ${T1_LIMIT}`;
}

// Exactly /v1/ops backlog.coverage_pending (waiting) and coverage_held (held): no role filter.
const queueSql = (tickers) => `SELECT SUM(CASE WHEN ${HELD_SQL()} THEN 0 ELSE 1 END) AS waiting,
       SUM(CASE WHEN state = 'pending' AND ${HELD_SQL()} THEN 1 ELSE 0 END) AS held,
       MIN(CASE WHEN ${HELD_SQL()} THEN NULL ELSE COALESCE(released_at, ingested_at) END) AS oldest
  FROM items WHERE state IN ('pending','claimed') AND ticker IN ${universeSql(tickers)}`;

const RUNS_SQL = `SELECT started_at, last_seen_at FROM runs ORDER BY started_at DESC LIMIT ${RUNS_WINDOW}`;

// T6 (DUP_FOLD): two arms of the same columns, each LIMIT DUPS_LIMIT. "fold": the shown duplicates of the page's
// cards (?3, a JSON list of their ids as text; plan idx_grades_dup_of). "alone": the duplicates first seen in the
// range (?1, ?2) whose original cannot carry them (the guard word is the alone column; plan
// idx_grades_band_graded, band and graded_at). Both keep Today's own hides for the duplicate's own row.
export const DUPS_LIMIT = 401;
// wide (phase 5): the wide-net keys as an SQL list (vctx.wide; index.js passes records.js wideNetListSql), for
// the guard's target_wide, as the feeds pass them; absent, the text is as before.
export function dupsSql(tickers, muted, wide, live = true) {
  const o = { pipeline: "coverage", g: "g", d: "i", universe: universeSql(tickers), muted, wide };
  const guard = dupGuardSql(o);
  const label = `(SELECT f.label FROM feedback f WHERE f.item_id = i.id AND f.ticker = COALESCE(g.ticker, i.ticker)${andLive(live, "f", "coverage")} ORDER BY f.id DESC LIMIT 1)`;
  const cols = (arm, lbl) => `'${arm}' AS arm, g.dup_of AS of_id, i.id, i.id AS item_id, g.id AS grade_id, COALESCE(g.ticker, i.ticker) AS ticker,
       g.ticker AS grade_ticker, i.title, i.url, i.source_key, i.role, i.nm_first_seen, i.nm_first_seen AS first_seen, i.published, g.score,
       ${SHOWN_BAND} AS band, g.why, g.note_hook, g.event_type, g.read_source, ${lbl} AS label, NULLIF(${guard}, '') AS alone`;
  return `SELECT * FROM (SELECT ${cols("fold", "NULL")}
  FROM grades g JOIN items i ON i.id = g.item_id
 WHERE g.dup_of IN (SELECT value FROM json_each(?3)) AND +g.band = 'duplicate' AND ${shownDupSql(o)} AND NOT ${movedOffSql("i")}
 ORDER BY g.dup_of, g.id DESC LIMIT ${DUPS_LIMIT})
UNION ALL
SELECT * FROM (SELECT ${cols("alone", label)}
  FROM grades g INDEXED BY idx_grades_band_graded CROSS JOIN items i ON i.id = g.item_id
 WHERE g.band = 'duplicate' AND g.graded_at >= ?1 AND i.nm_first_seen >= ?1 AND i.nm_first_seen < ?2 AND ${shownDupSql(o)}
   AND NULLIF(${guard}, '') IS NOT NULL AND NOT ${movedOffSql("i")}
 ORDER BY i.nm_first_seen DESC, i.id DESC LIMIT ${DUPS_LIMIT})`;
}

// T6 read: { folds (dup-fold.js groupFolds), alone (rows), aloneMore }, or null on any error.
async function loadDups(db, tickers, muted, range, ids, wide, live = true) {
  const rows = await readRows(db, dupsSql(tickers, muted, wide, live), [range.fromIso, range.toIso, JSON.stringify(ids.map(String))], "today");
  if (!rows) return null;
  const fold = rows.filter((r) => r.arm === "fold"), alone = rows.filter((r) => r.arm === "alone");
  return { folds: groupFolds(fold.slice(0, DUPS_LIMIT - 1)), alone: alone.slice(0, DUPS_LIMIT - 1), aloneMore: alone.length >= DUPS_LIMIT };
}

// The fold block under one card: how many, the newest few as links to their item pages.
function dupsBlock(f, id, now) {
  const line = (d) => {
    const seen = Date.parse(d.first_seen || "");
    const facts = [d.source_key || "", Number.isFinite(seen) ? `${fmtAge(now - seen)} ago` : "", d.alone ? "also shown on its own" : ""].filter(Boolean);
    return html`<li><a href="${`/p/item?kind=coverage&id=${Number(d.item_id)}`}">${decoded(d.title || "(untitled)")}</a>${facts.length ? ` · ${facts.join(" · ")}` : ""}</li>`;
  };
  return html`<details class="dups"><summary>${plural(f.n, "duplicate")} of this card</summary><ul class="names">${f.items.map(line)}</ul>${
    f.more ? html`<p class="meta">${f.n - f.items.length} more on <a href="${`/p/item?kind=coverage&id=${Number(id)}`}">this item's page</a>.</p>` : ""}</details>`;
}

// Grader health as ops() computes it: the cadence from the newest runs by start,
// and `last` = the greatest last_seen_at among them.
export function graderLine(runs, now, env = {}) {
  const every = expectedEvery(runs, env);
  let last = null;
  for (const r of runs || []) if (!last || String(r.last_seen_at) > String(last.last_seen_at)) last = r;
  const status = graderStatus(last?.last_seen_at, now, every);
  const seen = Date.parse(last?.last_seen_at || "");
  return {
    status,
    every,
    last_seen_min: Number.isFinite(seen) ? Math.round((now - seen) / MIN_MS) : null,
    gap: openGap(last, now, every),
  };
}

const ROW_BAND = (r) => (r.band === "lead" || r.band === "digest" || r.band === "borderline" || r.band === "reject" ? r.band : "waiting");
const SECTIONS = [["lead", "Leads"], ["digest", "Digest"], ["borderline", "Borderline"], ["waiting", "Waiting for a grade"]];

// Splits T1's rows: up to CARD_CAP non-reject cards in order, the reject count,
// up to REJECT_CAP reject cards, and whether LIMIT was hit.
export function splitRows(rows) {
  const cards = [], rejects = [];
  let nonReject = 0;
  for (const r of rows) {
    if (ROW_BAND(r) === "reject") rejects.push(r);
    else { nonReject++; if (cards.length < CARD_CAP) cards.push(r); }
  }
  return { cards, nonReject, rejectCount: rejects.length, rejectCards: rejects.slice(0, REJECT_CAP), hitLimit: rows.length >= T1_LIMIT };
}

// Covered names with no card scoring QUIET_MIN or more among the rows.
export function quietNames(rows, tickers) {
  const loud = new Set();
  for (const r of rows) if (Number(r.score) >= QUIET_MIN) loud.add(r.grade_ticker || r.ticker);
  return (tickers || []).filter((t) => !loud.has(t));
}

function todayHref(range, { rejects = false, segment = null } = {}) {
  const p = new URLSearchParams();
  if (range.key === "custom") { p.set("start", range.start); p.set("end", range.end); } else p.set("range", range.key);
  if (rejects) p.set("rejects", "1");
  if (segment) p.set("segment", segment);
  return `${PATH}?${p}`;
}

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// setup, idle: the words of a copy that is not ready, or whose grader never ran (copy-setup.js). Its strip does not call the
// grader down; one that was seen is told as it is, unless the copy has no rubric.
function statusStrip(g, q, now, { setup, idle }) {
  if (idle && setup) return html`<p class="meta strip" data-grader="setup">Not grading yet. Grading starts once news comes in.</p>`;
  const grader = [`Grader ${g.status}`,
    g.last_seen_min === null ? "never seen" : `last seen ${g.last_seen_min} min ago`,
    g.gap ? `gap ${g.gap.minutes} min, about ${plural(g.gap.missed_runs, "run")} missed` : "",
    `runs every ${g.every} min`].filter(Boolean).join(" · ");
  const oldest = Date.parse(q.oldest || "");
  const queue = [`${q.waiting} waiting for a grade`, idle ? "" : `${q.held} held for the daily budget`,
    q.waiting > 0 && Number.isFinite(oldest) ? `oldest ${fmtAge(now - oldest)} ago` : ""].filter(Boolean).join(" · ");
  if (idle) return html`<p class="meta strip" data-grader="setup">Not grading yet: the grader has not run for the first time.<br>${queue}</p>`;
  return html`<p class="meta strip" data-grader="${g.status}" data-last-min="${g.last_seen_min ?? ""}" data-gap-min="${g.gap ? g.gap.minutes : ""}" data-every="${g.every}" data-waiting="${q.waiting}" data-held="${q.held}">${grader}<br>${queue}</p>`;
}

function rejectLine(split, range, showRejects, segment = null) {
  const { rejectCount: n, hitLimit } = split;
  const count = hitLimit ? (n > 0 ? `At least ${plural(n, "reject")}` : "Rejects: not counted for this range") : n ? plural(n, "reject") : "No rejects in this range";
  if (showRejects) return html`<p class="meta rejects">${count} · <a href="${todayHref(range, { segment })}">Hide rejects</a></p>`;
  return html`<p class="meta rejects">${count}${n > 0 || hitLimit ? html` · <a href="${todayHref(range, { rejects: true, segment })}">Show rejects</a>` : ""}</p>`;
}

function comingUp(tickers, now, setup) {
  const today = etParts(now).date;
  const set = new Set(tickers || []);
  const list = briefCatalysts(CALENDAR, today, COMING_DAYS).filter((e) => set.has(e.ticker));
  const shown = list.slice(0, COMING_CAP);
  const items = shown.map((e) => {
    const t = tickerHref(e.ticker);
    return html`<li><span class="when">${fmtDay(e.start)}</span> ${t ? html`<a href="${t}">${e.ticker}</a>` : e.ticker}: ${e.approx ? "about: " : ""}${e.text}</li>`;
  });
  return html`<h2>Coming up (7 days)</h2>
${shown.length ? html`<ul class="coming">${items}</ul>` : html`<p class="empty">${setup ? "Nothing yet: the list of companies is not in." : "Nothing on the company sheets for the next 7 days."}</p>`}${
  list.length > shown.length ? html`<p class="meta">${plural(list.length - shown.length, "more entry", "more entries")} in the full calendar.</p>` : ""}
<p><a href="/p/brief">Full calendar</a></p>`;
}

export async function todayView(vctx) {
  if (vctx?.auth?.ok !== true) return denied("today");
  const { env, url, now, muted, wide } = vctx, setup = vctx.setup === "list";
  // The segment's covered tickers (All: vctx.tickers as given); every read below uses them.
  const seg = viewSegment(vctx);
  const { tickers } = seg;
  const segP = segmentParam(seg);
  // The grade each item shows: All, its primary grade (the statements as they were); a segment, that segment's
  // grade (segmentShownGradeSql), so a card graded for names in both segments is in both views.
  const shown = seg.segment === ALL ? "i.grade_id" : segmentShownGradeSql(universeSql(tickers));
  // The not-shown line counts a card of the other segment as neither shown here nor outside coverage.
  const covered = vctx.tickers || [];
  const range = parseRange(url, { now, def: "today", maxDays: TODAY_MAX_DAYS });
  const showRejects = url.searchParams.get("rejects") === "1";
  const db = env.DB;
  const ledger = ledgerMode(env);
  const on = raiseOn(env);
  // Owner grades: OWNER_GRADES exactly "on" (owner-grades.js ownerGradesOn, written inline as lift.js does).
  let owner = env?.OWNER_GRADES === "on";
  const live = labelRemoveOn(env);
  const t1 = (own) => db.prepare(cardsSql(tickers, muted, { owner: own, shown, live })).bind(range.fromIso, range.toIso).all();
  const [rowsRes, queue, runsRes, raisedRes] = await Promise.all([
    // Fail-open (owner grades only): if T1 with the owner_score column fails, T1 again without it and no owner placement.
    owner ? (async () => t1(true))().catch((e) => { raiseWarnOnce("today", e); owner = false; return t1(false); }) : t1(false),
    db.prepare(queueSql(tickers)).first(),
    db.prepare(RUNS_SQL).all(),
    // Fail-open: a T4 failure (in prepare, bind or all) regroups the range's own cards only.
    on ? Promise.resolve().then(() => db.prepare(raisedSql(tickers, muted, { owner, shown, live })).bind(range.fromIso, range.toIso).all())
      .catch((e) => { raiseWarnOnce("today", e); return null; }) : null,
  ]);
  const lift = liftOn(env) ? await loadLift(env, { now }).catch(() => null) : null;
  const rows = rowsRes?.results || [];
  const q = { waiting: Number(queue?.waiting) || 0, held: Number(queue?.held) || 0, oldest: queue?.oldest || null };
  const g = graderLine(runsRes?.results || [], now, env);
  const placed = placeToday(rows, raisedRes?.results || [], { on, rowBand: ROW_BAND, splitRows, limit: T1_LIMIT, lift, owner });
  const split = placed.split;
  const returnTo = todayHref(range, { rejects: showRejects, segment: segP });
  const draw = cardFor(vctx.look);
  const card = (r, more) => draw(r, { kind: "coverage", now, returnTo, extra: placed.extraOf(r), grade: vctx.grade ?? null, remove: vctx.remove === true, ...more });
  const cardL = ledger ? (r) => html`${card(r)}${recordLink(r)}` : (r) => card(r);

  const groups = SECTIONS.map(([band, label]) => [label, placed.sections[band] || []]).filter(([, list]) => list.length);
  // Rejects sort last in T1, so a reject among the rows means every non-reject row came back
  // (T1's own rows: a raised Reject that moved out of the reject count still came back).
  const t1Reject = rows.some((r) => ROW_BAND(r) === "reject");
  const capped = split.nonReject > split.cards.length
    ? html`<p class="meta">Showing the first ${split.cards.length} of ${split.hitLimit && !t1Reject ? "at least " : ""}${split.nonReject} cards${placed.moved ? html`, plus ${placed.moved} raised by you` : ""}${placed.lifted ? html`, plus ${placed.lifted} lifted by your tuning` : ""}; pick a shorter range for the rest.</p>` : "";
  const quiet = quietNames(rows, tickers).map((t) => [t, tickerHref(t)]).filter(([, h]) => h);
  // DUP_FOLD: T6 after the others (it needs the page's cards); null (off, or any error) leaves the page as it was.
  const shownCards = [...Object.values(placed.sections).flat(), ...(showRejects ? split.rejectCards : [])];
  const dups = dupFoldOn(env) ? await loadDups(db, tickers, muted, range, shownCards.map((r) => r.id), wide, live) : null;
  await addLines(env, [...shownCards, ...(dups?.alone ?? [])], "coverage");
  // The newer look: the record link and the copies stand inside the card.
  const cardIn = (r) => { const f = dups ? foldOf(dups.folds, r.id) : null; return card(r, { under: ledger ? recordLink(r) : "", copies: f ? dupsBlock(f, r.id, now) : "" }); };
  const cardF = vctx.look === true ? cardIn : dups ? (r) => { const f = foldOf(dups.folds, r.id); return html`${cardL(r)}${f ? dupsBlock(f, r.id, now) : ""}`; } : cardL;
  const aloneCard = (r) => html`${draw(r, { kind: "coverage", now, returnTo, extra: { badges: [r.alone === "target_wide" ? "duplicate of a wide-net copy" : "duplicate of a card not shown"],
    meta: [`shown on its own: ${DUP_CHECK_TEXT[r.alone] || r.alone}`] }, grade: vctx.grade ?? null, remove: vctx.remove === true })}${ledger ? recordLink(r) : ""}`;
  const aloneSection = dups?.alone.length ? html`<h2>Duplicates shown on their own</h2>
<p class="meta">Each was graded a duplicate of a card this page cannot show under it.</p>${dups.alone.map(aloneCard)}${
  dups.aloneMore ? html`<p class="meta">More may exist in this range: pick a shorter range.</p>` : ""}` : "";
  const shownSections = groups.length ? groups.map(([label, list]) => html`<h2>${label}</h2>${list.map(cardF)}`) : [html`<p class="empty">No cards in this range.</p>`];
  if (aloneSection) shownSections.splice(groups.length ? groups.filter(([label]) => label !== "Waiting for a grade").length : 1, 0, aloneSection);
  // The not-shown read runs after T6, so it stays the statement just before the view counter.
  const hidden = ledger === "all" ? await loadNotShown(db, tickers, muted, range, SHOWN_BAND,
    seg.segment === ALL ? null : { shown, covered }) : null;
  const band = await todayEarnings(vctx, { range, tickers });

  const rangeKeep = range.key === "custom" ? { start: range.start, end: range.end } : { range: range.key };
  const chips = segmentChips(seg, PATH, { ...rangeKeep, rejects: showRejects ? "1" : null });
  const segEmpty = seg.segment !== ALL && !tickers.length
    ? html`<p class="empty">No ${SEGMENT_LABEL[seg.segment]} name is in the covered universe yet.</p>
` : "";
  const body = html`${band}<p class="meta">${range.label} · Updated ${fmtEt(now, { day: false })}</p>
${rangeControl(range, PATH, TODAY_MAX_DAYS, { rejects: showRejects ? "1" : null, segment: segP })}
${chips}${segEmpty}${statusStrip(g, q, now, vctx)}
${shownSections}
${capped}${placed.more_raised ? html`<p class="meta">More raised cards may exist in this range: pick a shorter range.</p>` : ""}
${rejectLine(split, range, showRejects, segP)}${ledger === "all" ? notShownLine(hidden, shownFromWindow(placed.sections, range, ROW_BAND), range, { fold: Boolean(dups) }) : ""}
${showRejects && split.rejectCards.length ? html`<h2>Rejects</h2>${split.rejectCards.map(cardF)}` : ""}
<h2>Quiet in this range</h2>
${quiet.length ? html`<p class="meta">No card at ${QUIET_MIN} or more.</p><ul class="names quiet">${quiet.map(([t, h]) => html`<li><a href="${h}">${t}</a></li>`)}</ul>`
    : segEmpty ? html`<p class="empty">No covered names in this segment.</p>` : setup ? html`<p class="empty">No companies on the list yet.</p>` : html`<p class="empty">Every covered name has a card at ${QUIET_MIN} or more.</p>`}
${comingUp(tickers, now, setup)}
<h2>Elsewhere</h2>
<ul class="names"><li><a href="/p/competitors">Competitors</a></li><li><a href="/p/industry">Industry</a></li><li><a href="/p/rare">Rare finds</a></li>${ledger ? archiveItem() : ""}</ul>`;
  return { title: "Today", active: "today", body };
}
