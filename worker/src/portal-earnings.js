// Portal: earnings summaries (switch EARNINGS). One module for every earnings surface of the portal:
//   - the earnings card (earningsCard), compact (bullet 1 open, the rest in a closed <details>) or full (every bullet);
//   - the hooks the views call: earningsBand (Coverage, Auxiliary), todayEarnings (Today), companyEarnings (the company
//     page's "Latest results"), itemEarnings (the item page's "Results summary"). Each checks summarizeOn(env) itself
//     and returns "" with no statement otherwise; with it, one bounded SELECT (the view's last read before the view
//     counter), fail-open: an error renders nothing and logs a fixed line;
//   - earningsView: /p/earnings, the list and the event page, from the GET /v1/earnings handler that index.js passes
//     as vctx.earnings.get (this module makes no earnings read of its own there, so it inherits that route's rule:
//     never a text body).
// Every card is drawn from the stored card (card_json) by the shared formatter's rules: earnings-format.js
// bulletMarkdown decides each bullet's form (the title-note rule) and linksMarkdown gives the links line's words, so the
// portal never formats a card differently from cardMarkdown. The links line ("Transcript | Press release") is always the
// card's last child. A private copy's pages say whose the actions are ("Your actions") and name the transcript's site beside
// its link, where a phone shows it too; the main Zenith's are unchanged.
// Every string goes through `html`; a link is an anchor only for an https URL that passes safeHref;
// no style= and no event attribute. Read-only: nothing here changes a row.
import { html, safeHref, tickerHref, coName, pic, initials } from "./portal-html.js";
import { denied } from "./portal-stub.js";
import { fmtEt, fmtDay, fmtAge, etParts } from "./et.js";
import { earningsMode, summarizeOn } from "./earnings-mode.js";
import { bulletMarkdown, linksMarkdown, capitalise, CALL_PENDING } from "./earnings-format.js";
import { lookEarningsCard, logoTries, rowHead, fig } from "./portal-look-earnings.js"; // how the newer look (LOOK) draws the card

const HOUR = 3_600_000;
export const BAND_HOURS = 36;
export const TAB_CAP = 4;
export const TODAY_CAP = 12;
export const BAND_LIMIT = 48;
export const COMPANY_LIMIT = 8;
export const LIST_DAYS = Object.freeze([7, 14, 30, 90]);
export const LIST_DAYS_DEFAULT = 30;
const PATH = "/p/earnings";
const ACTION_PATH = "/p/api/earnings";

// --- Hook SQL (summarize only; one statement per hook, at most 3 binds; never a text column) --------------------
// The columns every hook reads, and the latest version of the event's summary.
const COLS = `e.id, e.pipeline, e.subject, e.period_label, e.state, e.release_at, w.display_name, w.ticker AS watch_ticker,
       s.id AS summary_id, s.version, s.stage, s.card_json, s.submitted_at,
       EXISTS (SELECT 1 FROM earnings_actions a WHERE a.event_id = e.id AND a.action = 'mark_wrong' AND a.summary_id = s.id) AS marked_wrong`;
const LATEST = "s.version = (SELECT MAX(s2.version) FROM earnings_summaries s2 WHERE s2.event_id = e.id)";
// Not an event that was made from a misfiled item (scripts/copy/take-back.mjs).
const NOT_TAKEN_BACK = "e.close_reason IS NOT 'taken_back'";
// ?1 from ?2 to (submitted_at) ?3 pipeline. Index earnings_summaries_at.
export const BAND_SQL = `SELECT ${COLS}
  FROM earnings_summaries s JOIN earnings_events e ON e.id = s.event_id LEFT JOIN earnings_watch w ON w.id = e.watch_id
 WHERE s.submitted_at >= ?1 AND s.submitted_at < ?2 AND e.pipeline = ?3 AND ${NOT_TAKEN_BACK} AND ${LATEST}
 ORDER BY s.submitted_at DESC, s.id DESC LIMIT ${BAND_LIMIT}`;
// ?1 the ticker. Index earnings_events_subject.
export const COMPANY_SQL = `SELECT ${COLS}
  FROM earnings_events e LEFT JOIN earnings_watch w ON w.id = e.watch_id LEFT JOIN earnings_summaries s ON s.event_id = e.id AND ${LATEST}
 WHERE e.pipeline = 'coverage' AND e.subject = ?1 AND e.state <> 'expected' AND ${NOT_TAKEN_BACK}
 ORDER BY COALESCE(e.release_at, e.created_at) DESC, e.id DESC LIMIT ${COMPANY_LIMIT}`;
// ?1 pipeline ?2 item id. UNIQUE (pipeline, item_id, role).
export const ITEM_SQL = `SELECT ${COLS}
  FROM earnings_event_items x JOIN earnings_events e ON e.id = x.event_id LEFT JOIN earnings_watch w ON w.id = e.watch_id
  LEFT JOIN earnings_summaries s ON s.event_id = e.id AND ${LATEST}
 WHERE x.pipeline = ?1 AND x.item_id = ?2 AND x.role = 'release' LIMIT 1`;

