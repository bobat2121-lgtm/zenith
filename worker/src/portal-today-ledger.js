// Grade ledger GL-E1: the ways into the item record (/p/item) and the archive (/p/archive)
// from portal Today (/p/today), and the "Not shown here" line. Behind the secret
// LEDGER_TODAY, default unset (off); only the owner sets it.
//   "links": each Today card is followed by a "Grade history for this item" link to its
//     item page, "Elsewhere" gains an Archive link, and the near-miss strip's "more" link
//     points into the archive. No statement.
//   "1": the same, plus the "Not shown here" line: the graded rows of Today's window the
//     page does not show, by cause, and the rows of covered names left out at intake
//     before any grade. One more read per open (notShownSql), fail-open: an error prints
//     "count unavailable" and changes nothing else on the page.
//   Any other value is off: Today is byte for byte what it was.
// It hides nothing and moves nothing; the strip's compact cards get no record link.
// Read-only. Imports portal-html.js, lib.js and et.js only (the portal import rule, S18).
import { html } from "./portal-html.js";
import { HELD_SQL, universeSql } from "./lib.js";
import { etParts } from "./et.js";

// portal-today.js CARD_CAP (a test pins the two equal; importing it here would be a cycle).
const CARD_CAP = 150;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

// "all" for "1", "links" for "links", else "" (off). Exact values only.
export function ledgerMode(env) {
  const v = env?.LEDGER_TODAY;
  return v === "1" ? "all" : v === "links" ? "links" : "";
}

// The record link under one Today card (the portal-company.js pattern; itemCard is not edited).
export function recordLink(r) {
  const n = Number(r?.id);
  if (!Number.isInteger(n)) return "";
  return html`<p class="meta rec"><a href="${`/p/item?kind=coverage&id=${n}`}">Grade history for this item</a></p>`;
}

// The Archive entry of "Elsewhere".
export const archiveItem = () => html`<li><a href="/p/archive">Archive</a></li>`;

// The near-miss strip's "more" link: into the archive with a mode set, else lane C's own.
export function shelfMore(mode) {
  return mode
    ? { href: "/p/archive?band=borderline", text: "Every Borderline grade in the archive" }
    : { href: "/p/today?range=14d", text: "Borderline cards of the last 14 days (first 150 cards)" };
}

// Counts over Today's window (?1 start, ?2 end, exclusive), one cause per item, first match
// wins. 'card' and 'reject' are the rows Today's own card statement (cardsSql) returns. A row
// of a covered name left out before it was graded is counted too (muted_u, skipped_u, held_u),
// in the same pass over the same rows. shownBand is Today's band expression (SHOWN_BAND).
// Plan: idx_items_seen for the range, the grade by its primary key (Today's own access path).
// Segment views (segment: { shown, covered }): g is the grade the segment's view shows (segments.js
// segmentShownGradeSql) and tickers the segment's names. An item that is no card of this segment counts as
// 'outside' only when its primary grade's name is outside the whole covered universe (covered); a card of the
// other segment is not counted at all, since it shows in that segment's view.
export function notShownSql(tickers, muted, shownBand, segment = null) {
  const mute = typeof muted === "string" && muted
    ? `WHEN i.source_key IN ${muted} THEN (CASE WHEN g.id IS NULL THEN 'muted_u' ELSE 'muted' END)` : "";
  const outside = segment
    ? `(CASE WHEN gp.id IS NULL OR COALESCE(gp.ticker, i.ticker) IN ${universeSql(segment.covered)} THEN NULL ELSE 'outside' END)`
    : `(CASE WHEN g.id IS NULL THEN NULL ELSE 'outside' END)`;
  const from = segment
    ? `items i LEFT JOIN grades g ON g.id = ${segment.shown} LEFT JOIN grades gp ON gp.id = i.grade_id`
    : "items i LEFT JOIN grades g ON g.id = i.grade_id";
  return `SELECT SUM(CASE WHEN c.cause = 'outside' THEN 1 ELSE 0 END) AS outside, SUM(CASE WHEN c.cause = 'muted' THEN 1 ELSE 0 END) AS muted,
       SUM(CASE WHEN c.cause = 'skipped' THEN 1 ELSE 0 END) AS skipped, SUM(CASE WHEN c.cause = 'held' THEN 1 ELSE 0 END) AS held,
       SUM(CASE WHEN c.cause = 'duplicate' THEN 1 ELSE 0 END) AS duplicate, SUM(CASE WHEN c.cause = 'card' THEN 1 ELSE 0 END) AS cards,
       SUM(CASE WHEN c.cause = 'reject' THEN 1 ELSE 0 END) AS rejects,
       SUM(CASE WHEN c.cause = 'skipped_u' THEN 1 ELSE 0 END) AS skipped_ungraded, SUM(CASE WHEN c.cause = 'held_u' THEN 1 ELSE 0 END) AS held_ungraded,
       SUM(CASE WHEN c.cause = 'muted_u' THEN 1 ELSE 0 END) AS muted_ungraded
  FROM (SELECT CASE
          WHEN COALESCE(g.ticker, i.ticker) NOT IN ${universeSql(tickers)} THEN ${outside}
          ${mute}
          WHEN i.state = 'skipped' THEN (CASE WHEN g.id IS NULL THEN 'skipped_u' ELSE 'skipped' END)
          WHEN ${HELD_SQL("i.")} THEN (CASE WHEN g.id IS NULL THEN 'held_u' ELSE 'held' END)
          WHEN g.band = 'duplicate' THEN 'duplicate'
          WHEN ${shownBand} = 'reject' THEN 'reject'
          ELSE 'card' END AS cause
          FROM ${from}
         WHERE i.nm_first_seen >= ?1 AND i.nm_first_seen < ?2) c`;
}

