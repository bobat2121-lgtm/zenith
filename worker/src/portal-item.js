// Portal (grade ledger GL-B2): the item page, /p/item?kind=coverage|aux&id=<n>. One VIEWS line
// and one ROUTES line in portal.js. The data is item-record.js loadItemRecord (the object
// GET /v1/item returns); this module only renders it. Top to bottom:
//   1. the card, built from the current grade with the label form (itemCard), so labels work here;
//      when the item is hidden from For You and Today, one fixed sentence above it says why and
//      that a label does not show it. A dropped ticker's item gets a plain card with no form.
//   2. Grades (N): every grade of both pipelines, newest first, with status, rubric version,
//      model, run and time, and what it was made from: one fixed sentence for the trust level of
//      its input stamp and, where the level allows a quote, a <details> block with at most 600
//      characters of the text, its length and the short hash. With FULL_WHY on, a grade whose stored why keeps only
//      the first 400 characters of the grader's note adds a <details> block with the full note (item-record.js why_full).
//   3. Labels (N): every label of both pipelines, newest first.
//   4. Record: state, gate, times, the stored text now (a 420-character snippet), the headline,
//      story copies, items graded as duplicates of this one, audit lines; the current state only.
// Every database string goes through `html` interpolation and every URL through safeHref; item
// links are built from integers. Existing classes only; no style, no script, no table. The view
// fails closed (403, no statement) unless vctx.auth?.ok === true, and a bad id makes no statement.
// Imports portal-html.js, portal-stub.js, et.js, item-record.js and grade-current.js only (S18).
import { html, safeHref, tickerHref, decoded } from "./portal-html.js";
import { cardFor } from "./portal-look-cards.js";
import { denied } from "./portal-stub.js";
import { fmtEt } from "./et.js";
import { loadItemRecord, parseItemQuery, QUOTED_LEVELS, dupFoldOn, DUP_CHECK_TEXT, fullWhyOn, moreViewOn, checksPageOn, routeNamedOn, labelRemoveOn } from "./item-record.js"; // DUP_FOLD, FULL_WHY, MORE_VIEW, CHECKS_PAGE: the switches, the guard words
import { ledgerUniverse } from "./grade-current.js";
import { readsPart } from "./portal-item-reads.js"; // MORE_VIEW: what the grader read with more
import { documentsPart, leftOutPart } from "./portal-item-text.js"; // document store (DOC_STORE), cut record (CUT_MANIFEST)
import { checksPart } from "./portal-item-checks.js"; // CHECKS_PAGE: check results, after the shadow
import { itemEarnings } from "./portal-earnings.js"; // EARNINGS=summarize only: a release's "Results summary" after Grades

const PATH = "/p/item";
const NOT_FOUND = { title: "Item", active: "", body: html`<p class="empty">No such item.</p>`, status: 404 };
// The hidden_by words as the page says them.
const HIDE_TEXT = { duplicate: "duplicate", held: "held for the daily budget", muted_source: "muted source", covered: "covered name",
  not_covered: "no longer covered" };
export const HIDDEN_LEAD = "This card is hidden from For You and Today";
export const HIDDEN_LABEL = "A label here is recorded and teaches the grader; it does not show the card.";
export const NO_STAMP = "No input stamp recorded for this grade.";
// The sentence for each input level (item-record.js `input.level`). A level not listed reads NO_STAMP.
const BEFORE = "Graded before records began.";
export const INPUT_TEXT = {
  served: "What the grader was given, recorded when it was served.",
  served_late: "Recorded when it was served; tied to this grade by the daily check.",
  probable_title: `${BEFORE} Most likely graded on the title only.`,
  probable_unchanged: (on) => `${BEFORE} Probable input: the stored text as it stood on ${on}. Not a record of what was served.`,
  probable_feed: (on) => `${BEFORE} Probable input: the stored text as it stood on ${on}. Not a record of what was served.`,
  changed_after: `${BEFORE} The stored text was fetched after this grade, so what the grader saw is not known.`,
};
export const INPUT_SUMMARY = { served: "What the grader was given", probable: "Probable input" };
// The quote is the text as it was served, word for word: HTML codes in it are not decoded.
// No quote: NO_EXCERPT when the stamp records an input with no excerpt (a hash and 0 characters; a
// coverage item may still have carried its AUTONOMY LINES block, so the page never says "title only");
// TEXT_NOT_STORED when the record says text was given (chars > 0) but its copy is missing, or the
// input row itself is gone.
export const NO_EXCERPT = "No excerpt was given with this item.";
export const TEXT_NOT_STORED = "The text of this input is not stored, so it cannot be quoted.";
export const TEXT_SUMMARY = "Stored text now. Not tied to a grade until input stamps exist.";
export const STATE_NOTE = "State changes are not recorded yet: this is the current state only.";