// --- Small helpers ------------------------------------------------------------------------------------------------
const isObj = (x) => x !== null && typeof x === "object" && !Array.isArray(x);
const iso = (ms) => new Date(ms).toISOString();
// Every stored or API time: "Wed 2 Dec 16:19 ET", or "" when it does not parse (never a throw).
export const etAt = (s) => {
  const ms = typeof s === "string" ? Date.parse(s) : NaN;
  return Number.isFinite(ms) ? fmtEt(ms) : "";
};
const etTime = (s) => {
  const ms = typeof s === "string" ? Date.parse(s) : NaN;
  return Number.isFinite(ms) ? fmtEt(ms, { day: false }) : "";
};
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const validDay = (d) => typeof d === "string" && DATE_RE.test(d) && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d;
const etDay = (s) => {
  const ms = typeof s === "string" ? Date.parse(s) : NaN;
  return Number.isFinite(ms) ? etParts(ms).date : null;
};
// An anchor target: an https URL that passes safeHref, else null (the caller writes text instead).
export const httpsHref = (u) => {
  const h = safeHref(u);
  return h && /^https:\/\//i.test(h) ? h : null;
};
const inCopy = (vctx) => Boolean(String(vctx?.env?.COPY_ID ?? "").trim());
const isId = (n) => Number.isSafeInteger(n) && n > 0;
const eventHref = (id) => (isId(id) ? `${PATH}?e=${id}` : null);
const shortName = (s) => String(s ?? "").split(" (", 1)[0].trim();
const periodTitle = (label) => `${capitalise(typeof label === "string" && label.trim() ? label : "quarterly")} results`;
export const STATE_WORD = Object.freeze({ expected: "Expected", released: "Released", transcript_found: "Transcript found",
  transcript_missing: "Transcript missing", closed: "Closed" });
// A word from a fixed map, else the value itself as text.
const wordOf = (map, k) => (typeof k === "string" && Object.hasOwn(map, k) ? map[k] : String(k ?? ""));
const stateWord = (s) => wordOf(STATE_WORD, s);
const stageWord = (s) => (s === "full" ? "Full" : "First take");

// A stored card, or null when it does not parse or has no bullets array (that card is skipped).
function parseCard(v) {
  let c = v;
  if (typeof v === "string") { try { c = JSON.parse(v); } catch { return null; } }
  return isObj(c) && Array.isArray(c.bullets) ? c : null;
}

// One card's inputs: from a hook row (COLS) ...
function modelOfRow(r) {
  return { id: r.id, pipeline: r.pipeline, subject: r.subject, period_label: r.period_label, state: r.state, release_at: r.release_at,
    display_name: r.display_name, watch_ticker: r.watch_ticker, summary_id: r.summary_id ?? null, stage: r.stage ?? null,
    card: r.summary_id != null ? parseCard(r.card_json) : null, submitted_at: r.submitted_at ?? null, marked_wrong: Boolean(Number(r.marked_wrong)) };
}
// ... or from an event of GET /v1/earnings (list row or event view).
function modelOfEvent(j) {
  const l = isObj(j.latest) ? j.latest : null;
  return { id: j.event_id, pipeline: j.pipeline, subject: j.subject, period_label: j.period_label, state: j.state, release_at: j.release_at,
    display_name: j.display_name, watch_ticker: j.ticker, summary_id: l ? l.summary_id ?? null : null, stage: l ? l.stage ?? null : null,
    card: l ? parseCard(l.card) : null, submitted_at: l ? l.submitted_at ?? null : null, marked_wrong: l ? l.marked_wrong === true : false };
}

const isAux = (m) => m.pipeline === "aux";
const nameOf = (m) => (isAux(m) ? shortName(m.display_name) || String(m.subject ?? "") : coName(m.subject) || String(m.subject ?? ""));
// The logo avatar: coverage key and monogram = the ticker; aux key = the subject, monogram = its ticker or initials.
const avatar = (m) => (isAux(m) ? pic(m.subject, m.watch_ticker || initials(m.display_name || m.subject)) : pic(m.subject, m.subject));
function tickerChip(m) {
  if (isAux(m)) return m.watch_ticker ? html`<span class="tk">${m.watch_ticker}</span>` : "";
  const h = tickerHref(m.subject);
  return h ? html`<a class="tk" href="${h}">${m.subject}</a>` : m.subject ? html`<span class="tk">${m.subject}</span>` : "";
}
const tickText = (m) => (isAux(m) ? m.watch_ticker || "" : m.subject || "");

