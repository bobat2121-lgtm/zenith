// Portal: the Coverage and Auxiliary tabs (/p/coverage, /p/aux), the Streamlit app's two feed pages
// (app/zenith_feed.py COVERAGE and AUXILIARY) with its For You and Latest filters.
//   For You  the default: GET /v1/feed (or /v1/aux/feed) at a fixed line, Balanced 60+ (min_score=60; owner,
//            2026-12-01: no Signal choice on these tabs, and an old ?signal= link is ignored): recent Leads
//            pinned first, then newest; the owner's High always in, Noise out, Medium and Too low raised to
//            the 70 line while the feed answers raise_on, the gentle lift while it is on, a demoted source
//            15 points lower. The near-miss shelf ("Just below your line", /v1/near-miss) sits above the
//            cards with unlabelled cards graded 40 to 59.
//   Latest   order=newest: everything not skipped, newest first, pending included.
//   Paging   as the app's Load more: 40 cards, then 40 more per step, up to 200 (limit=).
// The cards come from the very handlers those routes answer with (index.js feed and auxiliary.js
// auxFeed, through vctx.feeds; this module imports neither, the portal import rule S18), so the portal
// and the app show the same cards in the same order for the same filter. Each card is portal-html.js
// itemCard with its label form (and the owner's grade while OWNER_GRADES=on). Reads only; nothing is
// written here (the shell counts the open). Fails closed (403, no statement) unless vctx.auth?.ok === true.
import { html, itemCard } from "./portal-html.js";
import { denied } from "./portal-stub.js";
import { fmtAge, etParts } from "./et.js";
import { nearMissRoute } from "./near-miss.js";
// Eclipse: Next up (the corporate events of the next 30 days, per tab), the rail and the phone strip.
import { loadNextUp, nextUpRail, nextUpStrip } from "./portal-nextup.js";

export const MODES = [["foryou", "For You"], ["latest", "Latest"]];
// For You's one line on both tabs, and the name the page gives it.
export const FOR_YOU_MIN = 60;
export const FOR_YOU_LABEL = "Balanced 60+";
export const PAGE_SIZE = 40;
export const MAX_LIMIT = 200;
// The near-miss shelf ends just under For You's line, as zenith_feed.py near_miss_params does at 60.
export const NEAR_MAX = FOR_YOU_MIN - 1;
export const NEAR_LIMIT = 12;
const NEAR_MORE = "/p/today?range=14d";

const PAGES = {
  coverage: { kind: "coverage", title: "Coverage", path: "/p/coverage", feed: "coverage", name: "Coverage" },
  aux: { kind: "aux", title: "Auxiliary", path: "/p/aux", feed: "aux", name: "Auxiliary" },
};

// --- The app's card text (zenith_feed.py link_text, source_badge, status_tag, band_badge) -------------
const ROLE_BADGE = { relationship: "Partner", customer: "Customer", program: "Program", rival: "Rival", index_event: "Index" };
const DIRECTION = { "+": "+", "-": "−", "−": "−", "±": "±" };
const SEC_FORMS = "8-K/A|8-K|10-Q/A|10-Q|10-K/A|10-K|6-K/A|6-K|20-F|40-F|S-1/A|S-1|S-3/A|S-3|S-4|S-8|F-1|F-3|424B[1-8]"
  + "|SC 13D/A|SC 13D|SC 13G/A|SC 13G|13F-HR|Form 3|Form 4|Form 5|DEF 14A|DEFA14A|PRE 14A|25-NSE|NT 10-Q|NT 10-K|1-U|1-K|C|D";
const TITLE_FORM = new RegExp(`:\\s+(${SEC_FORMS})(?:\\s+\\[Items[^\\]]*\\])?\\s+filed\\b`);
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export const oneLine = (t) => String(t ?? "").split(/\s+/).filter(Boolean).join(" ");

// "<headline> - <tag>" once the grader wrote a headline; else the original title, with " - <form>" when
// the title says which SEC form was filed.
export function linkText(it) {
  const headline = oneLine(it.headline), tag = oneLine(it.headline_tag);
  if (headline) return tag ? `${headline} - ${tag}` : headline;
  const title = oneLine(it.title);
  const m = TITLE_FORM.exec(title);
  const form = m ? m[1] : null;
  return form && !title.endsWith(` - ${form}`) ? `${title} - ${form}` : title;
}

