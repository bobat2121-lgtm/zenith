// Portal: the Coverage and Auxiliary tabs (/p/coverage, /p/aux), the Streamlit app's two feed pages
// (app/zenith_feed.py COVERAGE and AUXILIARY) with its For You and Latest filters.
//   For You  the default: GET /v1/feed (or /v1/aux/feed) at a fixed line, Balanced 60+ (min_score=60; owner,
//            2026-12-01: no Signal choice on these tabs, and an old ?signal= link is ignored): recent Leads
//            pinned first, then newest; the owner's High always in, Noise out, Medium and Too low raised to
//            the 70 line while the feed answers raise_on, the gentle lift while it is on, a demoted source
//            15 points lower. No near-miss shelf (owner, 2026-12-02): those cards stay on Latest and the
//            Company page, and GET /v1/near-miss still serves the app.
//   Latest   order=newest: everything not skipped, newest first, pending included; with fold=latest (dup-fold.js Latest,
//            asked only here): one card per story, its other copies folded under it ("+N copies", each linking to its
//            item page). A copy the owner labelled or graded stays its own card as well.
//            Latest also asks wide=split (wide-collapse.js): the wide-net articles graded under 40, or not graded yet, leave
//            the list for one row at its top ("Wide net, low relevance", with the last 24 hours' counts); the row opens
//            mode=latest&wide=low, those articles alone (wide=low), newest first, the same cards and paging, a link back.
//   Paging   as the app's Load more: 40 cards, then 40 more per step, up to 200 (limit=). The wide view goes on past 200
//            with the feed's cursor: "Older" opens the next 40 after the last card (before=, the feed's before_id).
// The cards come from the very handlers those routes answer with (index.js feed and auxiliary.js
// auxFeed, through vctx.feeds; this module imports neither, the portal import rule S18), so the portal
// and the app show the same cards in the same order for the same filter. Each card is portal-html.js
// itemCard with its label form (and the owner's grade while OWNER_GRADES=on). Reads only; nothing is
// written here (the shell counts the open). Fails closed (403, no statement) unless vctx.auth?.ok === true.
import { html, itemCard, sourceLabel, decoded } from "./portal-html.js";
import { denied } from "./portal-stub.js";
import { holdingKeyOf } from "./holdings.js";
import { fmtAge, etParts } from "./et.js";
// Eclipse: Next up (the corporate events of the next 30 days, per tab), the rail and the phone strip.
import { loadNextUp, nextUpRail, nextUpStrip } from "./portal-nextup.js";
// Earnings summaries (EARNINGS=summarize only): the band of recent results after the Next up strip, the view's last read.
import { earningsBand } from "./portal-earnings.js";
import { cardFor } from "./portal-look-cards.js";
import { topBlock, groupHead, railBlock, nextUpParts } from "./portal-look-top.js";

export const MODES = [["foryou", "For You"], ["latest", "Latest"]];
// For You's one line on both tabs, and the name the page gives it.
export const FOR_YOU_MIN = 60;
export const FOR_YOU_LABEL = "Balanced 60+";
export const PAGE_SIZE = 40;
export const MAX_LIMIT = 200;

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
// Also the name a phone alert gives an aux item (push-rules.js).
export function shortName(it) {
  const name = String(it.entity || it.entity_key || "");
  return name.split(" (", 1)[0].trim() || name;
}

const isNum = (v) => typeof v === "number" && Number.isFinite(v);
// A duplicate shown as its own card, by its word (dup-fold.js); any other word: its original is not a card here.
const DUP_BADGE = { kept: "Best source of its story", owner: "Copy shown: you graded it", target_scope: "Duplicate of a card under another name",
  target_earlier: "Copy of an earlier card" };