// --- The card ------------------------------------------------------------------------------------------------------
// A bullet's lead in the form the shared formatter chose (earnings-format.js bulletMarkdown): "Title." + text, the
// title note "Title" + "(note)." or "Title." alone. The markdown it writes decides; this only re-reads its choice.
export function bulletLead(b) {
  const title = String(b?.title ?? "").trim().replace(/\.+$/, "");
  const text = String(b?.text ?? "").trim();
  const md = bulletMarkdown({ n: 0, title: b?.title, text: b?.text });
  if (md === `0. **${title}.**`) return { title: `${title}.`, text: "" };
  const note = `0. **${title}** `;
  if (md.startsWith(note)) return { title, text: md.slice(note.length) };
  return { title: `${title}.`, text };
}

function bulletItem(b) {
  const p = bulletLead(b);
  const text = p.text === CALL_PENDING ? html`<span class="earn-pend">${CALL_PENDING}</span>` : p.text;
  const wh = b?.withheld_note ? html` <em class="earn-wh">${String(b.withheld_note)}</em>` : "";
  const lines = Array.isArray(b?.lines) && b.lines.length ? html`<ul class="earn-l">${b.lines.map((l) => html`<li>${String(l)}</li>`)}</ul>` : "";
  return html`<li><span class="earn-n">${b?.n ?? ""}</span><b>${p.title}</b>${p.text ? html` ${text}` : ""}${wh}${lines}</li>`;
}

// The links line: "Transcript | Press release", anchors only for https URLs; the words for a missing link are the
// shared formatter's ("Transcript: pending", "Transcript: none found in 48 h", "Press release: none"). The transcript's
// source goes in the title only; in a copy also after the word, up to its bracket ("Transcript (Stock Analysis)"). On the
// event page a missing transcript points at the owner forms.
function linksLine(m, { eventPage = false, copy = false, parts = false } = {}) {
  const links = isObj(m.card.links) ? m.card.links : {};
  const t = isObj(links.transcript) ? links.transcript : null;
  const p = isObj(links.press_release) ? links.press_release : null;
  const [tWord, pWord] = linksMarkdown(null, { transcriptState: m.state }).split(" | ");
  const tHref = t ? httpsHref(t.url) : null;
  const pHref = p ? httpsHref(p.url) : null;
  const src = t && typeof t.source === "string" && t.source.trim() ? t.source.trim() : null;
  const site = copy && src ? src.split(" (", 1)[0].trim() : "";
  if (parts) {
    // The newer look's pieces: the word, a second line under it (what is missing, or the transcript's site), and the target.
    const none = (words) => { const [word, note] = words.split(": "); return { word, note }; };
    return [tHref ? { word: "Transcript", note: site, href: tHref, title: src, out: true } : { ...none(tWord), href: eventPage ? "#earn-actions" : null },
      pHref ? { word: "Press release", href: pHref, out: true } : none(pWord)];
  }
  const left = tHref ? html`<a href="${tHref}" target="_blank" rel="noopener noreferrer"${src ? html` title="${src}"` : ""}>Transcript${site ? ` (${site})` : ""}</a>`
    : eventPage ? html`<a href="#earn-actions">${tWord}</a>` : tWord;
  const right = pHref ? html`<a href="${pHref}" target="_blank" rel="noopener noreferrer">Press release</a>` : pWord;
  return html`<p class="earn-links">${left} | ${right}</p>`;
}

// The newer look draws a bullet itself (portal-look-earnings.js): its pieces, in the same form.
function bulletParts(b) {
  const p = bulletLead(b);
  return { n: b?.n, title: p.title, text: p.text, pending: p.text === CALL_PENDING, withheld: b?.withheld_note ? String(b.withheld_note) : "",
    lines: Array.isArray(b?.lines) ? b.lines.map(String) : [] };
}

// earningsCard(m, { form: "compact" | "full", eventPage, listitem, copy, look }) -> one <article class="card earn-card">.
export function earningsCard(m, { form = "full", eventPage = false, listitem = false, copy = false, look = false } = {}) {
  const card = m.card;
  if (look === true) {
    return lookEarningsCard({ id: isId(m.id) ? m.id : "", href: eventHref(m.id), title: periodTitle(m.period_label), name: nameOf(m) || "(unnamed)", symbol: isAux(m) ? "" : m.subject, avatar: avatar(m), tick: tickerChip(m),
      posted: etAt(m.submitted_at), full: (m.stage || card.stage) === "full", flag: m.marked_wrong === true, alert: card.alert ? String(card.alert) : "",
      bullets: card.bullets.filter(isObj).map(bulletParts), links: linksLine(m, { eventPage, copy, parts: true }), compact: form === "compact", listitem });
  }
  const bullets = card.bullets.filter(isObj).map(bulletItem);
  const flag = m.marked_wrong === true;
  const posted = etAt(m.submitted_at);
  const href = eventHref(m.id);
  const title = periodTitle(m.period_label);
  const stage = (m.stage || card.stage) === "full" ? html`<span class="ev2 t-gold">Full</span>` : html`<span class="ev2 t-blue">First take</span>`;
  const list = form === "compact" && bullets.length > 1
    ? html`<ol class="earn-b">${bullets[0]}</ol>
<details class="earn-more"><summary>All ${bullets.length} bullets</summary><ol class="earn-b">${bullets.slice(1)}</ol></details>`
    : html`<ol class="earn-b">${bullets}</ol>`;
  return html`<article class="card earn-card${flag ? " earn-flag" : ""}" id="earn-${isId(m.id) ? m.id : ""}"${listitem ? html` role="listitem"` : ""}>
<div class="earn-hd"><span class="earn-av">${avatar(m)}</span><div class="who"><div class="name"><b>${nameOf(m) || "(unnamed)"}</b>${tickerChip(m)}</div>${
  posted ? html`<div class="src">Posted ${posted}</div>` : ""}</div>
<div class="earn-chips">${stage}${flag ? html`<span class="ev2 earn-bad">Marked wrong</span>` : ""}</div></div>
<h3 class="earn-t">${href ? html`<a href="${href}">${title}</a>` : title}</h3>
${card.alert ? html`<p class="earn-alert">${String(card.alert)}</p>
` : ""}${list}
${linksLine(m, { eventPage, copy })}</article>`;
}

