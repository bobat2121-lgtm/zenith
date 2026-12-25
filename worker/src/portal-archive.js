// Portal (grade ledger GL-B3): the archive page, /p/archive, with the parameters of
// GET /v1/archive. One VIEWS line and one ROUTES line in portal.js. The data is archive.js
// loadArchivePage (the object GET /v1/archive returns); this module only renders it. Top to bottom:
//   1. pipeline tabs (Coverage, Auxiliary), band links and status links. Each keeps the other
//      filters and starts again from the newest grade; aria-current marks the active ones.
//   2. a GET form: a ticker field (Coverage only), From and To dates (the date jump: To = a day
//      jumps the list to that day), hidden fields keeping the pipeline, band and status.
//   3. one card per grade: ticker or entity, score, band, event type and badges; the title links
//      to the item page (labelling is there, not here); why; graded time in ET, rubric version,
//      model, source key and a source link. No label form.
//   4. the foot: the count, the partial sentence, Older (the cursor), Newest, and the sentence
//      that the list has no time window.
// A bad parameter shows the controls and one fixed sentence, status 400, with no statement. The
// ticker field is read in capitals (what is typed is upper-cased) before the shared parser runs.
// Every database string goes through `html` interpolation and every URL through safeHref; item
// links are built from integers. Existing classes only; no style, no script, no table. The view
// fails closed (403, no statement) unless vctx.auth?.ok === true.
// Imports portal-html.js, portal-stub.js, et.js, archive.js and grade-current.js only (S18).
import { html, safeHref, decoded } from "./portal-html.js";
import { denied } from "./portal-stub.js";
import { fmtEt } from "./et.js";
import { parseArchiveQuery, loadArchivePage, archiveBounds, ARCHIVE } from "./archive.js";
import { ledgerUniverse } from "./grade-current.js";

const PATH = "/p/archive";
export const BAD_FILTER = "That filter is not valid.";
export const NO_WINDOW = "No time window: this list reaches the first grade.";
// The parameters the page's links and form carry, in this order. Nothing else is copied.
const KEYS = ["pipeline", "ticker", "band", "from", "to", "current", "limit", "cursor"];
const BAND_LABELS = [["lead", "Lead"], ["digest", "Digest"], ["borderline", "Borderline"], ["reject", "Reject"], ["duplicate", "Duplicate"],
  ["covered", "Covered"]];
const STATUS_LABELS = [["", "All grades"], ["1", "Current only"], ["0", "Superseded only"]];

// A /p/archive link from { name: value }; empty values are left out.
export function archiveHref(params) {
  const p = new URLSearchParams();
  for (const k of KEYS) {
    const v = params?.[k];
    if (v !== null && v !== undefined && v !== "") p.set(k, String(v));
  }
  const s = p.toString();
  return `${PATH}${s ? `?${s}` : ""}`;
}
const itemHref = (pipeline, id) => `/p/item?kind=${pipeline === "aux" ? "aux" : "coverage"}&id=${Number(id)}`;
const when = (s) => {
  const ms = Date.parse(s || "");
  return Number.isFinite(ms) ? fmtEt(ms) : String(s ?? "");
};

// The filters of a parsed query as link values (coverage is the default pipeline, 50 the default limit).
const stateOf = (q) => ({
  pipeline: q.pipeline === "aux" ? "aux" : "", ticker: q.ticker || "", band: q.band || "", from: q.from || "", to: q.to || "",
  current: q.current === null || q.current === undefined ? "" : String(q.current), limit: q.limit && q.limit !== ARCHIVE.page ? String(q.limit) : "",
});

const link = (label, href, on) => html`<a href="${href}"${on ? html` aria-current="true"` : ""}>${label}</a>`;

function controls(cur) {
  const aux = cur.pipeline === "aux";
  const tabs = [
    link("Coverage", archiveHref({ ...cur, pipeline: "", band: cur.band === "covered" ? "" : cur.band }), !aux),
    link("Auxiliary", archiveHref({ ...cur, pipeline: "aux", ticker: "" }), aux),
  ];
  const bands = [link("All", archiveHref({ ...cur, band: "" }), !cur.band),
    ...BAND_LABELS.filter(([b]) => aux || b !== "covered").map(([b, t]) => link(t, archiveHref({ ...cur, band: b }), cur.band === b))];
  const statuses = STATUS_LABELS.map(([v, t]) => link(t, archiveHref({ ...cur, current: v }), cur.current === v));
  const hidden = ["pipeline", "band", "current", "limit"].filter((k) => cur[k]).map((k) => html`<input type="hidden" name="${k}" value="${cur[k]}">`);
  return html`<nav class="presets" aria-label="Pipeline">${tabs}</nav>
<nav class="presets" aria-label="Band">${bands}</nav>
<nav class="presets" aria-label="Status">${statuses}</nav>
<form method="get" action="${PATH}" class="dates">${hidden}${aux ? "" : html`<label>Ticker <input type="text" name="ticker" value="${cur.ticker}" maxlength="10" autocapitalize="characters" autocomplete="off" spellcheck="false"></label>`}
<label>From <input type="date" name="from" value="${cur.from}"></label>
<label>To <input type="date" name="to" value="${cur.to}"></label><button type="submit">Show</button></form>`;
}