export const itemHref = (kind, id) => `${PATH}?kind=${kind === "aux" ? "aux" : "coverage"}&id=${Number(id)}`;
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const when = (s) => {
  const ms = Date.parse(s || "");
  return Number.isFinite(ms) ? fmtEt(ms) : String(s ?? "");
};
const list = (v) => (Array.isArray(v) ? v : []);
const filled = (parts) => parts.filter((s) => typeof s === "string" && s !== "");

function hiddenReasons(rec) {
  return rec.hidden_by.map((w) => (w === "skipped" ? `skipped: ${rec.now.skip_reason || "no reason"}` : HIDE_TEXT[w] || w));
}

// The one fixed paragraph above the card when the item is hidden. A dropped ticker's card has no
// label form, so the sentence about labels is left out there.
function hiddenLine(rec, withForm) {
  if (!rec.hidden_by.length) return "";
  return html`<p class="meta hid">${HIDDEN_LEAD} (${hiddenReasons(rec).join(", ")}).${withForm ? ` ${HIDDEN_LABEL}` : ""}</p>`;
}

function cardBadges(rec, current) {
  const b = [];
  if (rec.now.state === "skipped") b.push(`skipped: ${rec.now.skip_reason || "no reason"}`);
  if (rec.now.held) b.push("held");
  if (rec.now.muted_source) b.push("muted source");
  // Only a pending or claimed row is ever claimed for a grade (claimable.js); a skipped row is not waiting.
  if (!current && (rec.now.state === "pending" || rec.now.state === "claimed")) b.push("waiting for a grade");
  if (rec.hidden_by.includes("duplicate")) b.push("duplicate");
  if (rec.hidden_by.includes("covered")) b.push("covered");
  return b;
}

// The latest label on the card's grade: the item's own ticker (coverage) or the item (aux).
// The label in force on the card: the newest label not removed (LABEL_REMOVE marks removed_at; off, none is).
const cardLabel = (rec) => (rec.kind === "aux" ? rec.labels.find((f) => !f.removed_at)
  : rec.labels.find((f) => !f.removed_at && (f.ticker === rec.item.ticker || f.ticker == null)))?.label ?? null;