// One feed row as the itemCard row plus its badges and meta, as the app's card_html draws it. idle: nothing is being graded
// now (a copy whose grader never ran, or grading has stopped), so an ungraded card does not say that it is.
export function cardOf(it, kind, idle = false) {
  const aux = kind === "aux";
  // The source itself is the card's source line now (in plain words); a counterparty role stays a tag. An aux
  // name's status is the chip beside its name (itemCard) when it is not Public.
  // A covered fund's holding key (holdings.js) reads Holding, not Partner.
  const badges = aux ? [] : it.role ? [it.role && holdingKeyOf(it.source_key, it.grade_ticker || it.ticker) ? "Holding" : sourceBadge(it.source_key, it.role)] : [];
  if (!it.band) badges.push(idle ? "not graded yet" : "grading…");
  if (it.raised) badges.push("Raised by you");
  else if (it.owner_pick) badges.push("Your pick");
  if (isNum(it.lifted) && it.lifted > 0) badges.push(`Lifted by your tuning +${it.lifted}`);
  if (typeof it.dup_check === "string" && it.dup_check) badges.push(Object.hasOwn(DUP_BADGE, it.dup_check) ? DUP_BADGE[it.dup_check] : "Duplicate of a card not shown");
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
    why: it.why ? oneLine(it.why) : null, card_line: it.card_line, card_watch: it.card_watch, role: it.role, source_key: it.source_key, nm_first_seen: it.first_seen,
    read_source: it.read_source, label: it.label ?? null,
    ...(aux ? { entity_name: shortName(it), entity_key: it.entity_key ?? null, status: it.status ?? null } : { ticker: it.ticker, grade_ticker: it.grade_ticker }),
    // The holding label (holdings.js): the feed JSON's holding when it carries one, else from the stored original title.
    ...(aux ? {} : { orig_title: it.title ?? null, ...(Object.prototype.hasOwnProperty.call(it, "holding") ? { holding: it.holding } : {}) }),
    ...(it.owner_score !== undefined ? { owner_score: it.owner_score } : {}),
  };
  return { row, extra: { badges, meta } };
}

// The publisher's host of a copy ("example.com"), or "".
function hostOf(u) {
  try {
    const x = new URL(String(u ?? ""));
    return x.protocol === "https:" || x.protocol === "http:" ? x.hostname.replace(/^www\./, "") : "";
  } catch {
    return "";
  }
}

// The copies folded under a card (DUP_FOLD `dups`): a closed <details> "+N copies"; each copy links to its item page
// (where it can be read and graded), then its source in plain words (rows of fold=latest carry role or status, and a
// wide-net copy says Wide net), the publisher's host and its age; a copy that is also its own card says so. More than the
// feed listed: the card's item page.
function dupsBlock(it, kind, now) {
  const d = it.dups;
  const n = d && typeof d === "object" ? d.n : null;
  if (!Number.isInteger(n) || n < 1) return "";
  const aux = kind === "aux";
  const page = (id) => `/p/item?kind=${aux ? "aux" : "coverage"}&id=${Number(id)}`;
  const items = (Array.isArray(d.items) ? d.items : []).filter((x) => x && typeof x === "object");
  const lines = items.map((x) => {
    const seen = Date.parse(x.first_seen || "");
    const named = aux ? "status" in x : "role" in x;
    const source = x.wide === true ? "Wide net" : named ? sourceLabel(x.source_key, { status: aux ? x.status ?? null : null, role: aux ? null : x.role ?? null }) : "";
    const facts = [source, hostOf(x.url),
      Number.isFinite(seen) ? `${fmtAge(now - seen)} ago` : "", x.alone ? "also shown on its own" : ""].filter(Boolean);
    return html`<li><a href="${page(x.item_id)}">${oneLine(decoded(x.title)) || "(untitled)"}</a>${facts.length ? ` · ${facts.join(" · ")}` : ""}</li>`;
  });
  const rest = n - items.length;
  return html`<details class="dups"><summary>+${n} ${n === 1 ? "copy" : "copies"}</summary><ul>${lines}</ul>${
    rest > 0 ? html`<p class="meta">${rest} more on <a href="${page(it.item_id)}">this item's page</a>.</p>` : ""}</details>`;
}

// --- Parameters -------------------------------------------------------------------------------------
// mode=foryou|latest (default For You), limit=40..200 in steps of 40 (default 40), wide=low (Latest only: the wide net's
// low-relevance view) and on that view before=<positive item id> (the feed's next_before_id: the cards after it).
// Anything else falls back to its default (an old signal= is ignored); the raw query is never echoed.
export function parseFeedState(url) {
  const q = url.searchParams;
  const mode = q.get("mode") === "latest" ? "latest" : "foryou";
  const l = Number(q.get("limit"));
  const limit = Number.isInteger(l) && l >= PAGE_SIZE && l <= MAX_LIMIT && l % PAGE_SIZE === 0 ? l : PAGE_SIZE;
  const wide = mode === "latest" && q.get("wide") === "low";
  const b = Number(q.get("before"));
  const before = wide && /^[1-9][0-9]{0,15}$/.test(q.get("before") ?? "") && Number.isSafeInteger(b) ? b : null;
  return { mode, limit, ...(wide ? { wide: "low" } : {}), ...(before ? { before } : {}) };
}