function badges(r) {
  const b = [];
  if (r.status === "superseded" || r.status === "retracted") b.push(r.status);
  if (r.state === "skipped") b.push(`skipped: ${r.skip_reason || "no reason"}`);
  if (r.held) b.push("held");
  if (r.muted_source) b.push("muted source");
  if (r.in_universe === false) b.push("no longer covered");
  return b;
}

function card(r, pipeline, look = false) {
  const aux = pipeline === "aux";
  const src = safeHref(r.url);
  const meta = [`graded ${when(r.graded_at)}`, r.rubric_version ? `rubric ${r.rubric_version}` : "", r.model ? `model ${r.model}` : "", r.source_key || ""]
    .filter((s) => typeof s === "string" && s !== "");
  // The newer look: the headline opens the article, as on every card, and the item page is the quiet link.
  const page = itemHref(pipeline, r.item_id);
  const title = decoded(r.title || r.headline || "(untitled)");
  const head = look && src ? html`<a href="${src}" target="_blank" rel="noopener noreferrer">${title}</a>` : html`<a href="${page}">${title}</a>`;
  const other = !src ? "" : look ? html` · <a href="${page}">item page</a>` : html` · <a href="${src}" target="_blank" rel="noopener noreferrer">source</a>`;
  return html`<article class="card${aux ? " aux" : ""}" id="g${Number(r.grade_id)}">
<div class="top"><span class="tk">${(aux ? r.entity : r.ticker) || ""}</span>${r.score === null || r.score === undefined ? "" : html`<span class="score">${r.score}</span>`}${
  r.band ? html`<span class="band">${r.band}</span>` : ""}${r.event_type ? html`<span class="ev">${r.event_type}</span>` : ""}${
  badges(r).map((b) => html`<span class="badge">${b}</span>`)}</div>
<h3>${head}</h3>
${r.why ? html`<p class="why">${r.why}</p>` : ""}
<p class="meta">${meta.join(" · ")}${other}</p>
</article>`;
}

function foot(page, q, cur) {
  const n = page.rows.length;
  const lines = [];
  lines.push(html`<p class="meta">${n ? `${n} ${n === 1 ? "grade" : "grades"} on this page, newest first.`
    : page.next_cursor ? "No grade on this page matches." : "No grade matches these filters."}</p>`);
  if (page.partial) {
    const { upperAt } = archiveBounds(q);
    const span = upperAt === ARCHIVE.top ? `the ${page.scanned} newest grades` : `the ${page.scanned} grades before ${when(upperAt)}`;
    lines.push(html`<p class="meta">Searched ${span}; ${n} ${n === 1 ? "matches" : "match"}.</p>`);
  }
  const older = page.next_cursor ? html`<a href="${archiveHref({ ...cur, cursor: page.next_cursor })}" rel="next">Older →</a>` : "";
  const newest = q.cursor ? html`<a href="${archiveHref(cur)}">Newest</a>` : "";
  if (older || newest) lines.push(html`<p>${older}${older && newest ? " · " : ""}${newest}</p>`);
  lines.push(html`<p class="meta">${NO_WINDOW}</p>`);
  return lines;
}

export async function archiveView(vctx) {
  if (vctx?.auth?.ok !== true) return denied("");
  const sp = new URLSearchParams(vctx.url?.searchParams || "");
  const typed = sp.get("ticker");
  if (typed !== null) sp.set("ticker", typed.trim().toUpperCase());
  const parsed = parseArchiveQuery(sp);
  if (parsed.error) {
    const cur = stateOf({ pipeline: sp.get("pipeline") === "aux" ? "aux" : "coverage", current: null });
    return { title: "Archive", active: "", status: 400, body: html`${controls(cur)}
<p class="meta" role="alert">${BAD_FILTER}</p>` };
  }
  const q = parsed.query;
  const tickers = Array.isArray(vctx.tickers) ? vctx.tickers : [];
  const page = await loadArchivePage(vctx.env.DB, q, { tickers, muted: vctx.muted, universe: ledgerUniverse(vctx.who) });
  const cur = stateOf(q);
  const body = html`${controls(cur)}
${page.rows.map((r) => card(r, q.pipeline, vctx.look === true))}
${foot(page, q, cur).map((line) => html`${line}${"\n"}`)}`;
  return { title: "Archive", active: "", body };
}