function theCard(rec, ctx) {
  const current = rec.grades.find((g) => g.grade_id === rec.now.current_grade_id) || null;
  const it = rec.item;
  if (rec.kind === "coverage" && !it.in_universe) {
    const href = safeHref(it.url);
    const title = decoded(it.title || it.headline || "(untitled)");
    return html`${hiddenLine(rec, false)}<article class="card" id="i${rec.item_id}">
<div class="top"><span class="tk">${it.ticker || ""}</span>${current?.score == null ? "" : html`<span class="score">${current.score}</span>`}${
  current?.band ? html`<span class="band">${current.band}</span>` : ""}<span class="badge">no longer covered</span></div>
<h3>${href ? html`<a href="${href}" target="_blank" rel="noopener noreferrer">${title}</a>` : title}</h3>
<p class="meta">${filled([it.source_key || "", it.first_seen ? `first seen ${when(it.first_seen)}` : ""]).join(" · ")}</p>
</article>`;
  }
  const row = rec.kind === "aux"
    ? { id: rec.item_id, entity_name: current?.entity || it.entity_name, entity_key: it.entity_key, status: it.status, title: it.title, headline: it.headline, url: it.url,
      score: current?.score, band: current?.band, event_type: current?.event_type, why: current?.why, source_key: it.source_key,
      nm_first_seen: it.first_seen, read_source: current?.read_source, label: cardLabel(rec) }
    : { id: rec.item_id, ticker: it.ticker, grade_ticker: current?.ticker || it.ticker, title: it.title, headline: it.headline, url: it.url,
      score: current?.score, band: current?.band, event_type: current?.event_type, why: current?.why, note_hook: current?.note_hook,
      role: it.role, source_key: it.source_key, nm_first_seen: it.first_seen, read_source: current?.read_source, label: cardLabel(rec) };
  return html`${hiddenLine(rec, true)}${ctx.card(row, { kind: rec.kind, now: ctx.now, returnTo: itemHref(rec.kind, rec.item_id),
    extra: { badges: cardBadges(rec, current) }, grade: ctx.grade, remove: ctx.remove === true })}`;
}

function tickerTag(t, ctx) {
  const h = typeof t === "string" && ctx.tickers.includes(t) ? tickerHref(t) : null;
  return h ? html`<a class="tk" href="${h}">${t}</a>` : html`<span class="tk">${t || ""}</span>`;
}

// DUP_FOLD: the grade the card shows (ctx.aloneGrade: the item's current grade, set only when no view hides the item),
// a duplicate with a guard word (item-record.js dup_check), adds one sentence: it shows as its own card. Any other
// grade keeps its word in the record only.
function dupLine(g, ctx) {
  const alone = typeof g.dup_check === "string" && g.dup_check && ctx.aloneGrade === `${g.pipeline}:${g.grade_id}`
    ? html`<p class="meta">Shown as its own card, flagged: ${DUP_CHECK_TEXT[g.dup_check] || g.dup_check}.</p>` : "";
  if (g.dup_of === null || g.dup_of === undefined || g.dup_of === "") return alone;
  const s = String(g.dup_of);
  if (!/^\d{1,12}$/.test(s)) return html`<p class="meta">duplicate of ${s}</p>${alone}`;
  return html`<p class="meta">duplicate of item <a href="${itemHref(g.pipeline, s)}">${Number(s)}</a></p>${alone}`;
}

const num = (n) => String(Math.max(0, Math.trunc(Number(n) || 0))).replace(/\B(?=(\d{3})+(?!\d))/g, ",");

// What the grade was made from. No stamp (or level none): the fixed NO_STAMP line. Else the level's
// sentence and its facts; a level that may be quoted adds a <details> block with the quote as text,
// or with no quote NO_EXCERPT (the stamp records no text) or TEXT_NOT_STORED (it records text, or no
// input row, but no copy came back). changed_after carries no quote: none is shown.
function inputPart(g) {
  const s = g.input;
  const text = s && typeof s.level === "string" && Object.hasOwn(INPUT_TEXT, s.level) ? INPUT_TEXT[s.level] : undefined;
  if (!text) return html`<p class="meta">${NO_STAMP}</p>`;
  const sentence = typeof text === "function" ? text(when(s.stamped_at) || "an unknown date") : text;
  const facts = filled([`level ${s.level}`, s.hash ? `input ${s.hash}` : "", s.title_differs ? "the title has changed since" : ""]);
  if (!QUOTED_LEVELS.includes(s.level)) return html`<p class="meta">${sentence}</p><p class="meta">${facts.join(" · ")}</p>`;
  const quoted = typeof s.quote === "string" && s.quote !== "";
  const chars = Math.max(0, Math.trunc(Number(s.chars) || 0));
  const size = quoted ? `${num(Math.min(s.quote.length, chars || s.quote.length))} of ${num(chars || s.quote.length)} characters shown`
    : chars > 0 ? `${num(chars)} ${chars === 1 ? "character" : "characters"}` : "";
  const none = chars === 0 && s.hash ? NO_EXCERPT : TEXT_NOT_STORED;
  const summary = s.level.startsWith("probable") ? INPUT_SUMMARY.probable : INPUT_SUMMARY.served;
  return html`<p class="meta">${sentence}</p><details><summary>${summary}</summary>${quoted ? html`<p>${s.quote}</p>` : html`<p class="meta">${none}</p>`}<p class="meta">${
    filled([size, ...facts]).join(" · ")}</p></details>`;
}