export function sourceBadge(key, role) {
  if (role) return ROLE_BADGE[role] || "Counterparty";
  const k = String(key || "");
  if (k.startsWith("edgar_") || k.endsWith("_sec_northland")) return "SEC";
  if (k.endsWith("_press") || k === "mbody" || k === "draganfly") return "Wire";
  return "Issuer";
}


// "Nov 03" from an ISO day, as the app's short_date.
function shortDate(day) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(day ?? ""));
  const mo = m ? Number(m[2]) : 0;
  return m && mo >= 1 && mo <= 12 ? `${MONTHS[mo - 1]} ${m[3]}` : String(day ?? "").slice(0, 10);
}

// The aux name without its peer-note tags ("NeutraDC (Telkom Indonesia subsidiary; ...)" -> "NeutraDC").
function shortName(it) {
  const name = String(it.entity || it.entity_key || "");
  return name.split(" (", 1)[0].trim() || name;
}

const isNum = (v) => typeof v === "number" && Number.isFinite(v);

// One feed (or near-miss) row as the itemCard row plus its badges and meta, as the app's card_html draws it.
export function cardOf(it, kind) {
  const aux = kind === "aux";
  // The source itself is the card's source line now (in plain words); a counterparty role stays a tag. An aux
  // name's status is the chip beside its name (itemCard) when it is not Public.
  const badges = aux ? [] : it.role ? [sourceBadge(it.source_key, it.role)] : [];
  if (!it.band) badges.push("grading…");
  if (it.raised) badges.push("Raised by you");
  else if (it.owner_pick) badges.push("Your pick");
  if (isNum(it.lifted) && it.lifted > 0) badges.push(`Lifted by your tuning +${it.lifted}`);
  if (typeof it.dup_check === "string" && it.dup_check) badges.push("Duplicate of a card not shown");
  if (!aux) for (const a of String(it.also || "").split(",")) if (a) badges.push(`also ${a}`);
  // Aux rows, and a covered peer's own rows (e.g. PLTR reading through to SRFM), carry reads_through.
  if (Array.isArray(it.reads_through)) {
    for (const r of it.reads_through) {
      if (r && typeof r === "object" && r.ticker) badges.push(`→ ${r.ticker} ${DIRECTION[r.direction] ?? String(r.direction ?? "")}`.trim());
    }
  }
  const meta = [];
  if (it.event_date) meta.push(`event ${shortDate(it.event_date)}`);
  // The card draws the grader's headline with its tag beside it (as a tag); with no headline, the app's link text.
  const headline = oneLine(it.headline);
  const row = {
    item_id: it.item_id, title: headline || linkText(it) || "(untitled)", url: it.url, score: it.score, band: it.band, event_type: it.event_type,
    ...(headline && oneLine(it.headline_tag) ? { headline_tag: oneLine(it.headline_tag) } : {}),
    why: it.why ? oneLine(it.why) : null, role: it.role, source_key: it.source_key, nm_first_seen: it.first_seen,
    read_source: it.read_source, label: it.label ?? null,
    ...(aux ? { entity_name: shortName(it), entity_key: it.entity_key ?? null, status: it.status ?? null } : { ticker: it.ticker, grade_ticker: it.grade_ticker }),
    ...(it.owner_score !== undefined ? { owner_score: it.owner_score } : {}),
  };
  return { row, extra: { badges, meta } };
}

// The duplicates folded under a card (DUP_FOLD `dups`), plain escaped text in a closed <details>.
function dupsBlock(it, now) {
  const d = it.dups;
  const n = d && typeof d === "object" ? d.n : null;
  if (!Number.isInteger(n) || n < 1) return "";
  const items = (Array.isArray(d.items) ? d.items : []).filter((x) => x && typeof x === "object");
  const lines = items.map((x) => {
    const seen = Date.parse(x.first_seen || "");
    return [oneLine(x.title) || "(untitled)", oneLine(x.source_key), Number.isFinite(seen) ? `${fmtAge(now - seen)} ago` : "",
      x.alone ? "also shown on its own" : ""].filter(Boolean).join(" · ");
  });
  if (n > items.length) lines.push(`${n - items.length} more not listed`);
  return html`<details class="dups"><summary>${n} duplicate${n === 1 ? "" : "s"} of this card</summary><ul>${lines.map((l) => html`<li>${l}</li>`)}</ul></details>`;
}

