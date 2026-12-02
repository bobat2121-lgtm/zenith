// Portal: the segment filter (Physical AI / AI Apps / All, segments.js) on Today (/p/today) and
// Companies (/p/c). ?segment=physical_ai or ai_apps narrows the view's covered tickers before any
// statement, so every per-view limit (Today's 150 cards, the quiet list, the calendar) applies to
// that segment alone; All (no parameter, or any other value) passes the tickers through untouched.
// SEGMENT_FILTER (view-switches.js): "off" ignores the parameter and draws no chips; unset, the chips
// show on a segment's view and on ?segment=all (where the All chip leads), so the plain All view is byte
// for byte the page it was; "on" also draws them on the plain All view.
// No statement; imports portal-html.js, portal-stub.js, segments.js and view-switches.js only.
import { html, tickerHref } from "./portal-html.js";
import { denied } from "./portal-stub.js";
import { ALL, SEGMENTS, parseSegment, segmentTickers } from "./segments.js";
import { segmentFilterOn, segmentChipsOnAll } from "./view-switches.js";

// { on, chips, allChips, segment, param, tickers }: whether the parameter is honoured, whether the chips are drawn, the
// segment the URL asks for (all when off), the query value the view's own links carry (segmentParam) and the
// view's tickers (vctx.tickers itself for All). An explicit ?segment=all (the All chip of a segment's view)
// is the All view with the chips, so the chips never lead to a page without them.
export function viewSegment(vctx) {
  const on = segmentFilterOn(vctx?.env);
  const raw = vctx?.url?.searchParams?.get("segment");
  const segment = on ? parseSegment(raw) : ALL;
  const explicitAll = on && segment === ALL && String(raw ?? "").trim().toLowerCase() === ALL;
  const allChips = on && segmentChipsOnAll(vctx?.env);
  const tickers = vctx?.tickers || [];
  return { on, chips: on && (segment !== ALL || explicitAll || allChips), allChips, segment,
    param: segment !== ALL ? segment : explicitAll ? ALL : null, tickers: segmentTickers(tickers, segment) };
}

// The query value a view's own links carry: null for All with no explicit ?segment=all, so All's links stay
// as they were.
export const segmentParam = (seg) => (typeof seg === "object" && seg ? seg.param ?? null : seg === ALL ? null : seg ?? null);

// The chips: one link per segment, the current one marked. keep: the view's other query values
// (null and "" are left out). Nothing when seg.chips is false. All's chip carries segment=all unless
// SEGMENT_FILTER=on already draws the chips on the plain All view.
export function segmentChips(seg, path, keep = {}) {
  if (!seg?.chips) return "";
  const href = (key) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(keep)) if (v !== null && v !== undefined && v !== "") p.set(k, String(v));
    if (key !== ALL || !seg.allChips) p.set("segment", key);
    const s = p.toString();
    return `${path}${s ? `?${s}` : ""}`;
  };
  return html`<nav class="presets segments" aria-label="Segment">${SEGMENTS.map(([key, label]) => html`<a href="${href(key)}"${
    seg.segment === key ? html` aria-current="true"` : ""}>${label}</a>`)}</nav>
`;
}

// /p/c: portal-stub.js companiesIndex's list (the covered tickers as company links) with the chips over
// it; a segment lists its own names. All with no chips is companiesIndex's page byte for byte.
export async function companiesView(vctx) {
  if (vctx?.auth?.ok !== true) return denied("companies");
  const seg = viewSegment(vctx);
  const names = seg.tickers.map((t) => [t, tickerHref(t)]).filter(([, h]) => h);
  const none = !names.length && seg.segment !== ALL ? html`<p class="empty">No covered names in this segment yet.</p>` : "";
  return {
    title: "Companies",
    active: "companies",
    body: html`${segmentChips(seg, "/p/c")}<ul class="names">${names.map(([t, h]) => html`<li><a href="${h}">${t}</a></li>`)}</ul>${none}`,
  };
}