// FULL_WHY: the grader's full note under the stored why, when the record kept one (item-record.js why_full); else nothing.
export const FULL_WHY_SUMMARY = (chars, stored) => `Full grader note (${num(chars)} characters; cards show the first ${num(stored)})`;
function fullWhyPart(g) {
  const w = g.why_full;
  if (!w || typeof w.text !== "string" || !w.text) return "";
  const chars = Math.max(0, Math.trunc(Number(w.chars) || 0));
  const cut = w.text.length < chars ? html`<p class="meta">The first ${num(w.text.length)} characters are kept.</p>` : "";
  return html`<details><summary>${FULL_WHY_SUMMARY(chars, w.stored_chars)}</summary><p>${w.text}</p>${cut}</details>`;
}

function gradeCard(g, ctx) {
  const aux = g.pipeline === "aux";
  const badges = [g.status, aux ? "Auxiliary" : g.primary ? "own ticker" : "other ticker"].filter(Boolean);
  const meta1 = filled([`graded ${when(g.graded_at)}`, g.rubric_version ? `rubric ${g.rubric_version}` : "", g.model ? `model ${g.model}` : "",
    g.run_id ? `run ${g.run_id}` : "no run id"]);
  const meta2 = filled([g.confidence == null ? "" : `confidence ${g.confidence}`, g.read_source === 0 ? "source not read" : g.read_source === 1 ? "source read" : "",
    !aux && g.rung ? `rung ${g.rung}` : "", aux && g.covered_ticker ? `about ${g.covered_ticker}` : "",
    list(g.flags).length ? `flags ${list(g.flags).map(String).join(", ")}` : ""]);
  return html`<article class="card${aux ? " aux" : ""}">
<div class="top">${aux ? html`<span class="tk">${g.entity || ""}</span>` : tickerTag(g.ticker, ctx)}${
  g.score === null || g.score === undefined ? "" : html`<span class="score">${g.score}</span>`}${g.band ? html`<span class="band">${g.band}</span>` : ""}${
  g.event_type ? html`<span class="ev">${g.event_type}</span>` : ""}${badges.map((b) => html`<span class="badge">${b}</span>`)}</div>
${g.why ? html`<p class="why">${g.why}</p>` : ""}${fullWhyPart(g)}
<p class="meta">${meta1.join(" · ")}</p>
${meta2.length ? html`<p class="meta">${meta2.join(" · ")}</p>` : ""}${dupLine(g, ctx)}
${inputPart(g)}
</article>`;
}

function labelLine(f, scores) {
  const s = scores.get(`${f.pipeline}:${f.grade_id}`);
  const on = f.grade_id == null ? "no grade" : `on grade ${f.grade_id}${s === undefined || s === null ? "" : ` (score ${s})`}`;
  const parts = filled([String(f.label || "").replace("_", " "), f.removed_at ? `removed ${when(f.removed_at)}` : "", f.reason ? `reason ${f.reason}` : "", when(f.created_at), on,
    f.pipeline === "aux" ? "Auxiliary" : f.ticker ? String(f.ticker) : ""]);
  return html`<p class="meta">${parts.join(" · ")}${f.note ? html`<br>${f.note}` : ""}</p>`;
}