// --- Parameters -------------------------------------------------------------------------------------
// mode=foryou|latest (default For You), limit=40..200 in steps of 40 (default 40). Anything else falls
// back to its default (an old signal= is ignored); the raw query is never echoed.
export function parseFeedState(url) {
  const q = url.searchParams;
  const mode = q.get("mode") === "latest" ? "latest" : "foryou";
  const l = Number(q.get("limit"));
  const limit = Number.isInteger(l) && l >= PAGE_SIZE && l <= MAX_LIMIT && l % PAGE_SIZE === 0 ? l : PAGE_SIZE;
  return { mode, limit };
}

// The feed query the app sends (zenith_feed.py feed_params, Unlabeled only off) plus its limit.
export function feedQuery({ mode, limit }) {
  const p = new URLSearchParams(mode === "foryou" ? { min_score: String(FOR_YOU_MIN) } : { order: "newest" });
  p.set("limit", String(limit));
  return p.toString();
}

function hrefOf(path, { mode, limit }) {
  const p = new URLSearchParams();
  if (mode !== "foryou") p.set("mode", mode);
  if (limit !== PAGE_SIZE) p.set("limit", String(limit));
  const s = p.toString();
  return `${path}${s ? `?${s}` : ""}`;
}

// --- The view ---------------------------------------------------------------------------------------
async function readJson(res) {
  if (!res || typeof res.json !== "function" || !res.ok) return null;
  const j = await res.json();
  return j && typeof j === "object" && Array.isArray(j.items) ? j : null;
}

// The shelf in For You, fail-open: any error, the switch off or no rows draws nothing.
async function nearShelf(vctx, page, st, ctx) {
  if (st.mode !== "foryou") return "";
  const { env } = vctx;
  let data;
  try {
    const qs = new URLSearchParams({ kind: page.kind, max_score: String(NEAR_MAX), limit: String(NEAR_LIMIT) }).toString();
    data = await readJson(await nearMissRoute(env, new URL(`https://zenith.internal/v1/near-miss?${qs}`), { tickers: vctx.tickers || [], muted: vctx.muted }));
  } catch {
    return "";
  }
  if (!data || data.off) return "";
  const seen = new Set();
  const items = data.items.filter((it) => it && Number.isInteger(it.item_id) && !seen.has(it.item_id) && seen.add(it.item_id));
  if (!items.length) return "";
  const does = ctx.raiseOn ? "A Medium label puts a card in For You." : "A Medium label is kept; the card stays here.";
  return html`<details class="near"><summary>Just below your line · ${items.length}${data.more === true ? "+" : ""}</summary>
<p class="feedcap">Graded 40-${data.max_score} in the last 14 days, not labelled, below For You's ${FOR_YOU_LABEL} line. ${does}</p>
${items.map((it) => { const c = cardOf(it, page.kind); return itemCard(c.row, { kind: page.kind, now: ctx.now, extra: c.extra, returnTo: ctx.returnTo, grade: ctx.grade }); })}${
  data.more === true ? html`<p><a class="loadmore" href="${NEAR_MORE}">More below your line</a></p>` : ""}</details>`;
}

// The For You groups: the leading run of Leads (the feed pins recent Leads first), then the rest newest first. Latest:
// the cards by day first seen (Today, Yesterday, Earlier). Headers only: the feed's own order is never changed.
const BAND_SW = { lead: "z-lead", digest: "z-digest", borderline: "z-borderline", reject: "z-reject" };
function grouped(items, mode, now, card) {
  const out = [];
  let cur = null;
  const today = etParts(now).date;
  const yesterday = etParts(now - 86_400_000).date;
  items.forEach((it, i) => {
    let key, head;
    if (mode === "foryou") {
      key = it?.band === "lead" && (cur === null || cur === "lead") && out.every((x) => x.lead) ? "lead" : "rest";
      head = key === "lead" ? html`<div class="group z-lead"><span class="sw"></span><b>Leads</b> pinned first</div>`
        : html`<div class="group"><b>Newest first</b></div>`;
    } else {
      const seen = Date.parse(it?.first_seen || "");
      const day = Number.isFinite(seen) ? etParts(seen).date : "";
      key = day === today ? "today" : day === yesterday ? "yesterday" : "earlier";
      head = html`<div class="group"><b>${key === "today" ? "Today" : key === "yesterday" ? "Yesterday" : "Earlier"}</b></div>`;
    }
    if (key !== cur) { out.push({ head, lead: key === "lead" }); cur = key; }
    out.push({ card: card(it, i), lead: key === "lead" });
  });
  return out.map((x) => x.head || x.card);
}