// --- Hooks ---------------------------------------------------------------------------------------------------------
async function hookRows(vctx, sql, binds, what) {
  try {
    const r = await vctx.env.DB.prepare(sql).bind(...binds).all();
    return Array.isArray(r?.results) ? r.results : [];
  } catch {
    console.error("portal view failed", what);
    return null;
  }
}

// The band: newest first, at most cap compact cards, the count of every match and "All results".
function band(models, { cap, heading, pipeline, copy, look = false }) {
  if (!models.length) return "";
  if (look === true) {
    const see = html`<a class="see" href="${`${PATH}?pipeline=${pipeline === "aux" ? "aux" : "coverage"}`}">All results</a>`;
    return html`<section class="earn-band" aria-label="Earnings">${rowHead(heading, models.length, see)}
<div class="earn-row" role="list">${models.slice(0, cap).map((m) => earningsCard(m, { form: "compact", listitem: true, copy, look }))}</div></section>
`;
  }
  return html`<section class="earn-band" aria-label="Earnings"><div class="nus-hd"><h3>${heading}</h3><span class="nu-ct">${models.length}</span><a class="see" href="${
    `${PATH}?pipeline=${pipeline === "aux" ? "aux" : "coverage"}`}">All results</a></div>
<div class="earn-row" role="list">${models.slice(0, cap).map((m) => earningsCard(m, { form: "compact", listitem: true, copy }))}</div></section>
`;
}
const cardsOf = (rows, tickers) => rows.map(modelOfRow).filter((m) => m.card && (!tickers || tickers.includes(m.subject)));

// Coverage and Auxiliary: the events whose latest summary was posted in the last 36 hours (coverage: the tab's tickers).
export async function earningsBand(vctx, { pipeline }) {
  if (!summarizeOn(vctx?.env)) return "";
  const now = vctx.now ?? Date.now();
  const kind = pipeline === "aux" ? "aux" : "coverage";
  const rows = await hookRows(vctx, BAND_SQL, [iso(now - BAND_HOURS * HOUR), iso(now + 60_000), kind], "earnings band");
  if (!rows) return "";
  const tickers = kind === "coverage" ? (Array.isArray(vctx.tickers) ? vctx.tickers : []) : null;
  return band(cardsOf(rows, tickers), { cap: TAB_CAP, heading: `Earnings · ${BAND_HOURS} h`, pipeline: kind, copy: inCopy(vctx), look: vctx.look });
}

// Today: the page's range; a preset range (the default Today included) reaches back at least 36 hours, so last
// night's results still show in the morning. A custom range is used as given. tickers: the page's (segment) tickers.
export async function todayEarnings(vctx, { range, tickers }) {
  if (!summarizeOn(vctx?.env)) return "";
  const now = vctx.now ?? Date.now();
  let from = range.fromIso;
  let heading = `Earnings · ${range.label}`;
  const back = now - BAND_HOURS * HOUR;
  if (range.key !== "custom" && back < Date.parse(range.fromIso)) { from = iso(back); heading = `Earnings · last ${BAND_HOURS} h`; }
  const rows = await hookRows(vctx, BAND_SQL, [from, range.toIso, "coverage"], "earnings band");
  if (!rows) return "";
  return band(cardsOf(rows, Array.isArray(tickers) ? tickers : []), { cap: TODAY_CAP, heading, pipeline: "coverage", copy: inCopy(vctx), look: vctx.look });
}

// The company page: the newest summarised event's full card, then the other events as "Past quarters".
export async function companyEarnings(vctx, ticker) {
  if (!summarizeOn(vctx?.env)) return "";
  const rows = await hookRows(vctx, COMPANY_SQL, [String(ticker ?? "")], "earnings panel");
  if (!rows) return "";
  const models = rows.map(modelOfRow);
  const top = models.find((m) => m.card);
  if (!top) return "";
  const past = models.filter((m) => m !== top);
  const line = (m) => {
    const href = eventHref(m.id);
    const t = periodTitle(m.period_label);
    const day = etDay(m.release_at);
    return html`<li>${href ? html`<a href="${href}">${t}</a>` : t} · ${m.summary_id != null ? stageWord(m.stage) : stateWord(m.state)}${day ? ` · ${fmtDay(day)}` : ""}</li>`;
  };
  return html`<h2>Latest results</h2>
${earningsCard(top, { form: "full", copy: inCopy(vctx), look: vctx.look })}${past.length ? html`<p class="meta">Past quarters</p><ul class="earn-past">${past.map(line)}</ul>` : ""}
`;
}