const newestFirst = (a, b) => (String(b.graded_at ?? b.created_at ?? "") > String(a.graded_at ?? a.created_at ?? "") ? 1
  : String(b.graded_at ?? b.created_at ?? "") < String(a.graded_at ?? a.created_at ?? "") ? -1 : Number(b.grade_id ?? b.feedback_id) - Number(a.grade_id ?? a.feedback_id));

function linkList(rows, kind, text) {
  return html`<ul class="names">${rows.map((r) => html`<li><a href="${itemHref(kind, r.item_id)}">Item ${Number(r.item_id)}</a>${text(r) ? ` ${text(r)}` : ""}</li>`)}</ul>`;
}

function recordPart(rec) {
  const it = rec.item, now = rec.now, h = rec.history, t = it.text || {};
  const lines = [];
  lines.push(html`<p class="meta">${filled([`State now: ${now.state}`, now.skip_reason ? `skip reason ${now.skip_reason}` : "",
    `${plural(Number(now.attempts) || 0, "grading attempt")}`]).join(" · ")}</p>`);
  if (now.admit || now.released_at) {
    lines.push(html`<p class="meta">${filled([now.admit ? `Gate admitted: ${now.admit}` : "", now.released_at ? `released ${when(now.released_at)}` : "held, not released"]).join(" · ")}</p>`);
  }
  lines.push(html`<p class="meta">${filled([it.first_seen ? `First seen ${when(it.first_seen)}` : "", it.published ? `published ${when(it.published)}` : "undated",
    it.ingested_at ? `ingested ${when(it.ingested_at)}` : ""]).join(" · ")}</p>`);
  const textMeta = filled([`status ${t.status || "none"}`, t.source ? `from ${t.source}` : "", t.fetched_at ? `fetched ${when(t.fetched_at)}` : "",
    `${plural(Number(t.chars) || 0, "character")}`, t.cap ? `cap ${t.cap}` : ""]);
  lines.push(html`<details><summary>${TEXT_SUMMARY}</summary><p class="meta">${textMeta.join(" · ")}</p>${t.snippet ? html`<p>${decoded(t.snippet)}</p>` : ""}</details>`);
  if (rec.kind === "aux" && it.page) {
    lines.push(html`<p class="meta">${filled([`Page text: status ${it.page.status || "none"}`, it.page.fetched_at ? `fetched ${when(it.page.fetched_at)}` : "",
      plural(Number(it.page.chars) || 0, "character")]).join(" · ")}</p>`);
  }
  lines.push(...documentsPart(rec, when)); // document store (DOC_STORE): one line per stored document, metadata only
  lines.push(...readsPart(rec, when)); // MORE_VIEW: one line per claim, what the grader read with more (numbers only)
  lines.push(...leftOutPart(rec)); // cut record (CUT_MANIFEST): what each stored excerpt left out
  lines.push(...checksPart(rec, when)); // CHECKS_PAGE: the shadow checks of the grades, never on a card
  lines.push(it.headline ? html`<p class="meta">Headline: ${it.headline}${it.headline_tag ? ` (${it.headline_tag})` : ""}. The current headline; earlier ones are not kept.</p>`
    : html`<p class="meta">No headline yet.</p>`);
  if (h.story_of !== null && h.story_of !== undefined) {
    lines.push(html`<p class="meta">A story copy of <a href="${itemHref(rec.kind, h.story_of)}">item ${Number(h.story_of)}</a>.</p>`);
  }
  if (h.story_copies.length) {
    lines.push(html`<p class="meta">Copies of this story:</p>${linkList(h.story_copies, rec.kind, (c) => filled([c.state, c.skip_reason || ""]).join(": "))}${
      h.story_copies_more ? html`<p class="meta">More copies are stored; showing the first ${h.story_copies.length}.</p>` : ""}`);
  }
  if (h.graded_duplicates.length) {
    // DUP_FOLD: "no longer current" on a graded duplicate whose item has a newer grade (current 0; absent when off).
    lines.push(html`<p class="meta">Graded as duplicates of this item:</p>${linkList(h.graded_duplicates, rec.kind, (d) => filled([d.ticker || "", `grade ${d.grade_id}`,
      d.current === 0 ? "no longer current" : ""]).join(", "))}${
      h.graded_duplicates_more ? html`<p class="meta">More are stored; showing the newest ${h.graded_duplicates.length}.</p>` : ""}`);
  }
  if (rec.twin) {
    lines.push(html`<p class="meta">Also stored as <a href="${itemHref(rec.twin.kind, rec.twin.item_id)}">${rec.twin.kind === "aux" ? "Auxiliary" : "Coverage"} item ${Number(rec.twin.item_id)}</a> (${rec.twin.state}${rec.twin.skip_reason ? `: ${rec.twin.skip_reason}` : ""}).</p>`);
  }
  if (h.audit.length) {
    lines.push(html`${h.audit.map((a) => html`<p class="meta">${filled([when(a.at), a.actor, a.via, a.action]).join(" · ")}</p>`)}${
      h.audit_more ? html`<p class="meta">More audit lines are stored; showing the newest.</p>` : ""}`);
  }
  lines.push(html`<p class="meta">${STATE_NOTE}</p>`);
  return lines;
}