// The feed query the app sends (zenith_feed.py feed_params, Unlabeled only off) plus its limit. Latest adds fold=latest:
// one card per story (dup-fold.js Latest), and wide=split (the low wide-net rows out, their count) or, on the wide net's
// view, wide=low (only those rows; wide-collapse.js) and its cursor (before_id). The app's own requests send neither, so
// its answer is unchanged.
export function feedQuery({ mode, limit, wide, before }) {
  const low = mode === "latest" && wide === "low";
  const p = new URLSearchParams(mode === "foryou" ? { min_score: String(FOR_YOU_MIN) }
    : { order: "newest", fold: "latest", wide: low ? "low" : "split" });
  p.set("limit", String(limit));
  if (low && Number.isSafeInteger(before) && before > 0) p.set("before_id", String(before));
  return p.toString();
}

function hrefOf(path, { mode, limit, wide, before }) {
  const p = new URLSearchParams();
  const low = mode === "latest" && wide === "low";
  if (mode !== "foryou") p.set("mode", mode);
  if (low) p.set("wide", "low");
  if (low && Number.isSafeInteger(before) && before > 0) p.set("before", String(before));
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

// The For You groups: the leading run of Leads (the feed pins recent Leads first), then the rest newest first. Latest:
// the cards by day first seen (Today, Yesterday, Earlier). Headers only: the feed's own order is never changed.
const BAND_SW = { lead: "z-lead", digest: "z-digest", borderline: "z-borderline", reject: "z-reject" };
function grouped(items, mode, now, card, look = false) {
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
    if (key !== cur) { out.push({ head: look ? groupHead(key) : head, lead: key === "lead" }); cur = key; }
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

// Latest's wide-net row, at the top of the list (wide-collapse.js). On Latest (the feed answered wide=split): one compact
// row that opens the wide net's view, with the counts of the last 24 hours when the feed read them (the window is in the
// link's own text, so the link reads whole out of context). On that view (wide=low): a link back to Latest and what the
// view lists (every age); past its first cards (before=), a link to its newest. If the feed did not honour it
// (WIDE_COLLAPSE off), it says the list is all of Latest. While grading has stopped (vctx.silent) the line at the top counts
// everything that waits, so this row says whose count its own is. Existing classes only (line-note, loadmore:
// a 44px tap target).
function wideLine(page, st, data, stopped = false) {
  if (st.mode !== "latest") return "";
  const latest = hrefOf(page.path, { mode: "latest", limit: PAGE_SIZE });
  if (st.wide === "low") {
    const what = data.wide === "low" ? `Wide net, low relevance: wide-net articles graded under 40 or awaiting a grade, newest first, of any age${st.before ? " (older ones)" : ""}. Each stays graded, searchable and on its item page.`
      : "The wide-net grouping is off: this is all of Latest.";
    const newest = st.before ? html`<a class="loadmore" href="${hrefOf(page.path, { mode: "latest", limit: PAGE_SIZE, wide: "low" })}">Newest</a>` : "";
    return html`<p class="line-note"><a class="loadmore" href="${latest}">‹ Back to Latest</a>${newest}<span>${what}</span></p>`;
  }
  if (data.wide !== "split") return "";
  const c = data.wide_count;
  const ok = c && typeof c === "object" && Number.isInteger(c.low) && Number.isInteger(c.awaiting);
  const href = hrefOf(page.path, { mode: "latest", limit: PAGE_SIZE, wide: "low" });
  const hours = ok && Number.isInteger(c.hours) ? c.hours : 24;
  const facts = ok ? `${c.low} low relevance · ${stopped ? `${c.awaiting || "none"} waiting in the wide net` : `${c.awaiting} awaiting grade`}` : "Graded under 40 or awaiting a grade";
  return html`<p class="line-note"><a class="loadmore" href="${href}">Wide net, low relevance${ok ? ` · ${c.low + c.awaiting} in ${hours} hours` : ""}</a><span>${facts}</span></p>`;
}

function feedView(key) {
  const page = PAGES[key];
  return async (vctx) => {
    if (vctx?.auth?.ok !== true) return denied(key);
    const { url, now } = vctx;
    const st = parseFeedState(url);
    const returnTo = hrefOf(page.path, st);
    const modesOf = (count) => MODES.map(([m, label]) => html`<a href="${hrefOf(page.path, { mode: m, limit: PAGE_SIZE })}"${
      m === st.mode ? html` aria-current="page"` : ""}>${label}${m === st.mode ? count : ""}</a>`);
    // For You draws no caption line (owner, 2026-12-02); FOR_YOU_MIN still sets what the feed is asked for.
    const headOf = (count = "") => html`<nav class="modes" aria-label="Sort">${modesOf(count)}</nav>`;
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
    if (nu && vctx.setup) nu.setup = true; // a copy that is not ready reads no notices
    const look = vctx.look === true;
    const strip = nu ? (look ? nextUpParts : nextUpStrip)(nu, { now }) : null;
    const band = await earningsBand(vctx, { pipeline: page.kind });
    // The newer look (portal-look-top.js, portal-look-cards.js) draws the same parts; what is shown and its order stay here.
    const top = look ? topBlock({ kind: page.kind, nu, now, strip, band }) : html`${strip ? strip.strip : ""}${band}`;
    const rail = (items) => look ? railBlock({ kind: page.kind, items: st.mode === "foryou" ? items : null, nu, now }) : html`${items && st.mode === "foryou" ? countsTile(items) : ""}${nu ? nextUpRail(nu, { now }) : ""}`;
    if (!data) {
      return { title: page.title, active: key, head: headOf(), rail: rail(null),
        body: html`${top}<p class="empty">${page.name} feed unavailable. Try again.</p>${strip ? strip.sheet : ""}` };
    }
    const ctx = { now, returnTo, grade: vctx.grade ?? null };
    const items = data.items;
    // Duplicates shown on their own come outside the feed's limit: only the other cards say whether a full page came back.
    const fetched = items.filter((it) => !it?.dup_check).length;
    const cards = grouped(items, st.mode, now, (it) => {
      const c = cardOf(it, page.kind, Boolean(vctx.idle || vctx.silent));
      const copies = dupsBlock(it, page.kind, now);
      const options = { kind: page.kind, now, extra: c.extra, returnTo, grade: ctx.grade, remove: vctx.remove === true };
      return look ? cardFor(true)(c.row, { ...options, copies }) : html`${itemCard(c.row, options)}${copies}`;
    }, look);
    // The wide view past MAX_LIMIT: Older, the next cards after the last one on the feed's cursor (every row reachable).
    const next = Number(data.next_before_id);
    const older = st.wide === "low" && data.wide === "low" && Number.isSafeInteger(next) && next > 0;
    // Load more's paragraph is class "pager": with script on, the shell fetches the same href and appends the new cards
    // in place (the page keeps its scroll); the plain link still pages without script.
    const more = fetched >= st.limit && st.limit < MAX_LIMIT
      ? html`<p class="pager"><a class="loadmore" href="${hrefOf(page.path, { ...st, limit: st.limit + PAGE_SIZE })}">Load more</a></p>`
      : fetched >= st.limit && older ? html`<p><a class="loadmore" href="${hrefOf(page.path, { mode: "latest", limit: PAGE_SIZE, wide: "low", before: next })}">Older</a></p>` : "";
    const empty = st.wide === "low" && data.wide === "low" ? html`<p class="empty">No low-relevance wide-net articles.</p>`
      : vctx.setup || vctx.idle ? html`<p class="empty">Nothing here yet.</p>` : html`<p class="empty">Nothing here yet. The grader routine runs hourly; ungraded items show in Latest.</p>`;
    // The newer look: how many cards this list holds, only while the whole list is on the page: fewer cards came back than
    // were asked for. Never on the wide net's view, which is not the list the button names. The other list's number is not
    // known here, and no statement is run for it.
    const count = look && cards.length && fetched < st.limit && st.wide !== "low" ? html`<i>${items.length}</i>` : "";
    return { title: page.title, active: key, head: headOf(count), rail: rail(items),
      body: html`${top}${wideLine(page, st, data, Boolean(vctx.silent))}${cards.length ? cards : empty}${more}${strip ? strip.sheet : ""}` };
  };
}

export const coverageView = feedView("coverage");
export const auxView = feedView("aux");