// The item page of a release: its event's latest card, compact.
export async function itemEarnings(vctx, { kind, id }) {
  if (!summarizeOn(vctx?.env)) return "";
  const rows = await hookRows(vctx, ITEM_SQL, [kind === "aux" ? "aux" : "coverage", Number(id)], "earnings section");
  const m = rows?.[0] ? modelOfRow(rows[0]) : null;
  if (!m?.card) return "";
  return html`
<h2>Results summary</h2>
${earningsCard(m, { form: "compact", copy: inCopy(vctx), look: vctx.look })}`;
}

// --- /p/earnings ---------------------------------------------------------------------------------------------------
const NOT_FOUND = { title: "Earnings", active: "earnings", body: html`<p class="empty">No such results event.</p>`, status: 404 };
const UNAVAILABLE = html`<p class="empty">Earnings data unavailable. Try again.</p>`;
const EVENT_RE = /^[1-9]\d{0,9}$/;
const EVENT_MAX = 999_999_999;     // the read route's own bound on an event id
const PIPES = Object.freeze([["", "All"], ["coverage", "Coverage"], ["aux", "Auxiliary"]]);
const PIPE_WORD = Object.freeze({ coverage: "Coverage", aux: "Auxiliary" });

// The read route's answer: { json } on 200, { missing } on 404, { fail } otherwise (no handler, a throw, any other status).
async function read(vctx, qs) {
  const get = vctx.earnings && typeof vctx.earnings.get === "function" ? vctx.earnings.get : null;
  if (!get) return { fail: true };
  try {
    const res = await get(qs);
    if (res?.status === 404) return { missing: true };
    if (res?.status !== 200) return { fail: true };
    const j = await res.json();
    return isObj(j) ? { json: j } : { fail: true };
  } catch {
    return { fail: true };
  }
}
const failed = () => console.error("portal view failed", "earnings");

function listHref({ days, pipeline }) {
  const p = new URLSearchParams();
  if (pipeline) p.set("pipeline", pipeline);
  if (days !== LIST_DAYS_DEFAULT) p.set("days", String(days));
  const s = p.toString();
  return `${PATH}${s ? `?${s}` : ""}`;
}

const chip = (cls, text) => html`<span class="ev2 ${cls}">${text}</span>`;
function stateLine(ev) {
  if (ev.state === "expected") return `Results expected${validDay(ev.expected_date) ? ` ${fmtDay(ev.expected_date)}` : ""}`;
  if (ev.state === "closed") return "Closed without a summary";
  return "Release read; first take pending";
}

// One list row: an index entry (the event page carries the card), never a nested link.
function listRow(ev, look) {
  const m = modelOfEvent(ev);
  const href = eventHref(m.id);
  const b1 = m.card ? m.card.bullets.find(isObj) : null;
  const lead = b1 ? bulletLead(b1) : null;
  const t = lead ? html`<b>${lead.title}</b>${lead.text ? look === true ? html` ${fig(lead.text)}` : ` ${lead.text}` : ""}` : stateLine(ev);
  const tick = tickText(m);
  const chips = [chip("t-grey", stateWord(ev.state)), m.summary_id != null ? chip(m.stage === "full" ? "t-gold" : "t-blue", stageWord(m.stage)) : "",
    m.marked_wrong ? chip("earn-bad", "Marked wrong") : ""];
  const inner = html`<span class="nu-av"${look === true ? logoTries(nameOf(m), { ticker: isAux(m) ? "" : m.subject, picture: avatar(m) }) : ""}>${avatar(m)}</span><span class="nu-who"><b>${nameOf(m) || "(unnamed)"}</b>${tick ? html`<span class="tick">${tick}</span>` : ""}</span>
<span class="nu-in">${etTime(ev.release_at)}</span><span class="nu-t">${t}</span><span class="nu-m">${chips}</span>`;
  return href ? html`<a class="nu-row" href="${href}" role="listitem">${inner}</a>` : html`<div class="nu-row" role="listitem">${inner}</div>`;
}

function listRows(events, look) {
  const out = [];
  let day = undefined;
  for (const ev of events) {
    const d = etDay(ev.release_at) || (validDay(ev.expected_date) ? ev.expected_date : null);
    if (d !== day) {
      day = d;
      out.push(html`<div class="nu-day" role="presentation">${d ? fmtDay(d) : "Undated"}</div>`);
    }
    out.push(listRow(ev, look));
  }
  return out;
}