export async function itemView(vctx) {
  if (vctx?.auth?.ok !== true) return denied("");
  const q = parseItemQuery(vctx.url?.searchParams);
  if (!q) return NOT_FOUND;
  const ctx = { now: vctx.now ?? Date.now(), tickers: Array.isArray(vctx.tickers) ? vctx.tickers : [], grade: vctx.grade ?? null, remove: vctx.remove === true, card: cardFor(vctx.look) };
  const rec = await loadItemRecord(vctx.env.DB, { kind: q.kind, id: q.id, tickers: ctx.tickers, muted: vctx.muted, wide: vctx.wide, universe: ledgerUniverse(vctx.who),
    fold: dupFoldOn(vctx.env), fullWhy: fullWhyOn(vctx.env), reads: moreViewOn(vctx.env), checks: checksPageOn(vctx.env), routeNamed: routeNamedOn(vctx.env),
    labelLive: labelRemoveOn(vctx.env) }); // DUP_FOLD, FULL_WHY, MORE_VIEW, CHECKS_PAGE, ROUTE_NAMED, LABEL_REMOVE
  if (!rec) return NOT_FOUND;
  // DUP_FOLD: the one grade whose guard word is said as "shown as its own card".
  ctx.aloneGrade = rec.hidden_by.length || rec.now.current_grade_id == null ? null : `${rec.kind}:${rec.now.current_grade_id}`;
  const grades = [...rec.grades, ...list(rec.twin?.grades)].sort(newestFirst);
  const labels = [...rec.labels, ...list(rec.twin?.labels)].sort(newestFirst);
  const scores = new Map(grades.map((g) => [`${g.pipeline}:${g.grade_id}`, g.score]));
  const cut = rec.truncated.grades || rec.twin?.truncated?.grades;
  const cutLabels = rec.truncated.labels || rec.twin?.truncated?.labels;
  const section = await itemEarnings(vctx, { kind: q.kind, id: q.id });
  const body = html`${theCard(rec, ctx)}
<h2>Grades (${grades.length})</h2>
${grades.length ? grades.map((g) => gradeCard(g, ctx)) : html`<p class="empty">No grade yet.</p>`}${cut ? html`<p class="meta">More grades are stored; showing the newest.</p>` : ""}${section}
<h2>Labels (${labels.length})</h2>
${labels.length ? labels.map((f) => labelLine(f, scores)) : html`<p class="empty">No label yet.</p>`}${cutLabels ? html`<p class="meta">More labels are stored; showing the newest.</p>` : ""}
<h2>Record</h2>
${recordPart(rec).map((line) => html`${line}${"\n"}`)}<p class="meta"><a href="/p/archive">Archive</a>: every grade, with no time window.</p>`;
  return { title: `Item ${rec.item_id}`, active: "", body };
}