// The rail's "In For You" tile: the For You cards by band (Lead, Digest, Borderline).
function countsTile(items) {
  const n = (b) => items.filter((it) => it?.band === b).length;
  return html`<section class="panel"><h3>In For You</h3><div class="kpis"><div class="kpi z-lead"><b>${n("lead")}</b><span>Lead</span></div>
<div class="kpi z-digest"><b>${n("digest")}</b><span>Digest</span></div><div class="kpi z-borderline"><b>${n("borderline")}</b><span>Borderline</span></div></div></section>`;
}

function feedView(key) {
  const page = PAGES[key];
  return async (vctx) => {
    if (vctx?.auth?.ok !== true) return denied(key);
    const { url, now } = vctx;
    const st = parseFeedState(url);
    const returnTo = hrefOf(page.path, st);
    const modes = MODES.map(([m, label]) => html`<a href="${hrefOf(page.path, { ...st, mode: m, limit: PAGE_SIZE })}"${
      m === st.mode ? html` aria-current="page"` : ""}>${label}</a>`);
    const line = st.mode === "foryou" ? html`<p class="feedcap"><span class="chip"><i></i>${FOR_YOU_LABEL}</span><span>Cards graded ${FOR_YOU_MIN} and up, recent Leads first.</span></p>` : "";
    const head = html`<nav class="modes" aria-label="Sort">${modes}</nav>`;
    const feed = vctx.feeds && typeof vctx.feeds[page.feed] === "function" ? vctx.feeds[page.feed] : null;
    let data = null;
    try {
      data = feed ? await readJson(await feed(feedQuery(st))) : null;
    } catch {
      console.error("portal view failed", `${key} feed`);
      data = null;
    }
    // Next up (fail-open inside: a failed read leaves that part out).
    const nu = await loadNextUp(vctx, page.kind).catch(() => null);
    const strip = nu ? nextUpStrip(nu, { now }) : null;
    const rail = (items) => html`${items && st.mode === "foryou" ? countsTile(items) : ""}${nu ? nextUpRail(nu, { now }) : ""}`;
    if (!data) {
      return { title: page.title, active: key, head, rail: rail(null),
        body: html`${strip ? strip.strip : ""}${line}<p class="empty">${page.name} feed unavailable. Try again.</p>${strip ? strip.sheet : ""}` };
    }
    const ctx = { now, returnTo, grade: vctx.grade ?? null, raiseOn: data.raise_on === true };
    const shelf = await nearShelf(vctx, page, st, ctx);
    const items = data.items;
    // Duplicates shown on their own come outside the feed's limit: only the other cards say whether a full page came back.
    const fetched = items.filter((it) => !it?.dup_check).length;
    const cards = grouped(items, st.mode, now, (it) => {
      const c = cardOf(it, page.kind);
      return html`${itemCard(c.row, { kind: page.kind, now, extra: c.extra, returnTo, grade: ctx.grade })}${dupsBlock(it, now)}`;
    });
    const more = fetched >= st.limit && st.limit < MAX_LIMIT
      ? html`<p><a class="loadmore" href="${hrefOf(page.path, { ...st, limit: st.limit + PAGE_SIZE })}">Load more</a></p>` : "";
    const empty = html`<p class="empty">Nothing here yet. The grader routine runs hourly; ungraded items show in Latest.</p>`;
    return { title: page.title, active: key, head, rail: rail(items),
      body: html`${strip ? strip.strip : ""}${line}${shelf}${cards.length ? cards : empty}${more}${strip ? strip.sheet : ""}` };
  };
}

export const coverageView = feedView("coverage");
export const auxView = feedView("aux");