const mins = (n) => (Number.isFinite(n) ? fmtAge(n * 60_000) : "–");
const kpi = (v, label) => html`<div class="kpi"><b>${v}</b><span>${label}</span></div>`;

async function listPage(vctx) {
  const q = vctx.url.searchParams;
  const d = q.get("days");
  const days = d !== null && /^\d{1,2}$/.test(d) && LIST_DAYS.includes(Number(d)) ? Number(d) : LIST_DAYS_DEFAULT;
  const pq = q.get("pipeline");
  const pipeline = pq === "coverage" || pq === "aux" ? pq : "";
  const head = html`<nav class="modes" aria-label="Pipeline">${PIPES.map(([p, label]) => html`<a href="${listHref({ days, pipeline: p })}"${
    p === pipeline ? html` aria-current="page"` : ""}>${label}</a>`)}</nav>`;
  const presets = html`<nav class="presets" aria-label="Window">${LIST_DAYS.map((n) => html`<a href="${listHref({ days: n, pipeline })}"${
    n === days ? html` aria-current="true"` : ""}>${n} days</a>`)}</nav>`;
  const r = await read(vctx, `view=list&days=${days}${pipeline ? `&pipeline=${pipeline}` : ""}`);
  if (!r.json || !Array.isArray(r.json.events)) {
    failed();
    return { title: "Earnings", active: "earnings", head, body: html`${presets}
${UNAVAILABLE}` };
  }
  const events = r.json.events.filter(isObj);
  const look = vctx.look === true;
  const listPanel = html`<section class="panel nu${look ? " earn-list" : ""}" aria-label="Results"><div class="nu-hd"><h3>Results${look ? html` <span>${days} days</span>` : ` · ${days} days`}</h3><span class="nu-ct">${events.length}</span></div>
${events.length ? html`<div class="nu-body" role="list">${listRows(events, look)}</div>` : html`<div class="nu-empty">No results events in this window.</div>`}</section>`;
  const tile = await read(vctx, "view=tile");
  if (!tile.json) failed();
  const t = tile.json || null;
  const timing = t ? html`<section class="panel"><h3>Timing</h3><div class="kpis">${kpi(mins(t.release_to_first_take_min?.p50), "Release → first take, p50")}${
    kpi(mins(t.call_to_full_min?.p50), "Call → full, p50")}${kpi(String(Number(t.transcript_missing_30d) || 0), "Transcripts missing, 30 days")}</div></section>` : "";
  return { title: "Earnings", active: "earnings", head, body: html`${presets}
${listPanel}
${timing}` };
}

// --- The event page ------------------------------------------------------------------------------------------------
// Where a figure was checked: words that appear here only, never in a card.
const SRC_WORDS = Object.freeze({ release: "release", remarks: "prepared remarks", transcript: "transcript", calc: "computed" });
const SRC_WORD = (f) => (f.per_transcript === true ? "per transcript" : wordOf(SRC_WORDS, f.src));
const ACTION_WORD = Object.freeze({ paste_url: "Pasted a link", paste_result: "Paste fetched", mark_wrong: "Marked wrong", regenerate: "Regenerate",
  set_call_time: "Call time set" });
const textOrLink = (u) => {
  const h = httpsHref(u);
  return h ? html`<a href="${h}" target="_blank" rel="noopener noreferrer">Source</a>` : u ? String(u) : "";
};
const lag = (a, b) => {
  const x = typeof a === "string" ? Date.parse(a) : NaN, y = typeof b === "string" ? Date.parse(b) : NaN;
  return Number.isFinite(x) && Number.isFinite(y) && y >= x ? fmtAge(y - x) : "–";
};
// "YYYY-MM-DDTHH:MM" New York wall time, for the call-time field's current value.
const etLocal = (s) => {
  const ms = typeof s === "string" ? Date.parse(s) : NaN;
  if (!Number.isFinite(ms)) return "";
  const p = etParts(ms);
  return `${p.date}T${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`;
};
const list = (v) => (Array.isArray(v) ? v.filter(isObj) : []);
const cell = (v) => html`<td>${v === null || v === undefined ? "" : String(v)}</td>`;
const table = (heads, rows) => html`<div class="earn-tw"><table><thead><tr>${heads.map((h) => html`<th>${h}</th>`)}</tr></thead><tbody>${rows}</tbody></table></div>`;
const closed = (title, inner) => html`<details class="earn-sec"><summary><h2>${title}</h2></summary>${inner}</details>`;

function factLine(f) {
  const what = [f.figure_text, f.item, f.id].find((x) => typeof x === "string" && x.trim()) || "Figure";
  const quote = typeof f.quote === "string" && f.quote ? html` · “${f.quote}”` : "";
  const verdict = f.accepted === true ? html` · <span class="earn-ok">✓</span> ${f.verdict || "verified"}` : html` · ${f.verdict || "not verified"}`;
  const link = textOrLink(f.text_url);
  const at = etAt(f.fetched_at);
  return html`<li><b>${what}</b>${Number.isInteger(f.bullet) ? ` (bullet ${f.bullet})` : ""}${quote}${verdict} · ${SRC_WORD(f)}${link ? html` · ${link}` : ""}${
    at ? ` · fetched ${at}` : ""}</li>`;
}