let warned = false;
// The counts row, or null on any error (prepare, bind or read). Never throws.
export async function loadNotShown(db, tickers, muted, range, shownBand, segment = null) {
  try {
    const row = await db.prepare(notShownSql(tickers, muted, shownBand, segment)).bind(range.fromIso, range.toIso).first();
    return row && typeof row === "object" ? row : null;
  } catch (e) {
    if (!warned) { warned = true; console.warn("today: not-shown count unavailable", String(e?.message || e).slice(0, 200)); }
    return null;
  }
}

// The cards the page renders in its sections that were first seen in the window (the rows
// notShownSql counts) and are not graded Reject: a raised Reject, and a card raised in the
// range but first seen before it, are not counted; a raised card first seen in the window that
// T1's LIMIT cut (lane C adds it back) is.
export function shownFromWindow(sections, range, rowBand) {
  const from = range?.fromIso, to = range?.toIso;
  if (typeof from !== "string" || typeof to !== "string") return 0;
  let n = 0;
  for (const list of Object.values(sections || {})) {
    for (const r of list || []) {
      const seen = r?.nm_first_seen;
      if (typeof seen === "string" && seen >= from && seen < to && rowBand(r) !== "reject") n++;
    }
  }
  return n;
}

const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;
// The ET day the window starts on ("" when unknown): the archive is keyed on graded time.
function windowDay(range) {
  const ms = Date.parse(range?.fromIso || "");
  const day = Number.isFinite(ms) ? etParts(ms).date : "";
  return DAY_RE.test(day) ? day : "";
}

// notShownLine(counts, shown, range, { fold }): the "Not shown here" paragraph. counts: the row of
// loadNotShown, or null ("count unavailable"). shown: shownFromWindow. Only causes above 0
// are printed; the intake count is printed whenever it is above 0, also after "no graded
// card is hidden in this range". fold (DUP_FOLD, portal-today.js): duplicates sit under their
// originals or show on their own, and the line says so.
export function notShownLine(counts, shown, range, { fold = false } = {}) {
  const day = windowDay(range);
  const links = html` · <a href="${day ? `/p/archive?from=${day}` : "/p/archive"}">See every grade in the archive</a> · <a href="${
    day ? `/p/archive?pipeline=aux&from=${day}` : "/p/archive?pipeline=aux"}">Auxiliary grades</a>`;
  if (!counts) return html`<p class="meta notshown">Not shown here: count unavailable${links}</p>`;
  const n = (k) => Math.max(0, Math.trunc(Number(counts[k])) || 0);
  const c = { duplicate: n("duplicate"), skipped: n("skipped"), held: n("held"), muted: n("muted"), outside: n("outside") };
  const beyond = Math.max(0, n("cards") - (Math.trunc(Number(shown)) || 0));
  const u = { skipped: n("skipped_ungraded"), held: n("held_ungraded"), muted: n("muted_ungraded") };
  const graded = [
    c.duplicate ? `${count(c.duplicate, "duplicate", "duplicates")}${fold ? " (under their originals or shown on their own)" : ""}` : "",
    c.skipped ? `${c.skipped} graded but skipped` : "",
    c.held ? `${c.held} graded but held` : "",
    c.muted ? count(c.muted, "from a muted source", "from muted sources") : "",
    c.outside ? count(c.outside, "for a name no longer covered", "for names no longer covered") : "",
    beyond ? `${beyond} beyond the ${CARD_CAP}-card cap` : "",
  ].filter(Boolean);
  const intake = u.skipped + u.held + u.muted;
  const intakeText = intake ? `${intake} left out at intake (${[
    u.skipped ? `${u.skipped} skipped` : "",
    u.held ? `${u.held} held` : "",
    u.muted ? count(u.muted, "from a muted source", "from muted sources") : "",
  ].filter(Boolean).join(", ")})` : "";
  const text = [graded.length ? graded.join(", ") : "no graded card is hidden in this range", intakeText].filter(Boolean).join(" · ");
  return html`<p class="meta notshown" data-duplicate="${c.duplicate}" data-skipped="${c.skipped}" data-held="${c.held}" data-muted="${c.muted}" data-outside="${c.outside}" data-beyond="${beyond}" data-skipped-ungraded="${u.skipped}" data-held-ungraded="${u.held}" data-muted-ungraded="${u.muted}">Not shown here: ${text}${links}</p>`;
}