function withheldLine(w) {
  const reasons = Array.isArray(w.reasons) ? w.reasons.map((x) => (isObj(x) ? String(x.class ?? x.reason ?? "") : String(x))).filter(Boolean).join(", ") : "";
  return html`<li>Withheld: failed source check · bullet ${w.bullet ?? "?"}${Number.isInteger(w.line) ? ` line ${w.line}` : ""}${reasons ? ` · ${reasons}` : ""}${
    w.unit_text ? html` · <span class="earn-pend">${String(w.unit_text)}</span>` : ""}</li>`;
}

function actionLine(a) {
  const bits = [wordOf(ACTION_WORD, a.action), a.via ? String(a.via) : "", etAt(a.at)];
  if (a.kind) bits.push(String(a.kind));
  if (a.action === "set_call_time") bits.push(etAt(a.value) || String(a.value ?? ""));
  else if (a.value) bits.push(String(a.value));
  if (a.note) bits.push(String(a.note));
  if (a.url) bits.push(String(a.url));   // the pasted URL as text, never an anchor
  return html`<li>${bits.filter(Boolean).join(" · ")}</li>`;
}

const flagText = (f) => (isObj(f) ? String(f.class ?? "") : String(f ?? ""));

function ownerForms(ev, m, { summarize }) {
  const id = m.id;
  const hidden = (action) => html`<input type="hidden" name="action" value="${action}"><input type="hidden" name="event_id" value="${id}">`;
  const forms = [html`<form class="earn-f" method="post" action="${ACTION_PATH}">${hidden("paste_url")}
<label>Paste a transcript link <input type="url" name="url" maxlength="2000" required></label>
<label>Kind <select name="kind"><option value="transcript">Transcript</option><option value="remarks">Prepared remarks</option></select></label>
<button type="submit" class="go">Fetch once</button>
<p class="meta">Fetched once by the next run (within 5 minutes); robots.txt is respected.</p></form>`,
  html`<form class="earn-f" method="post" action="${ACTION_PATH}">${hidden("set_call_time")}
<label>Call time (New York) <input type="datetime-local" name="call_at_et" value="${etLocal(ev.call_at)}" required></label>
<button type="submit" class="go">Save call time</button></form>`];
  const versions = list(ev.versions);
  if (summarize && versions.length) {
    const opts = [...versions].reverse().filter((v) => isId(v.summary_id)).map((v) => html`<option value="${v.summary_id}">v${v.version ?? "?"} · ${stageWord(v.stage)}${
      etAt(v.submitted_at) ? ` · ${etAt(v.submitted_at)}` : ""}</option>`);
    forms.push(html`<form class="earn-f" method="post" action="${ACTION_PATH}">${hidden("mark_wrong")}
<label>Version <select name="summary_id">${opts}</select></label>
<label>Note <textarea name="note" maxlength="500" rows="3"></textarea></label>
<button type="submit" class="go">Mark wrong</button>
<p class="meta">The card stays visible with a Marked wrong badge.</p></form>`);
  }
  if (summarize) {
    forms.push(html`<form class="earn-f" method="post" action="${ACTION_PATH}">${hidden("regenerate")}
<button type="submit" class="go">Regenerate</button>
<p class="meta">Up to 3 a day.</p></form>`);
  }
  return forms;
}

async function eventPage(vctx, id, mode) {
  const r = await read(vctx, `view=event&e=${id}`);
  if (r.missing) return NOT_FOUND;
  if (!r.json) {
    failed();
    return { title: "Earnings", active: "earnings", body: UNAVAILABLE };
  }
  const ev = r.json, copy = inCopy(vctx);
  const m = modelOfEvent(ev);
  const kind = isAux(m) ? "aux" : "coverage";
  const itemLink = (label, n) => (isId(n) ? html` · <a href="${`/p/item?kind=${kind}&id=${n}`}">${label}</a>` : "");
  const released = etAt(ev.release_at);
  const meta = html`<p class="meta">${[tickText(m), wordOf(PIPE_WORD, kind), stateWord(ev.state), released ? `Released ${released}` : ""].filter(Boolean).join(" · ")}${
    itemLink("Release item", ev.release_item_id)}${itemLink("Notice item", ev.notice_item_id)}</p>`;
  const card = m.card ? earningsCard(m, { form: "full", eventPage: true, copy, look: vctx.look }) : html`<p class="empty">${stateLine(ev)}</p>`;
  const jump = html`<nav class="earn-jump" aria-label="On this page"><a href="#earn-sources">Sources</a><a href="#earn-withheld">Withheld</a><a href="#earn-actions">Actions</a></nav>`;
  const facts = list(ev.facts);
  const sources = html`<h2 id="earn-sources">Sources</h2>
${facts.length ? html`<ol class="earn-src">${facts.map(factLine)}</ol>` : html`<p class="empty">No sources recorded.</p>`}`;
  const versions = list(ev.versions);
  const shown = versions.find((v) => v.summary_id === m.summary_id) || versions.at(-1) || null;
  const withheld = list(shown?.withheld);
  const withheldPart = html`<h2 id="earn-withheld">Withheld</h2>
${withheld.length ? html`<ul class="earn-src">${withheld.map(withheldLine)}</ul>` : html`<p class="empty">Nothing withheld.</p>`}`;
  const actions = list(ev.actions);
  const actionsPart = html`<h2 id="earn-actions">${copy ? "Your actions" : "Owner actions"}</h2>
${ownerForms(ev, m, { summarize: mode === "summarize" })}
<p class="meta">Action log</p>
${actions.length ? html`<ul class="earn-src">${actions.map(actionLine)}</ul>` : html`<p class="empty">${copy ? "No actions yet." : "No owner actions yet."}</p>`}`;
  const detail = Array.isArray(ev.detail) ? ev.detail.filter((x) => typeof x === "string") : [];
  const computations = html`<h2>Computations</h2>
${detail.length ? html`<ul class="earn-src">${detail.map((x) => html`<li>${x}</li>`)}</ul>` : html`<p class="empty">No computations recorded.</p>`}`;
  const tm = isObj(ev.timing) ? ev.timing : {};
  const times = [["Release", tm.release_at], ["First take", tm.first_take_at], ["Call", tm.call_at], ["Transcript seen", tm.transcript_seen_at], ["Full", tm.full_at]]
    .map(([l, v]) => [l, etAt(v)]).filter(([, v]) => v).map(([l, v]) => `${l} ${v}`);
  const timing = html`<h2>Timing</h2>
<div class="kpis">${kpi(lag(tm.release_at, tm.first_take_at), "Release → first take")}${kpi(lag(tm.call_at, tm.transcript_seen_at), "Call → transcript")}${
  kpi(lag(tm.call_at, tm.full_at), "Call → full")}</div>
${times.length ? html`<p class="meta">${times.join(" · ")}</p>` : ""}`;
  const history = closed("Stage history", table(["v", "Stage", "Posted", "Words", "Figures (withheld)", "Quotes (withheld)", "Flags", "Marked wrong"],
    versions.map((v) => {
      const c = isObj(v.counts) ? v.counts : {};
      const flags = Array.isArray(v.flags) ? v.flags.map(flagText).filter(Boolean).join(", ") : "";
      return html`<tr>${cell(v.version)}${cell(stageWord(v.stage))}${cell(etAt(v.submitted_at))}${cell(v.words)}${cell(`${c.figures_total ?? 0} (${c.figures_withheld ?? 0})`)}${
        cell(`${c.quotes_total ?? 0} (${c.quotes_withheld ?? 0})`)}${cell(flags)}${cell(v.marked_wrong === true ? "yes" : "")}</tr>`;
    })));
  const texts = closed("Texts", table(["Kind", "Trust", "Source", "URL", "Fetched", "Characters", "Truncated", "SHA"],
    list(ev.texts).map((t) => html`<tr>${cell(t.kind)}${cell(t.trust)}${cell(t.source)}${cell(t.url)}${cell(etAt(t.fetched_at))}${cell(t.chars)}${
      cell(Number(t.truncated) ? "yes" : "no")}${cell(typeof t.sha256 === "string" ? t.sha256.slice(0, 8) : "")}</tr>`)));
  const fires = closed("Fires", table(["Stage", "Generation", "Attempt", "Reason", "Time", "Outcome"],
    list(ev.fires).map((f) => html`<tr>${cell(stageWord(f.stage))}${cell(f.gen)}${cell(f.attempt)}${cell(f.reason)}${cell(etAt(f.at))}${cell(f.outcome)}</tr>`)));
  return {
    title: `${nameOf(m) || "Event"} · ${periodTitle(m.period_label)}`, active: "earnings",
    body: html`${meta}
${card}
${jump}
${sources}
${withheldPart}
${actionsPart}
${computations}
${timing}
${history}
${texts}
${fires}`,
  };
}

// GET /p/earnings (list) and /p/earnings?e=<id> (an event). Fails closed (403, no read) unless vctx.auth.ok === true.
export async function earningsView(vctx) {
  if (vctx?.auth?.ok !== true) return denied("earnings");
  const mode = earningsMode(vctx.env);
  // The router answers an unknown path for /p/earnings while EARNINGS is off; the view stays closed on its own too.
  if (mode === "off") return NOT_FOUND;
  const q = vctx.url.searchParams;
  if (q.has("e")) {
    const e = q.get("e");
    if (!EVENT_RE.test(e) || Number(e) > EVENT_MAX) return NOT_FOUND;
    return eventPage(vctx, Number(e), mode);
  }
  return listPage(vctx);
}
